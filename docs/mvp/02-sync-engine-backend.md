# Phase 2: Backend Sync Engine & HTTP API

## Goal
Implement transactional mutation processing (idempotency, per-field LWW, delete-wins tombstones, fractional position rebalancing) and expose the REST endpoints with CORS.

## Files to Create
- `server/internal/sync/ops.go`
- `server/internal/sync/ops_test.go`
- `server/internal/api/handler.go`

## Key Details

### 1. Transactional Mutation Engine (`internal/sync/ops.go`)
`ApplyOp(ctx, pool, boardId, req)` runs inside one Postgres transaction:
1. **Idempotency**: `INSERT INTO processed_ops ... ON CONFLICT (op_id) DO NOTHING`. If `RowsAffected() == 0`, return `{ alreadyProcessed: true }`.
2. **Row-locked Mutation (`SELECT ... FOR UPDATE`)**:
   - `CREATE_CARD`: insert with client-generated `cardId` and initial `placement`/`title` timestamps & actor IDs.
   - `MOVE_CARD`: reject if `deleted_at IS NOT NULL`; compare `(placement_updated_at, placement_actor_id) < ($clientTs, $clientId)`. On win, update `list_id`, `position`, and placement metadata.
   - `RENAME_CARD`: reject if `deleted_at IS NOT NULL`; compare `(title_updated_at, title_actor_id) < ($clientTs, $clientId)`. On win, update `title` and title metadata.
   - `DELETE_CARD`: reject if already soft-deleted; otherwise set `deleted_at = clientTimestamp`.
3. **Stale/Lost Edits**: do not overwrite; return `{ won: false, currentCard }`.
4. **Rebalance Check (on `MOVE_CARD` win)**: inspect adjacent gaps in the target list; if any gap `< 0.0001`, reassign `position = 65536 * (i + 1)` without modifying `placement_updated_at` / `placement_actor_id`, append a `LIST_REBALANCED` event, and emit `pg_notify`.
5. **Event Log + Notify**: insert into `board_events RETURNING seq`, call `SELECT pg_notify('board_events', eventJSON)`, commit, and return `{ won: true, event, extraEvents }`.

### 2. Unit Tests (`internal/sync/ops_test.go`)
- Test deterministic LWW tuple comparisons (timestamp ordering + actor tie-breaker).
- Test gap threshold detection (`< 0.0001`) and rebalance position calculation (`65536 * (i + 1)`).

### 3. HTTP API (`internal/api/handler.go`)
Go 1.27 `http.ServeMux` routes with CORS middleware for Vite (`http://localhost:5173`):
- `GET /api/boards/{boardId}` — returns `lists`, non-deleted `cards`, and current `lastSeq`.
- `POST /api/boards/{boardId}/ops` — delegates to `ApplyOp`.
- `GET /api/boards/{boardId}/events?since={seq}` — returns missed `board_events` in `seq` order.
- `POST /api/boards/{boardId}/reset` — delegates to `db.ResetBoard`.

## Phase Verification
- `go test ./...` passes in `server/`.
