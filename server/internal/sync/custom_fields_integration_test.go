package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	stdsync "sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
)

func TestCustomFieldGroupsCopyOnAttachLWWRebalanceArchiveAndRBAC(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL custom fields integration test")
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
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
	})

	insertUser := func(email, name string) uuid.UUID {
		var id uuid.UUID
		if err := pool.QueryRow(ctx, `
			INSERT INTO users (email, name, password_hash)
			VALUES ($1, $2, '$argon2id$v=19$m=65536,t=3,p=2$dummy$dummy')
			RETURNING id
		`, email, name).Scan(&id); err != nil {
			t.Fatalf("insert user %s: %v", email, err)
		}
		return id
	}

	ownerID := insertUser("cf-owner@example.com", "Owner")
	editorID := insertUser("cf-editor@example.com", "Editor")
	viewerID := insertUser("cf-viewer@example.com", "Viewer")

	projSvc := projects.NewService(pool)
	svc := NewService(pool, nil)

	proj, err := projSvc.CreateProject(ctx, ownerID, "CF Project", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, ownerID, proj.ID, "CF Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	for _, m := range []struct {
		uid  uuid.UUID
		role model.BoardRole
	}{
		{editorID, model.BoardRoleEditor},
		{viewerID, model.BoardRoleViewer},
	} {
		if _, err := projSvc.AddProjectMember(ctx, ownerID, proj.ID, &m.uid, "", model.ProjectRoleMember); err != nil {
			t.Fatalf("AddProjectMember: %v", err)
		}
		if _, err := projSvc.UpsertBoardMember(ctx, ownerID, board.ID, &m.uid, "", m.role, true); err != nil {
			t.Fatalf("UpsertBoardMember: %v", err)
		}
	}

	nowMs := time.Now().UTC().UnixMilli()
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	hlcAt := func(deltaMs int64, counter uint16) string {
		return (hlc.HLC{WallMs: nowMs + deltaMs, Counter: counter}).String()
	}

	clientA := uuid.New()
	clientB := uuid.New()
	listID := uuid.New()
	cardID := uuid.New()

	for _, op := range []model.OpRequest{
		{OpID: uuid.New(), ClientID: clientA, Type: model.EventListCreated, HLC: hlcAt(-5000, 1), Payload: raw(map[string]any{"listId": listID, "title": "Active", "position": 65536.0})},
		{OpID: uuid.New(), ClientID: clientA, Type: model.EventCardCreated, HLC: hlcAt(-5000, 2), Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Hiring Candidate", "position": 65536.0})},
	} {
		if _, err := svc.ApplyOp(ctx, board.ID, ownerID, op); err != nil {
			t.Fatalf("seed op: %v", err)
		}
	}

	// 1. Viewer cannot create Base Groups or Card Custom Field Groups (403).
	baseGroupID := uuid.New()
	if _, err := svc.ApplyOp(ctx, board.ID, viewerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventBaseCustomFieldGroupCreated, HLC: hlcAt(-4000, 1),
		Payload: raw(map[string]any{"baseGroupId": baseGroupID, "name": "Nope", "fields": []any{}}),
	}); !errors.Is(err, ErrForbiddenBoardWrite) {
		t.Fatalf("expected ErrForbiddenBoardWrite for viewer, got %v", err)
	}

	// 2. Editor creates a Base Group template with 2 fields.
	resp, err := svc.ApplyOp(ctx, board.ID, editorID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventBaseCustomFieldGroupCreated, HLC: hlcAt(-4000, 2),
		Payload: raw(map[string]any{
			"baseGroupId": baseGroupID,
			"name":        "Fields",
			"fields": []map[string]any{
				{"name": "Role", "showOnFrontOfCard": true},
				{"name": "Progress", "showOnFrontOfCard": false},
			},
		}),
	})
	if err != nil || resp.Won == nil || !*resp.Won {
		t.Fatalf("create base group: resp=%+v err=%v", resp, err)
	}

	// 3. Atomic copy-on-attach: attach Base Group onto card with client-generated field UUIDs.
	group1ID := uuid.New()
	roleFieldID := uuid.New()
	progFieldID := uuid.New()
	resp, err = svc.ApplyOp(ctx, board.ID, editorID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventCustomFieldGroupCreated, HLC: hlcAt(-3000, 1),
		Payload: raw(map[string]any{
			"groupId":  group1ID,
			"cardId":   cardID,
			"name":     "Fields",
			"position": 65536.0,
			"fields": []map[string]any{
				{"fieldId": roleFieldID, "name": "Role", "showOnFrontOfCard": true, "position": 65536.0},
				{"fieldId": progFieldID, "name": "Progress", "showOnFrontOfCard": false, "position": 131072.0},
			},
		}),
	})
	if err != nil || resp.Won == nil || !*resp.Won {
		t.Fatalf("attach copy-on-attach group: resp=%+v err=%v", resp, err)
	}

	// 4. Updating or deleting the Base Group template MUST NOT affect the already-attached card group!
	if _, err := svc.ApplyOp(ctx, board.ID, editorID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventBaseCustomFieldGroupUpdated, HLC: hlcAt(-2900, 1),
		Payload: raw(map[string]any{
			"baseGroupId": baseGroupID,
			"name":        "Renamed Template",
			"fields":      []map[string]any{{"name": "Only One", "showOnFrontOfCard": false}},
		}),
	}); err != nil {
		t.Fatalf("update base group: %v", err)
	}
	if _, err := svc.ApplyOp(ctx, board.ID, editorID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventBaseCustomFieldGroupDeleted, HLC: hlcAt(-2800, 1),
		Payload: raw(map[string]any{"baseGroupId": baseGroupID}),
	}); err != nil {
		t.Fatalf("delete base group: %v", err)
	}

	// 5. Per-field LWW on custom_fields: newer value edit wins while stale name edit loses independently.
	if _, err := svc.ApplyOp(ctx, board.ID, editorID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventCustomFieldUpdated, HLC: hlcAt(-2000, 1),
		Payload: raw(map[string]any{"fieldId": roleFieldID, "name": "Job Role", "value": "Software Engineer"}),
	}); err != nil {
		t.Fatalf("update role field: %v", err)
	}
	// Stale HLC (-2500 < -2000) trying to overwrite value must lose.
	staleResp, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCustomFieldUpdated, HLC: hlcAt(-2500, 1),
		Payload: raw(map[string]any{"fieldId": roleFieldID, "value": "Stale Value"}),
	})
	if err != nil || staleResp.Won == nil || *staleResp.Won || staleResp.Reason != ReasonLWWStale {
		t.Fatalf("expected stale value update to lose with LWW_STALE, got resp=%+v err=%v", staleResp, err)
	}
	// Newer HLC (-1000) toggles showOnFrontOfCard without overwriting name/value.
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCustomFieldUpdated, HLC: hlcAt(-1000, 1),
		Payload: raw(map[string]any{"fieldId": progFieldID, "value": "Starting", "showOnFrontOfCard": true}),
	}); err != nil {
		t.Fatalf("update progress field: %v", err)
	}

	// 6. Add a second group + standalone field, then trigger group move + fractional position rebalance!
	group2ID := uuid.New()
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCustomFieldGroupCreated, HLC: hlcAt(-900, 1),
		Payload: raw(map[string]any{"groupId": group2ID, "cardId": cardID, "name": "Progress Dates", "position": 131072.0}),
	}); err != nil {
		t.Fatalf("create group2: %v", err)
	}
	appliedFieldID := uuid.New()
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCustomFieldCreated, HLC: hlcAt(-800, 1),
		Payload: raw(map[string]any{
			"fieldId":           appliedFieldID,
			"groupId":           group2ID,
			"name":              "Applied",
			"value":             "3 Dec 2026",
			"showOnFrontOfCard": false,
			"position":          65536.0,
		}),
	}); err != nil {
		t.Fatalf("create applied field: %v", err)
	}

	// Move group2 to within 0.00001 of group1 to trigger CUSTOM_FIELD_GROUP_REBALANCED without changing placement_hlc.
	moveHLC := hlcAt(-700, 1)
	moveResp, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCustomFieldGroupMoved, HLC: moveHLC,
		Payload: raw(map[string]any{"groupId": group2ID, "position": 65536.0 - 0.00005}),
	})
	if err != nil || moveResp.Won == nil || !*moveResp.Won {
		t.Fatalf("move group2: resp=%+v err=%v", moveResp, err)
	}
	if len(moveResp.Events) != 2 || moveResp.Events[1].Type != model.EventCustomFieldGroupRebalanced {
		t.Fatalf("expected CUSTOM_FIELD_GROUP_REBALANCED event, got %+v", moveResp.Events)
	}

	// Verify snapshot contains 0 base groups (deleted), 2 card groups in rebalanced order (group2 then group1), 3 fields.
	snap, err := svc.GetBoardSnapshot(ctx, board.ID, viewerID)
	if err != nil {
		t.Fatalf("GetBoardSnapshot: %v", err)
	}
	if len(snap.BaseCustomFieldGroups) != 0 || len(snap.CustomFieldGroups) != 2 || len(snap.CustomFields) != 3 {
		t.Fatalf("unexpected snapshot counts: base=%d groups=%d fields=%d",
			len(snap.BaseCustomFieldGroups), len(snap.CustomFieldGroups), len(snap.CustomFields))
	}
	if snap.CustomFieldGroups[0].ID != group2ID || snap.CustomFieldGroups[0].Position != 65536 ||
		snap.CustomFieldGroups[1].ID != group1ID || snap.CustomFieldGroups[1].Position != 131072 {
		t.Fatalf("unexpected rebalanced group order: %+v", snap.CustomFieldGroups)
	}

	// 7. Verify ZERO custom-field rows were written to card_activities.
	acts, err := svc.ListCardActivities(ctx, board.ID, cardID, ownerID, "all", 50, "")
	if err != nil {
		t.Fatalf("ListCardActivities: %v", err)
	}
	if len(acts.Activities) != 1 || acts.Activities[0].Action != model.ActivityCardCreated {
		t.Fatalf("expected only CARD_CREATED in card_activities, got %+v", acts.Activities)
	}

	// 8. Archive card -> snapshot hides custom fields, ArchivedCardDetail exposes them read-only, unarchive restores them!
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCardArchived, HLC: hlcAt(-600, 1),
		Payload: raw(map[string]any{"cardId": cardID}),
	}); err != nil {
		t.Fatalf("archive card: %v", err)
	}
	snapArchived, err := svc.GetBoardSnapshot(ctx, board.ID, viewerID)
	if err != nil {
		t.Fatalf("GetBoardSnapshot after archive: %v", err)
	}
	if len(snapArchived.CustomFieldGroups) != 0 || len(snapArchived.CustomFields) != 0 {
		t.Fatalf("expected archived card custom fields hidden from active snapshot")
	}

	detail, err := svc.GetArchivedCardDetail(ctx, board.ID, cardID, viewerID)
	if err != nil {
		t.Fatalf("GetArchivedCardDetail: %v", err)
	}
	if len(detail.CustomFieldGroups) != 2 || len(detail.CustomFields) != 3 {
		t.Fatalf("expected 2 groups & 3 fields in archived detail, got groups=%d fields=%d",
			len(detail.CustomFieldGroups), len(detail.CustomFields))
	}

	unarchResp, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientB, Type: model.EventCardUnarchived, HLC: hlcAt(-500, 1),
		Payload: raw(map[string]any{"cardId": cardID}),
	})
	if err != nil || unarchResp.Won == nil || !*unarchResp.Won {
		t.Fatalf("unarchive card: resp=%+v err=%v", unarchResp, err)
	}
	var unarchPayload struct {
		CustomFieldGroups []model.CustomFieldGroup `json:"customFieldGroups"`
		CustomFields      []model.CustomField      `json:"customFields"`
	}
	if err := json.Unmarshal(unarchResp.Events[0].Payload, &unarchPayload); err != nil {
		t.Fatalf("unmarshal CARD_UNARCHIVED payload: %v", err)
	}
	if len(unarchPayload.CustomFieldGroups) != 2 || len(unarchPayload.CustomFields) != 3 {
		t.Fatalf("expected restored custom fields in CARD_UNARCHIVED event, got groups=%d fields=%d",
			len(unarchPayload.CustomFieldGroups), len(unarchPayload.CustomFields))
	}

	// 9. Deleting group1 cascades soft-delete to its 2 fields (group2 + appliedField remain).
	if _, err := svc.ApplyOp(ctx, board.ID, editorID, model.OpRequest{
		OpID: uuid.New(), ClientID: clientA, Type: model.EventCustomFieldGroupDeleted, HLC: hlcAt(-400, 1),
		Payload: raw(map[string]any{"groupId": group1ID}),
	}); err != nil {
		t.Fatalf("delete group1: %v", err)
	}
	snapFinal, err := svc.GetBoardSnapshot(ctx, board.ID, ownerID)
	if err != nil {
		t.Fatalf("GetBoardSnapshot final: %v", err)
	}
	if len(snapFinal.CustomFieldGroups) != 1 || len(snapFinal.CustomFields) != 1 || snapFinal.CustomFields[0].ID != appliedFieldID {
		t.Fatalf("expected only group2 and appliedField remaining, got groups=%+v fields=%+v",
			snapFinal.CustomFieldGroups, snapFinal.CustomFields)
	}
}

