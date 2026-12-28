# Phase 5: Multiplexed WebSocket & Notifications

## Goal

Build the real-time delivery layer: a single multiplexed WebSocket endpoint (`GET /ws`) per leader tab with strict `Origin` + session authentication, dynamic `SUBSCRIBE_BOARD`/`UNSUBSCRIBE_BOARD` with RBAC checks, Ping/Pong heartbeat, slow-client eviction, a dedicated PostgreSQL `LISTEN` wake-up dispatcher (`board_events`, `control_events`, `user_events`), instant live revocation (`BOARD_ACCESS_REVOKED`, `BOARD_ROLE_CHANGED`, session close `4001`), the `/api/notifications` REST inbox, and internal observability metrics (`127.0.0.1:9090/metrics`).

## Deliverables & Files to Create

- `server/internal/realtime/protocol.go` — Client->Server (`SUBSCRIBE_BOARD`, `UNSUBSCRIBE_BOARD`) and Server->Client (`SUBSCRIBED`, `BOARD_EVENT`, `BOARD_ACCESS_REVOKED`, `BOARD_ROLE_CHANGED`, `NOTIFICATION`, `ERROR`) frame structs.
- `server/internal/realtime/hub.go` — Thread-safe multiplexed Hub:
  - Indexes active connections by `userId -> set[conn]`, `sessionId -> set[conn]`, and `boardId -> set[conn]`.
  - Enforces max 10 concurrent WS connections per `userId` (evicts oldest or rejects with `4029`/`429` cleanly).
  - Per-connection buffered send channel (`cap = 128`); drops/evicts wedged slow clients without blocking broadcasts.
  - Per-connection control frame rate limit (max 30 client frames/min) and max read size `16 KB` (`conn.SetReadLimit(16 * 1024)`).
  - Server Ping every `25s` with `10s` Pong timeout.
  - Methods: `Register`, `Unregister`, `SubscribeBoard`, `UnsubscribeBoard`, `BroadcastBoardEvent`, `RevokeBoardAccess(userId, boardId)`, `RevokeProjectAccess(userId, projectId)`, `NotifyRoleChanged(userId, boardId, role, canComment)`, `RevokeUserSessions(userId, sessionId)`, `PushNotification(userId, notification)`.
- `server/internal/realtime/listener.go` — Dedicated PostgreSQL `LISTEN` worker (separate `pgx.Conn`, NOT a pooled connection):
  - `LISTEN board_events`, `LISTEN control_events`, `LISTEN user_events`.
  - Automatic exponential backoff reconnect on DB hiccup; exposes `Healthy() bool` for `GET /readyz`.
  - **Wake-up fan-out for `board_events`**: maintains `lastDispatchedSeq[boardId]`; on `{"boardId":"...","seq":N}`, queries `SELECT seq, type, payload, actor_user_id, client_id, created_at FROM board_events WHERE board_id = $1 AND seq > $2 ORDER BY seq ASC` (only if `Hub.HasSubscribers(boardId)`), advances `lastDispatchedSeq[boardId]`, and broadcasts each row to subscribers in exact `seq` order. On reconnect, clears/resyncs `lastDispatchedSeq` cleanly so no committed events are skipped.
  - **`control_events` handling**: dispatches `BOARD_ACCESS_REVOKED`, `BOARD_ROLE_CHANGED`, and `SESSION_REVOKED` immediately to `Hub`.
  - **`user_events` handling**: fetches notification row by ID and calls `Hub.PushNotification(userId, notif)`.
- `server/internal/realtime/ws_handler.go` — `GET /ws` upgrade handler:
  - Strictly validates `Origin === APP_ORIGIN` before upgrading (`websocket.AcceptOptions{OriginPatterns: ...}` + explicit exact check).
  - Authenticates session cookie before upgrade.
  - Handles `SUBSCRIBE_BOARD` by running `auth.ResolveBoardAccess` (rejecting unauthorized boards with `{ type: "ERROR", code: "FORBIDDEN", boardId }`, or sending `{ type: "SUBSCRIBED", boardId, lastSeq, minSeq }`).
- `server/internal/notifications/service.go` — Notification inbox service:
  - `ListNotifications(ctx, pool, userID, cursor, limit)` (cursor-paginated by `(created_at DESC, id DESC)` + `unreadCount`).
  - `MarkRead(ctx, pool, userID, notificationIDs, markAll)` (strictly scoped to `user_id = $caller`).
- `server/internal/api/notifications_handlers.go` — `GET /api/notifications` and `POST /api/notifications/mark-read`.
- `server/internal/metrics/metrics.go` — Lightweight atomic counters/gauges exposed on internal loopback `127.0.0.1:9090/metrics` (Prometheus text exposition format, zero heavy deps): active WS connections, board subscriptions, `/ops` outcomes (`won`, `lww_stale`, `already_processed`, `forbidden`, `error`), rebalance counts, HLC clamp counts, GC pruned counts.
- `server/cmd/server/main.go` — Wire `Hub`, `Listener`, hourly `GC` worker, `/readyz` (Postgres ping + `Listener.Healthy()`), internal metrics server, and graceful shutdown.
- `server/internal/realtime/realtime_integration_test.go` — Real PostgreSQL + real WebSocket (`coder/websocket` dialer) integration tests (`TEST_DATABASE_URL`).

## Key Reliability & Security Details

- **No silent WS auth bypass**: Missing or mismatched `Origin` on `GET /ws` fails HTTP upgrade with `403` before switching protocols; unauthenticated cookie fails with `401`.
- **Instant revocation**:
  - Removing a user from `board_members` -> `control_events` -> Hub removes conn from `boardId` room and sends `{ type: "BOARD_ACCESS_REVOKED", boardId }`; subsequent events on `boardId` are never sent to that socket.
  - Session revocation (logout, password reset, user deactivation) -> `control_events` -> Hub closes all matching sockets with WebSocket close code `4001` (`StatusPolicyViolation`/custom app code).
- **Per-board sequence ordering**: Even under concurrent `ApplyOp` commits finishing out-of-order, querying `board_events WHERE seq > lastDispatchedSeq ORDER BY seq ASC` (checking for contiguous commits) ensures subscribers receive strictly ordered events without dropping any.

## Verification Checklist

1. `go vet ./...` and `go build ./...` pass in `server/`.
2. `TEST_DATABASE_URL=... go test -v -race ./internal/realtime/... ./internal/notifications/...` passes real PostgreSQL + WebSocket integration tests covering:
   - `GET /ws` rejects wrong/missing `Origin` (`403`) and unauthenticated upgrade (`401`).
   - Authenticated client subscribes to Board A -> receives `SUBSCRIBED` -> `POST /ops` on Board A triggers `pg_notify` wake-up -> client receives `BOARD_EVENT` with exact `seq`.
   - Subscribing to an unauthorized Board B returns `{ type: "ERROR", code: "FORBIDDEN" }`.
   - Removing user from Board A triggers live `BOARD_ACCESS_REVOKED` frame, unsubscribes socket, and suppresses subsequent events on Board A.
   - Deactivating user or revoking session immediately closes active WS with code `4001`.
   - Assigning a user to a card creates a notification, pushes `{ type: "NOTIFICATION" }` over WS, appears in `GET /api/notifications`, and clears via `POST /api/notifications/mark-read`.
   - Slow-client eviction closes a wedged socket without stalling delivery to healthy sockets.
   - `GET /readyz` returns `200` when Postgres and `LISTEN` are healthy; internal metrics endpoint responds on loopback.
