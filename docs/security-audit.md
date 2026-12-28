# Donezo Kanban — Security & Vulnerability Audit

**Audit Date**: 2026-12-28  
**Remediation Date**: 2026-12-28  
**Scope**: Full-stack defensive security review covering authentication & OIDC SSO, sessions & CSRF, hierarchical RBAC, offline-first sync engine, multiplexed WebSockets, online-only file attachments & storage backends (`local` / `s3`), frontend XSS/sanitization, and production deployment configuration (`deploy/`).

## Executive Summary

| Severity | Count | Status |
|---|---|---|
| Critical | 0 | — |
| High | 0 | — |
| Medium | 4 | **All 4 Remediated & Verified** |
| Low / Hardening | 4 | **All 4 Remediated & Verified** |

Core authentication, session management, CSRF, WebSocket origin checks, hierarchical RBAC, SQL parameterization, OIDC cryptographic verification, and XSS sanitization are sound. All 4 Medium findings and 4 Low/Hardening findings identified during the audit have been remediated and covered by automated unit and PostgreSQL 18 integration tests.

---

## Medium Findings

### M1. Heap Exhaustion / OOM DoS During `.json` Attachment Validation
- **Location**: `server/internal/attachments/validate.go:288-302`
- **Details**: Although `attachments.Service.Upload` streams uploaded bytes to a temporary file on disk to keep memory bounded, `isValidJSONFile()` calls `io.ReadAll(full)` on the entire uploaded file (up to `25 MiB` default, or `250 MiB` when `ATTACHMENT_MAX_BYTES` is raised) and passes the full byte slice to `json.Valid(raw)`.
- **Impact**: An authenticated board writer sending concurrent `.json` uploads within the upload rate-limiter burst (`10` burst in `NewAttachmentUploadLimiter`) can spike Go heap memory by `250 MiB`–`2.5 GiB`, risking an OOM kill on memory-constrained VPS or container deployments.
- **Remediation**: Replaced `io.ReadAll` + `json.Valid` with a zero-allocation streaming RFC 8259 byte validator (`validateJSONStream`) using a fixed 4 KiB `bufio.Reader` and a `maxJSONNestingDepth = 128` cap, validating optional UTF-8 BOM, valid UTF-8 runes, strict JSON grammar, and trailing-EOF in O(1) memory (verified in `server/internal/attachments/validate_test.go`).
- **Status**: **Remediated**

---

### M2. Archived-Card Immutability Bypass via Child Entity Sync Operations
- **Location**:
  - `server/internal/sync/ops_comments.go:106-212` (`COMMENT_UPDATED`, `COMMENT_DELETED`)
  - `server/internal/sync/ops_tasks.go:98-260` (`TASK_LIST_UPDATED`, `TASK_LIST_MOVED`, `TASK_LIST_DELETED`)
  - `server/internal/sync/ops_tasks.go:359-480` (`TASK_UPDATED`, `TASK_MOVED`, `TASK_DELETED`)
- **Details**: `CARD_UPDATED`, `COMMENT_CREATED`, `TASK_LIST_CREATED`, `CUSTOM_FIELD_*`, and attachment upload/delete endpoints all verify that the parent card has `archived_at IS NULL`. However, update/move/delete operations on existing comments, task lists, and tasks lock only the child row without checking whether the parent card is archived.
- **Impact**: A board member with write or comment permissions can craft direct `POST /api/boards/{boardId}/ops` requests to edit/delete comments or mutate checklists on an archived card that is intended to be read-only.
- **Remediation**: Added canonical parent -> child share-lock guards (`ensureCardActiveShareLock` and `ensureTaskListAndCardActiveShareLock`, with deterministic UUID lock ordering for cross-list `TASK_MOVED`) inside `handleCommentUpdated`, `handleCommentDeleted`, `handleTaskListUpdated`, `handleTaskListMoved`, `handleTaskListDeleted`, `handleTaskUpdated`, `handleTaskMoved`, and `handleTaskDeleted` while preserving `ErrForbiddenComment` precedence (verified in `server/internal/sync/sync_integration_test.go`).
- **Status**: **Remediated**

---

