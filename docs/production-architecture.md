# Production Architecture & Security Design Plan

This document specifies the greenfield architecture for a multi-user, self-hosted, offline-first Kanban product backed by PostgreSQL 18, a lightweight Go server, and a React + TypeScript client.

The database schema and entity relationships are defined in [schema.dbml](./schema.dbml).

---

## 1. Architectural Decisions Summary

| Area | Decision | Key Rationale |
| --- | --- | --- |
| **Deployment Topology** | Single Go binary + PostgreSQL 18 behind a TLS reverse proxy (Caddy/Nginx) | Zero external broker ops (no Redis/NATS in v1), same-origin SPA serving eliminates CORS headaches; wake-up-only `pg_notify` keeps horizontal scale-out straightforward later. |
| **Authentication** | Email/password only (Argon2id) + opaque SHA-256 hashed `HttpOnly` session cookies | Instant server-side revocation, zero JWT secret/refresh complexity, no plaintext tokens in DB or JS memory. SSO (`identity_providers`) deferred cleanly to v2. |
| **Onboarding** | Admin-bootstrapped & invite-only by default (`ALLOW_OPEN_SIGNUP=false`) | Safe default for self-hosted deployments; single-use hashed tokens in `auth_tokens` work with or without SMTP. |
| **Authorization (RBAC)** | Hierarchical: `project_members` (`owner`/`admin` inherit board owner rights) + explicit `board_members` (`owner`/`editor`/`viewer` + `can_comment`) | Matches real team ergonomics while supporting private boards within a project. Live revocation immediately evicts active WebSocket subscriptions. |
| **Offline-First Scope** | Full board domain (`lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, `comments`) via `/ops` + `board_events` | Unified optimistic UI and deterministic convergence across every card interaction; meta/admin actions (`projects`, `boards`, `members`, `auth`, `notifications`) stay standard online REST. |
| **Conflict Resolution** | Packed 64-bit Hybrid Logical Clocks (HLC) + server-side future-skew clamping (`<= serverNow + 5s`) + per-field LWW / LWW-Element-Set / Delete-Wins tombstones | Preserves causal offline edit order while preventing skewed or malicious client clocks from hijacking LWW conflicts. |
| **Real-Time Transport** | Single multiplexed WebSocket (`GET /ws`) per leader tab | One authenticated socket handles dynamic board subscribe/unsubscribe, live notifications, and instant `BOARD_ACCESS_REVOKED` / session eviction. |
| **Client Persistence** | Per-user IndexedDB (`kanban_sync_{userId}`) + Web Locks / `BroadcastChannel` leader election | Breaks `localStorage`'s 5 MB limit, eliminates multi-tab WS/outbox races, prevents gap-catchup UI flicker, and cleanly scrubs private data on logout. |
| **Sync Log Retention** | 30-day `board_events` & tombstone retention (`boards.min_seq` watermark -> `410 Gone` full resync) + 48h `processed_ops` TTL | Bounds database growth indefinitely while safely recovering long-offline devices. |

---

## 2. System Topology & Data Flow

```mermaid
flowchart TB
  subgraph Browser["Browser Origin (Same-Origin HTTPS)"]
    TabA["Leader Tab (Web Lock Owner)"]
    TabB["Follower Tab(s)"]
    IDB[("IndexedDB: kanban_sync_{userId}\n(board_snapshots, outbox, meta)")]
    BC["BroadcastChannel\n(kanban-sync-{userId})"]
    TabA <--> IDB
    TabB <--> IDB
    TabA <--> BC
    TabB <--> BC
  end

  Proxy["TLS Reverse Proxy (Caddy / Nginx)\nTLS 1.3, HSTS, Security Headers"]

  subgraph Server["Single Go Binary (net/http + coder/websocket + pgxpool)"]
    SPA["Embedded Static SPA (Vite Build)"]
    MW["Middleware Stack\n(Rate Limit, Body Limit, Auth Cookie, CSRF/Origin)"]
    REST["REST API\n(/api/auth, /api/projects, /api/boards, /api/notifications)"]
    SyncAPI["Sync API\n(POST /ops, GET /snapshot, GET /events?since=)"]
    Hub["Multiplexed WS Hub\n(boardId -> conns, userId -> conns, Ping/Pong)"]
    Listener["Dedicated PG LISTEN\n(board_events, control_events, user_events)"]
    GC["Background GC Worker\n(processed_ops 48h, board_events 30d, sessions)"]

    MW --> REST
    MW --> SyncAPI
    MW --> Hub
    Listener --> Hub
  end

  subgraph PG["PostgreSQL 18"]
    Core["Domain & Auth Tables\n(users, sessions, projects, boards, lists, cards, ...)"]
    SyncTables["Sync Tables\n(boards.last_seq/min_seq, processed_ops, board_events)"]
    Notify["pg_notify Wake-Ups\n({boardId, seq} < 100 bytes)"]
    Core --> SyncTables
    SyncTables -->|Same Tx Commit| Notify
  end

  TabA <-->|HTTPS + HttpOnly Cookie + WSS /ws| Proxy
  Proxy <--> SPA
  Proxy <--> MW
  REST <--> Core
  SyncAPI <-->|Single ACID Tx| SyncTables
  Notify --> Listener
  Listener -->|Fetch missed seqs| SyncTables
  GC -->|Prune + advance min_seq| SyncTables
```

### Core Sync & Reliability Guarantees

1. **Wake-up-only `pg_notify`**: Transactions emit only `{"boardId":"...","seq":42}` (< 100 bytes, well below PostgreSQL's 8,000-byte `pg_notify` payload limit even on large column rebalances). The dedicated listener tracks `lastDispatchedSeq[boardId]`, queries `board_events WHERE board_id = $1 AND seq > $2 ORDER BY seq ASC`, and fans out committed rows to the Hub.
2. **Per-board contiguous `seq`**: Sequence numbers are allocated from `boards.last_seq` per board rather than a global `BIGSERIAL`, eliminating phantom sequence gaps caused by activity on unrelated boards.
3. **Same-origin deployment**: Serving the compiled React SPA and Go API/WS behind one origin eliminates CORS drift in production (and via Vite's `server.proxy` in local dev) while allowing `SameSite=Lax` cookies + strict `Origin` checks to guard both REST and WebSockets.
4. **Database-enforced board isolation**: Composite foreign keys (`(card_id, board_id) -> cards.(id, board_id)`, `(label_id, board_id) -> labels.(id, board_id)`, etc.) make cross-board entity tampering impossible even if an application bug occurs.

---

## 3. Security Architecture (Defense-in-Depth)

### 3.1 Password Hashing & Account Security
- **Argon2id** (`golang.org/x/crypto/argon2`) with OWASP baseline parameters: `memory = 64 MiB`, `time = 3`, `threads = 2`, 16-byte CSPRNG salt, 32-byte key, stored in standard PHC format (`$argon2id$v=19$m=65536,t=3,p=2$...`).
- **Password policy**: >= 12 characters, <= 128 characters (prevents Argon2 CPU/memory DoS on oversized inputs).
- **Timing-safe login**: On unknown email, verify against a precomputed dummy Argon2id hash so response latency never leaks account existence. Return identical generic errors (`Invalid email or password`) on login failure.
- **Email normalization**: Trim whitespace and lowercase emails before storage and lookup (`uq_users_email_lower`).

### 3.2 Opaque Session Cookies & Lifecycle
- **Token generation**: 32 bytes from `crypto/rand`, base64url-encoded for the cookie value; store only `SHA-256(token)` in `user_sessions.token_hash`.
- **Cookie attributes**:
  - Production HTTPS: `__Host-kanban_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/` (the `__Host-` prefix forces browsers to reject cookies set from subdomains or non-HTTPS origins).
  - Local HTTP dev: `kanban_session=<token>; HttpOnly; SameSite=Lax; Path=/`.
- **Dual expiration**:
  - **Absolute lifetime**: 30 days (`expires_at`).
  - **Idle timeout**: 7 days (`last_seen_at`, throttled DB update at most once every 15 minutes to avoid write amplification on every request).
- **Session rotation & invalidation**:
  - Issue a fresh session token on login and password change.
  - Password change or account deactivation revokes all existing sessions for that user (`UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1`) and immediately drops all active WebSockets for that user.

### 3.3 CSRF & Cross-Origin Defense
Even with `SameSite=Lax`, enforce layered CSRF protection:
1. **Fetch Metadata + Origin verification** on all state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`):
   - Reject if `Sec-Fetch-Site` is `cross-site`.
   - Verify `Origin` (or `Referer` fallback) matches the configured `APP_ORIGIN` exactly.
