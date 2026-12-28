package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"donezo-kanban/server/internal/model"
)

// Querier is satisfied by both *pgxpool.Pool and pgx.Tx so RBAC checks can run
// seamlessly inside or outside transactions.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// ResolveBoardAccess executes the single hierarchical RBAC SQL query from Section 4.1
// of docs/production-architecture.md:
//   - project_members with role owner/admin inherit board role 'owner' and can_comment=true.
//   - regular project members require an explicit board_members row.
//   - users.is_admin NEVER grants implicit access to private boards.
//   - soft-deleted boards or soft-deleted parent projects return (zero, false, nil).
func ResolveBoardAccess(ctx context.Context, q Querier, boardID, userID uuid.UUID) (model.BoardAccess, bool, error) {
	var access model.BoardAccess
	err := q.QueryRow(ctx, `
		SELECT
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
		JOIN projects p
			ON p.id = b.project_id AND p.deleted_at IS NULL
		JOIN users u
			ON u.id = $2 AND u.is_deactivated = false
		LEFT JOIN project_members pm
			ON pm.project_id = b.project_id AND pm.user_id = u.id
		LEFT JOIN board_members bm
			ON bm.board_id = b.id AND bm.user_id = u.id
		WHERE b.id = $1
			AND b.deleted_at IS NULL
			AND (
				pm.role IN ('owner', 'admin')
				OR bm.user_id IS NOT NULL
			)
	`, boardID, userID).Scan(&access.EffectiveRole, &access.CanComment)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.BoardAccess{}, false, nil
	}
	if err != nil {
		return model.BoardAccess{}, false, fmt.Errorf("resolve board access: %w", err)
	}
	return access, true, nil
}

// ResolveProjectRole returns the caller's explicit role in project_members for an active project.
// users.is_admin does NOT grant implicit access to private projects.
func ResolveProjectRole(ctx context.Context, q Querier, projectID, userID uuid.UUID) (model.ProjectRole, bool, error) {
	var role model.ProjectRole
	err := q.QueryRow(ctx, `
		SELECT pm.role
		FROM project_members pm
		JOIN projects p ON p.id = pm.project_id AND p.deleted_at IS NULL
		JOIN users u ON u.id = pm.user_id AND u.is_deactivated = false
		WHERE pm.project_id = $1
			AND pm.user_id = $2
	`, projectID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("resolve project role: %w", err)
	}
	return role, true, nil
}

// CanWriteBoard reports whether the effective board role may mutate lists, cards, labels,
// checklists, and assignees.
func CanWriteBoard(a model.BoardAccess) bool {
	return a.EffectiveRole == model.BoardRoleOwner || a.EffectiveRole == model.BoardRoleEditor
}

// CanManageBoard reports whether the effective board role may manage board members,
// edit board settings, or soft-delete the board.
func CanManageBoard(a model.BoardAccess) bool {
	return a.EffectiveRole == model.BoardRoleOwner
}

// CanCreateComment reports whether the caller may create a new comment on the board.
func CanCreateComment(a model.BoardAccess) bool {
	return a.CanComment
}

// CanEditComment enforces author-only comment editing across all board roles.
func CanEditComment(authorUserID, callerUserID uuid.UUID) bool {
	return authorUserID == callerUserID
}

// CanDeleteComment allows either the comment author or an effective board owner to delete a comment.
func CanDeleteComment(a model.BoardAccess, authorUserID, callerUserID uuid.UUID) bool {
	return authorUserID == callerUserID || a.EffectiveRole == model.BoardRoleOwner
}

// CanManageProject reports whether the project role may manage members and create boards.
func CanManageProject(role model.ProjectRole) bool {
	return role == model.ProjectRoleOwner || role == model.ProjectRoleAdmin
}

// CanDeleteProject reports whether the project role may delete the project or transfer ownership.
func CanDeleteProject(role model.ProjectRole) bool {
	return role == model.ProjectRoleOwner
}
