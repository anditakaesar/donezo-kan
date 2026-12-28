# Phase 1: Infrastructure, Models & Database Schema

## Goal
Stand up PostgreSQL 18 via Compose (Podman/Docker compatible), initialize the Go 1.27 backend module, and implement automatic schema initialization, idempotent seeding, and board reset.

## Files to Create
- `docker-compose.yml`
- `server/go.mod`
- `server/internal/model/model.go`
- `server/internal/db/db.go`

## Key Details

### 1. `docker-compose.yml`
- Image: `postgres:18-alpine`, port `5432:5432`.
- Dev credentials: `POSTGRES_USER=kanban`, `POSTGRES_PASSWORD=kanban`, `POSTGRES_DB=kanban`.
- Persistent volume mounted at `/var/lib/postgresql` (PostgreSQL 18 standard mount path).
- Healthcheck: `pg_isready -U kanban -d kanban`.

### 2. `server/go.mod`
- Module `mvp-kanban/server`, Go `1.27`.
- Dependencies: `github.com/jackc/pgx/v5` and `github.com/coder/websocket`.

### 3. `server/internal/model/model.go`
- JSON-tagged structs for:
  - `List` (`id`, `boardId`, `title`, `position`, `updatedAt`)
  - `Card` (`id`, `boardId`, `listId`, `title`, `position`, `placementUpdatedAt`, `placementActorId`, `titleUpdatedAt`, `titleActorId`, `deletedAt`)
  - `BoardSnapshot` (`boardId`, `lists`, `cards`, `lastSeq`)
  - `BoardEvent` (`seq`, `boardId`, `type`, `payload`, `actorId`, `createdAt`)
  - `OpRequest` / `OpResponse` (`alreadyProcessed`, `won`, `event`, `extraEvents`, `currentCard`)

### 4. `server/internal/db/db.go`
- `InitSchema(ctx, pool)`: creates `lists`, `cards`, `processed_ops`, and `board_events` tables plus lookup indexes (`lists(board_id)`, `cards(board_id, list_id)`, `board_events(board_id, seq)`).
- `SeedDemoBoardIfEmpty(ctx, pool)`: idempotently seeds `demo-board` with 3 lists (`Todo`, `In Progress`, `Done`) and 5 starter cards spaced by `65536`.
- `ResetBoard(ctx, pool, boardId, actorId)`: single transaction that deletes `cards`/`lists` for `boardId`, clears `processed_ops`, re-seeds starter data, appends a lightweight `BOARD_RESET` event (keeping `board_events.seq` monotonic), and calls `pg_notify('board_events', ...)`.

## Phase Verification
- `podman compose up -d` (or `docker compose up -d`) starts `postgres:18-alpine` and passes healthcheck.
- `go vet ./...` passes in `server/`.
