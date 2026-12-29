package projects

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
)

const (
	defaultPositionGap   = 65536.0
	maxNameLen           = 120
	maxProjectDescLen    = 10000
	maxReorderProjects   = 500
	controlEventsChannel = "control_events"
	userEventsChannel    = "user_events"
)

var (
	ErrForbidden        = errors.New("forbidden")
	ErrNotFound         = errors.New("not found")
	ErrInvalidInput     = errors.New("invalid input")
	ErrLastProjectOwner = errors.New("cannot remove or demote the last project owner")
	ErrUserNotFound     = errors.New("target user not found or deactivated")

	hexColorRegex = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)
)

// ProjectMemberPreview is lightweight display metadata for project tile avatar stacks.
type ProjectMemberPreview struct {
	UserID    uuid.UUID `json:"userId"`
	Name      string    `json:"name"`
	AvatarURL *string   `json:"avatarUrl,omitempty"`
}

// ProjectSummary includes a project along with the caller's project role (if any),
// accessible board count, and top member previews for tile rendering without N+1 queries.
type ProjectSummary struct {
	model.Project
	Role          *model.ProjectRole     `json:"role,omitempty"`
	BoardCount    int                    `json:"boardCount"`
	MemberCount   int                    `json:"memberCount"`
	MemberPreview []ProjectMemberPreview `json:"memberPreview,omitempty"`
	CustomOrder   *int                   `json:"customOrder,omitempty"`
	IsPinned      bool                   `json:"isPinned"`
}

// ProjectMemberDetail enriches project_members with user display attributes.
type ProjectMemberDetail struct {
	ProjectID uuid.UUID         `json:"projectId"`
	UserID    uuid.UUID         `json:"userId"`
	Email     string            `json:"email"`
	Name      string            `json:"name"`
	AvatarURL *string           `json:"avatarUrl,omitempty"`
	Role      model.ProjectRole `json:"role"`
	CreatedAt time.Time         `json:"createdAt"`
}

// BoardSummary includes a board along with the caller's resolved effective access.
type BoardSummary struct {
	model.Board
	EffectiveRole model.BoardRole `json:"effectiveRole"`
	CanComment    bool            `json:"canComment"`
}

// BoardMemberDetail represents an effective member of a board (explicit or inherited from project).
type BoardMemberDetail struct {
	BoardID    uuid.UUID       `json:"boardId"`
	UserID     uuid.UUID       `json:"userId"`
	Email      string          `json:"email"`
	Name       string          `json:"name"`
	AvatarURL  *string         `json:"avatarUrl,omitempty"`
	Role       model.BoardRole `json:"role"`
	CanComment bool            `json:"canComment"`
	Inherited  bool            `json:"inherited"`
	CreatedAt  time.Time       `json:"createdAt"`
}

// Service implements online REST management for projects, boards, and hierarchical RBAC memberships.
type Service struct {
	pool *pgxpool.Pool
}

// NewService constructs a projects Service backed by PostgreSQL.
func NewService(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool}
}

