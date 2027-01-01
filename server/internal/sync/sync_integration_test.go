package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	gosync "sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
)

func setupSyncTestEnv(t *testing.T) (*pgxpool.Pool, string, *Service, *projects.Service) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL sync integration test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	if err := db.MigrateUp(ctx, pool); err != nil {
		pool.Close()
		t.Fatalf("MigrateUp() error = %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		pool.Close()
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
		pool.Close()
	})
	return pool, dsn, NewService(pool, nil), projects.NewService(pool)
}

func createSyncTestUser(t *testing.T, pool *pgxpool.Pool, email, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := pool.QueryRow(context.Background(), `
		INSERT INTO users (email, name, password_hash)
		VALUES ($1, $2, '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy')
		RETURNING id
	`, email, name).Scan(&id)
	if err != nil {
		t.Fatalf("insert user %s: %v", email, err)
	}
	return id
}

func mustRaw(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	return b
}

func TestSyncIdempotencyConcurrencyAndPerFieldLWW(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	baseNow := time.Date(2026, 12, 27, 15, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return baseNow }

	owner := createSyncTestUser(t, pool, "owner@example.com", "Owner")
	editor := createSyncTestUser(t, pool, "editor@example.com", "Editor")
	proj, err := projSvc.CreateProject(ctx, owner, "Sync Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	boardA, err := projSvc.CreateBoard(ctx, owner, proj.ID, "Board A")
	if err != nil {
		t.Fatalf("CreateBoard A: %v", err)
	}
	boardB, err := projSvc.CreateBoard(ctx, owner, proj.ID, "Board B")
	if err != nil {
		t.Fatalf("CreateBoard B: %v", err)
	}
	if _, err := projSvc.UpsertBoardMember(ctx, owner, boardA.ID, &editor, "", model.BoardRoleEditor, true); err != nil {
		t.Fatalf("add editor to boardA: %v", err)
	}

	client1 := uuid.New()
	listA1 := uuid.New()
	listA2 := uuid.New()
	listB1 := uuid.New()
	cardID := uuid.New()
	sharedOpID := uuid.New()

	// 1. Create listA1, retry same opId on boardA -> alreadyProcessed=true,
	//    use same opId on boardB -> succeeds (board-scoped processed_ops).
	h1 := (hlc.HLC{WallMs: baseNow.UnixMilli(), Counter: 1}).String()
	resp, err := svc.ApplyOp(ctx, boardA.ID, owner, model.OpRequest{
		OpID:     sharedOpID,
		ClientID: client1,
		Type:     model.EventListCreated,
		HLC:      h1,
		Payload:  mustRaw(t, map[string]any{"listId": listA1, "title": "Todo", "position": 65536.0}),
	})
	if err != nil || resp.Won == nil || !*resp.Won || len(resp.Events) != 1 || resp.Events[0].Seq != 1 {
		t.Fatalf("create listA1 unexpected: resp=%+v err=%v", resp, err)
	}

	dupResp, err := svc.ApplyOp(ctx, boardA.ID, owner, model.OpRequest{
		OpID:     sharedOpID,
		ClientID: client1,
		Type:     model.EventListCreated,
		HLC:      h1,
		Payload:  mustRaw(t, map[string]any{"listId": listA1, "title": "Todo", "position": 65536.0}),
	})
	if err != nil || !dupResp.AlreadyProcessed {
		t.Fatalf("duplicate opId expected alreadyProcessed=true, got %+v err=%v", dupResp, err)
	}

	otherBoardResp, err := svc.ApplyOp(ctx, boardB.ID, owner, model.OpRequest{
		OpID:     sharedOpID,
		ClientID: client1,
		Type:     model.EventListCreated,
		HLC:      h1,
		Payload:  mustRaw(t, map[string]any{"listId": listB1, "title": "Other Board List", "position": 65536.0}),
	})
	if err != nil || otherBoardResp.AlreadyProcessed || otherBoardResp.Won == nil || !*otherBoardResp.Won {
		t.Fatalf("same opId on different board must succeed: resp=%+v err=%v", otherBoardResp, err)
	}

	// Create second list & starter card on boardA.
	h2 := (hlc.HLC{WallMs: baseNow.UnixMilli(), Counter: 2}).String()
	if _, err := svc.ApplyOp(ctx, boardA.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: client1, Type: model.EventListCreated, HLC: h2,
		Payload: mustRaw(t, map[string]any{"listId": listA2, "title": "Doing", "position": 131072.0}),
	}); err != nil {
		t.Fatalf("create listA2: %v", err)
	}
	h3 := (hlc.HLC{WallMs: baseNow.UnixMilli(), Counter: 3}).String()
	if _, err := svc.ApplyOp(ctx, boardA.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: client1, Type: model.EventCardCreated, HLC: h3,
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "listId": listA1, "title": "Initial", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create card: %v", err)
	}

	// 2. Concurrent goroutines racing CARD_MOVED, title updates, and description updates on the same card!
	const workers = 10
	var wg gosync.WaitGroup
	errCh := make(chan error, workers*2)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			cID := uuid.New()
			actor := owner
			if idx%2 == 1 {
				actor = editor
			}
			// Concurrent move
			moveHLC := (hlc.HLC{WallMs: baseNow.UnixMilli() + int64(idx+10), Counter: 0}).String()
			_, err := svc.ApplyOp(ctx, boardA.ID, actor, model.OpRequest{
				OpID: uuid.New(), ClientID: cID, Type: model.EventCardMoved, HLC: moveHLC,
				Payload: mustRaw(t, map[string]any{
					"cardId":   cardID,
					"listId":   listA2,
					"position": 65536.0 + float64(idx*100),
				}),
			})
			if err != nil {
				errCh <- fmt.Errorf("move worker %d: %w", idx, err)
			}
			// Concurrent independent title/description update
			updHLC := (hlc.HLC{WallMs: baseNow.UnixMilli() + int64(idx+10), Counter: 1}).String()
			payload := map[string]any{"cardId": cardID}
			if idx%2 == 0 {
				payload["title"] = fmt.Sprintf("Title-%d", idx)
			} else {
				payload["description"] = fmt.Sprintf("Desc-%d", idx)
			}
			_, err = svc.ApplyOp(ctx, boardA.ID, actor, model.OpRequest{
				OpID: uuid.New(), ClientID: cID, Type: model.EventCardUpdated, HLC: updHLC,
				Payload: mustRaw(t, payload),
			})
			if err != nil {
				errCh <- fmt.Errorf("update worker %d: %w", idx, err)
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent race error: %v", err)
	}

	// Verify contiguous seq (1..lastSeq) and clean per-field convergence (title from idx=8, desc from idx=9, move from idx=9).
	snap, err := svc.GetBoardSnapshot(ctx, boardA.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	page, err := svc.GetBoardEvents(ctx, boardA.ID, owner, 0, 500)
	if err != nil {
		t.Fatalf("GetBoardEvents: %v", err)
	}
	if int64(len(page.Events)) != snap.LastSeq {
		t.Fatalf("non-contiguous event log: len(events)=%d, lastSeq=%d", len(page.Events), snap.LastSeq)
	}
	for i, ev := range page.Events {
		if ev.Seq != int64(i+1) {
			t.Fatalf("gap at index %d: got seq=%d, want %d", i, ev.Seq, i+1)
		}
	}
	if len(snap.Cards) != 1 {
		t.Fatalf("expected 1 card, got %d", len(snap.Cards))
	}
	card := snap.Cards[0]
	if card.Title != "Title-8" {
		t.Fatalf("expected winning even-worker title Title-8, got %q", card.Title)
	}
	if card.Description == nil || *card.Description != "Desc-9" {
		t.Fatalf("expected winning odd-worker description Desc-9, got %v", card.Description)
	}
	if card.ListID != listA2 || card.Position != 65536.0+900.0 {
		t.Fatalf("expected winning move placement (listA2, 66436), got (%s, %f)", card.ListID, card.Position)
	}
}

func TestHLCClampingTombstonesRebalanceAndWakeupPayload(t *testing.T) {
	pool, dsn, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	now := time.Date(2026, 12, 27, 16, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }

	owner := createSyncTestUser(t, pool, "owner2@example.com", "Owner")
	proj, _ := projSvc.CreateProject(ctx, owner, "Skew & Rebalance", nil)
	board, _ := projSvc.CreateBoard(ctx, owner, proj.ID, "Board")
	clientID := uuid.New()
	list1, list2 := uuid.New(), uuid.New()
	card1, card2, card3 := uuid.New(), uuid.New(), uuid.New()

	// Listen for wake-up-only pg_notify on board_events.
	listenConn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatalf("connect listener: %v", err)
	}
	defer listenConn.Close(ctx)
	if _, err := listenConn.Exec(ctx, `LISTEN board_events`); err != nil {
		t.Fatalf("LISTEN board_events: %v", err)
	}

	// Setup lists & cards.
	baseHLC := (hlc.HLC{WallMs: now.UnixMilli(), Counter: 1}).String()
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventListCreated, HLC: baseHLC,
		Payload: mustRaw(t, map[string]any{"listId": list1, "title": "L1", "position": 65536.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventListCreated, HLC: baseHLC,
		Payload: mustRaw(t, map[string]any{"listId": list2, "title": "L2", "position": 131072.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated, HLC: baseHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card1, "listId": list1, "title": "C1", "position": 100.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated, HLC: baseHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card2, "listId": list1, "title": "C2", "position": 200.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardCreated, HLC: baseHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card3, "listId": list1, "title": "C3", "position": 300.0}),
	})

	// 1. Stale clock (> 30d old) rejected with ErrClockTooStale.
	staleHLC := (hlc.HLC{WallMs: now.Add(-31 * 24 * time.Hour).UnixMilli(), Counter: 0}).String()
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardUpdated, HLC: staleHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card1, "title": "Too Old"}),
	}); !errors.Is(err, ErrClockTooStale) {
		t.Fatalf("expected ErrClockTooStale, got %v", err)
	}

	// 2. Spoofed future clock (+1 hour) is clamped to serverNow + 5s so an honest edit 6s later beats it!
	spoofedHLC := (hlc.HLC{WallMs: now.Add(time.Hour).UnixMilli(), Counter: 99}).String()
	resp, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardUpdated, HLC: spoofedHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card1, "title": "Spoofed Future"}),
	})
	if err != nil || resp.Won == nil || !*resp.Won {
		t.Fatalf("clamped future op failed: resp=%+v err=%v", resp, err)
	}
	now = now.Add(6 * time.Second)
	honestHLC := (hlc.HLC{WallMs: now.UnixMilli(), Counter: 0}).String()
	resp, err = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardUpdated, HLC: honestHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card1, "title": "Honest Later"}),
	})
	if err != nil || resp.Won == nil || !*resp.Won {
		t.Fatalf("honest op 6s later MUST beat clamped +1h spoofed op: resp=%+v err=%v", resp, err)
	}

	// 3. Rebalance triggered at gap < 0.0001 MUST NOT bump placement_hlc on untouched siblings!
	var origCard1PlacementHLC int64
	if err := pool.QueryRow(ctx, `SELECT placement_hlc FROM cards WHERE id = $1`, card1).Scan(&origCard1PlacementHLC); err != nil {
		t.Fatalf("query card1 placement_hlc: %v", err)
	}

	moveHLC := (hlc.HLC{WallMs: now.UnixMilli(), Counter: 5}).String()
	rebalResp, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardMoved, HLC: moveHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card2, "listId": list1, "position": 100.00005}),
	})
	if err != nil || rebalResp.Won == nil || !*rebalResp.Won || len(rebalResp.Events) != 2 {
		t.Fatalf("expected CARD_MOVED + LIST_REBALANCED (2 events), got resp=%+v err=%v", rebalResp, err)
	}
	if rebalResp.Events[1].Type != model.EventListRebalanced {
		t.Fatalf("second event = %s, want LIST_REBALANCED", rebalResp.Events[1].Type)
	}

	var afterCard1PlacementHLC int64
	var afterPos1, afterPos2, afterPos3 float64
	_ = pool.QueryRow(ctx, `SELECT placement_hlc, position FROM cards WHERE id = $1`, card1).Scan(&afterCard1PlacementHLC, &afterPos1)
	_ = pool.QueryRow(ctx, `SELECT position FROM cards WHERE id = $1`, card2).Scan(&afterPos2)
	_ = pool.QueryRow(ctx, `SELECT position FROM cards WHERE id = $1`, card3).Scan(&afterPos3)
	if afterCard1PlacementHLC != origCard1PlacementHLC {
		t.Fatalf("rebalance MUST NOT bump placement_hlc: before=%d after=%d", origCard1PlacementHLC, afterCard1PlacementHLC)
	}
	if afterPos1 != 65536 || afterPos2 != 131072 || afterPos3 != 196608 {
		t.Fatalf("unexpected rebalanced positions: %f, %f, %f", afterPos1, afterPos2, afterPos3)
	}

	// Verify pg_notify wake-up payload size is strictly < 100 bytes.
	waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	notif, err := listenConn.WaitForNotification(waitCtx)
	if err != nil {
		t.Fatalf("WaitForNotification(board_events) error = %v", err)
	}
	if len(notif.Payload) >= 100 {
		t.Fatalf("pg_notify wake-up payload too large (%d bytes): %s", len(notif.Payload), notif.Payload)
	}

	// 4. Delete-wins tombstones & moving into soft-deleted list loses.
	delHLC := (hlc.HLC{WallMs: now.UnixMilli(), Counter: 10}).String()
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardDeleted, HLC: delHLC,
		Payload: mustRaw(t, map[string]any{"cardId": card3}),
	}); err != nil {
		t.Fatalf("delete card3: %v", err)
	}
	futureAfterDel := (hlc.HLC{WallMs: now.UnixMilli(), Counter: 20}).String()
	staleUpd, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardUpdated, HLC: futureAfterDel,
		Payload: mustRaw(t, map[string]any{"cardId": card3, "title": "Zombie Edit"}),
	})
	if err != nil || staleUpd.Won == nil || *staleUpd.Won || staleUpd.Reason != ReasonEntityDeleted {
		t.Fatalf("edit on deleted card must lose with ENTITY_DELETED, got %+v err=%v", staleUpd, err)
	}

	// Soft-delete list2, then try moving card1 into list2 -> PARENT_DELETED.
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventListDeleted, HLC: futureAfterDel,
		Payload: mustRaw(t, map[string]any{"listId": list2}),
	})
	moveIntoDeleted, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: clientID, Type: model.EventCardMoved, HLC: futureAfterDel,
		Payload: mustRaw(t, map[string]any{"cardId": card1, "listId": list2, "position": 65536.0}),
	})
	if err != nil || moveIntoDeleted.Won == nil || *moveIntoDeleted.Won || moveIntoDeleted.Reason != ReasonParentDeleted {
		t.Fatalf("move into deleted list must lose with PARENT_DELETED, got %+v err=%v", moveIntoDeleted, err)
	}
}

