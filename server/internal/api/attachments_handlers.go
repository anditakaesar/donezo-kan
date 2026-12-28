package api

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"donezo-kanban/server/internal/attachments"
	"donezo-kanban/server/internal/auth"
)

type attachmentHandlers struct {
	svc           *attachments.Service
	uploadLimiter *TokenBucketLimiter
	logger        *slog.Logger
}

func (h *attachmentHandlers) handleListCardAttachments(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	cardID, ok := parsePathUUID(w, r, "cardId")
	if !ok {
		return
	}

	res, err := h.svc.List(r.Context(), boardID, cardID, principal.User.ID)
	if err != nil {
		h.writeAttachmentError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, res)
}

func (h *attachmentHandlers) handleUploadCardAttachment(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	cardID, ok := parsePathUUID(w, r, "cardId")
	if !ok {
		return
	}

	if !h.uploadLimiter.Allow(principal.User.ID.String()) {
		WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many file uploads; please retry shortly")
		return
	}

	mr, err := r.MultipartReader()
	if err != nil {
		WriteError(w, http.StatusBadRequest, "INVALID_MULTIPART", "Expected multipart/form-data upload with a 'file' field")
		return
	}

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			WriteError(w, http.StatusBadRequest, "MISSING_FILE", "Multipart form must include a 'file' field")
			return
		}
		if err != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(err, &maxBytesErr) {
				WriteError(w, http.StatusRequestEntityTooLarge, "ATTACHMENT_TOO_LARGE", "Attachment exceeds maximum allowed size")
				return
			}
			WriteError(w, http.StatusBadRequest, "INVALID_MULTIPART", "Failed to read multipart upload")
			return
		}

		if part.FormName() != "file" {
			_ = part.Close()
			continue
		}

		filename := part.FileName()
		att, uploadErr := h.svc.Upload(r.Context(), boardID, cardID, principal.User.ID, filename, part)
		_ = part.Close()
		if uploadErr != nil {
			h.writeAttachmentError(w, uploadErr)
			return
		}
		WriteJSON(w, http.StatusCreated, map[string]any{
			"attachment": att,
		})
		return
	}
}

func (h *attachmentHandlers) handleDownloadCardAttachment(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	cardID, ok := parsePathUUID(w, r, "cardId")
	if !ok {
		return
	}
	attachmentID, ok := parsePathUUID(w, r, "attachmentId")
	if !ok {
		return
	}

	inlineRaw := strings.TrimSpace(r.URL.Query().Get("inline"))
	inline := inlineRaw == "1" || strings.EqualFold(inlineRaw, "true")

	res, err := h.svc.PrepareDownload(r.Context(), boardID, cardID, attachmentID, principal.User.ID, inline)
	if err != nil {
		h.writeAttachmentError(w, err)
		return
	}

	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	if res.Mode == "redirect" {
		http.Redirect(w, r, res.RedirectURL, http.StatusFound)
		return
	}

	defer res.Reader.Close()
	w.Header().Set("Content-Type", res.MimeType)
	w.Header().Set("Content-Disposition", res.ContentDisposition)
	if res.SizeBytes > 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(res.SizeBytes, 10))
	}
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, res.Reader); err != nil {
		h.logger.Debug("attachment download stream interrupted", "attachmentId", attachmentID, "error", err)
	}
}

func (h *attachmentHandlers) handleDeleteCardAttachment(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	boardID, ok := parsePathUUID(w, r, "boardId")
	if !ok {
		return
	}
	cardID, ok := parsePathUUID(w, r, "cardId")
	if !ok {
		return
	}
	attachmentID, ok := parsePathUUID(w, r, "attachmentId")
	if !ok {
		return
	}

	if err := h.svc.Delete(r.Context(), boardID, cardID, attachmentID, principal.User.ID); err != nil {
		h.writeAttachmentError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *attachmentHandlers) writeAttachmentError(w http.ResponseWriter, err error) {
	var maxBytesErr *http.MaxBytesError
	if errors.As(err, &maxBytesErr) {
		WriteError(w, http.StatusRequestEntityTooLarge, "ATTACHMENT_TOO_LARGE", "Attachment exceeds maximum allowed file size")
		return
	}

	switch {
	case errors.Is(err, attachments.ErrForbiddenRead):
		WriteError(w, http.StatusForbidden, "FORBIDDEN_BOARD_READ", "You do not have access to this board")
	case errors.Is(err, attachments.ErrForbiddenWrite):
		WriteError(w, http.StatusForbidden, "FORBIDDEN_BOARD_WRITE", "You do not have write permission on this board")
	case errors.Is(err, attachments.ErrForbiddenDelete):
		WriteError(w, http.StatusForbidden, "FORBIDDEN_ATTACHMENT_DELETE", "Only the uploader or a board owner can delete this attachment")
	case errors.Is(err, attachments.ErrBoardNotFound):
		WriteError(w, http.StatusNotFound, "BOARD_NOT_FOUND", "Board not found")
	case errors.Is(err, attachments.ErrCardNotFound):
		WriteError(w, http.StatusNotFound, "CARD_NOT_FOUND", "Card not found")
	case errors.Is(err, attachments.ErrAttachmentNotFound), errors.Is(err, attachments.ErrBlobMissing):
		WriteError(w, http.StatusNotFound, "ATTACHMENT_NOT_FOUND", "Attachment not found")
	case errors.Is(err, attachments.ErrCardArchived):
		WriteError(w, http.StatusConflict, "CARD_ARCHIVED", "Attachments cannot be modified on an archived card")
	case errors.Is(err, attachments.ErrFileTooLarge):
		WriteError(w, http.StatusRequestEntityTooLarge, "ATTACHMENT_TOO_LARGE", "Attachment exceeds maximum allowed file size")
	case errors.Is(err, attachments.ErrTooManyAttachments):
		WriteError(w, http.StatusConflict, "ATTACHMENT_LIMIT_REACHED", "Card has reached the maximum number of attachments")
	case errors.Is(err, attachments.ErrUnsupportedFileType):
		WriteError(w, http.StatusUnsupportedMediaType, "UNSUPPORTED_FILE_TYPE", err.Error())
	case errors.Is(err, attachments.ErrInvalidFilename), errors.Is(err, attachments.ErrEmptyFile):
		WriteError(w, http.StatusBadRequest, "INVALID_ATTACHMENT", err.Error())
	case errors.Is(err, attachments.ErrStorageBackendMismatch):
		WriteError(w, http.StatusServiceUnavailable, "STORAGE_BACKEND_MISMATCH", "Attachment is stored on a different storage backend")
	default:
		h.logger.Error("attachment request failed", "error", err)
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Internal server error")
	}
}
