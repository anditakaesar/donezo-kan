package sso

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

type mockOIDCServer struct {
	t   *testing.T
	srv *httptest.Server

	mu            sync.Mutex
	jwks          []jwkJSON
	jwksFetches   int
	authMethods   []string
	endSessionURL string
	lastTokenReq  struct {
		basicUser    string
		basicPass    string
		hasBasic     bool
		clientIDForm string
		secretForm   string
		codeVerifier string
		code         string
	}
	nextIDToken    string
	nextAccess     string
	userInfoBody   map[string]any
	userInfoStatus int
}

func newMockOIDCServer(t *testing.T) *mockOIDCServer {
	t.Helper()
	m := &mockOIDCServer{
		t:           t,
		authMethods: []string{"client_secret_basic", "client_secret_post"},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		m.mu.Lock()
		authMethods := append([]string(nil), m.authMethods...)
		endSess := m.endSessionURL
		m.mu.Unlock()
		doc := map[string]any{
			"issuer":                                m.srv.URL,
			"authorization_endpoint":                m.srv.URL + "/authorize",
			"token_endpoint":                        m.srv.URL + "/token",
			"userinfo_endpoint":                     m.srv.URL + "/userinfo",
			"jwks_uri":                              m.srv.URL + "/jwks",
			"token_endpoint_auth_methods_supported": authMethods,
		}
		if endSess != "" {
			doc["end_session_endpoint"] = endSess
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(doc)
	})
	mux.HandleFunc("GET /jwks", func(w http.ResponseWriter, r *http.Request) {
		m.mu.Lock()
		m.jwksFetches++
		keys := append([]jwkJSON(nil), m.jwks...)
		m.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(jwksDocument{Keys: keys})
	})
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		user, pass, ok := r.BasicAuth()
		m.mu.Lock()
		m.lastTokenReq.basicUser = user
		m.lastTokenReq.basicPass = pass
		m.lastTokenReq.hasBasic = ok
		m.lastTokenReq.clientIDForm = r.Form.Get("client_id")
		m.lastTokenReq.secretForm = r.Form.Get("client_secret")
		m.lastTokenReq.codeVerifier = r.Form.Get("code_verifier")
		m.lastTokenReq.code = r.Form.Get("code")
		idTok := m.nextIDToken
		accTok := m.nextAccess
		m.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": accTok,
			"id_token":     idTok,
			"token_type":   "Bearer",
		})
	})
	mux.HandleFunc("GET /userinfo", func(w http.ResponseWriter, r *http.Request) {
		m.mu.Lock()
		body := m.userInfoBody
		status := m.userInfoStatus
		m.mu.Unlock()
		if status != 0 && status != http.StatusOK {
			w.WriteHeader(status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(body)
	})

	m.srv = httptest.NewServer(mux)
	t.Cleanup(m.srv.Close)
	return m
}

func makeRSAKey(t *testing.T, kid, alg string) (*rsa.PrivateKey, jwkJSON) {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey: %v", err)
	}
	eBytes := big.NewInt(int64(priv.PublicKey.E)).Bytes()
	return priv, jwkJSON{
		Kty: "RSA",
		Kid: kid,
		Use: "sig",
		Alg: alg,
		N:   base64.RawURLEncoding.EncodeToString(priv.PublicKey.N.Bytes()),
		E:   base64.RawURLEncoding.EncodeToString(eBytes),
	}
}

func makeECKey(t *testing.T, kid string) (*ecdsa.PrivateKey, jwkJSON) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("ecdsa.GenerateKey: %v", err)
	}
	return priv, jwkJSON{
		Kty: "EC",
		Kid: kid,
		Use: "sig",
		Alg: "ES256",
		Crv: "P-256",
		X:   base64.RawURLEncoding.EncodeToString(padBytes(priv.PublicKey.X.Bytes(), 32)),
		Y:   base64.RawURLEncoding.EncodeToString(padBytes(priv.PublicKey.Y.Bytes(), 32)),
	}
}

func makeEd25519Key(t *testing.T, kid string) (ed25519.PrivateKey, jwkJSON) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("ed25519.GenerateKey: %v", err)
	}
	return priv, jwkJSON{
		Kty: "OKP",
		Kid: kid,
		Use: "sig",
		Alg: "EdDSA",
		Crv: "Ed25519",
		X:   base64.RawURLEncoding.EncodeToString(pub),
	}
}

