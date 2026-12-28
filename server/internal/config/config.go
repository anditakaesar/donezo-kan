package config

import (
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultTrustedProxyCIDRs      = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"
	DefaultStorageBackend         = "local"
	DefaultStorageLocalDir        = "./data/attachments"
	DefaultAttachmentMaxBytes     = 25 * 1024 * 1024 // 25 MiB
	MinAttachmentMaxBytes         = 1024
	MaxAttachmentMaxBytes         = 250 * 1024 * 1024 // 250 MiB
	DefaultAttachmentMaxPerCard   = 50
	MaxAttachmentMaxPerCard       = 500
	DefaultS3Region               = "us-east-1"
	DefaultS3PresignTTL           = 5 * time.Minute
	MinS3PresignTTL               = 30 * time.Second
	MaxS3PresignTTL               = 15 * time.Minute
	DefaultSSODisplayName         = "SSO"
	DefaultSSOScopes              = "openid email profile"
	DefaultSSOGroupsClaim         = "groups"
	DefaultSSORateLimitPerMin     = 20
	MinSSORateLimitPerMin         = 1
	MaxSSORateLimitPerMin         = 600
)

// Config holds typed runtime configuration loaded from environment variables.
type Config struct {
	DatabaseURL          string
	AppOrigin            string
	ListenAddr           string
	MetricsAddr          string
	AllowOpenSignup      bool
	SecureCookies        bool
	TrustProxyHeaders    bool
	TrustedProxyCIDRs    []netip.Prefix
	LogLevel             slog.Level
	StorageBackend       string
	StorageLocalDir      string
	AttachmentMaxBytes   int64
	AttachmentMaxPerCard int
	S3Endpoint           string
	S3PublicEndpoint     string
	S3Region             string
	S3Bucket             string
	S3AccessKeyID        string
	S3SecretAccessKey    string
	S3UsePathStyle          bool
	S3KeyPrefix             string
	S3PresignTTL            time.Duration
	SSOEnabled              bool
	SSODisplayName          string
	SSOIssuerURL            string
	SSOClientID             string
	SSOClientSecret         string
	SSORedirectURL          string
	SSOScopes               []string
	SSOAutoRegister         bool
	SSOAutoLinkByEmail      bool
	SSORequireVerifiedEmail bool
	SSODisableLocalLogin    bool
	SSOGroupsClaim          string
	SSOAllowedGroups        []string
	SSOAdminGroup           string
	SSOEndSessionRedirect   bool
	SSORateLimitPerMin      int
}

