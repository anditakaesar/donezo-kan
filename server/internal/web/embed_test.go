package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestSPAHandler(t *testing.T) {
	mockFS := fstest.MapFS{
		"index.html":          {Data: []byte("<!doctype html><html><body>Donezo SPA</body></html>")},
		"assets/app-12345.js": {Data: []byte("console.log('ok');")},
	}
	h := newSPAHandler(mockFS)

	t.Run("serves hashed assets with immutable cache header", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/assets/app-12345.js", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
			t.Fatalf("expected immutable Cache-Control, got %q", cc)
		}
	})

	t.Run("falls back to index.html for client-side routes", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/projects/abc/boards/def", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "Donezo SPA") {
			t.Fatalf("expected SPA index.html body, got %q", rec.Body.String())
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("expected no-cache on index.html, got %q", cc)
		}
	})

	t.Run("returns 404 for unknown /api paths", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/does-not-exist", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected 404, got %d", rec.Code)
		}
	})
}
