package attachments

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/storage"
)

var (
	ErrForbiddenRead          = errors.New("forbidden board read")
	ErrForbiddenWrite         = errors.New("forbidden board write")
	ErrForbiddenDelete        = errors.New("only the uploader or board owner can delete this attachment")
	ErrBoardNotFound          = errors.New("board not found")
	ErrCardNotFound           = errors.New("card not found")
	ErrCardArchived           = errors.New("attachments cannot be modified on an archived card")
	ErrAttachmentNotFound     = errors.New("attachment not found")
	ErrFileTooLarge           = errors.New("attachment exceeds maximum allowed file size")
	ErrTooManyAttachments     = errors.New("card has reached the maximum number of attachments")
	ErrStorageBackendMismatch = errors.New("attachment is stored on a different storage backend than currently configured")
	ErrBlobMissing            = errors.New("attachment file is missing from storage")
)

// ListResult is returned by GET /api/boards/{boardId}/cards/{cardId}/attachments.
type ListResult struct {
	Attachments           []model.CardAttachment `json:"attachments"`
	MaxFileSizeBytes      int64                  `json:"maxFileSizeBytes"`
	MaxAttachmentsPerCard int                    `json:"maxAttachmentsPerCard"`
	AllowedExtensions     []string               `json:"allowedExtensions"`
}

// DownloadResult describes how the HTTP handler should deliver an attachment download.
type DownloadResult struct {
	// Mode is "stream" (local volume) or "redirect" (S3 presigned GET URL).
	Mode               string
	Reader             io.ReadCloser
	SizeBytes          int64
	MimeType           string
	ContentDisposition string
	RedirectURL        string
}

// Config controls Attachment Service limits, temp staging dir, and presign expiry.
type Config struct {
	MaxFileSizeBytes      int64
	MaxAttachmentsPerCard int
	S3PresignTTL          time.Duration
	TempDir               string
}

// Service manages online-only card file attachments backed by PostgreSQL + storage.Store.
type Service struct {
	pool   *pgxpool.Pool
	store  storage.Store
	cfg    Config
	logger *slog.Logger
}