2. **Custom request header check**: Require `X-CSRF-Protection: 1` (or an HMAC-derived per-session CSRF token in `X-CSRF-Token`) on all JSON API mutations so simple cross-site HTML forms cannot trigger state changes.
3. **WebSocket CSRF protection**: Validate `Origin === APP_ORIGIN` strictly inside the `GET /ws` upgrade handler before accepting the upgrade; reject missing or mismatched `Origin` headers.

### 3.4 Onboarding & Provisioning (Admin-Bootstrapped, Invite-Only)
- **Bootstrap**: When `SELECT COUNT(*) FROM users` is `0`, allow either:
  - CLI command `./kanban-server bootstrap-admin --email ... --name ...` (preferred for headless server installs), OR
  - One-time `POST /api/auth/setup` guarded by a PostgreSQL advisory lock so only the first request succeeds and sets `is_admin = true`.
- **Invite-only default**: `ALLOW_OPEN_SIGNUP=false`. Instance admins create invite links (`POST /api/admin/invites`), generating a 32-byte random token stored hashed in `auth_tokens` (`type = 'invite'`, TTL = 7 days, single-use `consumed_at`).
- **Password reset without mandatory SMTP**: Admins generate a single-use `password_reset` link (TTL = 1 hour) that can be copied and shared out-of-band; if optional SMTP config is provided, the server emails the same link automatically.
- **Atomic single-use consumption**:
  ```sql
  UPDATE auth_tokens
  SET consumed_at = now()
  WHERE token_hash = $1
    AND type = $2
    AND consumed_at IS NULL
    AND expires_at > now()
  RETURNING id, email, user_id;
  ```

