package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

func handleCardCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CardID         uuid.UUID  `json:"cardId"`
		ListID         uuid.UUID  `json:"listId"`
		Title          string     `json:"title"`
		Description    *string    `json:"description"`
		StartDate      *time.Time `json:"startDate"`
		DueDate        *time.Time `json:"dueDate"`
		IsDueCompleted bool       `json:"isDueCompleted"`
		Position       float64    `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil || p.ListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: cardId and listId are required", ErrInvalidPayload)
	}
	title, err := validateTitle(p.Title)
	if err != nil {
		return opOutcome{}, err
	}
	desc, err := validateDescription(p.Description)
	if err != nil {
		return opOutcome{}, err
	}
	if p.StartDate != nil && p.DueDate != nil && p.StartDate.After(*p.DueDate) {
		return opOutcome{}, fmt.Errorf("%w: startDate cannot be after dueDate", ErrInvalidPayload)
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	// Share-lock target list to guarantee it exists on this board, is active, and is not the archive list.
	parentActive, err := ensureListActiveShareLock(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !parentActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	if existing, exists, err := scanCardForUpdate(ctx, tx, oc.boardID, p.CardID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		} else if existing.ArchivedAt != nil {
			reason = ReasonEntityArchived
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var card model.Card
	err = tx.QueryRow(ctx, `
		INSERT INTO cards (
			id, board_id, list_id, creator_user_id, title, description,
			start_date, due_date, is_due_completed, position, list_changed_at,
			placement_hlc, placement_actor_id,
			title_hlc, title_actor_id,
			description_hlc, description_actor_id,
			start_date_hlc, start_date_actor_id,
			due_date_hlc, due_date_actor_id,
			archived_hlc, archived_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $12, $13, $12, $13, $12, $13, $12, $13, $12, $13, $11, $11)
		RETURNING id, board_id, list_id, creator_user_id, prev_list_id,
		          title, description, start_date, due_date, is_due_completed, position, list_changed_at,
		          archived_at, created_at, updated_at, deleted_at
	`, p.CardID, oc.boardID, p.ListID, oc.callerUserID, title, desc,
		p.StartDate, p.DueDate, p.IsDueCompleted, p.Position, oc.now, oc.packedHLC, oc.actorID).Scan(
		&card.ID, &card.BoardID, &card.ListID, &card.CreatorUserID, &card.PrevListID,
		&card.Title, &card.Description, &card.StartDate, &card.DueDate, &card.IsDueCompleted, &card.Position, &card.ListChangedAt,
		&card.ArchivedAt, &card.CreatedAt, &card.UpdatedAt, &card.DeletedAt,
	)
	if err != nil {
		return opOutcome{}, fmt.Errorf("insert card: %w", err)
	}
	card.PlacementHLC, card.PlacementActorID = oc.hlcWire, oc.actorID
	card.TitleHLC, card.TitleActorID = oc.hlcWire, oc.actorID
	card.DescriptionHLC, card.DescriptionActorID = oc.hlcWire, oc.actorID
	card.StartDateHLC, card.StartDateActorID = oc.hlcWire, oc.actorID
	card.DueDateHLC, card.DueDateActorID = oc.hlcWire, oc.actorID
	card.ArchivedHLC, card.ArchivedActorID = oc.hlcWire, oc.actorID

	listTitle, err := lookupListTitleTx(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}

	events := []stagedEvent{{
		Type:    model.EventCardCreated,
		Payload: map[string]any{"card": card},
	}}

	rebalancedEvent, rebalanced, err := maybeRebalanceListCards(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	activities := []stagedActivity{{
		CardID: card.ID,
		Action: model.ActivityCardCreated,
		Payload: map[string]any{
			"listId":    p.ListID,
			"listTitle": listTitle,
		},
	}}

	return opOutcome{won: true, events: events, activities: activities, rebalanced: rebalanced}, nil
}

func handleCardUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CardID         uuid.UUID           `json:"cardId"`
		Title          Optional[string]    `json:"title"`
		Description    Optional[string]    `json:"description"`
		StartDate      Optional[time.Time] `json:"startDate"`
		DueDate        Optional[time.Time] `json:"dueDate"`
		IsDueCompleted Optional[bool]      `json:"isDueCompleted"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil || (!p.Title.Set && !p.Description.Set && !p.StartDate.Set && !p.DueDate.Set && !p.IsDueCompleted.Set) {
		return opOutcome{}, fmt.Errorf("%w: cardId and at least one mutable field are required", ErrInvalidPayload)
	}
	if p.StartDate.Set && p.StartDate.Value != nil && p.DueDate.Set && p.DueDate.Value != nil && p.StartDate.Value.After(*p.DueDate.Value) {
		return opOutcome{}, fmt.Errorf("%w: startDate cannot be after dueDate", ErrInvalidPayload)
	}

	var newTitle string
	if p.Title.Set {
		if p.Title.Value == nil {
			return opOutcome{}, fmt.Errorf("%w: title cannot be null", ErrInvalidPayload)
		}
		var err error
		if newTitle, err = validateTitle(*p.Title.Value); err != nil {
			return opOutcome{}, err
		}
	}
	var newDesc *string
	if p.Description.Set {
		var err error
		if newDesc, err = validateDescription(p.Description.Value); err != nil {
			return opOutcome{}, err
		}
	}

	rawCard, exists, err := scanCardRawForUpdate(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	cur := rawCard.card
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.ArchivedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityArchived, currentEntity: cur}, nil
	}

	tHLC := rawCard.titleHLC
	dHLC := rawCard.descHLC
	sHLC := rawCard.startDateHLC
	dueHLC := rawCard.dueDateHLC

	oldTitle := cur.Title
	oldStartDate := cur.StartDate
	oldDueDate := cur.DueDate
	oldDueCompleted := cur.IsDueCompleted

	anyWon := false
	titleWon := false
	startDateWon := false
	dueDateWon := false
	dueCompletedWon := false
	if p.Title.Set && hlc.Wins(oc.packedHLC, oc.actorID, tHLC, cur.TitleActorID) {
		cur.Title = newTitle
		tHLC = oc.packedHLC
		cur.TitleHLC = oc.hlcWire
		cur.TitleActorID = oc.actorID
		anyWon = true
		titleWon = true
	}
	if p.Description.Set && hlc.Wins(oc.packedHLC, oc.actorID, dHLC, cur.DescriptionActorID) {
		cur.Description = newDesc
		dHLC = oc.packedHLC
		cur.DescriptionHLC = oc.hlcWire
		cur.DescriptionActorID = oc.actorID
		anyWon = true
	}
	if p.StartDate.Set && hlc.Wins(oc.packedHLC, oc.actorID, sHLC, cur.StartDateActorID) {
		cur.StartDate = p.StartDate.Value
		sHLC = oc.packedHLC
		cur.StartDateHLC = oc.hlcWire
		cur.StartDateActorID = oc.actorID
		anyWon = true
		startDateWon = true
	}
	if (p.DueDate.Set || p.IsDueCompleted.Set) && hlc.Wins(oc.packedHLC, oc.actorID, dueHLC, cur.DueDateActorID) {
		if p.DueDate.Set {
			cur.DueDate = p.DueDate.Value
			dueDateWon = true
		}
		if p.IsDueCompleted.Set && p.IsDueCompleted.Value != nil {
			cur.IsDueCompleted = *p.IsDueCompleted.Value
			dueCompletedWon = true
		}
		dueHLC = oc.packedHLC
		cur.DueDateHLC = oc.hlcWire
		cur.DueDateActorID = oc.actorID
		anyWon = true
	}

	if !anyWon {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}
	if (startDateWon || dueDateWon) && cur.StartDate != nil && cur.DueDate != nil && cur.StartDate.After(*cur.DueDate) {
		return opOutcome{}, fmt.Errorf("%w: startDate cannot be after dueDate", ErrInvalidPayload)
	}

	if err := tx.QueryRow(ctx, `
		UPDATE cards
		SET title = $1, title_hlc = $2, title_actor_id = $3,
		    description = $4, description_hlc = $5, description_actor_id = $6,
		    start_date = $7, start_date_hlc = $8, start_date_actor_id = $9,
		    due_date = $10, is_due_completed = $11, due_date_hlc = $12, due_date_actor_id = $13,
		    updated_at = $14
		WHERE id = $15 AND board_id = $16
		RETURNING updated_at
	`, cur.Title, tHLC, cur.TitleActorID,
		cur.Description, dHLC, cur.DescriptionActorID,
		cur.StartDate, sHLC, cur.StartDateActorID,
		cur.DueDate, cur.IsDueCompleted, dueHLC, cur.DueDateActorID,
		oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update card: %w", err)
	}

	var activities []stagedActivity
	if titleWon && oldTitle != cur.Title {
		activities = append(activities, stagedActivity{
			CardID: cur.ID,
			Action: model.ActivityTitleChanged,
			Payload: map[string]any{
				"from": oldTitle,
				"to":   cur.Title,
			},
		})
	}
	if startDateWon && !timePtrEqual(oldStartDate, cur.StartDate) {
		activities = append(activities, stagedActivity{
			CardID: cur.ID,
			Action: model.ActivityStartDateChanged,
			Payload: map[string]any{
				"from": oldStartDate,
				"to":   cur.StartDate,
			},
		})
	}
	if dueDateWon && !timePtrEqual(oldDueDate, cur.DueDate) {
		activities = append(activities, stagedActivity{
			CardID: cur.ID,
			Action: model.ActivityDueDateChanged,
			Payload: map[string]any{
				"from": oldDueDate,
				"to":   cur.DueDate,
			},
		})
	}
	if dueCompletedWon && oldDueCompleted != cur.IsDueCompleted {
		activities = append(activities, stagedActivity{
			CardID: cur.ID,
			Action: model.ActivityDueCompletedChanged,
			Payload: map[string]any{
				"isCompleted": cur.IsDueCompleted,
			},
		})
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventCardUpdated,
			Payload: map[string]any{"card": cur},
		}},
		activities: activities,
	}, nil
}

