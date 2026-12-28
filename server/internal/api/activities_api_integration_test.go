package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
	"donezo-kanban/server/internal/sync"
)

func TestCardActivitiesHTTPEndpointAndRBAC(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL API integration test")
	}

	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("db.NewPool: %v", err)
	}
	defer pool.Close()

	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("db.MigrateUp: %v", err)
	}

	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		t.Fatalf("truncate tables: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
	})

	const appOrigin = "http://localhost:5173"
	cfg := config.Config{
		DatabaseURL:     dsn,
		AppOrigin:       appOrigin,
		AllowOpenSignup: true,
		SecureCookies:   false,
	}
	authSvc := auth.NewService(pool, cfg.AppOrigin, cfg.AllowOpenSignup)
	projSvc := projects.NewService(pool)
	syncSvc := sync.NewService(pool, nil)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))

	ts := httptest.NewServer(NewRouter(RouterDeps{
		Config:          cfg,
		Logger:          logger,
		Pool:            pool,
		AuthService:     authSvc,
		ProjectsService: projSvc,
		SyncService:     syncSvc,
	}))
	defer ts.Close()

	newClient := func() *http.Client {
		jar, _ := cookiejar.New(nil)
		return &http.Client{Jar: jar}
	}
	doJSON := func(c *http.Client, method, path string, body any) *http.Response {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req, err := http.NewRequest(method, ts.URL+path, &buf)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", appOrigin)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.Header.Set("X-CSRF-Protection", "1")
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// Bootstrap owner + viewer + non-member instance admin (must NOT bypass board RBAC).
	ownerClient := newClient()
	resp := doJSON(ownerClient, http.MethodPost, "/api/auth/setup", map[string]string{
		"email": "act-http-owner@example.com", "name": "Owner", "password": "owner-password-1234",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("setup status = %d, want 201", resp.StatusCode)
	}

	viewerClient := newClient()
	resp = doJSON(viewerClient, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "act-http-viewer@example.com", "name": "Viewer", "password": "viewer-password-1234",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("viewer register status = %d, want 201", resp.StatusCode)
	}

	outsiderAdminClient := newClient()
	resp = doJSON(outsiderAdminClient, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "act-http-outsider@example.com", "name": "Outsider Admin", "password": "outsider-password-1234",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("outsider register status = %d, want 201", resp.StatusCode)
	}

	var ownerID, viewerID, outsiderID uuid.UUID
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'act-http-owner@example.com'`).Scan(&ownerID)
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'act-http-viewer@example.com'`).Scan(&viewerID)
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'act-http-outsider@example.com'`).Scan(&outsiderID)
	// Promote outsider to instance admin to ensure is_admin does NOT bypass private board RBAC.
	_, _ = pool.Exec(ctx, `UPDATE users SET is_admin = true WHERE id = $1`, outsiderID)

	proj, _ := projSvc.CreateProject(ctx, ownerID, "HTTP Activity Proj", nil)
	boardA, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Board A")
	boardB, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Board B")
	if _, err := projSvc.AddProjectMember(ctx, ownerID, proj.ID, &viewerID, "", model.ProjectRoleMember); err != nil {
		t.Fatalf("AddProjectMember viewer: %v", err)
	}
	if _, err := projSvc.UpsertBoardMember(ctx, ownerID, boardA.ID, &viewerID, "", model.BoardRoleViewer, false); err != nil {
		t.Fatalf("UpsertBoardMember viewer: %v", err)
	}

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

	listA1, listA2, listB1 := uuid.New(), uuid.New(), uuid.New()
	activeCardA, archivedCardA, cardB := uuid.New(), uuid.New(), uuid.New()

	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: raw(map[string]any{"listId": listA1, "title": "To Do", "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(2),
		Payload: raw(map[string]any{"listId": listA2, "title": "Doing", "position": 131072.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(3),
		Payload: raw(map[string]any{"cardId": activeCardA, "listId": listA1, "title": "Active Card", "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardMoved, HLC: hlcAt(4),
		Payload: raw(map[string]any{"cardId": activeCardA, "listId": listA2, "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(5),
		Payload: raw(map[string]any{"commentId": uuid.New(), "cardId": activeCardA, "body": "Hello"}),
	})

	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(6),
		Payload: raw(map[string]any{"cardId": archivedCardA, "listId": listA1, "title": "Archived Card", "position": 131072.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, boardA.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardArchived, HLC: hlcAt(7),
		Payload: raw(map[string]any{"cardId": archivedCardA}),
	})

	_, _ = syncSvc.ApplyOp(ctx, boardB.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(8),
		Payload: raw(map[string]any{"listId": listB1, "title": "B List", "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, boardB.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(9),
		Payload: raw(map[string]any{"cardId": cardB, "listId": listB1, "title": "B Card", "position": 65536.0}),
	})

	activePath := "/api/boards/" + boardA.ID.String() + "/cards/" + activeCardA.String() + "/activities"

	// 1. Outsider (even with is_admin=true) must receive 403.
	resp = doJSON(outsiderAdminClient, http.MethodGet, activePath, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outsider admin status = %d, want 403", resp.StatusCode)
	}

	// 2. Read-only viewer gets 200 with pagination and category filtering.
	resp = doJSON(viewerClient, http.MethodGet, activePath+"?limit=2", nil)
	var page1 sync.CardActivitiesPage
	_ = json.NewDecoder(resp.Body).Decode(&page1)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(page1.Activities) != 2 || !page1.HasMore || page1.NextCursor == nil {
		t.Fatalf("viewer page1 status=%d body=%+v", resp.StatusCode, page1)
	}
	if page1.Activities[0].Action != model.ActivityCommentAdded || page1.Activities[1].Action != model.ActivityCardMoved {
		t.Fatalf("unexpected page1 order: %+v", page1.Activities)
	}

	resp = doJSON(viewerClient, http.MethodGet, activePath+"?limit=2&cursor="+*page1.NextCursor, nil)
	var page2 sync.CardActivitiesPage
	_ = json.NewDecoder(resp.Body).Decode(&page2)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(page2.Activities) != 1 || page2.HasMore || page2.Activities[0].Action != model.ActivityCardCreated {
		t.Fatalf("viewer page2 status=%d body=%+v", resp.StatusCode, page2)
	}

	resp = doJSON(ownerClient, http.MethodGet, activePath+"?category=comments", nil)
	var commentsPage sync.CardActivitiesPage
	_ = json.NewDecoder(resp.Body).Decode(&commentsPage)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(commentsPage.Activities) != 1 || commentsPage.Activities[0].Action != model.ActivityCommentAdded {
		t.Fatalf("comments category status=%d body=%+v", resp.StatusCode, commentsPage)
	}

	// 3. Archived card must return 404 (active cards only).
	resp = doJSON(ownerClient, http.MethodGet, "/api/boards/"+boardA.ID.String()+"/cards/"+archivedCardA.String()+"/activities", nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("archived card activities status = %d, want 404", resp.StatusCode)
	}

	// 4. Cross-board card ID must return 404.
	resp = doJSON(ownerClient, http.MethodGet, "/api/boards/"+boardA.ID.String()+"/cards/"+cardB.String()+"/activities", nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("cross-board card activities status = %d, want 404", resp.StatusCode)
	}

	// 5. Invalid query parameters must return 400.
	for _, bad := range []string{"?category=unknown", "?limit=-5", "?cursor=!!!"} {
		resp = doJSON(ownerClient, http.MethodGet, activePath+bad, nil)
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("bad query %s status = %d, want 400", bad, resp.StatusCode)
		}
	}
}
