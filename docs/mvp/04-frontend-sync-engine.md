# Phase 4: Frontend Scaffold & Client Sync Engine

## Goal
Scaffold the Vite + React + TypeScript + Tailwind CSS v4 frontend and implement the offline-first `serverState + outbox` sync engine.

## Files to Create
- `client/` scaffold (`package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/index.css`)
- `client/src/types.ts`
- `client/src/sync/identity.ts`
- `client/src/sync/position.ts`
- `client/src/sync/reducer.ts`
- `client/src/sync/useSyncEngine.ts`

## Key Details

### 1. Dependencies & Config
- Vite (`react-ts`), Tailwind CSS v4 (`@tailwindcss/vite`), `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`.

### 2. Identity & Offline Persistence (`src/sync/identity.ts`)
- `clientId = crypto.randomUUID()` persisted in `sessionStorage` (`kanban:clientId`) so each tab is an independent client across refreshes.
- Persist both `outbox:${clientId}` and `serverState:${clientId}` in `localStorage` so offline page refreshes still render the full board and pending edits.

### 3. Fractional Positioning (`src/sync/position.ts`)
- `GAP = 65536`; compute insert midpoint `(prev + next) / 2`, top `next / 2`, bottom `prev + GAP`, or empty `GAP`.

### 4. Pure State Projection (`src/sync/reducer.ts`)
- `applyServerEvent(serverState, event)`: ignores `event.seq <= lastSeq`; handles `CARD_CREATED`, `CARD_MOVED`, `CARD_RENAMED`, `CARD_DELETED`, `LIST_REBALANCED`.
- `reconcileLostOp(serverState, currentCard)`: snaps `serverState` to `currentCard` (or removes it if `deletedAt != null`).
- `deriveVisibleState(serverState, outbox)`: purely replays `outbox` ops on top of `serverState` for instant optimistic UI without manual rollback bugs.

### 5. Sync Hook (`src/sync/useSyncEngine.ts`)
- Monotonic local clock: `Math.max(Date.now(), lastSeenTimestamp + 1)`.
- Client-generated `cardId = crypto.randomUUID()` on `CREATE_CARD` and `opId = crypto.randomUUID()` on every op.
- Single-flight sequential `flushOutbox()` posting to `POST /api/boards/demo-board/ops`.
- WebSocket client with exponential backoff:
  - Ignore `seq <= lastSeq`.
  - **Gap detection**: if `seq > lastSeq + 1`, call `GET /events?since=lastSeq`.
  - On `BOARD_RESET`: clear local outbox and re-fetch `GET /api/boards/demo-board`.
- Real `window` `online`/`offline` listeners: on `online` and WS reconnect -> `flushOutbox()` -> catch-up `/events?since=lastSeq` -> resume live WS.

## Phase Verification
- `npm run build` (TypeScript type-check + Vite build) passes cleanly in `client/`.
