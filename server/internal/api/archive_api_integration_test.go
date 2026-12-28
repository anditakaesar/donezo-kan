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

func TestArchivedCardsHTTPEndpointsAndRBAC(t *testing.T) {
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

	_, err = pool.Exec(ctx, `TRUNCATE users, projects CASCADE`)
	if err != nil {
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

	// Bootstrap owner + outsider account.
	ownerClient := newClient()
	resp := doJSON(ownerClient, http.MethodPost, "/api/auth/setup", map[string]string{
		"email": "arch-http-owner@example.com", "name": "Owner", "password": "owner-password-1234",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("bootstrap status = %d, want 201", resp.StatusCode)
	}

	outsiderClient := newClient()
	resp = doJSON(outsiderClient, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "arch-http-outsider@example.com", "name": "Outsider", "password": "outsider-password-1234",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("outsider register status = %d, want 201", resp.StatusCode)
	}

	// Create project + board + list + card, then archive the card.
	var ownerID uuid.UUID
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'arch-http-owner@example.com'`).Scan(&ownerID)
	proj, _ := projSvc.CreateProject(ctx, ownerID, "HTTP Archive Proj", nil)
	board, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "HTTP Archive Board")

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }
	listID := uuid.New()
	cardID := uuid.New()
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: raw(map[string]any{"listId": listID, "title": "Done", "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Archived HTTP Card", "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardArchived, HLC: hlcAt(3),
		Payload: raw(map[string]any{"cardId": cardID}),
	})

	// Outsider must receive 403 on both archived-cards list and detail endpoints.
	resp = doJSON(outsiderClient, http.MethodGet, "/api/boards/"+board.ID.String()+"/archived-cards", nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outsider list archived cards status = %d, want 403", resp.StatusCode)
	}
	resp = doJSON(outsiderClient, http.MethodGet, "/api/boards/"+board.ID.String()+"/archived-cards/"+cardID.String(), nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outsider archived card detail status = %d, want 403", resp.StatusCode)
	}

	// Owner gets 200 with card summary and 200 on detail endpoint.
	resp = doJSON(ownerClient, http.MethodGet, "/api/boards/"+board.ID.String()+"/archived-cards?q=http", nil)
	var listBody sync.ArchivedCardsPage
	_ = json.NewDecoder(resp.Body).Decode(&listBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || listBody.Total != 1 || len(listBody.Cards) != 1 || listBody.Cards[0].Card.ID != cardID {
		t.Fatalf("owner GET archived-cards = (%d, %+v)", resp.StatusCode, listBody)
	}

	resp = doJSON(ownerClient, http.MethodGet, "/api/boards/"+board.ID.String()+"/archived-cards/"+cardID.String(), nil)
	var detailBody model.ArchivedCardDetail
	_ = json.NewDecoder(resp.Body).Decode(&detailBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || detailBody.Card.ID != cardID || !detailBody.PrevListAlive {
		t.Fatalf("owner GET archived-card detail = (%d, %+v)", resp.StatusCode, detailBody)
	}
}