func TestCustomFieldConcurrentQuotaAndDeleteNoDeadlock(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL custom fields concurrency test")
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
		t.Fatalf("truncate setup: %v", err)
	}

	var ownerID uuid.UUID
	if err := pool.QueryRow(ctx, `
		INSERT INTO users (email, name, password_hash, is_admin)
		VALUES ('cf-conc@example.com', 'CF Conc', 'hash', true)
		RETURNING id
	`).Scan(&ownerID); err != nil {
		t.Fatalf("insert owner: %v", err)
	}
	projSvc := projects.NewService(pool)
	svc := NewService(pool, nil)
	proj, err := projSvc.CreateProject(ctx, ownerID, "CF Conc Proj", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, ownerID, proj.ID, "CF Conc Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}

	raw := func(v any) json.RawMessage {
		b, _ := json.Marshal(v)
		return b
	}
	baseMs := time.Now().UTC().UnixMilli()
	hlcAt := func(c uint16) string { return (hlc.HLC{WallMs: baseMs, Counter: c}).String() }
	cid := uuid.New()

	listID := uuid.New()
	cardID := uuid.New()
	groupID := uuid.New()
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventListCreated, HLC: hlcAt(1),
		Payload: raw(map[string]any{"listId": listID, "title": "Todo", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create list: %v", err)
	}
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(2),
		Payload: raw(map[string]any{"cardId": cardID, "listId": listID, "title": "Quota Card", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create card: %v", err)
	}
	if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCustomFieldGroupCreated, HLC: hlcAt(3),
		Payload: raw(map[string]any{"groupId": groupID, "cardId": cardID, "name": "Quota Group", "position": 65536.0}),
	}); err != nil {
		t.Fatalf("create group: %v", err)
	}

	// Pre-populate MaxCustomFieldsPerGroup - 2 fields.
	for i := 0; i < MaxCustomFieldsPerGroup-2; i++ {
		if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
			OpID: uuid.New(), ClientID: cid, Type: model.EventCustomFieldCreated, HLC: hlcAt(uint16(10 + i)),
			Payload: raw(map[string]any{
				"fieldId": uuid.New(), "groupId": groupID,
				"name": fmt.Sprintf("Field %d", i), "value": "", "position": float64(65536 * (i + 1)),
			}),
		}); err != nil {
			t.Fatalf("seed field %d: %v", i, err)
		}
	}

	// 1. Race 6 concurrent CUSTOM_FIELD_CREATED calls -> only 2 may succeed (S3).
	var wg stdsync.WaitGroup
	startCh := make(chan struct{})
	var okCount, invalidCount atomic.Int32
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startCh
			_, opErr := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
				OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventCustomFieldCreated,
				HLC: hlcAt(uint16(200 + idx)),
				Payload: raw(map[string]any{
					"fieldId": uuid.New(), "groupId": groupID,
					"name": fmt.Sprintf("Race %d", idx), "value": "", "position": float64(65536 * (100 + idx)),
				}),
			})
			if opErr == nil {
				okCount.Add(1)
			} else if errors.Is(opErr, ErrInvalidPayload) {
				invalidCount.Add(1)
			} else {
				t.Errorf("concurrent field create %d unexpected err: %v", idx, opErr)
			}
		}(i)
	}
	close(startCh)
	wg.Wait()

	if okCount.Load() != 2 || invalidCount.Load() != 4 {
		t.Fatalf("expected 2 succeeded and 4 ErrInvalidPayload, got ok=%d invalid=%d", okCount.Load(), invalidCount.Load())
	}

	// 2. Race CARD_DELETED against concurrent custom field & group mutations -> zero deadlocks (B3).
	for round := 0; round < 5; round++ {
		cID := uuid.New()
		gID := uuid.New()
		fID := uuid.New()
		baseCounter := uint16(500 + round*20)
		if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
			OpID: uuid.New(), ClientID: cid, Type: model.EventCardCreated, HLC: hlcAt(baseCounter),
			Payload: raw(map[string]any{"cardId": cID, "listId": listID, "title": "Race Delete", "position": float64(65536 * (round + 2))}),
		}); err != nil {
			t.Fatalf("round %d create card: %v", round, err)
		}
		if _, err := svc.ApplyOp(ctx, board.ID, ownerID, model.OpRequest{
			OpID: uuid.New(), ClientID: cid, Type: model.EventCustomFieldGroupCreated, HLC: hlcAt(baseCounter + 1),
			Payload: raw(map[string]any{
				"groupId": gID, "cardId": cID, "name": "Group", "position": 65536.0,
				"fields": []map[string]any{{"fieldId": fID, "name": "F1", "position": 65536.0}},
			}),
		}); err != nil {
			t.Fatalf("round %d create group: %v", round, err)
		}

		var rwg stdsync.WaitGroup
		goCh := make(chan struct{})
		ops := []model.OpRequest{
			{
				OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventCardDeleted, HLC: hlcAt(baseCounter + 2),
				Payload: raw(map[string]any{"cardId": cID}),
			},
			{
				OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventCustomFieldGroupUpdated, HLC: hlcAt(baseCounter + 3),
				Payload: raw(map[string]any{"groupId": gID, "name": "Renamed"}),
			},
			{
				OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventCustomFieldUpdated, HLC: hlcAt(baseCounter + 4),
				Payload: raw(map[string]any{"fieldId": fID, "value": "Updated"}),
			},
			{
				OpID: uuid.New(), ClientID: uuid.New(), Type: model.EventCustomFieldDeleted, HLC: hlcAt(baseCounter + 5),
				Payload: raw(map[string]any{"fieldId": fID}),
			},
		}
		for _, op := range ops {
			rwg.Add(1)
			go func(req model.OpRequest) {
				defer rwg.Done()
				<-goCh
				if _, err := svc.ApplyOp(ctx, board.ID, ownerID, req); err != nil {
					t.Errorf("round %d op %s failed (possible deadlock): %v", round, req.Type, err)
				}
			}(op)
		}
		close(goCh)
		rwg.Wait()
	}
}