// ListProjects returns active projects where caller is a project member or has explicit
// access to at least one active board inside the project, enriched with accessible board counts
// and top member previews.
func (s *Service) ListProjects(ctx context.Context, callerUserID uuid.UUID) ([]ProjectSummary, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT
			p.id, p.name, p.description, p.background_color, p.created_at, p.updated_at, pm.role,
			(
				SELECT COUNT(*)
				FROM boards b
				LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1
				WHERE b.project_id = p.id
				  AND b.deleted_at IS NULL
				  AND (pm.role IN ('owner', 'admin') OR bm.user_id IS NOT NULL)
			) AS board_count,
			(
				SELECT COUNT(*)
				FROM project_members pm2
				JOIN users u2 ON u2.id = pm2.user_id AND u2.is_deactivated = false
				WHERE pm2.project_id = p.id
			) AS member_count,
			COALESCE((
				SELECT json_agg(m ORDER BY m.created_at ASC, m.user_id ASC)
				FROM (
					SELECT pm3.user_id AS "userId", u3.name AS "name", u3.avatar_url AS "avatarUrl", pm3.created_at, pm3.user_id
					FROM project_members pm3
					JOIN users u3 ON u3.id = pm3.user_id AND u3.is_deactivated = false
					WHERE pm3.project_id = p.id
					ORDER BY pm3.created_at ASC, pm3.user_id ASC
					LIMIT 4
				) m
			), '[]'::json) AS member_preview,
			upp.position,
			COALESCE(upp.is_pinned, false)
		FROM projects p
		LEFT JOIN project_members pm
			ON pm.project_id = p.id AND pm.user_id = $1
		LEFT JOIN user_project_preferences upp
			ON upp.project_id = p.id AND upp.user_id = $1
		WHERE p.deleted_at IS NULL
			AND (
				pm.user_id IS NOT NULL
				OR EXISTS (
					SELECT 1
					FROM boards b
					JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1
					WHERE b.project_id = p.id AND b.deleted_at IS NULL
				)
			)
		ORDER BY COALESCE(upp.is_pinned, false) DESC, upp.position ASC NULLS FIRST, p.updated_at DESC, p.created_at DESC, p.id ASC
	`, callerUserID)
	if err != nil {
		return nil, fmt.Errorf("list projects: %w", err)
	}
	defer rows.Close()

	out := make([]ProjectSummary, 0)
	for rows.Next() {
		var ps ProjectSummary
		var rawPreview []byte
		if err := rows.Scan(
			&ps.ID, &ps.Name, &ps.Description, &ps.BackgroundColor, &ps.CreatedAt, &ps.UpdatedAt, &ps.Role,
			&ps.BoardCount, &ps.MemberCount, &rawPreview, &ps.CustomOrder, &ps.IsPinned,
		); err != nil {
			return nil, fmt.Errorf("scan project: %w", err)
		}
		if len(rawPreview) > 0 {
			if err := json.Unmarshal(rawPreview, &ps.MemberPreview); err != nil {
				return nil, fmt.Errorf("unmarshal member preview: %w", err)
			}
		}
		out = append(out, ps)
	}
	return out, rows.Err()
}

// ReorderProjects saves the caller's personal display order for accessible active projects.
// Preserves each project's is_pinned flag and leaves any unseen newly-joined projects unordered (NULLS FIRST).
func (s *Service) ReorderProjects(ctx context.Context, callerUserID uuid.UUID, projectIDs []uuid.UUID) ([]uuid.UUID, error) {
	if len(projectIDs) > maxReorderProjects {
		return nil, ErrInvalidInput
	}
	seen := make(map[uuid.UUID]struct{}, len(projectIDs))
	for _, pid := range projectIDs {
		if pid == uuid.Nil {
			return nil, ErrInvalidInput
		}
		if _, dup := seen[pid]; dup {
			return nil, ErrInvalidInput
		}
		seen[pid] = struct{}{}
	}

	var persisted []uuid.UUID
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT p.id
			FROM projects p
			LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1
			WHERE p.deleted_at IS NULL
			  AND (
				  pm.user_id IS NOT NULL
				  OR EXISTS (
					  SELECT 1
					  FROM boards b
					  JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1
					  WHERE b.project_id = p.id AND b.deleted_at IS NULL
				  )
			  )
		`, callerUserID)
		if err != nil {
			return fmt.Errorf("load accessible projects: %w", err)
		}
		accessibleSet := make(map[uuid.UUID]struct{})
		accessibleList := make([]uuid.UUID, 0)
		for rows.Next() {
			var pid uuid.UUID
			if err := rows.Scan(&pid); err != nil {
				rows.Close()
				return fmt.Errorf("scan accessible project: %w", err)
			}
			accessibleSet[pid] = struct{}{}
			accessibleList = append(accessibleList, pid)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		// Clean up stale preferences for projects the caller no longer accesses.
		if len(accessibleList) == 0 {
			if _, err := tx.Exec(ctx, `DELETE FROM user_project_preferences WHERE user_id = $1`, callerUserID); err != nil {
				return fmt.Errorf("prune user project preferences: %w", err)
			}
		} else {
			if _, err := tx.Exec(ctx, `
				DELETE FROM user_project_preferences
				WHERE user_id = $1 AND NOT (project_id = ANY($2))
			`, callerUserID, accessibleList); err != nil {
				return fmt.Errorf("prune user project preferences: %w", err)
			}
		}

		filtered := make([]uuid.UUID, 0, len(projectIDs))
		for _, pid := range projectIDs {
			if _, ok := accessibleSet[pid]; ok {
				filtered = append(filtered, pid)
			}
		}

		for idx, pid := range filtered {
			if _, err := tx.Exec(ctx, `
				INSERT INTO user_project_preferences (user_id, project_id, position, updated_at)
				VALUES ($1, $2, $3, now())
				ON CONFLICT (user_id, project_id) DO UPDATE
				SET position = EXCLUDED.position,
				    updated_at = EXCLUDED.updated_at
			`, callerUserID, pid, idx); err != nil {
				return fmt.Errorf("upsert user project order: %w", err)
			}
		}

		persisted = filtered
		return nil
	})
	if err != nil {
		return nil, err
	}
	return persisted, nil
}

// SetProjectPinned pins or unpins a project in the caller's personal project list without altering custom order.
func (s *Service) SetProjectPinned(ctx context.Context, callerUserID, projectID uuid.UUID, isPinned bool) (bool, error) {
	if projectID == uuid.Nil {
		return false, ErrInvalidInput
	}

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		var hasAccess bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1
				FROM projects p
				LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
				WHERE p.id = $1
				  AND p.deleted_at IS NULL
				  AND (
					  pm.user_id IS NOT NULL
					  OR EXISTS (
						  SELECT 1
						  FROM boards b
						  JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $2
						  WHERE b.project_id = p.id AND b.deleted_at IS NULL
					  )
				  )
			)
		`, projectID, callerUserID).Scan(&hasAccess); err != nil {
			return fmt.Errorf("check project access: %w", err)
		}
		if !hasAccess {
			return ErrForbidden
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO user_project_preferences (user_id, project_id, is_pinned, pinned_at, updated_at)
			VALUES ($1, $2, $3, CASE WHEN $3 THEN now() ELSE NULL END, now())
			ON CONFLICT (user_id, project_id) DO UPDATE
			SET is_pinned = EXCLUDED.is_pinned,
			    pinned_at = EXCLUDED.pinned_at,
			    updated_at = EXCLUDED.updated_at
		`, callerUserID, projectID, isPinned); err != nil {
			return fmt.Errorf("upsert project pin: %w", err)
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return isPinned, nil
}

