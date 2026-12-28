package api

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
)

func TestTokenBucketLimiterBurstAndRefill(t *testing.T) {
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	limiter := NewAuthIPLimiter() // 5 burst, 5/min refill
	limiter.now = func() time.Time { return now }

	for i := 0; i < 5; i++ {
		if !limiter.Allow("192.0.2.1") {
			t.Fatalf("expected request %d within burst to be allowed", i+1)
		}
	}
	if limiter.Allow("192.0.2.1") {
		t.Fatal("expected 6th immediate request to be rate-limited")
	}

	// Different IP has independent bucket.
	if !limiter.Allow("192.0.2.2") {
		t.Fatal("different key must have independent bucket")
	}

	// Advance 12 seconds -> 1 token refilled (5/60 * 12 = 1).
	now = now.Add(12 * time.Second)
	if !limiter.Allow("192.0.2.1") {
		t.Fatal("expected 1 refilled token after 12s")
	}
	if limiter.Allow("192.0.2.1") {
		t.Fatal("expected immediate follow-up to be limited again")
	}
}

func TestCSRFAndOriginMiddleware(t *testing.T) {
	const origin = "https://kanban.example.com"
	handler := auth.CSRFMiddleware(origin)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))

	t.Run("GET passes without CSRF headers", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/auth/status", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("status = %d, want 204", rec.Code)
		}
	})

	t.Run("POST with valid Origin and X-CSRF-Protection passes", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.Header.Set("Origin", origin)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.Header.Set("X-CSRF-Protection", "1")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("status = %d, want 204", rec.Code)
		}
	})

	t.Run("POST with cross-site Sec-Fetch-Site rejected", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.Header.Set("Origin", origin)
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		req.Header.Set("X-CSRF-Protection", "1")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
	})

	t.Run("POST with mismatched Origin rejected", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.Header.Set("Origin", "https://evil.example.com")
		req.Header.Set("X-CSRF-Protection", "1")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
	})

	t.Run("POST missing custom CSRF header rejected", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
	})

	t.Run("WebSocket origin check requires exact Origin", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/ws", nil)
		if auth.CheckWebSocketOrigin(req, origin) {
			t.Fatal("missing Origin must fail WS check")
		}
		req.Header.Set("Origin", origin)
		if !auth.CheckWebSocketOrigin(req, origin) {
			t.Fatal("matching Origin must pass WS check")
		}
		req.Header.Set("Origin", "https://evil.example.com")
		if auth.CheckWebSocketOrigin(req, origin) {
			t.Fatal("mismatched Origin must fail WS check")
		}
	})
}

func TestSecurityHeadersAndBodyLimit(t *testing.T) {
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if !DecodeJSON(w, r, &body) {
			return
		}
		w.WriteHeader(http.StatusOK)
	})

	h := SecurityHeadersMiddleware(true)(MaxBodyBytesMiddleware(32)(inner))

	oversized := bytes.NewBufferString(`{"data":"` + strings.Repeat("a", 64) + `"}`)
	req := httptest.NewRequest(http.MethodPost, "/test", oversized)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want 413", rec.Code)
	}
	if rec.Header().Get("Strict-Transport-Security") == "" {
		t.Fatal("missing HSTS header when httpsEnabled=true")
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("missing nosniff header")
	}
	if rec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatal("missing X-Frame-Options DENY")
	}
	if !strings.Contains(rec.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
		t.Fatal("unexpected CSP header")
	}
	if !strings.Contains(rec.Header().Get("Content-Security-Policy"), "img-src 'self' data:;") {
		t.Fatalf("expected tightened img-src without https:, got %q", rec.Header().Get("Content-Security-Policy"))
	}
	if rec.Header().Get("Permissions-Policy") == "" {
		t.Fatal("missing Permissions-Policy header")
	}
	if rec.Header().Get("Referrer-Policy") != "strict-origin-when-cross-origin" {
		t.Fatalf("unexpected Referrer-Policy for non-auth route: %q", rec.Header().Get("Referrer-Policy"))
	}

	// Sensitive token routes must emit Referrer-Policy: no-referrer.
	for _, path := range []string{"/register", "/reset-password", "/api/auth/login"} {
		authReq := httptest.NewRequest(http.MethodGet, path, nil)
		authRec := httptest.NewRecorder()
		h.ServeHTTP(authRec, authReq)
		if got := authRec.Header().Get("Referrer-Policy"); got != "no-referrer" {
			t.Fatalf("path %s Referrer-Policy = %q, want no-referrer", path, got)
		}
	}
}

func TestClientIPTrustedProxyAndSpoofingDefense(t *testing.T) {
	trusted, err := config.ParseCIDRList(config.DefaultTrustedProxyCIDRs)
	if err != nil {
		t.Fatalf("ParseCIDRList: %v", err)
	}

	t.Run("ignores proxy headers when trustProxy=false", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.RemoteAddr = "127.0.0.1:45678"
		req.Header.Set("X-Real-IP", "203.0.113.5")
		req.Header.Set("X-Forwarded-For", "198.51.100.1, 203.0.113.5")
		if got := ClientIP(req, false, trusted); got != "127.0.0.1" {
			t.Fatalf("ClientIP = %q, want 127.0.0.1", got)
		}
	})

	t.Run("ignores proxy headers from untrusted public RemoteAddr", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.RemoteAddr = "198.51.100.99:45678"
		req.Header.Set("X-Real-IP", "203.0.113.5")
		req.Header.Set("X-Forwarded-For", "1.2.3.4")
		if got := ClientIP(req, true, trusted); got != "198.51.100.99" {
			t.Fatalf("ClientIP = %q, want 198.51.100.99", got)
		}
	})

	t.Run("prefers X-Real-IP from trusted proxy", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.RemoteAddr = "127.0.0.1:45678"
		req.Header.Set("X-Real-IP", "203.0.113.10")
		req.Header.Set("X-Forwarded-For", "1.1.1.1, 203.0.113.10")
		if got := ClientIP(req, true, trusted); got != "203.0.113.10" {
			t.Fatalf("ClientIP = %q, want 203.0.113.10", got)
		}
	})

	t.Run("walks X-Forwarded-For right-to-left ignoring attacker-spoofed leftmost IP", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		req.RemoteAddr = "10.0.0.5:45678"
		// Attacker prepended 1.2.3.4; real client is 203.0.113.42; internal hop is 172.16.0.9.
		req.Header.Set("X-Forwarded-For", "1.2.3.4, 203.0.113.42, 172.16.0.9")
		if got := ClientIP(req, true, trusted); got != "203.0.113.42" {
			t.Fatalf("ClientIP = %q, want 203.0.113.42", got)
		}
	})
}

func TestTokenBucketLimiterBoundsMemory(t *testing.T) {
	limiter := NewTokenBucketLimiter(5, 1, 15*time.Minute)
	limiter.maxBuckets = 16
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	limiter.now = func() time.Time { return now }

	for i := 0; i < 64; i++ {
		now = now.Add(time.Second)
		limiter.Allow(fmt.Sprintf("ip-%d", i))
	}
	if len(limiter.buckets) > 16 {
		t.Fatalf("limiter.buckets grew to %d, expected <= 16", len(limiter.buckets))
	}
}
