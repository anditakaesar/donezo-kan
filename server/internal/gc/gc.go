package gc

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/storage"
)

const (
	gcAdvisoryLockID          = int64(789456123002)
	ProcessedOpsRetention     = 48 * time.Hour
	BoardEventsRetention      = 30 * 24 * time.Hour
	TombstoneRetention        = 30 * 24 * time.Hour
	RevokedTokenGraceWindow   = 7 * 24 * time.Hour
	NotificationReadRetention = 90 * 24 * time.Hour
	NotificationMaxRetention  = 180 * 24 * time.Hour
	DefaultGCInterval         = time.Hour
)

// Observer receives optional GC metrics hooks.
type Observer interface {
	OnGCPruned(category string, count int64)
}

type noopObserver struct{}

func (noopObserver) OnGCPruned(string, int64) {}

// Stats summarizes rows pruned in a single GC pass.
type Stats struct {
	Acquired             bool
	ProcessedOpsDeleted  int64
	BoardEventsDeleted   int64
	BoardsAdvancedMinSeq int64
	TombstonesDeleted    int64
	BoardsDeleted        int64
	ProjectsDeleted      int64
	NotificationsDeleted int64
	SessionsDeleted      int64
	AuthTokensDeleted    int64
	SSOStatesDeleted     int64
	BlobsDeleted         int64
}

// Worker runs periodic retention, watermark advancement, and tombstone pruning.
type Worker struct {
	pool     *pgxpool.Pool
	store    storage.Store
	logger   *slog.Logger
	observer Observer
	interval time.Duration
	now      func() time.Time
}

// NewWorker constructs a GC Worker.
func NewWorker(pool *pgxpool.Pool, logger *slog.Logger, observer Observer) *Worker {
	if logger == nil {
		logger = slog.Default()
	}
	if observer == nil {
		observer = noopObserver{}
	}
	return &Worker{
		pool:     pool,
		logger:   logger,
		observer: observer,
		interval: DefaultGCInterval,
		now:      func() time.Time { return time.Now().UTC() },
	}
}

// WithBlobStore attaches an attachment storage backend so GC drains pending_blob_deletions.
func (w *Worker) WithBlobStore(store storage.Store) *Worker {
	w.store = store
	return w
}

// Start runs the GC worker on an hourly schedule until ctx is cancelled.
func (w *Worker) Start(ctx context.Context) {
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			stats, err := w.RunOnce(ctx)
			if err != nil {
				w.logger.Error("gc pass failed", "error", err)
				continue
			}
			if stats.Acquired {
				w.logger.Info("gc pass completed",
					"processedOpsDeleted", stats.ProcessedOpsDeleted,
					"boardEventsDeleted", stats.BoardEventsDeleted,
					"boardsAdvancedMinSeq", stats.BoardsAdvancedMinSeq,
					"tombstonesDeleted", stats.TombstonesDeleted,
					"boardsDeleted", stats.BoardsDeleted,
					"projectsDeleted", stats.ProjectsDeleted,
					"notificationsDeleted", stats.NotificationsDeleted,
					"sessionsDeleted", stats.SessionsDeleted,
					"authTokensDeleted", stats.AuthTokensDeleted,
					"ssoStatesDeleted", stats.SSOStatesDeleted,
					"blobsDeleted", stats.BlobsDeleted,
				)
			}
		}
	}
}

