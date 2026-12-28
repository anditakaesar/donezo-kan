package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"donezo-kanban/server/internal/model"
)

const (
	MaxConnsPerUser     = 10
	MaxBoardsPerConn    = 50
	MaxReadLimitBytes   = 16 * 1024 // 16 KB
	SendBufferSize      = 128
	MaxControlPerMinute = 30
	PingInterval        = 25 * time.Second
	PongTimeout         = 10 * time.Second
	WriteTimeout        = 10 * time.Second
)

var (
	ErrTooManyConnections   = errors.New("maximum concurrent WebSocket connections reached for user")
	ErrTooManySubscriptions = errors.New("maximum concurrent board subscriptions reached for connection")
)

// MetricsObserver receives optional connection and subscription gauge updates.
type MetricsObserver interface {
	OnWSConnect()
	OnWSDisconnect()
	OnWSSubscribe()
	OnWSUnsubscribe()
}

type noopMetrics struct{}

func (noopMetrics) OnWSConnect()     {}
func (noopMetrics) OnWSDisconnect()  {}
func (noopMetrics) OnWSSubscribe()   {}
func (noopMetrics) OnWSUnsubscribe() {}

// Client represents one authenticated multiplexed WebSocket connection.
type Client struct {
	hub       *Hub
	conn      *websocket.Conn
	userID    uuid.UUID
	sessionID uuid.UUID
	send      chan []byte

	closeOnce sync.Once
	cancel    context.CancelFunc

	mu     sync.Mutex
	boards map[uuid.UUID]struct{}
}

// Hub manages all active multiplexed WebSocket connections, board subscriptions,
// and live revocation/notification delivery.
type Hub struct {
	mu      sync.RWMutex
	byUser  map[uuid.UUID]map[*Client]struct{}
	byBoard map[uuid.UUID]map[*Client]struct{}

	logger  *slog.Logger
	metrics MetricsObserver
}

// NewHub constructs a multiplexed WebSocket Hub.
func NewHub(logger *slog.Logger, metrics MetricsObserver) *Hub {
	if logger == nil {
		logger = slog.Default()
	}
	if metrics == nil {
		metrics = noopMetrics{}
	}
	return &Hub{
		byUser:  make(map[uuid.UUID]map[*Client]struct{}),
		byBoard: make(map[uuid.UUID]map[*Client]struct{}),
		logger:  logger,
		metrics: metrics,
	}
}

// Register registers a new authenticated socket, enforcing MaxConnsPerUser.
func (h *Hub) Register(conn *websocket.Conn, userID, sessionID uuid.UUID, cancel context.CancelFunc) (*Client, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	userConns := h.byUser[userID]
	if len(userConns) >= MaxConnsPerUser {
		return nil, ErrTooManyConnections
	}

	c := &Client{
		hub:       h,
		conn:      conn,
		userID:    userID,
		sessionID: sessionID,
		send:      make(chan []byte, SendBufferSize),
		cancel:    cancel,
		boards:    make(map[uuid.UUID]struct{}),
	}

	if userConns == nil {
		userConns = make(map[*Client]struct{})
		h.byUser[userID] = userConns
	}
	userConns[c] = struct{}{}
	h.metrics.OnWSConnect()
	return c, nil
}

// Unregister removes a client from all user and board subscription sets.
func (h *Hub) Unregister(c *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if userConns, ok := h.byUser[c.userID]; ok {
		if _, exists := userConns[c]; exists {
			delete(userConns, c)
			h.metrics.OnWSDisconnect()
			if len(userConns) == 0 {
				delete(h.byUser, c.userID)
			}
		}
	}

	c.mu.Lock()
	for bid := range c.boards {
		if bConns, ok := h.byBoard[bid]; ok {
			if _, exists := bConns[c]; exists {
				delete(bConns, c)
				h.metrics.OnWSUnsubscribe()
				if len(bConns) == 0 {
					delete(h.byBoard, bid)
				}
			}
		}
		delete(c.boards, bid)
	}
	c.mu.Unlock()
}

// SubscribeBoard subscribes a client to live events on boardID, enforcing MaxBoardsPerConn.
func (h *Hub) SubscribeBoard(c *Client, boardID uuid.UUID) error {
	h.mu.Lock()
	defer h.mu.Unlock()

	// Do not subscribe a client that has already been unregistered.
	if _, ok := h.byUser[c.userID][c]; !ok {
		return nil
	}

	c.mu.Lock()
	_, already := c.boards[boardID]
	if !already {
		if len(c.boards) >= MaxBoardsPerConn {
			c.mu.Unlock()
			return ErrTooManySubscriptions
		}
		c.boards[boardID] = struct{}{}
	}
	c.mu.Unlock()

	if !already {
		bConns := h.byBoard[boardID]
		if bConns == nil {
			bConns = make(map[*Client]struct{})
			h.byBoard[boardID] = bConns
		}
		bConns[c] = struct{}{}
		h.metrics.OnWSSubscribe()
	}
	return nil
}

// UnsubscribeBoard removes a client from boardID's broadcast room.
func (h *Hub) UnsubscribeBoard(c *Client, boardID uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()

	c.mu.Lock()
	_, existed := c.boards[boardID]
	delete(c.boards, boardID)
	c.mu.Unlock()

	if existed {
		if bConns, ok := h.byBoard[boardID]; ok {
			delete(bConns, c)
			if len(bConns) == 0 {
				delete(h.byBoard, boardID)
			}
		}
		h.metrics.OnWSUnsubscribe()
	}
}

// HasSubscribers reports whether at least one socket is subscribed to boardID.
func (h *Hub) HasSubscribers(boardID uuid.UUID) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.byBoard[boardID]) > 0
}

