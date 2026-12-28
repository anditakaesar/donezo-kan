package sync

import (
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

// handleCardAssigneeToggled implements LWW-Element-Set semantics on card_assignees
// and verifies target user has effective board membership before accepting CARD_ASSIGNEE_ADDED.
func handleCardAssigneeToggled(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage, add bool) (opOutcome, error) {
	var p struct {
		CardID         uuid.UUID `json:"cardId"`
		AssigneeUserID uuid.UUID `json:"assigneeUserId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil || p.AssigneeUserID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: cardId and assigneeUserId are required", ErrInvalidPayload)
	}

	if add {
		// Verify target assignee is active and has effective access to this board.
		var userActive bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_deactivated = false)`, p.AssigneeUserID).Scan(&userActive); err != nil {
			return opOutcome{}, fmt.Errorf("check assignee active: %w", err)
		}
		if !userActive {
			return opOutcome{}, fmt.Errorf("%w: assignee user not found or deactivated", ErrInvalidPayload)
		}
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, oc.boardID, p.AssigneeUserID); err != nil {
			return opOutcome{}, err
		} else if !ok {
			return opOutcome{}, fmt.Errorf("%w: assignee does not have access to this board", ErrInvalidPayload)
		}
	}

	// Share-lock parent card and fetch title for assignment notification.
	var cardTitle string
	var cardDeletedAt *time.Time
	var cardArchivedAt *time.Time
	err := tx.QueryRow(ctx, `
		SELECT title, deleted_at, archived_at FROM cards WHERE id = $1 AND board_id = $2 FOR SHARE
	`, p.CardID, oc.boardID).Scan(&cardTitle, &cardDeletedAt, &cardArchivedAt)
	if errors.Is(err, pgx.ErrNoRows) || cardDeletedAt != nil || cardArchivedAt != nil {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}
	if err != nil {
		return opOutcome{}, fmt.Errorf("share-lock card for assignee: %w", err)
	}

	var (
		ca        model.CardAssignee
		storedHLC int64
	)
	err = tx.QueryRow(ctx, `
		SELECT board_id, card_id, user_id, updated_hlc, updated_actor_id, created_at, deleted_at
		FROM card_assignees
		WHERE card_id = $1 AND user_id = $2 AND board_id = $3
		FOR UPDATE
	`, p.CardID, p.AssigneeUserID, oc.boardID).Scan(
		&ca.BoardID, &ca.CardID, &ca.UserID, &storedHLC, &ca.UpdatedActorID, &ca.CreatedAt, &ca.DeletedAt,
	)
	existed := true
	if errors.Is(err, pgx.ErrNoRows) {
		existed = false
	} else if err != nil {
		return opOutcome{}, fmt.Errorf("lock card_assignee: %w", err)
	}

	wasActive := existed && ca.DeletedAt == nil

	if existed {
		ca.UpdatedHLC, _ = hlc.FormatPacked(storedHLC)
		if !hlc.Wins(oc.packedHLC, oc.actorID, storedHLC, ca.UpdatedActorID) {
			return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: ca}, nil
		}
		var nextDeleted *time.Time
		if !add {
			t := oc.now
			nextDeleted = &t
		}
		if _, err := tx.Exec(ctx, `
			UPDATE card_assignees
			SET updated_hlc = $1, updated_actor_id = $2, deleted_at = $3
			WHERE card_id = $4 AND user_id = $5 AND board_id = $6
		`, oc.packedHLC, oc.actorID, nextDeleted, p.CardID, p.AssigneeUserID, oc.boardID); err != nil {
			return opOutcome{}, fmt.Errorf("update card_assignee: %w", err)
		}
		ca.UpdatedHLC = oc.hlcWire
		ca.UpdatedActorID = oc.actorID
		ca.DeletedAt = nextDeleted
	} else {
		var nextDeleted *time.Time
		if !add {
			t := oc.now
			nextDeleted = &t
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO card_assignees (board_id, card_id, user_id, updated_hlc, updated_actor_id, created_at, deleted_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			RETURNING created_at
		`, oc.boardID, p.CardID, p.AssigneeUserID, oc.packedHLC, oc.actorID, oc.now, nextDeleted).Scan(&ca.CreatedAt); err != nil {
			return opOutcome{}, fmt.Errorf("insert card_assignee: %w", err)
		}
		ca.BoardID = oc.boardID
		ca.CardID = p.CardID
		ca.UserID = p.AssigneeUserID
		ca.UpdatedHLC = oc.hlcWire
		ca.UpdatedActorID = oc.actorID
		ca.DeletedAt = nextDeleted
	}

	evType := model.EventCardAssigneeAdded
	if !add {
		evType = model.EventCardAssigneeRemoved
	}

	var notifications []stagedNotification
	if add && !wasActive && p.AssigneeUserID != oc.callerUserID {
		cid := p.CardID
		notifications = append(notifications, stagedNotification{
			UserID: p.AssigneeUserID,
			CardID: &cid,
			Type:   model.NotificationCardAssigned,
			Payload: map[string]any{
				"cardTitle": cardTitle,
			},
		})
	}

	var activities []stagedActivity
	if (add && !wasActive) || (!add && wasActive) {
		assigneeName, err := lookupUserNameTx(ctx, tx, p.AssigneeUserID)
		if err != nil {
			return opOutcome{}, err
		}
		actType := model.ActivityAssigneeAdded
		if !add {
			actType = model.ActivityAssigneeRemoved
		}
		activities = append(activities, stagedActivity{
			CardID: p.CardID,
			Action: actType,
			Payload: map[string]any{
				"assigneeUserId": p.AssigneeUserID,
				"assigneeName":   assigneeName,
			},
		})
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    evType,
			Payload: map[string]any{"cardAssignee": ca},
		}},
		notifications: notifications,
		activities:    activities,
	}, nil
}
