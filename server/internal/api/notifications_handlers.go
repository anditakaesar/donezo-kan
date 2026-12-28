package api

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/notifications"
)

type notificationHandlers struct {
	svc *notifications.Service
}

func (h *notificationHandlers) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	cursor := r.URL.Query().Get("cursor")

	limit := notifications.DefaultLimit
	if rawLimit := r.URL.Query().Get("limit"); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			WriteError(w, http.StatusBadRequest, "INVALID_LIMIT", "limit must be a positive integer")
			return
		}
		limit = v
	}

	page, err := h.svc.List(r.Context(), principal.User.ID, cursor, limit)
	if err != nil {
		if errors.Is(err, notifications.ErrInvalidCursor) {
			WriteError(w, http.StatusBadRequest, "INVALID_CURSOR", "Invalid pagination cursor")
			return
		}
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to load notifications")
		return
	}
	WriteJSON(w, http.StatusOK, page)
}

func (h *notificationHandlers) handleMarkRead(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	var req struct {
		IDs     []uuid.UUID `json:"ids"`
		ID      *uuid.UUID  `json:"id"`
		MarkAll bool        `json:"markAll"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	ids := req.IDs
	if req.ID != nil && *req.ID != uuid.Nil {
		ids = append(ids, *req.ID)
	}

	updated, err := h.svc.MarkRead(r.Context(), principal.User.ID, ids, req.MarkAll)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to mark notifications read")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]int64{"updated": updated})
}
