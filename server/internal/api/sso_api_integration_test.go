package api

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/sso"
)

func TestSSOEndToEndHTTPFlowAndLogoutRedirect(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL SSO HTTP integration test")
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
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects, sso_auth_states CASCADE`); err != nil {
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects, sso_auth_states CASCADE`)
	})

	// Spin up an in-memory mock OIDC IdP with a real 2048-bit RSA signing key.
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey: %v", err)
	}

	var (
		idpMu       sync.Mutex
		codeToNonce = make(map[string]string)
		idpSrv      *httptest.Server
	)
	signIDToken := func(sub, email, name, nonce string) string {
		hdr, _ := json.Marshal(map[string]string{"alg": "RS256", "kid": "k1", "typ": "JWT"})
		pay, _ := json.Marshal(map[string]any{
			"iss":            idpSrv.URL,
			"sub":            sub,
			"aud":            "donezo-client",
			"exp":            time.Now().Add(5 * time.Minute).Unix(),
			"iat":            time.Now().Unix(),
			"nonce":          nonce,
			"email":          email,
			"email_verified": true,
			"name":           name,
		})
		h := base64.RawURLEncoding.EncodeToString(hdr)
		p := base64.RawURLEncoding.EncodeToString(pay)
		sum := sha256.Sum256([]byte(h + "." + p))
		sig, err := rsa.SignPKCS1v15(rand.Reader, rsaKey, crypto.SHA256, sum[:])
		if err != nil {
			t.Fatalf("sign: %v", err)
		}
		return h + "." + p + "." + base64.RawURLEncoding.EncodeToString(sig)
	}

	idpMux := http.NewServeMux()
	idpMux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                 idpSrv.URL,
			"authorization_endpoint": idpSrv.URL + "/authorize",
			"token_endpoint":         idpSrv.URL + "/token",
			"jwks_uri":               idpSrv.URL + "/jwks",
			"end_session_endpoint":   idpSrv.URL + "/end-session",
		})
	})
	idpMux.HandleFunc("GET /jwks", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{
				{
					"kty": "RSA",
					"kid": "k1",
					"use": "sig",
					"alg": "RS256",
					"n":   base64.RawURLEncoding.EncodeToString(rsaKey.PublicKey.N.Bytes()),
					"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(rsaKey.PublicKey.E)).Bytes()),
				},
			},
		})
	})
	idpMux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		code := r.Form.Get("code")
		idpMu.Lock()
		nonce := codeToNonce[code]
		idpMu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "mock-access-token",
			"id_token":     signIDToken("oidc-sub-42", "sso-user@example.com", "SSO User", nonce),
			"token_type":   "Bearer",
		})
	})
	idpSrv = httptest.NewServer(idpMux)
	defer idpSrv.Close()

	const appOrigin = "http://localhost:5173"
	cfg := config.Config{
		DatabaseURL:             dsn,
		AppOrigin:               appOrigin,
		AllowOpenSignup:         false,
		SecureCookies:           false,
		SSOEnabled:              true,
		SSODisplayName:          "Test IdP",
		SSOIssuerURL:            idpSrv.URL,
		SSOClientID:             "donezo-client",
		SSOClientSecret:         "donezo-secret",
		SSORedirectURL:          appOrigin + "/api/auth/sso/callback",
		SSOScopes:               []string{"openid", "email", "profile"},
		SSOAutoRegister:         true,
		SSOAutoLinkByEmail:      true,
		SSORequireVerifiedEmail: true,
		SSOEndSessionRedirect:   true,
	}

	authSvc := auth.NewService(pool, cfg.AppOrigin, cfg.AllowOpenSignup).WithSSOOptions(auth.SSOOptions{
		Enabled:              cfg.SSOEnabled,
		DisplayName:          cfg.SSODisplayName,
		AutoRegister:         cfg.SSOAutoRegister,
		AutoLinkByEmail:      cfg.SSOAutoLinkByEmail,
		RequireVerifiedEmail: cfg.SSORequireVerifiedEmail,
	})
	if _, err := authSvc.BootstrapAdmin(ctx, "admin@example.com", "Admin", "super-secret-password-123", "test", false); err != nil {
		t.Fatalf("BootstrapAdmin: %v", err)
	}

	ssoProvider := sso.NewProvider(sso.ProviderConfig{
		DisplayName:        cfg.SSODisplayName,
		IssuerURL:          cfg.SSOIssuerURL,
		ClientID:           cfg.SSOClientID,
		ClientSecret:       cfg.SSOClientSecret,
		RedirectURL:        cfg.SSORedirectURL,
		AppOrigin:          cfg.AppOrigin,
		Scopes:             cfg.SSOScopes,
		EndSessionRedirect: cfg.SSOEndSessionRedirect,
		HTTPClient:         idpSrv.Client(),
	})

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	ts := httptest.NewServer(NewRouter(RouterDeps{
		Config:      cfg,
		Pool:        pool,
		AuthService: authSvc,
		SSOProvider: ssoProvider,
		Logger:      logger,
	}))
	defer ts.Close()

	jar, _ := cookiejar.New(nil)
	noRedirectClient := &http.Client{
		Jar: jar,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	// 1. /api/auth/status advertises SSO cleanly and includes hardened CSP (object-src 'none')
	resp, err := noRedirectClient.Get(ts.URL + "/api/auth/status")
	if err != nil {
		t.Fatalf("GET /api/auth/status: %v", err)
	}
	if csp := resp.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "object-src 'none'") {
		t.Fatalf("expected CSP to include object-src 'none', got %q", csp)
	}
	var statusPayload struct {
		Initialized       bool `json:"initialized"`
		LocalLoginEnabled bool `json:"localLoginEnabled"`
		SSO               struct {
			Enabled     bool   `json:"enabled"`
			DisplayName string `json:"displayName"`
			LoginURL    string `json:"loginUrl"`
		} `json:"sso"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&statusPayload)
	resp.Body.Close()
	if !statusPayload.SSO.Enabled || statusPayload.SSO.DisplayName != "Test IdP" || statusPayload.SSO.LoginURL != "/api/auth/sso/login" {
		t.Fatalf("unexpected status payload: %+v", statusPayload)
	}

	// 2. GET /api/auth/sso/login sets transaction cookie and redirects to IdP authorize endpoint
	loginResp, err := noRedirectClient.Get(ts.URL + "/api/auth/sso/login?next=%2Fprojects%2Fp1%2Fboards%2Fb1")
	if err != nil {
		t.Fatalf("GET /api/auth/sso/login: %v", err)
	}
	loginResp.Body.Close()
	if loginResp.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 from /api/auth/sso/login, got %d", loginResp.StatusCode)
	}
	loc, err := url.Parse(loginResp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("parse redirect Location: %v", err)
	}
	state := loc.Query().Get("state")
	nonce := loc.Query().Get("nonce")
	if state == "" || nonce == "" || loc.Query().Get("code_challenge_method") != "S256" {
		t.Fatalf("missing OIDC query params: %v", loc.Query())
	}
	idpMu.Lock()
	codeToNonce["auth-code-xyz"] = nonce
	idpMu.Unlock()

	// 3. Callback without browser cookie (Login CSRF) fails cleanly with state_invalid
	noCookieClient := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	csrfResp, err := noCookieClient.Get(ts.URL + "/api/auth/sso/callback?code=auth-code-xyz&state=unknown-state")
	if err != nil {
		t.Fatalf("csrf callback: %v", err)
	}
	csrfResp.Body.Close()
	if csrfResp.Header.Get("Location") != "/login?sso_error=state_invalid" {
		t.Fatalf("expected state_invalid redirect, got %q", csrfResp.Header.Get("Location"))
	}

	// 4. Legitimate callback with browser cookie issues session cookie and redirects to saved board path
	cbResp, err := noRedirectClient.Get(ts.URL + "/api/auth/sso/callback?code=auth-code-xyz&state=" + url.QueryEscape(state))
	if err != nil {
		t.Fatalf("GET /api/auth/sso/callback: %v", err)
	}
	cbResp.Body.Close()
	if cbResp.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 from callback, got %d", cbResp.StatusCode)
	}
	if cbResp.Header.Get("Location") != "/projects/p1/boards/b1" {
		t.Fatalf("expected redirect to /projects/p1/boards/b1, got %q", cbResp.Header.Get("Location"))
	}

	// 5. Replaying the same callback state must fail (single-use)
	replayResp, err := noRedirectClient.Get(ts.URL + "/api/auth/sso/callback?code=auth-code-xyz&state=" + url.QueryEscape(state))
	if err != nil {
		t.Fatalf("replay callback: %v", err)
	}
	replayResp.Body.Close()
	if replayResp.Header.Get("Location") != "/login?sso_error=state_invalid" {
		t.Fatalf("expected replay to redirect state_invalid, got %q", replayResp.Header.Get("Location"))
	}

	// 6. Authenticated GET /api/me succeeds with ssoLinked=true and hasPassword=false
	meResp, err := noRedirectClient.Get(ts.URL + "/api/me")
	if err != nil {
		t.Fatalf("GET /api/me: %v", err)
	}
	var mePayload struct {
		User struct {
			Email       string `json:"email"`
			HasPassword bool   `json:"hasPassword"`
			SSOLinked   bool   `json:"ssoLinked"`
		} `json:"user"`
	}
	_ = json.NewDecoder(meResp.Body).Decode(&mePayload)
	meResp.Body.Close()
	if meResp.StatusCode != http.StatusOK || mePayload.User.Email != "sso-user@example.com" || mePayload.User.HasPassword || !mePayload.User.SSOLinked {
		t.Fatalf("unexpected /api/me response: status=%d payload=%+v", meResp.StatusCode, mePayload)
	}

	// 7. POST /api/auth/logout revokes session and returns IdP logoutRedirectUrl
	logoutReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/auth/logout", nil)
	logoutReq.Header.Set("Origin", appOrigin)
	logoutReq.Header.Set("Sec-Fetch-Site", "same-origin")
	logoutReq.Header.Set(auth.CSRFHeaderName, auth.CSRFHeaderValue)
	logoutResp, err := noRedirectClient.Do(logoutReq)
	if err != nil {
		t.Fatalf("POST /api/auth/logout: %v", err)
	}
	var logoutBody struct {
		OK                bool   `json:"ok"`
		LogoutRedirectURL string `json:"logoutRedirectUrl"`
	}
	_ = json.NewDecoder(logoutResp.Body).Decode(&logoutBody)
	logoutResp.Body.Close()
	if !logoutBody.OK || !strings.HasPrefix(logoutBody.LogoutRedirectURL, idpSrv.URL+"/end-session?") {
		t.Fatalf("expected IdP end_session logoutRedirectUrl, got %+v", logoutBody)
	}

	// 8. After logout, /api/me is 401
	meAfter, err := noRedirectClient.Get(ts.URL + "/api/me")
	if err != nil {
		t.Fatalf("GET /api/me after logout: %v", err)
	}
	meAfter.Body.Close()
	if meAfter.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", meAfter.StatusCode)
	}

	// 9. Provider ?error=access_denied maps cleanly to sso_error=access_denied
	errResp, err := noCookieClient.Get(ts.URL + "/api/auth/sso/callback?error=access_denied")
	if err != nil {
		t.Fatalf("error callback: %v", err)
	}
	errResp.Body.Close()
	if errResp.Header.Get("Location") != "/login?sso_error=access_denied" {
		t.Fatalf("expected access_denied redirect, got %q", errResp.Header.Get("Location"))
	}

	// 10. Dedicated SSO IP rate limiter redirects throttled browser requests to /login?sso_error=rate_limited
	rlCfg := cfg
	rlCfg.SSORateLimitPerMin = 2
	rlSrv := httptest.NewServer(NewRouter(RouterDeps{
		Config:      rlCfg,
		Pool:        pool,
		AuthService: authSvc,
		SSOProvider: ssoProvider,
		Logger:      logger,
	}))
	defer rlSrv.Close()

	for i := 0; i < 2; i++ {
		r, err := noCookieClient.Get(rlSrv.URL + "/api/auth/sso/login")
		if err != nil {
			t.Fatalf("SSO login attempt %d: %v", i+1, err)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusFound || !strings.HasPrefix(r.Header.Get("Location"), idpSrv.URL+"/authorize?") {
			t.Fatalf("expected IdP redirect on attempt %d, got status=%d loc=%q", i+1, r.StatusCode, r.Header.Get("Location"))
		}
	}
	throttledResp, err := noCookieClient.Get(rlSrv.URL + "/api/auth/sso/login")
	if err != nil {
		t.Fatalf("throttled SSO login: %v", err)
	}
	throttledResp.Body.Close()
	if throttledResp.StatusCode != http.StatusFound || throttledResp.Header.Get("Location") != "/login?sso_error=rate_limited" {
		t.Fatalf("expected 302 redirect to /login?sso_error=rate_limited, got status=%d loc=%q",
			throttledResp.StatusCode, throttledResp.Header.Get("Location"))
	}
}
