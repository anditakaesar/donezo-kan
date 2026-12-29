package sync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
)

const (
	DefaultActivitiesLimit = 25
	MaxActivitiesLimit     = 100
)

// CardActivitiesPage is returned by GET /api/boards/{boardId}/cards/{cardId}/activities.
type CardActivitiesPage struct {
	Activities []model.CardActivity `json:"activities"`
	HasMore    bool                 `json:"hasMore"`
	NextCursor *string              `json:"nextCursor,omitempty"`
}

type stagedActivity struct {
	CardID  uuid.UUID
	Action  model.CardActivityAction
	Payload map[string]any
}

var (
	moveCategoryActions = []string{
		string(model.ActivityCardCreated),
		string(model.ActivityCardDuplicated),
		string(model.ActivityCardMoved),
		string(model.ActivityCardArchived),
		string(model.ActivityCardUnarchived),
	}
	commentCategoryActions = []string{
		string(model.ActivityCommentAdded),
		string(model.ActivityCommentDeleted),
	}
	changeCategoryActions = []string{
		string(model.ActivityTitleChanged),
		string(model.ActivityStartDateChanged),
		string(model.ActivityDueDateChanged),
		string(model.ActivityDueCompletedChanged),
		string(model.ActivityAssigneeAdded),
		string(model.ActivityAssigneeRemoved),
		string(model.ActivityLabelAttached),
		string(model.ActivityLabelDetached),
		string(model.ActivityTaskListAdded),
		string(model.ActivityTaskListDeleted),
		string(model.ActivityTaskAdded),
		string(model.ActivityTaskCompleted),
		string(model.ActivityTaskUncompleted),
		string(model.ActivityTaskDeleted),
		string(model.ActivityAttachmentAdded),
		string(model.ActivityAttachmentDeleted),
	}
)

func resolveActivityCategoryActions(category string) ([]string, error) {
	switch strings.ToLower(strings.TrimSpace(category)) {
	case "", "all":
		return nil, nil
	case "moves":
		return moveCategoryActions, nil
	case "comments":
		return commentCategoryActions, nil
	case "changes":
		return changeCategoryActions, nil
	default:
		return nil, fmt.Errorf("%w: invalid category %q (expected all, moves, comments, or changes)", ErrInvalidPayload, category)
	}
}

func encodeActivityCursor(id int64) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(id, 10)))
}

func decodeActivityCursor(raw string) (int64, error) {
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return 0, fmt.Errorf("%w: invalid cursor", ErrInvalidPayload)
	}
	id, err := strconv.ParseInt(string(b), 10, 64)
	if err != nil || id <= 0 {
		return 0, fmt.Errorf("%w: invalid cursor id", ErrInvalidPayload)
	}
	return id, nil
}

func timePtrEqual(a, b *time.Time) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return a.Equal(*b)
}

