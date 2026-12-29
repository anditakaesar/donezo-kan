package projects

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	stdsync "sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
)

func setupProjectsTestDB(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL projects/RBAC integration test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	if err := db.MigrateUp(ctx, pool); err != nil {
		pool.Close()
		t.Fatalf("MigrateUp() error = %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		pool.Close()
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
		pool.Close()
	})
	return pool, dsn
}

func insertTestUser(t *testing.T, pool *pgxpool.Pool, email, name string, isAdmin bool) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := pool.QueryRow(context.Background(), `
		INSERT INTO users (email, name, password_hash, is_admin)
		VALUES ($1, $2, '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy', $3)
		RETURNING id
	`, email, name, isAdmin).Scan(&id)
	if err != nil {
		t.Fatalf("insert user %s: %v", email, err)
	}
	return id
}

func TestHierarchicalRBACMatrixAndAdminLeastPrivilege(t *testing.T) {
	pool, _ := setupProjectsTestDB(t)
	svc := NewService(pool)
	ctx := context.Background()

	instanceAdmin := insertTestUser(t, pool, "instadmin@example.com", "Instance Admin", true)
	projOwner := insertTestUser(t, pool, "owner@example.com", "Proj Owner", false)
	projAdmin := insertTestUser(t, pool, "padmin@example.com", "Proj Admin", false)
	projMember := insertTestUser(t, pool, "pmember@example.com", "Proj Member", false)
	boardOwner := insertTestUser(t, pool, "bowner@example.com", "Board Owner", false)
	boardEditor := insertTestUser(t, pool, "beditor@example.com", "Board Editor", false)
	viewerComment := insertTestUser(t, pool, "vcomment@example.com", "Viewer Comment", false)
	viewerQuiet := insertTestUser(t, pool, "vquiet@example.com", "Viewer Quiet", false)

	proj, err := svc.CreateProject(ctx, projOwner, "Secret Project", nil)
	if err != nil {
		t.Fatalf("CreateProject() error = %v", err)
	}

	// Add project admin and regular project member.
	if _, err := svc.AddProjectMember(ctx, projOwner, proj.ID, &projAdmin, "", model.ProjectRoleAdmin); err != nil {
		t.Fatalf("add project admin: %v", err)
	}
	if _, err := svc.AddProjectMember(ctx, projAdmin, proj.ID, &projMember, "", model.ProjectRoleMember); err != nil {
		t.Fatalf("project admin add project member: %v", err)
	}

	// Project admin CANNOT delete project or assign project owner.
	if err := svc.DeleteProject(ctx, projAdmin, proj.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("project admin DeleteProject expected ErrForbidden, got %v", err)
	}
	if _, err := svc.UpdateProjectMemberRole(ctx, projAdmin, proj.ID, projMember, model.ProjectRoleOwner); !errors.Is(err, ErrForbidden) {
		t.Fatalf("project admin promote owner expected ErrForbidden, got %v", err)
	}

	// Project admin CAN create a board; regular project member CANNOT.
	if _, err := svc.CreateBoard(ctx, projMember, proj.ID, "Unauthorized Board"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("project member CreateBoard expected ErrForbidden, got %v", err)
	}
	board, err := svc.CreateBoard(ctx, projAdmin, proj.ID, "Roadmap")
	if err != nil {
		t.Fatalf("project admin CreateBoard error = %v", err)
	}

	// Instance admin (users.is_admin=true) with NO project/board membership MUST NOT bypass private board RBAC.
	if _, ok, err := auth.ResolveBoardAccess(ctx, pool, board.ID, instanceAdmin); err != nil || ok {
		t.Fatalf("instance admin must NOT have private board access: ok=%v err=%v", ok, err)
	}
	adminProjects, err := svc.ListProjects(ctx, instanceAdmin)
	if err != nil || len(adminProjects) != 0 {
		t.Fatalf("instance admin should see 0 private projects, got len=%d err=%v", len(adminProjects), err)
	}
	if _, err := svc.ListBoards(ctx, instanceAdmin, proj.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("instance admin ListBoards expected ErrForbidden, got %v", err)
	}

	// Regular project member without explicit board_members row has NO board access.
	if _, ok, err := auth.ResolveBoardAccess(ctx, pool, board.ID, projMember); err != nil || ok {
		t.Fatalf("regular project member without board_members row must have no board access: ok=%v err=%v", ok, err)
	}
	memberBoards, err := svc.ListBoards(ctx, projMember, proj.ID)
	if err != nil || len(memberBoards) != 0 {
		t.Fatalf("regular project member should see 0 boards, got len=%d err=%v", len(memberBoards), err)
	}

	// Assign explicit board roles.
	if _, err := svc.UpsertBoardMember(ctx, projOwner, board.ID, &boardOwner, "", model.BoardRoleOwner, true); err != nil {
		t.Fatalf("add board owner: %v", err)
	}
	if _, err := svc.UpsertBoardMember(ctx, boardOwner, board.ID, &boardEditor, "", model.BoardRoleEditor, false); err != nil {
		t.Fatalf("board owner add editor: %v", err)
	}
	if _, err := svc.UpsertBoardMember(ctx, boardOwner, board.ID, &viewerComment, "", model.BoardRoleViewer, true); err != nil {
		t.Fatalf("board owner add commenting viewer: %v", err)
	}
	if _, err := svc.UpsertBoardMember(ctx, boardOwner, board.ID, &viewerQuiet, "", model.BoardRoleViewer, false); err != nil {
		t.Fatalf("board owner add quiet viewer: %v", err)
	}

	// Verify effective role matrix for every user.
	checks := []struct {
		name         string
		userID       uuid.UUID
		wantRole     model.BoardRole
		wantWrite    bool
		wantManage   bool
		wantComment  bool
		wantDelOther bool
	}{
		{"projOwner", projOwner, model.BoardRoleOwner, true, true, true, true},
		{"projAdmin", projAdmin, model.BoardRoleOwner, true, true, true, true},
		{"boardOwner", boardOwner, model.BoardRoleOwner, true, true, true, true},
		{"boardEditor", boardEditor, model.BoardRoleEditor, true, false, true, false},
		{"viewerComment", viewerComment, model.BoardRoleViewer, false, false, true, false},
		{"viewerQuiet", viewerQuiet, model.BoardRoleViewer, false, false, false, false},
	}

	otherAuthor := uuid.New()
	for _, tc := range checks {
		acc, ok, err := auth.ResolveBoardAccess(ctx, pool, board.ID, tc.userID)
		if err != nil || !ok {
			t.Fatalf("%s: ResolveBoardAccess = (%+v, %v, %v)", tc.name, acc, ok, err)
		}
		if acc.EffectiveRole != tc.wantRole ||
			auth.CanWriteBoard(acc) != tc.wantWrite ||
			auth.CanManageBoard(acc) != tc.wantManage ||
			auth.CanCreateComment(acc) != tc.wantComment ||
			auth.CanDeleteComment(acc, otherAuthor, tc.userID) != tc.wantDelOther {
			t.Fatalf("%s: unexpected permissions: %+v", tc.name, acc)
		}
		// Author-only comment edit applies to every role including owners.
		if auth.CanEditComment(otherAuthor, tc.userID) {
			t.Fatalf("%s: non-author must never edit another user's comment", tc.name)
		}
		if !auth.CanEditComment(tc.userID, tc.userID) {
			t.Fatalf("%s: author must be able to edit own comment", tc.name)
		}
	}

	// Board editor cannot manage board members or delete board.
	if _, err := svc.UpsertBoardMember(ctx, boardEditor, board.ID, &projMember, "", model.BoardRoleViewer, false); !errors.Is(err, ErrForbidden) {
		t.Fatalf("board editor UpsertBoardMember expected ErrForbidden, got %v", err)
	}
	if err := svc.DeleteBoard(ctx, boardEditor, board.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("board editor DeleteBoard expected ErrForbidden, got %v", err)
	}

	// Last project owner protection.
	if _, err := svc.UpdateProjectMemberRole(ctx, projOwner, proj.ID, projOwner, model.ProjectRoleAdmin); !errors.Is(err, ErrLastProjectOwner) {
		t.Fatalf("demoting sole project owner expected ErrLastProjectOwner, got %v", err)
	}
	if err := svc.RemoveProjectMember(ctx, projOwner, proj.ID, projOwner); !errors.Is(err, ErrLastProjectOwner) {
		t.Fatalf("removing sole project owner expected ErrLastProjectOwner, got %v", err)
	}
}

