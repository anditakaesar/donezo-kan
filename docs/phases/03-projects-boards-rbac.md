# Phase 3: Projects, Boards & Hierarchical RBAC

## Goal

Implement the online REST services for projects, boards, and team memberships (`project_members` and `board_members`), enforce the single-query hierarchical RBAC resolver across all board/project operations, emit PostgreSQL `control_events` on membership revocation or role changes, and prove strict cross-board and private-board isolation (including confirming that `users.is_admin` does NOT bypass board RBAC).

## Deliverables & Files to Create

- `server/internal/auth/rbac.go` — Single-source-of-truth hierarchical RBAC queries:
  - `ResolveBoardAccess(ctx, q, boardID, userID) (BoardAccess, bool, error)` executing the exact SQL query from Section 4.1 of `docs/production-architecture.md` (`project_members` `owner`/`admin` inherit board `owner` + `can_comment=true`; otherwise requires explicit `board_members` row; ignores soft-deleted boards and projects).
  - `ResolveProjectRole(ctx, q, projectID, userID) (ProjectRole, bool, error)` for project-level endpoints.
  - Permission helper methods: `CanRead()`, `CanWriteBoard()`, `CanManageBoardMembers()`, `CanComment()`, `CanDeleteComment(authorID, callerID)`.
- `server/internal/projects/service.go` — Transactional REST service:
  - **Projects**: `ListProjects` (projects where user is a `project_member` OR has explicit `board_members` access to at least one active board in the project), `CreateProject` (creates project + inserts caller as `project_members(role='owner')` in one tx), `UpdateProject` (project `owner`/`admin`), `DeleteProject` (project `owner` only; soft-deletes project + cascades control revocation for its boards).
  - **Project Members**: `ListProjectMembers`, `AddProjectMember` (by email or `userId`), `UpdateProjectMemberRole` (prevent removing/demoting the last project `owner`; emit `BOARD_ACCESS_REVOKED` or `BOARD_ROLE_CHANGED` control events when downgrading `owner`/`admin` -> `member`), `RemoveProjectMember` (prevent removing last `owner`; emit `control_events`).
  - **Boards**: `ListBoards` (only active boards in project where caller has effective access, ordered by `position, id`), `CreateBoard` (project `owner`/`admin`; computes next fractional position `max + 65536`), `UpdateBoard` (effective board `owner`), `DeleteBoard` (effective board `owner`; soft-deletes board + emits `BOARD_ACCESS_REVOKED`).
  - **Board Members**: `ListBoardMembers` (returns explicit board members + inherited project owners/admins with display info), `UpsertBoardMember`, `UpdateBoardMember` (`role`, `can_comment`), `RemoveBoardMember`. Every membership downgrade or removal emits `pg_notify('control_events', ...)` inside the same transaction.
  - **Board Invitation Notification**: Adding a user to a board inserts a `board_invited` row in `notifications` + emits `pg_notify('user_events', ...)` in the same tx.
- `server/internal/api/projects_handlers.go` — HTTP handlers with strict input validation (names `<= 120` chars, descriptions `<= 10,000` chars, UUID parsing, valid role enums) mounted on `router.go`:
  - `GET/POST /api/projects`
  - `PATCH/DELETE /api/projects/{projectId}`
  - `GET/POST /api/projects/{projectId}/members`
  - `PATCH/DELETE /api/projects/{projectId}/members/{userId}`
  - `GET/POST /api/projects/{projectId}/boards`
  - `PATCH/DELETE /api/boards/{boardId}`
  - `GET/POST /api/boards/{boardId}/members`
  - `PATCH/DELETE /api/boards/{boardId}/members/{userId}`
- `server/internal/projects/projects_integration_test.go` — Real PostgreSQL integration tests (`TEST_DATABASE_URL`).

## Key Invariants & Edge Cases

- **Least-privilege instance admin**: An instance admin (`users.is_admin = true`) who is NOT in `project_members` or `board_members` gets `403`/`404` on private projects and boards.
- **No orphaned ownership**: Cannot remove or demote the sole remaining `owner` of a project (`409 LAST_PROJECT_OWNER`).
- **Soft-deleted project hides child boards**: `ResolveBoardAccess` joins `projects p ON p.id = b.project_id AND p.deleted_at IS NULL` so soft-deleting a project immediately revokes access to every board inside it.
- **Revocation payload contract**:
  - `{"type":"BOARD_ACCESS_REVOKED","userId":"...","boardId":"..."}` (or `projectId` when project-wide)
  - `{"type":"BOARD_ROLE_CHANGED","userId":"...","boardId":"...","role":"viewer","canComment":false}`
  - Note: when a `project_members` `admin` is downgraded to `member`, check if they still hold an explicit `board_members` row for each board in the project: if yes, emit `BOARD_ROLE_CHANGED` with their explicit role; if no, emit `BOARD_ACCESS_REVOKED`.

## Verification Checklist

1. `go vet ./...` and `go build ./...` pass in `server/`.
2. `TEST_DATABASE_URL=... go test -v ./internal/auth/... ./internal/projects/...` passes real PostgreSQL integration tests covering:
   - Full permission matrix (Table 4.2): project `owner`, project `admin`, project `member` (no board row -> denied), board `owner`, board `editor`, board `viewer` (with `can_comment=true` and `false`), and `users.is_admin=true` non-member (denied on private board).
   - Last project owner protection.
   - Project `admin -> member` downgrade emits exact `control_events` via `LISTEN control_events` (`BOARD_ACCESS_REVOKED` when no explicit board row; `BOARD_ROLE_CHANGED` when explicit board row exists).
   - Board member removal and role downgrade emit `control_events` inside the committing transaction.
   - Soft-deleting a project revokes effective access to its boards.
