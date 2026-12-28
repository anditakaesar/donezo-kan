package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// LocalStore persists attachment blobs on a local filesystem directory / mounted volume.
type LocalStore struct {
	root string
}

// NewLocalStore initializes a LocalStore rooted at dir, creating the directory if needed.
func NewLocalStore(dir string) (*LocalStore, error) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return nil, errors.New("local storage directory must not be empty")
	}
	absRoot, err := filepath.Abs(trimmed)
	if err != nil {
		return nil, fmt.Errorf("resolve local storage dir: %w", err)
	}
	if err := os.MkdirAll(absRoot, 0o750); err != nil {
		return nil, fmt.Errorf("create local storage dir: %w", err)
	}
	return &LocalStore{root: absRoot}, nil
}

func (s *LocalStore) Backend() string { return BackendLocal }

func (s *LocalStore) PublicOrigin() string { return "" }

func (s *LocalStore) resolvePath(key string) (string, error) {
	if err := ValidateKey(key); err != nil {
		return "", err
	}
	full := filepath.Join(s.root, filepath.FromSlash(key))
	rel, err := filepath.Rel(s.root, full)
	if err != nil {
		return "", ErrInvalidKey
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || filepath.IsAbs(rel) {
		return "", ErrInvalidKey
	}
	return full, nil
}

// Put writes the blob atomically into the local directory via a temp file + rename.
func (s *LocalStore) Put(ctx context.Context, key string, r io.ReadSeeker, size int64, _ string, _ string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	target, err := s.resolvePath(key)
	if err != nil {
		return err
	}
	parentDir := filepath.Dir(target)
	if err := os.MkdirAll(parentDir, 0o750); err != nil {
		return fmt.Errorf("create attachment parent dir: %w", err)
	}

	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("seek upload source: %w", err)
	}

	tmpFile, err := os.CreateTemp(parentDir, ".upload-*")
	if err != nil {
		return fmt.Errorf("create temp attachment file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	written, err := io.Copy(tmpFile, io.LimitReader(r, size+1))
	if err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("write attachment file: %w", err)
	}
	if written != size {
		_ = tmpFile.Close()
		return fmt.Errorf("attachment write size mismatch: expected %d, wrote %d", size, written)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("sync attachment file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return fmt.Errorf("close attachment file: %w", err)
	}
	if err := os.Chmod(tmpPath, 0o640); err != nil {
		return fmt.Errorf("chmod attachment file: %w", err)
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return fmt.Errorf("commit attachment file: %w", err)
	}
	cleanupTmp = false
	return nil
}

// Open opens a stored local attachment for streaming download.
func (s *LocalStore) Open(ctx context.Context, key string) (io.ReadCloser, int64, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	target, err := s.resolvePath(key)
	if err != nil {
		return nil, 0, err
	}
	f, err := os.Open(target)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, 0, ErrNotFound
		}
		return nil, 0, fmt.Errorf("open attachment file: %w", err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, 0, fmt.Errorf("stat attachment file: %w", err)
	}
	if info.IsDir() {
		_ = f.Close()
		return nil, 0, ErrNotFound
	}
	return f, info.Size(), nil
}

func (s *LocalStore) PresignGet(_ context.Context, _ string, _ time.Duration, _, _ string) (string, error) {
	return "", ErrPresignUnsupported
}

// Delete removes the blob from local storage idempotently (missing file returns nil).
func (s *LocalStore) Delete(ctx context.Context, key string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	target, err := s.resolvePath(key)
	if err != nil {
		return err
	}
	if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("delete attachment file: %w", err)
	}
	return nil
}