func insertCardActivitiesTx(
	ctx context.Context,
	tx pgx.Tx,
	boardID uuid.UUID,
	actorUserID uuid.UUID,
	now time.Time,
	activities []stagedActivity,
) error {
	for _, act := range activities {
		payload := act.Payload
		if payload == nil {
			payload = map[string]any{}
		}
		payloadBytes, err := json.Marshal(payload)
		if err != nil {
			return fmt.Errorf("marshal card activity %s payload: %w", act.Action, err)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO card_activities (board_id, card_id, actor_user_id, action, payload, created_at)
			VALUES ($1, $2, $3, $4, $5, $6)
		`, boardID, act.CardID, actorUserID, string(act.Action), payloadBytes, now); err != nil {
			return fmt.Errorf("insert card activity %s: %w", act.Action, err)
		}
	}
	return nil
}

func lookupListTitleTx(ctx context.Context, tx pgx.Tx, boardID, listID uuid.UUID) (string, error) {
	var title string
	err := tx.QueryRow(ctx, `
		SELECT title FROM lists WHERE id = $1 AND board_id = $2
	`, listID, boardID).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("lookup list title: %w", err)
	}
	return title, nil
}

func lookupUserNameTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID) (string, error) {
	var name string
	err := tx.QueryRow(ctx, `
		SELECT COALESCE(NULLIF(name, ''), email, 'Unknown User') FROM users WHERE id = $1
	`, userID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "Unknown User", nil
	}
	if err != nil {
		return "", fmt.Errorf("lookup user name: %w", err)
	}
	return name, nil
}

func lookupTaskListInfoTx(ctx context.Context, tx pgx.Tx, boardID, taskListID uuid.UUID) (uuid.UUID, string, error) {
	var cardID uuid.UUID
	var name string
	err := tx.QueryRow(ctx, `
		SELECT card_id, name FROM task_lists WHERE id = $1 AND board_id = $2
	`, taskListID, boardID).Scan(&cardID, &name)
	if err != nil {
		return uuid.Nil, "", fmt.Errorf("lookup task_list info: %w", err)
	}
	return cardID, name, nil
}

// ListCardActivities returns a newest-first keyset-paginated action history for an active (non-deleted, non-archived) card.
func (s *Service) ListCardActivities(
	ctx context.Context,
	boardID, cardID, callerUserID uuid.UUID,
	category string,
	limit int,
	cursor string,
) (CardActivitiesPage, error) {
	if limit <= 0 {
		limit = DefaultActivitiesLimit
	}
	if limit > MaxActivitiesLimit {
		limit = MaxActivitiesLimit
	}

	actionsFilter, err := resolveActivityCategoryActions(category)
	if err != nil {
		return CardActivitiesPage{}, err
	}

	var hasCursor bool
	var cursorID int64
	if strings.TrimSpace(cursor) != "" {
		cursorID, err = decodeActivityCursor(strings.TrimSpace(cursor))
		if err != nil {
			return CardActivitiesPage{}, err
		}
		hasCursor = true
	}

	page := CardActivitiesPage{
		Activities: make([]model.CardActivity, 0),
	}

	err = db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID); err != nil {
			return err
		} else if !ok {
			return ErrForbiddenBoardRead
		}

		var boardExists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM boards WHERE id = $1 AND deleted_at IS NULL)
		`, boardID).Scan(&boardExists); err != nil {
			return fmt.Errorf("check board exists: %w", err)
		}
		if !boardExists {
			return ErrBoardNotFound
		}

		// Active cards only: reject soft-deleted, archived, or cross-board card IDs.
		var cardActive bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1
				FROM cards
				WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL AND archived_at IS NULL
			)
		`, cardID, boardID).Scan(&cardActive); err != nil {
			return fmt.Errorf("check active card exists: %w", err)
		}
		if !cardActive {
			return ErrCardNotFound
		}

		rows, err := tx.Query(ctx, `
			SELECT
				ca.id,
				ca.board_id,
				ca.card_id,
				ca.actor_user_id,
				COALESCE(NULLIF(u.name, ''), u.email, 'Unknown User') AS actor_name,
				u.email AS actor_email,
				ca.action,
				ca.payload,
				ca.created_at
			FROM card_activities ca
			LEFT JOIN users u ON u.id = ca.actor_user_id
			WHERE ca.board_id = $1
			  AND ca.card_id = $2
			  AND ($3::text[] IS NULL OR ca.action = ANY($3))
			  AND ($4 = false OR ca.id < $5)
			ORDER BY ca.id DESC
			LIMIT $6
		`, boardID, cardID, actionsFilter, hasCursor, cursorID, limit+1)
		if err != nil {
			return fmt.Errorf("query card activities: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var item model.CardActivity
			var actionStr string
			if err := rows.Scan(
				&item.ID,
				&item.BoardID,
				&item.CardID,
				&item.ActorUserID,
				&item.ActorName,
				&item.ActorEmail,
				&actionStr,
				&item.Payload,
				&item.CreatedAt,
			); err != nil {
				return fmt.Errorf("scan card activity: %w", err)
			}
			item.Action = model.CardActivityAction(actionStr)
			if len(item.Payload) == 0 {
				item.Payload = json.RawMessage(`{}`)
			}

			if len(page.Activities) == limit {
				page.HasMore = true
				break
			}
			page.Activities = append(page.Activities, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		if page.HasMore && len(page.Activities) > 0 {
			last := page.Activities[len(page.Activities)-1]
			cur := encodeActivityCursor(last.ID)
			page.NextCursor = &cur
		}
		return nil
	})
	if err != nil {
		return CardActivitiesPage{}, err
	}
	return page, nil
}
