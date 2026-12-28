package realtime

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"donezo-kanban/server/internal/api"
	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/metrics"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/notifications"
	"donezo-kanban/server/internal/projects"
	syncpkg "donezo-kanban/server/internal/sync"
)

func TestMultiplexedWebSocketLiveEventsRevocationAndNotifications(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL + WebSocket integration test")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp() error = %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
	})

	const appOrigin = "http://localhost:5173"
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	reg := metrics.NewRegistry()

	authSvc := auth.NewService(pool, appOrigin, false)
	projSvc := projects.NewService(pool)
	syncSvc := syncpkg.NewService(pool, reg)
	notifSvc := notifications.NewService(pool)

	hub := NewHub(logger, reg)
	listener := NewListener(dsn, pool, hub, notifSvc, logger)
	go listener.Start(ctx)

	// Wait until PG LISTEN connection is active.
	deadline := time.Now().Add(3 * time.Second)
	for !listener.Healthy() && time.Now().Before(deadline) {
		time.Sleep(25 * time.Millisecond)
	}
	if !listener.Healthy() {
		t.Fatal("PG LISTEN listener did not become healthy in time")
	}

	wsHandler := NewWSHandler(hub, listener, pool, authSvc, appOrigin, false, logger)
	router := api.NewRouter(api.RouterDeps{
		Config: config.Config{
			DatabaseURL: dsn,
			AppOrigin:   appOrigin,
		},
		Pool:                 pool,
		AuthService:          authSvc,
		ProjectsService:      projSvc,
		SyncService:          syncSvc,
		NotificationsService: notifSvc,
		WSHandler:            wsHandler,
		Logger:               logger,
		ReadyCheck: func(checkCtx context.Context) error {
			if err := pool.Ping(checkCtx); err != nil {
				return err
			}
			if !listener.Healthy() {
				return context.DeadlineExceeded
			}
			return nil
		},
	})

	ts := httptest.NewServer(router)
	defer ts.Close()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"

	// Create owner (admin) + invited editor user.
	ownerRes, err := authSvc.BootstrapAdmin(ctx, "ws-owner@example.com", "WS Owner", "owner-password-1234", "ua", true)
	if err != nil {
		t.Fatalf("BootstrapAdmin: %v", err)
	}
	invite, err := authSvc.CreateInvite(ctx, ownerRes.User.ID, "ws-editor@example.com")
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}
	editorRes, err := authSvc.Register(ctx, invite.Token, "", "WS Editor", "editor-password-1234", "ua")
	if err != nil {
		t.Fatalf("Register editor: %v", err)
	}

	proj, _ := projSvc.CreateProject(ctx, ownerRes.User.ID, "Realtime Project", nil)
	boardA, _ := projSvc.CreateBoard(ctx, ownerRes.User.ID, proj.ID, "Board A")
	boardB, _ := projSvc.CreateBoard(ctx, ownerRes.User.ID, proj.ID, "Board B (Private)")
	_, _ = projSvc.UpsertBoardMember(ctx, ownerRes.User.ID, boardA.ID, &editorRes.User.ID, "", model.BoardRoleEditor, true)

	// 1. Wrong/missing Origin rejected with 403; missing cookie rejected with 401.
	_, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"http://evil.example.com"}},
	})
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for mismatched WS Origin, got err=%v resp=%v", err, resp)
	}

	_, resp, err = websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {appOrigin}},
	})
	if err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated WS upgrade, got err=%v resp=%v", err, resp)
	}

	// 2. Authenticated editor dials GET /ws with valid Origin & cookie.
	dialUser := func(sessionToken string) *websocket.Conn {
		t.Helper()
		c, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
			HTTPHeader: http.Header{
				"Origin": {appOrigin},
				"Cookie": {auth.DevSessionCookieName + "=" + sessionToken},
			},
		})
		if err != nil {
			t.Fatalf("websocket.Dial failed: %v", err)
		}
		return c
	}

	readFrame := func(c *websocket.Conn) ServerFrame {
		t.Helper()
		rCtx, rCancel := context.WithTimeout(ctx, 3*time.Second)
		defer rCancel()
		_, data, err := c.Read(rCtx)
		if err != nil {
			t.Fatalf("ws Read failed: %v", err)
		}
		var f ServerFrame
		if err := json.Unmarshal(data, &f); err != nil {
			t.Fatalf("unmarshal ServerFrame %q: %v", string(data), err)
		}
		return f
	}

	sendJSON := func(c *websocket.Conn, v any) {
		t.Helper()
		b, _ := json.Marshal(v)
		wCtx, wCancel := context.WithTimeout(ctx, 2*time.Second)
		defer wCancel()
		if err := c.Write(wCtx, websocket.MessageText, b); err != nil {
			t.Fatalf("ws Write failed: %v", err)
		}
	}

	editorConn := dialUser(editorRes.SessionToken)
	defer editorConn.Close(websocket.StatusNormalClosure, "")

	// Single background reader avoids cancelling coder/websocket Read contexts mid-test.
	framesCh := make(chan ServerFrame, 32)
	closeErrCh := make(chan error, 1)
	go func() {
		for {
			_, data, err := editorConn.Read(ctx)
			if err != nil {
				closeErrCh <- err
				return
			}
			var f ServerFrame
			if err := json.Unmarshal(data, &f); err == nil {
				framesCh <- f
			}
		}
	}()

	nextFrame := func() ServerFrame {
		t.Helper()
		select {
		case f := <-framesCh:
			return f
		case err := <-closeErrCh:
			t.Fatalf("unexpected WS close while waiting for frame: %v", err)
			return ServerFrame{}
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for ServerFrame")
			return ServerFrame{}
		}
	}
	_ = readFrame

	// Subscribe to unauthorized Board B -> ERROR FORBIDDEN_BOARD.
	sendJSON(editorConn, ClientFrame{Type: MsgSubscribeBoard, BoardID: boardB.ID})
	f := nextFrame()
	if f.Type != MsgError || f.Code != "FORBIDDEN_BOARD" {
		t.Fatalf("expected ERROR FORBIDDEN_BOARD for unauthorized Board B, got %+v", f)
	}

	// Subscribe to authorized Board A -> SUBSCRIBED.
	sendJSON(editorConn, ClientFrame{Type: MsgSubscribeBoard, BoardID: boardA.ID, SinceSeq: 0})
	f = nextFrame()
	if f.Type != MsgSubscribed || f.BoardID == nil || *f.BoardID != boardA.ID {
		t.Fatalf("expected SUBSCRIBED for Board A, got %+v", f)
	}

	// 3. Owner creates a list & card and assigns editor -> editor receives live BOARD_EVENTs + NOTIFICATION!
	clientID := uuid.New()
	listID := uuid.New()
	cardID := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

	if _, err := syncSvc.ApplyOp(ctx, boardA.ID, ownerRes.User.ID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventListCreated,
		HLC: (hlc.HLC{WallMs: nowMs, Counter: 1}).String(),
		Payload: raw(map[string]any{"listId": listID, "title": "Todo", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("ApplyOp LIST_CREATED: %v", err)
	}
	f = nextFrame()
	if f.Type != MsgBoardEvent || f.Event == nil || f.Event.Seq != 1 || f.Event.Type != model.EventListCreated {
		t.Fatalf("expected live BOARD_EVENT seq=1 LIST_CREATED, got %+v", f)
	}

	if _, err := syncSvc.ApplyOp(ctx, boardA.ID, ownerRes.User.ID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated,
		HLC: (hlc.HLC{WallMs: nowMs, Counter: 2}).String(),
		Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Ship WS", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("ApplyOp CARD_CREATED: %v", err)
	}
	f = nextFrame()
	if f.Type != MsgBoardEvent || f.Event == nil || f.Event.Seq != 2 {
		t.Fatalf("expected live BOARD_EVENT seq=2, got %+v", f)
	}

	if _, err := syncSvc.ApplyOp(ctx, boardA.ID, ownerRes.User.ID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardAssigneeAdded,
		HLC: (hlc.HLC{WallMs: nowMs, Counter: 3}).String(),
		Payload: raw(map[string]any{"cardId": cardID, "assigneeUserId": editorRes.User.ID}),
	}); err != nil {
		t.Fatalf("ApplyOp CARD_ASSIGNEE_ADDED: %v", err)
	}

	// Editor receives both BOARD_EVENT (seq 3) and NOTIFICATION (card_assigned) in either arrival order.
	seenSeq3 := false
	seenNotif := false
	for i := 0; i < 2; i++ {
		fr := nextFrame()
		if fr.Type == MsgBoardEvent && fr.Event != nil && fr.Event.Seq == 3 {
			seenSeq3 = true
		}
		if fr.Type == MsgNotification && fr.Notification != nil && fr.Notification.Type == model.NotificationCardAssigned {
			seenNotif = true
		}
	}
	if !seenSeq3 || !seenNotif {
		t.Fatalf("expected both BOARD_EVENT seq=3 (%v) and NOTIFICATION (%v)", seenSeq3, seenNotif)
	}

	// 4. Role downgrade -> live BOARD_ROLE_CHANGED.
	if _, err := projSvc.UpdateBoardMember(ctx, ownerRes.User.ID, boardA.ID, editorRes.User.ID, model.BoardRoleViewer, false); err != nil {
		t.Fatalf("UpdateBoardMember downgrade: %v", err)
	}
	f = nextFrame()
	if f.Type != MsgBoardRoleChanged || f.Role != model.BoardRoleViewer || f.CanComment == nil || *f.CanComment {
		t.Fatalf("expected BOARD_ROLE_CHANGED viewer canComment=false, got %+v", f)
	}

	// 5. Membership removal -> live BOARD_ACCESS_REVOKED + unsubscribed from subsequent events.
	if err := projSvc.RemoveBoardMember(ctx, ownerRes.User.ID, boardA.ID, editorRes.User.ID); err != nil {
		t.Fatalf("RemoveBoardMember: %v", err)
	}
	f = nextFrame()
	if f.Type != MsgBoardAccessRevoked || f.BoardID == nil || *f.BoardID != boardA.ID {
		t.Fatalf("expected BOARD_ACCESS_REVOKED, got %+v", f)
	}

	// Subsequent mutation on Board A MUST NOT be delivered to editorConn.
	if _, err := syncSvc.ApplyOp(ctx, boardA.ID, ownerRes.User.ID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardUpdated,
		HLC: (hlc.HLC{WallMs: nowMs, Counter: 10}).String(),
		Payload: raw(map[string]any{"cardId": cardID, "title": "Secret Post-Revoke"}),
	}); err != nil {
		t.Fatalf("ApplyOp post-revoke: %v", err)
	}
	select {
	case leaked := <-framesCh:
		t.Fatalf("revoked socket MUST NOT receive subsequent board events, got %+v", leaked)
	case <-time.After(250 * time.Millisecond):
	}

	// 6. User deactivation immediately closes active WS with code 4001.
	if _, err := authSvc.SetUserDeactivated(ctx, ownerRes.User.ID, editorRes.User.ID, true); err != nil {
		t.Fatalf("SetUserDeactivated: %v", err)
	}
	select {
	case closeErr := <-closeErrCh:
		if websocket.CloseStatus(closeErr) != websocket.StatusCode(CloseCodeSessionRevoked) {
			t.Fatalf("expected close status 4001 on deactivation, got status=%d err=%v", websocket.CloseStatus(closeErr), closeErr)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for WebSocket close 4001 on deactivation")
	}

	// 7. Verify /readyz returns 200 and Prometheus metrics handler exposes expected metrics.
	readyResp, err := http.Get(ts.URL + "/readyz")
	if err != nil || readyResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /readyz failed: resp=%v err=%v", readyResp, err)
	}
	readyResp.Body.Close()

	mRec := httptest.NewRecorder()
	reg.Handler().ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	mBody := mRec.Body.String()
	if !strings.Contains(mBody, "kanban_sync_ops_total{outcome=\"won\"} 4") || !strings.Contains(mBody, "kanban_ws_connections") {
		t.Fatalf("unexpected /metrics output:\n%s", mBody)
	}
}

