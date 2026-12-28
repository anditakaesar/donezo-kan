# Phase 5: Kanban UI, Documentation & End-to-End Verification

## Goal
Build the interactive Kanban board UI and Sync Debug HUD, write the root `README.md` with a step-by-step side-by-side browser test guide, and run full verification across DB, backend, and frontend.

## Files to Create
- `client/src/components/SyncHud.tsx`
- `client/src/components/Board.tsx`
- `client/src/components/ListColumn.tsx`
- `client/src/components/CardItem.tsx`
- `client/src/App.tsx`
- `README.md`

## Key Details

### 1. Sync Debug HUD (`src/components/SyncHud.tsx`)
- Displays:
  - Browser Online/Offline status pill
  - WebSocket connection state (`connected` / `connecting` / `disconnected`)
  - Current `lastSeq`
  - `clientId` (abbreviated with full value on hover/copy)
  - Pending Outbox count
  - **Reset Board** button (`POST /api/boards/demo-board/reset`)

### 2. Kanban Board (`Board.tsx`, `ListColumn.tsx`, `CardItem.tsx`)
- Renders `Todo`, `In Progress`, `Done` columns side-by-side with Tailwind v4 styling.
- `@dnd-kit/core` + `@dnd-kit/sortable` + `DragOverlay` for smooth intra-list and cross-list card dragging.
- Inline create card form per column, click-to-rename card title, and delete card button.

### 3. `README.md`
- Local setup instructions for Podman/Docker Compose, Go server, and Vite client.
- Step-by-step **Side-by-Side Browser Test Guide** covering:
  1. Live real-time drag, create, rename, and delete across two tabs.
  2. Offline card creation + drag + page refresh persistence (via DevTools Network Offline).
  3. Per-field LWW merge (offline rename in Tab A + online move in Tab B -> both preserved).
  4. Same-field LWW conflict (older offline move loses and snaps to server state).
  5. Delete-wins tombstone conflict (offline rename vs. online delete).
  6. 1-click Reset Board propagation across tabs.

## Final Verification Checklist
1. `podman compose up -d` (or `docker compose up -d`) starts `postgres:18-alpine` and reaches `healthy`.
2. `server/`: `go test ./...` and `go build ./cmd/server` pass; running server auto-migrates and seeds `demo-board`.
3. `client/`: `npm run build` compiles cleanly with zero TypeScript or Vite errors.
