package version

import (
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
)

// Version is the canonical release version injected at build time via:
//
//	-ldflags "-X donezo-kanban/server/internal/version.Version=vX.Y.Z"
//
// When empty (such as during `go run` or `go test`), Current falls back to the
// repository root VERSION file, Go module build info, or "dev".
var Version = ""

var (
	fallbackOnce    sync.Once
	fallbackVersion string
)

// Current returns the normalized application version string.
func Current() string {
	if v := strings.TrimSpace(Version); v != "" {
		return v
	}
	fallbackOnce.Do(func() {
		fallbackVersion = resolveFallback()
	})
	return fallbackVersion
}

func resolveFallback() string {
	if v := readVersionFileFromWD(); v != "" {
		return v
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		if v := strings.TrimSpace(info.Main.Version); v != "" && v != "(devel)" {
			return v
		}
	}
	return "dev"
}

func readVersionFileFromWD() string {
	wd, err := os.Getwd()
	if err != nil {
		return ""
	}
	dir := wd
	for range 6 {
		candidate := filepath.Join(dir, "VERSION")
		if raw, err := os.ReadFile(candidate); err == nil {
			if v := strings.TrimSpace(string(raw)); v != "" {
				return v
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return ""
}
