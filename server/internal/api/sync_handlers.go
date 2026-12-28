package api

import (
	"errors"
	"net/http"
	"strconv"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/sync"
)

type syncHandlers struct {
	svc        *sync.Service
	opsLimiter *TokenBucketLimiter
}

func (h *syncHandlers) handleGetSnapshot(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	snap, err := h.svc.GetBoardSnapshot(r.Context(), boardID, principal.User.ID)
	if err != nil {
		h.writeSyncError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, snap)
}

func (h *syncHandlers) handleApplyOp(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	limitKey := principal.User.ID.String() + ":" + boardID.String()
	if !h.opsLimiter.Allow(limitKey) {
		WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many board operations; please retry shortly")
		return
	}

	var req model.OpRequest
	if !DecodeJSON(w, r, &req) {
		return
	}

	resp, err := h.svc.ApplyOp(r.Context(), boardID, principal.User.ID, req)
	if err != nil {
		h.writeSyncError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *syncHandlers) handleGetEvents(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	sinceSeq := int64(0)
	if rawSince := r.URL.Query().Get("since"); rawSince != "" {
		v, err := strconv.ParseInt(rawSince, 10, 64)
		if err != nil || v < 0 {
			WriteError(w, http.StatusBadRequest, "INVALID_SINCE", "since must be a non-negative integer")
			return
		}
		sinceSeq = v
	}

	limit := sync.DefaultEventsLimit
	if rawLimit := r.URL.Query().Get("limit"); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			WriteError(w, http.StatusBadRequest, "INVALID_LIMIT", "limit must be a positive integer")
			return
		}
		limit = v
	}

	page, err := h.svc.GetBoardEvents(r.Context(), boardID, principal.User.ID, sinceSeq, limit)
	if err != nil {
		h.writeSyncError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, page)
}

func (h *syncHandlers) handleListArchivedCards(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}

	limit := sync.DefaultArchiveLimit
	if rawLimit := r.URL.Query().Get("limit"); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			WriteError(w, http.StatusBadRequest, "INVALID_LIMIT", "limit must be a positive integer")
			return
		}
		limit = v
	}

	query := r.URL.Query().Get("q")
	cursor := r.URL.Query().Get("cursor")

	page, err := h.svc.ListArchivedCards(r.Context(), boardID, principal.User.ID, query, limit, cursor)
	if err != nil {
		h.writeSyncError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, page)
}

func (h *syncHandlers) handleGetArchivedCardDetail(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	cardID, ok := parsePathUUID(w, r, "cardId")
	if !ok {
		return
	}

	detail, err := h.svc.GetArchivedCardDetail(r.Context(), boardID, cardID, principal.User.ID)
	if err != nil {
		h.writeSyncError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, detail)
}

func (h *syncHandlers) handleListCardActivities(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	cardID, ok := parsePathUUID(w, r, "cardId")
	if !ok {
		return
	}

	limit := sync.DefaultActivitiesLimit
	if rawLimit := r.URL.Query().Get("limit"); rawLimit != "" {
		v, err := strconv.Atoi(rawLimit)
		if err != nil || v <= 0 {
			WriteError(w, http.StatusBadRequest, "INVALID_LIMIT", "limit must be a positive integer")
			return
		}
		limit = v
	}

	category := r.URL.Query().Get("category")
	cursor := r.URL.Query().Get("cursor")

	page, err := h.svc.ListCardActivities(r.Context(), boardID, cardID, principal.User.ID, category, limit, cursor)
	if err != nil {
		h.writeSyncError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, page)
}

func (h *syncHandlers) writeSyncError(w http.ResponseWriter, err error) {
	var expiredErr *sync.HistoryExpiredError
	if errors.As(err, &expiredErr) {
		WriteJSON(w, http.StatusGone, map[string]any{
			"code":    "SYNC_HISTORY_EXPIRED",
			"message": "Sync history has been pruned past requested sequence; full snapshot resync required",
			"minSeq":  expiredErr.MinSeq,
			"lastSeq": expiredErr.LastSeq,
		})
		return
	}

	switch {
	case errors.Is(err, sync.ErrForbiddenBoardWrite):
		WriteError(w, http.StatusForbidden, "FORBIDDEN_BOARD_WRITE", "You do not have write permission on this board")
	case errors.Is(err, sync.ErrForbiddenComment):
		WriteError(w, http.StatusForbidden, "FORBIDDEN_COMMENT", "You do not have permission for this comment action")
	case errors.Is(err, sync.ErrForbiddenBoardRead):
		WriteError(w, http.StatusForbidden, "FORBIDDEN_BOARD_READ", "You do not have access to this board")
	case errors.Is(err, sync.ErrClockTooStale):
		WriteError(w, http.StatusUnprocessableEntity, "CLOCK_TOO_STALE", "Client clock is older than the 30-day retention window")
	case errors.Is(err, sync.ErrInvalidPayload):
		WriteError(w, http.StatusBadRequest, "INVALID_PAYLOAD", err.Error())
	case errors.Is(err, sync.ErrBoardNotFound):
		WriteError(w, http.StatusNotFound, "BOARD_NOT_FOUND", "Board not found")
	case errors.Is(err, sync.ErrCardNotFound):
		WriteError(w, http.StatusNotFound, "CARD_NOT_FOUND", "Card not found")
	default:
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Internal server error")
	}
}
