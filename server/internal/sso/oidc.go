package sso

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"donezo-kanban/server/internal/config"
)

const (
	discoveryCacheTTL = 1 * time.Hour
	clockSkewLeeway   = 60 * time.Second
	httpTimeout       = 10 * time.Second
)

// Identity is the cryptographically verified user identity returned by the OIDC provider.
type Identity struct {
	Issuer        string
	Subject       string
	Email         string
	EmailVerified bool
	Name          string
	Groups        []string
}

// DiscoveryDocument represents the subset of OIDC Provider Metadata used by Donezo.
type DiscoveryDocument struct {
	Issuer                            string   `json:"issuer"`
	AuthorizationEndpoint             string   `json:"authorization_endpoint"`
	TokenEndpoint                     string   `json:"token_endpoint"`
	UserinfoEndpoint                  string   `json:"userinfo_endpoint"`
	JWKSURI                           string   `json:"jwks_uri"`
	EndSessionEndpoint                string   `json:"end_session_endpoint"`
	TokenEndpointAuthMethodsSupported []string `json:"token_endpoint_auth_methods_supported"`
}

// ProviderConfig holds runtime OIDC provider settings.
type ProviderConfig struct {
	DisplayName        string
	IssuerURL          string
	ClientID           string
	ClientSecret       string
	RedirectURL        string
	AppOrigin          string
	Scopes             []string
	GroupsClaim        string
	FetchGroups        bool
	EndSessionRedirect bool
	HTTPClient         *http.Client
	Now                func() time.Time
}

// Provider implements OIDC Discovery, PKCE S256 Authorization Code flow,
// JWKS ID token verification, /userinfo fallback, and optional RP-Initiated Logout.
type Provider struct {
	cfg    ProviderConfig
	client *http.Client
	now    func() time.Time

	discMu    sync.Mutex
	discDoc   *DiscoveryDocument
	discAt    time.Time
	jwksCache jwksCache
}

// NewProviderFromConfig constructs an OIDC Provider from application Config.
// Returns nil if SSO is not enabled.
func NewProviderFromConfig(cfg config.Config) *Provider {
	if !cfg.SSOEnabled {
		return nil
	}
	return NewProvider(ProviderConfig{
		DisplayName:        cfg.SSODisplayName,
		IssuerURL:          cfg.SSOIssuerURL,
		ClientID:           cfg.SSOClientID,
		ClientSecret:       cfg.SSOClientSecret,
		RedirectURL:        cfg.SSORedirectURL,
		AppOrigin:          cfg.AppOrigin,
		Scopes:             cfg.SSOScopes,
		GroupsClaim:        cfg.SSOGroupsClaim,
		FetchGroups:        len(cfg.SSOAllowedGroups) > 0 || cfg.SSOAdminGroup != "",
		EndSessionRedirect: cfg.SSOEndSessionRedirect,
	})
}