func TestSlowClientEvictionDoesNotBlockHealthyClients(t *testing.T) {
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	hub := NewHub(logger, nil)

	boardID := uuid.New()
	userSlow := uuid.New()
	userFast := uuid.New()

	evicted := false
	slowClient := &Client{
		hub:    hub,
		userID: userSlow,
		send:   make(chan []byte, 1),
		boards: map[uuid.UUID]struct{}{boardID: {}},
		cancel: func() { evicted = true },
	}
	fastClient := &Client{
		hub:    hub,
		userID: userFast,
		send:   make(chan []byte, SendBufferSize),
		boards: map[uuid.UUID]struct{}{boardID: {}},
	}

	// Register directly into hub maps without a live net.Conn (note: evict won't touch conn if nil? guard conn != nil!).
	hub.byUser[userSlow] = map[*Client]struct{}{slowClient: {}}
	hub.byUser[userFast] = map[*Client]struct{}{fastClient: {}}
	hub.byBoard[boardID] = map[*Client]struct{}{slowClient: {}, fastClient: {}}

	// Fill slowClient's tiny buffer so the next broadcast overflows and evicts it.
	slowClient.send <- []byte("backlog")

	hub.BroadcastBoardEvent(boardID, model.BoardEvent{
		BoardID: boardID,
		Seq:     1,
		Type:    model.EventCardCreated,
		Payload: json.RawMessage(`{}`),
	})

	if !evicted {
		t.Fatal("expected slow client cancel/eviction to be triggered")
	}
	if len(fastClient.send) != 1 {
		t.Fatalf("healthy client should still receive broadcast, len=%d", len(fastClient.send))
	}
}