// NewService constructs an attachments.Service.
func NewService(pool *pgxpool.Pool, store storage.Store, cfg Config, logger *slog.Logger) *Service {
	if cfg.MaxFileSizeBytes <= 0 {
		cfg.MaxFileSizeBytes = 25 * 1024 * 1024
	}
	if cfg.MaxAttachmentsPerCard <= 0 {
		cfg.MaxAttachmentsPerCard = 50
	}
	if cfg.S3PresignTTL <= 0 {
		cfg.S3PresignTTL = 5 * time.Minute
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{
		pool:   pool,
		store:  store,
		cfg:    cfg,
		logger: logger,
	}
}

// MaxFileSizeBytes returns the configured per-file upload cap.
func (s *Service) MaxFileSizeBytes() int64 { return s.cfg.MaxFileSizeBytes }

// PublicOrigin returns the browser-facing storage origin (non-empty for S3 presigned URLs) for CSP img-src.
func (s *Service) PublicOrigin() string {
	if s.store == nil {
		return ""
	}
	return s.store.PublicOrigin()
}

// List returns attachments for an active OR archived (non-deleted) card newest-first.
func (s *Service) List(ctx context.Context, boardID, cardID, callerUserID uuid.UUID) (ListResult, error) {
	res := ListResult{
		Attachments:           make([]model.CardAttachment, 0),
		MaxFileSizeBytes:      s.cfg.MaxFileSizeBytes,
		MaxAttachmentsPerCard: s.cfg.MaxAttachmentsPerCard,
		AllowedExtensions:     AllowedExtensions,
	}

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID); err != nil {
			return err
		} else if !ok {
			return ErrForbiddenRead
		}

		if err := ensureBoardAndCardReadableTx(ctx, tx, boardID, cardID); err != nil {
			return err
		}

		rows, err := tx.Query(ctx, `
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
			return fmt.Errorf("query card attachments: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var att model.CardAttachment
			if err := rows.Scan(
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
				return fmt.Errorf("scan card attachment: %w", err)
			}
			att.IsImage = IsPreviewableImageMime(att.MimeType)
			res.Attachments = append(res.Attachments, att)
		}
		return rows.Err()
	})
	if err != nil {
		return ListResult{}, err
	}
	return res, nil
}

// Upload validates, persists, and records a new attachment on an active (non-archived) card.
func (s *Service) Upload(
	ctx context.Context,
	boardID, cardID, callerUserID uuid.UUID,
	rawFilename string,
	src io.Reader,
) (model.CardAttachment, error) {
	// 1. Pre-check RBAC, card active state, and current count before spilling file to disk/S3.
	if err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.ReadCommitted,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !access.EffectiveRole.CanWrite() {
			return ErrForbiddenWrite
		}
		if err := ensureBoardAndCardWritableTx(ctx, tx, boardID, cardID, cardLockNone); err != nil {
			return err
		}
		var count int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM card_attachments WHERE board_id = $1 AND card_id = $2
		`, boardID, cardID).Scan(&count); err != nil {
			return fmt.Errorf("count card attachments: %w", err)
		}
		if count >= s.cfg.MaxAttachmentsPerCard {
			return ErrTooManyAttachments
		}
		return nil
	}); err != nil {
		return model.CardAttachment{}, err
	}

	// 2. Stream uploaded bytes to a temp file while hashing SHA-256 and enforcing MaxFileSizeBytes.
	if s.cfg.TempDir != "" {
		if err := os.MkdirAll(s.cfg.TempDir, 0o750); err != nil {
			return model.CardAttachment{}, fmt.Errorf("create upload temp dir: %w", err)
		}
	}
	tmpFile, err := os.CreateTemp(s.cfg.TempDir, "kanban-att-*")
	if err != nil {
		return model.CardAttachment{}, fmt.Errorf("create upload temp file: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}()

	hasher := sha256.New()
	limited := io.LimitReader(src, s.cfg.MaxFileSizeBytes+1)
	written, err := io.Copy(io.MultiWriter(tmpFile, hasher), limited)
	if err != nil {
		return model.CardAttachment{}, fmt.Errorf("read upload stream: %w", err)
	}
	if written == 0 {
		return model.CardAttachment{}, ErrEmptyFile
	}
	if written > s.cfg.MaxFileSizeBytes {
		return model.CardAttachment{}, ErrFileTooLarge
	}

	// 3. Validate filename, strict extension allowlist, and magic bytes.
	validated, err := ValidateFile(rawFilename, tmpFile, written)
	if err != nil {
		return model.CardAttachment{}, err
	}

	shaHex := hex.EncodeToString(hasher.Sum(nil))
	attID := uuid.New()
	storageKey := fmt.Sprintf("attachments/%s/%s/%s", boardID.String(), cardID.String(), attID.String())
	backend := s.store.Backend()

	// 4. Write blob to storage backend first (compensated if DB tx fails).
	if err := s.store.Put(ctx, storageKey, tmpFile, written, shaHex, validated.MimeType); err != nil {
		return model.CardAttachment{}, fmt.Errorf("store attachment blob: %w", err)
	}

	// 5. Commit metadata + ATTACHMENT_ADDED activity atomically.
	var created model.CardAttachment
	txErr := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !access.EffectiveRole.CanWrite() {
			return ErrForbiddenWrite
		}
		if err := ensureBoardAndCardWritableTx(ctx, tx, boardID, cardID, cardLockForNoKeyUpdate); err != nil {
			return err
		}

		var count int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM card_attachments WHERE board_id = $1 AND card_id = $2
		`, boardID, cardID).Scan(&count); err != nil {
			return fmt.Errorf("recheck attachment count: %w", err)
		}
		if count >= s.cfg.MaxAttachmentsPerCard {
			return ErrTooManyAttachments
		}

		now := time.Now().UTC()
		if err := tx.QueryRow(ctx, `
			INSERT INTO card_attachments (
				id, board_id, card_id, uploader_user_id,
				filename, mime_type, size_bytes, sha256_hex,
				storage_backend, storage_key, created_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
			RETURNING created_at
		`, attID, boardID, cardID, callerUserID,
			validated.Filename, validated.MimeType, written, shaHex,
			backend, storageKey, now,
		).Scan(&created.CreatedAt); err != nil {
			return fmt.Errorf("insert card attachment: %w", err)
		}

		var uploaderName string
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(NULLIF(name, ''), email, 'Unknown User') FROM users WHERE id = $1
		`, callerUserID).Scan(&uploaderName); err != nil {
			uploaderName = "Unknown User"
		}

		if err := insertAttachmentActivityTx(ctx, tx, boardID, cardID, callerUserID, model.ActivityAttachmentAdded, map[string]any{
			"attachmentId": attID.String(),
			"filename":     validated.Filename,
			"sizeBytes":    written,
			"mimeType":     validated.MimeType,
		}, now); err != nil {
			return err
		}

		uid := callerUserID
		created.ID = attID
		created.BoardID = boardID
		created.CardID = cardID
		created.UploaderUserID = &uid
		created.UploaderName = uploaderName
		created.Filename = validated.Filename
		created.MimeType = validated.MimeType
		created.SizeBytes = written
		created.IsImage = validated.IsImage
		return nil
	})
	if txErr != nil {
		if delErr := s.store.Delete(context.Background(), storageKey); delErr != nil {
			s.logger.Warn("failed compensating attachment blob delete after tx rollback",
				"storageKey", storageKey, "error", delErr)
		}
		return model.CardAttachment{}, txErr
	}

	return created, nil
}