### 3.5 HTTP Security Headers, Input Limits & XSS Prevention
- **Headers (reverse proxy + Go fallback)**:
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
- **Strict input validation**:
  - `http.MaxBytesReader` on all endpoints (128 KB max for `/ops`, 64 KB for standard REST).
  - Hard character caps: titles `<= 200`, board/project names `<= 120`, card descriptions `<= 50,000`, comments `<= 10,000`, label names `<= 50`, hex colors validated against `^#[0-9a-fA-F]{6}$`.
  - Reject `NaN`, `Inf`, and non-positive positions (`math.IsNaN`, `math.IsInf`, `pos <= 0`).
- **XSS prevention**: Render Markdown (`card.description`, `comments.body`) with a strict AST renderer (e.g., `react-markdown` with raw HTML disabled, allowlisting only `http:`, `https:`, and `mailto:` link schemes—never `javascript:` URLs).

### 3.6 Rate Limiting & DoS Controls (Single-Node In-Memory)
- **Login / Register / Token Redeem**: 5 requests/min per IP + 10 requests/15min per normalized email (token bucket).
- **Board Sync `/ops`**: 60 ops burst, 20 ops/sec refill per `(userId, boardId)` (handles offline outbox flush bursts without allowing runaway loops).
- **WebSocket controls**:
  - Max 10 concurrent WS connections per `userId`.
  - Max incoming client WS frame size: `16 KB` (`conn.SetReadLimit(16 * 1024)`).
  - Max 30 client control frames/min per socket.
  - Per-connection buffered send channel (`cap = 128`); slow/wedged connections are evicted cleanly without blocking broadcasts.
  - Server Ping every `25s` with `10s` Pong timeout.

---

## 4. Authorization & Hierarchical RBAC

### 4.1 Role Resolution Matrix

Every board-scoped request resolves the caller's **effective board role** via one SQL query (never trust role claims from the client):

```sql
-- Returns effective_role ('owner' | 'editor' | 'viewer') and can_comment (bool).
-- Returns 0 rows if the caller has NO access to the board.
SELECT
  CASE
    WHEN pm.role IN ('owner', 'admin') THEN 'owner'::board_role
    ELSE bm.role
  END AS effective_role,
  CASE
    WHEN pm.role IN ('owner', 'admin') THEN true
    WHEN bm.role IN ('owner', 'editor') THEN true
    ELSE COALESCE(bm.can_comment, false)
  END AS can_comment
FROM boards b
LEFT JOIN project_members pm
  ON pm.project_id = b.project_id AND pm.user_id = $2
LEFT JOIN board_members bm
  ON bm.board_id = b.id AND bm.user_id = $2
WHERE b.id = $1
  AND b.deleted_at IS NULL
  AND (
    pm.role IN ('owner', 'admin')
    OR bm.user_id IS NOT NULL
  );
```

> **Least-Privilege Rule for Instance Admins**: `users.is_admin` grants access to `/api/admin/*` (inviting users, deactivating accounts, resetting passwords), **not** implicit access to private projects or boards.

### 4.2 Permission Enforcement Table

| Action | Project `owner` | Project `admin` | Board `owner` | Board `editor` | Board `viewer` |
| --- | :---: | :---: | :---: | :---: | :---: |
| Delete project / transfer ownership | Yes | No | No | No | No |
| Manage project members / create boards | Yes | Yes | No | No | No |
| Manage board members / delete board | Yes | Yes | Yes | No | No |
| Read board snapshot / catch-up / WS subscribe | Yes | Yes | Yes | Yes | Yes |
| Mutate lists, cards, labels, checklists, assignees | Yes | Yes | Yes | Yes | No (`403`) |
| Create comment | Yes | Yes | Yes | Yes | If `can_comment` |
| Edit comment | Author only | Author only | Author only | Author only | Author only |
| Delete comment | Yes | Yes | Yes | Author only | Author only |

### 4.3 Live Permission Revocation Flow

