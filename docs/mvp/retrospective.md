# Implementation Retrospective & Refactor Notes

Concrete improvements to consider if rebuilding or hardening `mvp-kanban`, ranked by impact.

## 1. Send only a wake-up signal over `pg_notify`, not full event JSON

Right now [ops.go](../server/internal/sync/ops.go) and [db.go](../server/internal/db/db.go) serialize the entire `BoardEvent` into `pg_notify('board_events', ...)`. PostgreSQL caps `pg_notify` payloads at **8,000 bytes** — a single `LIST_REBALANCED` event with ~150+ cards would abort the entire `MOVE_CARD` transaction.

- **Change**: Send only `{ boardId, seq }` (or just `boardId`) through `pg_notify`, and let [listener.go](../server/internal/realtime/listener.go) query committed rows from `board_events` by `seq` before broadcasting. This removes the 8 KB limit and naturally batches bursts.

## 2. Avoid the brief UI flicker on gap catch-up in `flushOutbox()`

In [useSyncEngine.ts](../client/src/sync/useSyncEngine.ts), `flushOutbox()` removes the acknowledged op from `outbox` *before* `await applyOrderedOrCatchUp(confirmedEvents)` finishes. If `event.seq > lastSeq + 1`, the client triggers `GET /events?since=` — during that round-trip, the card briefly snaps back to stale `serverState` before jumping forward again.

- **Change**: Remove the op from `outbox` only *after* `serverState` has advanced through `event.seq` (or keep a small `pendingAck` list in the projection until catch-up resolves).

## 3. Eliminate the double `BOARD_RESET` fetch on the initiating tab

In [useSyncEngine.ts](../client/src/sync/useSyncEngine.ts), `resetBoard()` calls `await handleBoardReset()` directly, and then the WebSocket `BOARD_RESET` broadcast arrives right after. Because `resettingRef` clears in `finally`, the initiating tab can fetch the snapshot and flash the reset notice twice.

- **Change**: Read `ev.seq` from the `POST /reset` response and ignore any `BOARD_RESET` event with `seq <= serverStateRef.current.lastSeq`.

## 4. Use a Vite dev proxy instead of duplicated CORS/Origin lists

`localhost:5173` and `127.0.0.1:5173` are duplicated in [handler.go](../server/internal/api/handler.go) and [hub.go](../server/internal/realtime/hub.go), and the frontend hardcodes `http://localhost:8080`.

- **Change**: Add a `server.proxy` block in [vite.config.ts](../client/vite.config.ts) for `/api` and `/ws` (`ws: true`). The client switches to relative URLs (`/api/...`, same-origin WS), removing CORS and origin allowlist duplication in local dev.

## 5. Prevent `localStorage` leaks from ephemeral `sessionStorage` `clientId`s

Each new browser tab creates a brand-new `clientId` in `sessionStorage`, then stores `serverState:${clientId}` and `outbox:${clientId}` in `localStorage` ([identity.ts](../client/src/sync/identity.ts)). Closing a tab clears `sessionStorage`, leaving those `localStorage` entries behind indefinitely.

- **Change**: Either stamp entries and prune unused keys older than N days on startup (only when `outbox` is empty), or store `serverState` under one shared key (`serverState:demo-board`) and only namespace `outbox:${clientId}` since every tab converges on the same server state.

## 6. Promote smoke checks to real Postgres integration tests

[ops_test.go](../server/internal/sync/ops_test.go) only covers pure helpers (`LWWWins`, `NeedsRebalance`, `ComputeRebalancedPositions`). Key transactional behaviors — `processed_ops` idempotency, row-lock concurrency, `LIST_REBALANCED` *not* bumping `placement_updated_at`, delete-wins tombstones, and monotonic `seq` across `ResetBoard` — were verified via a one-off script rather than committed `go test` cases.

- **Change**: Add an integration test file guarded by `TEST_DATABASE_URL`, including concurrent goroutines racing on the same card row.

## 7. Smaller Polish Items

- **Hybrid Logical Clock (HLC) or server-side skew clamping**: Relying purely on `Date.now()` allows a device with a clock ahead of others to silently win every LWW conflict.
- **Advisory lock on `ResetBoard`**: Taking `pg_advisory_xact_lock(hashtext(board_id))` in `ResetBoard` and `ApplyOp` prevents an in-flight `MOVE_CARD` from interleaving around a reset. Adding `board_id` to `processed_ops` avoids wiping other boards' idempotency records if expanding past `demo-board`.
- **Drop indicator line in [Board.tsx](../client/src/components/Board.tsx)**: Calculating moves strictly in `onDragEnd` keeps drags clean and avoids outbox spam; adding a thin horizontal insertion bar during `onDragOver` would make intra-column drop targets immediately obvious.
