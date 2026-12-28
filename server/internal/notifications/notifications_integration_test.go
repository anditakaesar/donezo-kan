package notifications

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
)

func TestNotificationsPaginationAndScopedMarkRead(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL notifications integration test")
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

	var userA, userB uuid.UUID
	_ = pool.QueryRow(ctx, `INSERT INTO users (email, name, password_hash) VALUES ('na@example.com', 'User A', '$argon2id$v=19$m=65536,t=3,p=2$d$d') RETURNING id`).Scan(&userA)
	_ = pool.QueryRow(ctx, `INSERT INTO users (email, name, password_hash) VALUES ('nb@example.com', 'User B', '$argon2id$v=19$m=65536,t=3,p=2$d$d') RETURNING id`).Scan(&userB)

	projSvc := projects.NewService(pool)
	proj, _ := projSvc.CreateProject(ctx, userA, "Notif Proj", nil)
	board, _ := projSvc.CreateBoard(ctx, userA, proj.ID, "Notif Board")

	base := time.Date(2026, 12, 27, 18, 0, 0, 0, time.UTC)
	var ids []uuid.UUID
	for i := 0; i < 4; i++ {
		var nid uuid.UUID
		payload, _ := json.Marshal(map[string]int{"index": i})
		if err := pool.QueryRow(ctx, `
			INSERT INTO notifications (user_id, actor_user_id, board_id, type, payload, created_at)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING id
		`, userA, userB, board.ID, model.NotificationCardCommented, payload, base.Add(time.Duration(i)*time.Second)).Scan(&nid); err != nil {
			t.Fatalf("seed notification %d: %v", i, err)
		}
		ids = append(ids, nid)
	}

	svc := NewService(pool)

	// Page 1 (limit=2) returns newest 2 items + nextCursor + unreadCount=4.
	p1, err := svc.List(ctx, userA, "", 2)
	if err != nil {
		t.Fatalf("List page 1: %v", err)
	}
	if len(p1.Notifications) != 2 || p1.UnreadCount != 4 || p1.NextCursor == "" {
		t.Fatalf("unexpected page 1: len=%d unread=%d cursor=%q", len(p1.Notifications), p1.UnreadCount, p1.NextCursor)
	}
	if p1.Notifications[0].ID != ids[3] || p1.Notifications[1].ID != ids[2] {
		t.Fatalf("expected newest-first order [3,2], got [%s,%s]", p1.Notifications[0].ID, p1.Notifications[1].ID)
	}

	// Page 2 via cursor returns remaining 2 items and empty NextCursor.
	p2, err := svc.List(ctx, userA, p1.NextCursor, 2)
	if err != nil {
		t.Fatalf("List page 2: %v", err)
	}
	if len(p2.Notifications) != 2 || p2.NextCursor != "" {
		t.Fatalf("unexpected page 2: len=%d cursor=%q", len(p2.Notifications), p2.NextCursor)
	}
	if p2.Notifications[0].ID != ids[1] || p2.Notifications[1].ID != ids[0] {
		t.Fatalf("expected [1,0], got [%s,%s]", p2.Notifications[0].ID, p2.Notifications[1].ID)
	}

	// User B cannot mark User A's notification read.
	updated, err := svc.MarkRead(ctx, userB, []uuid.UUID{ids[0]}, false)
	if err != nil || updated != 0 {
		t.Fatalf("cross-user MarkRead expected 0 updated, got %d err=%v", updated, err)
	}

	// User A marks one read, then marks all remaining read.
	updated, err = svc.MarkRead(ctx, userA, []uuid.UUID{ids[3]}, false)
	if err != nil || updated != 1 {
		t.Fatalf("single MarkRead expected 1 updated, got %d err=%v", updated, err)
	}
	updated, err = svc.MarkRead(ctx, userA, nil, true)
	if err != nil || updated != 3 {
		t.Fatalf("markAll expected 3 updated, got %d err=%v", updated, err)
	}

	finalPage, err := svc.List(ctx, userA, "", 10)
	if err != nil || finalPage.UnreadCount != 0 {
		t.Fatalf("expected unreadCount=0, got %d err=%v", finalPage.UnreadCount, err)
	}
}

