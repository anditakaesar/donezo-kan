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

func handleLabelCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		LabelID  uuid.UUID `json:"labelId"`
		Name     string    `json:"name"`
		Color    string    `json:"color"`
		Position float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.LabelID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: labelId is required", ErrInvalidPayload)
	}
	name, err := validateLabelName(p.Name)
	if err != nil {
		return opOutcome{}, err
	}
	color, err := validateRequiredHexColor(p.Color)
	if err != nil {
		return opOutcome{}, err
	}
	if p.Position == 0 {
		p.Position = DefaultGap
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	if existing, _, _, exists, err := scanLabelRawForUpdate(ctx, tx, oc.boardID, p.LabelID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var lb model.Label
	if err := tx.QueryRow(ctx, `
		INSERT INTO labels (
			id, board_id, name, color, position,
			placement_hlc, placement_actor_id,
			meta_hlc, meta_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $7, $8, $8)
		RETURNING id, board_id, name, color, position, created_at, updated_at, deleted_at
	`, p.LabelID, oc.boardID, name, color, p.Position, oc.packedHLC, oc.actorID, oc.now).Scan(
		&lb.ID, &lb.BoardID, &lb.Name, &lb.Color, &lb.Position, &lb.CreatedAt, &lb.UpdatedAt, &lb.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert label: %w", err)
	}
	lb.PlacementHLC, lb.PlacementActorID = oc.hlcWire, oc.actorID
	lb.MetaHLC, lb.MetaActorID = oc.hlcWire, oc.actorID

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventLabelCreated,
			Payload: map[string]any{"label": lb},
		}},
	}, nil
}

func handleLabelUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		LabelID  uuid.UUID         `json:"labelId"`
		Name     Optional[string]  `json:"name"`
		Color    Optional[string]  `json:"color"`
		Position Optional[float64] `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.LabelID == uuid.Nil || (!p.Name.Set && !p.Color.Set && !p.Position.Set) {
		return opOutcome{}, fmt.Errorf("%w: labelId and at least one field are required", ErrInvalidPayload)
	}

	var newName, newColor string
	if p.Name.Set {
		if p.Name.Value == nil {
			return opOutcome{}, fmt.Errorf("%w: name cannot be null", ErrInvalidPayload)
		}
		var err error
		if newName, err = validateLabelName(*p.Name.Value); err != nil {
			return opOutcome{}, err
		}
	}
	if p.Color.Set {
		if p.Color.Value == nil {
			return opOutcome{}, fmt.Errorf("%w: color cannot be null", ErrInvalidPayload)
		}
		var err error
		if newColor, err = validateRequiredHexColor(*p.Color.Value); err != nil {
			return opOutcome{}, err
		}
	}
	if p.Position.Set {
		if p.Position.Value == nil || !IsValidPosition(*p.Position.Value) {
			return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
		}
	}

	cur, pHLC, mHLC, exists, err := scanLabelRawForUpdate(ctx, tx, oc.boardID, p.LabelID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	anyWon := false
	if (p.Name.Set || p.Color.Set) && hlc.Wins(oc.packedHLC, oc.actorID, mHLC, cur.MetaActorID) {
		if p.Name.Set {
			cur.Name = newName
		}
		if p.Color.Set {
			cur.Color = newColor
		}
		mHLC = oc.packedHLC
		cur.MetaHLC = oc.hlcWire
		cur.MetaActorID = oc.actorID
		anyWon = true
	}
	if p.Position.Set && hlc.Wins(oc.packedHLC, oc.actorID, pHLC, cur.PlacementActorID) {
		cur.Position = *p.Position.Value
		pHLC = oc.packedHLC
		cur.PlacementHLC = oc.hlcWire
		cur.PlacementActorID = oc.actorID
		anyWon = true
	}

	if !anyWon {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE labels
		SET name = $1, color = $2, meta_hlc = $3, meta_actor_id = $4,
		    position = $5, placement_hlc = $6, placement_actor_id = $7,
		    updated_at = $8
		WHERE id = $9 AND board_id = $10
		RETURNING updated_at
	`, cur.Name, cur.Color, mHLC, cur.MetaActorID, cur.Position, pHLC, cur.PlacementActorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update label: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventLabelUpdated,
			Payload: map[string]any{"label": cur},
		}},
	}, nil
}

func handleLabelDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		LabelID uuid.UUID `json:"labelId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.LabelID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: labelId is required", ErrInvalidPayload)
	}

	cur, _, _, exists, err := scanLabelRawForUpdate(ctx, tx, oc.boardID, p.LabelID)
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
		UPDATE labels
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete label: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE card_labels
		SET deleted_at = $1
		WHERE board_id = $2 AND label_id = $3 AND deleted_at IS NULL
	`, oc.now, oc.boardID, cur.ID); err != nil {
		return opOutcome{}, fmt.Errorf("cascade soft-delete label card_labels: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventLabelDeleted,
			Payload: map[string]any{
				"labelId":   cur.ID,
				"deletedAt": cur.DeletedAt,
			},
		}},
	}, nil
}

