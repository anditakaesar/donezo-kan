package attachments

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	stdsync "sync"
	"sync/atomic"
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

func TestAttachmentServiceLifecycleRBACArchiveAndCascade(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL attachment integration test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp: %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
	})

	insertUser := func(email, name string, isAdmin bool) uuid.UUID {
		var id uuid.UUID
		if err := pool.QueryRow(ctx, `
			INSERT INTO users (email, name, password_hash, is_admin)
			VALUES ($1, $2, '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy', $3)
			RETURNING id
		`, email, name, isAdmin).Scan(&id); err != nil {
			t.Fatalf("insert user %s: %v", email, err)
		}
		return id
	}

	ownerID := insertUser("att-owner@example.com", "Owner", false)
	editor1ID := insertUser("att-editor1@example.com", "Editor One", false)
	editor2ID := insertUser("att-editor2@example.com", "Editor Two", false)
	viewerID := insertUser("att-viewer@example.com", "Viewer", false)
	outsiderAdminID := insertUser("att-admin@example.com", "Outsider Admin", true)

	projSvc := projects.NewService(pool)
	syncSvc := syncpkg.NewService(pool, nil)

	proj, err := projSvc.CreateProject(ctx, ownerID, "Attach Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Attach Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	for _, m := range []struct {
		uid  uuid.UUID
		role model.BoardRole
	}{
		{editor1ID, model.BoardRoleEditor},
		{editor2ID, model.BoardRoleEditor},
		{viewerID, model.BoardRoleViewer},
	} {
		if _, err := projSvc.AddProjectMember(ctx, ownerID, proj.ID, &m.uid, "", model.ProjectRoleMember); err != nil {
			t.Fatalf("AddProjectMember: %v", err)
		}
		if _, err := projSvc.UpsertBoardMember(ctx, ownerID, board.ID, &m.uid, "", m.role, true); err != nil {
			t.Fatalf("UpsertBoardMember: %v", err)
		}
	}

	now := time.Now().UTC()
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	hlcStr := func(c uint16) string { return (hlc.HLC{WallMs: now.UnixMilli(), Counter: c}).String() }
	clientID := uuid.New()
	listID := uuid.New()
	cardID := uuid.New()

	for _, op := range []model.OpRequest{
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventListCreated, HLC: hlcStr(1), Payload: raw(map[string]any{"listId": listID, "title": "Todo", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated, HLC: hlcStr(2), Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Spec Card", "position": 65536.0})},
	} {
		if _, err := syncSvc.ApplyOp(ctx, board.ID, ownerID, op); err != nil {
			t.Fatalf("seed op: %v", err)
		}
	}

	storageDir := t.TempDir()
	tempDir := filepath.Join(storageDir, ".tmp")
	store, err := storage.NewLocalStore(storageDir)
	if err != nil {
		t.Fatalf("NewLocalStore: %v", err)
	}
	svc := NewService(pool, store, Config{
		MaxFileSizeBytes:      1024 * 1024,
		MaxAttachmentsPerCard: 2,
		S3PresignTTL:          5 * time.Minute,
		TempDir:               tempDir,
	}, slog.New(slog.NewJSONHandler(io.Discard, nil)))

	pngBytes := []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01, 0x02}
	pdfBytes := []byte("%PDF-1.7\nhello pdf")

	// Outsider instance admin MUST NOT bypass private board RBAC.
	if _, err := svc.List(ctx, board.ID, cardID, outsiderAdminID); !errors.Is(err, ErrForbiddenRead) {
		t.Fatalf("expected ErrForbiddenRead for outsider admin, got %v", err)
	}
	// Viewer cannot upload.
	if _, err := svc.Upload(ctx, board.ID, cardID, viewerID, "shot.png", bytes.NewReader(pngBytes)); !errors.Is(err, ErrForbiddenWrite) {
		t.Fatalf("expected ErrForbiddenWrite for viewer, got %v", err)
	}

	// Editor 1 uploads PNG + PDF.
	att1, err := svc.Upload(ctx, board.ID, cardID, editor1ID, "shot.png", bytes.NewReader(pngBytes))
	if err != nil {
		t.Fatalf("Upload PNG: %v", err)
	}
	if !att1.IsImage || att1.MimeType != "image/png" || att1.SizeBytes != int64(len(pngBytes)) {
		t.Fatalf("unexpected att1: %+v", att1)
	}

	att2, err := svc.Upload(ctx, board.ID, cardID, editor1ID, "spec.pdf", bytes.NewReader(pdfBytes))
	if err != nil {
		t.Fatalf("Upload PDF: %v", err)
	}
	if att2.IsImage || att2.MimeType != "application/pdf" {
		t.Fatalf("unexpected att2: %+v", att2)
	}

	// Verify upload staging used local .tmp dir and cleaned up temporary files.
	entries, err := os.ReadDir(tempDir)
	if err != nil {
		t.Fatalf("ReadDir(%s): %v", tempDir, err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected staging dir %s to be empty after uploads, found %d entries", tempDir, len(entries))
	}

	// Per-card cap (2) enforced.
	if _, err := svc.Upload(ctx, board.ID, cardID, ownerID, "third.txt", bytes.NewReader([]byte("third"))); !errors.Is(err, ErrTooManyAttachments) {
		t.Fatalf("expected ErrTooManyAttachments, got %v", err)
	}

	// Viewer can list & download.
	listed, err := svc.List(ctx, board.ID, cardID, viewerID)
	if err != nil || len(listed.Attachments) != 2 {
		t.Fatalf("List by viewer: len=%d err=%v", len(listed.Attachments), err)
	}
	dl, err := svc.PrepareDownload(ctx, board.ID, cardID, att1.ID, viewerID, true)
	if err != nil {
		t.Fatalf("PrepareDownload PNG: %v", err)
	}
	gotPNG, _ := io.ReadAll(dl.Reader)
	_ = dl.Reader.Close()
	if !bytes.Equal(gotPNG, pngBytes) {
		t.Fatalf("downloaded PNG mismatch")
	}

	// Editor 2 CANNOT delete Editor 1's attachment.
	if err := svc.Delete(ctx, board.ID, cardID, att2.ID, editor2ID); !errors.Is(err, ErrForbiddenDelete) {
		t.Fatalf("expected ErrForbiddenDelete for other editor, got %v", err)
	}

	// Board owner CAN delete Editor 1's attachment.
	if err := svc.Delete(ctx, board.ID, cardID, att2.ID, ownerID); err != nil {
		t.Fatalf("Delete by owner: %v", err)
	}

	// Verify ATTACHMENT_ADDED and ATTACHMENT_DELETED recorded in card_activities under "changes".
	acts, err := syncSvc.ListCardActivities(ctx, board.ID, cardID, ownerID, "changes", 20, "")
	if err != nil {
		t.Fatalf("ListCardActivities: %v", err)
	}
	var addedCount, deletedCount int
	for _, a := range acts.Activities {
		if a.Action == model.ActivityAttachmentAdded {
			addedCount++
		}
		if a.Action == model.ActivityAttachmentDeleted {
			deletedCount++
		}
	}
	if addedCount != 2 || deletedCount != 1 {
		t.Fatalf("expected 2 ATTACHMENT_ADDED and 1 ATTACHMENT_DELETED, got added=%d deleted=%d", addedCount, deletedCount)
	}

	// Archive the card: attachments remain readable/downloadable (including in ArchivedCardDetail), but upload/delete are blocked!
	if _, err := syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardArchived, HLC: hlcStr(3),
		Payload: raw(map[string]any{"cardId": cardID}),
	}); err != nil {
		t.Fatalf("archive card: %v", err)
	}

	if _, err := svc.Upload(ctx, board.ID, cardID, ownerID, "nope.txt", bytes.NewReader([]byte("hi"))); !errors.Is(err, ErrCardArchived) {
		t.Fatalf("expected ErrCardArchived on upload, got %v", err)
	}
	if err := svc.Delete(ctx, board.ID, cardID, att1.ID, ownerID); !errors.Is(err, ErrCardArchived) {
		t.Fatalf("expected ErrCardArchived on delete, got %v", err)
	}
	archDetail, err := syncSvc.GetArchivedCardDetail(ctx, board.ID, cardID, viewerID)
	if err != nil {
		t.Fatalf("GetArchivedCardDetail: %v", err)
	}
	if len(archDetail.Attachments) != 1 || archDetail.Attachments[0].ID != att1.ID {
		t.Fatalf("expected 1 attachment in archived detail, got %+v", archDetail.Attachments)
	}
	dlArch, err := svc.PrepareDownload(ctx, board.ID, cardID, att1.ID, viewerID, false)
	if err != nil {
		t.Fatalf("PrepareDownload on archived card: %v", err)
	}
	_ = dlArch.Reader.Close()

	// Hard-deleting the card must fire the AFTER DELETE trigger on card_attachments -> pending_blob_deletions.
	if _, err := pool.Exec(ctx, `DELETE FROM cards WHERE id = $1`, cardID); err != nil {
		t.Fatalf("hard delete card: %v", err)
	}
	var queued int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM pending_blob_deletions WHERE storage_backend = 'local'`).Scan(&queued); err != nil {
		t.Fatalf("count pending_blob_deletions: %v", err)
	}
	if queued != 1 {
		t.Fatalf("expected 1 pending blob deletion after card cascade delete, got %d", queued)
	}
}

func TestConcurrentUploadsRespectMaxAttachmentsPerCard(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL attachment concurrency test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp: %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects, pending_blob_deletions CASCADE`); err != nil {
		t.Fatalf("truncate: %v", err)
	}

	var ownerID uuid.UUID
	if err := pool.QueryRow(ctx, `
		INSERT INTO users (email, name, password_hash, is_admin)
		VALUES ('quota-owner@example.com', 'Owner', 'hash', true)
		RETURNING id
	`).Scan(&ownerID); err != nil {
		t.Fatalf("insert owner: %v", err)
	}

	projSvc := projects.NewService(pool)
	syncSvc := syncpkg.NewService(pool, nil)
	proj, err := projSvc.CreateProject(ctx, ownerID, "Quota Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Quota Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}

	clientID := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	raw := func(v any) json.RawMessage {
		b, _ := json.Marshal(v)
		return b
	}
	listID := uuid.New()
	cardID := uuid.New()
	if _, err := syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventListCreated,
		HLC: (hlc.HLC{WallMs: nowMs, Counter: 1}).String(),
		Payload: raw(map[string]any{"listId": listID, "title": "Todo", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create list: %v", err)
	}
	if _, err := syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated,
		HLC: (hlc.HLC{WallMs: nowMs, Counter: 2}).String(),
		Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Quota Card", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create card: %v", err)
	}

	localDir := t.TempDir()
	store, err := storage.NewLocalStore(localDir)
	if err != nil {
		t.Fatalf("NewLocalStore: %v", err)
	}
	const maxPerCard = 3
	svc := NewService(pool, store, Config{
		MaxFileSizeBytes:      1024 * 1024,
		MaxAttachmentsPerCard: maxPerCard,
		TempDir:               filepath.Join(localDir, ".tmp"),
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))

	const workers = 8
	var wg stdsync.WaitGroup
	startCh := make(chan struct{})
	var succeeded, limitHit, otherErr atomic.Int32
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startCh
			_, upErr := svc.Upload(ctx, board.ID, cardID, ownerID, fmt.Sprintf("file-%d.txt", idx), bytes.NewReader([]byte("hello quota")))
			if upErr == nil {
				succeeded.Add(1)
			} else if errors.Is(upErr, ErrTooManyAttachments) {
				limitHit.Add(1)
			} else {
				otherErr.Add(1)
				t.Errorf("worker %d unexpected upload error: %v", idx, upErr)
			}
		}(i)
	}
	close(startCh)
	wg.Wait()

	if otherErr.Load() != 0 {
		t.Fatalf("unexpected upload errors: %d", otherErr.Load())
	}
	if succeeded.Load() != maxPerCard || limitHit.Load() != workers-maxPerCard {
		t.Fatalf("expected exactly %d uploads to succeed and %d ErrTooManyAttachments; got ok=%d limit=%d",
			maxPerCard, workers-maxPerCard, succeeded.Load(), limitHit.Load())
	}

	var dbCount int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM card_attachments WHERE board_id = $1 AND card_id = $2`, board.ID, cardID).Scan(&dbCount); err != nil {
		t.Fatalf("count card_attachments: %v", err)
	}
	if dbCount != maxPerCard {
		t.Fatalf("expected %d rows in card_attachments, got %d", maxPerCard, dbCount)
	}
}