func TestControlRevocationEventsAndProjectSoftDelete(t *testing.T) {
	pool, dsn := setupProjectsTestDB(t)
	svc := NewService(pool)
	ctx := context.Background()

	owner := insertTestUser(t, pool, "owner2@example.com", "Owner", false)
	padmin := insertTestUser(t, pool, "padmin2@example.com", "Proj Admin", false)
	editor := insertTestUser(t, pool, "editor2@example.com", "Editor", false)

	proj, err := svc.CreateProject(ctx, owner, "Alpha", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board1, err := svc.CreateBoard(ctx, owner, proj.ID, "Board 1")
	if err != nil {
		t.Fatalf("CreateBoard 1: %v", err)
	}
	board2, err := svc.CreateBoard(ctx, owner, proj.ID, "Board 2")
	if err != nil {
		t.Fatalf("CreateBoard 2: %v", err)
	}

	if _, err := svc.AddProjectMember(ctx, owner, proj.ID, &padmin, "", model.ProjectRoleAdmin); err != nil {
		t.Fatalf("add project admin: %v", err)
	}
	// Give padmin an explicit viewer row on board2 only (none on board1).
	if _, err := svc.UpsertBoardMember(ctx, owner, board2.ID, &padmin, "", model.BoardRoleViewer, false); err != nil {
		t.Fatalf("add explicit board2 viewer row for padmin: %v", err)
	}

	// Start listening on control_events and user_events.
	listenConn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatalf("connect listener: %v", err)
	}
	defer listenConn.Close(ctx)
	if _, err := listenConn.Exec(ctx, `LISTEN control_events; LISTEN user_events`); err != nil {
		t.Fatalf("LISTEN setup: %v", err)
	}

	waitEvent := func(wantChannel string) map[string]any {
		t.Helper()
		waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		for {
			n, err := listenConn.WaitForNotification(waitCtx)
			if err != nil {
				t.Fatalf("WaitForNotification(%s) error = %v", wantChannel, err)
			}
			if n.Channel != wantChannel {
				continue
			}
			var m map[string]any
			if err := json.Unmarshal([]byte(n.Payload), &m); err != nil {
				t.Fatalf("unmarshal payload %q: %v", n.Payload, err)
			}
			return m
		}
	}

	// 1. Adding editor to board1 emits board_invited on user_events.
	if _, err := svc.UpsertBoardMember(ctx, owner, board1.ID, nil, "editor2@example.com", model.BoardRoleEditor, true); err != nil {
		t.Fatalf("UpsertBoardMember editor by email: %v", err)
	}
	ue := waitEvent("user_events")
	if ue["userId"] != editor.String() || ue["notificationId"] == "" {
		t.Fatalf("unexpected user_events payload: %+v", ue)
	}

	// 2. Downgrading editor -> viewer emits BOARD_ROLE_CHANGED.
	if _, err := svc.UpdateBoardMember(ctx, owner, board1.ID, editor, model.BoardRoleViewer, false); err != nil {
		t.Fatalf("UpdateBoardMember downgrade: %v", err)
	}
	ev := waitEvent("control_events")
	if ev["type"] != "BOARD_ROLE_CHANGED" || ev["userId"] != editor.String() || ev["role"] != "viewer" || ev["canComment"] != false {
		t.Fatalf("unexpected BOARD_ROLE_CHANGED payload: %+v", ev)
	}

	// 3. Removing editor emits BOARD_ACCESS_REVOKED.
	if err := svc.RemoveBoardMember(ctx, owner, board1.ID, editor); err != nil {
		t.Fatalf("RemoveBoardMember: %v", err)
	}
	ev = waitEvent("control_events")
	if ev["type"] != "BOARD_ACCESS_REVOKED" || ev["userId"] != editor.String() || ev["boardId"] != board1.ID.String() {
		t.Fatalf("unexpected BOARD_ACCESS_REVOKED payload: %+v", ev)
	}

	// 4. Downgrading padmin from project admin -> member emits BOARD_ACCESS_REVOKED on board1
	// and BOARD_ROLE_CHANGED (viewer) on board2!
	if _, err := svc.UpdateProjectMemberRole(ctx, owner, proj.ID, padmin, model.ProjectRoleMember); err != nil {
		t.Fatalf("downgrade padmin: %v", err)
	}
	seenBoard1Revoked := false
	seenBoard2Changed := false
	for i := 0; i < 2; i++ {
		e := waitEvent("control_events")
		if e["boardId"] == board1.ID.String() && e["type"] == "BOARD_ACCESS_REVOKED" && e["userId"] == padmin.String() {
			seenBoard1Revoked = true
		}
		if e["boardId"] == board2.ID.String() && e["type"] == "BOARD_ROLE_CHANGED" && e["userId"] == padmin.String() && e["role"] == "viewer" {
			seenBoard2Changed = true
		}
	}
	if !seenBoard1Revoked || !seenBoard2Changed {
		t.Fatalf("expected board1 revoked (%v) and board2 role changed (%v)", seenBoard1Revoked, seenBoard2Changed)
	}

	// 5. Soft-deleting project revokes board access immediately via ResolveBoardAccess.
	if err := svc.DeleteProject(ctx, owner, proj.ID); err != nil {
		t.Fatalf("DeleteProject: %v", err)
	}
	if _, ok, err := auth.ResolveBoardAccess(ctx, pool, board1.ID, owner); err != nil || ok {
		t.Fatalf("soft-deleted project must deny ResolveBoardAccess: ok=%v err=%v", ok, err)
	}
}

