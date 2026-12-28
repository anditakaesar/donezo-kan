# AGENTS.md — Donezo Kanban Engineering Guide

This file documents the repository layout, non-negotiable architecture/security/sync invariants, UI design rules, and verification commands for coding agents working in `donezo-kanban`.

---

## 1. Repository Map

- **`server/`** — Go 1.27+ backend compiled into a single binary (`./bin/kanban-server`) serving REST API, multiplexed WebSockets (`GET /ws`), and the embedded Vite SPA.
  - `cmd/server/main.go`: Entrypoint (`serve`, `migrate`, `bootstrap-admin`, `version`, `healthcheck`).
  - `internal/version/`: Single-source release `Version` var (injected via `-ldflags`, falling back to repo root `VERSION` file).
  - `migrations/`: Embedded versioned SQL migrations (`goose`), currently `00001`–`00008`.
  - `internal/config/`: Typed env-var loading & validation (`LoadFromEnv`).
  - `internal/db/`: `pgxpool` connection setup, transaction helper (`WithTx`), `goose` runner.
  - `internal/crypto/`: Argon2id OWASP password hashing + timing-safe `DummyVerifyPassword`, 32-byte CSPRNG opaque token generation & SHA-256 hashing.
  - `internal/sso/`: Pure Go stdlib OpenID Connect (Discovery, PKCE `S256`, JWKS `RS/PS/ES/EdDSA` verifier, `/userinfo` fallback, RP-Initiated Logout).
  - `internal/auth/`: Sessions (`user_sessions`), invite/reset tokens (`auth_tokens`), SSO state/linking/JIT (`sso_auth_states`, `user_identities`), RBAC resolution, CSRF middleware, cookie helpers.
  - `internal/projects/`: Projects, boards, project/board membership CRUD, live revocation `control_events`.
  - `internal/hlc/`: Packed 64-bit Hybrid Logical Clocks (`(wallMs << 16) | counter`, JSON `"<wallMs>:<counter>"`).
  - `internal/sync/`: Offline-first sync engine (`/snapshot`, `/ops`, `/events`), per-field LWW, LWW-Element-Set, fractional positioning (`position.go`), custom field groups (`ops_custom_fields.go`), archive (`archive.go`), card action history (`activities.go`).
  - `internal/storage/`: Attachment blob backends (`LocalStore` + pure Go stdlib AWS SigV4 `S3Store`).
  - `internal/attachments/`: Online-only card attachment service (magic-byte + extension allowlist, streaming SHA-256, compensating delete).
  - `internal/notifications/`: In-app notifications + due-soon scanner.
  - `internal/realtime/`: Multiplexed `coder/websocket` hub + PostgreSQL `LISTEN/NOTIFY` listener (`board_events`, `control_events`, `notification_events`).
  - `internal/gc/`: Hourly advisory-locked retention worker (48h `processed_ops`, 30d `board_events`/`min_seq`/tombstones, `pending_blob_deletions`, expired sessions/tokens/`sso_auth_states`).
  - `internal/api/`: Standard `net/http` router, handlers, per-route body limits/deadlines, security headers (CSP/HSTS/Referrer-Policy), token-bucket rate limiters.
  - `internal/web/`: Embedded Vite SPA (`//go:embed all:dist`).
- **`client/`** — Vite + React 19 + TypeScript + Tailwind CSS v4 + `@dnd-kit`.
  - `src/api/client.ts`: Same-origin REST client attaching `X-CSRF-Protection: 1` on mutations.
  - `src/sync/`: `hlc.ts`, `position.ts`, `idb.ts` (`kanban_sync_{userId}`), `leader.ts` (Web Locks + `BroadcastChannel`), `wsClient.ts`, `reducer.ts`, `SyncEngine.ts`, `useBoardSync.ts`.
  - `src/components/`: `auth/`, `account/`, `admin/`, `projects/`, `board/`, `layout/`, `modals/`, `notifications/`, `ui/`.
  - `src/ui/`: `router.ts`, `markdown.tsx`, `activityFormat.ts`, `attachments.ts`, `timelineUtils.ts`, `userAgent.ts`, `presets.ts`.