// RunOnce executes a single GC pass guarded by PostgreSQL session-level pg_try_advisory_lock.
func (w *Worker) RunOnce(ctx context.Context) (Stats, error) {
	conn, err := w.pool.Acquire(ctx)
	if err != nil {
		return Stats{}, fmt.Errorf("acquire connection for gc lock: %w", err)
	}
	defer conn.Release()

	var acquired bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, gcAdvisoryLockID).Scan(&acquired); err != nil {
		return Stats{}, fmt.Errorf("try gc advisory lock: %w", err)
	}
	if !acquired {
		return Stats{Acquired: false}, nil
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, gcAdvisoryLockID)
	}()

	now := w.now()
	stats := Stats{Acquired: true}

	// 1. Prune processed_ops older than 48 hours.
	opsCutoff := now.Add(-ProcessedOpsRetention)
	tag, err := w.pool.Exec(ctx, `DELETE FROM processed_ops WHERE created_at < $1`, opsCutoff)
	if err != nil {
		return stats, fmt.Errorf("prune processed_ops: %w", err)
	}
	stats.ProcessedOpsDeleted = tag.RowsAffected()
	w.observer.OnGCPruned("processed_ops", stats.ProcessedOpsDeleted)

	// 2. Advance boards.min_seq and prune board_events older than 30 days (one tx per board).
	eventsCutoff := now.Add(-BoardEventsRetention)
	rows, err := w.pool.Query(ctx, `
		SELECT DISTINCT board_id
		FROM board_events
		WHERE created_at < $1
	`, eventsCutoff)
	if err != nil {
		return stats, fmt.Errorf("query boards with expired events: %w", err)
	}
	var boardIDs []uuid.UUID
	for rows.Next() {
		var bid uuid.UUID
		if err := rows.Scan(&bid); err != nil {
			rows.Close()
			return stats, err
		}
		boardIDs = append(boardIDs, bid)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return stats, err
	}

	for _, bid := range boardIDs {
		pruned, advanced, err := w.pruneBoardEvents(ctx, bid, eventsCutoff)
		if err != nil {
			return stats, err
		}
		stats.BoardEventsDeleted += pruned
		if advanced {
			stats.BoardsAdvancedMinSeq++
		}
	}
	w.observer.OnGCPruned("board_events", stats.BoardEventsDeleted)

	// 3. Hard-delete soft-deleted tombstones older than 30 days (child-to-parent order).
	tombstoneCutoff := now.Add(-TombstoneRetention)
	tombstoneTables := []string{
		"comments",
		"custom_fields",
		"custom_field_groups",
		"base_custom_field_groups",
		"tasks",
		"task_lists",
		"card_labels",
		"card_assignees",
		"labels",
		"cards",
		"lists",
	}
	for _, tbl := range tombstoneTables {
		// Safe table names are strictly from the static allowlist above.
		tTag, err := w.pool.Exec(ctx, `DELETE FROM `+tbl+` WHERE deleted_at IS NOT NULL AND deleted_at < $1`, tombstoneCutoff)
		if err != nil {
			return stats, fmt.Errorf("prune tombstones from %s: %w", tbl, err)
		}
		stats.TombstonesDeleted += tTag.RowsAffected()
	}
	w.observer.OnGCPruned("tombstones", stats.TombstonesDeleted)

	// 3b. Hard-delete soft-deleted boards and projects older than 30 days (cascades remaining children).
	boardsTag, err := w.pool.Exec(ctx, `DELETE FROM boards WHERE deleted_at IS NOT NULL AND deleted_at < $1`, tombstoneCutoff)
	if err != nil {
		return stats, fmt.Errorf("prune soft-deleted boards: %w", err)
	}
	stats.BoardsDeleted = boardsTag.RowsAffected()
	w.observer.OnGCPruned("boards", stats.BoardsDeleted)

	projectsTag, err := w.pool.Exec(ctx, `DELETE FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < $1`, tombstoneCutoff)
	if err != nil {
		return stats, fmt.Errorf("prune soft-deleted projects: %w", err)
	}
	stats.ProjectsDeleted = projectsTag.RowsAffected()
	w.observer.OnGCPruned("projects", stats.ProjectsDeleted)

	// 3c. Drain pending attachment blob deletions triggered by explicit deletes or 30d cascades.
	if w.store != nil {
		blobsDeleted, err := w.prunePendingBlobs(ctx)
		if err != nil {
			return stats, err
		}
		stats.BlobsDeleted = blobsDeleted
		w.observer.OnGCPruned("attachment_blobs", stats.BlobsDeleted)
	}

	// 4. Prune old notifications (read > 90d, all > 180d).
	readNotifCutoff := now.Add(-NotificationReadRetention)
	maxNotifCutoff := now.Add(-NotificationMaxRetention)
	notifTag, err := w.pool.Exec(ctx, `
		DELETE FROM notifications
		WHERE (is_read = true AND created_at < $1) OR created_at < $2
	`, readNotifCutoff, maxNotifCutoff)
	if err != nil {
		return stats, fmt.Errorf("prune notifications: %w", err)
	}
	stats.NotificationsDeleted = notifTag.RowsAffected()
	w.observer.OnGCPruned("notifications", stats.NotificationsDeleted)

	// 5. Prune expired user_sessions and auth_tokens.
	revokedCutoff := now.Add(-RevokedTokenGraceWindow)
	sessTag, err := w.pool.Exec(ctx, `
		DELETE FROM user_sessions
		WHERE expires_at < $1 OR (revoked_at IS NOT NULL AND revoked_at < $2)
	`, now, revokedCutoff)
	if err != nil {
		return stats, fmt.Errorf("prune user_sessions: %w", err)
	}
	stats.SessionsDeleted = sessTag.RowsAffected()
	w.observer.OnGCPruned("user_sessions", stats.SessionsDeleted)

	tokTag, err := w.pool.Exec(ctx, `
		DELETE FROM auth_tokens
		WHERE expires_at < $1 OR (consumed_at IS NOT NULL AND consumed_at < $2)
	`, now, revokedCutoff)
	if err != nil {
		return stats, fmt.Errorf("prune auth_tokens: %w", err)
	}
	stats.AuthTokensDeleted = tokTag.RowsAffected()
	w.observer.OnGCPruned("auth_tokens", stats.AuthTokensDeleted)

	ssoStateTag, err := w.pool.Exec(ctx, `
		DELETE FROM sso_auth_states
		WHERE expires_at < $1
	`, now)
	if err != nil {
		return stats, fmt.Errorf("prune sso_auth_states: %w", err)
	}
	stats.SSOStatesDeleted = ssoStateTag.RowsAffected()
	w.observer.OnGCPruned("sso_auth_states", stats.SSOStatesDeleted)

	return stats, nil
}