// handleCardLabelToggled implements LWW-Element-Set semantics on card_labels:
// re-attaching a previously detached label succeeds when incoming (hlc, actorId) beats stored.
func handleCardLabelToggled(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage, attach bool) (opOutcome, error) {
	var p struct {
		CardID  uuid.UUID `json:"cardId"`
		LabelID uuid.UUID `json:"labelId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CardID == uuid.Nil || p.LabelID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: cardId and labelId are required", ErrInvalidPayload)
	}

	// Share-lock parent card and label on the same board.
	cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !cardActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}
	labelName, labelColor, labelActive, err := ensureLabelActiveShareLock(ctx, tx, oc.boardID, p.LabelID)
	if err != nil {
		return opOutcome{}, err
	}
	if !labelActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	var (
		cl        model.CardLabel
		storedHLC int64
	)
	err = tx.QueryRow(ctx, `
		SELECT board_id, card_id, label_id, updated_hlc, updated_actor_id, created_at, deleted_at
		FROM card_labels
		WHERE card_id = $1 AND label_id = $2 AND board_id = $3
		FOR UPDATE
	`, p.CardID, p.LabelID, oc.boardID).Scan(
		&cl.BoardID, &cl.CardID, &cl.LabelID, &storedHLC, &cl.UpdatedActorID, &cl.CreatedAt, &cl.DeletedAt,
	)
	existed := true
	if errors.Is(err, pgx.ErrNoRows) {
		existed = false
	} else if err != nil {
		return opOutcome{}, fmt.Errorf("lock card_label: %w", err)
	}

	wasActive := existed && cl.DeletedAt == nil

	if existed {
		cl.UpdatedHLC, _ = hlc.FormatPacked(storedHLC)
		if !hlc.Wins(oc.packedHLC, oc.actorID, storedHLC, cl.UpdatedActorID) {
			return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cl}, nil
		}
		var nextDeleted *time.Time
		if !attach {
			t := oc.now
			nextDeleted = &t
		}
		if _, err := tx.Exec(ctx, `
			UPDATE card_labels
			SET updated_hlc = $1, updated_actor_id = $2, deleted_at = $3
			WHERE card_id = $4 AND label_id = $5 AND board_id = $6
		`, oc.packedHLC, oc.actorID, nextDeleted, p.CardID, p.LabelID, oc.boardID); err != nil {
			return opOutcome{}, fmt.Errorf("update card_label: %w", err)
		}
		cl.UpdatedHLC = oc.hlcWire
		cl.UpdatedActorID = oc.actorID
		cl.DeletedAt = nextDeleted
	} else {
		var nextDeleted *time.Time
		if !attach {
			t := oc.now
			nextDeleted = &t
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO card_labels (board_id, card_id, label_id, updated_hlc, updated_actor_id, created_at, deleted_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			RETURNING created_at
		`, oc.boardID, p.CardID, p.LabelID, oc.packedHLC, oc.actorID, oc.now, nextDeleted).Scan(&cl.CreatedAt); err != nil {
			return opOutcome{}, fmt.Errorf("insert card_label: %w", err)
		}
		cl.BoardID = oc.boardID
		cl.CardID = p.CardID
		cl.LabelID = p.LabelID
		cl.UpdatedHLC = oc.hlcWire
		cl.UpdatedActorID = oc.actorID
		cl.DeletedAt = nextDeleted
	}

	evType := model.EventCardLabelAttached
	if !attach {
		evType = model.EventCardLabelDetached
	}

	var activities []stagedActivity
	if (attach && !wasActive) || (!attach && wasActive) {
		actType := model.ActivityLabelAttached
		if !attach {
			actType = model.ActivityLabelDetached
		}
		activities = append(activities, stagedActivity{
			CardID: p.CardID,
			Action: actType,
			Payload: map[string]any{
				"labelId":    p.LabelID,
				"labelName":  labelName,
				"labelColor": labelColor,
			},
		})
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    evType,
			Payload: map[string]any{"cardLabel": cl},
		}},
		activities: activities,
	}, nil
}

func ensureLabelActiveShareLock(ctx context.Context, tx pgx.Tx, boardID, labelID uuid.UUID) (string, string, bool, error) {
	var name, color string
	var deletedAt *time.Time
	err := tx.QueryRow(ctx, `
		SELECT name, color, deleted_at FROM labels WHERE id = $1 AND board_id = $2 FOR SHARE
	`, labelID, boardID).Scan(&name, &color, &deletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, fmt.Errorf("share-lock label: %w", err)
	}
	return name, color, deletedAt == nil, nil
}

func scanLabelRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, labelID uuid.UUID) (model.Label, int64, int64, bool, error) {
	var lb model.Label
	var pHLC, mHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, name, color, position,
		       placement_hlc, placement_actor_id, meta_hlc, meta_actor_id,
		       created_at, updated_at, deleted_at
		FROM labels
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, labelID, boardID).Scan(
		&lb.ID, &lb.BoardID, &lb.Name, &lb.Color, &lb.Position,
		&pHLC, &lb.PlacementActorID, &mHLC, &lb.MetaActorID,
		&lb.CreatedAt, &lb.UpdatedAt, &lb.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Label{}, 0, 0, false, nil
	}
	if err != nil {
		return model.Label{}, 0, 0, false, fmt.Errorf("lock label: %w", err)
	}
	lb.PlacementHLC, _ = hlc.FormatPacked(pHLC)
	lb.MetaHLC, _ = hlc.FormatPacked(mHLC)
	return lb, pHLC, mHLC, true, nil
}
