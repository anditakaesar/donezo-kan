package web

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

//go:embed all:dist
var embeddedFiles embed.FS

// SPAHandler serves the embedded Vite production bundle with immutable caching for
// hashed /assets/* files and index.html fallback for client-side History API routes.
func SPAHandler() http.Handler {
	sub, err := fs.Sub(embeddedFiles, "dist")
	if err != nil {
		return http.NotFoundHandler()
	}
	return newSPAHandler(sub)
}

func newSPAHandler(distFS fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(distFS))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		// Never serve SPA HTML for unmatched API or WebSocket routes.
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api" || r.URL.Path == "/ws" {
			http.NotFound(w, r)
			return
		}

		cleaned := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if cleaned != "" && cleaned != "." {
			if info, err := fs.Stat(distFS, cleaned); err == nil && !info.IsDir() {
				if strings.HasPrefix(cleaned, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				fileServer.ServeHTTP(w, r)
				return
			}
		}

		indexBytes, err := fs.ReadFile(distFS, "index.html")
		if err != nil {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("Frontend bundle not built yet. Run `make build` to embed client/dist."))
			return
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodGet {
			_, _ = w.Write(indexBytes)
		}
	})
}
