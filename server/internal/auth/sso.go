package auth

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/crypto"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
	"donezo-kanban/server/internal/sso"
)

const maxRedirectPathLength = 512

// SSOTransaction holds the secrets for a single in-flight OIDC authorization flow.
type SSOTransaction struct {
	State        string
	CookieToken  string
	Nonce        string
	CodeVerifier string
	RedirectTo   string
	ExpiresAt    time.Time
}

// ConsumedSSOState holds the verified parameters returned when consuming an OIDC callback state.
type ConsumedSSOState struct {
	Nonce        string
	CodeVerifier string
	RedirectTo   string
}

// SanitizeRedirectPath enforces that post-login redirect targets are strictly local relative paths.
// Prevents open redirects to external hosts, protocol-relative URLs (//evil.com), or control characters.
func SanitizeRedirectPath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxRedirectPathLength {
		return "/"
	}
	if !strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "/\\") {
		return "/"
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || r == '\\' {
			return "/"
		}
	}
	return trimmed
}

// CreateSSOState creates a short-lived, single-use, browser-cookie-bound OIDC transaction in PostgreSQL.
func (s *Service) CreateSSOState(ctx context.Context, rawRedirectTo string) (SSOTransaction, error) {
	state, stateHash, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return SSOTransaction{}, fmt.Errorf("generate sso state: %w", err)
	}
	cookieToken, cookieHash, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return SSOTransaction{}, fmt.Errorf("generate sso cookie token: %w", err)
	}
	nonce, _, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return SSOTransaction{}, fmt.Errorf("generate sso nonce: %w", err)
	}
	codeVerifier, _, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return SSOTransaction{}, fmt.Errorf("generate sso pkce verifier: %w", err)
	}

	redirectTo := SanitizeRedirectPath(rawRedirectTo)
	now := s.now()
	expiresAt := now.Add(SSOStateTTL)

	_, err = s.pool.Exec(ctx, `
		INSERT INTO sso_auth_states (state_hash, cookie_hash, nonce, code_verifier, redirect_to, expires_at, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, stateHash, cookieHash, nonce, codeVerifier, redirectTo, expiresAt, now)
	if err != nil {
		return SSOTransaction{}, fmt.Errorf("insert sso auth state: %w", err)
	}

	return SSOTransaction{
		State:        state,
		CookieToken:  cookieToken,
		Nonce:        nonce,
		CodeVerifier: codeVerifier,
		RedirectTo:   redirectTo,
		ExpiresAt:    expiresAt,
	}, nil
}

// ConsumeSSOState atomically deletes and validates a single-use OIDC state row,
// enforcing expiry and browser cookie binding (Login CSRF defense).
func (s *Service) ConsumeSSOState(ctx context.Context, rawState, rawCookie string) (ConsumedSSOState, error) {
	rawState = strings.TrimSpace(rawState)
	rawCookie = strings.TrimSpace(rawCookie)
	if rawState == "" || rawCookie == "" {
		return ConsumedSSOState{}, ErrInvalidSSOState
	}

	stateHash := crypto.HashToken(rawState)
	providedCookieHash := crypto.HashToken(rawCookie)

	var (
		storedCookieHash string
		consumed         ConsumedSSOState
	)
	err := s.pool.QueryRow(ctx, `
		DELETE FROM sso_auth_states
		WHERE state_hash = $1 AND expires_at > $2
		RETURNING cookie_hash, nonce, code_verifier, redirect_to
	`, stateHash, s.now()).Scan(
		&storedCookieHash, &consumed.Nonce, &consumed.CodeVerifier, &consumed.RedirectTo,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return ConsumedSSOState{}, ErrInvalidSSOState
	}
	if err != nil {
		return ConsumedSSOState{}, fmt.Errorf("consume sso auth state: %w", err)
	}

	if subtle.ConstantTimeCompare([]byte(providedCookieHash), []byte(storedCookieHash)) != 1 {
		return ConsumedSSOState{}, ErrInvalidSSOState
	}

	consumed.RedirectTo = SanitizeRedirectPath(consumed.RedirectTo)
	return consumed, nil
}

// LoginWithSSO resolves or provisions a local Donezo user from a cryptographically verified
// OIDC identity, enforces group/verification/linking policies, and issues a standard Donezo session.
func (s *Service) LoginWithSSO(ctx context.Context, identity sso.Identity, userAgent string) (AuthResult, error) {
	issuer := strings.TrimSpace(identity.Issuer)
	subject := strings.TrimSpace(identity.Subject)
	if issuer == "" || subject == "" {
		return AuthResult{}, ErrUnauthorized
	}

	// Ensure instance has been bootstrapped before admitting SSO logins.
	var initialized bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users LIMIT 1)`).Scan(&initialized); err != nil {
		return AuthResult{}, fmt.Errorf("check users existence: %w", err)
	}
	if !initialized {
		return AuthResult{}, ErrNotInitialized
	}

	// Enforce optional SSO_ALLOWED_GROUPS allowlist.
	if len(s.sso.AllowedGroups) > 0 && !hasAnyGroup(identity.Groups, s.sso.AllowedGroups) {
		return AuthResult{}, ErrSSOGroupForbidden
	}

	var desiredAdmin *bool
	if s.sso.AdminGroup != "" {
		v := hasAnyGroup(identity.Groups, []string{s.sso.AdminGroup})
		desiredAdmin = &v
	}

	now := s.now()
	var res AuthResult
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		var (
			user         model.User
			foundByIdent bool
		)

		// 1. Primary lookup by permanent (provider_issuer, subject) identity link.
		err := tx.QueryRow(ctx, `
			SELECT u.id, u.email, u.name, u.avatar_url,
			       (u.password_hash IS NOT NULL) AS has_password,
			       u.is_admin, u.is_deactivated,
			       u.password_changed_at, u.created_at, u.updated_at
			FROM user_identities ui
			JOIN users u ON u.id = ui.user_id
			WHERE ui.provider_issuer = $1 AND ui.subject = $2
			FOR UPDATE OF u
		`, issuer, subject).Scan(
			&user.ID, &user.Email, &user.Name, &user.AvatarURL,
			&user.HasPassword, &user.IsAdmin, &user.IsDeactivated,
			&user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
		)
		if err == nil {
			foundByIdent = true
			user.SSOLinked = true
			if user.IsDeactivated {
				return ErrUserDeactivated
			}
			var emailPtr *string
			if norm, normErr := NormalizeEmail(identity.Email); normErr == nil {
				emailPtr = &norm
			}
			if _, err := tx.Exec(ctx, `
				UPDATE user_identities
				SET email = COALESCE($1, email), updated_at = $2
				WHERE provider_issuer = $3 AND subject = $4
			`, emailPtr, now, issuer, subject); err != nil {
				return fmt.Errorf("update user identity: %w", err)
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("lookup user identity: %w", err)
		}

		if !foundByIdent {
			// 2. First time seeing (issuer, subject): require valid (and optionally verified) email.
			email, normErr := NormalizeEmail(identity.Email)
			if normErr != nil {
				return ErrInvalidEmail
			}
			if s.sso.RequireVerifiedEmail && !identity.EmailVerified {
				return ErrSSOEmailUnverified
			}

			// 2a. Check for an existing Donezo user with matching email.
			err = tx.QueryRow(ctx, `
				SELECT u.id, u.email, u.name, u.avatar_url,
				       (u.password_hash IS NOT NULL) AS has_password,
				       u.is_admin, u.is_deactivated,
				       u.password_changed_at, u.created_at, u.updated_at
				FROM users u
				WHERE lower(u.email) = $1
				FOR UPDATE
			`, email).Scan(
				&user.ID, &user.Email, &user.Name, &user.AvatarURL,
				&user.HasPassword, &user.IsAdmin, &user.IsDeactivated,
				&user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
			)
			if err == nil {
				if !s.sso.AutoLinkByEmail {
					return ErrSSOAccountLinkDisabled
				}
				if user.IsDeactivated {
					return ErrUserDeactivated
				}
				if _, err := tx.Exec(ctx, `
					INSERT INTO user_identities (user_id, provider_issuer, subject, email, created_at, updated_at)
					VALUES ($1, $2, $3, $4, $5, $5)
				`, user.ID, issuer, subject, email, now); err != nil {
					return fmt.Errorf("link sso identity to existing user: %w", err)
				}
				user.SSOLinked = true
			} else if errors.Is(err, pgx.ErrNoRows) {
				// 2b. No existing user: check for a matching pending invite, or allow JIT registration.
				inviteConsumed, err := consumeMatchingInviteTx(ctx, tx, email, now)
				if err != nil {
					return err
				}
				if !inviteConsumed && !s.sso.AutoRegister {
					return ErrSSOSignupDisabled
				}

				displayName := sanitizeSSOName(identity.Name, email)
				initialAdmin := desiredAdmin != nil && *desiredAdmin
				created, err := insertUserWithPreferences(ctx, tx, email, displayName, nil, initialAdmin)
				if err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `
					INSERT INTO user_identities (user_id, provider_issuer, subject, email, created_at, updated_at)
					VALUES ($1, $2, $3, $4, $5, $5)
				`, created.ID, issuer, subject, email, now); err != nil {
					return fmt.Errorf("insert sso identity for new user: %w", err)
				}
				created.SSOLinked = true
				user = created
			} else {
				return fmt.Errorf("lookup user by email for sso: %w", err)
			}
		}

		// 3. Optional SSO_ADMIN_GROUP synchronization (never demote the last active admin).
		if desiredAdmin != nil && user.IsAdmin != *desiredAdmin {
			allowChange := *desiredAdmin
			if !allowChange {
				var otherAdmins int64
				if err := tx.QueryRow(ctx, `
					SELECT COUNT(*)
					FROM users
					WHERE is_admin = true AND is_deactivated = false AND id <> $1
				`, user.ID).Scan(&otherAdmins); err != nil {
					return fmt.Errorf("count other active admins: %w", err)
				}
				allowChange = otherAdmins > 0
			}
			if allowChange {
				if err := tx.QueryRow(ctx, `
					UPDATE users
					SET is_admin = $1, updated_at = $2
					WHERE id = $3
					RETURNING is_admin, updated_at
				`, *desiredAdmin, now, user.ID).Scan(&user.IsAdmin, &user.UpdatedAt); err != nil {
					return fmt.Errorf("sync sso admin role: %w", err)
				}
			}
		}

		// 4. Issue standard opaque Donezo session marked auth_method='sso'.
		sessID, token, exp, err := s.insertSessionTx(ctx, tx, user.ID, userAgent, AuthMethodSSO)
		if err != nil {
			return err
		}
		res = AuthResult{
			User:         user,
			SessionID:    sessID,
			SessionToken: token,
			ExpiresAt:    exp,
		}
		return nil
	})
	if err != nil {
		return AuthResult{}, err
	}
	return res, nil
}

