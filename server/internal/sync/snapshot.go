package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

// BoardSnapshot is the full point-in-time state returned by GET /api/boards/{boardId}/snapshot.
type BoardSnapshot struct {
	BoardID       uuid.UUID             `json:"boardId"`
	Name          string                `json:"name"`
	LastSeq       int64                 `json:"lastSeq"`
	MinSeq        int64                 `json:"minSeq"`
	ServerTimeMs  int64                 `json:"serverTimeMs"`
	EffectiveRole model.BoardRole       `json:"effectiveRole"`
	CanComment    bool                  `json:"canComment"`
	Lists         []model.List          `json:"lists"`
	Cards         []model.Card          `json:"cards"`
	Labels        []model.Label         `json:"labels"`
	CardLabels    []model.CardLabel     `json:"cardLabels"`
	CardAssignees []model.CardAssignee  `json:"cardAssignees"`
	TaskLists             []model.TaskList             `json:"taskLists"`
	Tasks                 []model.Task                 `json:"tasks"`
	Comments              []model.Comment              `json:"comments"`
	BaseCustomFieldGroups []model.BaseCustomFieldGroup `json:"baseCustomFieldGroups"`
	CustomFieldGroups     []model.CustomFieldGroup     `json:"customFieldGroups"`
	CustomFields          []model.CustomField          `json:"customFields"`
	Members               []model.MemberProfile        `json:"members"`
}

// GetBoardSnapshot exports a consistent point-in-time snapshot of all active board entities
// inside a REPEATABLE READ read-only transaction.
func (s *Service) GetBoardSnapshot(ctx context.Context, boardID, callerUserID uuid.UUID) (BoardSnapshot, error) {
	var snap BoardSnapshot
	snap.BoardID = boardID
	snap.ServerTimeMs = s.nowMs()
	snap.Lists = make([]model.List, 0)
	snap.Cards = make([]model.Card, 0)
	snap.Labels = make([]model.Label, 0)
	snap.CardLabels = make([]model.CardLabel, 0)
	snap.CardAssignees = make([]model.CardAssignee, 0)
	snap.TaskLists = make([]model.TaskList, 0)
	snap.Tasks = make([]model.Task, 0)
	snap.Comments = make([]model.Comment, 0)
	snap.BaseCustomFieldGroups = make([]model.BaseCustomFieldGroup, 0)
	snap.CustomFieldGroups = make([]model.CustomFieldGroup, 0)
	snap.CustomFields = make([]model.CustomField, 0)
	snap.Members = make([]model.MemberProfile, 0)

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok {
			return ErrForbiddenBoardRead
		}
		snap.EffectiveRole = access.EffectiveRole
		snap.CanComment = access.CanComment

		err = tx.QueryRow(ctx, `
			SELECT name, last_seq, min_seq
			FROM boards
			WHERE id = $1 AND deleted_at IS NULL
		`, boardID).Scan(&snap.Name, &snap.LastSeq, &snap.MinSeq)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrBoardNotFound
		}
		if err != nil {
			return fmt.Errorf("load board header: %w", err)
		}

		// Lists
		if err := loadLists(ctx, tx, boardID, &snap.Lists); err != nil {
			return err
		}
		// Cards
		if err := loadCards(ctx, tx, boardID, &snap.Cards); err != nil {
			return err
		}
		// Labels
		if err := loadLabels(ctx, tx, boardID, &snap.Labels); err != nil {
			return err
		}
		// Card Labels
		if err := loadCardLabels(ctx, tx, boardID, &snap.CardLabels); err != nil {
			return err
		}
		// Card Assignees
		if err := loadCardAssignees(ctx, tx, boardID, &snap.CardAssignees); err != nil {
			return err
		}
		// Task Lists
		if err := loadTaskLists(ctx, tx, boardID, &snap.TaskLists); err != nil {
			return err
		}
		// Tasks
		if err := loadTasks(ctx, tx, boardID, &snap.Tasks); err != nil {
			return err
		}
		// Comments
		if err := loadComments(ctx, tx, boardID, &snap.Comments); err != nil {
			return err
		}
		// Base Custom Field Groups (board templates)
		if err := loadBaseCustomFieldGroups(ctx, tx, boardID, &snap.BaseCustomFieldGroups); err != nil {
			return err
		}
		// Card Custom Field Groups
		if err := loadCustomFieldGroups(ctx, tx, boardID, &snap.CustomFieldGroups); err != nil {
			return err
		}
		// Card Custom Fields
		if err := loadCustomFields(ctx, tx, boardID, &snap.CustomFields); err != nil {
			return err
		}
		// Board members display metadata
		if err := loadBoardMembers(ctx, tx, boardID, &snap.Members); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return BoardSnapshot{}, err
	}
	return snap, nil
}

