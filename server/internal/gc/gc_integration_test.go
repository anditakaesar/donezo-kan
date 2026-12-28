package gc

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
	"donezo-kanban/server/internal/storage"
	syncpkg "donezo-kanban/server/internal/sync"
)

func TestGCRetentionWatermarkAnd410GoneResync(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL GC integration test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp() error = %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
	})

	var ownerID uuid.UUID
	if err := pool.QueryRow(ctx, `
		INSERT INTO users (email, name, password_hash)
		VALUES ('gc-owner@example.com', 'GC Owner', '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy')
		RETURNING id
	`).Scan(&ownerID); err != nil {
		t.Fatalf("insert owner: %v", err)
	}

	projSvc := projects.NewService(pool)
	syncSvc := syncpkg.NewService(pool, nil)
	proj, _ := projSvc.CreateProject(ctx, ownerID, "GC Project", nil)
	board, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "GC Board")

	now := time.Now().UTC()
	oldTime := now.Add(-35 * 24 * time.Hour)
	oldOpTime := now.Add(-72 * time.Hour)

	clientID := uuid.New()
	listID := uuid.New()
	oldDeletedCard := uuid.New()
	recentDeletedCard := uuid.New()

	raw := func(v any) json.RawMessage {
		b, _ := json.Marshal(v)
		return b
	}
	hlcStr := func(c uint16) string {
		return (hlc.HLC{WallMs: now.UnixMilli(), Counter: c}).String()
	}

	// Create 5 sequential events (seq 1..5).
	for i, op := range []model.OpRequest{
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventListCreated, HLC: hlcStr(1), Payload: raw(map[string]any{"listId": listID, "title": "List", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated, HLC: hlcStr(2), Payload: raw(map[string]any{"cardId": oldDeletedCard, "listId": listID, "title": "Old", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventCardDeleted, HLC: hlcStr(3), Payload: raw(map[string]any{"cardId": oldDeletedCard})},
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated, HLC: hlcStr(4), Payload: raw(map[string]any{"cardId": recentDeletedCard, "listId": listID, "title": "Recent", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventCardDeleted, HLC: hlcStr(5), Payload: raw(map[string]any{"cardId": recentDeletedCard})},
	} {
		if _, err := syncSvc.ApplyOp(ctx, board.ID, ownerID, op); err != nil {
			t.Fatalf("seed op %d failed: %v", i+1, err)
		}
	}

	// Backdate seq 1..3 events, oldDeletedCard tombstone, and 3 processed_ops beyond retention windows.
	if _, err := pool.Exec(ctx, `UPDATE board_events SET created_at = $1 WHERE board_id = $2 AND seq <= 3`, oldTime, board.ID); err != nil {
		t.Fatalf("backdate board_events: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE cards SET deleted_at = $1 WHERE id = $2`, oldTime, oldDeletedCard); err != nil {
		t.Fatalf("backdate old card tombstone: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE processed_ops SET created_at = $1
		WHERE (board_id, op_id) IN (
			SELECT board_id, op_id FROM processed_ops WHERE board_id = $2 LIMIT 3
		)
	`, oldOpTime, board.ID); err != nil {
		t.Fatalf("backdate processed_ops: %v", err)
	}

	// Seed an attachment on oldDeletedCard so GC hard-delete cascades -> trigger -> blob deletion.
	localStore, err := storage.NewLocalStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStore: %v", err)
	}
	blobPayload := []byte("expired card attachment payload")
	blobSum := sha256.Sum256(blobPayload)
	blobHex := hex.EncodeToString(blobSum[:])
	blobKey := "attachments/" + board.ID.String() + "/" + oldDeletedCard.String() + "/" + uuid.NewString()
	if err := localStore.Put(ctx, blobKey, bytes.NewReader(blobPayload), int64(len(blobPayload)), blobHex, "text/plain; charset=utf-8"); err != nil {
		t.Fatalf("seed blob: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO card_attachments (
			id, board_id, card_id, uploader_user_id, filename, mime_type, size_bytes, sha256_hex, storage_backend, storage_key
		) VALUES ($1, $2, $3, $4, 'old.txt', 'text/plain; charset=utf-8', $5, $6, 'local', $7)
	`, uuid.New(), board.ID, oldDeletedCard, ownerID, len(blobPayload), blobHex, blobKey); err != nil {
		t.Fatalf("seed card_attachments: %v", err)
	}

	// Run GC pass.
	worker := NewWorker(pool, slog.New(slog.NewJSONHandler(io.Discard, nil)), nil).WithBlobStore(localStore)
	stats, err := worker.RunOnce(ctx)
	if err != nil {
		t.Fatalf("RunOnce() error = %v", err)
	}
	if !stats.Acquired || stats.ProcessedOpsDeleted != 3 || stats.BoardEventsDeleted != 3 || stats.BoardsAdvancedMinSeq != 1 || stats.TombstonesDeleted != 1 || stats.BlobsDeleted != 1 {
		t.Fatalf("unexpected GC stats: %+v", stats)
	}
	if _, _, err := localStore.Open(ctx, blobKey); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expected cascaded attachment blob to be deleted from disk, got err=%v", err)
	}

	// Verify recentDeletedCard tombstone is still retained, while oldDeletedCard was hard-deleted.
	var oldExists, recentExists bool
	_ = pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cards WHERE id = $1)`, oldDeletedCard).Scan(&oldExists)
	_ = pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cards WHERE id = $1)`, recentDeletedCard).Scan(&recentExists)
	if oldExists || !recentExists {
		t.Fatalf("expected oldExists=false, recentExists=true; got (%v, %v)", oldExists, recentExists)
	}

	// Verify GET /events?since=2 returns HistoryExpiredError (410 Gone) with minSeq=3, lastSeq=5.
	_, err = syncSvc.GetBoardEvents(ctx, board.ID, ownerID, 2, 100)
	var expErr *syncpkg.HistoryExpiredError
	if !errors.As(err, &expErr) {
		t.Fatalf("expected *HistoryExpiredError for since=2 < min_seq=3, got %v", err)
	}
	if expErr.MinSeq != 3 || expErr.LastSeq != 5 {
		t.Fatalf("expected minSeq=3 lastSeq=5, got %+v", expErr)
	}

	// Verify GET /events?since=3 succeeds and returns seq 4 and 5!
	page, err := syncSvc.GetBoardEvents(ctx, board.ID, ownerID, 3, 100)
	if err != nil {
		t.Fatalf("GetBoardEvents(since=3) error = %v", err)
	}
	if len(page.Events) != 2 || page.Events[0].Seq != 4 || page.Events[1].Seq != 5 {
		t.Fatalf("expected seq [4, 5], got %+v", page.Events)
	}

	// Verify GC hard-deletes soft-deleted boards/projects (>30d) and prunes old notifications (read >90d, all >180d).
	oldBoard, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Old Deleted Board")
	_ = projSvc.DeleteBoard(ctx, ownerID, oldBoard.ID)
	_, _ = pool.Exec(ctx, `UPDATE boards SET deleted_at = $1 WHERE id = $2`, oldTime, oldBoard.ID)

	oldProj, _ := projSvc.CreateProject(ctx, ownerID, "Old Deleted Proj", nil)
	_ = projSvc.DeleteProject(ctx, ownerID, oldProj.ID)
	_, _ = pool.Exec(ctx, `UPDATE projects SET deleted_at = $1 WHERE id = $2`, oldTime, oldProj.ID)

	readOld := now.Add(-100 * 24 * time.Hour)
	unreadOld := now.Add(-200 * 24 * time.Hour)
	unreadRecent := now.Add(-100 * 24 * time.Hour)
	_, _ = pool.Exec(ctx, `INSERT INTO notifications (user_id, board_id, type, is_read, created_at) VALUES ($1, $2, 'board_invited', true, $3)`, ownerID, board.ID, readOld)
	_, _ = pool.Exec(ctx, `INSERT INTO notifications (user_id, board_id, type, is_read, created_at) VALUES ($1, $2, 'board_invited', false, $3)`, ownerID, board.ID, unreadOld)
	_, _ = pool.Exec(ctx, `INSERT INTO notifications (user_id, board_id, type, is_read, created_at) VALUES ($1, $2, 'board_invited', false, $3)`, ownerID, board.ID, unreadRecent)

	_, _ = pool.Exec(ctx, `INSERT INTO sso_auth_states (state_hash, cookie_hash, nonce, code_verifier, redirect_to, expires_at) VALUES ('expired-state', 'c1', 'n1', 'v1', '/', $1)`, now.Add(-1*time.Hour))
	_, _ = pool.Exec(ctx, `INSERT INTO sso_auth_states (state_hash, cookie_hash, nonce, code_verifier, redirect_to, expires_at) VALUES ('fresh-state', 'c2', 'n2', 'v2', '/', $1)`, now.Add(10*time.Minute))
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE sso_auth_states`)
	})

	stats2, err := worker.RunOnce(ctx)
	if err != nil {
		t.Fatalf("RunOnce #2 error = %v", err)
	}
	if stats2.BoardsDeleted != 1 || stats2.ProjectsDeleted != 1 || stats2.NotificationsDeleted != 2 || stats2.SSOStatesDeleted != 1 {
		t.Fatalf("expected boards=1 projects=1 notifications=2 ssoStates=1 deleted, got %+v", stats2)
	}
	var remainingNotifs int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1`, ownerID).Scan(&remainingNotifs)
	if remainingNotifs != 1 {
		t.Fatalf("expected 1 retained unread notification (100d < 180d), got %d", remainingNotifs)
	}
}
