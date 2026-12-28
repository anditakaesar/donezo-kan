package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLocalStorePutOpenDeleteAndTraversalGuard(t *testing.T) {
	dir := t.TempDir()
	store, err := NewLocalStore(dir)
	if err != nil {
		t.Fatalf("NewLocalStore: %v", err)
	}
	if store.Backend() != BackendLocal {
		t.Fatalf("expected backend local, got %q", store.Backend())
	}
	if store.PublicOrigin() != "" {
		t.Fatalf("expected empty public origin, got %q", store.PublicOrigin())
	}

	data := []byte("hello attachment content")
	sum := sha256.Sum256(data)
	sumHex := hex.EncodeToString(sum[:])

	key := "attachments/board-1/card-1/att-1"
	if err := store.Put(context.Background(), key, bytes.NewReader(data), int64(len(data)), sumHex, "text/plain"); err != nil {
		t.Fatalf("Put: %v", err)
	}

	rc, sz, err := store.Open(context.Background(), key)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	got, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	if sz != int64(len(data)) || !bytes.Equal(got, data) {
		t.Fatalf("unexpected content: sz=%d data=%q", sz, string(got))
	}

	if _, err := store.PresignGet(context.Background(), key, time.Minute, "text/plain", "attachment"); !errors.Is(err, ErrPresignUnsupported) {
		t.Fatalf("expected ErrPresignUnsupported, got %v", err)
	}

	// Path traversal & invalid keys must be rejected.
	for _, bad := range []string{"", "../secret", "a/../b", "/abs/path", "a\\b", "bad key/file"} {
		if err := store.Put(context.Background(), bad, bytes.NewReader(data), int64(len(data)), sumHex, "text/plain"); !errors.Is(err, ErrInvalidKey) {
			t.Fatalf("expected ErrInvalidKey for %q, got %v", bad, err)
		}
		if _, _, err := store.Open(context.Background(), bad); !errors.Is(err, ErrInvalidKey) {
			t.Fatalf("expected ErrInvalidKey on Open(%q), got %v", bad, err)
		}
	}

	// Delete must remove blob and be idempotent.
	if err := store.Delete(context.Background(), key); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := store.Delete(context.Background(), key); err != nil {
		t.Fatalf("idempotent Delete: %v", err)
	}
	if _, _, err := store.Open(context.Background(), key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}

func TestS3StorePutDeleteAndPresignGet(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}
	var lastPutAuth, lastPutHash, lastPutCT, lastDelAuth string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			objects[r.URL.Path] = body
			lastPutAuth = r.Header.Get("Authorization")
			lastPutHash = r.Header.Get("X-Amz-Content-Sha256")
			lastPutCT = r.Header.Get("Content-Type")
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			lastDelAuth = r.Header.Get("Authorization")
			delete(objects, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	fixedNow := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	store, err := NewS3Store(S3Config{
		Endpoint:        srv.URL,
		PublicEndpoint:  "https://s3.example.com:9443",
		Region:          "us-east-1",
		Bucket:          "kanban-bucket",
		AccessKeyID:     "AKIAEXAMPLE",
		SecretAccessKey: "SECRETEXAMPLEKEY",
		UsePathStyle:    true,
		KeyPrefix:       "prod",
		HTTPClient:      srv.Client(),
		Now:             func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}

	if store.Backend() != BackendS3 {
		t.Fatalf("expected backend s3, got %q", store.Backend())
	}
	if store.PublicOrigin() != "https://s3.example.com:9443" {
		t.Fatalf("unexpected PublicOrigin: %q", store.PublicOrigin())
	}

	payload := []byte("png-bytes-test")
	sum := sha256.Sum256(payload)
	sumHex := hex.EncodeToString(sum[:])

	key := "attachments/b1/c1/a1"
	if err := store.Put(context.Background(), key, bytes.NewReader(payload), int64(len(payload)), sumHex, "image/png"); err != nil {
		t.Fatalf("S3 Put: %v", err)
	}

	mu.Lock()
	stored, ok := objects["/kanban-bucket/prod/attachments/b1/c1/a1"]
	mu.Unlock()
	if !ok || !bytes.Equal(stored, payload) {
		t.Fatalf("expected object stored at path-style key, got ok=%v len=%d", ok, len(stored))
	}
	if !strings.HasPrefix(lastPutAuth, "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261228/us-east-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=") {
		t.Fatalf("unexpected Authorization header: %q", lastPutAuth)
	}
	if lastPutHash != sumHex || lastPutCT != "image/png" {
		t.Fatalf("unexpected put headers hash=%q ct=%q", lastPutHash, lastPutCT)
	}

	presigned, err := store.PresignGet(context.Background(), key, 5*time.Minute, "image/png", `inline; filename="shot.png"`)
	if err != nil {
		t.Fatalf("PresignGet: %v", err)
	}
	u, err := url.Parse(presigned)
	if err != nil {
		t.Fatalf("parse presigned URL: %v", err)
	}
	if u.Scheme != "https" || u.Host != "s3.example.com:9443" || u.Path != "/kanban-bucket/prod/attachments/b1/c1/a1" {
		t.Fatalf("unexpected presigned URL base: %s", presigned)
	}
	q := u.Query()
	if q.Get("X-Amz-Algorithm") != "AWS4-HMAC-SHA256" ||
		q.Get("X-Amz-Expires") != "300" ||
		q.Get("X-Amz-SignedHeaders") != "host" ||
		q.Get("response-content-type") != "image/png" ||
		q.Get("response-content-disposition") != `inline; filename="shot.png"` ||
		len(q.Get("X-Amz-Signature")) != 64 {
		t.Fatalf("unexpected presigned query params: %v", q)
	}

	if err := store.Delete(context.Background(), key); err != nil {
		t.Fatalf("S3 Delete: %v", err)
	}
	if !strings.HasPrefix(lastDelAuth, "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261228/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=") {
		t.Fatalf("unexpected delete Authorization: %q", lastDelAuth)
	}

	// Virtual-hosted-style public origin includes bucket subdomain.
	vhostStore, err := NewS3Store(S3Config{
		Endpoint:        "https://s3.us-east-1.amazonaws.com",
		Region:          "us-east-1",
		Bucket:          "my-docs",
		AccessKeyID:     "AKIA",
		SecretAccessKey: "SECRET",
		UsePathStyle:    false,
		Now:             func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("NewS3Store vhost: %v", err)
	}
	if vhostStore.PublicOrigin() != "https://my-docs.s3.us-east-1.amazonaws.com" {
		t.Fatalf("unexpected vhost PublicOrigin: %q", vhostStore.PublicOrigin())
	}
	vURL, err := vhostStore.PresignGet(context.Background(), "attachments/b/c/a", time.Minute, "application/pdf", `attachment; filename="doc.pdf"`)
	if err != nil {
		t.Fatalf("vhost PresignGet: %v", err)
	}
	vu, _ := url.Parse(vURL)
	if vu.Host != "my-docs.s3.us-east-1.amazonaws.com" || vu.Path != "/attachments/b/c/a" {
		t.Fatalf("unexpected vhost presigned URL: %s", vURL)
	}
}

func TestS3StoreDoesNotFollowRedirects(t *testing.T) {
	var hits int
	var mu sync.Mutex
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits++
		mu.Unlock()
		if r.URL.Path == "/redirected" {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.Redirect(w, r, srv.URL+"/redirected", http.StatusTemporaryRedirect)
	}))
	defer srv.Close()

	// Use default HTTPClient (nil) so NewS3Store applies its CheckRedirect policy.
	store, err := NewS3Store(S3Config{
		Endpoint:        srv.URL,
		Region:          "us-east-1",
		Bucket:          "kanban-bucket",
		AccessKeyID:     "AKIAEXAMPLE",
		SecretAccessKey: "SECRETEXAMPLEKEY",
		UsePathStyle:    true,
	})
	if err != nil {
		t.Fatalf("NewS3Store: %v", err)
	}

	payload := []byte("hello")
	sum := sha256.Sum256(payload)
	sumHex := hex.EncodeToString(sum[:])

	if err := store.Put(context.Background(), "attachments/b1/c1/a1", bytes.NewReader(payload), int64(len(payload)), sumHex, "text/plain"); err == nil {
		t.Fatal("expected S3 Put to reject 307 redirect instead of following it")
	}
	if err := store.Delete(context.Background(), "attachments/b1/c1/a1"); err == nil {
		t.Fatal("expected S3 Delete to reject 307 redirect instead of following it")
	}

	mu.Lock()
	gotHits := hits
	mu.Unlock()
	if gotHits != 2 {
		t.Fatalf("expected exactly 2 requests (no redirects followed), got %d", gotHits)
	}
}
