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

func handleListCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		ListID   uuid.UUID `json:"listId"`
		Title    string    `json:"title"`
		Color    *string   `json:"color"`
		Position float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.ListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: listId is required", ErrInvalidPayload)
	}
	title, err := validateTitle(p.Title)
	if err != nil {
		return opOutcome{}, err
	}
	color, err := validateOptionalHexColor(p.Color)
	if err != nil {
		return opOutcome{}, err
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	// Check duplicate client UUID gracefully.
	if existing, exists, err := scanListForUpdate(ctx, tx, oc.boardID, p.ListID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var list model.List
	err = tx.QueryRow(ctx, `
		INSERT INTO lists (
			id, board_id, title, color, is_done, position,
			placement_hlc, placement_actor_id,
			title_hlc, title_actor_id,
			color_hlc, color_actor_id,
			is_done_hlc, is_done_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, false, $5, $6, $7, $6, $7, $6, $7, $6, $7, $8, $8)
		RETURNING id, board_id, title, color, is_done, position, created_at, updated_at, deleted_at
	`, p.ListID, oc.boardID, title, color, p.Position, oc.packedHLC, oc.actorID, oc.now).Scan(
		&list.ID, &list.BoardID, &list.Title, &list.Color, &list.IsDone, &list.Position,
		&list.CreatedAt, &list.UpdatedAt, &list.DeletedAt,
	)
	if err != nil {
		return opOutcome{}, fmt.Errorf("insert list: %w", err)
	}
	list.PlacementHLC, list.PlacementActorID = oc.hlcWire, oc.actorID
	list.TitleHLC, list.TitleActorID = oc.hlcWire, oc.actorID
	list.ColorHLC, list.ColorActorID = oc.hlcWire, oc.actorID
	list.IsDoneHLC, list.IsDoneActorID = oc.hlcWire, oc.actorID

	events := []stagedEvent{{
		Type:    model.EventListCreated,
		Payload: map[string]any{"list": list},
	}}

	rebalancedEvent, rebalanced, err := maybeRebalanceBoardLists(ctx, tx, oc.boardID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, rebalanced: rebalanced}, nil
}

func handleListUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		ListID uuid.UUID        `json:"listId"`
		Title  Optional[string] `json:"title"`
		Color  Optional[string] `json:"color"`
		IsDone Optional[bool]   `json:"isDone"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.ListID == uuid.Nil || (!p.Title.Set && !p.Color.Set && !p.IsDone.Set) {
		return opOutcome{}, fmt.Errorf("%w: listId and at least one field are required", ErrInvalidPayload)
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
	var newColor *string
	if p.Color.Set {
		var err error
		if newColor, err = validateOptionalHexColor(p.Color.Value); err != nil {
			return opOutcome{}, err
		}
	}
	var newIsDone bool
	if p.IsDone.Set {
		if p.IsDone.Value == nil {
			return opOutcome{}, fmt.Errorf("%w: isDone cannot be null", ErrInvalidPayload)
		}
		newIsDone = *p.IsDone.Value
	}

	cur, pHLC, tHLC, cHLC, dHLC, isArchive, exists, err := scanListRawForUpdate(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if isArchive {
		return opOutcome{}, fmt.Errorf("%w: cannot modify system archive list", ErrInvalidPayload)
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	anyWon := false
	if p.Title.Set && hlc.Wins(oc.packedHLC, oc.actorID, tHLC, cur.TitleActorID) {
		cur.Title = newTitle
		tHLC = oc.packedHLC
		cur.TitleHLC = oc.hlcWire
		cur.TitleActorID = oc.actorID
		anyWon = true
	}
	if p.Color.Set && hlc.Wins(oc.packedHLC, oc.actorID, cHLC, cur.ColorActorID) {
		cur.Color = newColor
		cHLC = oc.packedHLC
		cur.ColorHLC = oc.hlcWire
		cur.ColorActorID = oc.actorID
		anyWon = true
	}
	if p.IsDone.Set && hlc.Wins(oc.packedHLC, oc.actorID, dHLC, cur.IsDoneActorID) {
		cur.IsDone = newIsDone
		dHLC = oc.packedHLC
		cur.IsDoneHLC = oc.hlcWire
		cur.IsDoneActorID = oc.actorID
		anyWon = true
	}

	if !anyWon {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}
	_ = pHLC

	if err := tx.QueryRow(ctx, `
		UPDATE lists
		SET title = $1, title_hlc = $2, title_actor_id = $3,
		    color = $4, color_hlc = $5, color_actor_id = $6,
		    is_done = $7, is_done_hlc = $8, is_done_actor_id = $9,
		    updated_at = $10
		WHERE id = $11 AND board_id = $12
		RETURNING updated_at
	`, cur.Title, tHLC, cur.TitleActorID,
		cur.Color, cHLC, cur.ColorActorID,
		cur.IsDone, dHLC, cur.IsDoneActorID,
		oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update list: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventListUpdated,
			Payload: map[string]any{"list": cur},
		}},
	}, nil
}

func handleListMoved(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		ListID   uuid.UUID `json:"listId"`
		Position float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.ListID == uuid.Nil || !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: listId and positive position are required", ErrInvalidPayload)
	}

	cur, pHLC, _, _, _, isArchive, exists, err := scanListRawForUpdate(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if isArchive {
		return opOutcome{}, fmt.Errorf("%w: cannot move system archive list", ErrInvalidPayload)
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
		UPDATE lists
		SET position = $1, placement_hlc = $2, placement_actor_id = $3, updated_at = $4
		WHERE id = $5 AND board_id = $6
		RETURNING updated_at
	`, cur.Position, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("move list: %w", err)
	}

	events := []stagedEvent{{
		Type:    model.EventListMoved,
		Payload: map[string]any{"list": cur},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceBoardLists(ctx, tx, oc.boardID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, rebalanced: rebalanced}, nil
}

func handleListDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		ListID uuid.UUID `json:"listId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.ListID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: listId is required", ErrInvalidPayload)
	}

	cur, _, _, _, _, isArchive, exists, err := scanListRawForUpdate(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if isArchive {
		return opOutcome{}, fmt.Errorf("%w: cannot delete system archive list", ErrInvalidPayload)
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE lists
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete list: %w", err)
	}

	// Cascade soft-delete to all active cards in this list (and their children) inside the same tx
	// so offline CARD_UPDATED / CARD_MOVED ops cannot produce orphaned events or resurrect cards.
	rows, err := tx.Query(ctx, `
		UPDATE cards
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2 AND list_id = $3 AND deleted_at IS NULL
		RETURNING id
	`, oc.now, oc.boardID, cur.ID)
	if err != nil {
		return opOutcome{}, fmt.Errorf("cascade soft-delete list cards: %w", err)
	}
	var deletedCardIDs []uuid.UUID
	for rows.Next() {
		var cid uuid.UUID
		if err := rows.Scan(&cid); err != nil {
			rows.Close()
			return opOutcome{}, fmt.Errorf("scan cascade deleted card id: %w", err)
		}
		deletedCardIDs = append(deletedCardIDs, cid)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return opOutcome{}, fmt.Errorf("iterate cascade deleted card ids: %w", err)
	}
	if err := cascadeSoftDeleteCardsChildrenTx(ctx, tx, oc.boardID, deletedCardIDs, oc.now); err != nil {
		return opOutcome{}, err
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventListDeleted,
			Payload: map[string]any{
				"listId":    cur.ID,
				"deletedAt": cur.DeletedAt,
			},
		}},
	}, nil
}

const maxBulkArchiveCards = 500

func handleListCardsArchived(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		ListID  uuid.UUID   `json:"listId"`
		CardIDs []uuid.UUID `json:"cardIds"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.ListID == uuid.Nil || len(p.CardIDs) == 0 {
		return opOutcome{}, fmt.Errorf("%w: listId and non-empty cardIds are required", ErrInvalidPayload)
	}
	if len(p.CardIDs) > maxBulkArchiveCards {
		return opOutcome{}, fmt.Errorf("%w: cardIds cannot exceed %d entries", ErrInvalidPayload, maxBulkArchiveCards)
	}

	dedupIDs := make([]uuid.UUID, 0, len(p.CardIDs))
	seen := make(map[uuid.UUID]struct{}, len(p.CardIDs))
	for _, cid := range p.CardIDs {
		if cid == uuid.Nil {
			return opOutcome{}, fmt.Errorf("%w: cardIds cannot contain nil UUID", ErrInvalidPayload)
		}
		if _, dup := seen[cid]; dup {
			continue
		}
		seen[cid] = struct{}{}
		dedupIDs = append(dedupIDs, cid)
	}

	// Canonical lock order: target list (FOR UPDATE) -> hidden archive list (FOR SHARE) -> cards (ORDER BY id ASC FOR UPDATE).
	cur, _, _, _, _, isArchive, exists, err := scanListRawForUpdate(ctx, tx, oc.boardID, p.ListID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if isArchive {
		return opOutcome{}, fmt.Errorf("%w: cannot bulk-archive system archive list", ErrInvalidPayload)
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if !cur.IsDone {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	archiveListID, err := ensureArchiveListIDTx(ctx, tx, oc.boardID, oc.now)
	if err != nil {
		return opOutcome{}, err
	}

	rows, err := tx.Query(ctx, `
		SELECT id, archived_hlc, archived_actor_id
		FROM cards
		WHERE board_id = $1 AND list_id = $2 AND id = ANY($3)
		  AND deleted_at IS NULL AND archived_at IS NULL
		ORDER BY id ASC
		FOR UPDATE
	`, oc.boardID, cur.ID, dedupIDs)
	if err != nil {
		return opOutcome{}, fmt.Errorf("lock cards for bulk archive: %w", err)
	}
	eligibleIDs := make([]uuid.UUID, 0, len(dedupIDs))
	for rows.Next() {
		var cid uuid.UUID
		var archivedHLC int64
		var archivedActorID string
		if err := rows.Scan(&cid, &archivedHLC, &archivedActorID); err != nil {
			rows.Close()
			return opOutcome{}, fmt.Errorf("scan bulk archive card: %w", err)
		}
		if hlc.Wins(oc.packedHLC, oc.actorID, archivedHLC, archivedActorID) {
			eligibleIDs = append(eligibleIDs, cid)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return opOutcome{}, fmt.Errorf("iterate bulk archive cards: %w", err)
	}

	if len(eligibleIDs) == 0 {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	if _, err := tx.Exec(ctx, `
		UPDATE cards
		SET list_id = $1, prev_list_id = $2, list_changed_at = $3,
		    archived_at = $3, archived_hlc = $4, archived_actor_id = $5,
		    updated_at = $3
		WHERE board_id = $6 AND id = ANY($7)
	`, archiveListID, cur.ID, oc.now, oc.packedHLC, oc.actorID, oc.boardID, eligibleIDs); err != nil {
		return opOutcome{}, fmt.Errorf("bulk archive cards: %w", err)
	}

	activities := make([]stagedActivity, 0, len(eligibleIDs))
	for _, cid := range eligibleIDs {
		activities = append(activities, stagedActivity{
			CardID: cid,
			Action: model.ActivityCardArchived,
			Payload: map[string]any{
				"fromListId":    cur.ID,
				"fromListTitle": cur.Title,
			},
		})
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventListCardsArchived,
			Payload: map[string]any{
				"listId":     cur.ID,
				"cardIds":    eligibleIDs,
				"archivedAt": oc.now,
			},
		}},
		activities: activities,
	}, nil
}

// maybeRebalanceBoardLists checks adjacent gaps across active lists on the board;
// if < 0.0001, resets positions to 65536*(i+1) WITHOUT modifying placement_hlc or placement_actor_id.
func maybeRebalanceBoardLists(ctx context.Context, tx pgx.Tx, boardID uuid.UUID) (stagedEvent, bool, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, position
		FROM lists
		WHERE board_id = $1 AND deleted_at IS NULL AND is_archive = false
		ORDER BY position ASC, id ASC
		FOR UPDATE
	`, boardID)
	if err != nil {
		return stagedEvent{}, false, fmt.Errorf("lock lists for rebalance check: %w", err)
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
			UPDATE lists SET position = $1 WHERE id = $2 AND board_id = $3
		`, it.Position, it.ID, boardID); err != nil {
			return stagedEvent{}, false, fmt.Errorf("rebalance list position: %w", err)
		}
	}

	return stagedEvent{
		Type: model.EventListRebalanced,
		Payload: map[string]any{
			"scope":     "lists",
			"positions": rebalanced,
		},
	}, true, nil
}

func scanListForUpdate(ctx context.Context, tx pgx.Tx, boardID, listID uuid.UUID) (model.List, bool, error) {
	l, _, _, _, _, _, exists, err := scanListRawForUpdate(ctx, tx, boardID, listID)
	return l, exists, err
}

func scanListRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, listID uuid.UUID) (model.List, int64, int64, int64, int64, bool, bool, error) {
	var l model.List
	var pHLC, tHLC, cHLC, dHLC int64
	var isArchive bool
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, title, color, is_done, position,
		       placement_hlc, placement_actor_id,
		       title_hlc, title_actor_id,
		       color_hlc, color_actor_id,
		       is_done_hlc, is_done_actor_id,
		       is_archive,
		       created_at, updated_at, deleted_at
		FROM lists
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, listID, boardID).Scan(
		&l.ID, &l.BoardID, &l.Title, &l.Color, &l.IsDone, &l.Position,
		&pHLC, &l.PlacementActorID,
		&tHLC, &l.TitleActorID,
		&cHLC, &l.ColorActorID,
		&dHLC, &l.IsDoneActorID,
		&isArchive,
		&l.CreatedAt, &l.UpdatedAt, &l.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.List{}, 0, 0, 0, 0, false, false, nil
	}
	if err != nil {
		return model.List{}, 0, 0, 0, 0, false, false, fmt.Errorf("lock list: %w", err)
	}
	l.PlacementHLC, _ = hlc.FormatPacked(pHLC)
	l.TitleHLC, _ = hlc.FormatPacked(tHLC)
	l.ColorHLC, _ = hlc.FormatPacked(cHLC)
	l.IsDoneHLC, _ = hlc.FormatPacked(dHLC)
	return l, pHLC, tHLC, cHLC, dHLC, isArchive, true, nil
}