// CreateProject creates a new project and adds the caller as project owner in one transaction.
func (s *Service) CreateProject(ctx context.Context, callerUserID uuid.UUID, rawName string, rawDesc *string, rawBackgroundColor ...*string) (ProjectSummary, error) {
	name, err := validateName(rawName)
	if err != nil {
		return ProjectSummary{}, err
	}
	desc, err := validateDescription(rawDesc)
	if err != nil {
		return ProjectSummary{}, err
	}
	var bgInput *string
	if len(rawBackgroundColor) > 0 {
		bgInput = rawBackgroundColor[0]
	}
	bgColor, err := validateBackgroundColor(bgInput)
	if err != nil {
		return ProjectSummary{}, err
	}

	var out ProjectSummary
	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO projects (name, description, background_color)
			VALUES ($1, $2, $3)
			RETURNING id, name, description, background_color, created_at, updated_at
		`, name, desc, bgColor).Scan(&out.ID, &out.Name, &out.Description, &out.BackgroundColor, &out.CreatedAt, &out.UpdatedAt); err != nil {
			return fmt.Errorf("insert project: %w", err)
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO project_members (project_id, user_id, role)
			VALUES ($1, $2, 'owner')
		`, out.ID, callerUserID); err != nil {
			return fmt.Errorf("insert project owner: %w", err)
		}
		role := model.ProjectRoleOwner
		out.Role = &role
		return nil
	})
	if err != nil {
		return ProjectSummary{}, err
	}
	return out, nil
}

// ProjectPatch represents optional fields that can be updated on a project.
type ProjectPatch struct {
	Name               *string
	Description        *string
	HasDescription     bool
	BackgroundColor    *string
	HasBackgroundColor bool
}

// UpdateProject updates a project's name, description, and/or background color (project owner or admin).
func (s *Service) UpdateProject(ctx context.Context, callerUserID, projectID uuid.UUID, patch ProjectPatch) (model.Project, error) {
	var cur model.Project
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		role, ok, err := auth.ResolveProjectRole(ctx, tx, projectID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageProject(role) {
			return ErrForbidden
		}

		err = tx.QueryRow(ctx, `
			SELECT id, name, description, background_color, created_at, updated_at
			FROM projects
			WHERE id = $1 AND deleted_at IS NULL
			FOR UPDATE
		`, projectID).Scan(&cur.ID, &cur.Name, &cur.Description, &cur.BackgroundColor, &cur.CreatedAt, &cur.UpdatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load project: %w", err)
		}

		if patch.Name != nil {
			name, err := validateName(*patch.Name)
			if err != nil {
				return err
			}
			cur.Name = name
		}
		if patch.HasDescription {
			desc, err := validateDescription(patch.Description)
			if err != nil {
				return err
			}
			cur.Description = desc
		}
		if patch.HasBackgroundColor {
			bg, err := validateBackgroundColor(patch.BackgroundColor)
			if err != nil {
				return err
			}
			cur.BackgroundColor = bg
		}

		err = tx.QueryRow(ctx, `
			UPDATE projects
			SET name = $1, description = $2, background_color = $3, updated_at = now()
			WHERE id = $4 AND deleted_at IS NULL
			RETURNING id, name, description, background_color, created_at, updated_at
		`, cur.Name, cur.Description, cur.BackgroundColor, projectID).Scan(
			&cur.ID, &cur.Name, &cur.Description, &cur.BackgroundColor, &cur.CreatedAt, &cur.UpdatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("update project: %w", err)
		}
		return nil
	})
	if err != nil {
		return model.Project{}, err
	}
	return cur, nil
}

