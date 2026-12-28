package sync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

func handleTaskListCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskListID uuid.UUID `json:"taskListId"`
		CardID     uuid.UUID `json:"cardId"`
		Name       string    `json:"name"`
		Position   float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskListID == uuid.Nil || p.CardID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: taskListId and cardId are required", ErrInvalidPayload)
	}
	name, err := validateTitle(p.Name)
	if err != nil {
		return opOutcome{}, err
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !cardActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	if existing, _, _, exists, err := scanTaskListRawForUpdate(ctx, tx, oc.boardID, p.TaskListID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var tl model.TaskList
	if err := tx.QueryRow(ctx, `
		INSERT INTO task_lists (
			id, board_id, card_id, name, position,
			placement_hlc, placement_actor_id,
			name_hlc, name_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $7, $8, $8)
		RETURNING id, board_id, card_id, name, position, created_at, updated_at, deleted_at
	`, p.TaskListID, oc.boardID, p.CardID, name, p.Position, oc.packedHLC, oc.actorID, oc.now).Scan(
		&tl.ID, &tl.BoardID, &tl.CardID, &tl.Name, &tl.Position, &tl.CreatedAt, &tl.UpdatedAt, &tl.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert task_list: %w", err)
	}
	tl.PlacementHLC, tl.PlacementActorID = oc.hlcWire, oc.actorID
	tl.NameHLC, tl.NameActorID = oc.hlcWire, oc.actorID

	events := []stagedEvent{{
		Type:    model.EventTaskListCreated,
		Payload: map[string]any{"taskList": tl},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceTaskLists(ctx, tx, oc.boardID, tl.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	activities := []stagedActivity{{
		CardID: tl.CardID,
		Action: model.ActivityTaskListAdded,
		Payload: map[string]any{
			"taskListId": tl.ID,
			"name":       tl.Name,
		},
	}}

	return opOutcome{won: true, events: events, activities: activities, rebalanced: rebalanced}, nil
}

func handleTaskListUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskListID uuid.UUID `json:"taskListId"`
		Name       string    `json:"name"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: taskListId is required", ErrInvalidPayload)
	}
	name, err := validateTitle(p.Name)
	if err != nil {
		return opOutcome{}, err
	}

	cardID, alreadyDeleted, found, err := peekTaskListCardID(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !alreadyDeleted {
		cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
		if err != nil {
			return opOutcome{}, err
		}
		if !cardActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, _, nHLC, exists, err := scanTaskListRawForUpdate(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, nHLC, cur.NameActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	cur.Name = name
	cur.NameHLC = oc.hlcWire
	cur.NameActorID = oc.actorID
	if err := tx.QueryRow(ctx, `
		UPDATE task_lists
		SET name = $1, name_hlc = $2, name_actor_id = $3, updated_at = $4
		WHERE id = $5 AND board_id = $6
		RETURNING updated_at
	`, cur.Name, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update task_list: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventTaskListUpdated,
			Payload: map[string]any{"taskList": cur},
		}},
	}, nil
}

func handleTaskListMoved(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskListID uuid.UUID `json:"taskListId"`
		Position   float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskListID == uuid.Nil || !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: taskListId and positive position are required", ErrInvalidPayload)
	}

	cardID, alreadyDeleted, found, err := peekTaskListCardID(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !alreadyDeleted {
		cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
		if err != nil {
			return opOutcome{}, err
		}
		if !cardActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, pHLC, _, exists, err := scanTaskListRawForUpdate(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, pHLC, cur.PlacementActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	cur.Position = p.Position
	cur.PlacementHLC = oc.hlcWire
	cur.PlacementActorID = oc.actorID
	if err := tx.QueryRow(ctx, `
		UPDATE task_lists
		SET position = $1, placement_hlc = $2, placement_actor_id = $3, updated_at = $4
		WHERE id = $5 AND board_id = $6
		RETURNING updated_at
	`, cur.Position, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("move task_list: %w", err)
	}

	events := []stagedEvent{{
		Type:    model.EventTaskListMoved,
		Payload: map[string]any{"taskList": cur},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceTaskLists(ctx, tx, oc.boardID, cur.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, rebalanced: rebalanced}, nil
}

func handleTaskListDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskListID uuid.UUID `json:"taskListId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: taskListId is required", ErrInvalidPayload)
	}

	cardID, alreadyDeleted, found, err := peekTaskListCardID(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !alreadyDeleted {
		cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
		if err != nil {
			return opOutcome{}, err
		}
		if !cardActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, _, _, exists, err := scanTaskListRawForUpdate(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE task_lists
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete task_list: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE tasks
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2 AND task_list_id = $3 AND deleted_at IS NULL
	`, oc.now, oc.boardID, cur.ID); err != nil {
		return opOutcome{}, fmt.Errorf("cascade soft-delete task_list tasks: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventTaskListDeleted,
			Payload: map[string]any{
				"taskListId": cur.ID,
				"cardId":     cur.CardID,
				"deletedAt":  cur.DeletedAt,
			},
		}},
		activities: []stagedActivity{{
			CardID: cur.CardID,
			Action: model.ActivityTaskListDeleted,
			Payload: map[string]any{
				"taskListId": cur.ID,
				"name":       cur.Name,
			},
		}},
	}, nil
}

func handleTaskCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskID         uuid.UUID  `json:"taskId"`
		TaskListID     uuid.UUID  `json:"taskListId"`
		Name           string     `json:"name"`
		IsCompleted    bool       `json:"isCompleted"`
		AssigneeUserID *uuid.UUID `json:"assigneeUserId"`
		LinkedCardID   *uuid.UUID `json:"linkedCardId"`
		Position       float64    `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskID == uuid.Nil || p.TaskListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: taskId and taskListId are required", ErrInvalidPayload)
	}
	name, err := validateTitle(p.Name)
	if err != nil {
		return opOutcome{}, err
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	if err := validateTaskOptionalRefs(ctx, tx, oc.boardID, p.AssigneeUserID, p.LinkedCardID); err != nil {
		return opOutcome{}, err
	}

	cardID, taskListName, parentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, p.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !parentActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	if existing, _, _, _, _, exists, err := scanTaskRawForUpdate(ctx, tx, oc.boardID, p.TaskID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var tk model.Task
	if err := tx.QueryRow(ctx, `
		INSERT INTO tasks (
			id, board_id, task_list_id, assignee_user_id, linked_card_id,
			name, is_completed, position,
			placement_hlc, placement_actor_id,
			name_hlc, name_actor_id,
			completed_hlc, completed_actor_id,
			assignee_hlc, assignee_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $9, $10, $9, $10, $9, $10, $11, $11)
		RETURNING id, board_id, task_list_id, assignee_user_id, linked_card_id,
		          name, is_completed, position, created_at, updated_at, deleted_at
	`, p.TaskID, oc.boardID, p.TaskListID, p.AssigneeUserID, p.LinkedCardID,
		name, p.IsCompleted, p.Position, oc.packedHLC, oc.actorID, oc.now).Scan(
		&tk.ID, &tk.BoardID, &tk.TaskListID, &tk.AssigneeUserID, &tk.LinkedCardID,
		&tk.Name, &tk.IsCompleted, &tk.Position, &tk.CreatedAt, &tk.UpdatedAt, &tk.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert task: %w", err)
	}
	tk.PlacementHLC, tk.PlacementActorID = oc.hlcWire, oc.actorID
	tk.NameHLC, tk.NameActorID = oc.hlcWire, oc.actorID
	tk.CompletedHLC, tk.CompletedActorID = oc.hlcWire, oc.actorID
	tk.AssigneeHLC, tk.AssigneeActorID = oc.hlcWire, oc.actorID

	events := []stagedEvent{{
		Type:    model.EventTaskCreated,
		Payload: map[string]any{"task": tk},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceTasks(ctx, tx, oc.boardID, tk.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	activities := []stagedActivity{{
		CardID: cardID,
		Action: model.ActivityTaskAdded,
		Payload: map[string]any{
			"taskId":       tk.ID,
			"taskListId":   tk.TaskListID,
			"taskListName": taskListName,
			"name":         tk.Name,
		},
	}}

	return opOutcome{won: true, events: events, activities: activities, rebalanced: rebalanced}, nil
}

func handleTaskUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskID         uuid.UUID           `json:"taskId"`
		Name           Optional[string]    `json:"name"`
		IsCompleted    Optional[bool]      `json:"isCompleted"`
		AssigneeUserID Optional[uuid.UUID] `json:"assigneeUserId"`
		LinkedCardID   Optional[uuid.UUID] `json:"linkedCardId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskID == uuid.Nil || (!p.Name.Set && !p.IsCompleted.Set && !p.AssigneeUserID.Set && !p.LinkedCardID.Set) {
		return opOutcome{}, fmt.Errorf("%w: taskId and at least one field are required", ErrInvalidPayload)
	}

	var newName string
	if p.Name.Set {
		if p.Name.Value == nil {
			return opOutcome{}, fmt.Errorf("%w: name cannot be null", ErrInvalidPayload)
		}
		var err error
		if newName, err = validateTitle(*p.Name.Value); err != nil {
			return opOutcome{}, err
		}
	}
	if p.IsCompleted.Set && p.IsCompleted.Value == nil {
		return opOutcome{}, fmt.Errorf("%w: isCompleted cannot be null", ErrInvalidPayload)
	}

	var checkAssignee, checkLinked *uuid.UUID
	if p.AssigneeUserID.Set {
		checkAssignee = p.AssigneeUserID.Value
	}
	if p.LinkedCardID.Set {
		checkLinked = p.LinkedCardID.Value
	}
	if err := validateTaskOptionalRefs(ctx, tx, oc.boardID, checkAssignee, checkLinked); err != nil {
		return opOutcome{}, err
	}

	currentTaskListID, alreadyDeleted, found, err := peekTaskParentListID(ctx, tx, oc.boardID, p.TaskID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !alreadyDeleted {
		_, _, parentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, currentTaskListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !parentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, _, nHLC, cHLC, aHLC, exists, err := scanTaskRawForUpdate(ctx, tx, oc.boardID, p.TaskID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.TaskListID != currentTaskListID {
		_, _, movedParentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, cur.TaskListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !movedParentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	prevCompleted := cur.IsCompleted
	anyWon := false
	completedWon := false
	if p.Name.Set && hlc.Wins(oc.packedHLC, oc.actorID, nHLC, cur.NameActorID) {
		cur.Name = newName
		nHLC = oc.packedHLC
		cur.NameHLC = oc.hlcWire
		cur.NameActorID = oc.actorID
		anyWon = true
	}
	if p.IsCompleted.Set && hlc.Wins(oc.packedHLC, oc.actorID, cHLC, cur.CompletedActorID) {
		cur.IsCompleted = *p.IsCompleted.Value
		cHLC = oc.packedHLC
		cur.CompletedHLC = oc.hlcWire
		cur.CompletedActorID = oc.actorID
		anyWon = true
		completedWon = true
	}
	if (p.AssigneeUserID.Set || p.LinkedCardID.Set) && hlc.Wins(oc.packedHLC, oc.actorID, aHLC, cur.AssigneeActorID) {
		if p.AssigneeUserID.Set {
			cur.AssigneeUserID = p.AssigneeUserID.Value
		}
		if p.LinkedCardID.Set {
			cur.LinkedCardID = p.LinkedCardID.Value
		}
		aHLC = oc.packedHLC
		cur.AssigneeHLC = oc.hlcWire
		cur.AssigneeActorID = oc.actorID
		anyWon = true
	}

	if !anyWon {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE tasks
		SET name = $1, name_hlc = $2, name_actor_id = $3,
		    is_completed = $4, completed_hlc = $5, completed_actor_id = $6,
		    assignee_user_id = $7, linked_card_id = $8, assignee_hlc = $9, assignee_actor_id = $10,
		    updated_at = $11
		WHERE id = $12 AND board_id = $13
		RETURNING updated_at
	`, cur.Name, nHLC, cur.NameActorID,
		cur.IsCompleted, cHLC, cur.CompletedActorID,
		cur.AssigneeUserID, cur.LinkedCardID, aHLC, cur.AssigneeActorID,
		oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update task: %w", err)
	}

	var activities []stagedActivity
	if completedWon && prevCompleted != cur.IsCompleted {
		cardID, taskListName, err := lookupTaskListInfoTx(ctx, tx, oc.boardID, cur.TaskListID)
		if err != nil {
			return opOutcome{}, err
		}
		actType := model.ActivityTaskCompleted
		if !cur.IsCompleted {
			actType = model.ActivityTaskUncompleted
		}
		activities = append(activities, stagedActivity{
			CardID: cardID,
			Action: actType,
			Payload: map[string]any{
				"taskId":       cur.ID,
				"taskListId":   cur.TaskListID,
				"taskListName": taskListName,
				"name":         cur.Name,
			},
		})
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventTaskUpdated,
			Payload: map[string]any{"task": cur},
		}},
		activities: activities,
	}, nil
}

func handleTaskMoved(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskID     uuid.UUID  `json:"taskId"`
		TaskListID *uuid.UUID `json:"taskListId"`
		Position   float64    `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskID == uuid.Nil || !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: taskId and positive position are required", ErrInvalidPayload)
	}

	if p.TaskListID != nil && *p.TaskListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: invalid taskListId", ErrInvalidPayload)
	}

	currentTaskListID, alreadyDeleted, found, err := peekTaskParentListID(ctx, tx, oc.boardID, p.TaskID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}

	if !alreadyDeleted {
		// Share-lock source (and optional target) task list + parent card in canonical UUID order
		// so archived/deleted cards are blocked and opposite concurrent moves cannot deadlock.
		listsToLock := []uuid.UUID{currentTaskListID}
		if p.TaskListID != nil && *p.TaskListID != currentTaskListID {
			if bytes.Compare((*p.TaskListID)[:], currentTaskListID[:]) < 0 {
				listsToLock = []uuid.UUID{*p.TaskListID, currentTaskListID}
			} else {
				listsToLock = append(listsToLock, *p.TaskListID)
			}
		}
		for _, tlID := range listsToLock {
			_, _, parentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, tlID)
			if err != nil {
				return opOutcome{}, err
			}
			if !parentActive {
				return opOutcome{won: false, reason: ReasonParentDeleted}, nil
			}
		}
	}

	cur, pHLC, _, _, _, exists, err := scanTaskRawForUpdate(ctx, tx, oc.boardID, p.TaskID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.TaskListID != currentTaskListID && (p.TaskListID == nil || cur.TaskListID != *p.TaskListID) {
		_, _, movedParentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, cur.TaskListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !movedParentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, pHLC, cur.PlacementActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	if p.TaskListID != nil {
		cur.TaskListID = *p.TaskListID
	}
	cur.Position = p.Position
	cur.PlacementHLC = oc.hlcWire
	cur.PlacementActorID = oc.actorID

	if err := tx.QueryRow(ctx, `
		UPDATE tasks
		SET task_list_id = $1, position = $2, placement_hlc = $3, placement_actor_id = $4, updated_at = $5
		WHERE id = $6 AND board_id = $7
		RETURNING updated_at
	`, cur.TaskListID, cur.Position, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("move task: %w", err)
	}

	events := []stagedEvent{{
		Type:    model.EventTaskMoved,
		Payload: map[string]any{"task": cur},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceTasks(ctx, tx, oc.boardID, cur.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, rebalanced: rebalanced}, nil
}

func handleTaskDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		TaskID uuid.UUID `json:"taskId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.TaskID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: taskId is required", ErrInvalidPayload)
	}

	currentTaskListID, alreadyDeleted, found, err := peekTaskParentListID(ctx, tx, oc.boardID, p.TaskID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !alreadyDeleted {
		_, _, parentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, currentTaskListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !parentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, _, _, _, _, exists, err := scanTaskRawForUpdate(ctx, tx, oc.boardID, p.TaskID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.TaskListID != currentTaskListID {
		_, _, movedParentActive, err := ensureTaskListAndCardActiveShareLock(ctx, tx, oc.boardID, cur.TaskListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !movedParentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	if err := tx.QueryRow(ctx, `
		UPDATE tasks
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete task: %w", err)
	}

	cardID, taskListName, err := lookupTaskListInfoTx(ctx, tx, oc.boardID, cur.TaskListID)
	if err != nil {
		return opOutcome{}, err
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventTaskDeleted,
			Payload: map[string]any{
				"taskId":     cur.ID,
				"taskListId": cur.TaskListID,
				"deletedAt":  cur.DeletedAt,
			},
		}},
		activities: []stagedActivity{{
			CardID: cardID,
			Action: model.ActivityTaskDeleted,
			Payload: map[string]any{
				"taskId":       cur.ID,
				"taskListId":   cur.TaskListID,
				"taskListName": taskListName,
				"name":         cur.Name,
			},
		}},
	}, nil
}

func maybeRebalanceTaskLists(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) (stagedEvent, bool, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, position
		FROM task_lists
		WHERE board_id = $1 AND card_id = $2 AND deleted_at IS NULL
		ORDER BY position ASC, id ASC
		FOR UPDATE
	`, boardID, cardID)
	if err != nil {
		return stagedEvent{}, false, fmt.Errorf("lock task_lists for rebalance: %w", err)
	}
	items := make([]PositionedItem, 0)
	for rows.Next() {
		var it PositionedItem
		if err := rows.Scan(&it.ID, &it.Position); err != nil {
			rows.Close()
			return stagedEvent{}, false, err
		}
		items = append(items, it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return stagedEvent{}, false, err
	}
	if !NeedsRebalance(items) {
		return stagedEvent{}, false, nil
	}
	rebalanced := ComputeRebalancedPositions(items)
	for _, it := range rebalanced {
		if _, err := tx.Exec(ctx, `UPDATE task_lists SET position = $1 WHERE id = $2 AND board_id = $3`, it.Position, it.ID, boardID); err != nil {
			return stagedEvent{}, false, fmt.Errorf("rebalance task_list position: %w", err)
		}
	}
	return stagedEvent{
		Type: model.EventTaskListRebalanced,
		Payload: map[string]any{
			"scope":     "task_lists",
			"cardId":    cardID,
			"positions": rebalanced,
		},
	}, true, nil
}

func maybeRebalanceTasks(ctx context.Context, tx pgx.Tx, boardID, taskListID uuid.UUID) (stagedEvent, bool, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, position
		FROM tasks
		WHERE board_id = $1 AND task_list_id = $2 AND deleted_at IS NULL
		ORDER BY position ASC, id ASC
		FOR UPDATE
	`, boardID, taskListID)
	if err != nil {
		return stagedEvent{}, false, fmt.Errorf("lock tasks for rebalance: %w", err)
	}
	items := make([]PositionedItem, 0)
	for rows.Next() {
		var it PositionedItem
		if err := rows.Scan(&it.ID, &it.Position); err != nil {
			rows.Close()
			return stagedEvent{}, false, err
		}
		items = append(items, it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return stagedEvent{}, false, err
	}
	if !NeedsRebalance(items) {
		return stagedEvent{}, false, nil
	}
	rebalanced := ComputeRebalancedPositions(items)
	for _, it := range rebalanced {
		if _, err := tx.Exec(ctx, `UPDATE tasks SET position = $1 WHERE id = $2 AND board_id = $3`, it.Position, it.ID, boardID); err != nil {
			return stagedEvent{}, false, fmt.Errorf("rebalance task position: %w", err)
		}
	}
	return stagedEvent{
		Type: model.EventTaskRebalanced,
		Payload: map[string]any{
			"scope":      "tasks",
			"taskListId": taskListID,
			"positions":  rebalanced,
		},
	}, true, nil
}

func validateTaskOptionalRefs(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, assigneeUserID, linkedCardID *uuid.UUID) error {
	if assigneeUserID != nil {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, *assigneeUserID); err != nil {
			return err
		} else if !ok {
			return fmt.Errorf("%w: task assignee does not have board access", ErrInvalidPayload)
		}
	}
	if linkedCardID != nil {
		active, err := ensureCardActiveShareLock(ctx, tx, boardID, *linkedCardID)
		if err != nil {
			return err
		}
		if !active {
			return fmt.Errorf("%w: linked card not found on this board", ErrInvalidPayload)
		}
	}
	return nil
}

func peekTaskListCardID(ctx context.Context, tx pgx.Tx, boardID, taskListID uuid.UUID) (uuid.UUID, bool, bool, error) {
	var cardID uuid.UUID
	var deletedAt *time.Time
	err := tx.QueryRow(ctx, `
		SELECT card_id, deleted_at FROM task_lists WHERE id = $1 AND board_id = $2
	`, taskListID, boardID).Scan(&cardID, &deletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, false, nil
	}
	if err != nil {
		return uuid.Nil, false, false, fmt.Errorf("peek task_list card_id: %w", err)
	}
	return cardID, deletedAt != nil, true, nil
}

func peekTaskParentListID(ctx context.Context, tx pgx.Tx, boardID, taskID uuid.UUID) (uuid.UUID, bool, bool, error) {
	var taskListID uuid.UUID
	var deletedAt *time.Time
	err := tx.QueryRow(ctx, `
		SELECT task_list_id, deleted_at FROM tasks WHERE id = $1 AND board_id = $2
	`, taskID, boardID).Scan(&taskListID, &deletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, false, nil
	}
	if err != nil {
		return uuid.Nil, false, false, fmt.Errorf("peek task parent task_list_id: %w", err)
	}
	return taskListID, deletedAt != nil, true, nil
}

func ensureTaskListAndCardActiveShareLock(ctx context.Context, tx pgx.Tx, boardID, taskListID uuid.UUID) (uuid.UUID, string, bool, error) {
	var cardID uuid.UUID
	var taskListName string
	var tlDeleted, cardDeleted, cardArchived *time.Time
	err := tx.QueryRow(ctx, `
		SELECT tl.card_id, tl.name, tl.deleted_at, c.deleted_at, c.archived_at
		FROM task_lists tl
		JOIN cards c ON c.id = tl.card_id AND c.board_id = tl.board_id
		WHERE tl.id = $1 AND tl.board_id = $2
		FOR SHARE
	`, taskListID, boardID).Scan(&cardID, &taskListName, &tlDeleted, &cardDeleted, &cardArchived)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, "", false, nil
	}
	if err != nil {
		return uuid.Nil, "", false, fmt.Errorf("share-lock task_list and card: %w", err)
	}
	return cardID, taskListName, tlDeleted == nil && cardDeleted == nil && cardArchived == nil, nil
}

func scanTaskListRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, taskListID uuid.UUID) (model.TaskList, int64, int64, bool, error) {
	var tl model.TaskList
	var pHLC, nHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, card_id, name, position,
		       placement_hlc, placement_actor_id, name_hlc, name_actor_id,
		       created_at, updated_at, deleted_at
		FROM task_lists
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, taskListID, boardID).Scan(
		&tl.ID, &tl.BoardID, &tl.CardID, &tl.Name, &tl.Position,
		&pHLC, &tl.PlacementActorID, &nHLC, &tl.NameActorID,
		&tl.CreatedAt, &tl.UpdatedAt, &tl.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.TaskList{}, 0, 0, false, nil
	}
	if err != nil {
		return model.TaskList{}, 0, 0, false, fmt.Errorf("lock task_list: %w", err)
	}
	tl.PlacementHLC, _ = hlc.FormatPacked(pHLC)
	tl.NameHLC, _ = hlc.FormatPacked(nHLC)
	return tl, pHLC, nHLC, true, nil
}

func scanTaskRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, taskID uuid.UUID) (model.Task, int64, int64, int64, int64, bool, error) {
	var tk model.Task
	var pHLC, nHLC, cHLC, aHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, task_list_id, assignee_user_id, linked_card_id,
		       name, is_completed, position,
		       placement_hlc, placement_actor_id,
		       name_hlc, name_actor_id,
		       completed_hlc, completed_actor_id,
		       assignee_hlc, assignee_actor_id,
		       created_at, updated_at, deleted_at
		FROM tasks
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, taskID, boardID).Scan(
		&tk.ID, &tk.BoardID, &tk.TaskListID, &tk.AssigneeUserID, &tk.LinkedCardID,
		&tk.Name, &tk.IsCompleted, &tk.Position,
		&pHLC, &tk.PlacementActorID,
		&nHLC, &tk.NameActorID,
		&cHLC, &tk.CompletedActorID,
		&aHLC, &tk.AssigneeActorID,
		&tk.CreatedAt, &tk.UpdatedAt, &tk.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Task{}, 0, 0, 0, 0, false, nil
	}
	if err != nil {
		return model.Task{}, 0, 0, 0, 0, false, fmt.Errorf("lock task: %w", err)
	}
	tk.PlacementHLC, _ = hlc.FormatPacked(pHLC)
	tk.NameHLC, _ = hlc.FormatPacked(nHLC)
	tk.CompletedHLC, _ = hlc.FormatPacked(cHLC)
	tk.AssigneeHLC, _ = hlc.FormatPacked(aHLC)
	return tk, pHLC, nHLC, cHLC, aHLC, true, nil
}
