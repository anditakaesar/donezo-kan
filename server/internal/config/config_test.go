package config

import (
	"log/slog"
	"testing"
)

func TestLoadFromEnvDefaultsAndValidation(t *testing.T) {
	t.Run("defaults", func(t *testing.T) {
		t.Setenv("DATABASE_URL", "")
		t.Setenv("APP_ORIGIN", "")
		t.Setenv("ALLOW_OPEN_SIGNUP", "")
		t.Setenv("SECURE_COOKIES", "")
		t.Setenv("LOG_LEVEL", "")

		cfg, err := LoadFromEnv()
		if err != nil {
			t.Fatalf("LoadFromEnv() error = %v", err)
		}
		if cfg.AllowOpenSignup {
			t.Fatal("ALLOW_OPEN_SIGNUP must default to false")
		}
		if cfg.SecureCookies {
			t.Fatal("SECURE_COOKIES should default to false for http://localhost:5173")
		}
		if cfg.LogLevel != slog.LevelInfo {
			t.Fatalf("LOG_LEVEL = %v, want info", cfg.LogLevel)
		}
	})

	t.Run("https origin enables secure cookies by default", func(t *testing.T) {
		t.Setenv("APP_ORIGIN", "https://kanban.example.com/")
		t.Setenv("SECURE_COOKIES", "")

		cfg, err := LoadFromEnv()
		if err != nil {
			t.Fatalf("LoadFromEnv() error = %v", err)
		}
		if cfg.AppOrigin != "https://kanban.example.com" {
			t.Fatalf("AppOrigin trailing slash not trimmed: %q", cfg.AppOrigin)
		}
		if !cfg.SecureCookies {
			t.Fatal("SECURE_COOKIES must default to true for https APP_ORIGIN")
		}
	})

	t.Run("invalid origin with path rejected", func(t *testing.T) {
		t.Setenv("APP_ORIGIN", "https://kanban.example.com/app")
		if _, err := LoadFromEnv(); err == nil {
			t.Fatal("expected error for APP_ORIGIN containing path")
		}
	})

	t.Run("trusted proxy cidrs defaults and validation", func(t *testing.T) {
		t.Setenv("APP_ORIGIN", "https://kanban.example.com")
		t.Setenv("TRUSTED_PROXY_CIDRS", "127.0.0.1/32,10.20.0.0/16,::1")
		cfg, err := LoadFromEnv()
		if err != nil {
			t.Fatalf("LoadFromEnv() error = %v", err)
		}
		if len(cfg.TrustedProxyCIDRs) != 3 {
			t.Fatalf("expected 3 trusted proxy CIDRs, got %d", len(cfg.TrustedProxyCIDRs))
		}

		t.Setenv("TRUSTED_PROXY_CIDRS", "not-a-cidr")
		if _, err := LoadFromEnv(); err == nil {
			t.Fatal("expected error for malformed TRUSTED_PROXY_CIDRS")
		}
	})
}