// PrepareDownload validates read access and returns either a local file stream or an S3 presigned GET URL.
func (s *Service) PrepareDownload(
	ctx context.Context,
	boardID, cardID, attachmentID, callerUserID uuid.UUID,
	inline bool,
) (DownloadResult, error) {
	var filename, mimeType, storageBackend, storageKey string
	var sizeBytes int64

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	}, func(tx pgx.Tx) error {
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID); err != nil {
			return err
		} else if !ok {
			return ErrForbiddenRead
		}

		if err := ensureBoardAndCardReadableTx(ctx, tx, boardID, cardID); err != nil {
			return err
		}

		err := tx.QueryRow(ctx, `
			SELECT filename, mime_type, size_bytes, storage_backend, storage_key
			FROM card_attachments
			WHERE id = $1 AND board_id = $2 AND card_id = $3
		`, attachmentID, boardID, cardID).Scan(&filename, &mimeType, &sizeBytes, &storageBackend, &storageKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrAttachmentNotFound
		}
		if err != nil {
			return fmt.Errorf("load attachment metadata: %w", err)
		}
		return nil
	})
	if err != nil {
		return DownloadResult{}, err
	}

	if storageBackend != s.store.Backend() {
		return DownloadResult{}, ErrStorageBackendMismatch
	}

	isImg := IsPreviewableImageMime(mimeType)
	disposition := SafeContentDisposition(inline, isImg, filename)

	if s.store.Backend() == storage.BackendS3 {
		urlStr, err := s.store.PresignGet(ctx, storageKey, s.cfg.S3PresignTTL, mimeType, disposition)
		if err != nil {
			return DownloadResult{}, fmt.Errorf("presign s3 attachment: %w", err)
		}
		return DownloadResult{
			Mode:               "redirect",
			RedirectURL:        urlStr,
			MimeType:           mimeType,
			ContentDisposition: disposition,
		}, nil
	}

	rc, openSize, err := s.store.Open(ctx, storageKey)
	if err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return DownloadResult{}, ErrBlobMissing
		}
		return DownloadResult{}, fmt.Errorf("open local attachment: %w", err)
	}
	if openSize > 0 {
		sizeBytes = openSize
	}

	return DownloadResult{
		Mode:               "stream",
		Reader:             rc,
		SizeBytes:          sizeBytes,
		MimeType:           mimeType,
		ContentDisposition: disposition,
	}, nil
}