func padBytes(b []byte, size int) []byte {
	if len(b) >= size {
		return b
	}
	out := make([]byte, size)
	copy(out[size-len(b):], b)
	return out
}

func signJWT(t *testing.T, alg, kid string, claims map[string]any, priv any) string {
	t.Helper()
	hdrJSON, _ := json.Marshal(map[string]string{"alg": alg, "kid": kid, "typ": "JWT"})
	payJSON, _ := json.Marshal(claims)
	h := base64.RawURLEncoding.EncodeToString(hdrJSON)
	p := base64.RawURLEncoding.EncodeToString(payJSON)
	input := []byte(h + "." + p)

	var sig []byte
	switch alg {
	case "RS256":
		sum := sha256.Sum256(input)
		var err error
		sig, err = rsa.SignPKCS1v15(rand.Reader, priv.(*rsa.PrivateKey), crypto.SHA256, sum[:])
		if err != nil {
			t.Fatalf("sign RS256: %v", err)
		}
	case "PS256":
		sum := sha256.Sum256(input)
		var err error
		sig, err = rsa.SignPSS(rand.Reader, priv.(*rsa.PrivateKey), crypto.SHA256, sum[:], &rsa.PSSOptions{SaltLength: rsa.PSSSaltLengthEqualsHash})
		if err != nil {
			t.Fatalf("sign PS256: %v", err)
		}
	case "ES256":
		sum := sha256.Sum256(input)
		r, s, err := ecdsa.Sign(rand.Reader, priv.(*ecdsa.PrivateKey), sum[:])
		if err != nil {
			t.Fatalf("sign ES256: %v", err)
		}
		sig = append(padBytes(r.Bytes(), 32), padBytes(s.Bytes(), 32)...)
	case "EdDSA":
		sig = ed25519.Sign(priv.(ed25519.PrivateKey), input)
	case "none", "HS256":
		sig = []byte("forged")
	default:
		t.Fatalf("unsupported test alg %s", alg)
	}
	return h + "." + p + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func TestOIDCAlgorithmsPKCEAndUserInfoFallback(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	mock := newMockOIDCServer(t)
	rsaKey, rsaJWK := makeRSAKey(t, "rsa-1", "RS256")
	psKey, psJWK := makeRSAKey(t, "ps-1", "PS256")
	ecKey, ecJWK := makeECKey(t, "ec-1")
	edKey, edJWK := makeEd25519Key(t, "ed-1")
	mock.jwks = []jwkJSON{rsaJWK, psJWK, ecJWK, edJWK}
	mock.endSessionURL = mock.srv.URL + "/logout"

	provider := NewProvider(ProviderConfig{
		DisplayName:        "Self-Hosted IdP",
		IssuerURL:          mock.srv.URL,
		ClientID:           "donezo-client",
		ClientSecret:       "super-secret",
		RedirectURL:        "https://kanban.example.com/api/auth/sso/callback",
		AppOrigin:          "https://kanban.example.com",
		Scopes:             []string{"openid", "email", "profile", "groups"},
		GroupsClaim:        "groups",
		FetchGroups:        true,
		EndSessionRedirect: true,
		HTTPClient:         mock.srv.Client(),
		Now:                func() time.Time { return now },
	})

	// 1. AuthorizationURL with PKCE S256 & login_hint
	authURL, err := provider.AuthorizationURL(ctx, "state-123", "nonce-456", "verifier-abc", "alice@example.com")
	if err != nil {
		t.Fatalf("AuthorizationURL error: %v", err)
	}
	parsed, err := url.Parse(authURL)
	if err != nil {
		t.Fatalf("parse authURL: %v", err)
	}
	q := parsed.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") != pkceS256Challenge("verifier-abc") {
		t.Fatalf("invalid PKCE params: %v", q)
	}
	if q.Get("login_hint") != "alice@example.com" || q.Get("nonce") != "nonce-456" {
		t.Fatalf("missing login_hint or nonce: %v", q)
	}

	// 2. Verify all 4 JWS algorithms (RS256, PS256, ES256, EdDSA) + Basic client auth
	cases := []struct {
		alg  string
		kid  string
		priv any
	}{
		{"RS256", "rsa-1", rsaKey},
		{"PS256", "ps-1", psKey},
		{"ES256", "ec-1", ecKey},
		{"EdDSA", "ed-1", edKey},
	}
	for _, tc := range cases {
		t.Run(tc.alg, func(t *testing.T) {
			mock.mu.Lock()
			mock.nextIDToken = signJWT(t, tc.alg, tc.kid, map[string]any{
				"iss":            mock.srv.URL,
				"sub":            "user-sub-1",
				"aud":            "donezo-client",
				"exp":            now.Add(5 * time.Minute).Unix(),
				"iat":            now.Unix(),
				"nonce":          "nonce-456",
				"email":          "alice@example.com",
				"email_verified": true,
				"name":           "Alice Example",
				"groups":         []string{"engineering", "kanban-admins"},
			}, tc.priv)
			mock.nextAccess = "acc-token"
			mock.mu.Unlock()

			ident, err := provider.ExchangeAndVerify(ctx, "auth-code-1", "verifier-abc", "nonce-456")
			if err != nil {
				t.Fatalf("ExchangeAndVerify(%s) error: %v", tc.alg, err)
			}
			if ident.Subject != "user-sub-1" || ident.Email != "alice@example.com" || !ident.EmailVerified || ident.Name != "Alice Example" {
				t.Fatalf("unexpected identity: %+v", ident)
			}
			if len(ident.Groups) != 2 {
				t.Fatalf("expected 2 groups, got %v", ident.Groups)
			}
			if !mock.lastTokenReq.hasBasic || mock.lastTokenReq.codeVerifier != "verifier-abc" {
				t.Fatalf("expected Basic auth + PKCE verifier, got %+v", mock.lastTokenReq)
			}
		})
	}

	// 3. /userinfo fallback when email, name, and groups are omitted from ID token
	mock.mu.Lock()
	mock.nextIDToken = signJWT(t, "RS256", "rsa-1", map[string]any{
		"iss":   mock.srv.URL,
		"sub":   "user-sub-ui",
		"aud":   []string{"donezo-client", "other-aud"},
		"azp":   "donezo-client",
		"exp":   now.Add(5 * time.Minute).Unix(),
		"nonce": "nonce-ui",
	}, rsaKey)
	mock.nextAccess = "access-ui"
	mock.userInfoBody = map[string]any{
		"sub":            "user-sub-ui",
		"email":          "bob@example.com",
		"email_verified": true,
		"name":           "Bob UserInfo",
		"groups":         []string{"team-a"},
	}
	mock.mu.Unlock()

	ident, err := provider.ExchangeAndVerify(ctx, "code-ui", "ver-ui", "nonce-ui")
	if err != nil {
		t.Fatalf("ExchangeAndVerify with userinfo fallback error: %v", err)
	}
	if ident.Email != "bob@example.com" || !ident.EmailVerified || ident.Name != "Bob UserInfo" || len(ident.Groups) != 1 {
		t.Fatalf("userinfo fallback did not populate fields: %+v", ident)
	}

	// 4. EndSessionURL
	endURL, ok := provider.EndSessionURL(ctx)
	if !ok || !strings.HasPrefix(endURL, mock.srv.URL+"/logout?") || !strings.Contains(endURL, "post_logout_redirect_uri=") {
		t.Fatalf("unexpected EndSessionURL: ok=%v url=%q", ok, endURL)
	}
}