func consumeMatchingInviteTx(ctx context.Context, tx pgx.Tx, email string, now time.Time) (bool, error) {
	var tokenID uuid.UUID
	err := tx.QueryRow(ctx, `
		UPDATE auth_tokens
		SET consumed_at = $1
		WHERE id = (
			SELECT id
			FROM auth_tokens
			WHERE lower(email) = $2
			  AND type = $3
			  AND consumed_at IS NULL
			  AND expires_at > $1
			ORDER BY created_at ASC
			LIMIT 1
			FOR UPDATE SKIP LOCKED
		)
		RETURNING id
	`, now, email, model.AuthTokenInvite).Scan(&tokenID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("consume matching sso invite: %w", err)
	}
	return true, nil
}

func hasAnyGroup(userGroups, allowed []string) bool {
	if len(userGroups) == 0 || len(allowed) == 0 {
		return false
	}
	set := make(map[string]struct{}, len(userGroups))
	for _, g := range userGroups {
		if trimmed := strings.TrimSpace(g); trimmed != "" {
			set[trimmed] = struct{}{}
		}
	}
	for _, a := range allowed {
		if _, ok := set[strings.TrimSpace(a)]; ok {
			return true
		}
	}
	return false
}

func sanitizeSSOName(rawName, fallbackEmail string) string {
	trimmed := strings.TrimSpace(rawName)
	if trimmed == "" {
		if at := strings.IndexByte(fallbackEmail, '@'); at > 0 {
			trimmed = fallbackEmail[:at]
		} else {
			trimmed = fallbackEmail
		}
	}
	if utf8.RuneCountInString(trimmed) > maxNameLength {
		runes := []rune(trimmed)
		trimmed = string(runes[:maxNameLength])
	}
	if strings.TrimSpace(trimmed) == "" {
		return "User"
	}
	return trimmed
}