// SubscribedBoardIDs returns a snapshot of all board IDs with at least one active subscriber.
func (h *Hub) SubscribedBoardIDs() []uuid.UUID {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]uuid.UUID, 0, len(h.byBoard))
	for bid, conns := range h.byBoard {
		if len(conns) > 0 {
			out = append(out, bid)
		}
	}
	return out
}

// BroadcastBoardEvent fans out a committed board_event to all sockets subscribed to boardID.
func (h *Hub) BroadcastBoardEvent(boardID uuid.UUID, ev model.BoardEvent) {
	bid := boardID
	evCopy := ev
	raw, err := json.Marshal(ServerFrame{
		Type:    MsgBoardEvent,
		BoardID: &bid,
		Event:   &evCopy,
	})
	if err != nil {
		h.logger.Error("marshal BOARD_EVENT frame failed", "error", err)
		return
	}

	h.mu.RLock()
	conns := snapshotClients(h.byBoard[boardID])
	h.mu.RUnlock()

	for _, c := range conns {
		c.enqueue(raw)
	}
}

// RevokeBoardAccess immediately unsubscribes affected sockets from boardID and pushes
// BOARD_ACCESS_REVOKED. If userID is nil, all subscribers to boardID are evicted (board deleted).
func (h *Hub) RevokeBoardAccess(userID *uuid.UUID, boardID uuid.UUID) {
	bid := boardID
	raw, err := json.Marshal(ServerFrame{
		Type:    MsgBoardAccessRevoked,
		BoardID: &bid,
	})
	if err != nil {
		return
	}

	h.mu.Lock()
	var affected []*Client
	if bConns, ok := h.byBoard[boardID]; ok {
		for c := range bConns {
			if userID == nil || c.userID == *userID {
				affected = append(affected, c)
				delete(bConns, c)
				c.mu.Lock()
				delete(c.boards, boardID)
				c.mu.Unlock()
				h.metrics.OnWSUnsubscribe()
			}
		}
		if len(bConns) == 0 {
			delete(h.byBoard, boardID)
		}
	}
	h.mu.Unlock()

	for _, c := range affected {
		c.enqueue(raw)
	}
}

// NotifyRoleChanged sends BOARD_ROLE_CHANGED to all of userID's active sockets subscribed to boardID.
func (h *Hub) NotifyRoleChanged(userID, boardID uuid.UUID, role model.BoardRole, canComment bool) {
	bid := boardID
	cc := canComment
	raw, err := json.Marshal(ServerFrame{
		Type:       MsgBoardRoleChanged,
		BoardID:    &bid,
		Role:       role,
		CanComment: &cc,
	})
	if err != nil {
		return
	}

	h.mu.RLock()
	var targets []*Client
	for c := range h.byBoard[boardID] {
		if c.userID == userID {
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()

	for _, c := range targets {
		c.enqueue(raw)
	}
}

// RevokeSessions immediately unregisters and closes active sockets for userID
// (filtered by sessionID when non-nil) with WebSocket status code 4001.
func (h *Hub) RevokeSessions(userID uuid.UUID, sessionID *uuid.UUID) {
	h.mu.RLock()
	var targets []*Client
	for c := range h.byUser[userID] {
		if sessionID == nil || c.sessionID == *sessionID {
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()

	for _, c := range targets {
		h.Unregister(c)
		go c.evict(websocket.StatusCode(CloseCodeSessionRevoked), "session revoked")
	}
}

// RevokeOtherSessions immediately unregisters and closes all active sockets for userID
// EXCEPT those belonging to keepSessionID, closing evicted sockets with status code 4001.
func (h *Hub) RevokeOtherSessions(userID, keepSessionID uuid.UUID) {
	h.mu.RLock()
	var targets []*Client
	for c := range h.byUser[userID] {
		if c.sessionID != keepSessionID {
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()

	for _, c := range targets {
		h.Unregister(c)
		go c.evict(websocket.StatusCode(CloseCodeSessionRevoked), "session revoked")
	}
}

// PushNotification delivers a live NOTIFICATION frame to all active sockets for userID.
func (h *Hub) PushNotification(userID uuid.UUID, notif model.Notification) {
	nCopy := notif
	raw, err := json.Marshal(ServerFrame{
		Type:         MsgNotification,
		Notification: &nCopy,
	})
	if err != nil {
		return
	}

	h.mu.RLock()
	targets := snapshotClients(h.byUser[userID])
	h.mu.RUnlock()

	for _, c := range targets {
		c.enqueue(raw)
	}
}

// enqueue performs a non-blocking send; if the client's buffer is full (slow/wedged consumer),
// the client is evicted cleanly without blocking other subscribers.
func (c *Client) enqueue(payload []byte) {
	select {
	case c.send <- payload:
	default:
		c.hub.logger.Warn("evicting slow WebSocket client", "userId", c.userID.String())
		c.evict(websocket.StatusPolicyViolation, "slow consumer")
	}
}

func (c *Client) sendFrame(frame ServerFrame) {
	raw, err := json.Marshal(frame)
	if err != nil {
		return
	}
	c.enqueue(raw)
}

func (c *Client) evict(code websocket.StatusCode, reason string) {
	c.closeOnce.Do(func() {
		c.hub.Unregister(c)
		if c.conn != nil {
			_ = c.conn.Close(code, reason)
		}
		if c.cancel != nil {
			c.cancel()
		}
	})
}

func snapshotClients(m map[*Client]struct{}) []*Client {
	if len(m) == 0 {
		return nil
	}
	out := make([]*Client, 0, len(m))
	for c := range m {
		out = append(out, c)
	}
	return out
}
