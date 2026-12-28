package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	SecureSessionCookieName = "__Host-kanban_session"
	DevSessionCookieName    = "kanban_session"
	SecureSSOTxCookieName   = "__Host-kanban_sso_tx"
	DevSSOTxCookieName      = "kanban_sso_tx"
	CSRFHeaderName          = "X-CSRF-Protection"
	CSRFHeaderValue         = "1"
)

type principalContextKey struct{}

// SessionCookieName returns __Host-kanban_session when secure cookies are enabled,
// or kanban_session for local HTTP development.
func SessionCookieName(secure bool) string {
	if secure {
		return SecureSessionCookieName
	}
	return DevSessionCookieName
}

// SetSessionCookie writes the HttpOnly, SameSite=Lax opaque session cookie.
func SetSessionCookie(w http.ResponseWriter, token string, expiresAt time.Time, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName(secure),
		Value:    token,
		Path:     "/",
		Expires:  expiresAt,
		MaxAge:   int(SessionAbsoluteTTL.Seconds()),
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

// ClearSessionCookie instructs the browser to delete the session cookie immediately.
func ClearSessionCookie(w http.ResponseWriter, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName(secure),
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

// ReadSessionCookie extracts the raw opaque session token from the request cookie.
func ReadSessionCookie(r *http.Request, secure bool) (string, bool) {
	c, err := r.Cookie(SessionCookieName(secure))
	if err != nil || strings.TrimSpace(c.Value) == "" {
		return "", false
	}
	return c.Value, true
}

// SSOTxCookieName returns __Host-kanban_sso_tx when secure cookies are enabled,
// or kanban_sso_tx for local HTTP development.
func SSOTxCookieName(secure bool) string {
	if secure {
		return SecureSSOTxCookieName
	}
	return DevSSOTxCookieName
}

// SetSSOTxCookie binds an in-flight OIDC authorization transaction to the initiating browser.
// Uses Path=/ to satisfy RFC 6265bis __Host- cookie prefix rules.
func SetSSOTxCookie(w http.ResponseWriter, token string, expiresAt time.Time, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     SSOTxCookieName(secure),
		Value:    token,
		Path:     "/",
		Expires:  expiresAt,
		MaxAge:   int(SSOStateTTL.Seconds()),
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

// ClearSSOTxCookie removes the transient OIDC transaction cookie immediately.
func ClearSSOTxCookie(w http.ResponseWriter, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     SSOTxCookieName(secure),
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

// ReadSSOTxCookie extracts the transient OIDC transaction cookie token.
func ReadSSOTxCookie(r *http.Request, secure bool) (string, bool) {
	c, err := r.Cookie(SSOTxCookieName(secure))
	if err != nil || strings.TrimSpace(c.Value) == "" {
		return "", false
	}
	return c.Value, true
}

// WithPrincipal stores an authenticated SessionPrincipal in the request context.
func WithPrincipal(ctx context.Context, p SessionPrincipal) context.Context {
	return context.WithValue(ctx, principalContextKey{}, p)
}

// PrincipalFromContext retrieves the authenticated SessionPrincipal from context.
func PrincipalFromContext(ctx context.Context) (SessionPrincipal, bool) {
	p, ok := ctx.Value(principalContextKey{}).(SessionPrincipal)
	return p, ok
}

// OptionalAuthMiddleware validates a session cookie if present and attaches the principal to context.
func OptionalAuthMiddleware(svc *Service, secureCookies bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if rawToken, ok := ReadSessionCookie(r, secureCookies); ok {
				if principal, err := svc.ValidateSession(r.Context(), rawToken); err == nil {
					r = r.WithContext(WithPrincipal(r.Context(), principal))
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RequireAuth rejects unauthenticated requests with 401 Unauthorized.
func RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := PrincipalFromContext(r.Context()); !ok {
			writeAuthError(w, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAdmin rejects callers without users.is_admin = true with 403 Forbidden.
func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, ok := PrincipalFromContext(r.Context())
		if !ok {
			writeAuthError(w, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required")
			return
		}
		if !principal.User.IsAdmin {
			writeAuthError(w, http.StatusForbidden, "FORBIDDEN", "Administrator access required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// CSRFMiddleware enforces layered CSRF protection on all state-changing requests
// (POST, PUT, PATCH, DELETE):
//  1. Reject Sec-Fetch-Site: cross-site
//  2. Verify Origin (or Referer origin fallback) matches APP_ORIGIN exactly
//  3. Require custom header X-CSRF-Protection: 1
func CSRFMiddleware(appOrigin string) func(http.Handler) http.Handler {
	expected := strings.TrimRight(appOrigin, "/")
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				next.ServeHTTP(w, r)
				return
			}

			if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") {
				writeAuthError(w, http.StatusForbidden, "CSRF_REJECTED", "Cross-site requests are not allowed")
				return
			}

			reqOrigin := extractRequestOrigin(r)
			if reqOrigin == "" || reqOrigin != expected {
				writeAuthError(w, http.StatusForbidden, "ORIGIN_MISMATCH", "Request origin is not allowed")
				return
			}

			if r.Header.Get(CSRFHeaderName) != CSRFHeaderValue {
				writeAuthError(w, http.StatusForbidden, "CSRF_HEADER_MISSING", "Missing required CSRF protection header")
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// CheckWebSocketOrigin strictly requires the WebSocket upgrade Origin header to match APP_ORIGIN exactly.
func CheckWebSocketOrigin(r *http.Request, appOrigin string) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return false
	}
	return strings.TrimRight(origin, "/") == strings.TrimRight(appOrigin, "/")
}

func extractRequestOrigin(r *http.Request) string {
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		return strings.TrimRight(origin, "/")
	}
	if referer := strings.TrimSpace(r.Header.Get("Referer")); referer != "" {
		u, err := url.Parse(referer)
		if err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" {
			return u.Scheme + "://" + u.Host
		}
	}
	return ""
}

func writeAuthError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":    code,
		"message": message,
	})
}