func handleCardMoved(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CardID   uuid.UUID `json:"cardId"`
		ListID   uuid.UUID `json:"listId"`
		Position float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil || p.ListID == uuid.Nil || !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: cardId, listId, and positive position are required", ErrInvalidPayload)
	}

	// Canonical lock order: parent target list (FOR SHARE) -> card (FOR UPDATE).
	parentActive, err := ensureListActiveShareLock(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !parentActive {
		// Moving into a soft-deleted list loses so cards never become orphaned.
		cur, _, err := scanCardForUpdate(ctx, tx, oc.boardID, p.CardID)
		if err != nil {
			return opOutcome{}, err
		}
		var ent any
		if cur.ID != uuid.Nil {
			ent = cur
		}
		return opOutcome{won: false, reason: ReasonParentDeleted, currentEntity: ent}, nil
	}

	rawCard, exists, err := scanCardRawForUpdate(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	cur := rawCard.card
	pHLC := rawCard.placementHLC
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.ArchivedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityArchived, currentEntity: cur}, nil
	}

	if !hlc.Wins(oc.packedHLC, oc.actorID, pHLC, cur.PlacementActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	oldListID := cur.ListID
	movedAcrossLists := oldListID != p.ListID
	if movedAcrossLists {
		prev := cur.ListID
		cur.PrevListID = &prev
		t := oc.now
		cur.ListChangedAt = &t
	}
	cur.ListID = p.ListID
	cur.Position = p.Position
	cur.PlacementHLC = oc.hlcWire
	cur.PlacementActorID = oc.actorID

	if err := tx.QueryRow(ctx, `
		UPDATE cards
		SET list_id = $1, prev_list_id = $2, position = $3, list_changed_at = $4,
		    placement_hlc = $5, placement_actor_id = $6, updated_at = $7
		WHERE id = $8 AND board_id = $9
		RETURNING updated_at
	`, cur.ListID, cur.PrevListID, cur.Position, cur.ListChangedAt,
		oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("move card: %w", err)
	}

	var activities []stagedActivity
	if movedAcrossLists {
		fromTitle, err := lookupListTitleTx(ctx, tx, oc.boardID, oldListID)
		if err != nil {
			return opOutcome{}, err
		}
		toTitle, err := lookupListTitleTx(ctx, tx, oc.boardID, p.ListID)
		if err != nil {
			return opOutcome{}, err
		}
		activities = append(activities, stagedActivity{
			CardID: cur.ID,
			Action: model.ActivityCardMoved,
			Payload: map[string]any{
				"fromListId":    oldListID,
				"fromListTitle": fromTitle,
				"toListId":      p.ListID,
				"toListTitle":   toTitle,
			},
		})
	}

	events := []stagedEvent{{
		Type:    model.EventCardMoved,
		Payload: map[string]any{"card": cur},
	}}

	rebalancedEvent, rebalanced, err := maybeRebalanceListCards(ctx, tx, oc.boardID, cur.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, activities: activities, rebalanced: rebalanced}, nil
}

func handleCardDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CardID uuid.UUID `json:"cardId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: cardId is required", ErrInvalidPayload)
	}

	cur, exists, err := scanCardForUpdate(ctx, tx, oc.boardID, p.CardID)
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
		UPDATE cards
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete card: %w", err)
	}

	if err := cascadeSoftDeleteCardsChildrenTx(ctx, tx, oc.boardID, []uuid.UUID{cur.ID}, oc.now); err != nil {
		return opOutcome{}, err
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventCardDeleted,
			Payload: map[string]any{
				"cardId":    cur.ID,
				"listId":    cur.ListID,
				"deletedAt": cur.DeletedAt,
			},
		}},
	}, nil
}

func handleCardArchived(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CardID uuid.UUID `json:"cardId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: cardId is required", ErrInvalidPayload)
	}

	// Lock the board's hidden archive list (FOR SHARE) before locking the card (FOR UPDATE)
	// to preserve canonical list -> card lock order.
	archiveListID, err := ensureArchiveListIDTx(ctx, tx, oc.boardID, oc.now)
	if err != nil {
		return opOutcome{}, err
	}

	rawCard, exists, err := scanCardRawForUpdate(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	cur := rawCard.card
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.ArchivedAt != nil {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, rawCard.archivedHLC, cur.ArchivedActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	prevListID := cur.ListID
	cur.PrevListID = &prevListID
	cur.ListID = archiveListID
	t := oc.now
	cur.ListChangedAt = &t
	cur.ArchivedAt = &t
	cur.ArchivedHLC = oc.hlcWire
	cur.ArchivedActorID = oc.actorID

	if err := tx.QueryRow(ctx, `
		UPDATE cards
		SET list_id = $1, prev_list_id = $2, list_changed_at = $3,
		    archived_at = $3, archived_hlc = $4, archived_actor_id = $5,
		    updated_at = $3
		WHERE id = $6 AND board_id = $7
		RETURNING updated_at
	`, cur.ListID, cur.PrevListID, oc.now, oc.packedHLC, oc.actorID, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("archive card: %w", err)
	}

	prevListTitle, err := lookupListTitleTx(ctx, tx, oc.boardID, prevListID)
	if err != nil {
		return opOutcome{}, err
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventCardArchived,
			Payload: map[string]any{
				"cardId":     cur.ID,
				"prevListId": prevListID,
				"archivedAt": cur.ArchivedAt,
			},
		}},
		activities: []stagedActivity{{
			CardID: cur.ID,
			Action: model.ActivityCardArchived,
			Payload: map[string]any{
				"fromListId":    prevListID,
				"fromListTitle": prevListTitle,
			},
		}},
	}, nil
}

