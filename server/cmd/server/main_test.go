package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHealthcheckURLFromListenAddr(t *testing.T) {
	tests := []struct {
		name       string
		listenAddr string
		path       string
		want       string
	}{
		{name: "empty defaults", listenAddr: "", path: "", want: "http://127.0.0.1:8080/readyz"},
		{name: "port only", listenAddr: ":8080", path: "/readyz", want: "http://127.0.0.1:8080/readyz"},
		{name: "wildcard ipv4", listenAddr: "0.0.0.0:9000", path: "/healthz", want: "http://127.0.0.1:9000/healthz"},
		{name: "wildcard ipv6", listenAddr: "[::]:8085", path: "readyz", want: "http://127.0.0.1:8085/readyz"},
		{name: "explicit loopback", listenAddr: "127.0.0.1:8081", path: "/readyz", want: "http://127.0.0.1:8081/readyz"},
		{name: "invalid addr fallback", listenAddr: "not-an-addr", path: "/readyz", want: "http://127.0.0.1:8080/readyz"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := healthcheckURLFromListenAddr(tc.listenAddr, tc.path); got != tc.want {
				t.Fatalf("healthcheckURLFromListenAddr(%q, %q) = %q, want %q", tc.listenAddr, tc.path, got, tc.want)
			}
		})
	}
}

func TestRunHealthcheck(t *testing.T) {
	status := http.StatusOK
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/readyz" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	}))
	defer ts.Close()

	listenAddr := strings.TrimPrefix(ts.URL, "http://")

	if err := runHealthcheckCLI(listenAddr, nil); err != nil {
		t.Fatalf("runHealthcheckCLI() on 200 OK error = %v", err)
	}

	status = http.StatusServiceUnavailable
	if err := runHealthcheckCLI(listenAddr, []string{"--path", "/readyz", "--timeout", "2s"}); err == nil {
		t.Fatal("runHealthcheckCLI() on 503 expected error, got nil")
	}

	ts.Close()
	if err := runHealthcheck(ts.URL+"/readyz", 500*time.Millisecond); err == nil {
		t.Fatal("runHealthcheck() on closed server expected error, got nil")
	}
}