func (w *Worker) pruneBoardEvents(ctx context.Context, boardID uuid.UUID, cutoff time.Time) (int64, bool, error) {
	var deleted int64
	var advanced bool
	err := db.WithTx(ctx, w.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		var lastSeq, curMinSeq int64
		if err := tx.QueryRow(ctx, `
			SELECT last_seq, min_seq
			FROM boards
			WHERE id = $1
			FOR UPDATE
		`, boardID).Scan(&lastSeq, &curMinSeq); err != nil {
			if err == pgx.ErrNoRows {
				return nil
			}
			return fmt.Errorf("lock board for gc: %w", err)
		}

		var maxExpiredSeq int64
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(MAX(seq), 0)
			FROM board_events
			WHERE board_id = $1 AND created_at < $2 AND seq <= $3
		`, boardID, cutoff, lastSeq).Scan(&maxExpiredSeq); err != nil {
			return fmt.Errorf("compute max expired seq: %w", err)
		}
		if maxExpiredSeq <= 0 {
			return nil
		}

		if _, err := tx.Exec(ctx, `
			UPDATE boards
			SET min_seq = GREATEST(min_seq, $1)
			WHERE id = $2
		`, maxExpiredSeq, boardID); err != nil {
			return fmt.Errorf("advance boards.min_seq: %w", err)
		}
		if maxExpiredSeq > curMinSeq {
			advanced = true
		}

		tag, err := tx.Exec(ctx, `
			DELETE FROM board_events
			WHERE board_id = $1 AND seq <= $2
		`, boardID, maxExpiredSeq)
		if err != nil {
			return fmt.Errorf("delete expired board_events: %w", err)
		}
		deleted = tag.RowsAffected()
		return nil
	})
	return deleted, advanced, err
}

func (w *Worker) prunePendingBlobs(ctx context.Context) (int64, error) {
	const batchLimit = 200
	const maxAttempts = 10

	rows, err := w.pool.Query(ctx, `
		SELECT id, storage_key
		FROM pending_blob_deletions
		WHERE storage_backend = $1 AND attempts < $2
		ORDER BY id ASC
		LIMIT $3
	`, w.store.Backend(), maxAttempts, batchLimit)
	if err != nil {
		return 0, fmt.Errorf("query pending_blob_deletions: %w", err)
	}
	type pendingBlob struct {
		id  int64
		key string
	}
	var batch []pendingBlob
	for rows.Next() {
		var pb pendingBlob
		if err := rows.Scan(&pb.id, &pb.key); err != nil {
			rows.Close()
			return 0, err
		}
		batch = append(batch, pb)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}

	var deleted int64
	for _, pb := range batch {
		if err := w.store.Delete(ctx, pb.key); err != nil {
			w.logger.Warn("gc failed to delete attachment blob; will retry",
				"id", pb.id, "storageKey", pb.key, "error", err)
			_, _ = w.pool.Exec(ctx, `
				UPDATE pending_blob_deletions
				SET attempts = attempts + 1, last_error = $1
				WHERE id = $2
			`, err.Error(), pb.id)
			continue
		}
		if _, err := w.pool.Exec(ctx, `DELETE FROM pending_blob_deletions WHERE id = $1`, pb.id); err != nil {
			return deleted, fmt.Errorf("remove completed pending_blob_deletion %d: %w", pb.id, err)
		}
		deleted++
	}
	return deleted, nil
}