func TestLWWElementSetCollaborationChecklistsAndCommentRBAC(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	now := time.Date(2026, 12, 27, 17, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }

	owner := createSyncTestUser(t, pool, "owner3@example.com", "Owner")
	viewerComment := createSyncTestUser(t, pool, "viewer-c@example.com", "Viewer Commenter")
	viewerQuiet := createSyncTestUser(t, pool, "viewer-q@example.com", "Viewer Quiet")
	outsider := createSyncTestUser(t, pool, "outsider@example.com", "Outsider")

	proj, _ := projSvc.CreateProject(ctx, owner, "Collab", nil)
	board, _ := projSvc.CreateBoard(ctx, owner, proj.ID, "Collab Board")
	_, _ = projSvc.UpsertBoardMember(ctx, owner, board.ID, &viewerComment, "", model.BoardRoleViewer, true)
	_, _ = projSvc.UpsertBoardMember(ctx, owner, board.ID, &viewerQuiet, "", model.BoardRoleViewer, false)

	cid := uuid.New()
	listID, cardID, labelID := uuid.New(), uuid.New(), uuid.New()
	tlID, taskID, commentID := uuid.New(), uuid.New(), uuid.New()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: now.UnixMilli(), Counter: c}).String() }

	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: mustRaw(t, map[string]any{"listId": listID, "title": "Backlog", "position": 65536.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "listId": listID, "title": "Feature", "position": 65536.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventLabelCreated, HLC: hlcAt(3),
		Payload: mustRaw(t, map[string]any{"labelId": labelID, "name": "Urgent", "color": "#EF4444", "position": 65536.0}),
	})

	// 1. LWW-Element-Set on card_labels: attach(4) -> detach(6) -> stale attach(5) loses -> re-attach(7) wins!
	r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardLabelAttached, HLC: hlcAt(4),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "labelId": labelID}),
	})
	if err != nil || !*r.Won {
		t.Fatalf("attach label(4) failed: %+v %v", r, err)
	}
	r, err = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardLabelDetached, HLC: hlcAt(6),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "labelId": labelID}),
	})
	if err != nil || !*r.Won {
		t.Fatalf("detach label(6) failed: %+v %v", r, err)
	}
	r, err = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardLabelAttached, HLC: hlcAt(5),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "labelId": labelID}),
	})
	if err != nil || *r.Won || r.Reason != ReasonLWWStale {
		t.Fatalf("stale attach(5) must lose LWW: %+v %v", r, err)
	}
	r, err = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardLabelAttached, HLC: hlcAt(7),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "labelId": labelID}),
	})
	if err != nil || !*r.Won {
		t.Fatalf("re-attach label(7) must succeed: %+v %v", r, err)
	}

	// 2. card_assignees rejects non-member outsider, accepts board member and creates card_assigned notification.
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardAssigneeAdded, HLC: hlcAt(8),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "assigneeUserId": outsider}),
	}); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("assigning non-member must fail ErrInvalidPayload, got %v", err)
	}
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardAssigneeAdded, HLC: hlcAt(9),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "assigneeUserId": viewerComment}),
	}); err != nil || !*r.Won {
		t.Fatalf("assigning board member failed: %+v %v", r, err)
	}

	// 3. Checklist + task creation & toggle.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListCreated, HLC: hlcAt(10),
		Payload: mustRaw(t, map[string]any{"taskListId": tlID, "cardId": cardID, "name": "Launch", "position": 65536.0}),
	}); err != nil || !*r.Won {
		t.Fatalf("create task_list: %+v %v", r, err)
	}
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventTaskCreated, HLC: hlcAt(11),
		Payload: mustRaw(t, map[string]any{"taskId": taskID, "taskListId": tlID, "name": "Write tests", "position": 65536.0}),
	}); err != nil || !*r.Won {
		t.Fatalf("create task: %+v %v", r, err)
	}
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventTaskUpdated, HLC: hlcAt(12),
		Payload: mustRaw(t, map[string]any{"taskId": taskID, "isCompleted": true}),
	}); err != nil || !*r.Won {
		t.Fatalf("complete task: %+v %v", r, err)
	}

	// 4. Viewer RBAC enforcement & comment notifications.
	if _, err := svc.ApplyOp(ctx, board.ID, viewerComment, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(13),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "title": "Viewer Hack"}),
	}); !errors.Is(err, ErrForbiddenBoardWrite) {
		t.Fatalf("viewer card edit expected ErrForbiddenBoardWrite, got %v", err)
	}
	if _, err := svc.ApplyOp(ctx, board.ID, viewerQuiet, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(14),
		Payload: mustRaw(t, map[string]any{"commentId": uuid.New(), "cardId": cardID, "body": "Quiet viewer"}),
	}); !errors.Is(err, ErrForbiddenComment) {
		t.Fatalf("quiet viewer comment expected ErrForbiddenComment, got %v", err)
	}

	// Commenting viewer posts a comment mentioning @owner3@example.com.
	if r, err := svc.ApplyOp(ctx, board.ID, viewerComment, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(15),
		Payload: mustRaw(t, map[string]any{"commentId": commentID, "cardId": cardID, "body": "Hey @owner3@example.com looks good!"}),
	}); err != nil || !*r.Won {
		t.Fatalf("commenting viewer create comment failed: %+v %v", r, err)
	}

	// Owner CANNOT edit viewerComment's comment (author-only), CAN delete it.
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentUpdated, HLC: hlcAt(16),
		Payload: mustRaw(t, map[string]any{"commentId": commentID, "body": "Owner overwrite"}),
	}); !errors.Is(err, ErrForbiddenComment) {
		t.Fatalf("owner editing another user's comment expected ErrForbiddenComment, got %v", err)
	}
	// Author CAN edit own comment.
	if r, err := svc.ApplyOp(ctx, board.ID, viewerComment, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentUpdated, HLC: hlcAt(17),
		Payload: mustRaw(t, map[string]any{"commentId": commentID, "body": "Updated by author"}),
	}); err != nil || !*r.Won {
		t.Fatalf("author edit own comment failed: %+v %v", r, err)
	}
	// Quiet viewer CANNOT delete viewerComment's comment.
	if _, err := svc.ApplyOp(ctx, board.ID, viewerQuiet, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentDeleted, HLC: hlcAt(18),
		Payload: mustRaw(t, map[string]any{"commentId": commentID}),
	}); !errors.Is(err, ErrForbiddenComment) {
		t.Fatalf("non-author viewer delete expected ErrForbiddenComment, got %v", err)
	}
	// Board owner CAN delete viewerComment's comment.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentDeleted, HLC: hlcAt(19),
		Payload: mustRaw(t, map[string]any{"commentId": commentID}),
	}); err != nil || !*r.Won {
		t.Fatalf("owner delete comment failed: %+v %v", r, err)
	}

	// Verify snapshot reflects active labels, assignees, checklists, tasks, and excludes deleted comment.
	snap, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	if len(snap.Labels) != 1 || len(snap.CardLabels) != 1 || len(snap.CardAssignees) != 1 ||
		len(snap.TaskLists) != 1 || len(snap.Tasks) != 1 || !snap.Tasks[0].IsCompleted || len(snap.Comments) != 0 {
		t.Fatalf("unexpected snapshot state: labels=%d cl=%d ca=%d tl=%d tasks=%d comments=%d",
			len(snap.Labels), len(snap.CardLabels), len(snap.CardAssignees), len(snap.TaskLists), len(snap.Tasks), len(snap.Comments))
	}

	// Verify card_assigned (for viewerComment) and card_mentioned (for owner) notifications were persisted.
	var mentionCount, assignCount int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND type = 'card_mentioned'`, owner).Scan(&mentionCount)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND type = 'card_assigned'`, viewerComment).Scan(&assignCount)
	if mentionCount != 1 || assignCount != 1 {
		t.Fatalf("expected 1 card_mentioned and 1 card_assigned notification, got mention=%d assign=%d", mentionCount, assignCount)
	}
}