func TestOIDCKeyRotationAndSecurityRejections(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	mock := newMockOIDCServer(t)
	key1, jwk1 := makeRSAKey(t, "kid-1", "RS256")
	key2, jwk2 := makeRSAKey(t, "kid-2", "RS256")
	mock.jwks = []jwkJSON{jwk1}
	mock.authMethods = []string{"client_secret_post"}

	provider := NewProvider(ProviderConfig{
		IssuerURL:    mock.srv.URL,
		ClientID:     "donezo-client",
		ClientSecret: "secret-post",
		RedirectURL:  "https://kanban.example.com/api/auth/sso/callback",
		HTTPClient:   mock.srv.Client(),
		Now:          func() time.Time { return now },
	})

	// Prime cache with kid-1
	mock.nextIDToken = signJWT(t, "RS256", "kid-1", map[string]any{
		"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client",
		"exp": now.Add(5 * time.Minute).Unix(), "nonce": "n1",
		"email": "u1@example.com", "email_verified": true,
	}, key1)
	if _, err := provider.ExchangeAndVerify(ctx, "c1", "v1", "n1"); err != nil {
		t.Fatalf("initial exchange failed: %v", err)
	}
	if mock.lastTokenReq.hasBasic || mock.lastTokenReq.secretForm != "secret-post" {
		t.Fatalf("expected client_secret_post fallback when basic not advertised, got %+v", mock.lastTokenReq)
	}

	// Rotate JWKS on IdP to kid-2 and verify unknown kid triggers refresh
	mock.mu.Lock()
	mock.jwks = []jwkJSON{jwk2}
	mock.nextIDToken = signJWT(t, "RS256", "kid-2", map[string]any{
		"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client",
		"exp": now.Add(5 * time.Minute).Unix(), "nonce": "n2",
		"email": "u1@example.com", "email_verified": true,
	}, key2)
	mock.mu.Unlock()
	if _, err := provider.ExchangeAndVerify(ctx, "c2", "v2", "n2"); err != nil {
		t.Fatalf("rotated kid-2 exchange failed: %v", err)
	}
	if mock.jwksFetches != 2 {
		t.Fatalf("expected 2 JWKS fetches after rotation, got %d", mock.jwksFetches)
	}

	// Security rejections
	badTokens := []struct {
		name  string
		token string
		nonce string
	}{
		{
			name:  "alg=none rejected",
			token: signJWT(t, "none", "kid-2", map[string]any{"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client", "exp": now.Add(5 * time.Minute).Unix(), "nonce": "n"}, nil),
			nonce: "n",
		},
		{
			name:  "alg=HS256 rejected",
			token: signJWT(t, "HS256", "kid-2", map[string]any{"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client", "exp": now.Add(5 * time.Minute).Unix(), "nonce": "n"}, nil),
			nonce: "n",
		},
		{
			name:  "wrong signature key rejected",
			token: signJWT(t, "RS256", "kid-2", map[string]any{"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client", "exp": now.Add(5 * time.Minute).Unix(), "nonce": "n"}, key1),
			nonce: "n",
		},
		{
			name:  "wrong issuer rejected",
			token: signJWT(t, "RS256", "kid-2", map[string]any{"iss": "https://evil.example.com", "sub": "u1", "aud": "donezo-client", "exp": now.Add(5 * time.Minute).Unix(), "nonce": "n"}, key2),
			nonce: "n",
		},
		{
			name:  "wrong audience rejected",
			token: signJWT(t, "RS256", "kid-2", map[string]any{"iss": mock.srv.URL, "sub": "u1", "aud": "other-client", "exp": now.Add(5 * time.Minute).Unix(), "nonce": "n"}, key2),
			nonce: "n",
		},
		{
			name:  "expired token rejected",
			token: signJWT(t, "RS256", "kid-2", map[string]any{"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client", "exp": now.Add(-5 * time.Minute).Unix(), "nonce": "n"}, key2),
			nonce: "n",
		},
		{
			name:  "wrong nonce rejected",
			token: signJWT(t, "RS256", "kid-2", map[string]any{"iss": mock.srv.URL, "sub": "u1", "aud": "donezo-client", "exp": now.Add(5 * time.Minute).Unix(), "nonce": "other"}, key2),
			nonce: "expected-nonce",
		},
	}
	for _, tc := range badTokens {
		t.Run(tc.name, func(t *testing.T) {
			mock.mu.Lock()
			mock.nextIDToken = tc.token
			mock.mu.Unlock()
			if _, err := provider.ExchangeAndVerify(ctx, "c", "v", tc.nonce); err == nil {
				t.Fatalf("expected ExchangeAndVerify to reject %s", tc.name)
			}
		})
	}
}

