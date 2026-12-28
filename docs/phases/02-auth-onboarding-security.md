# Phase 2: Auth, Onboarding & Security Middleware

## Goal

Implement the complete defense-in-depth identity, session, onboarding, and HTTP security layer: Argon2id password hashing with timing-safe login, SHA-256 hashed opaque session cookies (`__Host-` in HTTPS), single-use `auth_tokens` for admin-bootstrapped invite-only registration and password resets, `bootstrap-admin` CLI + advisory-locked `/api/auth/setup`, layered CSRF/Origin middleware, security headers, and in-memory token-bucket rate limiters.

## Deliverables & Files to Create

- `server/internal/crypto/crypto.go` & `crypto_test.go` — Argon2id OWASP baseline (`m=65536, t=3, p=2`, 16-byte salt, 32-byte key, PHC string parse/verify), precomputed dummy hash for timing-safe login, 32-byte CSPRNG base64url token generator, SHA-256 hex digest helper, constant-time comparisons.
- `server/internal/auth/service.go` — Auth business logic:
  - Email normalization (`strings.ToLower(strings.TrimSpace(email))`) & password policy (`12 <= len <= 128`).
  - `BootstrapAdmin` (shared by CLI and `POST /api/auth/setup` guarded by `pg_advisory_xact_lock` so concurrent first-run setups only allow 1 winner).
  - `Login` (always verifies Argon2id even on unknown email or deactivated user; generic error `"Invalid email or password"`; issues fresh 32-byte opaque session with 30d absolute / 7d idle TTL).
  - `ValidateSession` (verifies hash, checks `revoked_at IS NULL`, `expires_at > now()`, `last_seen_at > now() - 7 days`, user not deactivated; throttles `last_seen_at` update to at most once every 15 minutes).
  - `Logout` (revokes current session + emits `SESSION_REVOKED` control `pg_notify`).
  - `CreateInvite`, `Register` (atomic single-use `auth_tokens` consumption unless `ALLOW_OPEN_SIGNUP=true`), `CreatePasswordResetLink`, `ConfirmPasswordReset` (consumes token, updates `password_hash` + `password_changed_at`, revokes all existing sessions for user + emits `SESSION_REVOKED`), `SetUserDeactivated` (revokes all sessions + emits `SESSION_REVOKED` when deactivating).
  - `GetMe`, `UpdateMyPreferences` (`user_preferences` upsert/update).
- `server/internal/auth/middleware.go` —
  - Session cookie parser (`__Host-kanban_session` when `SECURE_COOKIES=true`, else `kanban_session`), `RequireAuth`, `RequireAdmin`.
  - Layered CSRF middleware on `POST`, `PUT`, `PATCH`, `DELETE`:
    1. Reject `Sec-Fetch-Site: cross-site`.
    2. Require exact `Origin` (or `Referer` origin fallback) match against `APP_ORIGIN`.
    3. Require `X-CSRF-Protection: 1` header on JSON API mutations.
  - Strict `Origin` validation helper reusable by `GET /ws` in Phase 5.
- `server/internal/api/security.go` — HTTP security headers middleware (HSTS when HTTPS, CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`), `http.MaxBytesReader` body-size wrapper (64 KB default, 128 KB for `/ops`), request ID middleware, structured `log/slog` access logging (redacting cookies/tokens/emails).
- `server/internal/api/ratelimit.go` & `ratelimit_test.go` — Single-node in-memory token-bucket rate limiters (5 req/min per IP + 10 req/15min per normalized email on auth endpoints; 60 burst / 20/sec per `(userId, boardId)` ready for `/ops`), with periodic stale bucket cleanup.
- `server/internal/api/auth_handlers.go` & `server/internal/api/router.go` — Structured JSON error helpers and HTTP routes:
  - `GET /api/auth/status`
  - `POST /api/auth/setup`
  - `POST /api/auth/login`
  - `POST /api/auth/logout`
  - `POST /api/auth/register`
  - `POST /api/auth/password-reset/confirm`
  - `POST /api/admin/invites`
  - `POST /api/admin/users/{userId}/reset-link`
  - `PATCH /api/admin/users/{userId}`
  - `GET /api/admin/users` (list users for admin UI)
  - `GET /api/me`, `PATCH /api/me/preferences`
- `server/cmd/server/main.go` — Add `bootstrap-admin --email ... --name ... --password ...` (or prompt/env) CLI subcommand and wire the Phase 2 router.
- `server/internal/auth/auth_integration_test.go` — Real PostgreSQL integration tests (`TEST_DATABASE_URL`).

## Key Security Invariants to Enforce

- Never store plaintext session tokens, invite tokens, or reset tokens in PostgreSQL; store only `SHA-256(token)`.
- Never include emails, passwords, cookies, or raw tokens in `slog` output.
- Atomic single-use token consumption via `UPDATE auth_tokens SET consumed_at = now() WHERE token_hash = $1 AND type = $2 AND consumed_at IS NULL AND expires_at > now() RETURNING id, email, user_id` — concurrent redemption races allow strictly 1 winner.
- Password reset and user deactivation immediately revoke all rows in `user_sessions` for that `user_id` and emit `pg_notify('control_events', '{"type":"SESSION_REVOKED","userId":"..."}')`.
- `TRUST_PROXY_HEADERS` config flag controls whether `X-Forwarded-For` is trusted for client IP rate limiting (default false unless behind trusted reverse proxy).

## Verification Checklist

1. `go vet ./...` and `go build ./...` pass in `server/`.
2. Unit tests pass for `internal/crypto` (Argon2id round-trip, wrong password, PHC parsing, dummy hash verify) and `internal/api` (rate limiter burst/refill, CSRF/Origin rejections, body size limits, security headers).
3. `TEST_DATABASE_URL=... go test -v ./internal/auth/... ./internal/api/...` passes real PostgreSQL integration tests covering:
   - Concurrent `POST /api/auth/setup` race (only 1 succeeds; subsequent calls return `409`).
   - Unknown email vs wrong password return identical `401` body and both execute Argon2id verification.
   - Session cookie lifecycle: login -> `/api/me` succeeds -> idle timeout (7d) & absolute timeout (30d) rejected -> logout revokes session.
   - Invite-only default rejects registration without token; single-use invite token succeeds once and concurrent second redeem fails (`400`/`410`).
   - Password reset revokes all prior sessions; user deactivation revokes all prior sessions and blocks future login.
   - Non-admin user receives `403` on `/api/admin/*`; missing `X-CSRF-Protection: 1` or cross-site `Origin`/`Sec-Fetch-Site` rejected with `403`.