When a user is removed from a project/board, downgraded (`editor -> viewer`), deactivated, or logs out:
1. Inside the DB transaction that updates `board_members`, `project_members`, `users`, or `user_sessions`, emit a control wake-up via `pg_notify('control_events', ...)`:
   - `{"type":"BOARD_ACCESS_REVOKED","userId":"...","boardId":"..."}` (or `projectId`)
   - `{"type":"BOARD_ROLE_CHANGED","userId":"...","boardId":"...","role":"viewer","canComment":false}`
   - `{"type":"SESSION_REVOKED","userId":"...","sessionId":"..."}`
2. The `Hub` immediately:
   - Unsubscribes all of `userId`'s sockets from `boardId` and sends `{ type: "BOARD_ACCESS_REVOKED", boardId }` (or closes the socket with code `4001` on session revocation).
3. Any queued offline ops subsequently flushed to `POST /api/boards/{boardId}/ops` fail the in-transaction RBAC check with `403 Forbidden` (`{ code: "FORBIDDEN_BOARD_WRITE" }`), telling the client to discard those non-retryable ops from its outbox and surface a notice.

---

## 5. Offline-First Sync Engine Specification

### 5.1 Hybrid Logical Clocks (HLC) & Clock-Skew Protection

To preserve causal offline edit order without letting a fast or spoofed client clock permanently win LWW conflicts:

- **Representation**:
  - **PostgreSQL (`BIGINT`)**: Packed 64-bit positive integer:
    $$\text{hlc} = (\text{wallMs} \ll 16) \mid \text{counter}$$
    - Upper 48 bits: Unix milliseconds (valid until year 10,889).
    - Lower 16 bits: logical counter (`0..65535` causal ticks within the same millisecond).
    - Because JavaScript `Number` loses precision past 53 bits, the JSON wire format **always encodes `hlc` as a canonical string** `"<wallMs>:<counter>"` (e.g., `"1798385325000:00001"`), parsed into `BigInt` on the client and `int64` in Go.
- **Client HLC tick**:
  - Persist `lastHlc` in IndexedDB (`meta` store) and update it whenever a server snapshot, op response, or WS event arrives (incorporating `serverTimeMs` so drifted devices auto-correct).
  - On local op creation:
    - `nextWall = max(Date.now() + estimatedOffsetMs, lastHlc.wallMs)`
    - If `nextWall === lastHlc.wallMs`, increment `counter = lastHlc.counter + 1`; otherwise `counter = 0`.
- **Server-side skew clamping (critical security boundary)**:
  - Inside `ApplyOp`, decode `(clientWallMs, clientCounter)` from `op.hlc`.
  - Compute `maxAllowedMs = serverNowMs + 5000` (5-second forward tolerance).
  - If `clientWallMs > maxAllowedMs`: clamp `effectiveWallMs = maxAllowedMs` and `effectiveCounter = 0` (preventing future-clock LWW hijacking).
  - If `clientWallMs < serverNowMs - 30 days`: reject with `422 CLOCK_TOO_STALE`.
- **Deterministic tie-breaker**:
  - Server constructs `effectiveActorId = userID.String() + ":" + validatedClientUUID` from the authenticated session and validated UUID `clientId`. Never trust a user ID sent in the request body.
  - Field update wins strictly when:
    $$( \text{incomingHlc}, \text{effectiveActorId} ) > ( \text{storedHlc}, \text{storedActorId} )$$

### 5.2 Conflict Semantics by Entity Type

| Entity / Relation | Conflict Model | Details & Edge Cases |
| --- | --- | --- |
| `lists` | Per-field HLC LWW + Delete-Wins Tombstone | Independent LWW pairs for `placement`, `title`, `color`. Fractional position rebalance (`gap < 0.0001`) resets active list gaps to `65536 * (i + 1)` **without** bumping `placement_hlc` and emits `LIST_REBALANCED`. |
| `cards` | Per-field HLC LWW + Delete-Wins Tombstone | Independent LWW pairs for `placement` (`list_id` + `position`), `title`, `description`, `due_date` (`due_date` + `is_due_completed`). Concurrent rename + move merge cleanly. Moving into a soft-deleted list loses (`won: false`) so cards never become orphaned. |
| `labels` | Per-field HLC LWW + Delete-Wins Tombstone | Independent `placement` and `meta` (`name`, `color`) LWW pairs. |
| `card_labels` | **LWW-Element-Set** | Row `(card_id, label_id)` carries `(updated_hlc, updated_actor_id, deleted_at)`. `CARD_LABEL_ATTACHED` clears `deleted_at`; `CARD_LABEL_DETACHED` sets `deleted_at = now()`—only when incoming `(hlc, actorId)` beats stored `(updated_hlc, updated_actor_id)`. Re-attaching a detached label works cleanly with a newer HLC. |
| `card_assignees` | **LWW-Element-Set** | Same as `card_labels`, plus server verifies target `assigneeUserId` has effective access to `boardId` before accepting `CARD_ASSIGNEE_ADDED`. |
| `task_lists` | Per-field HLC LWW + Delete-Wins Tombstone | Independent `placement` and `name` LWW pairs; requires parent card not soft-deleted. |
| `tasks` | Per-field HLC LWW + Delete-Wins Tombstone | Independent `placement`, `name`, `completed`, and `assignee` LWW pairs; requires parent `task_list` and `card` not soft-deleted. |
| `comments` | Append-Only Create + Author-Only LWW Edit + Delete-Wins Tombstone | Client generates UUID `commentId`; offline comments append cleanly. `COMMENT_UPDATED` enforces `author_user_id == callerUserID` and compares `body_hlc`. `COMMENT_DELETED` allowed for author or effective board `owner`. |

