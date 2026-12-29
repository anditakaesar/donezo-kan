package db

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func openTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	ctx := context.Background()
	pool, err := NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func TestMigrationsUpDownIdempotent(t *testing.T) {
	pool := openTestPool(t)
	ctx := context.Background()

	// Ensure clean rollback + apply + idempotent re-apply.
	if err := MigrateUp(ctx, pool); err != nil {
		t.Fatalf("initial MigrateUp() error = %v", err)
	}
	if err := MigrateDownTo(ctx, pool, 0); err != nil {
		t.Fatalf("MigrateDownTo(0) error = %v", err)
	}
	if err := MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp() after down error = %v", err)
	}
	if err := MigrateUp(ctx, pool); err != nil {
		t.Fatalf("idempotent MigrateUp() error = %v", err)
	}

	expectedTables := []string{
		"users", "user_preferences", "user_sessions", "auth_tokens",
		"projects", "project_members", "user_project_preferences", "boards", "board_members",
		"lists", "cards", "labels", "card_labels", "card_assignees",
		"task_lists", "tasks", "comments", "notifications",
		"processed_ops", "board_events",
	}

	for _, tbl := range expectedTables {
		var exists bool
		err := pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM information_schema.tables
				WHERE table_schema = 'public' AND table_name = $1
			)
		`, tbl).Scan(&exists)
		if err != nil {
			t.Fatalf("check table %s: %v", tbl, err)
		}
		if !exists {
			t.Fatalf("expected table %q to exist after migration", tbl)
		}
	}

	expectedEnums := []string{
		"auth_token_type", "project_role", "board_role",
		"notification_type", "board_event_type",
	}
	for _, enumName := range expectedEnums {
		var exists bool
		err := pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM pg_type WHERE typname = $1 AND typtype = 'e'
			)
		`, enumName).Scan(&exists)
		if err != nil {
			t.Fatalf("check enum %s: %v", enumName, err)
		}
		if !exists {
			t.Fatalf("expected enum %q to exist after migration", enumName)
		}
	}
}

