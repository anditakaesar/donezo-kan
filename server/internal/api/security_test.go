package api

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRouteAwareDeadlineMiddlewareSetsReadDeadlineAndClearsForKeepAlive(t *testing.T) {
	defaultTimeout := 150 * time.Millisecond
	attachmentTimeout := 2 * time.Second

	mux := http.NewServeMux()
	apiMux := http.NewServeMux()
	apiMux.HandleFunc("POST /api/slow-body", func(w http.ResponseWriter, r *http.Request) {
		_, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "read timeout: "+err.Error(), http.StatusRequestTimeout)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	apiMux.HandleFunc("GET /api/fast", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.Handle("/api/", routeAwareDeadlineMiddleware(defaultTimeout, attachmentTimeout)(apiMux))

	// Simulated long-lived non-/api/ handler (like GET /ws) reused on the same keep-alive socket.
	mux.HandleFunc("GET /long-lived", func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(defaultTimeout + 120*time.Millisecond)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("survived"))
	})

	srv := httptest.NewUnstartedServer(mux)
	srv.Config.ReadHeaderTimeout = 2 * time.Second
	srv.Start()
	defer srv.Close()

	addr := srv.Listener.Addr().String()

	// 1. Slow-POST body on /api/* must fail promptly via SetReadDeadline rather than hanging indefinitely.
	t.Run("slow POST body times out", func(t *testing.T) {
		conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer conn.Close()

		// Send valid headers claiming 1024-byte body, then send only 4 bytes and stall.
		reqHeaders := fmt.Sprintf("POST /api/slow-body HTTP/1.1\r\nHost: %s\r\nContent-Length: 1024\r\nConnection: close\r\n\r\npart", addr)
		if _, err := conn.Write([]byte(reqHeaders)); err != nil {
			t.Fatalf("write headers: %v", err)
		}

		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		start := time.Now()
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		elapsed := time.Since(start)
		if err != nil {
			// Server closing the connection on timeout is also acceptable.
			if elapsed > time.Second {
				t.Fatalf("expected prompt read-deadline abort, took %v (err=%v)", elapsed, err)
			}
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusRequestTimeout {
			t.Fatalf("expected 408 Request Timeout for stalled POST body, got %d (elapsed=%v)", resp.StatusCode, elapsed)
		}
		if elapsed > time.Second {
			t.Fatalf("slow-POST took too long to time out: %v", elapsed)
		}
	})

	// 2. Keep-alive connection hitting /api/fast then /long-lived must NOT inherit the 150ms deadline.
	t.Run("keep-alive deadlines cleared after /api request", func(t *testing.T) {
		conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer conn.Close()

		br := bufio.NewReader(conn)
		req1 := fmt.Sprintf("GET /api/fast HTTP/1.1\r\nHost: %s\r\nConnection: keep-alive\r\n\r\n", addr)
		if _, err := conn.Write([]byte(req1)); err != nil {
			t.Fatalf("write req1: %v", err)
		}
		resp1, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("read resp1: %v", err)
		}
		_, _ = io.ReadAll(resp1.Body)
		_ = resp1.Body.Close()
		if resp1.StatusCode != http.StatusOK {
			t.Fatalf("resp1 status = %d, want 200", resp1.StatusCode)
		}

		req2 := fmt.Sprintf("GET /long-lived HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", addr)
		if _, err := conn.Write([]byte(req2)); err != nil {
			t.Fatalf("write req2: %v", err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		resp2, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("read resp2 failed (stale deadline bled into keep-alive socket): %v", err)
		}
		body, _ := io.ReadAll(resp2.Body)
		_ = resp2.Body.Close()
		if resp2.StatusCode != http.StatusOK || !strings.Contains(string(body), "survived") {
			t.Fatalf("unexpected resp2: status=%d body=%q", resp2.StatusCode, string(body))
		}
	})
}
