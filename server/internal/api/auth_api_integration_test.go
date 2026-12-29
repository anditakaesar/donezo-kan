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
	"strings"
	"testing"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/version"
)

func TestAuthHTTPFlowAndSecurityBoundaries(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL HTTP integration test")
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

	const appOrigin = "http://localhost:5173"
	cfg := config.Config{
		DatabaseURL:     dsn,
		AppOrigin:       appOrigin,
		AllowOpenSignup: false,
		SecureCookies:   false,
	}
	authSvc := auth.NewService(pool, cfg.AppOrigin, cfg.AllowOpenSignup)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))

	ts := httptest.NewServer(NewRouter(RouterDeps{
		Config:      cfg,
		Pool:        pool,
		AuthService: authSvc,
		Logger:      logger,
	}))
	defer ts.Close()

	newClient := func() *http.Client {
		jar, _ := cookiejar.New(nil)
		return &http.Client{Jar: jar}
	}

	doJSON := func(c *http.Client, method, path string, body any, withCSRF bool) *http.Response {
		t.Helper()
		var rdr io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, ts.URL+path, rdr)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if withCSRF {
			req.Header.Set("Origin", appOrigin)
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			req.Header.Set("X-CSRF-Protection", "1")
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("%s %s error: %v", method, path, err)
		}
		return resp
	}

	adminClient := newClient()

	// 1. Initial status is uninitialized.
	resp := doJSON(adminClient, http.MethodGet, "/api/auth/status", nil, false)
	var status auth.AuthStatus
	_ = json.NewDecoder(resp.Body).Decode(&status)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || status.Initialized {
		t.Fatalf("initial status = (%d, %+v), want 200 initialized=false", resp.StatusCode, status)
	}

	// 2. Setup without CSRF headers MUST fail 403.
	resp = doJSON(adminClient, http.MethodPost, "/api/auth/setup", map[string]string{
		"email": "admin@example.com", "name": "Admin", "password": "admin-password-1234",
	}, false)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("setup without CSRF status = %d, want 403", resp.StatusCode)
	}

	// 3. Setup with CSRF succeeds and sets HttpOnly session cookie.
	resp = doJSON(adminClient, http.MethodPost, "/api/auth/setup", map[string]string{
		"email": "admin@example.com", "name": "Admin", "password": "admin-password-1234",
	}, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("setup status = %d, want 201", resp.StatusCode)
	}
	if setCookie := resp.Header.Get("Set-Cookie"); !strings.Contains(setCookie, "HttpOnly") || !strings.Contains(setCookie, "SameSite=Lax") {
		t.Fatalf("unexpected Set-Cookie header: %q", setCookie)
	}

	// 4. Admin creates an invite for a regular user.
	resp = doJSON(adminClient, http.MethodPost, "/api/admin/invites", map[string]string{
		"email": "member@example.com",
	}, true)
	var invite auth.IssuedToken
	_ = json.NewDecoder(resp.Body).Decode(&invite)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated || invite.Token == "" {
		t.Fatalf("create invite = (%d, %+v), want 201 with token", resp.StatusCode, invite)
	}

	// 5. Regular user registers via invite token.
	memberClient := newClient()
	resp = doJSON(memberClient, http.MethodPost, "/api/auth/register", map[string]string{
		"token":    invite.Token,
		"name":     "Regular Member",
		"password": "member-password-1234",
	}, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("register status = %d, want 201", resp.StatusCode)
	}

	// 6. Regular user is forbidden from admin endpoints (403).
	resp = doJSON(memberClient, http.MethodPost, "/api/admin/invites", map[string]string{
		"email": "other@example.com",
	}, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin /api/admin/invites status = %d, want 403", resp.StatusCode)
	}

	// 7. Regular user updates preferences and reads /api/me.
	resp = doJSON(memberClient, http.MethodPatch, "/api/me/preferences", map[string]any{
		"subscribeToOwnCards": false,
		"locale":              "en-GB",
	}, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH /api/me/preferences status = %d, want 200", resp.StatusCode)
	}

	resp = doJSON(memberClient, http.MethodGet, "/api/me", nil, false)
	var meBody struct {
		Version     string `json:"version"`
		Preferences struct {
			SubscribeToOwnCards bool   `json:"subscribeToOwnCards"`
			Locale              string `json:"locale"`
		} `json:"preferences"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&meBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || meBody.Preferences.SubscribeToOwnCards || meBody.Preferences.Locale != "en-GB" || meBody.Version != version.Current() {
		t.Fatalf("GET /api/me unexpected response: status=%d body=%+v wantVersion=%q", resp.StatusCode, meBody, version.Current())
	}

	// 8. Logout invalidates session cookie.
	resp = doJSON(memberClient, http.MethodPost, "/api/auth/logout", nil, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("logout status = %d, want 200", resp.StatusCode)
	}
	resp = doJSON(memberClient, http.MethodGet, "/api/me", nil, false)
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("GET /api/me after logout status = %d, want 401", resp.StatusCode)
	}
}

func TestAccountSelfServiceHTTPEndpoints(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL HTTP integration test")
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

	const appOrigin = "http://localhost:5173"
	cfg := config.Config{
		DatabaseURL:     dsn,
		AppOrigin:       appOrigin,
		AllowOpenSignup: false,
		SecureCookies:   false,
	}
	authSvc := auth.NewService(pool, cfg.AppOrigin, cfg.AllowOpenSignup)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))

	ts := httptest.NewServer(NewRouter(RouterDeps{
		Config:      cfg,
		Pool:        pool,
		AuthService: authSvc,
		Logger:      logger,
	}))
	defer ts.Close()

	newClient := func() *http.Client {
		jar, _ := cookiejar.New(nil)
		return &http.Client{Jar: jar}
	}

	doJSON := func(c *http.Client, method, path string, body any, ua string) *http.Response {
		t.Helper()
		var rdr io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, ts.URL+path, rdr)
		if err != nil {
			t.Fatalf("NewRequest: %v", err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if ua != "" {
			req.Header.Set("User-Agent", ua)
		}
		req.Header.Set("Origin", appOrigin)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.Header.Set("X-CSRF-Protection", "1")
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("%s %s error: %v", method, path, err)
		}
		return resp
	}

	device1 := newClient()
	resp := doJSON(device1, http.MethodPost, "/api/auth/setup", map[string]string{
		"email": "self@example.com", "name": "Original Name", "password": "initial-password-1234",
	}, "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0")
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("setup status = %d, want 201", resp.StatusCode)
	}

	// 1. PATCH /api/me updates display name.
	resp = doJSON(device1, http.MethodPatch, "/api/me", map[string]string{"name": "Updated Name"}, "")
	var patchBody struct {
		User struct {
			Name string `json:"name"`
		} `json:"user"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&patchBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || patchBody.User.Name != "Updated Name" {
		t.Fatalf("PATCH /api/me = (%d, %+v), want 200 Updated Name", resp.StatusCode, patchBody)
	}

	// 2. Open second session and inspect GET /api/me/sessions.
	device2 := newClient()
	resp = doJSON(device2, http.MethodPost, "/api/auth/login", map[string]string{
		"email": "self@example.com", "password": "initial-password-1234",
	}, "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Firefox/131.0")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("device2 login status = %d, want 200", resp.StatusCode)
	}

	resp = doJSON(device1, http.MethodGet, "/api/me/sessions", nil, "")
	var sessionsBody struct {
		Sessions []struct {
			ID        string `json:"id"`
			IsCurrent bool   `json:"isCurrent"`
		} `json:"sessions"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&sessionsBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(sessionsBody.Sessions) != 2 || !sessionsBody.Sessions[0].IsCurrent {
		t.Fatalf("GET /api/me/sessions = (%d, %+v), want 2 sessions with current first", resp.StatusCode, sessionsBody)
	}

	currentID := sessionsBody.Sessions[0].ID
	otherID := sessionsBody.Sessions[1].ID

	// 3. DELETE current session is rejected (400); DELETE other session succeeds (200) and invalidates device2.
	resp = doJSON(device1, http.MethodDelete, "/api/me/sessions/"+currentID, nil, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("DELETE current session status = %d, want 400", resp.StatusCode)
	}

	resp = doJSON(device1, http.MethodDelete, "/api/me/sessions/"+otherID, nil, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE other session status = %d, want 200", resp.StatusCode)
	}

	resp = doJSON(device2, http.MethodGet, "/api/me", nil, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("device2 GET /api/me after revoke status = %d, want 401", resp.StatusCode)
	}

	// 4. Open device3, then POST /api/me/password from device1 -> rotates device1 cookie and revokes device3.
	device3 := newClient()
	resp = doJSON(device3, http.MethodPost, "/api/auth/login", map[string]string{
		"email": "self@example.com", "password": "initial-password-1234",
	}, "curl/8.5.0")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("device3 login status = %d, want 200", resp.StatusCode)
	}

	resp = doJSON(device1, http.MethodPost, "/api/me/password", map[string]string{
		"currentPassword": "initial-password-1234",
		"newPassword":     "rotated-password-5678",
	}, "")
	var pwBody struct {
		RevokedOtherSessions int64 `json:"revokedOtherSessions"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&pwBody)
	rotatedCookie := resp.Header.Get("Set-Cookie")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || pwBody.RevokedOtherSessions != 1 || !strings.Contains(rotatedCookie, auth.DevSessionCookieName+"=") {
		t.Fatalf("POST /api/me/password = (%d, %+v, Set-Cookie=%q)", resp.StatusCode, pwBody, rotatedCookie)
	}

	// device1 continues working with rotated cookie; device3 is 401.
	resp = doJSON(device1, http.MethodGet, "/api/me", nil, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("device1 GET /api/me after password change status = %d, want 200", resp.StatusCode)
	}
	resp = doJSON(device3, http.MethodGet, "/api/me", nil, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("device3 GET /api/me after password change status = %d, want 401", resp.StatusCode)
	}

	// 5. Open device4 with new password, then POST /api/me/sessions/revoke-others.
	device4 := newClient()
	resp = doJSON(device4, http.MethodPost, "/api/auth/login", map[string]string{
		"email": "self@example.com", "password": "rotated-password-5678",
	}, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1")
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("device4 login with new password status = %d, want 200", resp.StatusCode)
	}

	resp = doJSON(device1, http.MethodPost, "/api/me/sessions/revoke-others", nil, "")
	var revokeOthersBody struct {
		RevokedCount int64 `json:"revokedCount"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&revokeOthersBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || revokeOthersBody.RevokedCount != 1 {
		t.Fatalf("POST /api/me/sessions/revoke-others = (%d, %+v), want 200 count=1", resp.StatusCode, revokeOthersBody)
	}

	resp = doJSON(device4, http.MethodGet, "/api/me", nil, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("device4 GET /api/me after revoke-others status = %d, want 401", resp.StatusCode)
	}

	// 6. Verify projectsSortMode defaults to "custom", updates to valid modes, and rejects invalid values.
	resp = doJSON(device1, http.MethodGet, "/api/me", nil, "")
	var meBody struct {
		Preferences struct {
			ProjectsSortMode string `json:"projectsSortMode"`
		} `json:"preferences"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&meBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || meBody.Preferences.ProjectsSortMode != "custom" {
		t.Fatalf("GET /api/me default projectsSortMode = (%d, %q), want (200, custom)", resp.StatusCode, meBody.Preferences.ProjectsSortMode)
	}

	resp = doJSON(device1, http.MethodPatch, "/api/me/preferences", map[string]string{
		"projectsSortMode": "name",
	}, "")
	var prefBody struct {
		Preferences struct {
			ProjectsSortMode string `json:"projectsSortMode"`
		} `json:"preferences"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&prefBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || prefBody.Preferences.ProjectsSortMode != "name" {
		t.Fatalf("PATCH /api/me/preferences projectsSortMode = (%d, %q), want (200, name)", resp.StatusCode, prefBody.Preferences.ProjectsSortMode)
	}

	resp = doJSON(device1, http.MethodPatch, "/api/me/preferences", map[string]string{
		"projectsSortMode": "invalid_sort",
	}, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("PATCH /api/me/preferences invalid projectsSortMode status = %d, want 400", resp.StatusCode)
	}
}
