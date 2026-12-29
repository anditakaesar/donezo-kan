package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/auth"
)

const (
	DefaultMaxBodyBytes         int64 = 64 * 1024       // 64 KB for standard REST endpoints
	OpsMaxBodyBytes             int64 = 512 * 1024      // 512 KB for board sync /ops (supports atomic CARD_DUPLICATED)
	AttachmentMultipartOverhead int64 = 2 * 1024 * 1024 // 2 MiB framing overhead above MaxFileSizeBytes
)

type requestIDKey struct{}

// RequestIDFromContext returns the request ID generated for the current HTTP request.
func RequestIDFromContext(ctx context.Context) string {
	if id, ok := ctx.Value(requestIDKey{}).(string); ok {
		return id
	}
	return ""
}

// SecurityHeadersMiddleware attaches defense-in-depth HTTP security headers.
// Auth routes receive Referrer-Policy: no-referrer so single-use tokens in query strings never leak.
// Optional extraImgSrcOrigins appends browser-facing S3 origins to img-src for presigned image previews.
func SecurityHeadersMiddleware(httpsEnabled bool, extraImgSrcOrigins ...string) func(http.Handler) http.Handler {
	imgSrc := "'self' data:"
	for _, origin := range extraImgSrcOrigins {
		if trimmed := strings.TrimSpace(origin); trimmed != "" {
			imgSrc += " " + trimmed
		}
	}
	connectSrc := "'self' wss:"
	if !httpsEnabled {
		connectSrc = "'self' ws: wss:"
	}
	csp := "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src " + imgSrc + "; connect-src " + connectSrc + "; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			if httpsEnabled {
				h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
			}
			h.Set("Content-Security-Policy", csp)
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
			if isSensitiveTokenPath(r.URL.Path) {
				h.Set("Referrer-Policy", "no-referrer")
			} else {
				h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isSensitiveTokenPath(path string) bool {
	return path == "/register" ||
		path == "/reset-password" ||
		strings.HasPrefix(path, "/api/auth/")
}

// WriteDeadlineMiddleware applies per-request read and write deadlines via http.ResponseController
// for REST API routes without imposing server-wide ReadTimeout/WriteTimeout on long-lived WebSockets.
func WriteDeadlineMiddleware(timeout time.Duration) func(http.Handler) http.Handler {
	return routeAwareDeadlineMiddleware(timeout, 2*time.Minute)
}

func routeAwareDeadlineMiddleware(defaultTimeout, attachmentTimeout time.Duration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			d := defaultTimeout
			if isAttachmentUploadPath(r) || isAttachmentDownloadPath(r) {
				d = attachmentTimeout
			}
			rc := http.NewResponseController(w)
			deadline := time.Now().Add(d)
			_ = rc.SetReadDeadline(deadline)
			_ = rc.SetWriteDeadline(deadline)
			defer func() {
				// Clear per-request deadlines before returning a keep-alive TCP socket to the pool
				// so a subsequent GET /ws upgrade on the same connection never inherits a stale deadline.
				_ = rc.SetReadDeadline(time.Time{})
				_ = rc.SetWriteDeadline(time.Time{})
			}()
			next.ServeHTTP(w, r)
		})
	}
}

func isAttachmentUploadPath(r *http.Request) bool {
	return r.Method == http.MethodPost &&
		strings.HasPrefix(r.URL.Path, "/api/boards/") &&
		strings.HasSuffix(r.URL.Path, "/attachments")
}

func isAttachmentDownloadPath(r *http.Request) bool {
	return r.Method == http.MethodGet &&
		strings.HasPrefix(r.URL.Path, "/api/boards/") &&
		strings.Contains(r.URL.Path, "/attachments/") &&
		strings.HasSuffix(r.URL.Path, "/download")
}

// MaxBodyBytesMiddleware wraps r.Body with http.MaxBytesReader.
func MaxBodyBytesMiddleware(limit int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil {
				r.Body = http.MaxBytesReader(w, r.Body, limit)
			}
			next.ServeHTTP(w, r)
		})
	}
}

func routeAwareBodyLimitMiddleware(defaultLimit, opsLimit, attachmentUploadLimit int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil {
				limit := defaultLimit
				if r.Method == http.MethodPost && len(r.URL.Path) > 4 && r.URL.Path[len(r.URL.Path)-4:] == "/ops" {
					limit = opsLimit
				} else if attachmentUploadLimit > 0 && isAttachmentUploadPath(r) {
					limit = attachmentUploadLimit
				}
				r.Body = http.MaxBytesReader(w, r.Body, limit)
			}
			next.ServeHTTP(w, r)
		})
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController (and coder/websocket Hijacker) access the underlying ResponseWriter.
func (sr *statusRecorder) Unwrap() http.ResponseWriter {
	return sr.ResponseWriter
}

// RequestLoggingMiddleware assigns a requestId and emits structured JSON logs
// without ever logging emails, passwords, cookies, or tokens.
func RequestLoggingMiddleware(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			reqID := uuid.NewString()
			ctx := context.WithValue(r.Context(), requestIDKey{}, reqID)
			r = r.WithContext(ctx)
			w.Header().Set("X-Request-Id", reqID)

			rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(rec, r)

			attrs := []any{
				"requestId", reqID,
				"method", r.Method,
				"path", r.URL.Path,
				"status", rec.status,
				"durationMs", time.Since(start).Milliseconds(),
			}
			if principal, ok := auth.PrincipalFromContext(r.Context()); ok {
				attrs = append(attrs, "userId", principal.User.ID.String())
			}

			logger.Info("http request", attrs...)
		})
	}
}

// WriteJSON writes a JSON response with UTF-8 content type.
func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// WriteError writes a structured JSON error payload.
func WriteError(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, map[string]string{
		"code":    code,
		"message": message,
	})
}

// DecodeJSON strictly decodes a single JSON object from r.Body and maps size/syntax errors.
func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			WriteError(w, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "Request body exceeds maximum allowed size")
			return false
		}
		WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Malformed JSON request body")
		return false
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		WriteError(w, http.StatusBadRequest, "INVALID_JSON", "Request body must contain a single JSON object")
		return false
	}
	return true
}