func TestHubMaxBoardsPerConnLimit(t *testing.T) {
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	hub := NewHub(logger, nil)

	client, err := hub.Register(nil, uuid.New(), uuid.New(), func() {})
	if err != nil {
		t.Fatalf("Register: %v", err)
	}
	defer hub.Unregister(client)

	for i := 0; i < MaxBoardsPerConn; i++ {
		if err := hub.SubscribeBoard(client, uuid.New()); err != nil {
			t.Fatalf("SubscribeBoard %d unexpected error: %v", i, err)
		}
	}
	if err := hub.SubscribeBoard(client, uuid.New()); err != ErrTooManySubscriptions {
		t.Fatalf("expected ErrTooManySubscriptions on %d+1 board, got %v", MaxBoardsPerConn, err)
	}
}

func TestListenerCatchUpSubscribedBoardsOnReconnect(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PG LISTEN reconnect catch-up test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp: %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		t.Fatalf("truncate: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`) })

	var ownerID uuid.UUID
	_ = pool.QueryRow(ctx, `INSERT INTO users (email, name, password_hash) VALUES ('recon@example.com', 'Recon', '$argon2id$v=19$m=65536,t=3,p=2$d$d') RETURNING id`).Scan(&ownerID)
	projSvc := projects.NewService(pool)
	syncSvc := syncpkg.NewService(pool, nil)
	proj, _ := projSvc.CreateProject(ctx, ownerID, "Reconnect Proj", nil)
	board, _ := projSvc.CreateBoard(ctx, ownerID, proj.ID, "Reconnect Board")

	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	hub := NewHub(logger, nil)
	listener := NewListener(dsn, pool, hub, nil, logger)

	// Register a subscribed client at watermark 0 without starting LISTEN loop (simulating disconnected LISTEN).
	c, _ := hub.Register(nil, ownerID, uuid.New(), func() {})
	defer hub.Unregister(c)
	_ = hub.SubscribeBoard(c, board.ID)
	listener.InitBoardWatermark(board.ID, 0)

	// Commit an event while LISTEN is down.
	raw, _ := json.Marshal(map[string]any{"listId": uuid.New(), "title": "Committed While Down", "position": 65536.0})
	if _, err := syncSvc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventListCreated,
		HLC: (hlc.HLC{WallMs: time.Now().UTC().UnixMilli(), Counter: 1}).String(), Payload: raw,
	}); err != nil {
		t.Fatalf("ApplyOp: %v", err)
	}

	// Simulate reconnect catch-up sweep -> subscribed client must immediately receive seq=1!
	listener.CatchUpSubscribedBoards(ctx)

	select {
	case msg := <-c.send:
		var f ServerFrame
		if err := json.Unmarshal(msg, &f); err != nil || f.Type != MsgBoardEvent || f.Event == nil || f.Event.Seq != 1 {
			t.Fatalf("expected caught-up BOARD_EVENT seq=1, got %s", string(msg))
		}
	default:
		t.Fatal("expected CatchUpSubscribedBoards to push missed event seq=1 to subscribed client")
	}
}

