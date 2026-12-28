# Phase 3: Real-Time WebSocket Hub & Postgres LISTEN/NOTIFY

## Goal
Wire up real-time fan-out from committed Postgres transactions to connected browser clients with clean eviction for slow or dead connections.

## Files to Create
- `server/internal/realtime/hub.go`
- `server/internal/realtime/listener.go`
- `server/cmd/server/main.go`
- *(Update)* `server/internal/api/handler.go` (add `GET /ws?boardId={boardId}`)

## Key Details

### 1. In-Memory Hub (`internal/realtime/hub.go`)
- Tracks `boardId -> map[*Client]struct{}` with `sync.RWMutex`.
- Each `Client` owns a buffered `send chan []byte` (e.g., 64) so slow/offline clients never block `Broadcast`.
- **Writer goroutine**: drains `send` with write timeouts and runs a `time.Ticker` every **25s** to send a WebSocket `Ping` (10s pong timeout); evicts and closes dead/full clients cleanly.
- **Reader goroutine**: pumps control frames (required by `coder/websocket` for Ping/Pong) and unregisters on disconnect.

### 2. Dedicated Postgres Listener (`internal/realtime/listener.go`)
- Maintains a dedicated `pgx.Conn` running `LISTEN board_events`.
- Extracts `boardId` from each notification payload and calls `hub.Broadcast(boardId, rawPayload)`.
- Reconnects with backoff if the Postgres connection drops.

### 3. Server Entrypoint (`cmd/server/main.go`)
- Reads `DATABASE_URL` and `PORT` (defaults: local Postgres `kanban`, port `8080`).
- Runs `db.InitSchema` + `db.SeedDemoBoardIfEmpty` on startup.
- Starts the `Listener` goroutine and HTTP server with graceful `SIGINT`/`SIGTERM` shutdown.

## Phase Verification
- `go build ./cmd/server` succeeds cleanly.
- Starting the server auto-migrates, seeds `demo-board`, and `GET /api/boards/demo-board` returns 3 lists and 5 cards.
