# Phase 1: Infrastructure, Migrations & HLC

## Goal

Stand up the PostgreSQL 18 development/test environment, initialize the Go backend module and typed configuration, implement embedded `goose` SQL migrations matching [schema.dbml](../schema.dbml) 1:1 (including composite board-scoped foreign keys), implement the packed 64-bit Hybrid Logical Clock (`internal/hlc`) with server-side skew clamping, and wire a runnable `cmd/server` skeleton with `/healthz` and `/readyz`.

## Deliverables & Files to Create

- `docker-compose.yml` — PostgreSQL 18 (`postgres:18-alpine`), compatible with both Docker and Podman.
- `.env.example` — Documented environment variables (`DATABASE_URL`, `TEST_DATABASE_URL`, `APP_ORIGIN`, `LISTEN_ADDR`, `METRICS_ADDR`, `ALLOW_OPEN_SIGNUP`, `SECURE_COOKIES`, etc.).
- `.gitignore` — Go binaries, Vite `dist/`, `node_modules/`, `.env`, coverage artifacts.
- `server/go.mod` & `server/go.sum` — Go module (`donezo-kanban/server`) with `pgx/v5`, `pressly/goose/v3`, `google/uuid`, `coder/websocket`, `golang.org/x/crypto`.
- `server/migrations/00001_initial_schema.sql` — Full Goose Up/Down SQL migration reproducing all 5 enums, 19 tables, indexes, and composite board-scoped foreign keys from `docs/schema.dbml`.
- `server/migrations/embed.go` — `//go:embed *.sql` filesystem export.
- `server/internal/config/config.go` — Typed env config loader with validation and safe defaults (`ALLOW_OPEN_SIGNUP=false`, `METRICS_ADDR=127.0.0.1:9090`).
- `server/internal/db/db.go` — `pgxpool.Pool` initialization, transaction helper (`WithTx`), `Migrate(ctx, pool)` runner using embedded `goose` + `stdlib.OpenDBFromPool`, and `Ping`.
- `server/internal/db/db_integration_test.go` — Real PostgreSQL integration tests (`TEST_DATABASE_URL`) verifying migrations Up/Down idempotency and database-level composite FK enforcement.
- `server/internal/hlc/hlc.go` — Packed 64-bit HLC (`(wallMs << 16) | counter`), canonical wire string parse/format (`"<wallMs>:<counter>"`), server skew clamping (`<= serverNow + 5s`), staleness rejection (`< serverNow - 30d`), and deterministic `(hlc, actorId)` comparison.
- `server/internal/hlc/hlc_test.go` — Exhaustive unit tests covering bit packing, boundary values, parsing/validation errors, skew clamping, stale rejection, and tie-breaking.
- `server/internal/model/model.go` — Core domain structs, enum constants (`ProjectRole`, `BoardRole`, `AuthTokenType`, `NotificationType`, `BoardEventType`), and shared JSON DTO primitives.
- `server/cmd/server/main.go` — Structured `log/slog` JSON logger, config load, DB connect + auto-migrate (or `migrate` subcommand), minimal HTTP server exposing `GET /healthz` and `GET /readyz`, and graceful `SIGINT`/`SIGTERM` shutdown.

## Key Implementation Details

### 1. `docker-compose.yml` (Docker & Podman Compatible)
- Service `postgres`: image `postgres:18-alpine`, port `5432:5432`, credentials `kanban`/`kanban`, default DB `kanban` (plus optional init script or helper to create `kanban_test` DB for `TEST_DATABASE_URL`).
- Mount named volume at `/var/lib/postgresql` (PostgreSQL 18 standard volume path).
- Healthcheck: `pg_isready -U kanban -d kanban`.

### 2. SQL Migration Fidelity (`00001_initial_schema.sql`)
- All 5 PostgreSQL enums (`auth_token_type`, `project_role`, `board_role`, `notification_type`, `board_event_type`) matching every literal in `docs/schema.dbml`.
- All 19 tables with `timestamptz`, `jsonb`, `double precision`, `bigint`, and `uuid`.
- `uq_users_email_lower` unique index on `(lower(email))`.
- All unique `(id, board_id)` constraints on `lists`, `cards`, `labels`, and `task_lists`.
- All 9 explicit composite/special foreign keys:
  - `cards.(list_id, board_id) -> lists.(id, board_id) ON DELETE CASCADE`
  - `cards.prev_list_id -> lists.id ON DELETE SET NULL`
  - `card_labels.(card_id, board_id) -> cards.(id, board_id) ON DELETE CASCADE`
  - `card_labels.(label_id, board_id) -> labels.(id, board_id) ON DELETE CASCADE`
  - `card_assignees.(card_id, board_id) -> cards.(id, board_id) ON DELETE CASCADE`
  - `task_lists.(card_id, board_id) -> cards.(id, board_id) ON DELETE CASCADE`
  - `tasks.(task_list_id, board_id) -> task_lists.(id, board_id) ON DELETE CASCADE`
  - `tasks.(linked_card_id, board_id) -> cards.(id, board_id) ON DELETE SET NULL (linked_card_id)` *(PostgreSQL 15+ column-list `SET NULL` so `board_id NOT NULL` is preserved when a linked card is deleted)*
  - `comments.(card_id, board_id) -> cards.(id, board_id) ON DELETE CASCADE`
- Check constraints for non-negative `boards.last_seq`, `boards.min_seq`, and `min_seq <= last_seq`.

### 3. Packed 64-bit HLC (`internal/hlc`)
- Bit layout: `packed = (wallMs << 16) | counter`, where `wallMs` fits in 47 positive signed bits (`0 <= wallMs <= (1<<47)-1`, valid until year ~6,429) and `counter` in `0..65535`.
- Wire format: `"<wallMs>:<counter>"` (e.g., `"1798385325000:00001"` on format; parse accepts 1–5 digit non-negative counter `<= 65535`, rejects negative/overflow/garbage strings).
- `Clamp(clientHLC, serverNowMs)`:
  - If `clientHLC.WallMs < serverNowMs - 30*24*3600*1000`: return `ErrClockTooStale` (`422 CLOCK_TOO_STALE`).
  - If `clientHLC.WallMs > serverNowMs + 5000`: return clamped `{WallMs: serverNowMs + 5000, Counter: 0}`, `clamped = true`.
  - Otherwise return unchanged, `clamped = false`.
- `Wins(incomingPacked, incomingActor, storedPacked, storedActor) bool`: strictly `(incomingPacked > storedPacked) || (incomingPacked == storedPacked && incomingActor > storedActor)`.

## Verification Checklist

1. `podman compose up -d` (or `docker compose up -d`) brings up healthy `postgres:18-alpine`.
2. `go vet ./...` and `go build ./...` succeed in `server/`.
3. `go test -v ./internal/hlc/...` passes all unit tests (packing, parsing, future clamping, stale rejection, tie-breaking).
4. `TEST_DATABASE_URL=... go test -v ./internal/db/...` passes real PostgreSQL integration tests:
   - Migrations apply cleanly on a fresh database, re-run idempotently, and down/up cleanly.
   - Cross-board FK tampering (e.g., inserting a `card` referencing a `list` from another board, attaching a `label` from another board, or `ON DELETE SET NULL (linked_card_id)` on `tasks`) is rejected/handled accurately by PostgreSQL.
5. Starting `cmd/server` responds `200 OK` on `GET /healthz` and `GET /readyz` with structured JSON logs.
