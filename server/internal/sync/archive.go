package sync

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

const (
	DefaultArchiveLimit = 25
	MaxArchiveLimit     = 100
)

// ArchivedCardsPage is returned by GET /api/boards/{boardId}/archived-cards.
type ArchivedCardsPage struct {
	Cards      []model.ArchivedCardSummary `json:"cards"`
	HasMore    bool                        `json:"hasMore"`
	NextCursor *string                     `json:"nextCursor,omitempty"`
	Total      int                         `json:"total"`
}

type cardChildren struct {
	CardLabels        []model.CardLabel
	CardAssignees     []model.CardAssignee
	TaskLists         []model.TaskList
	Tasks             []model.Task
	Comments          []model.Comment
	CustomFieldGroups []model.CustomFieldGroup
	CustomFields      []model.CustomField
}

// loadCardChildrenTx loads all active child rows belonging to cardID (for restore events
// and read-only archived card previews).
func loadCardChildrenTx(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) (cardChildren, error) {
	out := cardChildren{
		CardLabels:        make([]model.CardLabel, 0),
		CardAssignees:     make([]model.CardAssignee, 0),
		TaskLists:         make([]model.TaskList, 0),
		Tasks:             make([]model.Task, 0),
		Comments:          make([]model.Comment, 0),
		CustomFieldGroups: make([]model.CustomFieldGroup, 0),
		CustomFields:      make([]model.CustomField, 0),
	}

	// Card labels (filter out soft-deleted labels)
	{
		rows, err := tx.Query(ctx, `
			SELECT cl.board_id, cl.card_id, cl.label_id, cl.updated_hlc, cl.updated_actor_id, cl.created_at, cl.deleted_at
			FROM card_labels cl
			JOIN labels lb ON lb.id = cl.label_id AND lb.board_id = cl.board_id AND lb.deleted_at IS NULL
			WHERE cl.board_id = $1 AND cl.card_id = $2 AND cl.deleted_at IS NULL
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children labels: %w", err)
		}
		for rows.Next() {
			var cl model.CardLabel
			var uHLC int64
			if err := rows.Scan(&cl.BoardID, &cl.CardID, &cl.LabelID, &uHLC, &cl.UpdatedActorID, &cl.CreatedAt, &cl.DeletedAt); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child label: %w", err)
			}
			cl.UpdatedHLC, _ = hlc.FormatPacked(uHLC)
			out.CardLabels = append(out.CardLabels, cl)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	// Card assignees
	{
		rows, err := tx.Query(ctx, `
			SELECT ca.board_id, ca.card_id, ca.user_id, ca.updated_hlc, ca.updated_actor_id, ca.created_at, ca.deleted_at
			FROM card_assignees ca
			WHERE ca.board_id = $1 AND ca.card_id = $2 AND ca.deleted_at IS NULL
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children assignees: %w", err)
		}
		for rows.Next() {
			var ca model.CardAssignee
			var uHLC int64
			if err := rows.Scan(&ca.BoardID, &ca.CardID, &ca.UserID, &uHLC, &ca.UpdatedActorID, &ca.CreatedAt, &ca.DeletedAt); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child assignee: %w", err)
			}
			ca.UpdatedHLC, _ = hlc.FormatPacked(uHLC)
			out.CardAssignees = append(out.CardAssignees, ca)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	// Task lists
	{
		rows, err := tx.Query(ctx, `
			SELECT tl.id, tl.board_id, tl.card_id, tl.name, tl.position,
			       tl.placement_hlc, tl.placement_actor_id, tl.name_hlc, tl.name_actor_id,
			       tl.created_at, tl.updated_at, tl.deleted_at
			FROM task_lists tl
			WHERE tl.board_id = $1 AND tl.card_id = $2 AND tl.deleted_at IS NULL
			ORDER BY tl.position ASC, tl.id ASC
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children task_lists: %w", err)
		}
		for rows.Next() {
			var tl model.TaskList
			var pHLC, nHLC int64
			if err := rows.Scan(
				&tl.ID, &tl.BoardID, &tl.CardID, &tl.Name, &tl.Position,
				&pHLC, &tl.PlacementActorID, &nHLC, &tl.NameActorID,
				&tl.CreatedAt, &tl.UpdatedAt, &tl.DeletedAt,
			); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child task_list: %w", err)
			}
			tl.PlacementHLC, _ = hlc.FormatPacked(pHLC)
			tl.NameHLC, _ = hlc.FormatPacked(nHLC)
			out.TaskLists = append(out.TaskLists, tl)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	// Tasks belonging to active task_lists of this card
	{
		rows, err := tx.Query(ctx, `
			SELECT t.id, t.board_id, t.task_list_id, t.assignee_user_id, t.linked_card_id,
			       t.name, t.is_completed, t.position,
			       t.placement_hlc, t.placement_actor_id, t.name_hlc, t.name_actor_id,
			       t.completed_hlc, t.completed_actor_id, t.assignee_hlc, t.assignee_actor_id,
			       t.created_at, t.updated_at, t.deleted_at
			FROM tasks t
			JOIN task_lists tl ON tl.id = t.task_list_id AND tl.board_id = t.board_id AND tl.deleted_at IS NULL
			WHERE t.board_id = $1 AND tl.card_id = $2 AND t.deleted_at IS NULL
			ORDER BY t.task_list_id ASC, t.position ASC, t.id ASC
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children tasks: %w", err)
		}
		for rows.Next() {
			var tk model.Task
			var pHLC, nHLC, cHLC, aHLC int64
			if err := rows.Scan(
				&tk.ID, &tk.BoardID, &tk.TaskListID, &tk.AssigneeUserID, &tk.LinkedCardID,
				&tk.Name, &tk.IsCompleted, &tk.Position,
				&pHLC, &tk.PlacementActorID, &nHLC, &tk.NameActorID,
				&cHLC, &tk.CompletedActorID, &aHLC, &tk.AssigneeActorID,
				&tk.CreatedAt, &tk.UpdatedAt, &tk.DeletedAt,
			); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child task: %w", err)
			}
			tk.PlacementHLC, _ = hlc.FormatPacked(pHLC)
			tk.NameHLC, _ = hlc.FormatPacked(nHLC)
			tk.CompletedHLC, _ = hlc.FormatPacked(cHLC)
			tk.AssigneeHLC, _ = hlc.FormatPacked(aHLC)
			out.Tasks = append(out.Tasks, tk)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	// Comments
	{
		rows, err := tx.Query(ctx, `
			SELECT cm.id, cm.board_id, cm.card_id, cm.author_user_id, cm.body,
			       cm.body_hlc, cm.body_actor_id, cm.created_at, cm.updated_at, cm.deleted_at
			FROM comments cm
			WHERE cm.board_id = $1 AND cm.card_id = $2 AND cm.deleted_at IS NULL
			ORDER BY cm.created_at ASC, cm.id ASC
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children comments: %w", err)
		}
		for rows.Next() {
			var cm model.Comment
			var bHLC int64
			if err := rows.Scan(
				&cm.ID, &cm.BoardID, &cm.CardID, &cm.AuthorUserID, &cm.Body,
				&bHLC, &cm.BodyActorID, &cm.CreatedAt, &cm.UpdatedAt, &cm.DeletedAt,
			); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child comment: %w", err)
			}
			cm.BodyHLC, _ = hlc.FormatPacked(bHLC)
			out.Comments = append(out.Comments, cm)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	// Custom Field Groups
	{
		rows, err := tx.Query(ctx, `
			SELECT g.id, g.board_id, g.card_id, g.name, g.position,
			       g.placement_hlc, g.placement_actor_id, g.name_hlc, g.name_actor_id,
			       g.created_at, g.updated_at, g.deleted_at
			FROM custom_field_groups g
			WHERE g.board_id = $1 AND g.card_id = $2 AND g.deleted_at IS NULL
			ORDER BY g.position ASC, g.id ASC
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children custom_field_groups: %w", err)
		}
		for rows.Next() {
			var g model.CustomFieldGroup
			var pHLC, nHLC int64
			if err := rows.Scan(
				&g.ID, &g.BoardID, &g.CardID, &g.Name, &g.Position,
				&pHLC, &g.PlacementActorID, &nHLC, &g.NameActorID,
				&g.CreatedAt, &g.UpdatedAt, &g.DeletedAt,
			); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child custom_field_group: %w", err)
			}
			g.PlacementHLC, _ = hlc.FormatPacked(pHLC)
			g.NameHLC, _ = hlc.FormatPacked(nHLC)
			out.CustomFieldGroups = append(out.CustomFieldGroups, g)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	// Custom Fields belonging to active custom_field_groups of this card
	{
		rows, err := tx.Query(ctx, `
			SELECT f.id, f.board_id, f.group_id, f.name, f.value, f.show_on_front, f.position,
			       f.name_hlc, f.name_actor_id,
			       f.value_hlc, f.value_actor_id,
			       f.show_on_front_hlc, f.show_on_front_actor_id,
			       f.created_at, f.updated_at, f.deleted_at
			FROM custom_fields f
			JOIN custom_field_groups g ON g.id = f.group_id AND g.board_id = f.board_id AND g.deleted_at IS NULL
			WHERE f.board_id = $1 AND g.card_id = $2 AND f.deleted_at IS NULL
			ORDER BY f.group_id ASC, f.position ASC, f.id ASC
		`, boardID, cardID)
		if err != nil {
			return cardChildren{}, fmt.Errorf("query card children custom_fields: %w", err)
		}
		for rows.Next() {
			var cf model.CustomField
			var nHLC, vHLC, sHLC int64
			if err := rows.Scan(
				&cf.ID, &cf.BoardID, &cf.GroupID, &cf.Name, &cf.Value, &cf.ShowOnFrontOfCard, &cf.Position,
				&nHLC, &cf.NameActorID, &vHLC, &cf.ValueActorID, &sHLC, &cf.ShowOnFrontActorID,
				&cf.CreatedAt, &cf.UpdatedAt, &cf.DeletedAt,
			); err != nil {
				rows.Close()
				return cardChildren{}, fmt.Errorf("scan card child custom_field: %w", err)
			}
			cf.NameHLC, _ = hlc.FormatPacked(nHLC)
			cf.ValueHLC, _ = hlc.FormatPacked(vHLC)
			cf.ShowOnFrontHLC, _ = hlc.FormatPacked(sHLC)
			out.CustomFields = append(out.CustomFields, cf)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return cardChildren{}, err
		}
	}

	return out, nil
}

func encodeArchiveCursor(archivedAt time.Time, cardID uuid.UUID) string {
	raw := archivedAt.UTC().Format(time.RFC3339Nano) + "|" + cardID.String()
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

func decodeArchiveCursor(raw string) (time.Time, uuid.UUID, error) {
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return time.Time{}, uuid.Nil, fmt.Errorf("%w: invalid cursor", ErrInvalidPayload)
	}
	parts := strings.SplitN(string(b), "|", 2)
	if len(parts) != 2 {
		return time.Time{}, uuid.Nil, fmt.Errorf("%w: invalid cursor", ErrInvalidPayload)
	}
	ts, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil {
		return time.Time{}, uuid.Nil, fmt.Errorf("%w: invalid cursor timestamp", ErrInvalidPayload)
	}
	id, err := uuid.Parse(parts[1])
	if err != nil {
		return time.Time{}, uuid.Nil, fmt.Errorf("%w: invalid cursor id", ErrInvalidPayload)
	}
	return ts, id, nil
}

func escapeLikePattern(q string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + r.Replace(q) + "%"
}

// ListArchivedCards returns a keyset-paginated, searchable list of archived cards on boardID.
func (s *Service) ListArchivedCards(ctx context.Context, boardID, callerUserID uuid.UUID, query string, limit int, cursor string) (ArchivedCardsPage, error) {
	if limit <= 0 {
		limit = DefaultArchiveLimit
	}
	if limit > MaxArchiveLimit {
		limit = MaxArchiveLimit
	}

	var hasCursor bool
	var cursorTS time.Time
	var cursorID uuid.UUID
	if strings.TrimSpace(cursor) != "" {
		var err error
		cursorTS, cursorID, err = decodeArchiveCursor(strings.TrimSpace(cursor))
		if err != nil {
			return ArchivedCardsPage{}, err
		}
		hasCursor = true
	}

	trimmedQuery := strings.TrimSpace(query)
	var likePattern string
	if trimmedQuery != "" {
		likePattern = escapeLikePattern(trimmedQuery)
	}

	page := ArchivedCardsPage{
		Cards: make([]model.ArchivedCardSummary, 0),
	}

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID); err != nil {
			return err
		} else if !ok {
			return ErrForbiddenBoardRead
		}

		var boardExists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM boards WHERE id = $1 AND deleted_at IS NULL)`, boardID).Scan(&boardExists); err != nil {
			return fmt.Errorf("check board exists: %w", err)
		}
		if !boardExists {
			return ErrBoardNotFound
		}

		// Total matching archived count
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM cards c
			WHERE c.board_id = $1
			  AND c.deleted_at IS NULL
			  AND c.archived_at IS NOT NULL
			  AND ($2 = '' OR c.title ILIKE $2 ESCAPE '\' OR COALESCE(c.description, '') ILIKE $2 ESCAPE '\')
		`, boardID, likePattern).Scan(&page.Total); err != nil {
			return fmt.Errorf("count archived cards: %w", err)
		}

		rows, err := tx.Query(ctx, `
			SELECT
				c.id, c.board_id, c.list_id, c.creator_user_id, c.prev_list_id,
				c.title, c.description, c.start_date, c.due_date, c.is_due_completed, c.position, c.list_changed_at,
				c.placement_hlc, c.placement_actor_id, c.title_hlc, c.title_actor_id,
				c.description_hlc, c.description_actor_id,
				c.start_date_hlc, c.start_date_actor_id,
				c.due_date_hlc, c.due_date_actor_id,
				c.archived_at, c.archived_hlc, c.archived_actor_id,
				c.created_at, c.updated_at, c.deleted_at,
				pl.title AS prev_list_title,
				(pl.id IS NOT NULL AND pl.deleted_at IS NULL AND pl.is_archive = false) AS prev_list_alive,
				COALESCE((
					SELECT array_agg(cl.label_id)
					FROM card_labels cl
					JOIN labels lb ON lb.id = cl.label_id AND lb.board_id = cl.board_id AND lb.deleted_at IS NULL
					WHERE cl.board_id = c.board_id AND cl.card_id = c.id AND cl.deleted_at IS NULL
				), ARRAY[]::uuid[]) AS label_ids,
				COALESCE((
					SELECT array_agg(ca.user_id)
					FROM card_assignees ca
					WHERE ca.board_id = c.board_id AND ca.card_id = c.id AND ca.deleted_at IS NULL
				), ARRAY[]::uuid[]) AS assignee_ids,
				(
					SELECT COUNT(*)
					FROM tasks t
					JOIN task_lists tl ON tl.id = t.task_list_id AND tl.board_id = t.board_id AND tl.deleted_at IS NULL
					WHERE t.board_id = c.board_id AND tl.card_id = c.id AND t.deleted_at IS NULL
				) AS task_total,
				(
					SELECT COUNT(*)
					FROM tasks t
					JOIN task_lists tl ON tl.id = t.task_list_id AND tl.board_id = t.board_id AND tl.deleted_at IS NULL
					WHERE t.board_id = c.board_id AND tl.card_id = c.id AND t.deleted_at IS NULL AND t.is_completed = true
				) AS task_completed,
				(
					SELECT COUNT(*)
					FROM comments cm
					WHERE cm.board_id = c.board_id AND cm.card_id = c.id AND cm.deleted_at IS NULL
				) AS comment_count
			FROM cards c
			LEFT JOIN lists pl ON pl.id = c.prev_list_id AND pl.board_id = c.board_id
			WHERE c.board_id = $1
			  AND c.deleted_at IS NULL
			  AND c.archived_at IS NOT NULL
			  AND ($2 = '' OR c.title ILIKE $2 ESCAPE '\' OR COALESCE(c.description, '') ILIKE $2 ESCAPE '\')
			  AND ($3 = false OR (c.archived_at, c.id) < ($4, $5))
			ORDER BY c.archived_at DESC, c.id DESC
			LIMIT $6
		`, boardID, likePattern, hasCursor, cursorTS, cursorID, limit+1)
		if err != nil {
			return fmt.Errorf("query archived cards: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var item model.ArchivedCardSummary
			var pHLC, tHLC, dHLC, sHLC, dueHLC, aHLC int64
			if err := rows.Scan(
				&item.Card.ID, &item.Card.BoardID, &item.Card.ListID, &item.Card.CreatorUserID, &item.Card.PrevListID,
				&item.Card.Title, &item.Card.Description, &item.Card.StartDate, &item.Card.DueDate, &item.Card.IsDueCompleted,
				&item.Card.Position, &item.Card.ListChangedAt,
				&pHLC, &item.Card.PlacementActorID, &tHLC, &item.Card.TitleActorID,
				&dHLC, &item.Card.DescriptionActorID,
				&sHLC, &item.Card.StartDateActorID,
				&dueHLC, &item.Card.DueDateActorID,
				&item.Card.ArchivedAt, &aHLC, &item.Card.ArchivedActorID,
				&item.Card.CreatedAt, &item.Card.UpdatedAt, &item.Card.DeletedAt,
				&item.PrevListTitle, &item.PrevListAlive,
				&item.LabelIDs, &item.AssigneeIDs,
				&item.TaskTotal, &item.TaskCompleted, &item.CommentCount,
			); err != nil {
				return fmt.Errorf("scan archived card summary: %w", err)
			}
			item.Card.PlacementHLC, _ = hlc.FormatPacked(pHLC)
			item.Card.TitleHLC, _ = hlc.FormatPacked(tHLC)
			item.Card.DescriptionHLC, _ = hlc.FormatPacked(dHLC)
			item.Card.StartDateHLC, _ = hlc.FormatPacked(sHLC)
			item.Card.DueDateHLC, _ = hlc.FormatPacked(dueHLC)
			item.Card.ArchivedHLC, _ = hlc.FormatPacked(aHLC)
			if item.LabelIDs == nil {
				item.LabelIDs = make([]uuid.UUID, 0)
			}
			if item.AssigneeIDs == nil {
				item.AssigneeIDs = make([]uuid.UUID, 0)
			}

			if len(page.Cards) == limit {
				page.HasMore = true
				break
			}
			page.Cards = append(page.Cards, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		if page.HasMore && len(page.Cards) > 0 {
			last := page.Cards[len(page.Cards)-1].Card
			if last.ArchivedAt != nil {
				cur := encodeArchiveCursor(*last.ArchivedAt, last.ID)
				page.NextCursor = &cur
			}
		}
		return nil
	})
	if err != nil {
		return ArchivedCardsPage{}, err
	}
	return page, nil
}

// GetArchivedCardDetail returns the full read-only detail of a single archived card for drawer preview.
func (s *Service) GetArchivedCardDetail(ctx context.Context, boardID, cardID, callerUserID uuid.UUID) (model.ArchivedCardDetail, error) {
	var detail model.ArchivedCardDetail

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID); err != nil {
			return err
		} else if !ok {
			return ErrForbiddenBoardRead
		}

		var pHLC, tHLC, dHLC, sHLC, dueHLC, aHLC int64
		err := tx.QueryRow(ctx, `
			SELECT
				c.id, c.board_id, c.list_id, c.creator_user_id, c.prev_list_id,
				c.title, c.description, c.start_date, c.due_date, c.is_due_completed, c.position, c.list_changed_at,
				c.placement_hlc, c.placement_actor_id, c.title_hlc, c.title_actor_id,
				c.description_hlc, c.description_actor_id,
				c.start_date_hlc, c.start_date_actor_id,
				c.due_date_hlc, c.due_date_actor_id,
				c.archived_at, c.archived_hlc, c.archived_actor_id,
				c.created_at, c.updated_at, c.deleted_at,
				pl.title AS prev_list_title,
				(pl.id IS NOT NULL AND pl.deleted_at IS NULL AND pl.is_archive = false) AS prev_list_alive
			FROM cards c
			JOIN boards b ON b.id = c.board_id AND b.deleted_at IS NULL
			LEFT JOIN lists pl ON pl.id = c.prev_list_id AND pl.board_id = c.board_id
			WHERE c.board_id = $1 AND c.id = $2
			  AND c.deleted_at IS NULL
			  AND c.archived_at IS NOT NULL
		`, boardID, cardID).Scan(
			&detail.Card.ID, &detail.Card.BoardID, &detail.Card.ListID, &detail.Card.CreatorUserID, &detail.Card.PrevListID,
			&detail.Card.Title, &detail.Card.Description, &detail.Card.StartDate, &detail.Card.DueDate, &detail.Card.IsDueCompleted,
			&detail.Card.Position, &detail.Card.ListChangedAt,
			&pHLC, &detail.Card.PlacementActorID, &tHLC, &detail.Card.TitleActorID,
			&dHLC, &detail.Card.DescriptionActorID,
			&sHLC, &detail.Card.StartDateActorID,
			&dueHLC, &detail.Card.DueDateActorID,
			&detail.Card.ArchivedAt, &aHLC, &detail.Card.ArchivedActorID,
			&detail.Card.CreatedAt, &detail.Card.UpdatedAt, &detail.Card.DeletedAt,
			&detail.PrevListTitle, &detail.PrevListAlive,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrCardNotFound
		}
		if err != nil {
			return fmt.Errorf("load archived card detail: %w", err)
		}
		detail.Card.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		detail.Card.TitleHLC, _ = hlc.FormatPacked(tHLC)
		detail.Card.DescriptionHLC, _ = hlc.FormatPacked(dHLC)
		detail.Card.StartDateHLC, _ = hlc.FormatPacked(sHLC)
		detail.Card.DueDateHLC, _ = hlc.FormatPacked(dueHLC)
		detail.Card.ArchivedHLC, _ = hlc.FormatPacked(aHLC)

		children, err := loadCardChildrenTx(ctx, tx, boardID, cardID)
		if err != nil {
			return err
		}
		detail.CardLabels = children.CardLabels
		detail.CardAssignees = children.CardAssignees
		detail.TaskLists = children.TaskLists
		detail.Tasks = children.Tasks
		detail.Comments = children.Comments
		detail.CustomFieldGroups = children.CustomFieldGroups
		detail.CustomFields = children.CustomFields

		detail.Attachments = make([]model.CardAttachment, 0)
		attRows, err := tx.Query(ctx, `
			SELECT
				a.id,
				a.board_id,
				a.card_id,
				a.uploader_user_id,
				COALESCE(NULLIF(u.name, ''), u.email, 'Unknown User') AS uploader_name,
				a.filename,
				a.mime_type,
				a.size_bytes,
				a.created_at
			FROM card_attachments a
			LEFT JOIN users u ON u.id = a.uploader_user_id
			WHERE a.board_id = $1 AND a.card_id = $2
			ORDER BY a.created_at DESC, a.id DESC
		`, boardID, cardID)
		if err != nil {
			return fmt.Errorf("query archived card attachments: %w", err)
		}
		for attRows.Next() {
			var att model.CardAttachment
			if err := attRows.Scan(
				&att.ID,
				&att.BoardID,
				&att.CardID,
				&att.UploaderUserID,
				&att.UploaderName,
				&att.Filename,
				&att.MimeType,
				&att.SizeBytes,
				&att.CreatedAt,
			); err != nil {
				attRows.Close()
				return fmt.Errorf("scan archived card attachment: %w", err)
			}
			att.IsImage = model.IsPreviewableImageMime(att.MimeType)
			detail.Attachments = append(detail.Attachments, att)
		}
		attRows.Close()
		if err := attRows.Err(); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return model.ArchivedCardDetail{}, err
	}
	return detail, nil
}
