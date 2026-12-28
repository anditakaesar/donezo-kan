package config

import (
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
)

const DefaultTrustedProxyCIDRs = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"

// Config holds typed runtime configuration loaded from environment variables.
type Config struct {
	DatabaseURL       string
	AppOrigin         string
	ListenAddr        string
	MetricsAddr       string
	AllowOpenSignup   bool
	SecureCookies     bool
	TrustProxyHeaders bool
	TrustedProxyCIDRs []netip.Prefix
	LogLevel          slog.Level
}

// LoadFromEnv loads configuration from process environment variables with safe defaults.
func LoadFromEnv() (Config, error) {
	cfg := Config{
		DatabaseURL:       getEnvOrDefault("DATABASE_URL", "postgres://kanban:kanban@127.0.0.1:5432/kanban?sslmode=disable"),
		AppOrigin:         strings.TrimRight(getEnvOrDefault("APP_ORIGIN", "http://localhost:5173"), "/"),
		ListenAddr:        getEnvOrDefault("LISTEN_ADDR", ":8080"),
		MetricsAddr:       getEnvOrDefault("METRICS_ADDR", "127.0.0.1:9090"),
		AllowOpenSignup:   false,
		TrustProxyHeaders: false,
		LogLevel:          slog.LevelInfo,
	}

	if err := validateOrigin(cfg.AppOrigin); err != nil {
		return Config{}, fmt.Errorf("invalid APP_ORIGIN: %w", err)
	}

	var err error
	if cfg.AllowOpenSignup, err = parseBoolEnv("ALLOW_OPEN_SIGNUP", false); err != nil {
		return Config{}, err
	}
	if cfg.TrustProxyHeaders, err = parseBoolEnv("TRUST_PROXY_HEADERS", false); err != nil {
		return Config{}, err
	}
	if cfg.TrustedProxyCIDRs, err = parseCIDRList(getEnvOrDefault("TRUSTED_PROXY_CIDRS", DefaultTrustedProxyCIDRs)); err != nil {
		return Config{}, fmt.Errorf("invalid TRUSTED_PROXY_CIDRS: %w", err)
	}

	defaultSecure := strings.HasPrefix(cfg.AppOrigin, "https://")
	if cfg.SecureCookies, err = parseBoolEnv("SECURE_COOKIES", defaultSecure); err != nil {
		return Config{}, err
	}

	if cfg.LogLevel, err = parseLogLevel(getEnvOrDefault("LOG_LEVEL", "info")); err != nil {
		return Config{}, err
	}

	return cfg, nil
}

// ParseCIDRList parses a comma-separated list of CIDR prefixes (or single IP addresses).
func ParseCIDRList(raw string) ([]netip.Prefix, error) {
	return parseCIDRList(raw)
}

func parseCIDRList(raw string) ([]netip.Prefix, error) {
	parts := strings.Split(raw, ",")
	out := make([]netip.Prefix, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" {
			continue
		}
		if strings.Contains(trimmed, "/") {
			pfx, err := netip.ParsePrefix(trimmed)
			if err != nil {
				return nil, fmt.Errorf("invalid CIDR %q: %w", trimmed, err)
			}
			out = append(out, pfx.Masked())
		} else {
			addr, err := netip.ParseAddr(trimmed)
			if err != nil {
				return nil, fmt.Errorf("invalid IP %q: %w", trimmed, err)
			}
			addr = addr.Unmap()
			out = append(out, netip.PrefixFrom(addr, addr.BitLen()))
		}
	}
	return out, nil
}

func validateOrigin(origin string) error {
	u, err := url.Parse(origin)
	if err != nil {
		return err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("must include http/https scheme and host, got %q", origin)
	}
	if u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("must not include path, query, or fragment, got %q", origin)
	}
	return nil
}

func getEnvOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func parseBoolEnv(key string, fallback bool) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	v, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("invalid boolean for %s: %w", key, err)
	}
	return v, nil
}

func parseLogLevel(raw string) (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn", "warning":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return slog.LevelInfo, fmt.Errorf("invalid LOG_LEVEL %q (expected debug, info, warn, or error)", raw)
	}
}