func TestProjectBackgroundColorValidationAndUpdates(t *testing.T) {
	pool, _ := setupProjectsTestDB(t)
	svc := NewService(pool)
	ctx := context.Background()

	owner := insertTestUser(t, pool, "bg-owner@example.com", "BG Owner", false)
	member := insertTestUser(t, pool, "bg-member@example.com", "BG Member", false)

	// Invalid hex color rejected on create.
	bad := "red; background:url(javascript:alert(1))"
	if _, err := svc.CreateProject(ctx, owner, "Bad BG", nil, &bad); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for invalid background color, got %v", err)
	}

	// Valid lowercase hex normalized to uppercase on create and returned by ListProjects.
	initial := "#1e293b"
	proj, err := svc.CreateProject(ctx, owner, "Styled Project", nil, &initial)
	if err != nil {
		t.Fatalf("CreateProject with background color: %v", err)
	}
	if proj.BackgroundColor == nil || *proj.BackgroundColor != "#1E293B" {
		t.Fatalf("expected normalized #1E293B, got %v", proj.BackgroundColor)
	}

	if _, err := svc.AddProjectMember(ctx, owner, proj.ID, &member, "", model.ProjectRoleMember); err != nil {
		t.Fatalf("AddProjectMember: %v", err)
	}

	// Regular member cannot update project background.
	nextHex := "#0f3d5e"
	if _, err := svc.UpdateProject(ctx, member, proj.ID, ProjectPatch{
		BackgroundColor:    &nextHex,
		HasBackgroundColor: true,
	}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for regular member background update, got %v", err)
	}

	// Updating name only preserves existing backgroundColor.
	renamed := "Styled Project Renamed"
	updated, err := svc.UpdateProject(ctx, owner, proj.ID, ProjectPatch{Name: &renamed})
	if err != nil {
		t.Fatalf("UpdateProject name only: %v", err)
	}
	if updated.BackgroundColor == nil || *updated.BackgroundColor != "#1E293B" {
		t.Fatalf("expected backgroundColor preserved as #1E293B, got %v", updated.BackgroundColor)
	}

	// Updating backgroundColor to another valid hex updates and normalizes it.
	updated, err = svc.UpdateProject(ctx, owner, proj.ID, ProjectPatch{
		BackgroundColor:    &nextHex,
		HasBackgroundColor: true,
	})
	if err != nil {
		t.Fatalf("UpdateProject backgroundColor: %v", err)
	}
	if updated.BackgroundColor == nil || *updated.BackgroundColor != "#0F3D5E" {
		t.Fatalf("expected #0F3D5E, got %v", updated.BackgroundColor)
	}

	// ListProjects returns the updated backgroundColor.
	list, err := svc.ListProjects(ctx, owner)
	if err != nil || len(list) != 1 || list[0].BackgroundColor == nil || *list[0].BackgroundColor != "#0F3D5E" {
		t.Fatalf("ListProjects mismatch: err=%v list=%+v", err, list)
	}

	// Explicitly setting nil resets backgroundColor back to Theme Default (nil).
	updated, err = svc.UpdateProject(ctx, owner, proj.ID, ProjectPatch{
		BackgroundColor:    nil,
		HasBackgroundColor: true,
	})
	if err != nil {
		t.Fatalf("UpdateProject reset backgroundColor: %v", err)
	}
	if updated.BackgroundColor != nil {
		t.Fatalf("expected nil backgroundColor after reset, got %q", *updated.BackgroundColor)
	}
}