- **`deploy/`** — Production `Dockerfile` and `Caddyfile`.
- **`docs/`** — Architecture specification (`production-architecture.md`), schema (`schema.dbml`), phase plans (`phases/`).

---

## 2. Tech Stack & Dependency Discipline

- **Database**: PostgreSQL 18 (`postgres:18-alpine`), managed with embedded `goose` SQL migrations.
- **Backend**: Standard `net/http`, `pgx/v5/pgxpool`, `coder/websocket`, `google/uuid`, `goose/v3`, `golang.org/x/crypto`.
  - **No ORMs, no heavy web frameworks, no Redis/NATS.**
  - Keep `server/go.mod` minimal — external protocols like AWS SigV4 (`internal/storage/s3.go`) and OIDC/JWKS (`internal/sso/`) are implemented in pure Go stdlib.
- **Frontend**: Native browser IndexedDB, Web Locks API, `BroadcastChannel`, Tailwind CSS v4 (`@tailwindcss/vite`). Vite proxies `/api` and `/ws` in dev for same-origin cookies.

---

## 3. Non-Negotiable Security & RBAC Invariants

1. **Authentication & Sessions**:
   - Local passwords use Argon2id OWASP baseline; unknown emails and SSO-only accounts (`password_hash IS NULL`) MUST run `crypto.DummyVerifyPassword` and return generic `ErrInvalidCredentials`.
   - Sessions are 32-byte CSPRNG opaque tokens stored as SHA-256 hashes in `user_sessions`, sent via `HttpOnly; SameSite=Lax; Path=/` cookies (`__Host-kanban_session` + `Secure` when HTTPS).
   - Layered CSRF on all state-changing `/api/*` requests: reject `Sec-Fetch-Site: cross-site`, match `Origin` (or `Referer` origin) strictly against `APP_ORIGIN`, and require `X-CSRF-Protection: 1`.
   - `GET /ws` strictly checks `Origin == APP_ORIGIN`.
   - OIDC SSO transactions (`sso_auth_states`) MUST be single-use (`DELETE ... RETURNING`), bound to an `HttpOnly; SameSite=Lax; Path=/` cookie (`__Host-kanban_sso_tx` / `kanban_sso_tx`), enforce PKCE `S256` + constant-time `nonce`, reject `alg=none` and `HS*` JWS algorithms, and sanitize `next` redirects against open redirects (`SanitizeRedirectPath`).
2. **Hierarchical RBAC & Live Revocation**:
   - `project_members` `owner`/`admin` inherit board `owner`; regular project members require explicit `board_members` rows.
   - **`users.is_admin` NEVER bypasses private project/board RBAC.**
   - All board-scoped tables enforce composite `(id, board_id)` foreign keys at the database layer.
   - Role downgrades, membership removals, user deactivation, password resets, and session revocations MUST emit `pg_notify('control_events', ...)` inside the mutation transaction so active WebSockets evict immediately.
3. **Content & File Safety**:
   - Markdown rendering (`client/src/ui/markdown.tsx`) disables raw HTML and allowlists only `http:`, `https:`, and `mailto:` links.
   - File attachments validate both extension and sniffed magic bytes (`internal/attachments/validate.go`), blocking SVG/HTML/JS/executables. Only `image/png`, `image/jpeg`, `image/webp`, and `image/gif` are previewable (`model.IsPreviewableImageMime`).
   - `SecurityHeadersMiddleware` sets strict CSP (automatically appending `S3_PUBLIC_ENDPOINT` origin to `img-src` when `STORAGE_BACKEND=s3`) and `Referrer-Policy: no-referrer` on `/register`, `/reset-password`, and `/api/auth/*`.

---

## 4. Offline-First Sync Engine Invariants