func loadLists(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.List) error {
	rows, err := tx.Query(ctx, `
		SELECT id, board_id, title, color, is_done, position,
		       placement_hlc, placement_actor_id, title_hlc, title_actor_id,
		       color_hlc, color_actor_id, is_done_hlc, is_done_actor_id,
		       created_at, updated_at, deleted_at
		FROM lists
		WHERE board_id = $1 AND deleted_at IS NULL AND is_archive = false
		ORDER BY position ASC, id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query lists: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var l model.List
		var pHLC, tHLC, cHLC, dHLC int64
		if err := rows.Scan(
			&l.ID, &l.BoardID, &l.Title, &l.Color, &l.IsDone, &l.Position,
			&pHLC, &l.PlacementActorID, &tHLC, &l.TitleActorID,
			&cHLC, &l.ColorActorID, &dHLC, &l.IsDoneActorID,
			&l.CreatedAt, &l.UpdatedAt, &l.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan list: %w", err)
		}
		l.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		l.TitleHLC, _ = hlc.FormatPacked(tHLC)
		l.ColorHLC, _ = hlc.FormatPacked(cHLC)
		l.IsDoneHLC, _ = hlc.FormatPacked(dHLC)
		*dst = append(*dst, l)
	}
	return rows.Err()
}

func loadCards(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.Card) error {
	rows, err := tx.Query(ctx, `
		SELECT c.id, c.board_id, c.list_id, c.creator_user_id, c.prev_list_id,
		       c.title, c.description, c.start_date, c.due_date, c.is_due_completed, c.position, c.list_changed_at,
		       c.placement_hlc, c.placement_actor_id, c.title_hlc, c.title_actor_id,
		       c.description_hlc, c.description_actor_id,
		       c.start_date_hlc, c.start_date_actor_id,
		       c.due_date_hlc, c.due_date_actor_id,
		       c.archived_at, c.archived_hlc, c.archived_actor_id,
		       c.created_at, c.updated_at, c.deleted_at
		FROM cards c
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE c.board_id = $1 AND c.deleted_at IS NULL AND c.archived_at IS NULL
		ORDER BY c.list_id ASC, c.position ASC, c.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query cards: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var c model.Card
		var pHLC, tHLC, dHLC, sHLC, dueHLC, aHLC int64
		if err := rows.Scan(
			&c.ID, &c.BoardID, &c.ListID, &c.CreatorUserID, &c.PrevListID,
			&c.Title, &c.Description, &c.StartDate, &c.DueDate, &c.IsDueCompleted, &c.Position, &c.ListChangedAt,
			&pHLC, &c.PlacementActorID, &tHLC, &c.TitleActorID,
			&dHLC, &c.DescriptionActorID,
			&sHLC, &c.StartDateActorID,
			&dueHLC, &c.DueDateActorID,
			&c.ArchivedAt, &aHLC, &c.ArchivedActorID,
			&c.CreatedAt, &c.UpdatedAt, &c.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan card: %w", err)
		}
		c.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		c.TitleHLC, _ = hlc.FormatPacked(tHLC)
		c.DescriptionHLC, _ = hlc.FormatPacked(dHLC)
		c.StartDateHLC, _ = hlc.FormatPacked(sHLC)
		c.DueDateHLC, _ = hlc.FormatPacked(dueHLC)
		c.ArchivedHLC, _ = hlc.FormatPacked(aHLC)
		*dst = append(*dst, c)
	}
	return rows.Err()
}

