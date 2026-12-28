package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/notifications"
)

const (
	initialReconnectDelay = 250 * time.Millisecond
	maxReconnectDelay     = 5 * time.Second
)

// Listener maintains a dedicated PostgreSQL LISTEN connection for board_events,
// control_events, and user_events wake-ups, querying committed rows and fanning out to Hub.
type Listener struct {
	databaseURL string
	pool        *pgxpool.Pool
	hub         *Hub
	notifSvc    *notifications.Service
	logger      *slog.Logger

	healthy atomic.Bool

	seqMu             sync.Mutex
	lastDispatchedSeq map[uuid.UUID]int64
}

// NewListener constructs a PostgreSQL LISTEN wake-up dispatcher.
func NewListener(databaseURL string, pool *pgxpool.Pool, hub *Hub, notifSvc *notifications.Service, logger *slog.Logger) *Listener {
	if logger == nil {
		logger = slog.Default()
	}
	return &Listener{
		databaseURL:       databaseURL,
		pool:              pool,
		hub:               hub,
		notifSvc:          notifSvc,
		logger:            logger,
		lastDispatchedSeq: make(map[uuid.UUID]int64),
	}
}

// Healthy reports whether the dedicated PG LISTEN connection is currently active.
func (l *Listener) Healthy() bool {
	return l.healthy.Load()
}

// InitBoardWatermark seeds lastDispatchedSeq[boardID] when a board gains its first subscriber
// so historical events before subscription are not re-broadcast (clients catch up via HTTP).
func (l *Listener) InitBoardWatermark(boardID uuid.UUID, currentLastSeq int64) {
	l.seqMu.Lock()
	defer l.seqMu.Unlock()
	if _, exists := l.lastDispatchedSeq[boardID]; !exists {
		l.lastDispatchedSeq[boardID] = currentLastSeq
	}
}

// Start runs the reconnect + LISTEN loop until ctx is cancelled.
func (l *Listener) Start(ctx context.Context) {
	backoff := initialReconnectDelay

	for {
		if ctx.Err() != nil {
			l.healthy.Store(false)
			return
		}

		connected, err := l.runOnce(ctx)
		l.healthy.Store(false)
		if ctx.Err() != nil {
			return
		}
		if connected {
			backoff = initialReconnectDelay
		}

		l.logger.Warn("PG LISTEN connection dropped; reconnecting", "error", err, "backoffMs", backoff.Milliseconds())
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}

		backoff *= 2
		if backoff > maxReconnectDelay {
			backoff = maxReconnectDelay
		}
	}
}

func (l *Listener) runOnce(ctx context.Context) (bool, error) {
	conn, err := pgx.Connect(ctx, l.databaseURL)
	if err != nil {
		return false, err
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = conn.Close(closeCtx)
	}()

	for _, ch := range []string{"board_events", "control_events", "user_events"} {
		if _, err := conn.Exec(ctx, "LISTEN "+ch); err != nil {
			return false, err
		}
	}

	l.healthy.Store(true)
	l.logger.Info("PG LISTEN dispatcher connected", "channels", []string{"board_events", "control_events", "user_events"})

	// Sweep any board events committed while the LISTEN connection was down.
	l.CatchUpSubscribedBoards(ctx)

	for {
		notif, err := conn.WaitForNotification(ctx)
		if err != nil {
			return true, err
		}
		l.handleNotification(ctx, notif.Channel, notif.Payload)
	}
}

// CatchUpSubscribedBoards queries committed board_events after each subscribed board's
// lastDispatchedSeq and fans them out to Hub (recovering events committed during a DB blip).
func (l *Listener) CatchUpSubscribedBoards(ctx context.Context) {
	boardIDs := l.hub.SubscribedBoardIDs()
	for _, bid := range boardIDs {
		l.seqMu.Lock()
		afterSeq, exists := l.lastDispatchedSeq[bid]
		l.seqMu.Unlock()
		if !exists {
			continue
		}
		l.dispatchBoardEventsAfter(ctx, bid, afterSeq)
	}
}

func (l *Listener) handleNotification(ctx context.Context, channel, payload string) {
	switch channel {
	case "board_events":
		l.handleBoardWakeup(ctx, payload)
	case "control_events":
		l.handleControlEvent(payload)
	case "user_events":
		l.handleUserEvent(ctx, payload)
	}
}