func TestDueSoonScannerEmitsOnceAndRespectsPreferences(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL due-soon integration test")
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
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`) })

	var ownerID, assigneeID uuid.UUID
	_ = pool.QueryRow(ctx, `INSERT INTO users (email, name, password_hash) VALUES ('due-owner@example.com', 'Owner', '$argon2id$v=19$m=65536,t=3,p=2$d$d') RETURNING id`).Scan(&ownerID)
	_ = pool.QueryRow(ctx, `INSERT INTO users (email, name, password_hash) VALUES ('due-assignee@example.com', 'Assignee', '$argon2id$v=19$m=65536,t=3,p=2$d$d') RETURNING id`).Scan(&assigneeID)
	_, _ = pool.Exec(ctx, `INSERT INTO user_preferences (user_id, subscribe_to_own_cards) VALUES ($1, true)`, ownerID)

	projSvc := projects.NewService(pool)
	proj, _ := projSvc.CreateProject(ctx, ownerID, "Due Proj", nil)
	board, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Due Board")
	_, _ = projSvc.UpsertBoardMember(ctx, ownerID, board.ID, &assigneeID, "", model.BoardRoleEditor, true)
	_, _ = pool.Exec(ctx, `DELETE FROM notifications`)

	listID := uuid.New()
	dueSoonCardID := uuid.New()
	completedCardID := uuid.New()
	farFutureCardID := uuid.New()
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)

	_, _ = pool.Exec(ctx, `
		INSERT INTO lists (id, board_id, title, position, placement_hlc, placement_actor_id, title_hlc, title_actor_id, color_hlc, color_actor_id)
		VALUES ($1, $2, 'Doing', 65536, 1, 'a', 1, 'a', 1, 'a')
	`, listID, board.ID)

	insertCard := func(id uuid.UUID, title string, due time.Time, completed bool) {
		_, err := pool.Exec(ctx, `
			INSERT INTO cards (
				id, board_id, list_id, creator_user_id, title, due_date, is_due_completed, position,
				placement_hlc, placement_actor_id, title_hlc, title_actor_id, description_hlc, description_actor_id, due_date_hlc, due_date_actor_id
			) VALUES ($1, $2, $3, $4, $5, $6, $7, 65536, 1, 'a', 1, 'a', 1, 'a', 1, 'a')
		`, id, board.ID, listID, ownerID, title, due, completed)
		if err != nil {
			t.Fatalf("insert card %s: %v", title, err)
		}
	}
	insertCard(dueSoonCardID, "Due in 6h", now.Add(6*time.Hour), false)
	insertCard(completedCardID, "Already Done", now.Add(4*time.Hour), true)
	insertCard(farFutureCardID, "Due Next Week", now.Add(72*time.Hour), false)

	// Archived card due in 2h must NOT trigger due-soon notifications.
	archivedCardID := uuid.New()
	var archiveListID uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT id FROM lists WHERE board_id = $1 AND is_archive = true`, board.ID).Scan(&archiveListID); err != nil {
		t.Fatalf("lookup archive list: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO cards (
			id, board_id, list_id, creator_user_id, title, due_date, is_due_completed, position,
			placement_hlc, placement_actor_id, title_hlc, title_actor_id, description_hlc, description_actor_id,
			due_date_hlc, due_date_actor_id, archived_at, archived_hlc, archived_actor_id
		) VALUES ($1, $2, $3, $4, 'Archived Soon', $5, false, 65536, 1, 'a', 1, 'a', 1, 'a', 1, 'a', $6, 1, 'a')
	`, archivedCardID, board.ID, archiveListID, ownerID, now.Add(2*time.Hour), now); err != nil {
		t.Fatalf("insert archived card: %v", err)
	}

	_, _ = pool.Exec(ctx, `
		INSERT INTO card_assignees (board_id, card_id, user_id, updated_hlc, updated_actor_id)
		VALUES ($1, $2, $3, 1, 'a')
	`, board.ID, dueSoonCardID, assigneeID)

	scanner := NewDueSoonScanner(pool, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	scanner.now = func() time.Time { return now }

	// First pass notifies both owner (creator) and assignee once for dueSoonCardID.
	st1, err := scanner.RunOnce(ctx)
	if err != nil {
		t.Fatalf("RunOnce #1: %v", err)
	}
	if !st1.Acquired || st1.CardsScanned != 1 || st1.NotificationsCreated != 2 {
		t.Fatalf("unexpected RunOnce #1 stats: %+v", st1)
	}

	// Second pass must deduplicate and create 0 notifications.
	st2, err := scanner.RunOnce(ctx)
	if err != nil {
		t.Fatalf("RunOnce #2: %v", err)
	}
	if !st2.Acquired || st2.NotificationsCreated != 0 {
		t.Fatalf("expected 0 duplicate notifications on RunOnce #2, got %+v", st2)
	}
}
