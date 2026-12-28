# Production Implementation Plan Index (Phases 1–7)

This directory breaks the greenfield production build of **Donezo Kanban** into 7 sequential, verifiable phases strictly matching Section 10 of [production-architecture.md](../production-architecture.md) and [schema.dbml](../schema.dbml), incorporating every hardening lesson from [mvp/retrospective.md](../mvp/retrospective.md).

## Execution Protocol

- Execute phases strictly in order (`Phase 1` -> `Phase 7`).
- Pause at the end of each phase with full verification results (`go vet`, `go build`, unit tests, `TEST_DATABASE_URL` Postgres integration tests, and frontend `npm run build` + Vitest suites where applicable) before moving to the next phase.

## Phase Roadmap

| Phase | Plan Document | Milestone | Key Outputs |
| :---: | --- | --- | --- |
| **1** | [01-infrastructure-migrations-hlc.md](./01-infrastructure-migrations-hlc.md) | Infrastructure, Migrations & HLC | `docker-compose.yml` (`postgres:18-alpine`), `server/` module & config, embedded `goose` SQL migrations matching `schema.dbml`, `internal/hlc`, `cmd/server` skeleton, health endpoints. |
| **2** | [02-auth-onboarding-security.md](./02-auth-onboarding-security.md) | Auth, Onboarding & Security Middleware | Argon2id + timing-safe login, opaque SHA-256 `user_sessions` cookies (`__Host-`), `auth_tokens` invites/resets, `bootstrap-admin` CLI + `/api/auth/setup`, CSRF/Origin middleware, headers, rate limiters. |
| **3** | [03-projects-boards-rbac.md](./03-projects-boards-rbac.md) | Projects, Boards & Hierarchical RBAC | Projects & boards CRUD, `project_members` & `board_members`, single-query effective role resolver, `control_events` revocation notices, cross-board isolation tests. |
| **4** | [04-offline-sync-engine.md](./04-offline-sync-engine.md) | Full-Board Offline Sync Engine | Transactional `ApplyOp` for all 8 syncable entity/relation types, per-board `last_seq`/`min_seq`, fractional rebalance, `410 Gone` catch-up, wake-up-only `pg_notify`, hourly GC worker. |
| **5** | [05-websocket-and-notifications.md](./05-websocket-and-notifications.md) | Multiplexed WebSocket & Notifications | `GET /ws` multiplexed Hub (`SUBSCRIBE_BOARD`/`UNSUBSCRIBE_BOARD`, Ping/Pong, slow-client eviction), dedicated PG `LISTEN` dispatcher, live revocation eviction, `/api/notifications` + live push, metrics & `/readyz`. |
| **6** | [06-client-indexeddb-leader-engine.md](./06-client-indexeddb-leader-engine.md) | Client IndexedDB + Leader Engine | Vite + React + TS + Tailwind v4 scaffold with same-origin dev proxy, `kanban_sync_{userId}` IndexedDB, Web Locks + `BroadcastChannel` leader election, client HLC, pure `deriveVisibleBoard`, atomic flicker-free outbox commit, `410 Gone` resync, logout/`401` re-auth safety. |
| **7** | [07-production-ui-and-packaging.md](./07-production-ui-and-packaging.md) | Production UI & Single-Node Packaging | Auth/onboarding/admin UI, project & board switcher, `@dnd-kit` board with drop insertion indicator, card detail modal (sanitized Markdown, labels, assignees, checklists, comments), notifications bell, embedded SPA single binary, `Caddyfile`, ops/backup runbook. |

## Non-Negotiable Cross-Phase Invariants

1. **Zero external brokers**: PostgreSQL 18 + wake-up-only `pg_notify` (`< 100` bytes) only.
2. **Database-enforced isolation**: All board-owned child tables enforce composite `(entity_id, board_id)` foreign keys; `users.is_admin` never bypasses private board RBAC.
3. **Timing-safe, cookie-first auth**: Argon2id OWASP baseline (`64 MiB`, `t=3`, `p=2`), dummy verification on unknown email, SHA-256 hashed opaque cookies (`__Host-` in HTTPS), layered CSRF (`Sec-Fetch-Site` + `Origin` + `X-CSRF-Protection: 1`), strict WS `Origin` check.
4. **Deterministic offline convergence**: Packed 64-bit HLC (`"<wallMs>:<counter>"` wire strings), server skew clamping (`<= serverNow + 5s`, reject `< serverNow - 30d`), server-derived `actor_id = "<userId>:<clientId>"`, per-field LWW, LWW-Element-Set relations, delete-wins tombstones, contiguous per-board `boards.last_seq` incremented last in tx.
5. **Flicker-free, leak-free client storage**: Per-user IndexedDB (`kanban_sync_{userId}`), single leader WS/outbox flusher via Web Locks, atomic IDB commit (outbox op removed only after `serverState` catches up past `event.seq`), explicit logout DB wipe, `401` pause-and-reauth modal when outbox is non-empty.
6. **Observability & testing**: Structured `log/slog` JSON logs (never logging PII/secrets), `go vet ./...`, `go build ./...`, unit tests, and real PostgreSQL integration tests guarded by `TEST_DATABASE_URL` at every backend phase.
