# Initial Prompt (For Starting the New Project)

Copy the prompt below into a new repository after placing `production-architecture.md` and `schema.dbml` inside `docs/`.

---

```markdown
Build a production-grade, self-hosted, multi-user, offline-first Kanban web application from scratch based strictly on the architecture specification in `docs/production-architecture.md` and the database schema in `docs/schema.dbml`.

## First Step
1. Read `docs/production-architecture.md` and `docs/schema.dbml` completely before writing any code.
2. Break the build into sequential phase plans matching Section 10 (Phases 1–7) of `docs/production-architecture.md`, and execute **Phase 1** first. Pause at the end of each phase with verification results before proceeding to the next phase (unless I tell you to continue).

## Tech Stack & Engineering Principles
- **Database**: PostgreSQL 18 (`postgres:18-alpine`) via `docker-compose.yml` (compatible with both Docker and Podman), managed with embedded versioned SQL migrations (`goose`).
- **Backend (`server/`)**: Idiomatic Go (standard `net/http` router, `github.com/jackc/pgx/v5/pgxpool`, `github.com/coder/websocket`, `golang.org/x/crypto/argon2`, `log/slog`). Keep the code clean, modular, well-commented, and free of heavy web frameworks or ORMs.
- **Frontend (`client/`)**: Vite + React + TypeScript + Tailwind CSS v4 (`@tailwindcss/vite`) + `@dnd-kit/core` & `@dnd-kit/sortable`, using native browser IndexedDB, Web Locks API, and `BroadcastChannel`. Configure Vite `server.proxy` for `/api` and `/ws` so local dev is same-origin.
- **Deployment Target**: Single Go binary serving the embedded Vite SPA + API/WS behind a TLS reverse proxy (Caddy/Nginx), with PostgreSQL `LISTEN/NOTIFY` wake-ups (no Redis/NATS in v1).

## Non-Negotiable Security & Sync Invariants
1. **Authentication & Sessions**:
   - Email/password only (Argon2id OWASP baseline, timing-safe dummy verification on unknown email, generic login errors).
   - Opaque 32-byte CSPRNG session tokens stored as SHA-256 hashes in `user_sessions`, delivered via `HttpOnly; SameSite=Lax; Path=/` cookies (`__Host-kanban_session` + `Secure` when HTTPS).
   - Admin-bootstrapped & invite-only onboarding (`ALLOW_OPEN_SIGNUP=false` default) using single-use SHA-256 hashed tokens in `auth_tokens` (no mandatory SMTP).
   - Layered CSRF protection (`Sec-Fetch-Site` + strict `Origin` match + custom header on mutations) and strict `Origin` verification on `GET /ws`.
2. **Hierarchical RBAC & Live Revocation**:
   - Resolve effective board role via the single SQL query (`project_members` `owner`/`admin` inherit board `owner`; regular project members require explicit `board_members` rows; `users.is_admin` does NOT bypass private board RBAC).
   - Enforce composite board-scoped foreign keys at the database layer so cross-board entity tampering is impossible.
   - Membership removal, role downgrade, user deactivation, and session revocation immediately push `control_events` to evict active WS subscriptions/connections and reject stale queued offline ops with `403`.
3. **Offline-First Sync Engine**:
   - Client-generated UUID PKs for all offline-creatable board entities (`lists`, `cards`, `labels`, `task_lists`, `tasks`, `comments`).
   - Packed 64-bit HLC (`(wallMs << 16) | counter`, encoded as `"<wallMs>:<counter>"` strings in JSON to avoid JS 53-bit float precision loss) with server-side future-skew clamping (`<= serverNow + 5s`) and server-derived `actor_id = "<userId>:<clientId>"`.
   - Per-field LWW on scalar fields, LWW-Element-Set semantics on `card_labels` and `card_assignees`, delete-wins tombstones, fractional positioning (`GAP = 65536`, rebalance `< 0.0001` without bumping `placement_hlc`), and board-scoped `processed_ops(board_id, op_id)` idempotency.
   - Contiguous per-board `boards.last_seq` incremented last inside each mutation tx to minimize row-lock contention, plus wake-up-only `pg_notify('board_events', '{"boardId":"...","seq":...}')`.
   - 30-day event & tombstone retention with `boards.min_seq` watermark (`410 Gone` -> full snapshot resync + outbox replay) and 48h `processed_ops` TTL via hourly GC worker.
4. **Multiplexed WebSocket & Client Storage**:
   - Single multiplexed `GET /ws` per leader tab (`SUBSCRIBE_BOARD`/`UNSUBSCRIBE_BOARD`, Ping/Pong heartbeat, slow-client eviction, live notifications).
   - Per-user IndexedDB (`kanban_sync_{userId}`) + Web Locks / `BroadcastChannel` leader election, pure derived board state, atomic flicker-free outbox commit (never drop an op before `serverState` catches up past `event.seq`), explicit logout DB wipe, and safe `401` pause-and-reauth when unsynced outbox ops exist.

## Verification Standard (Every Phase)
- Run `go vet ./...`, `go build ./...`, and unit tests.
- Write real PostgreSQL integration tests (guarded by `TEST_DATABASE_URL`) covering transactions, concurrent row-lock races, RBAC isolation, idempotency, LWW/HLC skew clamping, rebalances, `410 Gone` resync, and live WS revocation.
- For frontend phases, verify `npm run build` (`tsc -b && vite build`) and unit tests for the HLC, fractional position, and pure board sync reducer.
```