func TestConcurrentUpdateProjectPreservesDisjointFields(t *testing.T) {
	pool, _ := setupProjectsTestDB(t)
	svc := NewService(pool)
	ctx := context.Background()

	owner := insertTestUser(t, pool, "conc-proj-owner@example.com", "Owner", false)
	proj, err := svc.CreateProject(ctx, owner, "Initial Name", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}

	nextName := "Updated Name"
	nextBG := "#1E293B"
	var wg stdsync.WaitGroup
	startCh := make(chan struct{})
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-startCh
		if _, err := svc.UpdateProject(ctx, owner, proj.ID, ProjectPatch{Name: &nextName}); err != nil {
			t.Errorf("concurrent name update failed: %v", err)
		}
	}()
	go func() {
		defer wg.Done()
		<-startCh
		if _, err := svc.UpdateProject(ctx, owner, proj.ID, ProjectPatch{
			BackgroundColor:    &nextBG,
			HasBackgroundColor: true,
		}); err != nil {
			t.Errorf("concurrent background update failed: %v", err)
		}
	}()
	close(startCh)
	wg.Wait()

	list, err := svc.ListProjects(ctx, owner)
	if err != nil || len(list) != 1 {
		t.Fatalf("ListProjects: err=%v len=%d", err, len(list))
	}
	if list[0].Name != nextName {
		t.Fatalf("lost name update: got %q, want %q", list[0].Name, nextName)
	}
	if list[0].BackgroundColor == nil || *list[0].BackgroundColor != nextBG {
		t.Fatalf("lost backgroundColor update: got %v, want %q", list[0].BackgroundColor, nextBG)
	}
}