- **Client UUID PKs** for all offline-creatable board entities (`lists`, `cards`, `labels`, `task_lists`, `tasks`, `comments`, `base_custom_field_groups`, `custom_field_groups`, `custom_fields`).
- **Packed 64-bit HLC**: `int64` on server, `BigInt` on client, `"<wallMs>:<counter>"` strings in JSON (never JS numbers). Server clamps future skew to `<= serverNow + 5s` and derives `actor_id = "<userId>:<clientId>"`.
- **Conflict resolution**: Per-field LWW on scalar fields, LWW-Element-Set on `card_labels` and `card_assignees`, delete-wins tombstones (`deleted_at`).
- **Fractional positioning**: `DefaultGap = 65536`; when gap `< 0.0001`, rebalance transparently using `ComputeRebalancedPositions` without bumping `placement_hlc`.
- **Sequencing & notifications**: Increment `boards.last_seq` **last** inside each mutation transaction to minimize row-lock contention, and emit wake-up-only `pg_notify('board_events', '{"boardId":"...","seq":...}')`.
- **Retention & `410 Gone`**: `boards.min_seq` advances as events older than 30 days are pruned; clients receiving `410 Gone` fetch a fresh snapshot while preserving pending outbox ops.
- **Client IndexedDB rules**:
  - Whenever adding new array collections to `BoardSnapshot`, default them in `normalizeSnapshot()` inside `client/src/sync/idb.ts` for backward compatibility with existing browser caches.
  - In `SyncEngine.ts` `extractTargetEntityId()`, check **child entity keys** (`fieldId`, `groupId`, `baseGroupId`, `commentId`, `taskId`, `taskListId`) **before** parent keys (`cardId`, `listId`) so lost-op reconciliation targets the child entity.
  - Never wipe `kanban_sync_{userId}` on `401` when unsynced outbox ops exist — pause and trigger `ReauthModal` (local password or full-page SSO redirect). Wipe IndexedDB only on explicit logout or confirmed different-user login.
- **Database migrations**: Always add reversible `-- +goose Down` blocks; `internal/db/db_integration_test.go` verifies full Up -> Down -> Up idempotency.

---

## 5. Frontend UI Design Rules (Non-Negotiable)

- **Strictly blocky geometry**: **Zero `rounded-*` Tailwind classes or `border-radius`** anywhere in `client/src/` (only the global `border-radius: 0;` rule in `client/src/index.css`). Use crisp borders and subtle offset shadows (`shadow-block-xs`, `shadow-block-sm`, `shadow-block-md`, `shadow-block-lg`).
- **Native password inputs**: Never add custom Show/Hide password toggle buttons (`Eye`/`EyeOff`) — always use plain `<input type="password" />` and let the browser handle reveal controls.
- **Uniform control heights**:
  - `h-10`: Auth page inputs and primary CTAs (`AuthPages.tsx`, `SyncModals.tsx`).
  - `h-9`: TopBar buttons, page toolbars/filters, form inputs, and primary/sidebar buttons.
  - `h-8`: Board toolbar controls and secondary/row action buttons.
  - `h-7`: Card Detail metadata chips and compact inline icon buttons.

---

## 6. Build, Lint & Verification Checklist

Run these checks after every change before claiming completion:

```bash
# 1. Go vet, TypeScript build, Vitest unit tests, and embedded single-binary build
make lint && make test-client && make build

# 2. Enforce blocky UI & native password constraints (must match ONLY client/src/index.css: border-radius: 0;)
grep -rn "rounded\|border-radius\|EyeOff" client/src/

# 3. Full Go unit + real PostgreSQL 18 integration test suite with race detector
TEST_DATABASE_URL="postgres://kanban:kanban@127.0.0.1:5432/kanban_test?sslmode=disable" make test-server
```

Notes:
- Keep `make lint`, `make test-client`, and `make build` sandboxed; only `TEST_DATABASE_URL=... make test-server` needs loopback access to host PostgreSQL 18 (`127.0.0.1:5432`) if running in a network-isolated sandbox.
- Never assume `go` is on the default non-login `$PATH` — `Makefile` resolves `GO` automatically (including `goenv`).