func handleCardUnarchived(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CardID   uuid.UUID  `json:"cardId"`
		ListID   *uuid.UUID `json:"listId"`
		Position *float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: cardId is required", ErrInvalidPayload)
	}
	if p.Position != nil && !IsValidPosition(*p.Position) {
		return opOutcome{}, fmt.Errorf("%w: position must be a positive finite number", ErrInvalidPayload)
	}

	// Determine target list: if explicitly provided, share-lock it first (canonical list -> card lock order).
	var explicitListID uuid.UUID
	if p.ListID != nil && *p.ListID != uuid.Nil {
		explicitListID = *p.ListID
		parentActive, err := ensureListActiveShareLock(ctx, tx, oc.boardID, explicitListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !parentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	rawCard, exists, err := scanCardRawForUpdate(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	cur := rawCard.card
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if cur.ArchivedAt == nil {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, rawCard.archivedHLC, cur.ArchivedActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	targetListID := explicitListID
	if targetListID == uuid.Nil {
		if cur.PrevListID == nil || *cur.PrevListID == uuid.Nil {
			return opOutcome{won: false, reason: ReasonParentDeleted, currentEntity: cur}, nil
		}
		targetListID = *cur.PrevListID
		parentActive, err := ensureListActiveShareLock(ctx, tx, oc.boardID, targetListID)
		if err != nil {
			return opOutcome{}, err
		}
		if !parentActive {
			return opOutcome{won: false, reason: ReasonParentDeleted, currentEntity: cur}, nil
		}
	}

	var targetPos float64
	if p.Position != nil {
		targetPos = *p.Position
	} else {
		var maxPos float64
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(MAX(position), 0)
			FROM cards
			WHERE board_id = $1 AND list_id = $2 AND deleted_at IS NULL AND archived_at IS NULL
		`, oc.boardID, targetListID).Scan(&maxPos); err != nil {
			return opOutcome{}, fmt.Errorf("compute restore card position: %w", err)
		}
		targetPos = maxPos + DefaultGap
	}

	cur.ListID = targetListID
	cur.PrevListID = nil
	cur.Position = targetPos
	t := oc.now
	cur.ListChangedAt = &t
	cur.ArchivedAt = nil
	cur.ArchivedHLC = oc.hlcWire
	cur.ArchivedActorID = oc.actorID
	cur.PlacementHLC = oc.hlcWire
	cur.PlacementActorID = oc.actorID

	if err := tx.QueryRow(ctx, `
		UPDATE cards
		SET list_id = $1, prev_list_id = NULL, position = $2, list_changed_at = $3,
		    archived_at = NULL, archived_hlc = $4, archived_actor_id = $5,
		    placement_hlc = $4, placement_actor_id = $5,
		    updated_at = $3
		WHERE id = $6 AND board_id = $7
		RETURNING updated_at
	`, cur.ListID, cur.Position, oc.now, oc.packedHLC, oc.actorID, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("unarchive card: %w", err)
	}

	children, err := loadCardChildrenTx(ctx, tx, oc.boardID, cur.ID)
	if err != nil {
		return opOutcome{}, err
	}

	events := []stagedEvent{{
		Type: model.EventCardUnarchived,
		Payload: map[string]any{
			"card":              cur,
			"cardLabels":        children.CardLabels,
			"cardAssignees":     children.CardAssignees,
			"taskLists":         children.TaskLists,
			"tasks":             children.Tasks,
			"comments":          children.Comments,
			"customFieldGroups": children.CustomFieldGroups,
			"customFields":      children.CustomFields,
		},
	}}

	toListTitle, err := lookupListTitleTx(ctx, tx, oc.boardID, targetListID)
	if err != nil {
		return opOutcome{}, err
	}

	rebalancedEvent, rebalanced, err := maybeRebalanceListCards(ctx, tx, oc.boardID, targetListID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	activities := []stagedActivity{{
		CardID: cur.ID,
		Action: model.ActivityCardUnarchived,
		Payload: map[string]any{
			"toListId":    targetListID,
			"toListTitle": toListTitle,
		},
	}}

	return opOutcome{won: true, events: events, activities: activities, rebalanced: rebalanced}, nil
}

// cascadeSoftDeleteCardsChildrenTx soft-deletes all active child rows belonging to deleted cards
// and clears sibling task links to those cards inside the caller's transaction.
func cascadeSoftDeleteCardsChildrenTx(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, cardIDs []uuid.UUID, now time.Time) error {
	if len(cardIDs) == 0 {
		return nil
	}

	if _, err := tx.Exec(ctx, `
		UPDATE tasks
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2
		  AND deleted_at IS NULL
		  AND task_list_id IN (
		      SELECT id FROM task_lists WHERE board_id = $2 AND card_id = ANY($3)
		  )
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card tasks: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE tasks
		SET linked_card_id = NULL, updated_at = $1
		WHERE board_id = $2
		  AND linked_card_id = ANY($3)
		  AND deleted_at IS NULL
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("clear linked_card_id on soft-deleted cards: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE task_lists
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2 AND card_id = ANY($3) AND deleted_at IS NULL
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card task_lists: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE comments
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2 AND card_id = ANY($3) AND deleted_at IS NULL
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card comments: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE card_labels
		SET deleted_at = $1
		WHERE board_id = $2 AND card_id = ANY($3) AND deleted_at IS NULL
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card_labels: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE card_assignees
		SET deleted_at = $1
		WHERE board_id = $2 AND card_id = ANY($3) AND deleted_at IS NULL
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card_assignees: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE custom_fields
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2
		  AND deleted_at IS NULL
		  AND group_id IN (
		      SELECT id FROM custom_field_groups WHERE board_id = $2 AND card_id = ANY($3)
		  )
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card custom_fields: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE custom_field_groups
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2 AND card_id = ANY($3) AND deleted_at IS NULL
	`, now, boardID, cardIDs); err != nil {
		return fmt.Errorf("cascade soft-delete card custom_field_groups: %w", err)
	}

	return nil
}

// maybeRebalanceListCards resets card positions in listID to 65536*(i+1) when any adjacent gap < 0.0001
// WITHOUT modifying placement_hlc or placement_actor_id.
func maybeRebalanceListCards(ctx context.Context, tx pgx.Tx, boardID, listID uuid.UUID) (stagedEvent, bool, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, position
		FROM cards
		WHERE board_id = $1 AND list_id = $2 AND deleted_at IS NULL
		ORDER BY position ASC, id ASC
		FOR UPDATE
	`, boardID, listID)
	if err != nil {
		return stagedEvent{}, false, fmt.Errorf("lock list cards for rebalance check: %w", err)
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
		if _, err := tx.Exec(ctx, `
			UPDATE cards SET position = $1 WHERE id = $2 AND board_id = $3
		`, it.Position, it.ID, boardID); err != nil {
			return stagedEvent{}, false, fmt.Errorf("rebalance card position: %w", err)
		}
	}

	return stagedEvent{
		Type: model.EventListRebalanced,
		Payload: map[string]any{
			"scope":     "cards",
			"listId":    listID,
			"positions": rebalanced,
		},
	}, true, nil
}

func ensureListActiveShareLock(ctx context.Context, tx pgx.Tx, boardID, listID uuid.UUID) (bool, error) {
	var deletedAt *time.Time
	var isArchive bool
	err := tx.QueryRow(ctx, `
		SELECT deleted_at, is_archive FROM lists WHERE id = $1 AND board_id = $2 FOR SHARE
	`, listID, boardID).Scan(&deletedAt, &isArchive)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("share-lock list: %w", err)
	}
	return deletedAt == nil && !isArchive, nil
}

func ensureCardActiveShareLock(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) (bool, error) {
	var deletedAt *time.Time
	var archivedAt *time.Time
	err := tx.QueryRow(ctx, `
		SELECT deleted_at, archived_at FROM cards WHERE id = $1 AND board_id = $2 FOR SHARE
	`, cardID, boardID).Scan(&deletedAt, &archivedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("share-lock card: %w", err)
	}
	return deletedAt == nil && archivedAt == nil, nil
}

type rawCardRow struct {
	card         model.Card
	placementHLC int64
	titleHLC     int64
	descHLC      int64
	startDateHLC int64
	dueDateHLC   int64
	archivedHLC  int64
}

func scanCardForUpdate(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) (model.Card, bool, error) {
	raw, exists, err := scanCardRawForUpdate(ctx, tx, boardID, cardID)
	return raw.card, exists, err
}

func scanCardRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) (rawCardRow, bool, error) {
	var row rawCardRow
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, list_id, creator_user_id, prev_list_id,
		       title, description, start_date, due_date, is_due_completed, position, list_changed_at,
		       placement_hlc, placement_actor_id,
		       title_hlc, title_actor_id,
		       description_hlc, description_actor_id,
		       start_date_hlc, start_date_actor_id,
		       due_date_hlc, due_date_actor_id,
		       archived_at, archived_hlc, archived_actor_id,
		       created_at, updated_at, deleted_at
		FROM cards
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, cardID, boardID).Scan(
		&row.card.ID, &row.card.BoardID, &row.card.ListID, &row.card.CreatorUserID, &row.card.PrevListID,
		&row.card.Title, &row.card.Description, &row.card.StartDate, &row.card.DueDate, &row.card.IsDueCompleted, &row.card.Position, &row.card.ListChangedAt,
		&row.placementHLC, &row.card.PlacementActorID,
		&row.titleHLC, &row.card.TitleActorID,
		&row.descHLC, &row.card.DescriptionActorID,
		&row.startDateHLC, &row.card.StartDateActorID,
		&row.dueDateHLC, &row.card.DueDateActorID,
		&row.card.ArchivedAt, &row.archivedHLC, &row.card.ArchivedActorID,
		&row.card.CreatedAt, &row.card.UpdatedAt, &row.card.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return rawCardRow{}, false, nil
	}
	if err != nil {
		return rawCardRow{}, false, fmt.Errorf("lock card: %w", err)
	}
	row.card.PlacementHLC, _ = hlc.FormatPacked(row.placementHLC)
	row.card.TitleHLC, _ = hlc.FormatPacked(row.titleHLC)
	row.card.DescriptionHLC, _ = hlc.FormatPacked(row.descHLC)
	row.card.StartDateHLC, _ = hlc.FormatPacked(row.startDateHLC)
	row.card.DueDateHLC, _ = hlc.FormatPacked(row.dueDateHLC)
	row.card.ArchivedHLC, _ = hlc.FormatPacked(row.archivedHLC)
	return row, true, nil
}