func loadLabels(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.Label) error {
	rows, err := tx.Query(ctx, `
		SELECT id, board_id, name, color, position,
		       placement_hlc, placement_actor_id, meta_hlc, meta_actor_id,
		       created_at, updated_at, deleted_at
		FROM labels
		WHERE board_id = $1 AND deleted_at IS NULL
		ORDER BY position ASC, id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query labels: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var lb model.Label
		var pHLC, mHLC int64
		if err := rows.Scan(
			&lb.ID, &lb.BoardID, &lb.Name, &lb.Color, &lb.Position,
			&pHLC, &lb.PlacementActorID, &mHLC, &lb.MetaActorID,
			&lb.CreatedAt, &lb.UpdatedAt, &lb.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan label: %w", err)
		}
		lb.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		lb.MetaHLC, _ = hlc.FormatPacked(mHLC)
		*dst = append(*dst, lb)
	}
	return rows.Err()
}

func loadCardLabels(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.CardLabel) error {
	rows, err := tx.Query(ctx, `
		SELECT cl.board_id, cl.card_id, cl.label_id, cl.updated_hlc, cl.updated_actor_id, cl.created_at, cl.deleted_at
		FROM card_labels cl
		JOIN cards c ON c.id = cl.card_id AND c.board_id = cl.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		JOIN labels lb ON lb.id = cl.label_id AND lb.board_id = cl.board_id AND lb.deleted_at IS NULL
		WHERE cl.board_id = $1 AND cl.deleted_at IS NULL
	`, boardID)
	if err != nil {
		return fmt.Errorf("query card_labels: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var cl model.CardLabel
		var uHLC int64
		if err := rows.Scan(&cl.BoardID, &cl.CardID, &cl.LabelID, &uHLC, &cl.UpdatedActorID, &cl.CreatedAt, &cl.DeletedAt); err != nil {
			return fmt.Errorf("scan card_label: %w", err)
		}
		cl.UpdatedHLC, _ = hlc.FormatPacked(uHLC)
		*dst = append(*dst, cl)
	}
	return rows.Err()
}

func loadCardAssignees(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.CardAssignee) error {
	rows, err := tx.Query(ctx, `
		SELECT ca.board_id, ca.card_id, ca.user_id, ca.updated_hlc, ca.updated_actor_id, ca.created_at, ca.deleted_at
		FROM card_assignees ca
		JOIN cards c ON c.id = ca.card_id AND c.board_id = ca.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE ca.board_id = $1 AND ca.deleted_at IS NULL
	`, boardID)
	if err != nil {
		return fmt.Errorf("query card_assignees: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var ca model.CardAssignee
		var uHLC int64
		if err := rows.Scan(&ca.BoardID, &ca.CardID, &ca.UserID, &uHLC, &ca.UpdatedActorID, &ca.CreatedAt, &ca.DeletedAt); err != nil {
			return fmt.Errorf("scan card_assignee: %w", err)
		}
		ca.UpdatedHLC, _ = hlc.FormatPacked(uHLC)
		*dst = append(*dst, ca)
	}
	return rows.Err()
}

func loadTaskLists(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.TaskList) error {
	rows, err := tx.Query(ctx, `
		SELECT tl.id, tl.board_id, tl.card_id, tl.name, tl.position,
		       tl.placement_hlc, tl.placement_actor_id, tl.name_hlc, tl.name_actor_id,
		       tl.created_at, tl.updated_at, tl.deleted_at
		FROM task_lists tl
		JOIN cards c ON c.id = tl.card_id AND c.board_id = tl.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE tl.board_id = $1 AND tl.deleted_at IS NULL
		ORDER BY tl.card_id ASC, tl.position ASC, tl.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query task_lists: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var tl model.TaskList
		var pHLC, nHLC int64
		if err := rows.Scan(
			&tl.ID, &tl.BoardID, &tl.CardID, &tl.Name, &tl.Position,
			&pHLC, &tl.PlacementActorID, &nHLC, &tl.NameActorID,
			&tl.CreatedAt, &tl.UpdatedAt, &tl.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan task_list: %w", err)
		}
		tl.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		tl.NameHLC, _ = hlc.FormatPacked(nHLC)
		*dst = append(*dst, tl)
	}
	return rows.Err()
}