### M3. OIDC `/userinfo` Fallback: Missing Mandatory `sub` Check & Silent Failure on `SSO_ADMIN_GROUP`
- **Location**: `server/internal/sso/oidc.go:253-280`
- **Details**:
  1. Line 256 checks `if uiSub != "" && uiSub != sub`, which permits a `/userinfo` response that omits `sub` entirely—violating OIDC Core §5.3.4 (which mandates that `sub` be present and identical to the ID token `sub`).
  2. When `SSO_ADMIN_GROUP` is configured (without `SSO_ALLOWED_GROUPS`) and groups are served from `/userinfo` rather than the ID token, a transient `/userinfo` 5xx error (`uiErr != nil`) is silently swallowed, leaving `Identity.Groups` empty.
- **Impact**: A transient IdP `/userinfo` outage can cause an existing admin user to be unexpectedly demoted (`is_admin = false`) upon sign-in when another admin exists; and a malformed `/userinfo` response lacking `sub` is not rejected.
- **Remediation**:
  1. Enforced `if uiSub == "" || uiSub != sub` unconditionally per OIDC Core §5.3.4.
  2. Failed closed on `/userinfo` errors (or missing `access_token` when `userinfo_endpoint` is advertised) whenever `p.cfg.FetchGroups && !hasGroups`, while still treating a valid `200 OK` `/userinfo` response omitting the groups claim as empty groups (`[]`) (verified in `server/internal/sso/oidc_test.go`).
- **Status**: **Remediated**

---

### M4. `S3Store` Follows Unintended Redirects & `deploy/Caddyfile` Caps Uploads at `1MB`
- **Location**:
  - `server/internal/storage/s3.go:82-87`
  - `deploy/Caddyfile:18-20`
- **Details**:
  1. `S3Store`'s default `http.Client` does not configure `CheckRedirect` (unlike `sso.Provider`, which returns `http.ErrUseLastResponse`). If an S3 endpoint or intermediate proxy returns a `307`/`308` redirect on signed `PUT`/`DELETE` requests, Go's default client automatically follows it.
  2. `deploy/Caddyfile` enforces a global `request_body { max_size 1MB }` cap, which predates File Attachments (`ATTACHMENT_MAX_BYTES` defaults to `25 MiB`).
- **Impact**: Unintended redirect following on backend S3 requests (hardening gap); and all production attachment uploads larger than `1 MB` fail with HTTP `413` behind the shipped `Caddyfile`.
- **Remediation**:
  1. Configured `CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }` on `S3Store`'s default `http.Client` (verified in `server/internal/storage/storage_test.go`).
  2. Scoped mutually exclusive Caddy `handle` blocks in `deploy/Caddyfile` with `request_body { max_size 27MB }` for `POST /api/boards/*/cards/*/attachments` and `1MB` for all other routes.
- **Status**: **Remediated**

---

## Low / Defense-in-Depth Findings

### L1. RFC 6266 Parameter Delimiter Not Escaped in `Content-Disposition` `filename*`
- **Location**: `server/internal/attachments/validate.go:163-171`
- **Details**: `SafeContentDisposition` uses `url.PathEscape(filename)` for `filename*=UTF-8''...`. Because `;` and `'` are RFC 3986 path sub-delimiters, `url.PathEscape` leaves them unescaped; a filename containing `;` splits `Content-Disposition` parameters (CRLF/header injection is already blocked by `SanitizeFilename` stripping all control characters).
- **Remediation**: Replaced `url.PathEscape` with `rfc5987Encode` implementing RFC 5987 §3.2.1 `attr-char` percent-encoding (escaping `;`, `'`, `%`, spaces, and all non-ASCII UTF-8 bytes; verified in `server/internal/attachments/validate_test.go`).
- **Status**: **Remediated**