// LoadFromEnv loads configuration from process environment variables with safe defaults.
func LoadFromEnv() (Config, error) {
	cfg := Config{
		DatabaseURL:          getEnvOrDefault("DATABASE_URL", "postgres://kanban:kanban@127.0.0.1:5432/kanban?sslmode=disable"),
		AppOrigin:            strings.TrimRight(getEnvOrDefault("APP_ORIGIN", "http://localhost:5173"), "/"),
		ListenAddr:           getEnvOrDefault("LISTEN_ADDR", ":8080"),
		MetricsAddr:          getEnvOrDefault("METRICS_ADDR", "127.0.0.1:9090"),
		AllowOpenSignup:      false,
		TrustProxyHeaders:    false,
		LogLevel:             slog.LevelInfo,
		StorageBackend:       strings.ToLower(getEnvOrDefault("STORAGE_BACKEND", DefaultStorageBackend)),
		StorageLocalDir:      getEnvOrDefault("STORAGE_LOCAL_DIR", DefaultStorageLocalDir),
		AttachmentMaxBytes:   DefaultAttachmentMaxBytes,
		AttachmentMaxPerCard: DefaultAttachmentMaxPerCard,
		S3Endpoint:           strings.TrimRight(strings.TrimSpace(os.Getenv("S3_ENDPOINT")), "/"),
		S3PublicEndpoint:     strings.TrimRight(strings.TrimSpace(os.Getenv("S3_PUBLIC_ENDPOINT")), "/"),
		S3Region:             getEnvOrDefault("S3_REGION", DefaultS3Region),
		S3Bucket:             strings.TrimSpace(os.Getenv("S3_BUCKET")),
		S3AccessKeyID:        strings.TrimSpace(os.Getenv("S3_ACCESS_KEY_ID")),
		S3SecretAccessKey:    strings.TrimSpace(os.Getenv("S3_SECRET_ACCESS_KEY")),
		S3UsePathStyle:          true,
		S3KeyPrefix:             strings.Trim(strings.TrimSpace(os.Getenv("S3_KEY_PREFIX")), "/"),
		S3PresignTTL:            DefaultS3PresignTTL,
		SSODisplayName:          getEnvOrDefault("SSO_DISPLAY_NAME", DefaultSSODisplayName),
		SSOIssuerURL:            strings.TrimSpace(os.Getenv("SSO_ISSUER_URL")),
		SSOClientID:             strings.TrimSpace(os.Getenv("SSO_CLIENT_ID")),
		SSOClientSecret:         strings.TrimSpace(os.Getenv("SSO_CLIENT_SECRET")),
		SSORedirectURL:          strings.TrimSpace(os.Getenv("SSO_REDIRECT_URL")),
		SSOAutoRegister:         true,
		SSOAutoLinkByEmail:      true,
		SSORequireVerifiedEmail: true,
		SSODisableLocalLogin:    false,
		SSOGroupsClaim:          getEnvOrDefault("SSO_GROUPS_CLAIM", DefaultSSOGroupsClaim),
		SSOAdminGroup:           strings.TrimSpace(os.Getenv("SSO_ADMIN_GROUP")),
		SSOEndSessionRedirect:   false,
		SSORateLimitPerMin:      DefaultSSORateLimitPerMin,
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

	if cfg.AttachmentMaxBytes, err = parseInt64Env("ATTACHMENT_MAX_BYTES", DefaultAttachmentMaxBytes); err != nil {
		return Config{}, err
	}
	if cfg.AttachmentMaxBytes < MinAttachmentMaxBytes || cfg.AttachmentMaxBytes > MaxAttachmentMaxBytes {
		return Config{}, fmt.Errorf("ATTACHMENT_MAX_BYTES must be between %d and %d", MinAttachmentMaxBytes, MaxAttachmentMaxBytes)
	}

	if cfg.AttachmentMaxPerCard, err = parseIntEnv("ATTACHMENT_MAX_PER_CARD", DefaultAttachmentMaxPerCard); err != nil {
		return Config{}, err
	}
	if cfg.AttachmentMaxPerCard < 1 || cfg.AttachmentMaxPerCard > MaxAttachmentMaxPerCard {
		return Config{}, fmt.Errorf("ATTACHMENT_MAX_PER_CARD must be between 1 and %d", MaxAttachmentMaxPerCard)
	}

	if cfg.S3UsePathStyle, err = parseBoolEnv("S3_USE_PATH_STYLE", true); err != nil {
		return Config{}, err
	}
	if cfg.S3PresignTTL, err = parseDurationEnv("S3_PRESIGN_TTL", DefaultS3PresignTTL); err != nil {
		return Config{}, err
	}
	if cfg.S3PresignTTL < MinS3PresignTTL || cfg.S3PresignTTL > MaxS3PresignTTL {
		return Config{}, fmt.Errorf("S3_PRESIGN_TTL must be between %s and %s", MinS3PresignTTL, MaxS3PresignTTL)
	}

	switch cfg.StorageBackend {
	case "local":
		if strings.TrimSpace(cfg.StorageLocalDir) == "" {
			return Config{}, fmt.Errorf("STORAGE_LOCAL_DIR must not be empty when STORAGE_BACKEND=local")
		}
	case "s3":
		if cfg.S3Endpoint == "" {
			return Config{}, fmt.Errorf("S3_ENDPOINT is required when STORAGE_BACKEND=s3")
		}
		if err := validateEndpointURL(cfg.S3Endpoint); err != nil {
			return Config{}, fmt.Errorf("invalid S3_ENDPOINT: %w", err)
		}
		if cfg.S3PublicEndpoint == "" {
			cfg.S3PublicEndpoint = cfg.S3Endpoint
		} else if err := validateEndpointURL(cfg.S3PublicEndpoint); err != nil {
			return Config{}, fmt.Errorf("invalid S3_PUBLIC_ENDPOINT: %w", err)
		}
		if cfg.S3Bucket == "" {
			return Config{}, fmt.Errorf("S3_BUCKET is required when STORAGE_BACKEND=s3")
		}
		if cfg.S3AccessKeyID == "" {
			return Config{}, fmt.Errorf("S3_ACCESS_KEY_ID is required when STORAGE_BACKEND=s3")
		}
		if cfg.S3SecretAccessKey == "" {
			return Config{}, fmt.Errorf("S3_SECRET_ACCESS_KEY is required when STORAGE_BACKEND=s3")
		}
	default:
		return Config{}, fmt.Errorf("invalid STORAGE_BACKEND %q (expected local or s3)", cfg.StorageBackend)
	}

	if cfg.SSOEnabled, err = parseBoolEnv("SSO_ENABLED", false); err != nil {
		return Config{}, err
	}
	if cfg.SSOAutoRegister, err = parseBoolEnv("SSO_AUTO_REGISTER", true); err != nil {
		return Config{}, err
	}
	if cfg.SSOAutoLinkByEmail, err = parseBoolEnv("SSO_AUTO_LINK_BY_EMAIL", true); err != nil {
		return Config{}, err
	}
	if cfg.SSORequireVerifiedEmail, err = parseBoolEnv("SSO_REQUIRE_VERIFIED_EMAIL", true); err != nil {
		return Config{}, err
	}
	if cfg.SSODisableLocalLogin, err = parseBoolEnv("SSO_DISABLE_LOCAL_LOGIN", false); err != nil {
		return Config{}, err
	}
	if cfg.SSOEndSessionRedirect, err = parseBoolEnv("SSO_END_SESSION_REDIRECT", false); err != nil {
		return Config{}, err
	}
	if cfg.SSORateLimitPerMin, err = parseIntEnv("SSO_RATE_LIMIT_PER_MIN", DefaultSSORateLimitPerMin); err != nil {
		return Config{}, err
	}
	if cfg.SSORateLimitPerMin < MinSSORateLimitPerMin || cfg.SSORateLimitPerMin > MaxSSORateLimitPerMin {
		return Config{}, fmt.Errorf("SSO_RATE_LIMIT_PER_MIN must be between %d and %d", MinSSORateLimitPerMin, MaxSSORateLimitPerMin)
	}
	cfg.SSOScopes = parseSSOScopes(getEnvOrDefault("SSO_SCOPES", DefaultSSOScopes))
	cfg.SSOAllowedGroups = parseCSVList(os.Getenv("SSO_ALLOWED_GROUPS"))

	if cfg.SSODisableLocalLogin && !cfg.SSOEnabled {
		return Config{}, fmt.Errorf("SSO_DISABLE_LOCAL_LOGIN=true requires SSO_ENABLED=true")
	}
	if cfg.SSOEnabled {
		if cfg.SSOIssuerURL == "" {
			return Config{}, fmt.Errorf("SSO_ISSUER_URL is required when SSO_ENABLED=true")
		}
		if err := validateEndpointURL(cfg.SSOIssuerURL); err != nil {
			return Config{}, fmt.Errorf("invalid SSO_ISSUER_URL: %w", err)
		}
		if cfg.SSOClientID == "" {
			return Config{}, fmt.Errorf("SSO_CLIENT_ID is required when SSO_ENABLED=true")
		}
		if cfg.SSORedirectURL == "" {
			cfg.SSORedirectURL = cfg.AppOrigin + "/api/auth/sso/callback"
		} else if err := validateEndpointURL(cfg.SSORedirectURL); err != nil {
			return Config{}, fmt.Errorf("invalid SSO_REDIRECT_URL: %w", err)
		}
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

func validateEndpointURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("must include http/https scheme and host, got %q", raw)
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("must not include query or fragment, got %q", raw)
	}
	return nil
}

func parseInt64Env(key string, fallback int64) (int64, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid integer for %s: %w", key, err)
	}
	return v, nil
}

func parseIntEnv(key string, fallback int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid integer for %s: %w", key, err)
	}
	return v, nil
}

func parseDurationEnv(key string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	v, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid duration for %s: %w", key, err)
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

func parseSSOScopes(raw string) []string {
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t' || r == '\n' || r == '\r'
	})
	seen := make(map[string]struct{}, len(fields)+1)
	out := make([]string, 0, len(fields)+1)
	hasOpenID := false
	for _, f := range fields {
		s := strings.TrimSpace(f)
		if s == "" {
			continue
		}
		if _, dup := seen[s]; dup {
			continue
		}
		seen[s] = struct{}{}
		if s == "openid" {
			hasOpenID = true
		}
		out = append(out, s)
	}
	if !hasOpenID {
		out = append([]string{"openid"}, out...)
	}
	return out
}

func parseCSVList(raw string) []string {
	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}