func TestOIDCUserInfoStrictSubAndFailClosedGroups(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	mock := newMockOIDCServer(t)
	rsaKey, rsaJWK := makeRSAKey(t, "rsa-ui", "RS256")
	mock.jwks = []jwkJSON{rsaJWK}

	makeProvider := func(fetchGroups bool) *Provider {
		return NewProvider(ProviderConfig{
			IssuerURL:   mock.srv.URL,
			ClientID:    "donezo-client",
			RedirectURL: "https://kanban.example.com/api/auth/sso/callback",
			GroupsClaim: "groups",
			FetchGroups: fetchGroups,
			HTTPClient:  mock.srv.Client(),
			Now:         func() time.Time { return now },
		})
	}

	// ID token intentionally omits groups and name so /userinfo is called.
	idTok := signJWT(t, "RS256", "rsa-ui", map[string]any{
		"iss":            mock.srv.URL,
		"sub":            "sub-123",
		"aud":            "donezo-client",
		"exp":            now.Add(5 * time.Minute).Unix(),
		"nonce":          "n-ui",
		"email":          "admin@example.com",
		"email_verified": true,
	}, rsaKey)

	// 1. /userinfo missing sub MUST be rejected (OIDC Core §5.3.4).
	mock.mu.Lock()
	mock.nextIDToken = idTok
	mock.nextAccess = "acc-1"
	mock.userInfoStatus = http.StatusOK
	mock.userInfoBody = map[string]any{
		"name":   "Missing Sub",
		"groups": []string{"kanban-admins"},
	}
	mock.mu.Unlock()

	if _, err := makeProvider(true).ExchangeAndVerify(ctx, "c", "v", "n-ui"); err == nil {
		t.Fatal("expected ExchangeAndVerify to reject /userinfo omitting sub")
	}

	// 2. /userinfo HTTP 500 MUST fail closed when FetchGroups=true and ID token lacks groups.
	mock.mu.Lock()
	mock.nextIDToken = idTok
	mock.nextAccess = "acc-2"
	mock.userInfoStatus = http.StatusInternalServerError
	mock.mu.Unlock()

	if _, err := makeProvider(true).ExchangeAndVerify(ctx, "c", "v", "n-ui"); err == nil {
		t.Fatal("expected ExchangeAndVerify to fail closed on /userinfo 500 when FetchGroups=true")
	}

	// 3. Missing access_token when FetchGroups=true and ID token lacks groups MUST fail closed.
	mock.mu.Lock()
	mock.nextIDToken = idTok
	mock.nextAccess = ""
	mock.userInfoStatus = http.StatusOK
	mock.mu.Unlock()

	if _, err := makeProvider(true).ExchangeAndVerify(ctx, "c", "v", "n-ui"); err == nil {
		t.Fatal("expected ExchangeAndVerify to fail closed when access_token is missing for groups lookup")
	}

	// 4. Valid 200 OK /userinfo with matching sub that omits groups succeeds with empty Groups.
	mock.mu.Lock()
	mock.nextIDToken = idTok
	mock.nextAccess = "acc-3"
	mock.userInfoStatus = http.StatusOK
	mock.userInfoBody = map[string]any{
		"sub":  "sub-123",
		"name": "No Groups User",
	}
	mock.mu.Unlock()

	ident, err := makeProvider(true).ExchangeAndVerify(ctx, "c", "v", "n-ui")
	if err != nil {
		t.Fatalf("expected valid /userinfo without groups claim to succeed, got %v", err)
	}
	if ident.Name != "No Groups User" || len(ident.Groups) != 0 {
		t.Fatalf("unexpected identity: %+v", ident)
	}

	// 5. When FetchGroups=false, transient /userinfo 500 still falls back gracefully for optional display name.
	mock.mu.Lock()
	mock.nextIDToken = idTok
	mock.nextAccess = "acc-4"
	mock.userInfoStatus = http.StatusInternalServerError
	mock.mu.Unlock()

	identNoGroups, err := makeProvider(false).ExchangeAndVerify(ctx, "c", "v", "n-ui")
	if err != nil {
		t.Fatalf("expected FetchGroups=false to tolerate /userinfo 500 when email is in ID token, got %v", err)
	}
	if identNoGroups.Email != "admin@example.com" || identNoGroups.Name != "admin" {
		t.Fatalf("unexpected fallback identity: %+v", identNoGroups)
	}
}