### L2. SSO Redirect Endpoints Share Strict 5/min Auth IP Limiter & Return Raw JSON `429`
- **Location**: `server/internal/api/sso_handlers.go:12-50`, `server/internal/api/ratelimit.go:48-50`
- **Details**: `GET /api/auth/sso/login` and `GET /api/auth/sso/callback` share `authIPLimiter` (`5 req/min`, burst `5`). One SSO login consumes 2 tokens, so 3 users behind a shared corporate NAT/VPN trigger `429 RATE_LIMITED`, and `/sso/callback` renders raw JSON `429` in the browser tab rather than redirecting to `/login?sso_error=rate_limited`.
- **Remediation**: Added a dedicated `NewSSOIPRateLimiter` (`SSO_RATE_LIMIT_PER_MIN`, default `20 req/min`, burst `20`, range `1`–`600`) and `allowSSOIP` redirecting throttled requests (`302 Found`) to `/login?sso_error=rate_limited` with matching UI banner copy in `AuthPages.tsx` (verified in `server/internal/config/config_test.go` and `server/internal/api/sso_api_integration_test.go`).
- **Status**: **Remediated**

### L3. Attachment Upload Staging Temp Files Written to OS `/tmp`
- **Location**: `server/internal/attachments/service.go:213`
- **Details**: `os.CreateTemp("", "kanban-att-*")` stages full uploaded files in `/tmp`, which is frequently a small RAM-backed `tmpfs` (or mounted read-only) in hardened Docker/Kubernetes environments.
- **Remediation**: Added `TempDir` to `attachments.Config`, defaulting to `<STORAGE_LOCAL_DIR>/.tmp` when `STORAGE_BACKEND=local` (with startup cleanup of stale `kanban-att-*` files) and `os.TempDir()` when `STORAGE_BACKEND=s3` (verified in `server/internal/attachments/service_integration_test.go`).
- **Status**: **Remediated**

### L4. Missing Explicit `object-src 'none'` Directive in CSP
- **Location**: `server/internal/api/security.go:48`
- **Details**: `Content-Security-Policy` relies on `default-src 'self'` without explicitly specifying `object-src 'none'`.
- **Remediation**: Added explicit `object-src 'none'` to `Content-Security-Policy` in `SecurityHeadersMiddleware` (verified in `server/internal/api/sso_api_integration_test.go`).
- **Status**: **Remediated**

---

## Verified Strong Controls

- **SQL Injection**: 100% parameterized `pgx` queries across all packages; GC tombstone cleanup iterates over a static compile-time allowlist of table names.
- **Authentication & Sessions**: Argon2id OWASP baseline hashing; timing-safe `DummyVerifyPassword` for unknown emails and SSO-only (`password_hash IS NULL`) accounts; 32-byte CSPRNG opaque session tokens hashed with SHA-256 (`__Host-kanban_session`, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS); 30d absolute / 7d idle TTLs.
- **CSRF & Origin Isolation**: Layered CSRF on all state-changing `/api/*` requests (`Sec-Fetch-Site: cross-site` rejection + strict `Origin`/`Referer` match against `APP_ORIGIN` + `X-CSRF-Protection: 1`); strict `Origin == APP_ORIGIN` check before `GET /ws` upgrade.
- **OIDC Cryptography & Login CSRF**: Single-use atomic `DELETE ... RETURNING` transaction state (`sso_auth_states`) bound with constant-time comparison to an `HttpOnly; SameSite=Lax; Path=/` cookie (`__Host-kanban_sso_tx`); PKCE `S256`; constant-time `nonce` check; strict JWS `alg` allowlist (`RS/PS/ES/EdDSA`) rejecting `alg=none` and `HS*`; open-redirect sanitization (`SanitizeRedirectPath`).
- **Hierarchical RBAC & Live Revocation**: `ResolveBoardAccess` prevents `users.is_admin` from bypassing private project/board RBAC; composite `(id, board_id)` FKs prevent cross-board entity tampering; assignee and `@mention` queries enforce active board membership; notifications strictly scope queries and updates to `user_id`; role downgrades, removals, deactivations, and session revocations immediately push PostgreSQL `control_events` to evict live WebSockets.
- **XSS & File Serving**: Zero `dangerouslySetInnerHTML`, `innerHTML`, `document.write`, or `eval` sinks in `client/src/`; `SafeMarkdown` disables raw HTML and allowlists only `http:`, `https:`, `mailto:`, and safe relative paths; attachments enforce extension + magic-byte allowlisting (blocking SVG/HTML/JS/executables), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, and `Content-Disposition: attachment` for all non-raster files.