func (l *Listener) handleBoardWakeup(ctx context.Context, payload string) {
	var wake struct {
		BoardID uuid.UUID `json:"boardId"`
		Seq     int64     `json:"seq"`
	}
	if err := json.Unmarshal([]byte(payload), &wake); err != nil || wake.BoardID == uuid.Nil {
		l.logger.Warn("ignoring malformed board_events wake-up", "error", err)
		return
	}

	if !l.hub.HasSubscribers(wake.BoardID) {
		l.seqMu.Lock()
		delete(l.lastDispatchedSeq, wake.BoardID)
		l.seqMu.Unlock()
		return
	}

	l.seqMu.Lock()
	afterSeq, exists := l.lastDispatchedSeq[wake.BoardID]
	if !exists {
		afterSeq = max(int64(0), wake.Seq-1)
	}
	l.seqMu.Unlock()

	if wake.Seq <= afterSeq {
		return
	}

	l.dispatchBoardEventsAfter(ctx, wake.BoardID, afterSeq)
}

func (l *Listener) dispatchBoardEventsAfter(ctx context.Context, boardID uuid.UUID, afterSeq int64) {
	queryCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	rows, err := l.pool.Query(queryCtx, `
		SELECT board_id, seq, type, payload, actor_user_id, client_id, created_at
		FROM board_events
		WHERE board_id = $1 AND seq > $2
		ORDER BY seq ASC
	`, boardID, afterSeq)
	if err != nil {
		l.logger.Error("query board_events after wake-up failed", "boardId", boardID.String(), "error", err)
		return
	}
	defer rows.Close()

	var events []model.BoardEvent
	for rows.Next() {
		var ev model.BoardEvent
		if err := rows.Scan(&ev.BoardID, &ev.Seq, &ev.Type, &ev.Payload, &ev.ActorUserID, &ev.ClientID, &ev.CreatedAt); err != nil {
			l.logger.Error("scan board_event failed", "error", err)
			return
		}
		events = append(events, ev)
	}
	if err := rows.Err(); err != nil {
		l.logger.Error("iterate board_events failed", "error", err)
		return
	}

	for _, ev := range events {
		l.hub.BroadcastBoardEvent(boardID, ev)
		l.seqMu.Lock()
		if ev.Seq > l.lastDispatchedSeq[boardID] {
			l.lastDispatchedSeq[boardID] = ev.Seq
		}
		l.seqMu.Unlock()
	}
}

func (l *Listener) handleControlEvent(payload string) {
	var ctrl struct {
		Type            string          `json:"type"`
		UserID          *uuid.UUID      `json:"userId,omitempty"`
		SessionID       *uuid.UUID      `json:"sessionId,omitempty"`
		ExceptSessionID *uuid.UUID      `json:"exceptSessionId,omitempty"`
		BoardID         *uuid.UUID      `json:"boardId,omitempty"`
		Role            model.BoardRole `json:"role,omitempty"`
		CanComment      bool            `json:"canComment,omitempty"`
	}
	if err := json.Unmarshal([]byte(payload), &ctrl); err != nil {
		l.logger.Warn("ignoring malformed control_events payload", "error", err)
		return
	}

	switch ctrl.Type {
	case "BOARD_ACCESS_REVOKED":
		if ctrl.BoardID != nil {
			l.hub.RevokeBoardAccess(ctrl.UserID, *ctrl.BoardID)
			if ctrl.UserID == nil {
				l.seqMu.Lock()
				delete(l.lastDispatchedSeq, *ctrl.BoardID)
				l.seqMu.Unlock()
			}
		}
	case "BOARD_ROLE_CHANGED":
		if ctrl.UserID != nil && ctrl.BoardID != nil {
			l.hub.NotifyRoleChanged(*ctrl.UserID, *ctrl.BoardID, ctrl.Role, ctrl.CanComment)
		}
	case "SESSION_REVOKED":
		if ctrl.UserID != nil {
			if ctrl.ExceptSessionID != nil {
				l.hub.RevokeOtherSessions(*ctrl.UserID, *ctrl.ExceptSessionID)
			} else {
				l.hub.RevokeSessions(*ctrl.UserID, ctrl.SessionID)
			}
		}
	}
}

func (l *Listener) handleUserEvent(ctx context.Context, payload string) {
	if l.notifSvc == nil {
		return
	}
	var wake struct {
		UserID         uuid.UUID `json:"userId"`
		NotificationID uuid.UUID `json:"notificationId"`
	}
	if err := json.Unmarshal([]byte(payload), &wake); err != nil || wake.UserID == uuid.Nil || wake.NotificationID == uuid.Nil {
		return
	}

	queryCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	notif, err := l.notifSvc.GetByIDForUser(queryCtx, wake.UserID, wake.NotificationID)
	if err != nil {
		return
	}
	l.hub.PushNotification(wake.UserID, notif)
}