func TestCompositeForeignKeysAndConstraints(t *testing.T) {
	pool := openTestPool(t)
	ctx := context.Background()

	if err := MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp() error = %v", err)
	}

	// Clean any prior test artifacts cleanly via cascading delete on users/projects.
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `TRUNCATE users, projects CASCADE`)
	})
	_, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`)
	if err != nil {
		t.Fatalf("truncate setup: %v", err)
	}

	var userID uuid.UUID
	err = pool.QueryRow(ctx, `
		INSERT INTO users (email, name, password_hash)
		VALUES ('alice@example.com', 'Alice', '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy')
		RETURNING id
	`).Scan(&userID)
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}

	// Verify case-insensitive unique email index uq_users_email_lower.
	_, err = pool.Exec(ctx, `
		INSERT INTO users (email, name, password_hash)
		VALUES ('ALICE@example.com', 'Alice Upper', '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy')
	`)
	assertPgErrCode(t, err, "23505", "case-insensitive duplicate email")

	var projectID, boardA, boardB uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO projects (name) VALUES ('Team') RETURNING id`).Scan(&projectID); err != nil {
		t.Fatalf("insert project: %v", err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO boards (project_id, name) VALUES ($1, 'Board A') RETURNING id`, projectID).Scan(&boardA); err != nil {
		t.Fatalf("insert boardA: %v", err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO boards (project_id, name) VALUES ($1, 'Board B') RETURNING id`, projectID).Scan(&boardB); err != nil {
		t.Fatalf("insert boardB: %v", err)
	}

	const hlcVal int64 = 1_800_000_000_000 << 16
	actor := userID.String() + ":" + uuid.NewString()

	listA, listB := uuid.New(), uuid.New()
	for _, pair := range [][2]uuid.UUID{{listA, boardA}, {listB, boardB}} {
		_, err := pool.Exec(ctx, `
			INSERT INTO lists (id, board_id, title, placement_hlc, placement_actor_id, title_hlc, title_actor_id, color_hlc, color_actor_id)
			VALUES ($1, $2, 'Col', $3, $4, $3, $4, $3, $4)
		`, pair[0], pair[1], hlcVal, actor)
		if err != nil {
			t.Fatalf("insert list: %v", err)
		}
	}

	// Cross-board card insert (boardA card referencing listB from boardB) MUST fail.
	_, err = pool.Exec(ctx, `
		INSERT INTO cards (
			id, board_id, list_id, title,
			placement_hlc, placement_actor_id, title_hlc, title_actor_id,
			description_hlc, description_actor_id, due_date_hlc, due_date_actor_id
		) VALUES ($1, $2, $3, 'Tampered', $4, $5, $4, $5, $4, $5, $4, $5)
	`, uuid.New(), boardA, listB, hlcVal, actor)
	assertPgErrCode(t, err, "23503", "cross-board card->list FK")

	// Insert valid cards on boardA (two cards) and boardB (one card).
	cardA1, cardA2, cardB := uuid.New(), uuid.New(), uuid.New()
	for _, c := range []struct {
		id, board, list uuid.UUID
	}{
		{cardA1, boardA, listA},
		{cardA2, boardA, listA},
		{cardB, boardB, listB},
	} {
		_, err := pool.Exec(ctx, `
			INSERT INTO cards (
				id, board_id, list_id, title,
				placement_hlc, placement_actor_id, title_hlc, title_actor_id,
				description_hlc, description_actor_id, due_date_hlc, due_date_actor_id
			) VALUES ($1, $2, $3, 'Card', $4, $5, $4, $5, $4, $5, $4, $5)
		`, c.id, c.board, c.list, hlcVal, actor)
		if err != nil {
			t.Fatalf("insert card: %v", err)
		}
	}

	// Insert label on boardB; attaching it to cardA1 MUST fail composite FK.
	labelB := uuid.New()
	_, err = pool.Exec(ctx, `
		INSERT INTO labels (id, board_id, name, color, placement_hlc, placement_actor_id, meta_hlc, meta_actor_id)
		VALUES ($1, $2, 'Bug', '#ff0000', $3, $4, $3, $4)
	`, labelB, boardB, hlcVal, actor)
	if err != nil {
		t.Fatalf("insert labelB: %v", err)
	}

	_, err = pool.Exec(ctx, `
		INSERT INTO card_labels (board_id, card_id, label_id, updated_hlc, updated_actor_id)
		VALUES ($1, $2, $3, $4, $5)
	`, boardA, cardA1, labelB, hlcVal, actor)
	assertPgErrCode(t, err, "23503", "cross-board card_labels->label FK")

	// Insert task_list on boardA, then verify cross-board linked_card_id fails
	// and same-board linked_card_id sets only linked_card_id NULL on delete.
	taskListA := uuid.New()
	_, err = pool.Exec(ctx, `
		INSERT INTO task_lists (id, board_id, card_id, name, placement_hlc, placement_actor_id, name_hlc, name_actor_id)
		VALUES ($1, $2, $3, 'Checklist', $4, $5, $4, $5)
	`, taskListA, boardA, cardA1, hlcVal, actor)
	if err != nil {
		t.Fatalf("insert task_list: %v", err)
	}

	_, err = pool.Exec(ctx, `
		INSERT INTO tasks (
			id, board_id, task_list_id, linked_card_id, name,
			placement_hlc, placement_actor_id, name_hlc, name_actor_id,
			completed_hlc, completed_actor_id, assignee_hlc, assignee_actor_id
		) VALUES ($1, $2, $3, $4, 'Cross-board link', $5, $6, $5, $6, $5, $6, $5, $6)
	`, uuid.New(), boardA, taskListA, cardB, hlcVal, actor)
	assertPgErrCode(t, err, "23503", "cross-board task->linked_card FK")

	taskID := uuid.New()
	_, err = pool.Exec(ctx, `
		INSERT INTO tasks (
			id, board_id, task_list_id, linked_card_id, name,
			placement_hlc, placement_actor_id, name_hlc, name_actor_id,
			completed_hlc, completed_actor_id, assignee_hlc, assignee_actor_id
		) VALUES ($1, $2, $3, $4, 'Same-board link', $5, $6, $5, $6, $5, $6, $5, $6)
	`, taskID, boardA, taskListA, cardA2, hlcVal, actor)
	if err != nil {
		t.Fatalf("insert task with same-board linked card: %v", err)
	}

	// Deleting cardA2 must set linked_card_id = NULL without touching tasks.board_id.
	if _, err := pool.Exec(ctx, `DELETE FROM cards WHERE id = $1`, cardA2); err != nil {
		t.Fatalf("delete linked cardA2: %v", err)
	}
	var gotBoard uuid.UUID
	var gotLinked *uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT board_id, linked_card_id FROM tasks WHERE id = $1`, taskID).Scan(&gotBoard, &gotLinked); err != nil {
		t.Fatalf("query task after linked card delete: %v", err)
	}
	if gotBoard != boardA || gotLinked != nil {
		t.Fatalf("expected board_id=%s and linked_card_id=nil, got board_id=%s linked_card_id=%v", boardA, gotBoard, gotLinked)
	}
}

func assertPgErrCode(t *testing.T, err error, wantCode, label string) {
	t.Helper()
	if err == nil {
		t.Fatalf("%s: expected PostgreSQL error %s, got nil", label, wantCode)
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		t.Fatalf("%s: expected *pgconn.PgError, got %T: %v", label, err, err)
	}
	if pgErr.Code != wantCode {
		t.Fatalf("%s: expected SQLSTATE %s, got %s (%s)", label, wantCode, pgErr.Code, pgErr.Message)
	}
}
