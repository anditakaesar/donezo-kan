package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/attachments"
	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
	"donezo-kanban/server/internal/storage"
	syncpkg "donezo-kanban/server/internal/sync"
)

func TestAttachmentsHTTPEndpointsLocalAndS3(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL attachment HTTP integration test")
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
	syncSvc := syncpkg.NewService(pool, nil)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))

	localStore, err := storage.NewLocalStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStore: %v", err)
	}
	attSvc := attachments.NewService(pool, localStore, attachments.Config{
		MaxFileSizeBytes:      1024, // 1 KiB cap for easy 413 test
		MaxAttachmentsPerCard: 10,
		S3PresignTTL:          5 * time.Minute,
	}, logger)

	ts := httptest.NewServer(NewRouter(RouterDeps{
		Config:             cfg,
		Logger:             logger,
		Pool:               pool,
		AuthService:        authSvc,
		ProjectsService:    projSvc,
		SyncService:        syncSvc,
		AttachmentsService: attSvc,
	}))
	defer ts.Close()

	newClient := func() *http.Client {
		jar, _ := cookiejar.New(nil)
		return &http.Client{
			Jar: jar,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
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
	doUpload := func(c *http.Client, baseURL, path, filename string, data []byte, withCSRF bool) *http.Response {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		part, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatalf("CreateFormFile: %v", err)
		}
		_, _ = part.Write(data)
		_ = mw.Close()

		req, err := http.NewRequest(http.MethodPost, baseURL+path, &body)
		if err != nil {
			t.Fatalf("NewRequest upload: %v", err)
		}
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Origin", appOrigin)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		if withCSRF {
			req.Header.Set("X-CSRF-Protection", "1")
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("upload %s: %v", path, err)
		}
		return resp
	}

	// Setup Owner, Editor 1, Editor 2, Viewer, Outsider Admin.
	ownerClient := newClient()
	r := doJSON(ownerClient, http.MethodPost, "/api/auth/setup", map[string]string{
		"email": "att-http-owner@example.com", "name": "Owner", "password": "owner-password-1234",
	})
	r.Body.Close()

	editor1Client := newClient()
	r = doJSON(editor1Client, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "att-http-ed1@example.com", "name": "Editor 1", "password": "editor1-password-1234",
	})
	r.Body.Close()

	editor2Client := newClient()
	r = doJSON(editor2Client, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "att-http-ed2@example.com", "name": "Editor 2", "password": "editor2-password-1234",
	})
	r.Body.Close()

	viewerClient := newClient()
	r = doJSON(viewerClient, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "att-http-viewer@example.com", "name": "Viewer", "password": "viewer-password-1234",
	})
	r.Body.Close()

	outsiderAdminClient := newClient()
	r = doJSON(outsiderAdminClient, http.MethodPost, "/api/auth/register", map[string]string{
		"email": "att-http-admin@example.com", "name": "Outsider Admin", "password": "outsider-password-1234",
	})
	r.Body.Close()
	_, _ = pool.Exec(ctx, `UPDATE users SET is_admin = true WHERE email = 'att-http-admin@example.com'`)

	var ownerID, ed1ID, ed2ID, viewerID uuid.UUID
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'att-http-owner@example.com'`).Scan(&ownerID)
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'att-http-ed1@example.com'`).Scan(&ed1ID)
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'att-http-ed2@example.com'`).Scan(&ed2ID)
	_ = pool.QueryRow(ctx, `SELECT id FROM users WHERE email = 'att-http-viewer@example.com'`).Scan(&viewerID)

	proj, _ := projSvc.CreateProject(ctx, ownerID, "HTTP Att Proj", nil)
	board, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "HTTP Att Board")
	for _, m := range []struct {
		id   uuid.UUID
		role model.BoardRole
	}{
		{ed1ID, model.BoardRoleEditor},
		{ed2ID, model.BoardRoleEditor},
		{viewerID, model.BoardRoleViewer},
	} {
		_, _ = projSvc.AddProjectMember(ctx, ownerID, proj.ID, &m.id, "", model.ProjectRoleMember)
		_, _ = projSvc.UpsertBoardMember(ctx, ownerID, board.ID, &m.id, "", m.role, true)
	}

	now := time.Now().UTC()
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	hlcStr := func(c uint16) string { return (hlc.HLC{WallMs: now.UnixMilli(), Counter: c}).String() }
	cid := uuid.New()
	listID := uuid.New()
	cardID := uuid.New()
	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcStr(1),
		Payload: raw(map[string]any{"listId": listID, "title": "Backlog", "position": 65536.0}),
	})
	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcStr(2),
		Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Upload Card", "position": 65536.0}),
	})

	attPath := "/api/boards/" + board.ID.String() + "/cards/" + cardID.String() + "/attachments"
	pngBytes := []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 1, 2, 3}
	pdfBytes := []byte("%PDF-1.7\n%test-pdf-body")

	// 1. Missing CSRF header must return 403.
	resp := doUpload(editor1Client, ts.URL, attPath, "shot.png", pngBytes, false)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("missing CSRF status = %d, want 403", resp.StatusCode)
	}

	// 2. Outsider instance admin gets 403 on list.
	resp = doJSON(outsiderAdminClient, http.MethodGet, attPath, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("outsider admin list status = %d, want 403", resp.StatusCode)
	}

	// 3. Viewer cannot upload (403).
	resp = doUpload(viewerClient, ts.URL, attPath, "shot.png", pngBytes, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("viewer upload status = %d, want 403", resp.StatusCode)
	}

	// 4. SVG rejected with 415 Unsupported Media Type.
	resp = doUpload(editor1Client, ts.URL, attPath, "xss.svg", []byte(`<svg onload="alert(1)"/>`), true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("svg upload status = %d, want 415", resp.StatusCode)
	}

	// 5. Oversized file (> 1 KiB test cap) rejected with 413.
	resp = doUpload(editor1Client, ts.URL, attPath, "big.txt", bytes.Repeat([]byte("a"), 2048), true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized upload status = %d, want 413", resp.StatusCode)
	}

	// 6. Editor 1 uploads PNG & PDF.
	resp = doUpload(editor1Client, ts.URL, attPath, "preview.png", pngBytes, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("png upload status = %d, want 201", resp.StatusCode)
	}
	var pngResp struct {
		Attachment model.CardAttachment `json:"attachment"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&pngResp)
	resp.Body.Close()

	resp = doUpload(editor1Client, ts.URL, attPath, "doc.pdf", pdfBytes, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("pdf upload status = %d, want 201", resp.StatusCode)
	}
	var pdfResp struct {
		Attachment model.CardAttachment `json:"attachment"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&pdfResp)
	resp.Body.Close()

	// 7. Inline image preview returns inline disposition + nosniff.
	resp = doJSON(viewerClient, http.MethodGet, attPath+"/"+pngResp.Attachment.ID.String()+"/download?inline=1", nil)
	gotBody, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(gotBody, pngBytes) {
		t.Fatalf("inline png download failed: status=%d len=%d", resp.StatusCode, len(gotBody))
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "inline;") || resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("unexpected png headers: disp=%q nosniff=%q", resp.Header.Get("Content-Disposition"), resp.Header.Get("X-Content-Type-Options"))
	}

	// 8. PDF with ?inline=1 MUST still force Content-Disposition: attachment.
	resp = doJSON(viewerClient, http.MethodGet, attPath+"/"+pdfResp.Attachment.ID.String()+"/download?inline=1", nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "attachment;") {
		t.Fatalf("expected forced attachment disposition for pdf, status=%d disp=%q", resp.StatusCode, resp.Header.Get("Content-Disposition"))
	}

	// 9. Editor 2 cannot delete Editor 1's attachment (403); Owner CAN delete it (200).
	resp = doJSON(editor2Client, http.MethodDelete, attPath+"/"+pdfResp.Attachment.ID.String(), nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("editor2 delete status = %d, want 403", resp.StatusCode)
	}
	resp = doJSON(ownerClient, http.MethodDelete, attPath+"/"+pdfResp.Attachment.ID.String(), nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("owner delete status = %d, want 200", resp.StatusCode)
	}

	// 10. Archive card -> download still 200, upload returns 409 CARD_ARCHIVED.
	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardArchived, HLC: hlcStr(3),
		Payload: raw(map[string]any{"cardId": cardID}),
	})
	resp = doJSON(viewerClient, http.MethodGet, attPath+"/"+pngResp.Attachment.ID.String()+"/download", nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("archived card download status = %d, want 200", resp.StatusCode)
	}
	resp = doUpload(ownerClient, ts.URL, attPath, "blocked.txt", []byte("blocked"), true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("archived card upload status = %d, want 409", resp.StatusCode)
	}

	// 11. S3 backend HTTP test: upload PUTs to mock S3, download returns 302 presigned URL, CSP includes S3 PublicOrigin.
	var mu sync.Mutex
	s3Objects := map[string][]byte{}
	mockS3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodPut:
			b, _ := io.ReadAll(r.Body)
			s3Objects[r.URL.Path] = b
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			delete(s3Objects, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer mockS3.Close()

	s3Store, err := storage.NewS3Store(storage.S3Config{
		Endpoint:        mockS3.URL,
		PublicEndpoint:  "https://s3.public.example.com",
		Region:          "us-east-1",
		Bucket:          "attachments-bkt",
		AccessKeyID:     "AKIA",
		SecretAccessKey: "SECRET",
		UsePathStyle:    true,
		HTTPClient:      mockS3.Client(),
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}
	s3AttSvc := attachments.NewService(pool, s3Store, attachments.Config{
		MaxFileSizeBytes:      1024 * 1024,
		MaxAttachmentsPerCard: 10,
		S3PresignTTL:          5 * time.Minute,
	}, logger)
	tsS3 := httptest.NewServer(NewRouter(RouterDeps{
		Config:             cfg,
		Logger:             logger,
		Pool:               pool,
		AuthService:        authSvc,
		ProjectsService:    projSvc,
		SyncService:        syncSvc,
		AttachmentsService: s3AttSvc,
	}))
	defer tsS3.Close()

	// Create a fresh active card for S3 test.
	s3CardID := uuid.New()
	_, _ = syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcStr(4),
		Payload: raw(map[string]any{"cardId": s3CardID, "listId": listID, "title": "S3 Card", "position": 131072.0}),
	})
	s3Client := newClient()
	// Login as owner on tsS3
	loginBuf := bytes.NewBufferString(`{"email":"att-http-owner@example.com","password":"owner-password-1234"}`)
	loginReq, _ := http.NewRequest(http.MethodPost, tsS3.URL+"/api/auth/login", loginBuf)
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("Origin", appOrigin)
	loginReq.Header.Set("Sec-Fetch-Site", "same-origin")
	loginReq.Header.Set("X-CSRF-Protection", "1")
	lr, err := s3Client.Do(loginReq)
	if err != nil || lr.StatusCode != http.StatusOK {
		t.Fatalf("s3 owner login failed: err=%v status=%v", err, lr)
	}
	cspHeader := lr.Header.Get("Content-Security-Policy")
	lr.Body.Close()
	if !strings.Contains(cspHeader, "img-src 'self' data: https://s3.public.example.com;") {
		t.Fatalf("expected CSP img-src to include S3 public origin, got: %s", cspHeader)
	}

	s3Path := "/api/boards/" + board.ID.String() + "/cards/" + s3CardID.String() + "/attachments"
	resp = doUpload(s3Client, tsS3.URL, s3Path, "cloud.png", pngBytes, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("s3 upload status = %d, want 201", resp.StatusCode)
	}
	var s3Up struct {
		Attachment model.CardAttachment `json:"attachment"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&s3Up)
	resp.Body.Close()

	dlReq, _ := http.NewRequest(http.MethodGet, tsS3.URL+s3Path+"/"+s3Up.Attachment.ID.String()+"/download?inline=1", nil)
	dlResp, err := s3Client.Do(dlReq)
	if err != nil {
		t.Fatalf("s3 download req: %v", err)
	}
	dlResp.Body.Close()
	if dlResp.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 Found for S3 download, got %d", dlResp.StatusCode)
	}
	if !strings.Contains(dlResp.Header.Get("Cache-Control"), "no-store") {
		t.Fatalf("expected no-store Cache-Control on S3 redirect, got %q", dlResp.Header.Get("Cache-Control"))
	}
	loc, err := url.Parse(dlResp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("parse S3 Location header: %v", err)
	}
	if loc.Scheme != "https" || loc.Host != "s3.public.example.com" || loc.Query().Get("X-Amz-Signature") == "" {
		t.Fatalf("unexpected S3 presigned redirect URL: %s", loc.String())
	}
	if !strings.HasPrefix(loc.Query().Get("response-content-disposition"), "inline;") || loc.Query().Get("response-content-type") != "image/png" {
		t.Fatalf("unexpected presigned response headers: %v", loc.Query())
	}
}