func TestProjectCustomOrderAndPinningPerUser(t *testing.T) {
	pool, _ := setupProjectsTestDB(t)
	svc := NewService(pool)
	ctx := context.Background()

	alice := insertTestUser(t, pool, "order-alice@example.com", "Alice", false)
	bob := insertTestUser(t, pool, "order-bob@example.com", "Bob", false)
	charlie := insertTestUser(t, pool, "order-charlie@example.com", "Charlie", false)

	p1, err := svc.CreateProject(ctx, alice, "Project Alpha", nil)
	if err != nil {
		t.Fatalf("CreateProject p1: %v", err)
	}
	p2, err := svc.CreateProject(ctx, alice, "Project Beta", nil)
	if err != nil {
		t.Fatalf("CreateProject p2: %v", err)
	}
	p3, err := svc.CreateProject(ctx, alice, "Project Gamma", nil)
	if err != nil {
		t.Fatalf("CreateProject p3: %v", err)
	}
	// Private project owned by Charlie (Alice has no access).
	pPrivate, err := svc.CreateProject(ctx, charlie, "Private Project", nil)
	if err != nil {
		t.Fatalf("CreateProject pPrivate: %v", err)
	}

	// Give Bob board-only access to p1 & p2 (no project_members rows!) to verify board-only members can pin/reorder.
	b1, err := svc.CreateBoard(ctx, alice, p1.ID, "Board 1")
	if err != nil {
		t.Fatalf("CreateBoard b1: %v", err)
	}
	b2, err := svc.CreateBoard(ctx, alice, p2.ID, "Board 2")
	if err != nil {
		t.Fatalf("CreateBoard b2: %v", err)
	}
	if _, err := svc.UpsertBoardMember(ctx, alice, b1.ID, &bob, "", model.BoardRoleViewer, true); err != nil {
		t.Fatalf("UpsertBoardMember b1: %v", err)
	}
	if _, err := svc.UpsertBoardMember(ctx, alice, b2.ID, &bob, "", model.BoardRoleEditor, true); err != nil {
		t.Fatalf("UpsertBoardMember b2: %v", err)
	}

	// Reject duplicate or nil UUIDs on ReorderProjects.
	if _, err := svc.ReorderProjects(ctx, alice, []uuid.UUID{p1.ID, p1.ID}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for duplicate projectIds, got %v", err)
	}
	if _, err := svc.ReorderProjects(ctx, alice, []uuid.UUID{uuid.Nil}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for nil projectId, got %v", err)
	}

	// Alice reorders [p3, p1, p2] while including unauthorized pPrivate (safely ignored).
	persisted, err := svc.ReorderProjects(ctx, alice, []uuid.UUID{p3.ID, pPrivate.ID, p1.ID, p2.ID})
	if err != nil {
		t.Fatalf("Alice ReorderProjects: %v", err)
	}
	if len(persisted) != 3 || persisted[0] != p3.ID || persisted[1] != p1.ID || persisted[2] != p2.ID {
		t.Fatalf("unexpected persisted order: %+v", persisted)
	}

	// Alice cannot pin Charlie's private project.
	if _, err := svc.SetProjectPinned(ctx, alice, pPrivate.ID, true); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden pinning private project, got %v", err)
	}

	// Alice pins p2 -> p2 moves to top while preserving customOrder for all three.
	if pinned, err := svc.SetProjectPinned(ctx, alice, p2.ID, true); err != nil || !pinned {
		t.Fatalf("Alice SetProjectPinned(p2, true): pinned=%v err=%v", pinned, err)
	}

	aliceList, err := svc.ListProjects(ctx, alice)
	if err != nil || len(aliceList) != 3 {
		t.Fatalf("Alice ListProjects: len=%d err=%v", len(aliceList), err)
	}
	if aliceList[0].ID != p2.ID || !aliceList[0].IsPinned {
		t.Fatalf("expected pinned p2 first, got %+v", aliceList[0])
	}
	if aliceList[1].ID != p3.ID || aliceList[2].ID != p1.ID {
		t.Fatalf("expected [p2(pinned), p3, p1], got [%s, %s, %s]", aliceList[0].ID, aliceList[1].ID, aliceList[2].ID)
	}
	if aliceList[0].CustomOrder == nil || *aliceList[0].CustomOrder != 2 ||
		aliceList[1].CustomOrder == nil || *aliceList[1].CustomOrder != 0 ||
		aliceList[2].CustomOrder == nil || *aliceList[2].CustomOrder != 1 {
		t.Fatalf("expected preserved customOrder values, got %v, %v, %v",
			aliceList[0].CustomOrder, aliceList[1].CustomOrder, aliceList[2].CustomOrder)
	}

	// Newly created project p4 has customOrder=nil so it surfaces at top of unpinned projects (after pinned p2).
	p4, err := svc.CreateProject(ctx, alice, "Project Delta", nil)
	if err != nil {
		t.Fatalf("CreateProject p4: %v", err)
	}
	aliceList2, err := svc.ListProjects(ctx, alice)
	if err != nil || len(aliceList2) != 4 {
		t.Fatalf("Alice ListProjects after p4: len=%d err=%v", len(aliceList2), err)
	}
	if aliceList2[0].ID != p2.ID || aliceList2[1].ID != p4.ID || aliceList2[1].CustomOrder != nil {
		t.Fatalf("expected [p2(pinned), p4(nil order), p3, p1], got %+v", aliceList2)
	}

	// Board-only member Bob can independently pin p1 and reorder [p1, p2] without affecting Alice.
	if pinned, err := svc.SetProjectPinned(ctx, bob, p1.ID, true); err != nil || !pinned {
		t.Fatalf("Bob SetProjectPinned(p1, true): pinned=%v err=%v", pinned, err)
	}
	if _, err := svc.ReorderProjects(ctx, bob, []uuid.UUID{p1.ID, p2.ID}); err != nil {
		t.Fatalf("Bob ReorderProjects: %v", err)
	}
	bobList, err := svc.ListProjects(ctx, bob)
	if err != nil || len(bobList) != 2 {
		t.Fatalf("Bob ListProjects: len=%d err=%v", len(bobList), err)
	}
	if bobList[0].ID != p1.ID || !bobList[0].IsPinned || bobList[1].ID != p2.ID || bobList[1].IsPinned {
		t.Fatalf("unexpected Bob project list: %+v", bobList)
	}

	// Alice unpins p2 -> p2 returns to its saved position after p4, p3, p1.
	if pinned, err := svc.SetProjectPinned(ctx, alice, p2.ID, false); err != nil || pinned {
		t.Fatalf("Alice SetProjectPinned(p2, false): pinned=%v err=%v", pinned, err)
	}
	aliceList3, err := svc.ListProjects(ctx, alice)
	if err != nil || len(aliceList3) != 4 {
		t.Fatalf("Alice ListProjects after unpin: len=%d err=%v", len(aliceList3), err)
	}
	if aliceList3[0].ID != p4.ID || aliceList3[1].ID != p3.ID || aliceList3[2].ID != p1.ID || aliceList3[3].ID != p2.ID {
		t.Fatalf("expected [p4, p3, p1, p2] after unpin, got [%s, %s, %s, %s]",
			aliceList3[0].ID, aliceList3[1].ID, aliceList3[2].ID, aliceList3[3].ID)
	}
}