func loadTasks(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.Task) error {
	rows, err := tx.Query(ctx, `
		SELECT t.id, t.board_id, t.task_list_id, t.assignee_user_id, t.linked_card_id,
		       t.name, t.is_completed, t.position,
		       t.placement_hlc, t.placement_actor_id, t.name_hlc, t.name_actor_id,
		       t.completed_hlc, t.completed_actor_id, t.assignee_hlc, t.assignee_actor_id,
		       t.created_at, t.updated_at, t.deleted_at
		FROM tasks t
		JOIN task_lists tl ON tl.id = t.task_list_id AND tl.board_id = t.board_id AND tl.deleted_at IS NULL
		JOIN cards c ON c.id = tl.card_id AND c.board_id = tl.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE t.board_id = $1 AND t.deleted_at IS NULL
		ORDER BY t.task_list_id ASC, t.position ASC, t.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query tasks: %w", err)
	}
	defer rows.Close()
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
			return fmt.Errorf("scan task: %w", err)
		}
		tk.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		tk.NameHLC, _ = hlc.FormatPacked(nHLC)
		tk.CompletedHLC, _ = hlc.FormatPacked(cHLC)
		tk.AssigneeHLC, _ = hlc.FormatPacked(aHLC)
		*dst = append(*dst, tk)
	}
	return rows.Err()
}

func loadComments(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.Comment) error {
	rows, err := tx.Query(ctx, `
		SELECT cm.id, cm.board_id, cm.card_id, cm.author_user_id, cm.body,
		       cm.body_hlc, cm.body_actor_id, cm.created_at, cm.updated_at, cm.deleted_at
		FROM comments cm
		JOIN cards c ON c.id = cm.card_id AND c.board_id = cm.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE cm.board_id = $1 AND cm.deleted_at IS NULL
		ORDER BY cm.card_id ASC, cm.created_at ASC, cm.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query comments: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var cm model.Comment
		var bHLC int64
		if err := rows.Scan(
			&cm.ID, &cm.BoardID, &cm.CardID, &cm.AuthorUserID, &cm.Body,
			&bHLC, &cm.BodyActorID, &cm.CreatedAt, &cm.UpdatedAt, &cm.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan comment: %w", err)
		}
		cm.BodyHLC, _ = hlc.FormatPacked(bHLC)
		*dst = append(*dst, cm)
	}
	return rows.Err()
}

func loadBaseCustomFieldGroups(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.BaseCustomFieldGroup) error {
	rows, err := tx.Query(ctx, `
		SELECT id, board_id, name, fields, position,
		       meta_hlc, meta_actor_id, created_at, updated_at, deleted_at
		FROM base_custom_field_groups
		WHERE board_id = $1 AND deleted_at IS NULL
		ORDER BY position ASC, id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query base_custom_field_groups: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var bg model.BaseCustomFieldGroup
		var fieldsRaw []byte
		var mHLC int64
		if err := rows.Scan(
			&bg.ID, &bg.BoardID, &bg.Name, &fieldsRaw, &bg.Position,
			&mHLC, &bg.MetaActorID, &bg.CreatedAt, &bg.UpdatedAt, &bg.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan base_custom_field_group: %w", err)
		}
		bg.MetaHLC, _ = hlc.FormatPacked(mHLC)
		bg.Fields = make([]model.BaseCustomFieldTemplate, 0)
		if len(fieldsRaw) > 0 {
			_ = json.Unmarshal(fieldsRaw, &bg.Fields)
		}
		*dst = append(*dst, bg)
	}
	return rows.Err()
}

func loadCustomFieldGroups(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.CustomFieldGroup) error {
	rows, err := tx.Query(ctx, `
		SELECT g.id, g.board_id, g.card_id, g.name, g.position,
		       g.placement_hlc, g.placement_actor_id, g.name_hlc, g.name_actor_id,
		       g.created_at, g.updated_at, g.deleted_at
		FROM custom_field_groups g
		JOIN cards c ON c.id = g.card_id AND c.board_id = g.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE g.board_id = $1 AND g.deleted_at IS NULL
		ORDER BY g.card_id ASC, g.position ASC, g.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query custom_field_groups: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var g model.CustomFieldGroup
		var pHLC, nHLC int64
		if err := rows.Scan(
			&g.ID, &g.BoardID, &g.CardID, &g.Name, &g.Position,
			&pHLC, &g.PlacementActorID, &nHLC, &g.NameActorID,
			&g.CreatedAt, &g.UpdatedAt, &g.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan custom_field_group: %w", err)
		}
		g.PlacementHLC, _ = hlc.FormatPacked(pHLC)
		g.NameHLC, _ = hlc.FormatPacked(nHLC)
		*dst = append(*dst, g)
	}
	return rows.Err()
}

