package version

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var semverTagPattern = regexp.MustCompile(`^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$`)

func TestCurrentUsesInjectedVersion(t *testing.T) {
	orig := Version
	t.Cleanup(func() { Version = orig })

	Version = "  v1.2.3  "
	if got := Current(); got != "v1.2.3" {
		t.Fatalf("Current() = %q, want %q", got, "v1.2.3")
	}
}

func TestVersionFileConsistentWithClientPackageJSON(t *testing.T) {
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("os.Getwd(): %v", err)
	}

	var repoRoot string
	dir := wd
	for range 6 {
		if _, err := os.Stat(filepath.Join(dir, "VERSION")); err == nil {
			repoRoot = dir
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	if repoRoot == "" {
		t.Skip("repository root VERSION file not found")
	}

	rawVersion, err := os.ReadFile(filepath.Join(repoRoot, "VERSION"))
	if err != nil {
		t.Fatalf("read VERSION: %v", err)
	}
	repoVersion := strings.TrimSpace(string(rawVersion))
	if !semverTagPattern.MatchString(repoVersion) {
		t.Fatalf("VERSION = %q, want semantic version tag like v0.1.0", repoVersion)
	}

	orig := Version
	Version = ""
	t.Cleanup(func() { Version = orig })
	if got := Current(); got != repoVersion {
		t.Fatalf("Current() fallback = %q, want %q", got, repoVersion)
	}

	pkgRaw, err := os.ReadFile(filepath.Join(repoRoot, "client", "package.json"))
	if err != nil {
		t.Fatalf("read client/package.json: %v", err)
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(pkgRaw, &pkg); err != nil {
		t.Fatalf("unmarshal client/package.json: %v", err)
	}
	wantPkgVersion := strings.TrimPrefix(repoVersion, "v")
	if pkg.Version != wantPkgVersion {
		t.Fatalf("client/package.json version = %q, want %q (from VERSION=%q)", pkg.Version, wantPkgVersion, repoVersion)
	}
}