func TestCascadingSoftDeletesPreventOrphansAndResurrection(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	owner := createSyncTestUser(t, pool, "cascade-owner@example.com", "Cascade Owner")
	proj, _ := projSvc.CreateProject(ctx, owner, "Cascade Project", nil)
	board, _ := projSvc.CreateBoard(ctx, owner, proj.ID, "Cascade Board")

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }

	listA := uuid.New()
	listB := uuid.New()
	cardInA := uuid.New()
	cardInB := uuid.New()
	taskListInA := uuid.New()
	taskInA := uuid.New()
	taskListInB := uuid.New()
	taskInB := uuid.New()
	commentInA := uuid.New()

	seedOps := []model.OpRequest{
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1), Payload: mustRaw(t, map[string]any{"listId": listA, "title": "List A", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(2), Payload: mustRaw(t, map[string]any{"listId": listB, "title": "List B", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(3), Payload: mustRaw(t, map[string]any{"cardId": cardInA, "listId": listA, "title": "Card A", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(4), Payload: mustRaw(t, map[string]any{"cardId": cardInB, "listId": listB, "title": "Card B", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListCreated, HLC: hlcAt(5), Payload: mustRaw(t, map[string]any{"taskListId": taskListInA, "cardId": cardInA, "name": "Checklist A", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskCreated, HLC: hlcAt(6), Payload: mustRaw(t, map[string]any{"taskId": taskInA, "taskListId": taskListInA, "name": "Task A", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListCreated, HLC: hlcAt(7), Payload: mustRaw(t, map[string]any{"taskListId": taskListInB, "cardId": cardInB, "name": "Checklist B", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskCreated, HLC: hlcAt(8), Payload: mustRaw(t, map[string]any{"taskId": taskInB, "taskListId": taskListInB, "name": "Link to A", "linkedCardId": cardInA, "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(9), Payload: mustRaw(t, map[string]any{"commentId": commentInA, "cardId": cardInA, "body": "Comment A"})},
	}
	for i, op := range seedOps {
		if r, err := svc.ApplyOp(ctx, board.ID, owner, op); err != nil || !*r.Won {
			t.Fatalf("seed op %d failed: %+v %v", i, r, err)
		}
	}

	// Delete List A -> must cascade deleted_at to cardInA, taskListInA, taskInA, commentInA, and clear taskInB.linked_card_id.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListDeleted, HLC: hlcAt(10),
		Payload: mustRaw(t, map[string]any{"listId": listA}),
	}); err != nil || !*r.Won {
		t.Fatalf("LIST_DELETED failed: %+v %v", r, err)
	}

	// Offline CARD_UPDATED on cardInA MUST lose with ENTITY_DELETED.
	resUpd, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(11),
		Payload: mustRaw(t, map[string]any{"cardId": cardInA, "title": "Ghost Edit"}),
	})
	if err != nil || *resUpd.Won || resUpd.Reason != ReasonEntityDeleted {
		t.Fatalf("expected offline CARD_UPDATED on deleted list's card to lose with ENTITY_DELETED, got %+v err=%v", resUpd, err)
	}

	// Offline CARD_MOVED from deleted List A into active List B MUST NOT resurrect cardInA!
	resMov, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardMoved, HLC: hlcAt(12),
		Payload: mustRaw(t, map[string]any{"cardId": cardInA, "listId": listB, "position": 131072.0}),
	})
	if err != nil || *resMov.Won || resMov.Reason != ReasonEntityDeleted {
		t.Fatalf("expected offline CARD_MOVED resurrection attempt to lose with ENTITY_DELETED, got %+v err=%v", resMov, err)
	}

	// Offline TASK_UPDATED on taskInA MUST lose with ENTITY_DELETED.
	resTask, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventTaskUpdated, HLC: hlcAt(13),
		Payload: mustRaw(t, map[string]any{"taskId": taskInA, "isCompleted": true}),
	})
	if err != nil || *resTask.Won || resTask.Reason != ReasonEntityDeleted {
		t.Fatalf("expected offline TASK_UPDATED on cascaded task to lose with ENTITY_DELETED, got %+v err=%v", resTask, err)
	}

	// Snapshot must show only listB, cardInB, taskListInB, taskInB (with linkedCardId cleared), and 0 comments.
	snap, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	if len(snap.Lists) != 1 || len(snap.Cards) != 1 || len(snap.TaskLists) != 1 || len(snap.Tasks) != 1 || len(snap.Comments) != 0 {
		t.Fatalf("unexpected snapshot after cascade delete: lists=%d cards=%d tl=%d tasks=%d comments=%d",
			len(snap.Lists), len(snap.Cards), len(snap.TaskLists), len(snap.Tasks), len(snap.Comments))
	}
	if snap.Tasks[0].LinkedCardID != nil {
		t.Fatalf("expected taskInB.LinkedCardID to be cleared after cardInA cascade delete, got %v", *snap.Tasks[0].LinkedCardID)
	}
}

func TestCommentNotificationPreferences(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	creator := createSyncTestUser(t, pool, "pref-creator@example.com", "Creator")
	commenterOptIn := createSyncTestUser(t, pool, "pref-optin@example.com", "OptIn")
	commenterOptOut := createSyncTestUser(t, pool, "pref-optout@example.com", "OptOut")
	actor := createSyncTestUser(t, pool, "pref-actor@example.com", "Actor")

	// Disable subscribe_to_own_cards for creator; enable/disable subscribe_when_commenting for prior commenters.
	_, _ = pool.Exec(ctx, `INSERT INTO user_preferences (user_id, subscribe_to_own_cards, subscribe_when_commenting) VALUES ($1, false, true)`, creator)
	_, _ = pool.Exec(ctx, `INSERT INTO user_preferences (user_id, subscribe_to_own_cards, subscribe_when_commenting) VALUES ($1, true, true)`, commenterOptIn)
	_, _ = pool.Exec(ctx, `INSERT INTO user_preferences (user_id, subscribe_to_own_cards, subscribe_when_commenting) VALUES ($1, true, false)`, commenterOptOut)

	proj, _ := projSvc.CreateProject(ctx, creator, "Pref Project", nil)
	board, _ := projSvc.CreateBoard(ctx, creator, proj.ID, "Pref Board")
	_, _ = projSvc.UpsertBoardMember(ctx, creator, board.ID, &commenterOptIn, "", model.BoardRoleEditor, true)
	_, _ = projSvc.UpsertBoardMember(ctx, creator, board.ID, &commenterOptOut, "", model.BoardRoleEditor, true)
	_, _ = projSvc.UpsertBoardMember(ctx, creator, board.ID, &actor, "", model.BoardRoleEditor, true)

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }
	listID := uuid.New()
	cardID := uuid.New()

	_, _ = svc.ApplyOp(ctx, board.ID, creator, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: mustRaw(t, map[string]any{"listId": listID, "title": "L", "position": 65536.0}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, creator, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "listId": listID, "title": "C", "position": 65536.0}),
	})
	// Both commenters post prior comments.
	_, _ = svc.ApplyOp(ctx, board.ID, commenterOptIn, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(3),
		Payload: mustRaw(t, map[string]any{"commentId": uuid.New(), "cardId": cardID, "body": "First"}),
	})
	_, _ = svc.ApplyOp(ctx, board.ID, commenterOptOut, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(4),
		Payload: mustRaw(t, map[string]any{"commentId": uuid.New(), "cardId": cardID, "body": "Second"}),
	})
	// Clear prior notifications before actor posts the test comment.
	_, _ = pool.Exec(ctx, `DELETE FROM notifications`)

	if r, err := svc.ApplyOp(ctx, board.ID, actor, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(5),
		Payload: mustRaw(t, map[string]any{"commentId": uuid.New(), "cardId": cardID, "body": "Follow-up update"}),
	}); err != nil || !*r.Won {
		t.Fatalf("actor comment failed: %+v %v", r, err)
	}

	countFor := func(uid uuid.UUID) int {
		var n int
		_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND type = 'card_commented'`, uid).Scan(&n)
		return n
	}
	if countFor(creator) != 0 {
		t.Fatalf("creator with subscribe_to_own_cards=false should receive 0 notifications, got %d", countFor(creator))
	}
	if countFor(commenterOptIn) != 1 {
		t.Fatalf("prior commenter with subscribe_when_commenting=true should receive 1 notification, got %d", countFor(commenterOptIn))
	}
	if countFor(commenterOptOut) != 0 {
		t.Fatalf("prior commenter with subscribe_when_commenting=false should receive 0 notifications, got %d", countFor(commenterOptOut))
	}
}

func TestCardStartDateLWWAndValidation(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	owner := createSyncTestUser(t, pool, "gantt-owner@example.com", "Owner")
	proj, _ := projSvc.CreateProject(ctx, owner, "Gantt Project", nil)
	board, _ := projSvc.CreateBoard(ctx, owner, proj.ID, "Gantt Board")

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }

	listID := uuid.New()
	cardID := uuid.New()
	_, _ = svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: mustRaw(t, map[string]any{"listId": listID, "title": "Sprint", "position": 65536.0}),
	})

	start := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	due := time.Date(2026, 12, 15, 17, 0, 0, 0, time.UTC)

	// Reject inverted startDate > dueDate on CARD_CREATED.
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: mustRaw(t, map[string]any{
			"cardId": cardID, "listId": listID, "title": "Bad Dates",
			"startDate": due, "dueDate": start, "position": 65536.0,
		}),
	}); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload for startDate > dueDate on create, got %v", err)
	}

	// Valid create with startDate + dueDate.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(3),
		Payload: mustRaw(t, map[string]any{
			"cardId": cardID, "listId": listID, "title": "Scheduled Card",
			"startDate": start, "dueDate": due, "position": 65536.0,
		}),
	}); err != nil || !*r.Won {
		t.Fatalf("create scheduled card failed: %+v err=%v", r, err)
	}

	// Newer HLC updates startDate; older HLC loses LWW.
	newerStart := time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(10),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "startDate": newerStart}),
	}); err != nil || !*r.Won {
		t.Fatalf("update startDate failed: %+v err=%v", r, err)
	}

	staleStart := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(5),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "startDate": staleStart}),
	}); err != nil || *r.Won || r.Reason != ReasonLWWStale {
		t.Fatalf("expected stale startDate update to lose with LWW_STALE, got %+v err=%v", r, err)
	}

	snap, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	if len(snap.Cards) != 1 || snap.Cards[0].StartDate == nil || !snap.Cards[0].StartDate.Equal(newerStart) {
		t.Fatalf("unexpected snapshot startDate: %+v", snap.Cards)
	}

	// Single-field CARD_UPDATED setting startDate after existing dueDate must be rejected (B6).
	invalidLateStart := due.Add(24 * time.Hour)
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(20),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "startDate": invalidLateStart}),
	}); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload for single-field startDate > existing dueDate, got %v", err)
	}

	// Single-field CARD_UPDATED setting dueDate before existing startDate must also be rejected (B6).
	invalidEarlyDue := newerStart.Add(-24 * time.Hour)
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(21),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "dueDate": invalidEarlyDue}),
	}); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload for single-field dueDate < existing startDate, got %v", err)
	}
}

func TestDeactivatedUserRejectedAsTaskAssignee(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	owner := createSyncTestUser(t, pool, "task-deact-owner@example.com", "Owner")
	member := createSyncTestUser(t, pool, "task-deact-member@example.com", "Member")
	proj, err := projSvc.CreateProject(ctx, owner, "Task Deact Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, owner, proj.ID, "Task Deact Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	if _, err := projSvc.UpsertBoardMember(ctx, owner, board.ID, &member, "", model.BoardRoleEditor, true); err != nil {
		t.Fatalf("UpsertBoardMember: %v", err)
	}

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }

	listID := uuid.New()
	cardID := uuid.New()
	taskListID := uuid.New()
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: mustRaw(t, map[string]any{"listId": listID, "title": "Todo", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create list: %v", err)
	}
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "listId": listID, "title": "Card", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create card: %v", err)
	}
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListCreated, HLC: hlcAt(3),
		Payload: mustRaw(t, map[string]any{"taskListId": taskListID, "cardId": cardID, "name": "Checklist", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create task list: %v", err)
	}

	// Deactivate member while leaving their board_members row in place.
	if _, err := pool.Exec(ctx, `UPDATE users SET is_deactivated = true WHERE id = $1`, member); err != nil {
		t.Fatalf("deactivate member: %v", err)
	}

	// Assigning deactivated user via TASK_CREATED must fail with ErrInvalidPayload (S4).
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventTaskCreated, HLC: hlcAt(4),
		Payload: mustRaw(t, map[string]any{
			"taskId": uuid.New(), "taskListId": taskListID, "name": "Do thing",
			"position": 65536.0, "assigneeUserId": member,
		}),
	}); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload assigning deactivated user on TASK_CREATED, got %v", err)
	}
}

func TestCardArchiveUnarchiveHiddenListAndListDeleteSafety(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	owner := createSyncTestUser(t, pool, "arch-owner@example.com", "Owner")
	proj, _ := projSvc.CreateProject(ctx, owner, "Archive Project", nil)
	board, _ := projSvc.CreateBoard(ctx, owner, proj.ID, "Archive Board")

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: nowMs, Counter: c}).String() }

	// Verify hidden archive list was created on board creation and is excluded from snapshot.
	var archiveListID uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT id FROM lists WHERE board_id = $1 AND is_archive = true AND deleted_at IS NULL`, board.ID).Scan(&archiveListID); err != nil {
		t.Fatalf("expected hidden archive list on new board: %v", err)
	}
	snap0, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil || len(snap0.Lists) != 0 {
		t.Fatalf("hidden archive list must not appear in snapshot: lists=%d err=%v", len(snap0.Lists), err)
	}

	// Mutating or deleting the hidden archive list directly must fail.
	if _, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListDeleted, HLC: hlcAt(1),
		Payload: mustRaw(t, map[string]any{"listId": archiveListID}),
	}); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload deleting archive list, got %v", err)
	}
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: mustRaw(t, map[string]any{"cardId": uuid.New(), "listId": archiveListID, "title": "Direct", "position": 65536.0}),
	}); err != nil || *r.Won || r.Reason != ReasonParentDeleted {
		t.Fatalf("expected direct CARD_CREATED into archive list to be rejected, got %+v err=%v", r, err)
	}

	// Create two normal lists + card with comment & task.
	listA := uuid.New()
	listB := uuid.New()
	card1 := uuid.New()
	card2 := uuid.New()
	tlID := uuid.New()
	taskID := uuid.New()
	commentID := uuid.New()

	for i, op := range []model.OpRequest{
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(3), Payload: mustRaw(t, map[string]any{"listId": listA, "title": "Sprint 1", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(4), Payload: mustRaw(t, map[string]any{"listId": listB, "title": "Backlog", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(5), Payload: mustRaw(t, map[string]any{"cardId": card1, "listId": listA, "title": "Shipped Alpha", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(6), Payload: mustRaw(t, map[string]any{"cardId": card2, "listId": listA, "title": "Shipped Beta", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListCreated, HLC: hlcAt(7), Payload: mustRaw(t, map[string]any{"taskListId": tlID, "cardId": card1, "name": "QA", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskCreated, HLC: hlcAt(8), Payload: mustRaw(t, map[string]any{"taskId": taskID, "taskListId": tlID, "name": "Check logs", "isCompleted": true, "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(9), Payload: mustRaw(t, map[string]any{"commentId": commentID, "cardId": card1, "body": "Ready to archive"})},
	} {
		if r, err := svc.ApplyOp(ctx, board.ID, owner, op); err != nil || !*r.Won {
			t.Fatalf("setup op %d failed: %+v err=%v", i, r, err)
		}
	}

	// Archive both cards.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardArchived, HLC: hlcAt(10),
		Payload: mustRaw(t, map[string]any{"cardId": card1}),
	}); err != nil || !*r.Won {
		t.Fatalf("archive card1 failed: %+v err=%v", r, err)
	}
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardArchived, HLC: hlcAt(11),
		Payload: mustRaw(t, map[string]any{"cardId": card2}),
	}); err != nil || !*r.Won {
		t.Fatalf("archive card2 failed: %+v err=%v", r, err)
	}

	// Snapshot must hide archived cards and all their children.
	snap1, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot after archive: %v", err)
	}
	if len(snap1.Cards) != 0 || len(snap1.TaskLists) != 0 || len(snap1.Tasks) != 0 || len(snap1.Comments) != 0 {
		t.Fatalf("expected 0 active cards/children after archive, got cards=%d tl=%d tasks=%d comments=%d",
			len(snap1.Cards), len(snap1.TaskLists), len(snap1.Tasks), len(snap1.Comments))
	}

	// Updating, moving, or commenting on an archived card must lose (read-only while archived).
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: hlcAt(12),
		Payload: mustRaw(t, map[string]any{"cardId": card1, "title": "Mutate Archived"}),
	}); err != nil || *r.Won || r.Reason != ReasonEntityArchived {
		t.Fatalf("expected CARD_UPDATED on archived card to lose with ENTITY_ARCHIVED, got %+v err=%v", r, err)
	}
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCommentCreated, HLC: hlcAt(13),
		Payload: mustRaw(t, map[string]any{"commentId": uuid.New(), "cardId": card1, "body": "Blocked"}),
	}); err != nil || *r.Won || r.Reason != ReasonParentDeleted {
		t.Fatalf("expected COMMENT_CREATED on archived card to lose, got %+v err=%v", r, err)
	}

	// M2: All child entity update/move/delete ops on an archived card must also lose with PARENT_DELETED.
	activeCard := uuid.New()
	activeTL := uuid.New()
	for _, op := range []model.OpRequest{
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(131), Payload: mustRaw(t, map[string]any{"cardId": activeCard, "listId": listB, "title": "Active Card", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListCreated, HLC: hlcAt(132), Payload: mustRaw(t, map[string]any{"taskListId": activeTL, "cardId": activeCard, "name": "Active TL", "position": 65536.0})},
	} {
		if r, err := svc.ApplyOp(ctx, board.ID, owner, op); err != nil || !*r.Won {
			t.Fatalf("seed active card/tasklist failed: %+v err=%v", r, err)
		}
	}

	archivedChildOps := []struct {
		name string
		op   model.OpRequest
	}{
		{"COMMENT_UPDATED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventCommentUpdated, HLC: hlcAt(133), Payload: mustRaw(t, map[string]any{"commentId": commentID, "body": "Edited archived"})}},
		{"COMMENT_DELETED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventCommentDeleted, HLC: hlcAt(134), Payload: mustRaw(t, map[string]any{"commentId": commentID})}},
		{"TASK_LIST_UPDATED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListUpdated, HLC: hlcAt(135), Payload: mustRaw(t, map[string]any{"taskListId": tlID, "name": "Renamed archived"})}},
		{"TASK_LIST_MOVED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListMoved, HLC: hlcAt(136), Payload: mustRaw(t, map[string]any{"taskListId": tlID, "position": 32768.0})}},
		{"TASK_LIST_DELETED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskListDeleted, HLC: hlcAt(137), Payload: mustRaw(t, map[string]any{"taskListId": tlID})}},
		{"TASK_UPDATED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskUpdated, HLC: hlcAt(138), Payload: mustRaw(t, map[string]any{"taskId": taskID, "isCompleted": false})}},
		{"TASK_MOVED intra-card", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskMoved, HLC: hlcAt(139), Payload: mustRaw(t, map[string]any{"taskId": taskID, "position": 32768.0})}},
		{"TASK_MOVED out of archived card", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskMoved, HLC: hlcAt(140), Payload: mustRaw(t, map[string]any{"taskId": taskID, "taskListId": activeTL, "position": 65536.0})}},
		{"TASK_DELETED", model.OpRequest{OpID: uuid.New(), ClientID: cid, Type: model.EventTaskDeleted, HLC: hlcAt(141), Payload: mustRaw(t, map[string]any{"taskId": taskID})}},
	}
	for _, tc := range archivedChildOps {
		r, err := svc.ApplyOp(ctx, board.ID, owner, tc.op)
		if err != nil || r.Won == nil || *r.Won || r.Reason != ReasonParentDeleted {
			t.Fatalf("expected %s on archived card to lose with PARENT_DELETED, got res=%+v err=%v", tc.name, r, err)
		}
	}
	// Clean up active helper card so downstream snapshot assertions remain exact.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardDeleted, HLC: hlcAt(142),
		Payload: mustRaw(t, map[string]any{"cardId": activeCard}),
	}); err != nil || !*r.Won {
		t.Fatalf("cleanup active helper card failed: %+v err=%v", r, err)
	}

	// Delete listA (original list of card1 & card2) — archived cards MUST survive untouched!
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListDeleted, HLC: hlcAt(14),
		Payload: mustRaw(t, map[string]any{"listId": listA}),
	}); err != nil || !*r.Won {
		t.Fatalf("delete listA failed: %+v err=%v", r, err)
	}

	// ListArchivedCards search + pagination + detail preview.
	page1, err := svc.ListArchivedCards(ctx, board.ID, owner, "", 1, "")
	if err != nil || page1.Total != 2 || len(page1.Cards) != 1 || !page1.HasMore || page1.NextCursor == nil {
		t.Fatalf("unexpected page1: %+v err=%v", page1, err)
	}
	if page1.Cards[0].PrevListAlive {
		t.Fatalf("expected prevListAlive=false after listA deletion")
	}
	page2, err := svc.ListArchivedCards(ctx, board.ID, owner, "", 1, *page1.NextCursor)
	if err != nil || len(page2.Cards) != 1 || page2.HasMore {
		t.Fatalf("unexpected page2: %+v err=%v", page2, err)
	}
	searchPage, err := svc.ListArchivedCards(ctx, board.ID, owner, "alpha", 10, "")
	if err != nil || searchPage.Total != 1 || searchPage.Cards[0].Card.ID != card1 {
		t.Fatalf("unexpected searchPage: %+v err=%v", searchPage, err)
	}

	detail, err := svc.GetArchivedCardDetail(ctx, board.ID, card1, owner)
	if err != nil || detail.Card.ID != card1 || len(detail.TaskLists) != 1 || len(detail.Tasks) != 1 || len(detail.Comments) != 1 {
		t.Fatalf("unexpected archived card detail: %+v err=%v", detail, err)
	}

	// Restoring without explicit listId fails with PARENT_DELETED because listA was deleted.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUnarchived, HLC: hlcAt(15),
		Payload: mustRaw(t, map[string]any{"cardId": card1}),
	}); err != nil || *r.Won || r.Reason != ReasonParentDeleted {
		t.Fatalf("expected restore without active prev_list to lose with PARENT_DELETED, got %+v err=%v", r, err)
	}

	// Restoring card1 into active listB succeeds and emits full card + children.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUnarchived, HLC: hlcAt(16),
		Payload: mustRaw(t, map[string]any{"cardId": card1, "listId": listB}),
	}); err != nil || !*r.Won || len(r.Events) == 0 || r.Events[0].Type != model.EventCardUnarchived {
		t.Fatalf("restore card1 to listB failed: %+v err=%v", r, err)
	}

	snap2, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot after restore: %v", err)
	}
	if len(snap2.Cards) != 1 || snap2.Cards[0].ListID != listB || len(snap2.Tasks) != 1 || len(snap2.Comments) != 1 {
		t.Fatalf("unexpected snapshot after restore: cards=%d tasks=%d comments=%d",
			len(snap2.Cards), len(snap2.Tasks), len(snap2.Comments))
	}

	// Permanent delete of archived card2 works via CARD_DELETED.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardDeleted, HLC: hlcAt(17),
		Payload: mustRaw(t, map[string]any{"cardId": card2}),
	}); err != nil || !*r.Won {
		t.Fatalf("permanent delete of archived card2 failed: %+v err=%v", r, err)
	}
	afterDeletePage, err := svc.ListArchivedCards(ctx, board.ID, owner, "", 10, "")
	if err != nil || afterDeletePage.Total != 0 {
		t.Fatalf("expected 0 archived cards remaining, got %+v err=%v", afterDeletePage, err)
	}
}

