package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"donezo-kanban/server/internal/config"
)

const (
	BackendLocal = "local"
	BackendS3    = "s3"
)

var (
	ErrNotFound           = errors.New("storage object not found")
	ErrInvalidKey         = errors.New("invalid storage key")
	ErrPresignUnsupported = errors.New("presigned URLs are not supported by this storage backend")
)

// Store abstracts attachment blob persistence across Local Volume and S3-compatible backends.
type Store interface {
	Backend() string
	Put(ctx context.Context, key string, r io.ReadSeeker, size int64, sha256Hex, contentType string) error
	Open(ctx context.Context, key string) (io.ReadCloser, int64, error)
	PresignGet(ctx context.Context, key string, ttl time.Duration, contentType, contentDisposition string) (string, error)
	Delete(ctx context.Context, key string) error
	// PublicOrigin returns the browser-facing scheme://host origin used by presigned downloads
	// (empty for local storage) so CSP img-src can permit redirected image previews.
	PublicOrigin() string
}

// NewFromConfig constructs the configured Store backend ("local" or "s3").
func NewFromConfig(cfg config.Config) (Store, error) {
	switch strings.ToLower(strings.TrimSpace(cfg.StorageBackend)) {
	case "", BackendLocal:
		return NewLocalStore(cfg.StorageLocalDir)
	case BackendS3:
		return NewS3Store(S3Config{
			Endpoint:        cfg.S3Endpoint,
			PublicEndpoint:  cfg.S3PublicEndpoint,
			Region:          cfg.S3Region,
			Bucket:          cfg.S3Bucket,
			AccessKeyID:     cfg.S3AccessKeyID,
			SecretAccessKey: cfg.S3SecretAccessKey,
			UsePathStyle:    cfg.S3UsePathStyle,
			KeyPrefix:       cfg.S3KeyPrefix,
		})
	default:
		return nil, fmt.Errorf("unsupported storage backend %q", cfg.StorageBackend)
	}
}

// ValidateKey ensures storage keys are safe relative forward-slash paths with no traversal segments.
func ValidateKey(key string) error {
	if key == "" || len(key) > 512 {
		return ErrInvalidKey
	}
	if strings.HasPrefix(key, "/") || strings.HasSuffix(key, "/") || strings.Contains(key, "\\") || strings.Contains(key, "//") {
		return ErrInvalidKey
	}
	segments := strings.Split(key, "/")
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." {
			return ErrInvalidKey
		}
		for i := 0; i < len(seg); i++ {
			c := seg[i]
			ok := (c >= 'a' && c <= 'z') ||
				(c >= 'A' && c <= 'Z') ||
				(c >= '0' && c <= '9') ||
				c == '-' || c == '_' || c == '.'
			if !ok {
				return ErrInvalidKey
			}
		}
	}
	return nil
}
