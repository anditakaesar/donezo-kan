package notifications

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
)

const (
	dueSoonAdvisoryLockID  = int64(789456123003)
	DefaultDueSoonInterval = 15 * time.Minute
	DueSoonWindow          = 24 * time.Hour
	userEventsChannel      = "user_events"
)

// DueSoonStats summarizes a single card_due_soon scan pass.
type DueSoonStats struct {
	Acquired             bool
	CardsScanned         int
	NotificationsCreated int
}

// DueSoonScanner periodically scans for incomplete active cards due within 24 hours,
// emits deduplicated card_due_soon notifications, and wakes live WebSocket listeners.
type DueSoonScanner struct {
	pool     *pgxpool.Pool
	logger   *slog.Logger
	interval time.Duration
	window   time.Duration
	now      func() time.Time
}

// NewDueSoonScanner constructs a periodic card_due_soon notification scanner.
func NewDueSoonScanner(pool *pgxpool.Pool, logger *slog.Logger) *DueSoonScanner {
	if logger == nil {
		logger = slog.Default()
	}
	return &DueSoonScanner{
		pool:     pool,
		logger:   logger,
		interval: DefaultDueSoonInterval,
		window:   DueSoonWindow,
		now:      func() time.Time { return time.Now().UTC() },
	}
}

// Start runs the scanner on a 15-minute schedule until ctx is cancelled.
func (s *DueSoonScanner) Start(ctx context.Context) {
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			stats, err := s.RunOnce(ctx)
			if err != nil {
				s.logger.Error("due-soon scan failed", "error", err)
				continue
			}
			if stats.Acquired && stats.NotificationsCreated > 0 {
				s.logger.Info("due-soon scan completed",
					"cardsScanned", stats.CardsScanned,
					"notificationsCreated", stats.NotificationsCreated,
				)
			}
		}
	}
}

type dueSoonCard struct {
	CardID        uuid.UUID
	BoardID       uuid.UUID
	Title         string
	CreatorUserID *uuid.UUID
	DueDate       time.Time
}

// RunOnce executes a single advisory-locked pass for cards due within the configured window.
func (s *DueSoonScanner) RunOnce(ctx context.Context) (DueSoonStats, error) {
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return DueSoonStats{}, fmt.Errorf("acquire connection for due-soon lock: %w", err)
	}
	defer conn.Release()

	var acquired bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, dueSoonAdvisoryLockID).Scan(&acquired); err != nil {
		return DueSoonStats{}, fmt.Errorf("try due-soon advisory lock: %w", err)
	}
	if !acquired {
		return DueSoonStats{Acquired: false}, nil
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, dueSoonAdvisoryLockID)
	}()

	now := s.now()
	cutoff := now.Add(s.window)
	stats := DueSoonStats{Acquired: true}

	rows, err := s.pool.Query(ctx, `
		SELECT c.id, c.board_id, c.title, c.creator_user_id, c.due_date
		FROM cards c
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		JOIN boards b ON b.id = c.board_id AND b.deleted_at IS NULL
		JOIN projects p ON p.id = b.project_id AND p.deleted_at IS NULL
		WHERE c.deleted_at IS NULL
		  AND c.archived_at IS NULL
		  AND c.is_due_completed = false
		  AND c.due_date IS NOT NULL
		  AND c.due_date > $1
		  AND c.due_date <= $2
	`, now, cutoff)
	if err != nil {
		return stats, fmt.Errorf("query due-soon cards: %w", err)
	}

	var cards []dueSoonCard
	for rows.Next() {
		var c dueSoonCard
		if err := rows.Scan(&c.CardID, &c.BoardID, &c.Title, &c.CreatorUserID, &c.DueDate); err != nil {
			rows.Close()
			return stats, fmt.Errorf("scan due-soon card: %w", err)
		}
		cards = append(cards, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return stats, err
	}

	stats.CardsScanned = len(cards)
	for _, c := range cards {
		created, err := s.notifyCardDueSoon(ctx, c, now)
		if err != nil {
			return stats, err
		}
		stats.NotificationsCreated += created
	}
	return stats, nil
}