func TestCardDuplicatedAtomicOfflineFirst(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	baseNow := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return baseNow }
	hlcAt := func(offset int64) string {
		return hlc.HLC{WallMs: baseNow.UnixMilli() + offset, Counter: 0}.String()
	}

	owner := createSyncTestUser(t, pool, "dup-owner@example.com", "Owner")
	viewer := createSyncTestUser(t, pool, "dup-viewer@example.com", "Viewer")
	proj, err := projSvc.CreateProject(ctx, owner, "Dup Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, owner, proj.ID, "Dup Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	if _, err := projSvc.UpsertBoardMember(ctx, owner, board.ID, &viewer, "", model.BoardRoleViewer, true); err != nil {
		t.Fatalf("UpsertBoardMember viewer: %v", err)
	}

	cid := uuid.New()
	listID := uuid.New()
	deletedListID := uuid.New()
	srcCardID := uuid.New()
	nextCardID := uuid.New()
	activeLabelID := uuid.New()
	deletedLabelID := uuid.New()

	// Seed active list, deleted list, two cards, and two labels (one later deleted).
	seedOps := []model.OpRequest{
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1), Payload: mustRaw(t, map[string]any{"listId": listID, "title": "In Progress", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(2), Payload: mustRaw(t, map[string]any{"listId": deletedListID, "title": "Temp", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListDeleted, HLC: hlcAt(3), Payload: mustRaw(t, map[string]any{"listId": deletedListID})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(4), Payload: mustRaw(t, map[string]any{"cardId": srcCardID, "listId": listID, "title": "Release Checklist", "description": "Ship notes", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(5), Payload: mustRaw(t, map[string]any{"cardId": nextCardID, "listId": listID, "title": "Next Card", "position": 65536.00005})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventLabelCreated, HLC: hlcAt(6), Payload: mustRaw(t, map[string]any{"labelId": activeLabelID, "name": "Backend", "color": "#2563EB", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventLabelCreated, HLC: hlcAt(7), Payload: mustRaw(t, map[string]any{"labelId": deletedLabelID, "name": "Obsolete", "color": "#EF4444", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventLabelDeleted, HLC: hlcAt(8), Payload: mustRaw(t, map[string]any{"labelId": deletedLabelID})},
	}
	for _, op := range seedOps {
		r, err := svc.ApplyOp(ctx, board.ID, owner, op)
		if err != nil || r.Won == nil || !*r.Won {
			t.Fatalf("seed op %s failed: res=%+v err=%v", op.Type, r, err)
		}
	}

	// Viewer cannot duplicate cards.
	dupCardID := uuid.New()
	dupTLID := uuid.New()
	dupTask1ID := uuid.New()
	dupTask2ID := uuid.New()
	dupGroupID := uuid.New()
	dupFieldID := uuid.New()
	dupOpID := uuid.New()

	dupPayload := mustRaw(t, map[string]any{
		"cardId":          dupCardID,
		"sourceCardId":    srcCardID,
		"sourceCardTitle": "Release Checklist",
		"listId":          listID,
		"title":           "Release Checklist (Copy)",
		"description":     "Ship notes",
		"position":        65536.000025, // tight gap triggers rebalance transparently!
		"labelIds":        []uuid.UUID{activeLabelID, deletedLabelID},
		"taskLists": []map[string]any{{
			"taskListId": dupTLID,
			"name":       "QA",
			"position":   65536.0,
			"tasks": []map[string]any{
				{"taskId": dupTask1ID, "name": "Smoke test", "position": 65536.0},
				{"taskId": dupTask2ID, "name": "Tag release", "position": 131072.0},
			},
		}},
		"customFieldGroups": []map[string]any{{
			"groupId":  dupGroupID,
			"name":     "Meta",
			"position": 65536.0,
			"fields": []map[string]any{{
				"fieldId":           dupFieldID,
				"name":              "Tier",
				"value":             "P0",
				"showOnFrontOfCard": true,
				"position":          65536.0,
			}},
		}},
	})

	if _, err := svc.ApplyOp(ctx, board.ID, viewer, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardDuplicated, HLC: hlcAt(10), Payload: dupPayload,
	}); !errors.Is(err, ErrForbiddenBoardWrite) {
		t.Fatalf("expected ErrForbiddenBoardWrite for viewer CARD_DUPLICATED, got %v", err)
	}

	// Duplicating into a deleted list loses with PARENT_DELETED.
	resDelList, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardDuplicated, HLC: hlcAt(11),
		Payload: mustRaw(t, map[string]any{
			"cardId":       uuid.New(),
			"sourceCardId": srcCardID,
			"listId":       deletedListID,
			"title":        "Ghost Copy",
			"position":     65536.0,
		}),
	})
	if err != nil || resDelList.Won == nil || *resDelList.Won || resDelList.Reason != ReasonParentDeleted {
		t.Fatalf("expected PARENT_DELETED for deleted list, got %+v err=%v", resDelList, err)
	}

	// Owner duplicates atomically; tight gap emits CARD_DUPLICATED + LIST_REBALANCED.
	dupOp := model.OpRequest{
		OpID:     dupOpID,
		ClientID: cid,
		Type:     model.EventCardDuplicated,
		HLC:      hlcAt(12),
		Payload:  dupPayload,
	}
	res, err := svc.ApplyOp(ctx, board.ID, owner, dupOp)
	if err != nil || res.Won == nil || !*res.Won {
		t.Fatalf("CARD_DUPLICATED failed: res=%+v err=%v", res, err)
	}
	if len(res.Events) != 2 || res.Events[0].Type != model.EventCardDuplicated || res.Events[1].Type != model.EventListRebalanced {
		t.Fatalf("expected [CARD_DUPLICATED, LIST_REBALANCED], got %+v", res.Events)
	}

	// Replay with same opId is idempotent.
	replay, err := svc.ApplyOp(ctx, board.ID, owner, dupOp)
	if err != nil || !replay.AlreadyProcessed {
		t.Fatalf("expected AlreadyProcessed=true on replay, got %+v err=%v", replay, err)
	}

	// Verify full snapshot state: copied card sits directly between srcCardID and nextCardID,
	// only activeLabelID attached, tasks reset unchecked, custom fields preserved, no dates/assignees.
	snap, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	if len(snap.Cards) != 3 || snap.Cards[0].ID != srcCardID || snap.Cards[1].ID != dupCardID || snap.Cards[2].ID != nextCardID {
		t.Fatalf("unexpected card order after duplicate+rebalance: %+v", snap.Cards)
	}
	dupCard := snap.Cards[1]
	if dupCard.Title != "Release Checklist (Copy)" || dupCard.Description == nil || *dupCard.Description != "Ship notes" {
		t.Fatalf("unexpected duplicated card core fields: %+v", dupCard)
	}
	if dupCard.StartDate != nil || dupCard.DueDate != nil || dupCard.IsDueCompleted {
		t.Fatalf("expected nil dates and isDueCompleted=false on duplicated card: %+v", dupCard)
	}
	if len(snap.CardLabels) != 1 || snap.CardLabels[0].CardID != dupCardID || snap.CardLabels[0].LabelID != activeLabelID {
		t.Fatalf("expected only active label attached to duplicated card, got %+v", snap.CardLabels)
	}
	if len(snap.CardAssignees) != 0 {
		t.Fatalf("expected 0 assignees on duplicated card, got %+v", snap.CardAssignees)
	}
	if len(snap.TaskLists) != 1 || snap.TaskLists[0].ID != dupTLID || len(snap.Tasks) != 2 {
		t.Fatalf("unexpected duplicated checklists/tasks: lists=%+v tasks=%+v", snap.TaskLists, snap.Tasks)
	}
	for _, tk := range snap.Tasks {
		if tk.IsCompleted || tk.AssigneeUserID != nil || tk.LinkedCardID != nil {
			t.Fatalf("expected duplicated task reset unchecked with no assignee/link: %+v", tk)
		}
	}
	if len(snap.CustomFieldGroups) != 1 || snap.CustomFieldGroups[0].ID != dupGroupID ||
		len(snap.CustomFields) != 1 || snap.CustomFields[0].Value != "P0" || !snap.CustomFields[0].ShowOnFrontOfCard {
		t.Fatalf("unexpected duplicated custom fields: groups=%+v fields=%+v", snap.CustomFieldGroups, snap.CustomFields)
	}

	// Verify CARD_DUPLICATED activity entry appears in "moves" category.
	actPage, err := svc.ListCardActivities(ctx, board.ID, dupCardID, owner, "moves", 10, "")
	if err != nil || len(actPage.Activities) != 1 || actPage.Activities[0].Action != model.ActivityCardDuplicated {
		t.Fatalf("expected 1 CARD_DUPLICATED activity in moves category, got %+v err=%v", actPage, err)
	}
}

func TestDoneListsAutoCompleteAndBulkArchive(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	baseNow := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return baseNow }
	hlcAt := func(offset int64) string {
		return hlc.HLC{WallMs: baseNow.UnixMilli() + offset, Counter: 0}.String()
	}

	owner := createSyncTestUser(t, pool, "done-owner@example.com", "Owner")
	viewer := createSyncTestUser(t, pool, "done-viewer@example.com", "Viewer")
	proj, err := projSvc.CreateProject(ctx, owner, "Done Lists Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, owner, proj.ID, "Sprint Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	if _, err := projSvc.UpsertBoardMember(ctx, owner, board.ID, &viewer, "", model.BoardRoleViewer, false); err != nil {
		t.Fatalf("UpsertBoardMember: %v", err)
	}

	cid := uuid.New()
	todoListID := uuid.New()
	doneList1ID := uuid.New()
	doneList2ID := uuid.New()
	cardWithDue := uuid.New()
	cardNoDue := uuid.New()
	concurrentCard := uuid.New()
	dueAt := baseNow.Add(48 * time.Hour).Truncate(time.Second)

	setupOps := []model.OpRequest{
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1), Payload: mustRaw(t, map[string]any{"listId": todoListID, "title": "Todo", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(2), Payload: mustRaw(t, map[string]any{"listId": doneList1ID, "title": "Done", "position": 131072.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(3), Payload: mustRaw(t, map[string]any{"listId": doneList2ID, "title": "Shipped", "position": 196608.0})},
		// Mark both Done lists independently (multiple Done lists supported).
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListUpdated, HLC: hlcAt(4), Payload: mustRaw(t, map[string]any{"listId": doneList1ID, "isDone": true})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventListUpdated, HLC: hlcAt(5), Payload: mustRaw(t, map[string]any{"listId": doneList2ID, "isDone": true})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(6), Payload: mustRaw(t, map[string]any{"cardId": cardWithDue, "listId": todoListID, "title": "With Due", "dueDate": dueAt, "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(7), Payload: mustRaw(t, map[string]any{"cardId": cardNoDue, "listId": todoListID, "title": "No Due", "position": 131072.0})},
	}
	for _, op := range setupOps {
		r, err := svc.ApplyOp(ctx, board.ID, owner, op)
		if err != nil || r.Won == nil || !*r.Won {
			t.Fatalf("setup op %s failed: res=%+v err=%v", op.Type, r, err)
		}
	}

	// Verify both Done lists persisted in snapshot.
	snap, err := svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	doneCount := 0
	for _, l := range snap.Lists {
		if l.IsDone {
			doneCount++
		}
	}
	if doneCount != 2 {
		t.Fatalf("expected 2 done lists in snapshot, got %d (%+v)", doneCount, snap.Lists)
	}

	// Moving cardWithDue into Done list auto-sets isDueCompleted = true and logs DUE_COMPLETED_CHANGED.
	r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardMoved, HLC: hlcAt(10),
		Payload: mustRaw(t, map[string]any{"cardId": cardWithDue, "listId": doneList1ID, "position": 65536.0}),
	})
	if err != nil || r.Won == nil || !*r.Won {
		t.Fatalf("move cardWithDue into Done list failed: %+v err=%v", r, err)
	}
	// Moving cardNoDue into Done list keeps isDueCompleted = false.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardMoved, HLC: hlcAt(11),
		Payload: mustRaw(t, map[string]any{"cardId": cardNoDue, "listId": doneList1ID, "position": 131072.0}),
	}); err != nil || r.Won == nil || !*r.Won {
		t.Fatalf("move cardNoDue into Done list failed: %+v err=%v", r, err)
	}

	snap, err = svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot after moves: %v", err)
	}
	for _, c := range snap.Cards {
		if c.ID == cardWithDue && !c.IsDueCompleted {
			t.Fatalf("expected cardWithDue.IsDueCompleted=true after moving into Done list")
		}
		if c.ID == cardNoDue && c.IsDueCompleted {
			t.Fatalf("expected cardNoDue.IsDueCompleted=false when dueDate is nil")
		}
	}

	// Verify DUE_COMPLETED_CHANGED activity was recorded on cardWithDue.
	actPage, err := svc.ListCardActivities(ctx, board.ID, cardWithDue, owner, "all", 10, "")
	if err != nil {
		t.Fatalf("ListCardActivities: %v", err)
	}
	foundDueAct := false
	for _, a := range actPage.Activities {
		if a.Action == model.ActivityDueCompletedChanged {
			foundDueAct = true
		}
	}
	if !foundDueAct {
		t.Fatalf("expected ActivityDueCompletedChanged on cardWithDue, got %+v", actPage.Activities)
	}

	// Moving cardWithDue back out to non-Done list leaves isDueCompleted = true.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardMoved, HLC: hlcAt(12),
		Payload: mustRaw(t, map[string]any{"cardId": cardWithDue, "listId": todoListID, "position": 65536.0}),
	}); err != nil || r.Won == nil || !*r.Won {
		t.Fatalf("move cardWithDue back to Todo failed: %+v err=%v", r, err)
	}
	snap, _ = svc.GetBoardSnapshot(ctx, board.ID, owner)
	for _, c := range snap.Cards {
		if c.ID == cardWithDue && !c.IsDueCompleted {
			t.Fatalf("expected cardWithDue.IsDueCompleted to remain true after moving out of Done list")
		}
	}
	// Move cardWithDue back into doneList1ID and add concurrentCard so we can test explicit cardIds bulk archive.
	for i, op := range []model.OpRequest{
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardMoved, HLC: hlcAt(13), Payload: mustRaw(t, map[string]any{"cardId": cardWithDue, "listId": doneList1ID, "position": 65536.0})},
		{OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(14), Payload: mustRaw(t, map[string]any{"cardId": concurrentCard, "listId": doneList1ID, "title": "Just arrived", "position": 196608.0})},
	} {
		if r, err := svc.ApplyOp(ctx, board.ID, owner, op); err != nil || r.Won == nil || !*r.Won {
			t.Fatalf("prep op %d failed: %+v err=%v", i, r, err)
		}
	}

	// Viewer cannot bulk-archive.
	if _, err := svc.ApplyOp(ctx, board.ID, viewer, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCardsArchived, HLC: hlcAt(15),
		Payload: mustRaw(t, map[string]any{"listId": doneList1ID, "cardIds": []uuid.UUID{cardWithDue}}),
	}); !errors.Is(err, ErrForbiddenBoardWrite) {
		t.Fatalf("expected ErrForbiddenBoardWrite for viewer LIST_CARDS_ARCHIVED, got %v", err)
	}

	// Bulk-archiving a non-Done list loses with LWW_STALE.
	if r, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCardsArchived, HLC: hlcAt(16),
		Payload: mustRaw(t, map[string]any{"listId": todoListID, "cardIds": []uuid.UUID{cardWithDue}}),
	}); err != nil || r.Won == nil || *r.Won || r.Reason != ReasonLWWStale {
		t.Fatalf("expected LWW_STALE bulk-archiving non-Done list, got %+v err=%v", r, err)
	}

	// Atomic bulk archive of [cardWithDue, cardNoDue] leaves concurrentCard active in doneList1ID.
	bulkRes, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCardsArchived, HLC: hlcAt(17),
		Payload: mustRaw(t, map[string]any{"listId": doneList1ID, "cardIds": []uuid.UUID{cardWithDue, cardNoDue}}),
	})
	if err != nil || bulkRes.Won == nil || !*bulkRes.Won || len(bulkRes.Events) != 1 || bulkRes.Events[0].Type != model.EventListCardsArchived {
		t.Fatalf("LIST_CARDS_ARCHIVED failed: res=%+v err=%v", bulkRes, err)
	}

	snap, err = svc.GetBoardSnapshot(ctx, board.ID, owner)
	if err != nil {
		t.Fatalf("GetBoardSnapshot after bulk archive: %v", err)
	}
	if len(snap.Cards) != 1 || snap.Cards[0].ID != concurrentCard {
		t.Fatalf("expected only concurrentCard to remain active, got %+v", snap.Cards)
	}

	archivedPage, err := svc.ListArchivedCards(ctx, board.ID, owner, "", 20, "")
	if err != nil || archivedPage.Total != 2 {
		t.Fatalf("expected 2 archived cards after bulk archive, got %+v err=%v", archivedPage, err)
	}
}
