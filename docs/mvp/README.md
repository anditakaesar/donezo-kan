# Implementation Plan Index

This folder breaks the `mvp-kanban` build into 5 lightweight, sequential phases so each layer can be implemented and verified cleanly before moving to the next.

## Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Client Tab (sessionStorage clientId)"]
    UI["Kanban UI (@dnd-kit) + Sync HUD"]
    Derive["deriveVisibleState(serverState, outbox)"]
    Outbox["localStorage outbox:{clientId}"]
    Cache["localStorage serverState:{clientId}"]
    WS["WS Client (backoff + gap detection)"]
    UI -->|Optimistic Op| Outbox
    Outbox --> Derive
    Cache --> Derive
    Derive --> UI
    WS -->|Apply Event / Catch-up| Cache
  end

  subgraph Server["Go 1.27 Server"]
    HTTP["HTTP API (/boards, /ops, /events, /reset)"]
    Hub["In-Memory Hub (Ping/Pong)"]
    Listener["Dedicated LISTEN board_events"]
    Listener --> Hub
  end

  subgraph PG["PostgreSQL 18"]
    Tables["lists, cards, processed_ops, board_events"]
    Notify["pg_notify('board_events', ...)"]
    Tables -->|Same Tx Commit| Notify
  end

  Outbox -->|Sequential POST /ops| HTTP
  HTTP -->|Single Tx: Idempotency + LWW + Event| Tables
  Notify --> Listener
  Hub -->|Broadcast JSON Event| WS
  WS -.->|Gap / Reconnect: GET /events?since=| HTTP
```

## Confirmed Design Decisions

- **Delete-Wins Tombstones**: Once `deleted_at` is set, all subsequent/stale `MOVE_CARD` or `RENAME_CARD` ops lose (`won: false, currentCard` with `deletedAt`). `DELETE_CARD` succeeds if not already deleted.
- **Fractional Rebalancing**: When a `MOVE_CARD` causes an adjacent gap `< 0.0001`, rebalance all non-deleted cards in that list (`65536 * (i + 1)`) in the same transaction without bumping `placement_updated_at`, and emit a `LIST_REBALANCED` event.
- **Offline Persistence**: `clientId` in `sessionStorage` (per-tab identity across refreshes); both `outbox:${clientId}` and `serverState:${clientId}` in `localStorage`.
- **`BOARD_RESET`**: Keep `board_events.seq` monotonic (no truncate), re-seed lists/cards, clear `processed_ops`, and append a lightweight `BOARD_RESET` event. Clients clear their outbox and re-fetch `GET /api/boards/{boardId}`.
- **Offline Detection**: Strictly real browser `navigator.onLine` / `window` `online` & `offline` events + DevTools Network Offline mode.
- **Styling**: Tailwind CSS v4 (`@tailwindcss/vite`).

## Sequential Phases

1. [01-infrastructure-and-schema.md](./01-infrastructure-and-schema.md) — Postgres 18 Compose setup, Go module, domain models, DB schema, seeding, and reset.
2. [02-sync-engine-backend.md](./02-sync-engine-backend.md) — Transactional `ApplyOp` (idempotency, per-field LWW, tombstones, rebalance), unit tests, and HTTP API.
3. [03-realtime-pubsub.md](./03-realtime-pubsub.md) — WebSocket `Hub` with Ping/Pong, Postgres `LISTEN` listener, `/ws` endpoint, and server entrypoint.
4. [04-frontend-sync-engine.md](./04-frontend-sync-engine.md) — Vite + React + TS + Tailwind v4 setup, storage, pure projection reducer, and `useSyncEngine` hook.
5. [05-kanban-ui-and-verification.md](./05-kanban-ui-and-verification.md) — Sync Debug HUD, `@dnd-kit` Kanban UI, root `README.md` test guide, and end-to-end verification.