// Delete removes an attachment from an active card (uploader with write access OR board owner)
// and deletes its storage blob (with automatic GC retry queue fallback on transient failure).
func (s *Service) Delete(ctx context.Context, boardID, cardID, attachmentID, callerUserID uuid.UUID) error {
	var storageBackend, storageKey string

	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok || !access.EffectiveRole.CanWrite() {
			return ErrForbiddenWrite
		}

		if err := ensureBoardAndCardWritableTx(ctx, tx, boardID, cardID, cardLockForShare); err != nil {
			return err
		}

		var uploaderUserID *uuid.UUID
		var filename, mimeType string
		var sizeBytes int64
		err = tx.QueryRow(ctx, `
			SELECT uploader_user_id, filename, mime_type, size_bytes, storage_backend, storage_key
			FROM card_attachments
			WHERE id = $1 AND board_id = $2 AND card_id = $3
			FOR UPDATE
		`, attachmentID, boardID, cardID).Scan(
			&uploaderUserID, &filename, &mimeType, &sizeBytes, &storageBackend, &storageKey,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrAttachmentNotFound
		}
		if err != nil {
			return fmt.Errorf("lock attachment for delete: %w", err)
		}

		isOwner := access.EffectiveRole == model.BoardRoleOwner
		isUploader := uploaderUserID != nil && *uploaderUserID == callerUserID
		if !isOwner && !isUploader {
			return ErrForbiddenDelete
		}

		// DELETE triggers enqueue_deleted_attachment_blob() -> pending_blob_deletions.
		if _, err := tx.Exec(ctx, `
			DELETE FROM card_attachments WHERE id = $1 AND board_id = $2 AND card_id = $3
		`, attachmentID, boardID, cardID); err != nil {
			return fmt.Errorf("delete card attachment row: %w", err)
		}

		if err := insertAttachmentActivityTx(ctx, tx, boardID, cardID, callerUserID, model.ActivityAttachmentDeleted, map[string]any{
			"attachmentId": attachmentID.String(),
			"filename":     filename,
			"sizeBytes":    sizeBytes,
			"mimeType":     mimeType,
		}, time.Now().UTC()); err != nil {
			return err
		}

		return nil
	})
	if err != nil {
		return err
	}

	// Best-effort immediate blob cleanup; if it fails, pending_blob_deletions retains the job for GC retry.
	if storageBackend == s.store.Backend() {
		if delErr := s.store.Delete(ctx, storageKey); delErr != nil {
			s.logger.Warn("deferred attachment blob deletion to gc worker",
				"storageKey", storageKey, "error", delErr)
		} else {
			_, _ = s.pool.Exec(context.Background(), `
				DELETE FROM pending_blob_deletions
				WHERE storage_backend = $1 AND storage_key = $2
			`, storageBackend, storageKey)
		}
	}

	return nil
}

func ensureBoardAndCardReadableTx(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) error {
	var boardExists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM boards WHERE id = $1 AND deleted_at IS NULL)
	`, boardID).Scan(&boardExists); err != nil {
		return fmt.Errorf("check board exists: %w", err)
	}
	if !boardExists {
		return ErrBoardNotFound
	}

	var cardExists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM cards
			WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL
		)
	`, cardID, boardID).Scan(&cardExists); err != nil {
		return fmt.Errorf("check card readable: %w", err)
	}
	if !cardExists {
		return ErrCardNotFound
	}
	return nil
}

type cardLockMode int

const (
	cardLockNone cardLockMode = iota
	cardLockForShare
	cardLockForNoKeyUpdate
)

func ensureBoardAndCardWritableTx(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID, lockMode cardLockMode) error {
	var boardExists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM boards WHERE id = $1 AND deleted_at IS NULL)
	`, boardID).Scan(&boardExists); err != nil {
		return fmt.Errorf("check board exists: %w", err)
	}
	if !boardExists {
		return ErrBoardNotFound
	}

	query := `SELECT archived_at FROM cards WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL`
	switch lockMode {
	case cardLockForShare:
		query += ` FOR SHARE`
	case cardLockForNoKeyUpdate:
		query += ` FOR NO KEY UPDATE`
	}
	var archivedAt *time.Time
	err := tx.QueryRow(ctx, query, cardID, boardID).Scan(&archivedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrCardNotFound
	}
	if err != nil {
		return fmt.Errorf("check card writable: %w", err)
	}
	if archivedAt != nil {
		return ErrCardArchived
	}
	return nil
}

func insertAttachmentActivityTx(
	ctx context.Context,
	tx pgx.Tx,
	boardID, cardID, actorUserID uuid.UUID,
	action model.CardActivityAction,
	payload map[string]any,
	now time.Time,
) error {
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal attachment activity payload: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO card_activities (board_id, card_id, actor_user_id, action, payload, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, boardID, cardID, actorUserID, string(action), payloadBytes, now); err != nil {
		return fmt.Errorf("insert attachment activity %s: %w", action, err)
	}
	return nil
}
