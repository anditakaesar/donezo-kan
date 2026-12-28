package sync

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
)

const (
	DefaultEventsLimit = 500
	MaxEventsLimit     = 1000
)

// EventsPage is returned by GET /api/boards/{boardId}/events?since={seq}&limit={limit}.
type EventsPage struct {
	Events       []model.BoardEvent `json:"events"`
	HasMore      bool               `json:"hasMore"`
	LastSeq      int64              `json:"lastSeq"`
	ServerTimeMs int64              `json:"serverTimeMs"`
}

// GetBoardEvents returns ordered board_events with seq > sinceSeq, or HistoryExpiredError
// (mapped to HTTP 410 Gone) if sinceSeq < board.min_seq.
func (s *Service) GetBoardEvents(ctx context.Context, boardID, callerUserID uuid.UUID, sinceSeq int64, limit int) (EventsPage, error) {
	if sinceSeq < 0 {
		return EventsPage{}, fmt.Errorf("%w: since must be >= 0", ErrInvalidPayload)
	}
	if limit <= 0 {
		limit = DefaultEventsLimit
	}
	if limit > MaxEventsLimit {
		limit = MaxEventsLimit
	}

	var page EventsPage
	page.Events = make([]model.BoardEvent, 0)
	page.ServerTimeMs = s.nowMs()

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID); err != nil {
			return err
		} else if !ok {
			return ErrForbiddenBoardRead
		}

		var minSeq, lastSeq int64
		err := tx.QueryRow(ctx, `
			SELECT min_seq, last_seq
			FROM boards
			WHERE id = $1 AND deleted_at IS NULL
		`, boardID).Scan(&minSeq, &lastSeq)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrBoardNotFound
		}
		if err != nil {
			return fmt.Errorf("load board watermarks: %w", err)
		}

		if sinceSeq < minSeq {
			return &HistoryExpiredError{MinSeq: minSeq, LastSeq: lastSeq}
		}

		page.LastSeq = lastSeq

		// Fetch limit+1 to determine hasMore cleanly without an extra COUNT query.
		rows, err := tx.Query(ctx, `
			SELECT board_id, seq, type, payload, actor_user_id, client_id, created_at
			FROM board_events
			WHERE board_id = $1 AND seq > $2
			ORDER BY seq ASC
			LIMIT $3
		`, boardID, sinceSeq, limit+1)
		if err != nil {
			return fmt.Errorf("query board_events: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var ev model.BoardEvent
			if err := rows.Scan(&ev.BoardID, &ev.Seq, &ev.Type, &ev.Payload, &ev.ActorUserID, &ev.ClientID, &ev.CreatedAt); err != nil {
				return fmt.Errorf("scan board_event: %w", err)
			}
			if len(page.Events) == limit {
				page.HasMore = true
				break
			}
			page.Events = append(page.Events, ev)
		}
		return rows.Err()
	})
	if err != nil {
		return EventsPage{}, err
	}
	return page, nil
}
