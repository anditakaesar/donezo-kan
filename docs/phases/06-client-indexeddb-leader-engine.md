# Phase 6: Client IndexedDB + Leader Engine

## Goal

Scaffold the Vite + React + TypeScript + Tailwind CSS v4 frontend with a same-origin dev proxy (`/api` and `/ws`), and build the complete offline-first client sync engine: per-user IndexedDB (`kanban_sync_{userId}`), Web Locks + `BroadcastChannel` multi-tab leader election, BigInt packed 64-bit HLC clock, fractional positioning, pure `deriveVisibleBoard` state projection across all 8 syncable entity types, atomic flicker-free outbox commit, `410 Gone` snapshot resync, explicit logout wipe, and `401` pause-and-reauth safety.

## Deliverables & Files to Create

- `client/` scaffold:
  - `client/package.json` (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `react-markdown`, `lucide-react`, `vitest`, `fake-indexeddb`, `typescript`).
  - `client/vite.config.ts` — Tailwind v4 plugin + `server.proxy` forwarding `/api` and `/ws` (`ws: true`, `changeOrigin: false` so `Origin` matches `APP_ORIGIN`) to `http://127.0.0.1:8080`.
  - `client/tsconfig.json`, `client/index.html`, `client/src/index.css`.
- `client/src/types/` — Strongly typed wire contracts (`auth.ts`, `board.ts`, `sync.ts`, `ws.ts`) mirroring the Go JSON DTOs exactly.
- `client/src/api/client.ts` — Same-origin `fetch` wrapper that always sends `credentials: 'same-origin'`, automatically attaches `X-CSRF-Protection: 1` on `POST`/`PUT`/`PATCH`/`DELETE`, and exposes typed API methods for auth, admin, projects, boards, notifications, and sync (`/snapshot`, `/ops`, `/events`).
- `client/src/sync/hlc.ts` & `hlc.test.ts` — BigInt packed 64-bit HLC (`(BigInt(wallMs) << 16n) | BigInt(counter)`), canonical string parse/format (`"<wallMs>:<counter>"`), local monotonic `tick(serverOffsetMs)`, `observe(remoteHlc, serverTimeMs)` offset tracking, and deterministic `(hlc, actorId)` comparison.
- `client/src/sync/position.ts` & `position.test.ts` — `GAP = 65536`, insert top/bottom/between midpoint calculation, and rebalance-safe sorting (`position ASC, id ASC`).
- `client/src/sync/idb.ts` & `idb.test.ts` — Native IndexedDB wrapper for `kanban_sync_{userId}` (no heavy ORM):
  - Object stores: `meta` (`key`), `board_snapshots` (`boardId`), `outbox` (`seq` autoIncrement, indexes `by_boardId` and `by_opId`).
  - Atomic single-transaction helpers:
    - `enqueueOutboxOp(op)`
    - `commitSyncedOp(boardId, updatedSnapshot, opId)` (one `readwrite` tx updating `board_snapshots` AND deleting `opId` from `outbox`)
    - `commitLostOp(boardId, updatedSnapshot, opId)`
    - `replaceSnapshotKeepOutbox(boardId, freshSnapshot)` (for `410 Gone` resync)
    - `deleteUserDatabase(userId)` (cleanly closes handle and calls `indexedDB.deleteDatabase("kanban_sync_" + userId)`).