func TestPasswordChangeAndRevokeOthersEvictOnlyOtherSessionsWS(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL + WebSocket integration test")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrateUp(ctx, pool); err != nil {
		t.Fatalf("MigrateUp() error = %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
	})

	const appOrigin = "http://localhost:5173"
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	authSvc := auth.NewService(pool, appOrigin, false)
	projSvc := projects.NewService(pool)
	syncSvc := syncpkg.NewService(pool, nil)
	notifSvc := notifications.NewService(pool)

	hub := NewHub(logger, nil)
	listener := NewListener(dsn, pool, hub, notifSvc, logger)
	go listener.Start(ctx)

	deadline := time.Now().Add(3 * time.Second)
	for !listener.Healthy() && time.Now().Before(deadline) {
		time.Sleep(25 * time.Millisecond)
	}
	if !listener.Healthy() {
		t.Fatal("PG LISTEN listener did not become healthy in time")
	}

	wsHandler := NewWSHandler(hub, listener, pool, authSvc, appOrigin, false, logger)
	router := api.NewRouter(api.RouterDeps{
		Config:          config.Config{DatabaseURL: dsn, AppOrigin: appOrigin},
		Pool:            pool,
		AuthService:     authSvc,
		ProjectsService: projSvc,
		SyncService:     syncSvc,
		WSHandler:       wsHandler,
		Logger:          logger,
	})
	ts := httptest.NewServer(router)
	defer ts.Close()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"

	// Create user with two sessions: S1 (kept) and S2 (evicted).
	s1, err := authSvc.BootstrapAdmin(ctx, "multi-device@example.com", "Multi", "multi-device-pass-1", "Chrome/Linux", true)
	if err != nil {
		t.Fatalf("BootstrapAdmin: %v", err)
	}
	s2, err := authSvc.Login(ctx, "multi-device@example.com", "multi-device-pass-1", "Safari/iOS")
	if err != nil {
		t.Fatalf("Login s2: %v", err)
	}

	proj, _ := projSvc.CreateProject(ctx, s1.User.ID, "Devices Project", nil)
	board, _ := projSvc.CreateBoard(ctx, s1.User.ID, proj.ID, "Devices Board")

	dial := func(token string) (*websocket.Conn, chan ServerFrame, chan error) {
		t.Helper()
		c, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
			HTTPHeader: http.Header{
				"Origin": {appOrigin},
				"Cookie": {auth.DevSessionCookieName + "=" + token},
			},
		})
		if err != nil {
			t.Fatalf("websocket.Dial failed: %v", err)
		}
		frames := make(chan ServerFrame, 16)
		closed := make(chan error, 1)
		go func() {
			for {
				_, data, err := c.Read(ctx)
				if err != nil {
					closed <- err
					return
				}
				var f ServerFrame
				if json.Unmarshal(data, &f) == nil {
					frames <- f
				}
			}
		}()
		return c, frames, closed
	}

	ws1, ws1Frames, ws1Closed := dial(s1.SessionToken)
	defer ws1.Close(websocket.StatusNormalClosure, "")
	ws2, _, ws2Closed := dial(s2.SessionToken)
	defer ws2.Close(websocket.StatusNormalClosure, "")

	// Subscribe ws1 to board so we can verify it still receives live events after password change.
	subBytes, _ := json.Marshal(ClientFrame{Type: MsgSubscribeBoard, BoardID: board.ID, SinceSeq: 0})
	if err := ws1.Write(ctx, websocket.MessageText, subBytes); err != nil {
		t.Fatalf("ws1 subscribe: %v", err)
	}
	select {
	case f := <-ws1Frames:
		if f.Type != MsgSubscribed {
			t.Fatalf("expected SUBSCRIBED on ws1, got %+v", f)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SUBSCRIBED on ws1")
	}

	// Change password from S1 -> ws2 MUST close with 4001 while ws1 stays alive!
	principalS1 := auth.SessionPrincipal{SessionID: s1.SessionID, User: s1.User}
	if _, revoked, err := authSvc.ChangeMyPassword(ctx, principalS1, "multi-device-pass-1", "multi-device-pass-2", "Chrome/Linux"); err != nil || revoked != 1 {
		t.Fatalf("ChangeMyPassword = (revoked=%d, err=%v), want (1, nil)", revoked, err)
	}

	select {
	case closeErr := <-ws2Closed:
		if websocket.CloseStatus(closeErr) != websocket.StatusCode(CloseCodeSessionRevoked) {
			t.Fatalf("expected ws2 close 4001 on password change, got status=%d err=%v", websocket.CloseStatus(closeErr), closeErr)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for ws2 close 4001")
	}

	// Confirm ws1 did NOT close and still receives live board events.
	raw, _ := json.Marshal(map[string]any{"listId": uuid.New(), "title": "After Password Rotation", "position": 65536.0})
	if _, err := syncSvc.ApplyOp(ctx, board.ID, s1.User.ID, model.OpRequest{
		OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventListCreated,
		HLC: (hlc.HLC{WallMs: time.Now().UTC().UnixMilli(), Counter: 1}).String(), Payload: raw,
	}); err != nil {
		t.Fatalf("ApplyOp: %v", err)
	}
	select {
	case f := <-ws1Frames:
		if f.Type != MsgBoardEvent || f.Event == nil || f.Event.Seq != 1 {
			t.Fatalf("expected live BOARD_EVENT seq=1 on ws1, got %+v", f)
		}
	case err := <-ws1Closed:
		t.Fatalf("ws1 MUST stay open on in-place session rotation, closed with: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for live BOARD_EVENT on ws1")
	}

	// Now open S3, call RevokeOtherUserSessions from S1 -> ws3 closes with 4001 while ws1 remains open.
	s3, err := authSvc.Login(ctx, "multi-device@example.com", "multi-device-pass-2", "Firefox/Windows")
	if err != nil {
		t.Fatalf("Login s3: %v", err)
	}
	ws3, _, ws3Closed := dial(s3.SessionToken)
	defer ws3.Close(websocket.StatusNormalClosure, "")

	if revoked, err := authSvc.RevokeOtherUserSessions(ctx, principalS1); err != nil || revoked != 1 {
		t.Fatalf("RevokeOtherUserSessions = (%d, %v), want (1, nil)", revoked, err)
	}
	select {
	case closeErr := <-ws3Closed:
		if websocket.CloseStatus(closeErr) != websocket.StatusCode(CloseCodeSessionRevoked) {
			t.Fatalf("expected ws3 close 4001 on RevokeOtherUserSessions, got status=%d err=%v", websocket.CloseStatus(closeErr), closeErr)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for ws3 close 4001")
	}
	select {
	case err := <-ws1Closed:
		t.Fatalf("ws1 MUST stay open on RevokeOtherUserSessions, closed with: %v", err)
	case <-time.After(150 * time.Millisecond):
	}
}