// ensureArchiveListIDTx resolves or lazily creates the board's hidden system archive list
// inside the caller's transaction.
func ensureArchiveListIDTx(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, now time.Time) (uuid.UUID, error) {
	var archiveID uuid.UUID
	err := tx.QueryRow(ctx, `
		SELECT id
		FROM lists
		WHERE board_id = $1 AND is_archive = true AND deleted_at IS NULL
		FOR SHARE
	`, boardID).Scan(&archiveID)
	if err == nil {
		return archiveID, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, fmt.Errorf("lookup archive list: %w", err)
	}

	newID := uuid.New()
	_, err = tx.Exec(ctx, `
		INSERT INTO lists (
			id, board_id, title, color, position,
			placement_hlc, placement_actor_id,
			title_hlc, title_actor_id,
			color_hlc, color_actor_id,
			is_archive, created_at, updated_at
		) VALUES (
			$1, $2, '__archive__', NULL, 1,
			0, 'system', 0, 'system', 0, 'system',
			true, $3, $3
		)
		ON CONFLICT (board_id) WHERE is_archive = true AND deleted_at IS NULL DO NOTHING
	`, newID, boardID, now)
	if err != nil {
		return uuid.Nil, fmt.Errorf("create archive list: %w", err)
	}

	if err := tx.QueryRow(ctx, `
		SELECT id
		FROM lists
		WHERE board_id = $1 AND is_archive = true AND deleted_at IS NULL
		FOR SHARE
	`, boardID).Scan(&archiveID); err != nil {
		return uuid.Nil, fmt.Errorf("reload archive list: %w", err)
	}
	return archiveID, nil
}
