package sync

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

func TestCardActivityRecordingFilteringPaginationAndCascade(t *testing.T) {
	pool, _, svc, projSvc := setupSyncTestEnv(t)
	ctx := context.Background()

	owner := createSyncTestUser(t, pool, "act-owner@example.com", "Alice")
	bob := createSyncTestUser(t, pool, "act-bob@example.com", "Bob")

	proj, err := projSvc.CreateProject(ctx, owner, "Activity Project", nil)
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	board, err := projSvc.CreateBoard(ctx, owner, proj.ID, "Activity Board")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	if _, err := projSvc.AddProjectMember(ctx, owner, proj.ID, &bob, "", model.ProjectRoleMember); err != nil {
		t.Fatalf("AddProjectMember bob: %v", err)
	}
	if _, err := projSvc.UpsertBoardMember(ctx, owner, board.ID, &bob, "", model.BoardRoleEditor, true); err != nil {
		t.Fatalf("UpsertBoardMember bob: %v", err)
	}

	cid := uuid.New()
	nowMs := time.Now().UTC().UnixMilli()
	var counter uint16
	nextHLC := func() string {
		counter++
		return (hlc.HLC{WallMs: nowMs, Counter: counter}).String()
	}

	mustWin := func(opType model.BoardEventType, payload map[string]any) model.OpResponse {
		t.Helper()
		res, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
			OpID:     uuid.New(),
			ClientID: cid,
			Type:     opType,
			HLC:      nextHLC(),
			Payload:  mustRaw(t, payload),
		})
		if err != nil || res.Won == nil || !*res.Won {
			t.Fatalf("op %s failed: res=%+v err=%v", opType, res, err)
		}
		return res
	}

	listA := uuid.New()
	listB := uuid.New()
	cardID := uuid.New()
	labelID := uuid.New()
	taskListID := uuid.New()
	taskID := uuid.New()
	commentID := uuid.New()

	mustWin(model.EventListCreated, map[string]any{"listId": listA, "title": "Backlog", "position": 65536.0})
	mustWin(model.EventListCreated, map[string]any{"listId": listB, "title": "In Progress", "position": 131072.0})
	mustWin(model.EventLabelCreated, map[string]any{"labelId": labelID, "name": "Bug", "color": "#EF4444", "position": 65536.0})

	// 1. CARD_CREATED -> logged
	mustWin(model.EventCardCreated, map[string]any{
		"cardId": cardID, "listId": listA, "title": "Initial Title", "position": 65536.0,
	})

	// 2. Same-list reorder -> NOT logged
	mustWin(model.EventCardMoved, map[string]any{
		"cardId": cardID, "listId": listA, "position": 32768.0,
	})

	// 3. Cross-list move -> logged with point-in-time list titles
	moveOpID := uuid.New()
	moveHLC := nextHLC()
	if res, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: moveOpID, ClientID: cid, Type: model.EventCardMoved, HLC: moveHLC,
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "listId": listB, "position": 65536.0}),
	}); err != nil || res.Won == nil || !*res.Won {
		t.Fatalf("cross-list move failed: %+v err=%v", res, err)
	}
	// Replay same opId -> must NOT create duplicate activity
	if res, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: moveOpID, ClientID: cid, Type: model.EventCardMoved, HLC: moveHLC,
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "listId": listB, "position": 65536.0}),
	}); err != nil || !res.AlreadyProcessed {
		t.Fatalf("expected alreadyProcessed replay, got %+v err=%v", res, err)
	}

	// Rename listA later to verify earlier CARD_MOVED keeps historical snapshot "Backlog"
	mustWin(model.EventListUpdated, map[string]any{"listId": listA, "title": "Renamed Backlog"})

	// 4. Description-only update -> NOT logged
	mustWin(model.EventCardUpdated, map[string]any{"cardId": cardID, "description": "Some noisy markdown"})

	// 5. Title + startDate + dueDate + isDueCompleted -> 4 activities
	startT := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)
	dueT := time.Date(2026, 12, 30, 17, 0, 0, 0, time.UTC)
	mustWin(model.EventCardUpdated, map[string]any{
		"cardId":         cardID,
		"title":          "Updated Title",
		"startDate":      startT,
		"dueDate":        dueT,
		"isDueCompleted": true,
	})

	// Stale HLC update -> loses LWW and must NOT log any activity
	staleHLC := (hlc.HLC{WallMs: nowMs - 10_000, Counter: 1}).String()
	if res, err := svc.ApplyOp(ctx, board.ID, owner, model.OpRequest{
		OpID: uuid.New(), ClientID: cid, Type: model.EventCardUpdated, HLC: staleHLC,
		Payload: mustRaw(t, map[string]any{"cardId": cardID, "title": "Stale Title"}),
	}); err != nil || res.Won == nil || *res.Won {
		t.Fatalf("expected stale op to lose, got %+v err=%v", res, err)
	}

	// 6. Labels: attach + redundant attach + detach -> 2 activities
	mustWin(model.EventCardLabelAttached, map[string]any{"cardId": cardID, "labelId": labelID})
	mustWin(model.EventCardLabelAttached, map[string]any{"cardId": cardID, "labelId": labelID})
	mustWin(model.EventCardLabelDetached, map[string]any{"cardId": cardID, "labelId": labelID})

	// 7. Assignees: add + remove -> 2 activities
	mustWin(model.EventCardAssigneeAdded, map[string]any{"cardId": cardID, "assigneeUserId": bob})
	mustWin(model.EventCardAssigneeRemoved, map[string]any{"cardId": cardID, "assigneeUserId": bob})

	// 8. Checklists & tasks: create, rename (NOT logged), complete, uncomplete, delete task, delete checklist -> 6 activities
	mustWin(model.EventTaskListCreated, map[string]any{
		"taskListId": taskListID, "cardId": cardID, "name": "QA", "position": 65536.0,
	})
	mustWin(model.EventTaskCreated, map[string]any{
		"taskId": taskID, "taskListId": taskListID, "name": "Run smoke", "position": 65536.0,
	})
	mustWin(model.EventTaskUpdated, map[string]any{"taskId": taskID, "name": "Run smoke v2"})
	mustWin(model.EventTaskUpdated, map[string]any{"taskId": taskID, "isCompleted": true})
	mustWin(model.EventTaskUpdated, map[string]any{"taskId": taskID, "isCompleted": false})
	mustWin(model.EventTaskDeleted, map[string]any{"taskId": taskID})
	mustWin(model.EventTaskListDeleted, map[string]any{"taskListId": taskListID})

	// 9. Comments: create, edit (NOT logged), delete -> 2 activities, neither stores comment text
	const secretBody = "Super secret comment text that must never be copied into activities"
	mustWin(model.EventCommentCreated, map[string]any{"commentId": commentID, "cardId": cardID, "body": secretBody})
	mustWin(model.EventCommentUpdated, map[string]any{"commentId": commentID, "body": secretBody + " edited"})
	mustWin(model.EventCommentDeleted, map[string]any{"commentId": commentID})

	// 10. Archive -> active-only guard rejects listing while archived -> Unarchive
	mustWin(model.EventCardArchived, map[string]any{"cardId": cardID})
	if _, err := svc.ListCardActivities(ctx, board.ID, cardID, owner, "all", 25, ""); !errors.Is(err, ErrCardNotFound) {
		t.Fatalf("expected ErrCardNotFound for archived card activities, got %v", err)
	}
	mustWin(model.EventCardUnarchived, map[string]any{"cardId": cardID, "listId": listB})

	// Expected exact total:
	// moves (4): CARD_CREATED, CARD_MOVED, CARD_ARCHIVED, CARD_UNARCHIVED
	// comments (2): COMMENT_ADDED, COMMENT_DELETED
	// changes (14): TITLE_CHANGED, START_DATE_CHANGED, DUE_DATE_CHANGED, DUE_COMPLETED_CHANGED,
	//               LABEL_ATTACHED, LABEL_DETACHED, ASSIGNEE_ADDED, ASSIGNEE_REMOVED,
	//               TASK_LIST_ADDED, TASK_ADDED, TASK_COMPLETED, TASK_UNCOMPLETED, TASK_DELETED, TASK_LIST_DELETED
	// Total = 20
	var all []model.CardActivity
	seenIDs := make(map[int64]bool)
	cursor := ""
	for {
		page, err := svc.ListCardActivities(ctx, board.ID, cardID, owner, "all", 5, cursor)
		if err != nil {
			t.Fatalf("ListCardActivities page failed: %v", err)
		}
		for _, act := range page.Activities {
			if seenIDs[act.ID] {
				t.Fatalf("duplicate activity id %d across pagination", act.ID)
			}
			if len(all) > 0 && act.ID >= all[len(all)-1].ID {
				t.Fatalf("activities not strictly descending: prev=%d cur=%d", all[len(all)-1].ID, act.ID)
			}
			seenIDs[act.ID] = true
			all = append(all, act)
		}
		if !page.HasMore {
			if page.NextCursor != nil {
				t.Fatalf("expected nil nextCursor when hasMore=false")
			}
			break
		}
		if page.NextCursor == nil || *page.NextCursor == "" {
			t.Fatalf("expected non-empty nextCursor when hasMore=true")
		}
		cursor = *page.NextCursor
	}

	if len(all) != 20 {
		actions := make([]model.CardActivityAction, len(all))
		for i, a := range all {
			actions[i] = a.Action
		}
		t.Fatalf("expected 20 total activities, got %d: %v", len(all), actions)
	}

	// Verify point-in-time list title snapshot on CARD_MOVED and no comment text leak.
	var foundMove bool
	for _, act := range all {
		if strings.Contains(string(act.Payload), "Super secret") {
			t.Fatalf("activity %s leaked comment text in payload: %s", act.Action, string(act.Payload))
		}
		if act.ActorName != "Alice" {
			t.Fatalf("expected actorName Alice, got %q", act.ActorName)
		}
		if act.Action == model.ActivityCardMoved {
			foundMove = true
			var p map[string]any
			_ = json.Unmarshal(act.Payload, &p)
			if p["fromListTitle"] != "Backlog" || p["toListTitle"] != "In Progress" {
				t.Fatalf("expected historical move snapshot Backlog -> In Progress, got %+v", p)
			}
		}
	}
	if !foundMove {
		t.Fatalf("CARD_MOVED activity missing")
	}

	// Verify category filtering counts sum to total.
	movesPage, err := svc.ListCardActivities(ctx, board.ID, cardID, owner, "moves", 50, "")
	if err != nil || len(movesPage.Activities) != 4 {
		t.Fatalf("moves category = %d err=%v, want 4", len(movesPage.Activities), err)
	}
	commentsPage, err := svc.ListCardActivities(ctx, board.ID, cardID, owner, "comments", 50, "")
	if err != nil || len(commentsPage.Activities) != 2 {
		t.Fatalf("comments category = %d err=%v, want 2", len(commentsPage.Activities), err)
	}
	changesPage, err := svc.ListCardActivities(ctx, board.ID, cardID, owner, "changes", 50, "")
	if err != nil || len(changesPage.Activities) != 14 {
		t.Fatalf("changes category = %d err=%v, want 14", len(changesPage.Activities), err)
	}

	// Verify hard-deleting the card cascades all card_activities rows.
	if _, err := pool.Exec(ctx, `DELETE FROM cards WHERE id = $1`, cardID); err != nil {
		t.Fatalf("hard delete card: %v", err)
	}
	var remaining int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM card_activities WHERE card_id = $1`, cardID).Scan(&remaining); err != nil {
		t.Fatalf("count remaining activities: %v", err)
	}
	if remaining != 0 {
		t.Fatalf("expected 0 card_activities after card hard-delete cascade, got %d", remaining)
	}
}
