package api

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/projects"
)

type optionalNullableString struct {
	Set   bool
	Value *string
}

func (o *optionalNullableString) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Value = nil
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	o.Value = &s
	return nil
}

type projectHandlers struct {
	svc                 *projects.Service
	memberInviteLimiter *TokenBucketLimiter
}

func (h *projectHandlers) handleListProjects(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	list, err := h.svc.ListProjects(r.Context(), principal.User.ID)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"projects": list})
}

func (h *projectHandlers) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	var req struct {
		Name            string  `json:"name"`
		Description     *string `json:"description"`
		BackgroundColor *string `json:"backgroundColor"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	proj, err := h.svc.CreateProject(r.Context(), principal.User.ID, req.Name, req.Description, req.BackgroundColor)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusCreated, map[string]any{"project": proj})
}

func (h *projectHandlers) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}

	var req struct {
		Name            *string                `json:"name"`
		Description     optionalNullableString `json:"description"`
		BackgroundColor optionalNullableString `json:"backgroundColor"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	proj, err := h.svc.UpdateProject(r.Context(), principal.User.ID, projectID, projects.ProjectPatch{
		Name:               req.Name,
		Description:        req.Description.Value,
		HasDescription:     req.Description.Set,
		BackgroundColor:    req.BackgroundColor.Value,
		HasBackgroundColor: req.BackgroundColor.Set,
	})
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"project": proj})
}

func (h *projectHandlers) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}

	if err := h.svc.DeleteProject(r.Context(), principal.User.ID, projectID); err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *projectHandlers) handleReorderProjects(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	var req struct {
		ProjectIDs []uuid.UUID `json:"projectIds"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	persisted, err := h.svc.ReorderProjects(r.Context(), principal.User.ID, req.ProjectIDs)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"projectIds": persisted})
}

func (h *projectHandlers) handleSetProjectPinned(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}
	var req struct {
		IsPinned bool `json:"isPinned"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	pinned, err := h.svc.SetProjectPinned(r.Context(), principal.User.ID, projectID, req.IsPinned)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{
		"projectId": projectID,
		"isPinned":  pinned,
	})
}

func (h *projectHandlers) handleListProjectMembers(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}

	members, err := h.svc.ListProjectMembers(r.Context(), principal.User.ID, projectID)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"members": members})
}

func (h *projectHandlers) handleAddProjectMember(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	if h.memberInviteLimiter != nil && !h.memberInviteLimiter.Allow(principal.User.ID.String()) {
		WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many member additions; please retry shortly")
		return
	}
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}

	var req struct {
		UserID *uuid.UUID        `json:"userId"`
		Email  string            `json:"email"`
		Role   model.ProjectRole `json:"role"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}
	if req.Role == "" {
		req.Role = model.ProjectRoleMember
	}

	member, err := h.svc.AddProjectMember(r.Context(), principal.User.ID, projectID, req.UserID, req.Email, req.Role)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusCreated, map[string]any{"member": member})
}

func (h *projectHandlers) handleUpdateProjectMember(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}
	targetUserID, ok := parsePathUUID(w, r, "userId")
	if !ok {
		return
	}

	var req struct {
		Role model.ProjectRole `json:"role"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	member, err := h.svc.UpdateProjectMemberRole(r.Context(), principal.User.ID, projectID, targetUserID, req.Role)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"member": member})
}

func (h *projectHandlers) handleRemoveProjectMember(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}
	targetUserID, ok := parsePathUUID(w, r, "userId")
	if !ok {
		return
	}

	if err := h.svc.RemoveProjectMember(r.Context(), principal.User.ID, projectID, targetUserID); err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *projectHandlers) handleListBoards(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}

	boards, err := h.svc.ListBoards(r.Context(), principal.User.ID, projectID)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"boards": boards})
}

func (h *projectHandlers) handleCreateBoard(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	projectID, ok := parsePathUUID(w, r, "projectId")
	if !ok {
		return
	}

	var req struct {
		Name string `json:"name"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	board, err := h.svc.CreateBoard(r.Context(), principal.User.ID, projectID, req.Name)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusCreated, map[string]any{"board": board})
}

func (h *projectHandlers) handleUpdateBoard(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	var req struct {
		Name     *string  `json:"name"`
		Position *float64 `json:"position"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	board, err := h.svc.UpdateBoard(r.Context(), principal.User.ID, boardID, req.Name, req.Position)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"board": board})
}

func (h *projectHandlers) handleDeleteBoard(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	if err := h.svc.DeleteBoard(r.Context(), principal.User.ID, boardID); err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *projectHandlers) handleListBoardMembers(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	members, err := h.svc.ListBoardMembers(r.Context(), principal.User.ID, boardID)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"members": members})
}

func (h *projectHandlers) handleAddBoardMember(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	if h.memberInviteLimiter != nil && !h.memberInviteLimiter.Allow(principal.User.ID.String()) {
		WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many member additions; please retry shortly")
		return
	}
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	var req struct {
		UserID     *uuid.UUID      `json:"userId"`
		Email      string          `json:"email"`
		Role       model.BoardRole `json:"role"`
		CanComment *bool           `json:"canComment"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}
	if req.Role == "" {
		req.Role = model.BoardRoleEditor
	}
	canComment := true
	if req.CanComment != nil {
		canComment = *req.CanComment
	}

	member, err := h.svc.UpsertBoardMember(r.Context(), principal.User.ID, boardID, req.UserID, req.Email, req.Role, canComment)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusCreated, map[string]any{"member": member})
}

func (h *projectHandlers) handleUpdateBoardMember(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	targetUserID, ok := parsePathUUID(w, r, "userId")
	if !ok {
		return
	}

	var req struct {
		Role       model.BoardRole `json:"role"`
		CanComment *bool           `json:"canComment"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}
	canComment := true
	if req.CanComment != nil {
		canComment = *req.CanComment
	}

	member, err := h.svc.UpdateBoardMember(r.Context(), principal.User.ID, boardID, targetUserID, req.Role, canComment)
	if err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"member": member})
}

func (h *projectHandlers) handleRemoveBoardMember(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	targetUserID, ok := parsePathUUID(w, r, "userId")
	if !ok {
		return
	}

	if err := h.svc.RemoveBoardMember(r.Context(), principal.User.ID, boardID, targetUserID); err != nil {
		h.writeProjectError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *projectHandlers) writeProjectError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, projects.ErrForbidden):
		WriteError(w, http.StatusForbidden, "FORBIDDEN", "Insufficient permissions for this resource")
	case errors.Is(err, projects.ErrNotFound):
		WriteError(w, http.StatusNotFound, "NOT_FOUND", "Resource not found")
	case errors.Is(err, projects.ErrInvalidInput):
		WriteError(w, http.StatusBadRequest, "INVALID_INPUT", "Invalid request input")
	case errors.Is(err, projects.ErrLastProjectOwner):
		WriteError(w, http.StatusConflict, "LAST_PROJECT_OWNER", "Project must retain at least one owner")
	case errors.Is(err, projects.ErrUserNotFound):
		WriteError(w, http.StatusNotFound, "USER_NOT_FOUND", "Target user not found or deactivated")
	default:
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Internal server error")
	}
}

func parsePathUUID(w http.ResponseWriter, r *http.Request, param string) (uuid.UUID, bool) {
	id, err := uuid.Parse(r.PathValue(param))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "INVALID_ID", "Invalid UUID for "+param)
		return uuid.Nil, false
	}
	return id, true
}