### 5.3 Transactional `ApplyOp` Execution & Deadlock Avoidance

Every `POST /api/boards/{boardId}/ops` executes inside a single PostgreSQL transaction:

1. **Authenticate & Authorize**: Session middleware authenticates the user; run the hierarchical RBAC check for `(boardId, userId)` inside the tx. Reject with `403` if insufficient role.
2. **Validate & Normalize**: Validate op payload schema, field lengths, UUIDs, clamp HLC, and derive `effectiveActorId`.
3. **Idempotency Guard**:
   ```sql
   INSERT INTO processed_ops (board_id, op_id, actor_user_id)
   VALUES ($1, $2, $3)
   ON CONFLICT (board_id, op_id) DO NOTHING;
   ```
   If `RowsAffected() == 0`, return `200 OK` `{ "alreadyProcessed": true, "serverTimeMs": ... }`.
4. **Lock Target Row(s) in Canonical Order** (`FOR UPDATE`):
   - Verify parent exists and `deleted_at IS NULL` (e.g., list for `CARD_MOVED`/`CARD_CREATED`).
   - Lock target entity row, evaluate delete-wins tombstone and per-field HLC LWW.
   - If the op loses LWW (or targets a deleted entity/parent): commit the `processed_ops` record (so retries don't repeat stale work) and return `200 OK`:
     ```json
     {
       "won": false,
       "reason": "LWW_STALE",
       "currentEntity": { "...authoritative row..." },
       "serverTimeMs": 1798385325120
     }
     ```
5. **Apply Mutation (+ Optional Rebalance)**:
   - Update only winning fields and their `*_hlc` / `*_actor_id` columns.
   - If a positional op causes adjacent gap `< 0.0001`, lock sibling active rows ordered by `(position, id)`, recompute `65536 * (i + 1)` without modifying `placement_hlc`, and stage a `*_REBALANCED` event.
6. **Allocate Contiguous Per-Board `seq` LAST** (minimizes contention on the `boards` row lock):
   ```sql
   UPDATE boards
   SET last_seq = last_seq + $2, updated_at = now()
   WHERE id = $1 AND deleted_at IS NULL
   RETURNING last_seq;
   ```
   (where `$2` is `1`, or `2` when a rebalance event is also emitted).
7. **Append `board_events` + Generate `notifications` (when applicable)**:
   - Insert event row(s) with allocated `seq`.
   - For `CARD_ASSIGNEE_ADDED`, `COMMENT_CREATED`, and `@mentions`, insert `notifications` rows for target board members (excluding the actor) inside the same transaction.
8. **Send Wake-Up `pg_notify` & Commit**:
   - `SELECT pg_notify('board_events', json_build_object('boardId', $1, 'seq', $2)::text)`
   - If notifications were created: `SELECT pg_notify('user_events', ...)`
   - Commit transaction and return `200 OK` `{ "won": true, "events": [...], "serverTimeMs": ... }`.

### 5.4 Event Retention, Watermark & `410 Gone` Resync

- A background Go goroutine runs hourly (guarded by `pg_try_advisory_lock`):
  1. Deletes `processed_ops` where `created_at < now() - interval '48 hours'`.
  2. For each board with `board_events` older than 30 days:
     - Computes `newMinSeq = MAX(seq)` of expired events (strictly `<= boards.last_seq`).
     - In one tx: updates `boards.min_seq = GREATEST(min_seq, newMinSeq)` and deletes `board_events WHERE board_id = $1 AND seq <= newMinSeq`.
  3. Hard-deletes tombstoned rows (`deleted_at < now() - interval '30 days'`) across `comments`, `tasks`, `task_lists`, `card_labels`, `card_assignees`, `labels`, `cards`, and `lists` (safe because no client can catch up past `min_seq` without taking a fresh snapshot).
  4. Prunes expired `user_sessions` and `auth_tokens`.
- When a reconnecting client calls `GET /api/boards/{boardId}/events?since={clientSeq}`:
  - If `clientSeq < board.min_seq`: respond `410 Gone`:
    ```json
    { "code": "SYNC_HISTORY_EXPIRED", "minSeq": 4200, "lastSeq": 5100 }
    ```
  - Client handles `410 Gone` by fetching `GET /api/boards/{boardId}/snapshot`, replacing `serverState` in IndexedDB, keeping any still-pending local `outbox` ops, and resuming `flushOutbox()` (the server's LWW + tombstones safely resolve any aged offline edits).

---

## 6. API & Multiplexed WebSocket Contract

### 6.1 Online REST Endpoints

| Group | Method & Path | Purpose |
| --- | --- | --- |
| **Auth** | `GET /api/auth/status` | Returns `{ initialized, allowOpenSignup, currentUser? }` |
| | `POST /api/auth/setup` | One-time first-admin bootstrap (only when 0 users exist) |
| | `POST /api/auth/login` | Email + password login; sets `__Host-kanban_session` cookie |
| | `POST /api/auth/logout` | Revokes current session, clears cookie, drops WS |
| | `POST /api/auth/register` | Redeems single-use invite token (or open signup if enabled) |
| | `POST /api/auth/password-reset/confirm` | Redeems single-use reset token, revokes all old sessions |
| **Admin** | `POST /api/admin/invites` | Creates single-use invite link (admin only) |
| | `POST /api/admin/users/{userId}/reset-link` | Generates single-use password reset link (admin only) |
| | `PATCH /api/admin/users/{userId}` | Deactivate/reactivate user (revokes sessions + WS on deactivate) |
| **User** | `GET /api/me`, `PATCH /api/me/preferences` | Current profile & preferences |
| **Projects** | `GET/POST /api/projects`, `PATCH/DELETE /api/projects/{projectId}` | Project CRUD |
| | `GET/POST/PATCH/DELETE /api/projects/{projectId}/members` | Project RBAC management |
| **Boards** | `GET /api/projects/{projectId}/boards`, `POST /api/projects/{projectId}/boards` | List/create boards |
| | `PATCH/DELETE /api/boards/{boardId}` | Board settings/soft-delete |
| | `GET/POST/PATCH/DELETE /api/boards/{boardId}/members` | Board RBAC management (emits revocation control events) |
| **Notifications** | `GET /api/notifications?cursor=...` | Paginated inbox |
| | `POST /api/notifications/mark-read` | Mark one or all notifications read |

### 6.2 Board Sync Endpoints

- **`GET /api/boards/{boardId}/snapshot`**
  - Returns `lastSeq`, `minSeq`, `serverTimeMs`, caller's `effectiveRole` + `canComment`, and active entities (`lists`, `cards`, `labels`, `cardLabels`, `cardAssignees`, `taskLists`, `tasks`, `comments`, plus `members` display info for assignee avatars/names).
- **`POST /api/boards/{boardId}/ops`**
  - Processes one idempotent operation (sequential FIFO per board).
  - Request envelope:
    ```json
    {
      "opId": "0194f...",
      "clientId": "c8d1...",
      "type": "CARD_MOVED",
      "hlc": "1798385325000:00001",
      "payload": {
        "cardId": "...",
        "listId": "...",
        "position": 98304
      }
    }
    ```
  - Responses:
    - `200 OK` `{ won: true, events: [...], serverTimeMs }`
    - `200 OK` `{ won: false, reason: "LWW_STALE" | "ENTITY_DELETED" | "PARENT_DELETED", currentEntity, serverTimeMs }`
    - `200 OK` `{ alreadyProcessed: true, serverTimeMs }`
    - `401 Unauthorized` (session expired/revoked)
    - `403 Forbidden` (RBAC revoked or viewer attempted write — non-retryable, drop from outbox)
    - `400 / 422` (validation failure — non-retryable, drop from outbox and surface error)
    - `429 / 5xx` / network error (retryable with exponential backoff; keep in outbox)
- **`GET /api/boards/{boardId}/events?since={seq}&limit=500`**
  - Returns `{ events: [...], hasMore: bool, lastSeq, serverTimeMs }` ordered by `seq ASC`, or `410 Gone` if `since < min_seq`.

### 6.3 Multiplexed WebSocket Protocol (`GET /ws`)

Authenticated on HTTP upgrade via session cookie + strict `Origin` check.

**Client -> Server frames:**
```json
{ "type": "SUBSCRIBE_BOARD", "boardId": "uuid", "sinceSeq": 42 }
{ "type": "UNSUBSCRIBE_BOARD", "boardId": "uuid" }
```

**Server -> Client frames:**
```json
{ "type": "SUBSCRIBED", "boardId": "uuid", "lastSeq": 45, "minSeq": 0 }
{ "type": "BOARD_EVENT", "boardId": "uuid", "event": { "seq": 46, "type": "...", "payload": {} } }
{ "type": "BOARD_ACCESS_REVOKED", "boardId": "uuid" }
{ "type": "BOARD_ROLE_CHANGED", "boardId": "uuid", "role": "viewer", "canComment": false }
{ "type": "NOTIFICATION", "notification": { "id": "...", "type": "card_assigned", "..." : "..." } }
{ "type": "ERROR", "code": "FORBIDDEN" | "RATE_LIMITED", "boardId": "uuid" }
```

- On `SUBSCRIBED`, if `lastSeq > client.lastSeq`, the client triggers `GET /api/boards/{boardId}/events?since={client.lastSeq}` to catch up cleanly.
- On `BOARD_EVENT`, if `event.seq <= localLastSeq` ignore; if `event.seq === localLastSeq + 1` apply directly; if `event.seq > localLastSeq + 1` trigger `catchUpEvents(boardId)`.

---

## 7. Frontend Sync Engine (IndexedDB + Leader Election)

### 7.1 IndexedDB Schema (`kanban_sync_{userId}`)

Isolating storage per `userId` ensures two users sharing a browser never mix cached board snapshots or outboxes.

| Object Store | Key Path | Contents |
| --- | --- | --- |
| `meta` | `key` | `clientId` (UUID), `hlc` (`{ wallMs, counter }`), `serverTimeOffsetMs` |
| `board_snapshots` | `boardId` | `{ boardId, lastSeq, minSeq, effectiveRole, canComment, entities: { lists, cards, labels, cardLabels, cardAssignees, taskLists, tasks, comments }, updatedAt }` |
| `outbox` | `seq` (autoIncrement) | `{ seq, boardId, opId, clientId, type, hlc, payload, createdAt, retryCount }` (indexed by `boardId` and `opId`) |

### 7.2 Multi-Tab Leader Election & Flicker-Free Projection

1. **Leader Election**:
   - Each tab requests `navigator.locks.request("kanban-leader-" + userId, () => new Promise(() => {}))`.
   - The tab holding the lock becomes the **Leader**: it opens the single multiplexed `GET /ws` connection, subscribes to whichever boards are active across open tabs (tracked via `BroadcastChannel` heartbeats), and runs the single-flight FIFO `flushOutbox(boardId)`.
   - If the leader tab closes or crashes, the browser releases the Web Lock immediately and another open tab promotes itself to Leader automatically.
2. **Pure Derived State**:
   - Every tab renders `deriveVisibleBoard(serverSnapshot, boardOutbox)` purely in memory.
   - When a follower tab makes an edit (e.g., drags a card), it writes the op to IndexedDB `outbox` and sends `{ type: "OUTBOX_ENQUEUED", boardId }` over `BroadcastChannel`. Both tabs re-derive instantly (0 ms optimistic UI), and the Leader flushes the op over HTTP.
3. **Atomic Flicker-Free Outbox Commit**:
   - When `POST /ops` returns `{ won: true, events }`:
     - If `events[0].seq > serverSnapshot.lastSeq + 1`, the Leader completes `catchUpEvents(boardId)` **before** deleting the op from `outbox`.
     - Then, in **one atomic IndexedDB `readwrite` transaction**, it writes the updated `board_snapshots` (advanced through `events[last].seq`) AND deletes the acknowledged `opId` from `outbox`, then broadcasts `{ type: "SYNC_COMMITTED", boardId }`. The UI never snaps back to stale state.
   - When `POST /ops` returns `{ won: false, currentEntity }`:
     - In one atomic IDB transaction, reconcile `currentEntity` into `board_snapshots`, delete the losing op from `outbox`, and show a subtle non-blocking toast (`"Updated from newer change"`).

### 7.3 Logout & Offline Session-Expiry Safety

- **Explicit Logout**: `POST /api/auth/logout` -> close WS -> broadcast `{ type: "LOGOUT" }` to all tabs -> delete `kanban_sync_{userId}` via `indexedDB.deleteDatabase` -> clear React state and redirect to `/login`.
- **Session Expiry (`401`) While Outbox Has Unsynced Ops**:
  - Do **not** silently destroy unsynced offline work on an unexpected `401`.
  - Pause `flushOutbox()` and show an inline **Re-authenticate to Sync (N pending changes)** modal.
  - If the **same `userId`** signs back in, resume flushing the preserved outbox immediately.
  - If a **different `userId`** signs in (or the user clicks *Discard unsynced changes & sign out*), immediately delete `kanban_sync_{previousUserId}` before loading the new session.

---

## 8. Backend Package Structure (Clean, Idiomatic Go)

Standard `net/http`, `pgx/v5/pgxpool`, `coder/websocket`, and zero heavy frameworks:

```text
server/
├── cmd/server/main.go          # Wiring, flags/env, bootstrap-admin CLI, graceful shutdown
├── migrations/                 # Versioned SQL migrations (embedded via //go:embed, run with goose)
├── internal/
│   ├── config/                 # Typed env config (DATABASE_URL, APP_ORIGIN, ALLOW_OPEN_SIGNUP, ...)
│   ├── crypto/                 # Argon2id hashing, SHA-256 token helpers, CSPRNG
│   ├── hlc/                    # Packed 64-bit HLC parse/format/clamp/compare
│   ├── model/                  # Domain structs, wire DTOs, op/event constants
│   ├── db/                     # pgxpool setup, transaction helper, migrations runner
│   ├── auth/                   # Session middleware, CSRF/Origin middleware, RBAC resolver, onboarding
│   ├── projects/               # Projects, boards, and membership REST services
│   ├── sync/                   # Transactional ApplyOp, per-entity LWW handlers, rebalance, catch-up
│   ├── notifications/          # Notification query/mark-read + creation helpers
│   ├── realtime/               # Multiplexed Hub, PG LISTEN wake-up listener, control revocation
│   ├── gc/                     # Hourly retention & tombstone pruning worker
│   └── api/                    # HTTP routing, rate limiting, structured JSON errors, SPA handler
```

---

## 9. Observability, Backups & Operations (Single-Node)

- **Structured Logging**: Go `log/slog` JSON logs with `requestId`, `userId` (never email/passwords/cookies/tokens), `boardId`, `opType`, and latency.
- **Health Checks**:
  - `GET /healthz` (process alive)
  - `GET /readyz` (Postgres `SELECT 1` + PG `LISTEN` listener healthy)
- **Metrics** (internal loopback port `127.0.0.1:9090/metrics`):
  - Active WS connections & board subscriptions
  - `/ops` outcomes (`won`, `lww_stale`, `already_processed`, `forbidden`, `error`)
  - Rebalance counts, HLC clock-skew clamp counts, and GC pruned row counts
- **Database Safety**:
  - Dedicated non-superuser PostgreSQL app role (`GRANT SELECT, INSERT, UPDATE, DELETE` only; migrations run under owner role or controlled startup step).
  - Automated daily `pg_dump --format=custom` (or WAL archiving / `pgBackRest`) documented in ops runbook.

---

## 10. Phased Implementation Roadmap

| Phase | Milestone | Core Deliverables & Verification |
| --- | --- | --- |
| **Phase 1** | **Infrastructure, Migrations & HLC** | `docker-compose.yml` (`postgres:18-alpine`, Podman/Docker compatible), Go module & `cmd/server` skeleton, embedded `goose` SQL migrations matching [schema.dbml](./schema.dbml), and `internal/hlc` (packed 64-bit + skew clamping) with unit tests. |
| **Phase 2** | **Auth, Onboarding & Security Middleware** | Argon2id hashing, opaque `user_sessions` cookies (`__Host-`), `auth_tokens` invites/resets, `bootstrap-admin` CLI + one-time `/api/auth/setup`, CSRF/Origin middleware, security headers, rate limiters, and integration tests for timing-safe login & session revocation. |
| **Phase 3** | **Projects, Boards & Hierarchical RBAC** | Projects & boards CRUD, `project_members` & `board_members`, single SQL RBAC resolver, control revocation events, and cross-board isolation integration tests. |
| **Phase 4** | **Full-Board Offline Sync Engine** | Transactional `ApplyOp` for all syncable entities (`lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, `comments`), per-board `last_seq`/`min_seq`, `410 Gone` catch-up, wake-up-only `pg_notify`, hourly GC worker, and concurrent race integration tests (`TEST_DATABASE_URL`). |
| **Phase 5** | **Multiplexed WebSocket & Notifications** | Multiplexed `GET /ws` Hub (`SUBSCRIBE_BOARD`/`UNSUBSCRIBE_BOARD`, Ping/Pong, slow-client eviction), PG `LISTEN` wake-up dispatcher, live `BOARD_ACCESS_REVOKED` eviction, and in-app `notifications` API + live WS push. |
| **Phase 6** | **Client IndexedDB + Leader Engine** | Vite + React + TS + Tailwind v4 scaffold (with Vite dev proxy for `/api` and `/ws`), per-user `kanban_sync_{userId}` IndexedDB, Web Locks + `BroadcastChannel` leader election, pure `deriveVisibleBoard` reducer, atomic flicker-free outbox commits, `410 Gone` resync, and logout/401 re-auth cache safety. |
| **Phase 7** | **Production UI & Single-Node Packaging** | Auth/onboarding screens, admin invite/reset UI, project/board switcher, `@dnd-kit` board UI (with insertion drop indicator), card detail modal (sanitized Markdown description, labels, assignees, checklists, comments), notification bell, single-binary embedded SPA + Caddyfile + ops/backup README. |