func loadCustomFields(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.CustomField) error {
	rows, err := tx.Query(ctx, `
		SELECT f.id, f.board_id, f.group_id, f.name, f.value, f.show_on_front, f.position,
		       f.name_hlc, f.name_actor_id,
		       f.value_hlc, f.value_actor_id,
		       f.show_on_front_hlc, f.show_on_front_actor_id,
		       f.created_at, f.updated_at, f.deleted_at
		FROM custom_fields f
		JOIN custom_field_groups g ON g.id = f.group_id AND g.board_id = f.board_id AND g.deleted_at IS NULL
		JOIN cards c ON c.id = g.card_id AND c.board_id = g.board_id AND c.deleted_at IS NULL AND c.archived_at IS NULL
		JOIN lists l ON l.id = c.list_id AND l.board_id = c.board_id AND l.deleted_at IS NULL AND l.is_archive = false
		WHERE f.board_id = $1 AND f.deleted_at IS NULL
		ORDER BY f.group_id ASC, f.position ASC, f.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query custom_fields: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var cf model.CustomField
		var nHLC, vHLC, sHLC int64
		if err := rows.Scan(
			&cf.ID, &cf.BoardID, &cf.GroupID, &cf.Name, &cf.Value, &cf.ShowOnFrontOfCard, &cf.Position,
			&nHLC, &cf.NameActorID, &vHLC, &cf.ValueActorID, &sHLC, &cf.ShowOnFrontActorID,
			&cf.CreatedAt, &cf.UpdatedAt, &cf.DeletedAt,
		); err != nil {
			return fmt.Errorf("scan custom_field: %w", err)
		}
		cf.NameHLC, _ = hlc.FormatPacked(nHLC)
		cf.ValueHLC, _ = hlc.FormatPacked(vHLC)
		cf.ShowOnFrontHLC, _ = hlc.FormatPacked(sHLC)
		*dst = append(*dst, cf)
	}
	return rows.Err()
}

func loadBoardMembers(ctx context.Context, tx pgx.Tx, boardID uuid.UUID, dst *[]model.MemberProfile) error {
	rows, err := tx.Query(ctx, `
		SELECT
			u.id, u.name, u.email, u.avatar_url,
			CASE
				WHEN pm.role IN ('owner', 'admin') THEN 'owner'::board_role
				ELSE bm.role
			END AS effective_role
		FROM boards b
		JOIN users u ON u.is_deactivated = false
		LEFT JOIN project_members pm
			ON pm.project_id = b.project_id AND pm.user_id = u.id AND pm.role IN ('owner', 'admin')
		LEFT JOIN board_members bm
			ON bm.board_id = b.id AND bm.user_id = u.id
		WHERE b.id = $1 AND b.deleted_at IS NULL
			AND (pm.user_id IS NOT NULL OR bm.user_id IS NOT NULL)
		ORDER BY u.name ASC, u.id ASC
	`, boardID)
	if err != nil {
		return fmt.Errorf("query board members: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var m model.MemberProfile
		if err := rows.Scan(&m.UserID, &m.Name, &m.Email, &m.AvatarURL, &m.Role); err != nil {
			return fmt.Errorf("scan board member profile: %w", err)
		}
		*dst = append(*dst, m)
	}
	return rows.Err()
}
