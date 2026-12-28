package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/auth"
)

// WSHandler handles authenticated multiplexed WebSocket upgrades at GET /ws.
type WSHandler struct {
	hub           *Hub
	listener      *Listener
	pool          *pgxpool.Pool
	authSvc       *auth.Service
	appOrigin     string
	secureCookies bool
	logger        *slog.Logger
}

// NewWSHandler constructs the GET /ws HTTP upgrade handler.
func NewWSHandler(hub *Hub, listener *Listener, pool *pgxpool.Pool, authSvc *auth.Service, appOrigin string, secureCookies bool, logger *slog.Logger) *WSHandler {
	if logger == nil {
		logger = slog.Default()
	}
	return &WSHandler{
		hub:           hub,
		listener:      listener,
		pool:          pool,
		authSvc:       authSvc,
		appOrigin:     appOrigin,
		secureCookies: secureCookies,
		logger:        logger,
	}
}

// ServeHTTP enforces strict Origin verification and session cookie authentication before upgrading.
func (h *WSHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// 1. Strict Origin === APP_ORIGIN check before accepting WebSocket upgrade.
	if !auth.CheckWebSocketOrigin(r, h.appOrigin) {
		writeWSError(w, http.StatusForbidden, "ORIGIN_MISMATCH", "WebSocket origin is not allowed")
		return
	}

	// 2. Authenticate session cookie before upgrading.
	principal, ok := auth.PrincipalFromContext(r.Context())
	if !ok {
		rawToken, hasCookie := auth.ReadSessionCookie(r, h.secureCookies)
		if !hasCookie {
			writeWSError(w, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required")
			return
		}
		var err error
		principal, err = h.authSvc.ValidateSession(r.Context(), rawToken)
		if err != nil {
			writeWSError(w, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required")
			return
		}
	}

	// 3. Clear any residual HTTP/1.1 keep-alive deadlines before upgrading WebSocket
	// (Origin was already strictly verified above).
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
	})
	if err != nil {
		h.logger.Debug("websocket accept failed", "error", err)
		return
	}
	conn.SetReadLimit(MaxReadLimitBytes)

	connCtx, cancel := context.WithCancel(r.Context())
	client, err := h.hub.Register(conn, principal.User.ID, principal.SessionID, cancel)
	if err != nil {
		cancel()
		if errors.Is(err, ErrTooManyConnections) {
			_ = conn.Close(websocket.StatusPolicyViolation, "too many concurrent connections")
			return
		}
		_ = conn.Close(websocket.StatusInternalError, "registration failed")
		return
	}

	defer func() {
		cancel()
		h.hub.Unregister(client)
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}()

	go h.writePump(connCtx, client)
	h.readPump(connCtx, client)
}

func (h *WSHandler) writePump(ctx context.Context, client *Client) {
	ticker := time.NewTicker(PingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case payload := <-client.send:
			writeCtx, cancel := context.WithTimeout(ctx, WriteTimeout)
			err := client.conn.Write(writeCtx, websocket.MessageText, payload)
			cancel()
			if err != nil {
				client.evict(websocket.StatusGoingAway, "write error")
				return
			}
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(ctx, PongTimeout)
			err := client.conn.Ping(pingCtx)
			cancel()
			if err != nil {
				h.logger.Debug("websocket ping timeout", "userId", client.userID.String())
				client.evict(websocket.StatusGoingAway, "ping timeout")
				return
			}
		}
	}
}

func (h *WSHandler) readPump(ctx context.Context, client *Client) {
	// Per-socket sliding 1-minute control frame limiter (30 frames/min).
	windowStart := time.Now()
	framesInWindow := 0

	for {
		msgType, data, err := client.conn.Read(ctx)
		if err != nil {
			return
		}
		if msgType != websocket.MessageText {
			continue
		}

		now := time.Now()
		if now.Sub(windowStart) >= time.Minute {
			windowStart = now
			framesInWindow = 0
		}
		framesInWindow++
		if framesInWindow > MaxControlPerMinute {
			client.sendFrame(ServerFrame{
				Type: MsgError,
				Code: "RATE_LIMITED",
			})
			continue
		}

		var frame ClientFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			client.sendFrame(ServerFrame{
				Type: MsgError,
				Code: "INVALID_FRAME",
			})
			continue
		}

		switch frame.Type {
		case MsgSubscribeBoard:
			h.handleSubscribe(ctx, client, frame.BoardID)
		case MsgUnsubscribeBoard:
			if frame.BoardID != uuid.Nil {
				h.hub.UnsubscribeBoard(client, frame.BoardID)
			}
		default:
			client.sendFrame(ServerFrame{
				Type: MsgError,
				Code: "UNSUPPORTED_TYPE",
			})
		}
	}
}

func (h *WSHandler) handleSubscribe(ctx context.Context, client *Client, boardID uuid.UUID) {
	if boardID == uuid.Nil {
		client.sendFrame(ServerFrame{Type: MsgError, Code: "INVALID_BOARD_ID"})
		return
	}

	checkCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	if _, ok, err := auth.ResolveBoardAccess(checkCtx, h.pool, boardID, client.userID); err != nil || !ok {
		bid := boardID
		client.sendFrame(ServerFrame{
			Type:    MsgError,
			Code:    "FORBIDDEN_BOARD",
			BoardID: &bid,
		})
		return
	}

	var lastSeq, minSeq int64
	if err := h.pool.QueryRow(checkCtx, `
		SELECT last_seq, min_seq
		FROM boards
		WHERE id = $1 AND deleted_at IS NULL
	`, boardID).Scan(&lastSeq, &minSeq); err != nil {
		bid := boardID
		client.sendFrame(ServerFrame{
			Type:    MsgError,
			Code:    "FORBIDDEN_BOARD",
			BoardID: &bid,
		})
		return
	}

	if err := h.hub.SubscribeBoard(client, boardID); err != nil {
		bid := boardID
		code := "SUBSCRIBE_FAILED"
		if errors.Is(err, ErrTooManySubscriptions) {
			code = "SUBSCRIPTION_LIMIT"
		}
		client.sendFrame(ServerFrame{
			Type:    MsgError,
			Code:    code,
			BoardID: &bid,
		})
		return
	}
	if h.listener != nil {
		h.listener.InitBoardWatermark(boardID, lastSeq)
	}

	bid := boardID
	client.sendFrame(ServerFrame{
		Type:    MsgSubscribed,
		BoardID: &bid,
		LastSeq: &lastSeq,
		MinSeq:  &minSeq,
	})
}

func writeWSError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":    code,
		"message": message,
	})
}