// DeleteProject soft-deletes a project (project owner only) and emits BOARD_ACCESS_REVOKED
// control events for all active boards inside the project.
func (s *Service) DeleteProject(ctx context.Context, callerUserID, projectID uuid.UUID) error {
	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		role, ok, err := auth.ResolveProjectRole(ctx, tx, projectID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanDeleteProject(role) {
			return ErrForbidden
		}

		tag, err := tx.Exec(ctx, `
			UPDATE projects
			SET deleted_at = now(), updated_at = now()
			WHERE id = $1 AND deleted_at IS NULL
		`, projectID)
		if err != nil {
			return fmt.Errorf("soft-delete project: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}

		rows, err := tx.Query(ctx, `SELECT id FROM boards WHERE project_id = $1 AND deleted_at IS NULL`, projectID)
		if err != nil {
			return fmt.Errorf("query project boards for revocation: %w", err)
		}
		var boardIDs []uuid.UUID
		for rows.Next() {
			var bid uuid.UUID
			if err := rows.Scan(&bid); err != nil {
				rows.Close()
				return fmt.Errorf("scan board id: %w", err)
			}
			boardIDs = append(boardIDs, bid)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		for _, bid := range boardIDs {
			if err := notifyControlEventTx(ctx, tx, map[string]any{
				"type":      "BOARD_ACCESS_REVOKED",
				"projectId": projectID.String(),
				"boardId":   bid.String(),
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

// ListProjectMembers returns all members of a project (any member of the project may read).
func (s *Service) ListProjectMembers(ctx context.Context, callerUserID, projectID uuid.UUID) ([]ProjectMemberDetail, error) {
	if _, ok, err := auth.ResolveProjectRole(ctx, s.pool, projectID, callerUserID); err != nil {
		return nil, err
	} else if !ok {
		return nil, ErrForbidden
	}

	rows, err := s.pool.Query(ctx, `
		SELECT pm.project_id, pm.user_id, u.email, u.name, u.avatar_url, pm.role, pm.created_at
		FROM project_members pm
		JOIN users u ON u.id = pm.user_id
		WHERE pm.project_id = $1
		ORDER BY pm.created_at ASC, u.id ASC
	`, projectID)
	if err != nil {
		return nil, fmt.Errorf("list project members: %w", err)
	}
	defer rows.Close()

	out := make([]ProjectMemberDetail, 0)
	for rows.Next() {
		var m ProjectMemberDetail
		if err := rows.Scan(&m.ProjectID, &m.UserID, &m.Email, &m.Name, &m.AvatarURL, &m.Role, &m.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan project member: %w", err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// AddProjectMember adds or updates a user's project membership (project owner or admin).
// Only a project owner may assign the 'owner' role.
func (s *Service) AddProjectMember(ctx context.Context, callerUserID, projectID uuid.UUID, targetUserID *uuid.UUID, targetEmail string, role model.ProjectRole) (ProjectMemberDetail, error) {
	if !isValidProjectRole(role) {
		return ProjectMemberDetail{}, ErrInvalidInput
	}

	var detail ProjectMemberDetail
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		callerRole, ok, err := auth.ResolveProjectRole(ctx, tx, projectID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageProject(callerRole) {
			return ErrForbidden
		}
		if role == model.ProjectRoleOwner && callerRole != model.ProjectRoleOwner {
			return ErrForbidden
		}

		uid, email, name, avatar, err := resolveActiveUserTx(ctx, tx, targetUserID, targetEmail)
		if err != nil {
			return err
		}

		var prevRole model.ProjectRole
		hadPrev := true
		err = tx.QueryRow(ctx, `
			SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2 FOR UPDATE
		`, projectID, uid).Scan(&prevRole)
		if errors.Is(err, pgx.ErrNoRows) {
			hadPrev = false
		} else if err != nil {
			return fmt.Errorf("check existing project member: %w", err)
		}

		if hadPrev && prevRole == model.ProjectRoleOwner && role != model.ProjectRoleOwner {
			if callerRole != model.ProjectRoleOwner {
				return ErrForbidden
			}
			if err := ensureNotLastProjectOwnerTx(ctx, tx, projectID, uid); err != nil {
				return err
			}
		}

		var createdAt time.Time
		if err := tx.QueryRow(ctx, `
			INSERT INTO project_members (project_id, user_id, role)
			VALUES ($1, $2, $3)
			ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role
			RETURNING created_at
		`, projectID, uid, role).Scan(&createdAt); err != nil {
			return fmt.Errorf("upsert project member: %w", err)
		}

		// If downgraded from owner/admin to regular member, revoke or downgrade inherited board access.
		if hadPrev && (prevRole == model.ProjectRoleOwner || prevRole == model.ProjectRoleAdmin) && role == model.ProjectRoleMember {
			if err := emitProjectInheritanceLossEventsTx(ctx, tx, projectID, uid); err != nil {
				return err
			}
		}

		detail = ProjectMemberDetail{
			ProjectID: projectID,
			UserID:    uid,
			Email:     email,
			Name:      name,
			AvatarURL: avatar,
			Role:      role,
			CreatedAt: createdAt,
		}
		return nil
	})
	if err != nil {
		return ProjectMemberDetail{}, err
	}
	return detail, nil
}

// UpdateProjectMemberRole changes an existing project member's role.
func (s *Service) UpdateProjectMemberRole(ctx context.Context, callerUserID, projectID, targetUserID uuid.UUID, newRole model.ProjectRole) (ProjectMemberDetail, error) {
	if !isValidProjectRole(newRole) {
		return ProjectMemberDetail{}, ErrInvalidInput
	}

	var detail ProjectMemberDetail
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		callerRole, ok, err := auth.ResolveProjectRole(ctx, tx, projectID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageProject(callerRole) {
			return ErrForbidden
		}

		var prevRole model.ProjectRole
		err = tx.QueryRow(ctx, `
			SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2 FOR UPDATE
		`, projectID, targetUserID).Scan(&prevRole)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load project member: %w", err)
		}

		if (prevRole == model.ProjectRoleOwner || newRole == model.ProjectRoleOwner) && callerRole != model.ProjectRoleOwner {
			return ErrForbidden
		}
		if prevRole == model.ProjectRoleOwner && newRole != model.ProjectRoleOwner {
			if err := ensureNotLastProjectOwnerTx(ctx, tx, projectID, targetUserID); err != nil {
				return err
			}
		}

		if err := tx.QueryRow(ctx, `
			UPDATE project_members pm
			SET role = $1
			FROM users u
			WHERE pm.project_id = $2 AND pm.user_id = $3 AND u.id = pm.user_id
			RETURNING pm.project_id, pm.user_id, u.email, u.name, u.avatar_url, pm.role, pm.created_at
		`, newRole, projectID, targetUserID).Scan(
			&detail.ProjectID, &detail.UserID, &detail.Email, &detail.Name, &detail.AvatarURL, &detail.Role, &detail.CreatedAt,
		); err != nil {
			return fmt.Errorf("update project member role: %w", err)
		}

		if (prevRole == model.ProjectRoleOwner || prevRole == model.ProjectRoleAdmin) && newRole == model.ProjectRoleMember {
			if err := emitProjectInheritanceLossEventsTx(ctx, tx, projectID, targetUserID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return ProjectMemberDetail{}, err
	}
	return detail, nil
}

// RemoveProjectMember removes a member from a project and emits board revocation/downgrade
// control events if they previously inherited access via owner/admin.
func (s *Service) RemoveProjectMember(ctx context.Context, callerUserID, projectID, targetUserID uuid.UUID) error {
	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		callerRole, ok, err := auth.ResolveProjectRole(ctx, tx, projectID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageProject(callerRole) {
			return ErrForbidden
		}

		var prevRole model.ProjectRole
		err = tx.QueryRow(ctx, `
			SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2 FOR UPDATE
		`, projectID, targetUserID).Scan(&prevRole)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load project member for removal: %w", err)
		}

		if prevRole == model.ProjectRoleOwner {
			if callerRole != model.ProjectRoleOwner {
				return ErrForbidden
			}
			if err := ensureNotLastProjectOwnerTx(ctx, tx, projectID, targetUserID); err != nil {
				return err
			}
		}

		if _, err := tx.Exec(ctx, `
			DELETE FROM project_members WHERE project_id = $1 AND user_id = $2
		`, projectID, targetUserID); err != nil {
			return fmt.Errorf("delete project member: %w", err)
		}

		if prevRole == model.ProjectRoleOwner || prevRole == model.ProjectRoleAdmin {
			if err := emitProjectInheritanceLossEventsTx(ctx, tx, projectID, targetUserID); err != nil {
				return err
			}
		}
		return nil
	})
}

// ListBoards returns all active boards inside projectID that the caller has effective access to.
func (s *Service) ListBoards(ctx context.Context, callerUserID, projectID uuid.UUID) ([]BoardSummary, error) {
	// Ensure project exists and caller has access to either the project or at least one board in it.
	var projectActive bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM projects WHERE id = $1 AND deleted_at IS NULL)`, projectID).Scan(&projectActive); err != nil {
		return nil, fmt.Errorf("check project active: %w", err)
	}
	if !projectActive {
		return nil, ErrNotFound
	}

	rows, err := s.pool.Query(ctx, `
		SELECT
			b.id, b.project_id, b.name, b.position, b.last_seq, b.min_seq, b.created_at, b.updated_at,
			CASE
				WHEN pm.role IN ('owner', 'admin') THEN 'owner'::board_role
				ELSE bm.role
			END AS effective_role,
			CASE
				WHEN pm.role IN ('owner', 'admin') THEN true
				WHEN bm.role IN ('owner', 'editor') THEN true
				ELSE COALESCE(bm.can_comment, false)
			END AS can_comment
		FROM boards b
		JOIN projects p ON p.id = b.project_id AND p.deleted_at IS NULL
		LEFT JOIN project_members pm ON pm.project_id = b.project_id AND pm.user_id = $2
		LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $2
		WHERE b.project_id = $1
			AND b.deleted_at IS NULL
			AND (pm.role IN ('owner', 'admin') OR bm.user_id IS NOT NULL)
		ORDER BY b.position ASC, b.id ASC
	`, projectID, callerUserID)
	if err != nil {
		return nil, fmt.Errorf("list boards: %w", err)
	}
	defer rows.Close()

	boards := make([]BoardSummary, 0)
	for rows.Next() {
		var bs BoardSummary
		if err := rows.Scan(
			&bs.ID, &bs.ProjectID, &bs.Name, &bs.Position, &bs.LastSeq, &bs.MinSeq, &bs.CreatedAt, &bs.UpdatedAt,
			&bs.EffectiveRole, &bs.CanComment,
		); err != nil {
			return nil, fmt.Errorf("scan board: %w", err)
		}
		boards = append(boards, bs)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(boards) == 0 {
		// Regular project members with 0 accessible boards still get an empty slice; non-members get 403.
		if _, ok, err := auth.ResolveProjectRole(ctx, s.pool, projectID, callerUserID); err != nil {
			return nil, err
		} else if !ok {
			return nil, ErrForbidden
		}
	}

	return boards, nil
}

// CreateBoard creates a new board inside projectID (project owner or admin only).
func (s *Service) CreateBoard(ctx context.Context, callerUserID, projectID uuid.UUID, rawName string) (BoardSummary, error) {
	name, err := validateName(rawName)
	if err != nil {
		return BoardSummary{}, err
	}

	var out BoardSummary
	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		role, ok, err := auth.ResolveProjectRole(ctx, tx, projectID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageProject(role) {
			return ErrForbidden
		}

		var maxPos float64
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(MAX(position), 0)
			FROM boards
			WHERE project_id = $1 AND deleted_at IS NULL
		`, projectID).Scan(&maxPos); err != nil {
			return fmt.Errorf("compute next board position: %w", err)
		}
		nextPos := maxPos + defaultPositionGap

		if err := tx.QueryRow(ctx, `
			INSERT INTO boards (project_id, name, position)
			VALUES ($1, $2, $3)
			RETURNING id, project_id, name, position, last_seq, min_seq, created_at, updated_at
		`, projectID, name, nextPos).Scan(
			&out.ID, &out.ProjectID, &out.Name, &out.Position, &out.LastSeq, &out.MinSeq, &out.CreatedAt, &out.UpdatedAt,
		); err != nil {
			return fmt.Errorf("insert board: %w", err)
		}

		// Create the board's hidden system archive list so archived cards retain NOT NULL list_id
		// and composite (list_id, board_id) FKs independently of normal list deletions.
		if _, err := tx.Exec(ctx, `
			INSERT INTO lists (
				id, board_id, title, color, position,
				placement_hlc, placement_actor_id,
				title_hlc, title_actor_id,
				color_hlc, color_actor_id,
				is_archive
			) VALUES (
				gen_random_uuid(), $1, '__archive__', NULL, 1,
				0, 'system', 0, 'system', 0, 'system',
				true
			)
		`, out.ID); err != nil {
			return fmt.Errorf("insert board archive list: %w", err)
		}

		out.EffectiveRole = model.BoardRoleOwner
		out.CanComment = true
		return nil
	})
	if err != nil {
		return BoardSummary{}, err
	}
	return out, nil
}

// UpdateBoard renames or repositions a board (effective board owner only).
func (s *Service) UpdateBoard(ctx context.Context, callerUserID, boardID uuid.UUID, rawName *string, position *float64) (model.Board, error) {
	access, ok, err := auth.ResolveBoardAccess(ctx, s.pool, boardID, callerUserID)
	if err != nil {
		return model.Board{}, err
	}
	if !ok || !auth.CanManageBoard(access) {
		return model.Board{}, ErrForbidden
	}

	var cur model.Board
	err = s.pool.QueryRow(ctx, `
		SELECT id, project_id, name, position, last_seq, min_seq, created_at, updated_at
		FROM boards WHERE id = $1 AND deleted_at IS NULL
	`, boardID).Scan(&cur.ID, &cur.ProjectID, &cur.Name, &cur.Position, &cur.LastSeq, &cur.MinSeq, &cur.CreatedAt, &cur.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Board{}, ErrNotFound
	}
	if err != nil {
		return model.Board{}, fmt.Errorf("load board: %w", err)
	}

	if rawName != nil {
		name, err := validateName(*rawName)
		if err != nil {
			return model.Board{}, err
		}
		cur.Name = name
	}
	if position != nil {
		if *position <= 0 {
			return model.Board{}, ErrInvalidInput
		}
		cur.Position = *position
	}

	err = s.pool.QueryRow(ctx, `
		UPDATE boards
		SET name = $1, position = $2, updated_at = now()
		WHERE id = $3 AND deleted_at IS NULL
		RETURNING id, project_id, name, position, last_seq, min_seq, created_at, updated_at
	`, cur.Name, cur.Position, boardID).Scan(
		&cur.ID, &cur.ProjectID, &cur.Name, &cur.Position, &cur.LastSeq, &cur.MinSeq, &cur.CreatedAt, &cur.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Board{}, ErrNotFound
	}
	if err != nil {
		return model.Board{}, fmt.Errorf("update board: %w", err)
	}
	return cur, nil
}

// DeleteBoard soft-deletes a board (effective board owner only) and emits BOARD_ACCESS_REVOKED.
func (s *Service) DeleteBoard(ctx context.Context, callerUserID, boardID uuid.UUID) error {
	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageBoard(access) {
			return ErrForbidden
		}

		tag, err := tx.Exec(ctx, `
			UPDATE boards
			SET deleted_at = now(), updated_at = now()
			WHERE id = $1 AND deleted_at IS NULL
		`, boardID)
		if err != nil {
			return fmt.Errorf("soft-delete board: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}

		return notifyControlEventTx(ctx, tx, map[string]any{
			"type":    "BOARD_ACCESS_REVOKED",
			"boardId": boardID.String(),
		})
	})
}

// ListBoardMembers returns all effective members of a board (explicit board_members plus
// inherited project_members with owner/admin role). Any user with board read access may call it.
func (s *Service) ListBoardMembers(ctx context.Context, callerUserID, boardID uuid.UUID) ([]BoardMemberDetail, error) {
	if _, ok, err := auth.ResolveBoardAccess(ctx, s.pool, boardID, callerUserID); err != nil {
		return nil, err
	} else if !ok {
		return nil, ErrForbidden
	}

	rows, err := s.pool.Query(ctx, `
		SELECT
			b.id AS board_id,
			u.id AS user_id,
			u.email,
			u.name,
			u.avatar_url,
			CASE
				WHEN pm.role IN ('owner', 'admin') THEN 'owner'::board_role
				ELSE bm.role
			END AS effective_role,
			CASE
				WHEN pm.role IN ('owner', 'admin') THEN true
				WHEN bm.role IN ('owner', 'editor') THEN true
				ELSE COALESCE(bm.can_comment, false)
			END AS can_comment,
			(pm.role IN ('owner', 'admin') AND bm.user_id IS NULL) AS inherited,
			COALESCE(bm.created_at, pm.created_at) AS created_at
		FROM boards b
		JOIN users u ON u.is_deactivated = false
		LEFT JOIN project_members pm
			ON pm.project_id = b.project_id AND pm.user_id = u.id AND pm.role IN ('owner', 'admin')
		LEFT JOIN board_members bm
			ON bm.board_id = b.id AND bm.user_id = u.id
		WHERE b.id = $1
			AND b.deleted_at IS NULL
			AND (pm.user_id IS NOT NULL OR bm.user_id IS NOT NULL)
		ORDER BY inherited DESC, created_at ASC, u.id ASC
	`, boardID)
	if err != nil {
		return nil, fmt.Errorf("list board members: %w", err)
	}
	defer rows.Close()

	out := make([]BoardMemberDetail, 0)
	for rows.Next() {
		var m BoardMemberDetail
		if err := rows.Scan(
			&m.BoardID, &m.UserID, &m.Email, &m.Name, &m.AvatarURL,
			&m.Role, &m.CanComment, &m.Inherited, &m.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan board member: %w", err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// UpsertBoardMember adds or updates an explicit board_members row (effective board owner only).
// Emits BOARD_ROLE_CHANGED when updating an existing non-inherited member, and inserts a
// board_invited notification when adding a new member.
func (s *Service) UpsertBoardMember(ctx context.Context, callerUserID, boardID uuid.UUID, targetUserID *uuid.UUID, targetEmail string, role model.BoardRole, canComment bool) (BoardMemberDetail, error) {
	if !isValidBoardRole(role) {
		return BoardMemberDetail{}, ErrInvalidInput
	}
	if role == model.BoardRoleOwner || role == model.BoardRoleEditor {
		canComment = true
	}

	var detail BoardMemberDetail
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageBoard(access) {
			return ErrForbidden
		}

		uid, email, name, avatar, err := resolveActiveUserTx(ctx, tx, targetUserID, targetEmail)
		if err != nil {
			return err
		}

		var boardName string
		if err := tx.QueryRow(ctx, `SELECT name FROM boards WHERE id = $1 AND deleted_at IS NULL`, boardID).Scan(&boardName); err != nil {
			return ErrNotFound
		}

		var existed bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM board_members WHERE board_id = $1 AND user_id = $2)`, boardID, uid).Scan(&existed); err != nil {
			return fmt.Errorf("check board member existence: %w", err)
		}

		var createdAt time.Time
		if err := tx.QueryRow(ctx, `
			INSERT INTO board_members (board_id, user_id, role, can_comment)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (board_id, user_id) DO UPDATE
				SET role = EXCLUDED.role, can_comment = EXCLUDED.can_comment
			RETURNING created_at
		`, boardID, uid, role, canComment).Scan(&createdAt); err != nil {
			return fmt.Errorf("upsert board member: %w", err)
		}

		effectiveAccess, _, err := auth.ResolveBoardAccess(ctx, tx, boardID, uid)
		if err != nil {
			return err
		}

		if existed {
			if err := notifyControlEventTx(ctx, tx, map[string]any{
				"type":       "BOARD_ROLE_CHANGED",
				"userId":     uid.String(),
				"boardId":    boardID.String(),
				"role":       string(effectiveAccess.EffectiveRole),
				"canComment": effectiveAccess.CanComment,
			}); err != nil {
				return err
			}
		} else if uid != callerUserID {
			if err := insertBoardInvitedNotificationTx(ctx, tx, uid, callerUserID, boardID, boardName, effectiveAccess.EffectiveRole); err != nil {
				return err
			}
		}

		detail = BoardMemberDetail{
			BoardID:    boardID,
			UserID:     uid,
			Email:      email,
			Name:       name,
			AvatarURL:  avatar,
			Role:       effectiveAccess.EffectiveRole,
			CanComment: effectiveAccess.CanComment,
			Inherited:  false,
			CreatedAt:  createdAt,
		}
		return nil
	})
	if err != nil {
		return BoardMemberDetail{}, err
	}
	return detail, nil
}

// UpdateBoardMember updates role/canComment for an existing explicit board_members row and emits BOARD_ROLE_CHANGED.
func (s *Service) UpdateBoardMember(ctx context.Context, callerUserID, boardID, targetUserID uuid.UUID, role model.BoardRole, canComment bool) (BoardMemberDetail, error) {
	if !isValidBoardRole(role) {
		return BoardMemberDetail{}, ErrInvalidInput
	}
	if role == model.BoardRoleOwner || role == model.BoardRoleEditor {
		canComment = true
	}

	var detail BoardMemberDetail
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageBoard(access) {
			return ErrForbidden
		}

		if err := tx.QueryRow(ctx, `
			UPDATE board_members bm
			SET role = $1, can_comment = $2
			FROM users u
			WHERE bm.board_id = $3 AND bm.user_id = $4 AND u.id = bm.user_id
			RETURNING bm.board_id, bm.user_id, u.email, u.name, u.avatar_url, bm.created_at
		`, role, canComment, boardID, targetUserID).Scan(
			&detail.BoardID, &detail.UserID, &detail.Email, &detail.Name, &detail.AvatarURL, &detail.CreatedAt,
		); errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return fmt.Errorf("update board member: %w", err)
		}

		effectiveAccess, _, err := auth.ResolveBoardAccess(ctx, tx, boardID, targetUserID)
		if err != nil {
			return err
		}
		detail.Role = effectiveAccess.EffectiveRole
		detail.CanComment = effectiveAccess.CanComment

		return notifyControlEventTx(ctx, tx, map[string]any{
			"type":       "BOARD_ROLE_CHANGED",
			"userId":     targetUserID.String(),
			"boardId":    boardID.String(),
			"role":       string(effectiveAccess.EffectiveRole),
			"canComment": effectiveAccess.CanComment,
		})
	})
	if err != nil {
		return BoardMemberDetail{}, err
	}
	return detail, nil
}

// RemoveBoardMember removes an explicit board_members row (effective board owner only)
// and emits BOARD_ACCESS_REVOKED if the target user does not still inherit board access.
func (s *Service) RemoveBoardMember(ctx context.Context, callerUserID, boardID, targetUserID uuid.UUID) error {
	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !auth.CanManageBoard(access) {
			return ErrForbidden
		}

		tag, err := tx.Exec(ctx, `
			DELETE FROM board_members WHERE board_id = $1 AND user_id = $2
		`, boardID, targetUserID)
		if err != nil {
			return fmt.Errorf("delete board member: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}

		_, stillHasAccess, err := auth.ResolveBoardAccess(ctx, tx, boardID, targetUserID)
		if err != nil {
			return err
		}
		if !stillHasAccess {
			return notifyControlEventTx(ctx, tx, map[string]any{
				"type":    "BOARD_ACCESS_REVOKED",
				"userId":  targetUserID.String(),
				"boardId": boardID.String(),
			})
		}
		return nil
	})
}

func ensureNotLastProjectOwnerTx(ctx context.Context, tx pgx.Tx, projectID, excludingUserID uuid.UUID) error {
	rows, err := tx.Query(ctx, `
		SELECT user_id
		FROM project_members
		WHERE project_id = $1 AND role = 'owner'
		FOR UPDATE
	`, projectID)
	if err != nil {
		return fmt.Errorf("lock project owners: %w", err)
	}
	defer rows.Close()

	otherOwners := 0
	for rows.Next() {
		var uid uuid.UUID
		if err := rows.Scan(&uid); err != nil {
			return err
		}
		if uid != excludingUserID {
			otherOwners++
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if otherOwners == 0 {
		return ErrLastProjectOwner
	}
	return nil
}

func emitProjectInheritanceLossEventsTx(ctx context.Context, tx pgx.Tx, projectID, userID uuid.UUID) error {
	rows, err := tx.Query(ctx, `
		SELECT b.id, bm.role, bm.can_comment
		FROM boards b
		LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $2
		WHERE b.project_id = $1 AND b.deleted_at IS NULL
	`, projectID, userID)
	if err != nil {
		return fmt.Errorf("query project boards for inheritance loss: %w", err)
	}

	type boardState struct {
		boardID    uuid.UUID
		explicit   *model.BoardRole
		canComment *bool
	}
	var states []boardState
	for rows.Next() {
		var st boardState
		if err := rows.Scan(&st.boardID, &st.explicit, &st.canComment); err != nil {
			rows.Close()
			return fmt.Errorf("scan board state: %w", err)
		}
		states = append(states, st)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	for _, st := range states {
		if st.explicit == nil {
			if err := notifyControlEventTx(ctx, tx, map[string]any{
				"type":    "BOARD_ACCESS_REVOKED",
				"userId":  userID.String(),
				"boardId": st.boardID.String(),
			}); err != nil {
				return err
			}
			continue
		}

		// User still has explicit board membership; notify role change if no longer owner.
		if *st.explicit != model.BoardRoleOwner {
			canComment := *st.explicit == model.BoardRoleEditor || (st.canComment != nil && *st.canComment)
			if err := notifyControlEventTx(ctx, tx, map[string]any{
				"type":       "BOARD_ROLE_CHANGED",
				"userId":     userID.String(),
				"boardId":    st.boardID.String(),
				"role":       string(*st.explicit),
				"canComment": canComment,
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

func resolveActiveUserTx(ctx context.Context, tx pgx.Tx, userID *uuid.UUID, rawEmail string) (uuid.UUID, string, string, *string, error) {
	var (
		uid    uuid.UUID
		email  string
		name   string
		avatar *string
	)
	if userID != nil {
		err := tx.QueryRow(ctx, `
			SELECT id, email, name, avatar_url
			FROM users
			WHERE id = $1 AND is_deactivated = false
		`, *userID).Scan(&uid, &email, &name, &avatar)
		if errors.Is(err, pgx.ErrNoRows) {
			return uuid.Nil, "", "", nil, ErrUserNotFound
		}
		if err != nil {
			return uuid.Nil, "", "", nil, fmt.Errorf("lookup user by id: %w", err)
		}
		return uid, email, name, avatar, nil
	}

	normEmail, err := auth.NormalizeEmail(rawEmail)
	if err != nil {
		return uuid.Nil, "", "", nil, ErrInvalidInput
	}
	err = tx.QueryRow(ctx, `
		SELECT id, email, name, avatar_url
		FROM users
		WHERE lower(email) = $1 AND is_deactivated = false
	`, normEmail).Scan(&uid, &email, &name, &avatar)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, "", "", nil, ErrUserNotFound
	}
	if err != nil {
		return uuid.Nil, "", "", nil, fmt.Errorf("lookup user by email: %w", err)
	}
	return uid, email, name, avatar, nil
}

func insertBoardInvitedNotificationTx(ctx context.Context, tx pgx.Tx, targetUserID, actorUserID, boardID uuid.UUID, boardName string, role model.BoardRole) error {
	payloadBytes, err := json.Marshal(map[string]any{
		"boardName": boardName,
		"role":      string(role),
	})
	if err != nil {
		return fmt.Errorf("marshal board_invited payload: %w", err)
	}

	var notifID uuid.UUID
	if err := tx.QueryRow(ctx, `
		INSERT INTO notifications (user_id, actor_user_id, board_id, type, payload)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING id
	`, targetUserID, actorUserID, boardID, model.NotificationBoardInvited, payloadBytes).Scan(&notifID); err != nil {
		return fmt.Errorf("insert board_invited notification: %w", err)
	}

	wakeBytes, err := json.Marshal(map[string]string{
		"userId":         targetUserID.String(),
		"notificationId": notifID.String(),
	})
	if err != nil {
		return fmt.Errorf("marshal user_events wake-up: %w", err)
	}
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, userEventsChannel, string(wakeBytes)); err != nil {
		return fmt.Errorf("pg_notify user_events: %w", err)
	}
	return nil
}

func notifyControlEventTx(ctx context.Context, tx pgx.Tx, payload map[string]any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal control event: %w", err)
	}
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, controlEventsChannel, string(raw)); err != nil {
		return fmt.Errorf("pg_notify control_events: %w", err)
	}
	return nil
}

func validateName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" || utf8.RuneCountInString(name) > maxNameLen {
		return "", ErrInvalidInput
	}
	return name, nil
}

func validateDescription(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if utf8.RuneCountInString(trimmed) > maxProjectDescLen {
		return nil, ErrInvalidInput
	}
	if trimmed == "" {
		return nil, nil
	}
	return &trimmed, nil
}

func validateBackgroundColor(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil, nil
	}
	if !hexColorRegex.MatchString(trimmed) {
		return nil, ErrInvalidInput
	}
	upper := strings.ToUpper(trimmed)
	return &upper, nil
}

func isValidProjectRole(r model.ProjectRole) bool {
	return r == model.ProjectRoleOwner || r == model.ProjectRoleAdmin || r == model.ProjectRoleMember
}

func isValidBoardRole(r model.BoardRole) bool {
	return r == model.BoardRoleOwner || r == model.BoardRoleEditor || r == model.BoardRoleViewer
}
