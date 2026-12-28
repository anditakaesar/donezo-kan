package notifications

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/model"
)

const (
	DefaultLimit = 30
	MaxLimit     = 100
)

var (
	ErrInvalidCursor = errors.New("invalid notifications cursor")
	ErrNotFound      = errors.New("notification not found")
)

// Page represents a cursor-paginated notification inbox response.
type Page struct {
	Notifications []model.Notification `json:"notifications"`
	NextCursor    string               `json:"nextCursor,omitempty"`
	UnreadCount   int64                `json:"unreadCount"`
}

// Service manages per-user in-app notifications.
type Service struct {
	pool *pgxpool.Pool
}

// NewService constructs a notifications Service backed by PostgreSQL.
func NewService(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool}
}

// List returns cursor-paginated notifications for userID ordered newest-first, along with unreadCount.
func (s *Service) List(ctx context.Context, userID uuid.UUID, cursor string, limit int) (Page, error) {
	if limit <= 0 {
		limit = DefaultLimit
	}
	if limit > MaxLimit {
		limit = MaxLimit
	}

	var unreadCount int64
	if err := s.pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = false
	`, userID).Scan(&unreadCount); err != nil {
		return Page{}, fmt.Errorf("count unread notifications: %w", err)
	}

	var (
		rows pgx.Rows
		err  error
	)
	if strings.TrimSpace(cursor) == "" {
		rows, err = s.pool.Query(ctx, `
			SELECT id, user_id, actor_user_id, board_id, card_id, type, payload, is_read, created_at
			FROM notifications
			WHERE user_id = $1
			ORDER BY created_at DESC, id DESC
			LIMIT $2
		`, userID, limit+1)
	} else {
		cursorTime, cursorID, parseErr := decodeCursor(cursor)
		if parseErr != nil {
			return Page{}, ErrInvalidCursor
		}
		rows, err = s.pool.Query(ctx, `
			SELECT id, user_id, actor_user_id, board_id, card_id, type, payload, is_read, created_at
			FROM notifications
			WHERE user_id = $1
			  AND (created_at, id) < ($2, $3)
			ORDER BY created_at DESC, id DESC
			LIMIT $4
		`, userID, cursorTime, cursorID, limit+1)
	}
	if err != nil {
		return Page{}, fmt.Errorf("query notifications: %w", err)
	}
	defer rows.Close()

	items := make([]model.Notification, 0)
	var hasMore bool
	for rows.Next() {
		var n model.Notification
		if err := rows.Scan(&n.ID, &n.UserID, &n.ActorUserID, &n.BoardID, &n.CardID, &n.Type, &n.Payload, &n.IsRead, &n.CreatedAt); err != nil {
			return Page{}, fmt.Errorf("scan notification: %w", err)
		}
		if len(items) == limit {
			hasMore = true
			break
		}
		items = append(items, n)
	}
	if err := rows.Err(); err != nil {
		return Page{}, err
	}

	var nextCursor string
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		nextCursor = encodeCursor(last.CreatedAt, last.ID)
	}

	return Page{
		Notifications: items,
		NextCursor:    nextCursor,
		UnreadCount:   unreadCount,
	}, nil
}

// MarkRead marks either all notifications or specific notification IDs belonging to userID as read.
func (s *Service) MarkRead(ctx context.Context, userID uuid.UUID, ids []uuid.UUID, markAll bool) (int64, error) {
	if markAll {
		tag, err := s.pool.Exec(ctx, `
			UPDATE notifications
			SET is_read = true
			WHERE user_id = $1 AND is_read = false
		`, userID)
		if err != nil {
			return 0, fmt.Errorf("mark all notifications read: %w", err)
		}
		return tag.RowsAffected(), nil
	}

	if len(ids) == 0 {
		return 0, nil
	}

	tag, err := s.pool.Exec(ctx, `
		UPDATE notifications
		SET is_read = true
		WHERE user_id = $1 AND id = ANY($2) AND is_read = false
	`, userID, ids)
	if err != nil {
		return 0, fmt.Errorf("mark notifications read: %w", err)
	}
	return tag.RowsAffected(), nil
}

// GetByIDForUser fetches a single notification strictly owned by userID (used by PG LISTEN fan-out).
func (s *Service) GetByIDForUser(ctx context.Context, userID, notificationID uuid.UUID) (model.Notification, error) {
	var n model.Notification
	err := s.pool.QueryRow(ctx, `
		SELECT id, user_id, actor_user_id, board_id, card_id, type, payload, is_read, created_at
		FROM notifications
		WHERE id = $1 AND user_id = $2
	`, notificationID, userID).Scan(
		&n.ID, &n.UserID, &n.ActorUserID, &n.BoardID, &n.CardID, &n.Type, &n.Payload, &n.IsRead, &n.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Notification{}, ErrNotFound
	}
	if err != nil {
		return model.Notification{}, fmt.Errorf("get notification by id: %w", err)
	}
	return n, nil
}

func encodeCursor(ts time.Time, id uuid.UUID) string {
	raw := fmt.Sprintf("%d|%s", ts.UTC().UnixNano(), id.String())
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

func decodeCursor(cursor string) (time.Time, uuid.UUID, error) {
	decoded, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return time.Time{}, uuid.Nil, err
	}
	tsPart, idPart, ok := strings.Cut(string(decoded), "|")
	if !ok {
		return time.Time{}, uuid.Nil, ErrInvalidCursor
	}
	var nanos int64
	if _, err := fmt.Sscanf(tsPart, "%d", &nanos); err != nil {
		return time.Time{}, uuid.Nil, err
	}
	id, err := uuid.Parse(idPart)
	if err != nil {
		return time.Time{}, uuid.Nil, err
	}
	return time.Unix(0, nanos).UTC(), id, nil
}