---

# Audit Round 2 — Security, Sync & Reliability Audit

**Audit & Remediation Date**: 2026-12-28  
**Scope**: Post-`v0.1.1` full-stack review covering HTTP/WebSocket deadlines, Markdown & client routing URL sanitization, concurrent quota & row-locking invariants, offline-first `SyncEngine` & multi-tab coordination, `CardDetailModal` inline image/editor behavior, and `.github/workflows/release-image.yml` supply-chain hardening.

## Executive Summary (Round 2)

| Category | High | Medium | Low / Hardening | Status |
|---|---:|---:|---:|---|
| Security & Vulnerability (`S1`–`S5`) | 1 | 2 | 2 | **All 5 Remediated & Verified** |
| Bugs & Concurrency (`B1`–`B8`) | 2 | 5 | 1 | **All 8 Remediated & Verified** |

---

## Security & Vulnerability Findings (Round 2)

### S1. [High] Missing HTTP Read Deadline Enables Slow-POST DoS & Keep-Alive Deadline Bleed into `/ws`
- **Location**: `server/cmd/server/main.go`, `server/internal/api/security.go`, `server/internal/realtime/ws_handler.go`
- **Details**: Because `http.Server` omits `ReadTimeout` (so long-lived WebSockets are not terminated) and `routeAwareWriteDeadlineMiddleware` only called `SetWriteDeadline`, Go cleared the connection read deadline to zero after headers finished arriving—allowing slow-POST clients to pin goroutines, TCP sockets, and upload temp files indefinitely. Furthermore, manual write deadlines were not cleared before returning HTTP/1.1 keep-alive connections to the pool, allowing a subsequent `GET /ws` upgrade on the same socket to inherit a stale 30s deadline.
- **Remediation**: Upgraded `routeAwareDeadlineMiddleware` to set **both** `SetReadDeadline` and `SetWriteDeadline` (`30s` standard `/api/*`, `2m` attachment upload/download), clear both deadlines in `defer` after each request, and defensively clear both deadlines in `WSHandler.ServeHTTP` before `websocket.Accept` (verified in `server/internal/api/security_test.go`).
- **Status**: **Remediated**