func (s *DueSoonScanner) notifyCardDueSoon(ctx context.Context, card dueSoonCard, now time.Time) (int, error) {
	dueStr := card.DueDate.UTC().Format(time.RFC3339)
	created := 0

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		seen := make(map[uuid.UUID]bool)
		var recipients []uuid.UUID

		// 1. Active card assignees
		rows, err := tx.Query(ctx, `
			SELECT ca.user_id
			FROM card_assignees ca
			JOIN users u ON u.id = ca.user_id AND u.is_deactivated = false
			WHERE ca.board_id = $1 AND ca.card_id = $2 AND ca.deleted_at IS NULL
		`, card.BoardID, card.CardID)
		if err != nil {
			return fmt.Errorf("query assignees for due-soon card: %w", err)
		}
		for rows.Next() {
			var uid uuid.UUID
			if err := rows.Scan(&uid); err != nil {
				rows.Close()
				return err
			}
			if !seen[uid] {
				seen[uid] = true
				recipients = append(recipients, uid)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		// 2. Subscribed card creator (respecting user_preferences.subscribe_to_own_cards)
		if card.CreatorUserID != nil && !seen[*card.CreatorUserID] {
			var eligible bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1
					FROM users u
					LEFT JOIN user_preferences up ON up.user_id = u.id
					WHERE u.id = $1
					  AND u.is_deactivated = false
					  AND COALESCE(up.subscribe_to_own_cards, true) = true
				)
			`, *card.CreatorUserID).Scan(&eligible); err != nil {
				return fmt.Errorf("check creator due-soon eligibility: %w", err)
			}
			if eligible {
				seen[*card.CreatorUserID] = true
				recipients = append(recipients, *card.CreatorUserID)
			}
		}

		if len(recipients) == 0 {
			return nil
		}

		payloadBytes, err := json.Marshal(map[string]any{
			"cardTitle": card.Title,
			"dueDate":   dueStr,
		})
		if err != nil {
			return fmt.Errorf("marshal card_due_soon payload: %w", err)
		}

		for _, uid := range recipients {
			// Verify effective board access before notifying.
			if _, ok, err := auth.ResolveBoardAccess(ctx, tx, card.BoardID, uid); err != nil {
				return err
			} else if !ok {
				continue
			}

			// Deduplicate per (user_id, card_id, dueDate) so repeated 15-minute passes never spam.
			var alreadyNotified bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1
					FROM notifications
					WHERE user_id = $1
					  AND card_id = $2
					  AND type = $3
					  AND payload->>'dueDate' = $4
				)
			`, uid, card.CardID, model.NotificationCardDueSoon, dueStr).Scan(&alreadyNotified); err != nil {
				return fmt.Errorf("check card_due_soon deduplication: %w", err)
			}
			if alreadyNotified {
				continue
			}

			var notifID uuid.UUID
			if err := tx.QueryRow(ctx, `
				INSERT INTO notifications (user_id, actor_user_id, board_id, card_id, type, payload, created_at)
				VALUES ($1, NULL, $2, $3, $4, $5, $6)
				RETURNING id
			`, uid, card.BoardID, card.CardID, model.NotificationCardDueSoon, payloadBytes, now).Scan(&notifID); err != nil {
				return fmt.Errorf("insert card_due_soon notification: %w", err)
			}

			wakeBytes, err := json.Marshal(map[string]string{
				"userId":         uid.String(),
				"notificationId": notifID.String(),
			})
			if err != nil {
				return fmt.Errorf("marshal due-soon user_events wake-up: %w", err)
			}
			if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, userEventsChannel, string(wakeBytes)); err != nil {
				return fmt.Errorf("pg_notify due-soon user_events: %w", err)
			}
			created++
		}
		return nil
	})
	return created, err
}