// NewProvider constructs an OIDC Provider with hardened HTTP defaults.
func NewProvider(cfg ProviderConfig) *Provider {
	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{
			Timeout: httpTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	if cfg.GroupsClaim == "" {
		cfg.GroupsClaim = config.DefaultSSOGroupsClaim
	}
	if len(cfg.Scopes) == 0 {
		cfg.Scopes = []string{"openid", "email", "profile"}
	}
	return &Provider{
		cfg:    cfg,
		client: httpClient,
		now:    nowFn,
	}
}

// DisplayName returns the configured human-readable SSO provider name.
func (p *Provider) DisplayName() string {
	return p.cfg.DisplayName
}

// Discover fetches and caches /.well-known/openid-configuration from the configured issuer.
func (p *Provider) Discover(ctx context.Context) (DiscoveryDocument, error) {
	now := p.now()
	p.discMu.Lock()
	if p.discDoc != nil && now.Sub(p.discAt) < discoveryCacheTTL {
		doc := *p.discDoc
		p.discMu.Unlock()
		return doc, nil
	}
	p.discMu.Unlock()

	wellKnownURL := strings.TrimRight(p.cfg.IssuerURL, "/") + "/.well-known/openid-configuration"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, wellKnownURL, nil)
	if err != nil {
		return DiscoveryDocument{}, fmt.Errorf("create discovery request: %w", err)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := p.client.Do(req)
	if err != nil {
		return DiscoveryDocument{}, fmt.Errorf("fetch OIDC discovery: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return DiscoveryDocument{}, fmt.Errorf("fetch OIDC discovery: HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPResponseBytes+1))
	if err != nil {
		return DiscoveryDocument{}, fmt.Errorf("read OIDC discovery: %w", err)
	}
	if len(body) > maxHTTPResponseBytes {
		return DiscoveryDocument{}, errors.New("OIDC discovery document exceeds maximum size")
	}

	var doc DiscoveryDocument
	if err := json.Unmarshal(body, &doc); err != nil {
		return DiscoveryDocument{}, fmt.Errorf("decode OIDC discovery: %w", err)
	}

	if strings.TrimRight(doc.Issuer, "/") != strings.TrimRight(p.cfg.IssuerURL, "/") {
		return DiscoveryDocument{}, fmt.Errorf("OIDC discovery issuer mismatch: got %q, expected %q", doc.Issuer, p.cfg.IssuerURL)
	}
	if doc.AuthorizationEndpoint == "" || doc.TokenEndpoint == "" || doc.JWKSURI == "" {
		return DiscoveryDocument{}, errors.New("OIDC discovery document missing required endpoints")
	}
	for _, ep := range []string{doc.AuthorizationEndpoint, doc.TokenEndpoint, doc.JWKSURI} {
		if err := validateHTTPURL(ep); err != nil {
			return DiscoveryDocument{}, fmt.Errorf("invalid OIDC discovery endpoint %q: %w", ep, err)
		}
	}
	if doc.UserinfoEndpoint != "" {
		if err := validateHTTPURL(doc.UserinfoEndpoint); err != nil {
			return DiscoveryDocument{}, fmt.Errorf("invalid OIDC userinfo endpoint: %w", err)
		}
	}
	if doc.EndSessionEndpoint != "" {
		if err := validateHTTPURL(doc.EndSessionEndpoint); err != nil {
			return DiscoveryDocument{}, fmt.Errorf("invalid OIDC end_session_endpoint: %w", err)
		}
	}

	p.discMu.Lock()
	p.discDoc = &doc
	p.discAt = now
	p.discMu.Unlock()
	return doc, nil
}

// AuthorizationURL constructs the OIDC authorization redirect URL with PKCE S256.
func (p *Provider) AuthorizationURL(ctx context.Context, state, nonce, codeVerifier, loginHint string) (string, error) {
	doc, err := p.Discover(ctx)
	if err != nil {
		return "", err
	}

	u, err := url.Parse(doc.AuthorizationEndpoint)
	if err != nil {
		return "", fmt.Errorf("parse authorization endpoint: %w", err)
	}

	q := u.Query()
	q.Set("response_type", "code")
	q.Set("client_id", p.cfg.ClientID)
	q.Set("redirect_uri", p.cfg.RedirectURL)
	q.Set("scope", strings.Join(p.cfg.Scopes, " "))
	q.Set("state", state)
	q.Set("nonce", nonce)
	q.Set("code_challenge", pkceS256Challenge(codeVerifier))
	q.Set("code_challenge_method", "S256")
	if trimmedHint := strings.TrimSpace(loginHint); trimmedHint != "" && len(trimmedHint) <= 254 {
		q.Set("login_hint", trimmedHint)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// EndSessionURL returns the IdP RP-Initiated Logout URL when enabled and advertised by discovery.
func (p *Provider) EndSessionURL(ctx context.Context) (string, bool) {
	if !p.cfg.EndSessionRedirect {
		return "", false
	}
	doc, err := p.Discover(ctx)
	if err != nil || doc.EndSessionEndpoint == "" {
		return "", false
	}
	u, err := url.Parse(doc.EndSessionEndpoint)
	if err != nil {
		return "", false
	}
	q := u.Query()
	q.Set("client_id", p.cfg.ClientID)
	if p.cfg.AppOrigin != "" {
		q.Set("post_logout_redirect_uri", strings.TrimRight(p.cfg.AppOrigin, "/")+"/login")
	}
	u.RawQuery = q.Encode()
	return u.String(), true
}

// ExchangeAndVerify exchanges the authorization code for tokens, cryptographically verifies
// the ID token via JWKS, checks all OIDC Core claims + nonce, and optionally calls /userinfo.
func (p *Provider) ExchangeAndVerify(ctx context.Context, code, codeVerifier, expectedNonce string) (Identity, error) {
	doc, err := p.Discover(ctx)
	if err != nil {
		return Identity{}, err
	}

	tokResp, err := p.exchangeCode(ctx, doc, code, codeVerifier)
	if err != nil {
		return Identity{}, err
	}
	if strings.TrimSpace(tokResp.IDToken) == "" {
		return Identity{}, errors.New("token response missing id_token")
	}

	_, payloadBytes, err := verifyCompactJWS(ctx, tokResp.IDToken, func(fetchCtx context.Context, force bool) ([]jwkEntry, error) {
		return p.jwksCache.getKeys(fetchCtx, p.client, doc.JWKSURI, p.now(), force)
	})
	if err != nil {
		return Identity{}, fmt.Errorf("verify id_token: %w", err)
	}

	var rawClaims map[string]any
	if err := json.Unmarshal(payloadBytes, &rawClaims); err != nil {
		return Identity{}, fmt.Errorf("parse id_token claims: %w", err)
	}

	if err := p.validateIDTokenClaims(rawClaims, doc.Issuer, expectedNonce); err != nil {
		return Identity{}, err
	}

	sub := claimString(rawClaims, "sub")
	email := strings.TrimSpace(claimString(rawClaims, "email"))
	emailVerified, hasEmailVerified := claimBool(rawClaims, "email_verified")
	name := extractDisplayName(rawClaims)
	groups, hasGroups := extractGroups(rawClaims, p.cfg.GroupsClaim)

	// Call /userinfo if identity fields or required groups were omitted from the ID token.
	needGroups := p.cfg.FetchGroups && !hasGroups
	needUserInfo := email == "" || name == "" || needGroups
	if needUserInfo {
		if doc.UserinfoEndpoint != "" && strings.TrimSpace(tokResp.AccessToken) != "" {
			uiClaims, uiErr := p.fetchUserInfo(ctx, doc.UserinfoEndpoint, tokResp.AccessToken)
			if uiErr != nil {
				if needGroups {
					return Identity{}, fmt.Errorf("fetch required groups from userinfo: %w", uiErr)
				}
			} else {
				// OIDC Core §5.3.4: sub MUST be present in /userinfo and MUST match the ID token sub.
				uiSub := claimString(uiClaims, "sub")
				if uiSub == "" || uiSub != sub {
					return Identity{}, errors.New("userinfo sub missing or mismatch with id_token sub")
				}
				if email == "" {
					if uiEmail := strings.TrimSpace(claimString(uiClaims, "email")); uiEmail != "" {
						email = uiEmail
						if uiVerified, ok := claimBool(uiClaims, "email_verified"); ok {
							emailVerified = uiVerified
							hasEmailVerified = true
						}
					}
				} else if !hasEmailVerified {
					if uiVerified, ok := claimBool(uiClaims, "email_verified"); ok {
						emailVerified = uiVerified
						hasEmailVerified = true
					}
				}
				if name == "" {
					name = extractDisplayName(uiClaims)
				}
				if needGroups {
					if uiGroups, ok := extractGroups(uiClaims, p.cfg.GroupsClaim); ok {
						groups = uiGroups
					}
				}
			}
		} else if needGroups && doc.UserinfoEndpoint != "" {
			return Identity{}, errors.New("token response missing access_token required for userinfo groups lookup")
		}
	}

	if name == "" && email != "" {
		if at := strings.IndexByte(email, '@'); at > 0 {
			name = email[:at]
		} else {
			name = email
		}
	}
	if name == "" {
		name = sub
	}

	return Identity{
		Issuer:        doc.Issuer,
		Subject:       sub,
		Email:         email,
		EmailVerified: emailVerified,
		Name:          name,
		Groups:        groups,
	}, nil
}

type tokenResponse struct {
	AccessToken string `json:"access_token"`
	IDToken     string `json:"id_token"`
	TokenType   string `json:"token_type"`
}

func (p *Provider) exchangeCode(ctx context.Context, doc DiscoveryDocument, code, codeVerifier string) (tokenResponse, error) {
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", p.cfg.RedirectURL)
	form.Set("code_verifier", codeVerifier)

	useBasic := false
	if p.cfg.ClientSecret != "" {
		useBasic = supportsBasicAuth(doc.TokenEndpointAuthMethodsSupported)
		if !useBasic {
			form.Set("client_id", p.cfg.ClientID)
			form.Set("client_secret", p.cfg.ClientSecret)
		}
	} else {
		// Public client (PKCE-only)
		form.Set("client_id", p.cfg.ClientID)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, doc.TokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return tokenResponse{}, fmt.Errorf("create token request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	if useBasic {
		// RFC 6749 §2.3.1 requires URL-encoding client_id and client_secret before Basic auth base64.
		req.SetBasicAuth(url.QueryEscape(p.cfg.ClientID), url.QueryEscape(p.cfg.ClientSecret))
	}

	resp, err := p.client.Do(req)
	if err != nil {
		return tokenResponse{}, fmt.Errorf("exchange authorization code: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPResponseBytes+1))
	if err != nil {
		return tokenResponse{}, fmt.Errorf("read token response: %w", err)
	}
	if len(body) > maxHTTPResponseBytes {
		return tokenResponse{}, errors.New("token response exceeds maximum size")
	}
	if resp.StatusCode != http.StatusOK {
		return tokenResponse{}, fmt.Errorf("token endpoint returned HTTP %d", resp.StatusCode)
	}

	var tok tokenResponse
	if err := json.Unmarshal(body, &tok); err != nil {
		return tokenResponse{}, fmt.Errorf("decode token response: %w", err)
	}
	return tok, nil
}

func (p *Provider) fetchUserInfo(ctx context.Context, endpoint, accessToken string) (map[string]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")

	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("userinfo returned HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPResponseBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxHTTPResponseBytes {
		return nil, errors.New("userinfo response exceeds maximum size")
	}

	var claims map[string]any
	if err := json.Unmarshal(body, &claims); err != nil {
		return nil, err
	}
	return claims, nil
}

func (p *Provider) validateIDTokenClaims(claims map[string]any, expectedIssuer, expectedNonce string) error {
	now := p.now()

	iss := claimString(claims, "iss")
	if iss == "" || iss != expectedIssuer {
		return fmt.Errorf("id_token iss mismatch: got %q, want %q", iss, expectedIssuer)
	}

	sub := claimString(claims, "sub")
	if strings.TrimSpace(sub) == "" {
		return errors.New("id_token missing sub claim")
	}

	// Validate aud (string or array of strings) + azp if multiple audiences
	audList := claimStringSlice(claims, "aud")
	if len(audList) == 0 {
		return errors.New("id_token missing aud claim")
	}
	audMatched := false
	for _, a := range audList {
		if a == p.cfg.ClientID {
			audMatched = true
			break
		}
	}
	if !audMatched {
		return errors.New("id_token aud does not include client_id")
	}
	if len(audList) > 1 {
		if azp := claimString(claims, "azp"); azp != p.cfg.ClientID {
			return errors.New("id_token azp does not match client_id")
		}
	}

	// Validate exp (required)
	expUnix, ok := claimInt64(claims, "exp")
	if !ok {
		return errors.New("id_token missing exp claim")
	}
	if now.After(time.Unix(expUnix, 0).Add(clockSkewLeeway)) {
		return errors.New("id_token has expired")
	}

	// Validate nbf (optional)
	if nbfUnix, hasNBF := claimInt64(claims, "nbf"); hasNBF {
		if now.Add(clockSkewLeeway).Before(time.Unix(nbfUnix, 0)) {
			return errors.New("id_token is not yet valid (nbf)")
		}
	}

	// Validate iat (optional sanity against far-future tokens)
	if iatUnix, hasIAT := claimInt64(claims, "iat"); hasIAT {
		if now.Add(clockSkewLeeway).Before(time.Unix(iatUnix, 0)) {
			return errors.New("id_token issued in the future (iat)")
		}
	}

	// Validate nonce (required) using constant-time comparison
	tokenNonce := claimString(claims, "nonce")
	if expectedNonce == "" || tokenNonce == "" || subtle.ConstantTimeCompare([]byte(tokenNonce), []byte(expectedNonce)) != 1 {
		return errors.New("id_token nonce mismatch")
	}

	return nil
}

func pkceS256Challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func supportsBasicAuth(methods []string) bool {
	// Per OIDC Core §9, client_secret_basic is the default if metadata omits the field.
	if len(methods) == 0 {
		return true
	}
	for _, m := range methods {
		if m == "client_secret_basic" {
			return true
		}
	}
	return false
}

func validateHTTPURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("must be an http or https URL with host")
	}
	return nil
}

func claimString(claims map[string]any, key string) string {
	v, ok := claims[key]
	if !ok || v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		return ""
	}
	return s
}

func claimBool(claims map[string]any, key string) (bool, bool) {
	v, ok := claims[key]
	if !ok || v == nil {
		return false, false
	}
	switch t := v.(type) {
	case bool:
		return t, true
	case string:
		lower := strings.ToLower(strings.TrimSpace(t))
		if lower == "true" {
			return true, true
		}
		if lower == "false" {
			return false, true
		}
	}
	return false, false
}

func claimInt64(claims map[string]any, key string) (int64, bool) {
	v, ok := claims[key]
	if !ok || v == nil {
		return 0, false
	}
	switch t := v.(type) {
	case float64:
		return int64(t), true
	case int64:
		return t, true
	case json.Number:
		n, err := t.Int64()
		return n, err == nil
	}
	return 0, false
}

func claimStringSlice(claims map[string]any, key string) []string {
	v, ok := claims[key]
	if !ok || v == nil {
		return nil
	}
	switch t := v.(type) {
	case string:
		if strings.TrimSpace(t) == "" {
			return nil
		}
		return []string{t}
	case []any:
		out := make([]string, 0, len(t))
		for _, item := range t {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				out = append(out, s)
			}
		}
		return out
	case []string:
		return t
	default:
		return nil
	}
}

func extractDisplayName(claims map[string]any) string {
	if name := strings.TrimSpace(claimString(claims, "name")); name != "" {
		return name
	}
	given := strings.TrimSpace(claimString(claims, "given_name"))
	family := strings.TrimSpace(claimString(claims, "family_name"))
	if combined := strings.TrimSpace(given + " " + family); combined != "" {
		return combined
	}
	if pref := strings.TrimSpace(claimString(claims, "preferred_username")); pref != "" {
		return pref
	}
	if nick := strings.TrimSpace(claimString(claims, "nickname")); nick != "" {
		return nick
	}
	return ""
}

func extractGroups(claims map[string]any, claimName string) ([]string, bool) {
	if _, exists := claims[claimName]; !exists {
		return nil, false
	}
	raw := claimStringSlice(claims, claimName)
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, g := range raw {
		trimmed := strings.TrimSpace(g)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out, true
}