### S2. [Medium] WHATWG Backslash & Control-Char URL Normalization Bypasses
- **Location**: `client/src/ui/markdown.tsx` (`sanitizeMarkdownUrl`), `client/src/ui/router.ts` (`sanitizeNextPath`)
- **Details**: `sanitizeMarkdownUrl` allowed relative paths starting with `/` unless `//`, missing `/\evil.com` (which WHATWG URL parsing resolves to `https://evil.com/` without `target="_blank" rel="noopener noreferrer nofollow"`). `sanitizeNextPath` rejected `/\` but permitted control characters such as `/\t/evil.com` (normalized to `//evil.com`).
- **Remediation**: Rejected `\` in `sanitizeMarkdownUrl` relative paths and rejected both `\` and ASCII control characters (`[\u0000-\u001F\u007F]`) in `sanitizeNextPath`, matching server-side `auth.SanitizeRedirectPath` (verified in `client/src/ui/markdown.test.tsx` and `client/src/ui/router.test.ts`).
- **Status**: **Remediated**

### S3. [Medium] Concurrent `FOR SHARE` Race Bypasses `ATTACHMENT_MAX_PER_CARD` & `MaxCustomFieldsPerGroup`
- **Location**: `server/internal/attachments/service.go`, `server/internal/sync/ops_custom_fields.go`
- **Details**: Both `attachments.Service.Upload` and `handleCustomFieldCreated` locked the parent row with `FOR SHARE` before running `SELECT COUNT(*)`, allowing concurrent requests to observe the same pre-insert count and exceed configured quotas.
- **Remediation**: Upgraded the parent row lock to `FOR NO KEY UPDATE` during attachment upload commit and custom field creation so concurrent inserts on the same parent serialize on the count check (verified in `server/internal/attachments/service_integration_test.go` and `server/internal/sync/custom_fields_integration_test.go`).
- **Status**: **Remediated**

### S4. [Low/Medium] Deactivated Users Assignable to Checklist Tasks
- **Location**: `server/internal/auth/rbac.go`, `server/internal/sync/ops_tasks.go`
- **Details**: `auth.ResolveBoardAccess` and `auth.ResolveProjectRole` did not check `users.is_deactivated = false`, allowing `TASK_CREATED` / `TASK_UPDATED` ops to assign checklist tasks to deactivated accounts that still had membership rows.
- **Remediation**: Enforced `JOIN users u ON u.id = $2 AND u.is_deactivated = false` directly inside `auth.ResolveBoardAccess` and `auth.ResolveProjectRole` (verified in `server/internal/sync/sync_integration_test.go`).
- **Status**: **Remediated**

### S5. [Low/Medium] CI Release Workflow Hardening & Silently Skipped Integration Tests
- **Location**: `.github/workflows/release-image.yml`
- **Details**: The workflow omitted a top-level least-privilege `permissions:` block, used mutable major action tags (`@v3`–`@v6`), and ran `go test -race ./...` without PostgreSQL 18 / `TEST_DATABASE_URL`, causing all 13 `*_integration_test.go` suites to `t.Skip` before container image publication.
- **Remediation**: Added top-level `permissions: { contents: read }`, pinned all 7 third-party actions to verified 40-char commit SHAs with version comments, and added a `postgres:18-alpine` service container + `TEST_DATABASE_URL` to the `verify` job.
- **Status**: **Remediated**

---

## Bugs, Concurrency & Reliability Findings (Round 2)

### B1. [High] Silent Permanent Event Loss & Revoked-Board Resurrection During Outbox Catch-Up
- **Location**: `client/src/sync/SyncEngine.ts`
- **Details**: When `catchUpEvents` failed transiently or hit `403`/`404` during an outbox flush gap (`firstSeq > currentSnap.lastSeq + 1`), `runFlushLoop` ignored the failure, advancing `lastSeq` directly over missed remote events or falling back to stale `currentSnap` and writing a revoked board back into IndexedDB. The `alreadyProcessed` branch also deleted outbox ops even on transient catch-up failure.
- **Remediation**: Added structured `CatchUpResult` (`ok` / `resynced` / `transient_error` / `unauthorized` / `revoked`) and guarded both `alreadyProcessed` and `won === true` commits inside `withBoardLock` so missing snapshots (revoked) abort without writing and unresolved gaps retain the idempotent op for retry (verified in `client/src/sync/sync.test.ts`).
- **Status**: **Remediated**

### B2. [High] Multi-Tab Re-Authentication Deadlock
- **Location**: `client/src/sync/SyncEngine.ts`, `client/src/sync/leader.ts`
- **Details**: `handleUnauthorized` broadcast `AUTH_EXPIRED` to pause all tabs, but `handleReauthSuccess` never broadcast `AUTH_RESUMED`, leaving the leader tab permanently paused when re-authenticating in a follower tab (or follower tabs stuck on `ReauthModal` when re-authenticating in the leader tab).
- **Remediation**: Added `AUTH_RESUMED` to `LeaderMessage`, broadcast it on same-user `handleReauthSuccess`, and restored `authenticated` state (plus leader WS restart and outbox flush) in `handlePeerMessage` (verified in `client/src/sync/sync.test.ts`).
- **Status**: **Remediated**

### B3. [Medium] Inverted Row-Lock Order Deadlocks in Custom Field Sync Operations
- **Location**: `server/internal/sync/ops_custom_fields.go`
- **Details**: `handleCustomFieldGroupUpdated`, `handleCustomFieldGroupMoved`, `handleCustomFieldGroupDeleted`, `handleCustomFieldUpdated`, and `handleCustomFieldDeleted` locked child rows (`FOR UPDATE`) before share-locking parent `cards`/`custom_field_groups`, inverting the canonical parent-to-child order (`cards -> custom_field_groups -> custom_fields`).
- **Remediation**: Added unlocked parent peek helpers and sequential parent-to-child locking (`cards` `FOR SHARE` -> `custom_field_groups` `FOR SHARE`/`FOR NO KEY UPDATE` -> child `FOR UPDATE`) across all custom field handlers (verified in `server/internal/sync/custom_fields_integration_test.go`).
- **Status**: **Remediated**

### B4. [Medium] HLC Causality Not Observed on Incoming Sync Events or Across Tabs
- **Location**: `client/src/sync/SyncEngine.ts`, `client/src/sync/leader.ts`
- **Details**: `HLCClock.observe()` was only called once at startup, never on incoming snapshots, server events, lost-op reconciliations, or cross-tab `OUTBOX_ENQUEUED` writes.
- **Remediation**: Added `observeRemoteHLCs` scanning incoming HLC wire fields on snapshots, caught-up/live events, and lost-op entities; synced `lastHlc` from IDB before ticking in `enqueueOp`; and included `hlc` in `OUTBOX_ENQUEUED` broadcasts (verified in `client/src/sync/sync.test.ts`).
- **Status**: **Remediated**

### B5. [Medium] Snapshot Rollback Race in `refreshBoardSnapshot`
- **Location**: `client/src/sync/SyncEngine.ts`, `client/src/sync/idb.ts`
- **Details**: `replaceSnapshotKeepOutbox` overwrote `board_snapshots` unconditionally (and bypassed `normalizeSnapshot`), allowing an in-flight `refreshBoardSnapshot` returning `lastSeq = N` to overwrite a concurrent `commitSyncedOp` at `N+1`.
- **Remediation**: Normalized snapshots in `replaceSnapshotKeepOutbox` and added `mergeRefreshedSnapshotKeepOutbox` used by `refreshBoardSnapshot` to preserve newer entity state & `lastSeq` while still refreshing board metadata (verified in `client/src/sync/sync.test.ts`).
- **Status**: **Remediated**

### B6. [Medium] Incomplete `startDate <= dueDate` Validation After Per-Field LWW Merge
- **Location**: `server/internal/sync/ops_cards.go`
- **Details**: `handleCardUpdated` only rejected `startDate > dueDate` when both fields were present in the same payload, permitting single-field updates or partial LWW merges to persist inverted dates.
- **Remediation**: Added post-LWW merged date validation rejecting `(startDateWon || dueDateWon) && cur.StartDate.After(*cur.DueDate)` with `ErrInvalidPayload` (verified in `server/internal/sync/sync_integration_test.go`).
- **Status**: **Remediated**

### B7. [Medium] `CardDetailModal` Edit Clobbering, Cross-Card Upload Leak, `$`-Pattern Corruption & Tab-Navigation Drop Bug
- **Location**: `client/src/components/board/CardDetailModal.tsx`
- **Details**:
  1. A single `useEffect` reset `descDraft` and closed active editors whenever *any* unrelated card field updated over WebSocket.
  2. Switching to a linked card left `commentDraft`/upload counters uncleared and allowed in-flight uploads for Card A to inject attachment Markdown into Card B.
  3. `prev.replace(entry.placeholder, markdown)` expanded JS `$` replacement patterns (`$&`, `$$`, `` $` ``, `$'`) when image filenames contained `$`.
  4. Dropping non-image files (or images with empty OS MIME) onto Description/Comments returned before `e.preventDefault()`, navigating the browser tab away to the local file.
- **Remediation**: Split card-change reset from guarded per-field live sync effects; guarded async inline uploads with `mountedRef` + `activeCardIdRef`; switched to functional replacement `() => markdown`; and called `e.preventDefault()`/`e.stopPropagation()` on all file drops before validating via `validateInlineImageFile`.
- **Status**: **Remediated**

### B8. [Low] Non-Transactional `UpdateProject` Lost-Update Race
- **Location**: `server/internal/projects/service.go`
- **Details**: `UpdateProject` performed role resolution, `SELECT`, and `UPDATE` in separate queries outside a transaction, allowing concurrent partial patches (`name` vs `backgroundColor`) to overwrite each other.
- **Remediation**: Wrapped `UpdateProject` in `db.WithTx` with `SELECT ... FROM projects WHERE id = $1 AND deleted_at IS NULL FOR UPDATE` (verified in `server/internal/projects/projects_integration_test.go`).
- **Status**: **Remediated**
