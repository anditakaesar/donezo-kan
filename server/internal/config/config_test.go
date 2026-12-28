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

	t.Run("sso defaults and validation", func(t *testing.T) {
		t.Setenv("APP_ORIGIN", "https://kanban.example.com")
		t.Setenv("SSO_ENABLED", "false")
		t.Setenv("SSO_DISABLE_LOCAL_LOGIN", "true")
		if _, err := LoadFromEnv(); err == nil {
			t.Fatal("expected error when SSO_DISABLE_LOCAL_LOGIN=true without SSO_ENABLED=true")
		}

		t.Setenv("SSO_ENABLED", "true")
		t.Setenv("SSO_ISSUER_URL", "")
		t.Setenv("SSO_CLIENT_ID", "")
		if _, err := LoadFromEnv(); err == nil {
			t.Fatal("expected error when SSO_ISSUER_URL is missing")
		}

		t.Setenv("SSO_ISSUER_URL", "https://sso.example.com")
		t.Setenv("SSO_CLIENT_ID", "donezo-client")
		t.Setenv("SSO_CLIENT_SECRET", "")
		t.Setenv("SSO_DISPLAY_NAME", "Acme SSO")
		t.Setenv("SSO_SCOPES", "email, profile email")
		t.Setenv("SSO_ALLOWED_GROUPS", "engineering, product, engineering")
		t.Setenv("SSO_ADMIN_GROUP", "kanban-admins")
		t.Setenv("SSO_END_SESSION_REDIRECT", "true")

		cfg, err := LoadFromEnv()
		if err != nil {
			t.Fatalf("LoadFromEnv() error = %v", err)
		}
		if !cfg.SSOEnabled || cfg.SSODisplayName != "Acme SSO" {
			t.Fatalf("unexpected SSO config: %+v", cfg)
		}
		if cfg.SSORedirectURL != "https://kanban.example.com/api/auth/sso/callback" {
			t.Fatalf("default SSORedirectURL = %q", cfg.SSORedirectURL)
		}
		if len(cfg.SSOScopes) != 3 || cfg.SSOScopes[0] != "openid" {
			t.Fatalf("expected openid prepended and deduplicated scopes, got %v", cfg.SSOScopes)
		}
		if len(cfg.SSOAllowedGroups) != 2 {
			t.Fatalf("expected 2 deduplicated allowed groups, got %v", cfg.SSOAllowedGroups)
		}
		if !cfg.SSOEndSessionRedirect || !cfg.SSODisableLocalLogin {
			t.Fatal("expected end session redirect and disable local login flags true")
		}
		if cfg.SSORateLimitPerMin != DefaultSSORateLimitPerMin {
			t.Fatalf("expected default SSORateLimitPerMin=%d, got %d", DefaultSSORateLimitPerMin, cfg.SSORateLimitPerMin)
		}

		t.Setenv("SSO_RATE_LIMIT_PER_MIN", "45")
		cfg, err = LoadFromEnv()
		if err != nil {
			t.Fatalf("LoadFromEnv() with custom SSO_RATE_LIMIT_PER_MIN error = %v", err)
		}
		if cfg.SSORateLimitPerMin != 45 {
			t.Fatalf("expected SSORateLimitPerMin=45, got %d", cfg.SSORateLimitPerMin)
		}

		t.Setenv("SSO_RATE_LIMIT_PER_MIN", "0")
		if _, err := LoadFromEnv(); err == nil {
			t.Fatal("expected error for SSO_RATE_LIMIT_PER_MIN=0")
		}
		t.Setenv("SSO_RATE_LIMIT_PER_MIN", "601")
		if _, err := LoadFromEnv(); err == nil {
			t.Fatal("expected error for SSO_RATE_LIMIT_PER_MIN=601")
		}
	})
}