- `client/src/sync/reducer.ts` & `reducer.test.ts` — Pure, immutable board state functions:
  - `applyServerEvent(snapshot, event)` — Ignores `event.seq <= snapshot.lastSeq`; handles all 29 `board_event_type` values (`lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, `comments`, plus `LIST_REBALANCED`, `TASK_LIST_REBALANCED`, `TASK_REBALANCED`).
  - `reconcileLostOp(snapshot, currentEntity, entityType)` — Snaps authoritative row (or removes tombstoned row) on `won: false`.
  - `deriveVisibleBoard(snapshot, boardOutbox)` — Purely projects pending outbox ops onto `snapshot` for 0 ms optimistic UI with zero manual rollback logic.
- `client/src/sync/leader.ts` — Multi-tab coordination:
  - `navigator.locks.request("kanban-leader-" + userId, ...)` leader election (with graceful single-tab fallback if Web Locks unavailable).
  - `BroadcastChannel("kanban-sync-" + userId)` messages: `TAB_HEARTBEAT` (active `boardId`s), `OUTBOX_ENQUEUED`, `SYNC_COMMITTED`, `WS_STATUS`, `BOARD_ACCESS_REVOKED`, `BOARD_ROLE_CHANGED`, `NOTIFICATION`, `AUTH_EXPIRED`, `LOGOUT`.
- `client/src/sync/wsClient.ts` — Leader-only multiplexed `GET /ws` client with exponential backoff reconnect, dynamic `SUBSCRIBE_BOARD`/`UNSUBSCRIBE_BOARD` driven by the union of open tabs' active boards, and gap detection (`event.seq > lastSeq + 1` -> `catchUpEvents`).
- `client/src/sync/SyncEngine.ts` & `useBoardSync.ts` — High-level controller + React hooks:
  - Single-flight sequential FIFO `flushOutbox(boardId)` in the Leader tab.
  - **Flicker-free commit invariant**: When `POST /ops` returns `{ won: true, events }`, if `events[0].seq > snapshot.lastSeq + 1`, run `catchUpEvents(boardId)` *first*, then atomically update `board_snapshots` + delete `opId` in one IDB tx and broadcast `SYNC_COMMITTED`.
  - **`410 Gone` recovery**: Fetch `GET /snapshot`, replace `board_snapshots` while keeping pending `outbox` ops, and resume `flushOutbox()`.
  - **Non-retryable errors (`403`, `400`, `422`)**: Remove the rejected op from `outbox` and emit a user-visible notice (e.g., `"Your board write access was revoked"`).
  - **Safe `401` handling**: If `outbox` is non-empty on `401`, pause flushing and transition auth state to `reauth_required` (preserving `kanban_sync_{userId}`); if same `userId` re-authenticates, resume immediately; if different `userId` signs in or user clicks discard, wipe `kanban_sync_{previousUserId}` before proceeding.

## Key Lessons Applied from `docs/mvp/retrospective.md`

- Eliminates `localStorage` 5 MB cap and orphaned `sessionStorage` tab keys via per-user IndexedDB `kanban_sync_{userId}`.
- Eliminates multi-tab WS/outbox duplication via Web Locks leader election.
- Eliminates gap-catchup card snap-back flicker via atomic catch-up-before-delete IDB transactions.
- Eliminates CORS/origin drift via Vite `server.proxy` for `/api` and `/ws`.

## Verification Checklist

1. `npm run build` (`tsc -b && vite build`) passes cleanly in `client/` with zero TypeScript or bundle errors.
2. `npm test` (Vitest) passes unit & integration tests covering:
   - `hlc.test.ts`: BigInt packing/unpacking past `Number.MAX_SAFE_INTEGER`, string round-trip, monotonic local ticks, remote HLC observation, deterministic tie-breakers.
   - `position.test.ts`: top/bottom/midpoint inserts and tie-broken sorting.
   - `reducer.test.ts`: every event type (`lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, `comments`, rebalances), duplicate `seq` ignoring, `reconcileLostOp`, and `deriveVisibleBoard` optimistic replay (including creating a card offline, renaming it, adding a checklist + task, and dragging it before sync).
   - `idb.test.ts` (using `fake-indexeddb`): atomic `commitSyncedOp` (no intermediate state where op is deleted before snapshot advances), `replaceSnapshotKeepOutbox` for `410 Gone`, and `deleteUserDatabase` isolation between two `userId`s.
3. End-to-end check against the running Go backend via Vite proxy confirming `/api/auth/status` and `/ws` work same-origin without CORS headers.
