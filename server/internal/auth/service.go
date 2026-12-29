package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/crypto"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/model"
)

const (
	SessionAbsoluteTTL     = 30 * 24 * time.Hour
	SessionIdleTTL         = 7 * 24 * time.Hour
	SessionTouchInterval   = 15 * time.Minute
	InviteTokenTTL         = 7 * 24 * time.Hour
	PasswordResetTokenTTL  = 1 * time.Hour
	SSOStateTTL            = 10 * time.Minute
	AuthMethodPassword     = "password"
	AuthMethodSSO          = "sso"
	bootstrapAdvisoryLock  = int64(789456123001)
	maxNameLength          = 120
	maxEmailLength         = 254
	maxLocaleLength        = 32
	maxUserAgentLength     = 512
	controlEventsChannel   = "control_events"
)

var (
	ErrAlreadyInitialized   = errors.New("instance already initialized")
	ErrInvalidCredentials   = errors.New("invalid email or password")
	ErrUnauthorized         = errors.New("unauthorized")
	ErrInvalidEmail         = errors.New("invalid email address")
	ErrInvalidName          = errors.New("invalid display name")
	ErrSignupDisabled       = errors.New("open signup is disabled")
	ErrInvalidToken         = errors.New("invalid or expired token")
	ErrEmailMismatch        = errors.New("email does not match invite")
	ErrEmailAlreadyExists   = errors.New("email already registered")
	ErrUserNotFound               = errors.New("user not found")
	ErrCannotDeactivateSelf       = errors.New("cannot deactivate your own account")
	ErrSessionNotFound            = errors.New("session not found")
	ErrCannotRevokeCurrentSession = errors.New("cannot revoke current session; use logout instead")
	ErrSamePassword               = errors.New("new password must be different from current password")
	ErrLocalLoginDisabled         = errors.New("local email/password authentication is disabled")
	ErrPasswordNotSet             = errors.New("account uses single sign-on and has no local password")
	ErrNotInitialized             = errors.New("instance has not been initialized yet")
	ErrInvalidSSOState            = errors.New("invalid or expired SSO state")
	ErrSSOEmailUnverified         = errors.New("SSO provider did not verify email address")
	ErrSSOAccountLinkDisabled     = errors.New("automatic SSO email linking is disabled")
	ErrSSOSignupDisabled          = errors.New("SSO auto-registration is disabled and no invite was found")
	ErrSSOGroupForbidden          = errors.New("user is not a member of an allowed SSO group")
	ErrUserDeactivated            = errors.New("account is deactivated")
)

// SessionPrincipal represents the authenticated user and active session from cookie validation.
type SessionPrincipal struct {
	SessionID  uuid.UUID
	AuthMethod string
	User       model.User
}

// SSOStatus advertises public SSO login metadata to the SPA without leaking secrets.
type SSOStatus struct {
	Enabled     bool   `json:"enabled"`
	DisplayName string `json:"displayName,omitempty"`
	LoginURL    string `json:"loginUrl,omitempty"`
}

// SSOOptions configures how auth.Service integrates with an external OIDC provider.
type SSOOptions struct {
	Enabled              bool
	DisplayName          string
	AutoRegister         bool
	AutoLinkByEmail      bool
	RequireVerifiedEmail bool
	DisableLocalLogin    bool
	AllowedGroups        []string
	AdminGroup           string
}

// AuthStatus summarizes instance initialization, SSO configuration, and current authentication state.
type AuthStatus struct {
	Initialized       bool        `json:"initialized"`
	AllowOpenSignup   bool        `json:"allowOpenSignup"`
	LocalLoginEnabled bool        `json:"localLoginEnabled"`
	SSO               SSOStatus   `json:"sso"`
	CurrentUser       *model.User `json:"currentUser,omitempty"`
}

// AuthResult bundles an authenticated user with a freshly issued opaque session cookie token.
type AuthResult struct {
	User         model.User
	SessionID    uuid.UUID
	SessionToken string
	ExpiresAt    time.Time
}

// IssuedToken bundles a single-use invite or password reset token for admin distribution.
type IssuedToken struct {
	Token     string    `json:"token"`
	URL       string    `json:"url"`
	Email     string    `json:"email"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// PreferencesPatch updates optional fields on user_preferences.
type PreferencesPatch struct {
	SubscribeToOwnCards     *bool   `json:"subscribeToOwnCards,omitempty"`
	SubscribeWhenCommenting *bool   `json:"subscribeWhenCommenting,omitempty"`
	Locale                  *string `json:"locale,omitempty"`
	ProjectsSortMode        *string `json:"projectsSortMode,omitempty"`
}

// Service implements authentication, session lifecycle, onboarding, and admin account management.
type Service struct {
	pool            *pgxpool.Pool
	appOrigin       string
	allowOpenSignup bool
	sso             SSOOptions
	now             func() time.Time
}

// NewService creates an auth Service backed by PostgreSQL.
func NewService(pool *pgxpool.Pool, appOrigin string, allowOpenSignup bool) *Service {
	return &Service{
		pool:            pool,
		appOrigin:       strings.TrimRight(appOrigin, "/"),
		allowOpenSignup: allowOpenSignup,
		now:             func() time.Time { return time.Now().UTC() },
	}
}

// WithSSOOptions configures OIDC SSO policy on the auth Service and returns the receiver.
func (s *Service) WithSSOOptions(opts SSOOptions) *Service {
	s.sso = opts
	return s
}

// NormalizeEmail trims whitespace, lowercases, and validates email syntax.
func NormalizeEmail(raw string) (string, error) {
	normalized := strings.ToLower(strings.TrimSpace(raw))
	if normalized == "" || len(normalized) > maxEmailLength {
		return "", ErrInvalidEmail
	}
	parsed, err := mail.ParseAddress(normalized)
	if err != nil || parsed.Address != normalized || !strings.Contains(normalized, "@") {
		return "", ErrInvalidEmail
	}
	return normalized, nil
}

// NormalizeName validates and trims a user display name.
func NormalizeName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" || len([]rune(name)) > maxNameLength {
		return "", ErrInvalidName
	}
	return name, nil
}

// Status reports whether the instance has been bootstrapped, SSO settings, and whether open signup is enabled.
func (s *Service) Status(ctx context.Context, currentUser *model.User) (AuthStatus, error) {
	var hasUser bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users LIMIT 1)`).Scan(&hasUser); err != nil {
		return AuthStatus{}, fmt.Errorf("check users existence: %w", err)
	}
	localEnabled := !hasUser || !s.sso.DisableLocalLogin
	ssoStatus := SSOStatus{Enabled: s.sso.Enabled}
	if s.sso.Enabled {
		display := strings.TrimSpace(s.sso.DisplayName)
		if display == "" {
			display = "SSO"
		}
		ssoStatus.DisplayName = display
		ssoStatus.LoginURL = "/api/auth/sso/login"
	}
	return AuthStatus{
		Initialized:       hasUser,
		AllowOpenSignup:   s.allowOpenSignup && localEnabled,
		LocalLoginEnabled: localEnabled,
		SSO:               ssoStatus,
		CurrentUser:       currentUser,
	}, nil
}

// BootstrapAdmin creates the initial instance administrator when zero users exist.
// Uses a PostgreSQL transactional advisory lock so concurrent first-run requests allow strictly one winner.
func (s *Service) BootstrapAdmin(ctx context.Context, rawEmail, rawName, password, userAgent string, issueSession bool) (AuthResult, error) {
	email, err := NormalizeEmail(rawEmail)
	if err != nil {
		return AuthResult{}, err
	}
	name, err := NormalizeName(rawName)
	if err != nil {
		return AuthResult{}, err
	}
	if err := crypto.ValidatePassword(password); err != nil {
		return AuthResult{}, err
	}

	// Fast pre-check before running expensive Argon2id hashing to prevent unauthenticated CPU/RAM DoS.
	var alreadyInitialized bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users LIMIT 1)`).Scan(&alreadyInitialized); err != nil {
		return AuthResult{}, fmt.Errorf("check users existence: %w", err)
	}
	if alreadyInitialized {
		return AuthResult{}, ErrAlreadyInitialized
	}

	passwordHash, err := crypto.HashPassword(password)
	if err != nil {
		return AuthResult{}, err
	}

	var res AuthResult
	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, bootstrapAdvisoryLock); err != nil {
			return fmt.Errorf("acquire bootstrap lock: %w", err)
		}

		var count int64
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
			return fmt.Errorf("count users: %w", err)
		}
		if count > 0 {
			return ErrAlreadyInitialized
		}

		user, err := insertUserWithPreferences(ctx, tx, email, name, &passwordHash, true)
		if err != nil {
			return err
		}
		res.User = user

		if issueSession {
			sessID, token, exp, err := s.insertSessionTx(ctx, tx, user.ID, userAgent, AuthMethodPassword)
			if err != nil {
				return err
			}
			res.SessionID = sessID
			res.SessionToken = token
			res.ExpiresAt = exp
		}
		return nil
	})
	if err != nil {
		return AuthResult{}, err
	}
	return res, nil
}

// Login authenticates an email/password pair using timing-safe Argon2id verification
// and issues a fresh opaque session token.
func (s *Service) Login(ctx context.Context, rawEmail, password, userAgent string) (AuthResult, error) {
	if disabled, err := s.isLocalLoginDisabled(ctx); err != nil {
		return AuthResult{}, err
	} else if disabled {
		return AuthResult{}, ErrLocalLoginDisabled
	}

	email, err := NormalizeEmail(rawEmail)
	if err != nil {
		crypto.DummyVerifyPassword(password)
		return AuthResult{}, ErrInvalidCredentials
	}

	var user model.User
	err = s.pool.QueryRow(ctx, `
		SELECT u.id, u.email, u.name, u.avatar_url, u.password_hash,
		       (u.password_hash IS NOT NULL) AS has_password,
		       EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS sso_linked,
		       u.is_admin, u.is_deactivated, u.password_changed_at, u.created_at, u.updated_at
		FROM users u
		WHERE lower(u.email) = $1
	`, email).Scan(
		&user.ID, &user.Email, &user.Name, &user.AvatarURL, &user.PasswordHash,
		&user.HasPassword, &user.SSOLinked,
		&user.IsAdmin, &user.IsDeactivated, &user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		crypto.DummyVerifyPassword(password)
		return AuthResult{}, ErrInvalidCredentials
	}
	if err != nil {
		return AuthResult{}, fmt.Errorf("lookup user by email: %w", err)
	}

	if user.PasswordHash == nil {
		crypto.DummyVerifyPassword(password)
		return AuthResult{}, ErrInvalidCredentials
	}

	ok, verifyErr := crypto.VerifyPassword(password, *user.PasswordHash)
	if verifyErr != nil || !ok || user.IsDeactivated {
		return AuthResult{}, ErrInvalidCredentials
	}

	var res AuthResult
	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		sessID, token, exp, err := s.insertSessionTx(ctx, tx, user.ID, userAgent, AuthMethodPassword)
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

// ValidateSession verifies an opaque cookie token against user_sessions, enforces absolute (30d)
// and idle (7d) timeouts plus active user status, and throttles last_seen_at writes to 15 minutes.
func (s *Service) ValidateSession(ctx context.Context, rawToken string) (SessionPrincipal, error) {
	if strings.TrimSpace(rawToken) == "" {
		return SessionPrincipal{}, ErrUnauthorized
	}

	tokenHash := crypto.HashToken(rawToken)
	now := s.now()

	var (
		sessionID  uuid.UUID
		authMethod string
		lastSeenAt time.Time
		expiresAt  time.Time
		revokedAt  *time.Time
		user       model.User
	)

	err := s.pool.QueryRow(ctx, `
		SELECT s.id, s.auth_method, s.last_seen_at, s.expires_at, s.revoked_at,
		       u.id, u.email, u.name, u.avatar_url,
		       (u.password_hash IS NOT NULL) AS has_password,
		       EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS sso_linked,
		       u.is_admin, u.is_deactivated,
		       u.password_changed_at, u.created_at, u.updated_at
		FROM user_sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1
	`, tokenHash).Scan(
		&sessionID, &authMethod, &lastSeenAt, &expiresAt, &revokedAt,
		&user.ID, &user.Email, &user.Name, &user.AvatarURL,
		&user.HasPassword, &user.SSOLinked,
		&user.IsAdmin, &user.IsDeactivated,
		&user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return SessionPrincipal{}, ErrUnauthorized
	}
	if err != nil {
		return SessionPrincipal{}, fmt.Errorf("validate session: %w", err)
	}

	if revokedAt != nil || user.IsDeactivated || !expiresAt.After(now) || now.Sub(lastSeenAt) > SessionIdleTTL {
		return SessionPrincipal{}, ErrUnauthorized
	}

	if now.Sub(lastSeenAt) >= SessionTouchInterval {
		_, _ = s.pool.Exec(ctx, `
			UPDATE user_sessions
			SET last_seen_at = $1
			WHERE id = $2 AND revoked_at IS NULL
		`, now, sessionID)
	}

	return SessionPrincipal{
		SessionID:  sessionID,
		AuthMethod: authMethod,
		User:       user,
	}, nil
}

// Logout revokes the active session and notifies control_events so live WebSockets close immediately.
func (s *Service) Logout(ctx context.Context, principal SessionPrincipal) error {
	now := s.now()
	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			UPDATE user_sessions
			SET revoked_at = $1
			WHERE id = $2 AND revoked_at IS NULL
		`, now, principal.SessionID); err != nil {
			return fmt.Errorf("revoke session: %w", err)
		}
		return notifySessionRevokedTx(ctx, tx, principal.User.ID, &principal.SessionID)
	})
}

// CreateInvite creates a 7-day single-use invite token for a target email address (admin only).
func (s *Service) CreateInvite(ctx context.Context, adminUserID uuid.UUID, rawEmail string) (IssuedToken, error) {
	email, err := NormalizeEmail(rawEmail)
	if err != nil {
		return IssuedToken{}, err
	}

	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE lower(email) = $1)`, email).Scan(&exists); err != nil {
		return IssuedToken{}, fmt.Errorf("check email existence: %w", err)
	}
	if exists {
		return IssuedToken{}, ErrEmailAlreadyExists
	}

	plaintext, tokenHash, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return IssuedToken{}, err
	}
	expiresAt := s.now().Add(InviteTokenTTL)

	_, err = s.pool.Exec(ctx, `
		INSERT INTO auth_tokens (token_hash, type, email, created_by_user_id, expires_at)
		VALUES ($1, $2, $3, $4, $5)
	`, tokenHash, model.AuthTokenInvite, email, adminUserID, expiresAt)
	if err != nil {
		return IssuedToken{}, fmt.Errorf("insert invite token: %w", err)
	}

	return IssuedToken{
		Token:     plaintext,
		URL:       fmt.Sprintf("%s/register?token=%s", s.appOrigin, plaintext),
		Email:     email,
		ExpiresAt: expiresAt,
	}, nil
}

// Register creates a user account via a single-use invite token (or open signup if enabled)
// and issues an initial authenticated session.
func (s *Service) Register(ctx context.Context, inviteToken, rawEmail, rawName, password, userAgent string) (AuthResult, error) {
	if disabled, err := s.isLocalLoginDisabled(ctx); err != nil {
		return AuthResult{}, err
	} else if disabled {
		return AuthResult{}, ErrLocalLoginDisabled
	}

	name, err := NormalizeName(rawName)
	if err != nil {
		return AuthResult{}, err
	}
	if err := crypto.ValidatePassword(password); err != nil {
		return AuthResult{}, err
	}

	inviteToken = strings.TrimSpace(inviteToken)
	var normalizedInputEmail string
	if strings.TrimSpace(rawEmail) != "" {
		normalizedInputEmail, err = NormalizeEmail(rawEmail)
		if err != nil {
			return AuthResult{}, err
		}
	}

	if inviteToken == "" && !s.allowOpenSignup {
		return AuthResult{}, ErrSignupDisabled
	}
	if inviteToken == "" && normalizedInputEmail == "" {
		return AuthResult{}, ErrInvalidEmail
	}

	// Cheap pre-validation before expensive Argon2id hashing so invalid/expired tokens
	// cannot be abused to exhaust CPU/RAM. Still atomically consumed inside the transaction.
	if inviteToken != "" {
		tokenHash := crypto.HashToken(inviteToken)
		var tokenEmail string
		err := s.pool.QueryRow(ctx, `
			SELECT email
			FROM auth_tokens
			WHERE token_hash = $1
			  AND type = $2
			  AND consumed_at IS NULL
			  AND expires_at > $3
		`, tokenHash, model.AuthTokenInvite, s.now()).Scan(&tokenEmail)
		if errors.Is(err, pgx.ErrNoRows) {
			return AuthResult{}, ErrInvalidToken
		}
		if err != nil {
			return AuthResult{}, fmt.Errorf("precheck invite token: %w", err)
		}
		if normalizedInputEmail != "" && normalizedInputEmail != strings.ToLower(tokenEmail) {
			return AuthResult{}, ErrEmailMismatch
		}
	}

	passwordHash, err := crypto.HashPassword(password)
	if err != nil {
		return AuthResult{}, err
	}

	var res AuthResult
	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		targetEmail := normalizedInputEmail

		if inviteToken != "" {
			tokenHash := crypto.HashToken(inviteToken)
			var (
				tokenID    uuid.UUID
				tokenEmail string
				tokenUser  *uuid.UUID
			)
			err := tx.QueryRow(ctx, `
				UPDATE auth_tokens
				SET consumed_at = $1
				WHERE token_hash = $2
				  AND type = $3
				  AND consumed_at IS NULL
				  AND expires_at > $1
				RETURNING id, email, user_id
			`, s.now(), tokenHash, model.AuthTokenInvite).Scan(&tokenID, &tokenEmail, &tokenUser)
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrInvalidToken
			}
			if err != nil {
				return fmt.Errorf("consume invite token: %w", err)
			}

			if normalizedInputEmail != "" && normalizedInputEmail != strings.ToLower(tokenEmail) {
				return ErrEmailMismatch
			}
			targetEmail = strings.ToLower(tokenEmail)
		}

		user, err := insertUserWithPreferences(ctx, tx, targetEmail, name, &passwordHash, false)
		if err != nil {
			return err
		}

		sessID, token, exp, err := s.insertSessionTx(ctx, tx, user.ID, userAgent, AuthMethodPassword)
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

// CreatePasswordResetLink generates a 1-hour single-use password reset link for targetUserID (admin only).
func (s *Service) CreatePasswordResetLink(ctx context.Context, adminUserID, targetUserID uuid.UUID) (IssuedToken, error) {
	var (
		email       string
		hasPassword bool
	)
	err := s.pool.QueryRow(ctx, `
		SELECT email, (password_hash IS NOT NULL)
		FROM users
		WHERE id = $1
	`, targetUserID).Scan(&email, &hasPassword)
	if errors.Is(err, pgx.ErrNoRows) {
		return IssuedToken{}, ErrUserNotFound
	}
	if err != nil {
		return IssuedToken{}, fmt.Errorf("lookup target user: %w", err)
	}
	if !hasPassword {
		return IssuedToken{}, ErrPasswordNotSet
	}

	plaintext, tokenHash, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return IssuedToken{}, err
	}
	expiresAt := s.now().Add(PasswordResetTokenTTL)

	_, err = s.pool.Exec(ctx, `
		INSERT INTO auth_tokens (token_hash, type, email, user_id, created_by_user_id, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, tokenHash, model.AuthTokenPasswordReset, email, targetUserID, adminUserID, expiresAt)
	if err != nil {
		return IssuedToken{}, fmt.Errorf("insert password reset token: %w", err)
	}

	return IssuedToken{
		Token:     plaintext,
		URL:       fmt.Sprintf("%s/reset-password?token=%s", s.appOrigin, plaintext),
		Email:     email,
		ExpiresAt: expiresAt,
	}, nil
}

// ConfirmPasswordReset atomically consumes a single-use password_reset token, updates the user's password,
// and revokes all existing sessions for that user.
func (s *Service) ConfirmPasswordReset(ctx context.Context, rawToken, newPassword string) error {
	if disabled, err := s.isLocalLoginDisabled(ctx); err != nil {
		return err
	} else if disabled {
		return ErrLocalLoginDisabled
	}

	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return ErrInvalidToken
	}
	if err := crypto.ValidatePassword(newPassword); err != nil {
		return err
	}

	tokenHash := crypto.HashToken(rawToken)
	now := s.now()

	// Pre-validate reset token existence before running expensive Argon2id hashing.
	var tokenValid bool
	if err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM auth_tokens t
			JOIN users u ON u.id = t.user_id
			WHERE t.token_hash = $1
			  AND t.type = $2
			  AND t.consumed_at IS NULL
			  AND t.expires_at > $3
			  AND u.is_deactivated = false
		)
	`, tokenHash, model.AuthTokenPasswordReset, now).Scan(&tokenValid); err != nil {
		return fmt.Errorf("precheck password reset token: %w", err)
	}
	if !tokenValid {
		return ErrInvalidToken
	}

	passwordHash, err := crypto.HashPassword(newPassword)
	if err != nil {
		return err
	}

	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		var (
			tokenID uuid.UUID
			email   string
			userID  *uuid.UUID
		)
		err := tx.QueryRow(ctx, `
			UPDATE auth_tokens
			SET consumed_at = $1
			WHERE token_hash = $2
			  AND type = $3
			  AND consumed_at IS NULL
			  AND expires_at > $1
			RETURNING id, email, user_id
		`, now, tokenHash, model.AuthTokenPasswordReset).Scan(&tokenID, &email, &userID)
		if errors.Is(err, pgx.ErrNoRows) || userID == nil {
			return ErrInvalidToken
		}
		if err != nil {
			return fmt.Errorf("consume password reset token: %w", err)
		}

		tag, err := tx.Exec(ctx, `
			UPDATE users
			SET password_hash = $1, password_changed_at = $2, updated_at = $2
			WHERE id = $3 AND is_deactivated = false
		`, passwordHash, now, *userID)
		if err != nil {
			return fmt.Errorf("update user password: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrInvalidToken
		}

		if _, err := tx.Exec(ctx, `
			UPDATE user_sessions
			SET revoked_at = $1
			WHERE user_id = $2 AND revoked_at IS NULL
		`, now, *userID); err != nil {
			return fmt.Errorf("revoke user sessions: %w", err)
		}

		return notifySessionRevokedTx(ctx, tx, *userID, nil)
	})
}

// SetUserDeactivated toggles users.is_deactivated (admin only). When deactivating,
// all active sessions are immediately revoked and control_events is notified.
func (s *Service) SetUserDeactivated(ctx context.Context, adminUserID, targetUserID uuid.UUID, deactivated bool) (model.User, error) {
	if deactivated && adminUserID == targetUserID {
		return model.User{}, ErrCannotDeactivateSelf
	}

	now := s.now()
	var user model.User
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE users u
			SET is_deactivated = $1, updated_at = $2
			WHERE u.id = $3
			RETURNING u.id, u.email, u.name, u.avatar_url,
			          (u.password_hash IS NOT NULL) AS has_password,
			          EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS sso_linked,
			          u.is_admin, u.is_deactivated,
			          u.password_changed_at, u.created_at, u.updated_at
		`, deactivated, now, targetUserID).Scan(
			&user.ID, &user.Email, &user.Name, &user.AvatarURL,
			&user.HasPassword, &user.SSOLinked,
			&user.IsAdmin, &user.IsDeactivated, &user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUserNotFound
		}
		if err != nil {
			return fmt.Errorf("update user deactivation: %w", err)
		}

		if deactivated {
			if _, err := tx.Exec(ctx, `
				UPDATE user_sessions
				SET revoked_at = $1
				WHERE user_id = $2 AND revoked_at IS NULL
			`, now, targetUserID); err != nil {
				return fmt.Errorf("revoke deactivated user sessions: %w", err)
			}
			if err := notifySessionRevokedTx(ctx, tx, targetUserID, nil); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return model.User{}, err
	}
	return user, nil
}

// ListUsers returns all users ordered by creation time (admin only).
func (s *Service) ListUsers(ctx context.Context) ([]model.User, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT u.id, u.email, u.name, u.avatar_url,
		       (u.password_hash IS NOT NULL) AS has_password,
		       EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS sso_linked,
		       u.is_admin, u.is_deactivated,
		       u.password_changed_at, u.created_at, u.updated_at
		FROM users u
		ORDER BY u.created_at ASC
	`)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	defer rows.Close()

	users := make([]model.User, 0)
	for rows.Next() {
		var u model.User
		if err := rows.Scan(
			&u.ID, &u.Email, &u.Name, &u.AvatarURL,
			&u.HasPassword, &u.SSOLinked,
			&u.IsAdmin, &u.IsDeactivated, &u.PasswordChangedAt, &u.CreatedAt, &u.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan user: %w", err)
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

// GetUserPreferences fetches or initializes a user's preferences row.
func (s *Service) GetUserPreferences(ctx context.Context, userID uuid.UUID) (model.UserPreferences, error) {
	var prefs model.UserPreferences
	err := s.pool.QueryRow(ctx, `
		INSERT INTO user_preferences (user_id)
		VALUES ($1)
		ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
		RETURNING user_id, subscribe_to_own_cards, subscribe_when_commenting, locale, projects_sort_mode, updated_at
	`, userID).Scan(
		&prefs.UserID, &prefs.SubscribeToOwnCards, &prefs.SubscribeWhenCommenting, &prefs.Locale, &prefs.ProjectsSortMode, &prefs.UpdatedAt,
	)
	if err != nil {
		return model.UserPreferences{}, fmt.Errorf("get user preferences: %w", err)
	}
	return prefs, nil
}

// UpdateUserPreferences applies a partial update to user_preferences.
func (s *Service) UpdateUserPreferences(ctx context.Context, userID uuid.UUID, patch PreferencesPatch) (model.UserPreferences, error) {
	current, err := s.GetUserPreferences(ctx, userID)
	if err != nil {
		return model.UserPreferences{}, err
	}

	if patch.SubscribeToOwnCards != nil {
		current.SubscribeToOwnCards = *patch.SubscribeToOwnCards
	}
	if patch.SubscribeWhenCommenting != nil {
		current.SubscribeWhenCommenting = *patch.SubscribeWhenCommenting
	}
	if patch.Locale != nil {
		locale := strings.TrimSpace(*patch.Locale)
		if locale == "" || len(locale) > maxLocaleLength {
			return model.UserPreferences{}, errors.New("invalid locale")
		}
		current.Locale = locale
	}
	if patch.ProjectsSortMode != nil {
		mode := strings.TrimSpace(*patch.ProjectsSortMode)
		switch mode {
		case "custom", "updated", "name":
			current.ProjectsSortMode = mode
		default:
			return model.UserPreferences{}, errors.New("invalid projectsSortMode")
		}
	}

	now := s.now()
	err = s.pool.QueryRow(ctx, `
		UPDATE user_preferences
		SET subscribe_to_own_cards = $1,
		    subscribe_when_commenting = $2,
		    locale = $3,
		    projects_sort_mode = $4,
		    updated_at = $5
		WHERE user_id = $6
		RETURNING user_id, subscribe_to_own_cards, subscribe_when_commenting, locale, projects_sort_mode, updated_at
	`, current.SubscribeToOwnCards, current.SubscribeWhenCommenting, current.Locale, current.ProjectsSortMode, now, userID).Scan(
		&current.UserID, &current.SubscribeToOwnCards, &current.SubscribeWhenCommenting, &current.Locale, &current.ProjectsSortMode, &current.UpdatedAt,
	)
	if err != nil {
		return model.UserPreferences{}, fmt.Errorf("update user preferences: %w", err)
	}
	return current, nil
}

// UpdateMyProfile updates the authenticated user's own display name.
func (s *Service) UpdateMyProfile(ctx context.Context, userID uuid.UUID, rawName string) (model.User, error) {
	name, err := NormalizeName(rawName)
	if err != nil {
		return model.User{}, err
	}
	now := s.now()
	var user model.User
	err = s.pool.QueryRow(ctx, `
		UPDATE users u
		SET name = $1, updated_at = $2
		WHERE u.id = $3 AND u.is_deactivated = false
		RETURNING u.id, u.email, u.name, u.avatar_url,
		          (u.password_hash IS NOT NULL) AS has_password,
		          EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS sso_linked,
		          u.is_admin, u.is_deactivated,
		          u.password_changed_at, u.created_at, u.updated_at
	`, name, now, userID).Scan(
		&user.ID, &user.Email, &user.Name, &user.AvatarURL,
		&user.HasPassword, &user.SSOLinked,
		&user.IsAdmin, &user.IsDeactivated, &user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.User{}, ErrUserNotFound
	}
	if err != nil {
		return model.User{}, fmt.Errorf("update user profile: %w", err)
	}
	return user, nil
}

// ChangeMyPassword verifies currentPassword, hashes newPassword with Argon2id,
// rotates the current session's opaque cookie token in place (keeping the current
// tab's WebSocket connected), and immediately revokes + WS-evicts all other sessions.
func (s *Service) ChangeMyPassword(ctx context.Context, principal SessionPrincipal, currentPassword, newPassword, userAgent string) (AuthResult, int64, error) {
	if disabled, err := s.isLocalLoginDisabled(ctx); err != nil {
		return AuthResult{}, 0, err
	} else if disabled {
		return AuthResult{}, 0, ErrLocalLoginDisabled
	}

	if err := crypto.ValidatePassword(newPassword); err != nil {
		return AuthResult{}, 0, err
	}
	if currentPassword == "" {
		return AuthResult{}, 0, ErrInvalidCredentials
	}
	if currentPassword == newPassword {
		return AuthResult{}, 0, ErrSamePassword
	}

	var storedHash *string
	var isDeactivated bool
	err := s.pool.QueryRow(ctx, `
		SELECT password_hash, is_deactivated
		FROM users
		WHERE id = $1
	`, principal.User.ID).Scan(&storedHash, &isDeactivated)
	if errors.Is(err, pgx.ErrNoRows) || isDeactivated {
		return AuthResult{}, 0, ErrUnauthorized
	}
	if err != nil {
		return AuthResult{}, 0, fmt.Errorf("lookup password hash: %w", err)
	}
	if storedHash == nil {
		return AuthResult{}, 0, ErrPasswordNotSet
	}

	ok, verifyErr := crypto.VerifyPassword(currentPassword, *storedHash)
	if verifyErr != nil || !ok {
		return AuthResult{}, 0, ErrInvalidCredentials
	}

	newHash, err := crypto.HashPassword(newPassword)
	if err != nil {
		return AuthResult{}, 0, err
	}

	newToken, newTokenHash, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return AuthResult{}, 0, err
	}

	now := s.now()
	newExpiresAt := now.Add(SessionAbsoluteTTL)
	var ua *string
	if trimmedUA := strings.TrimSpace(userAgent); trimmedUA != "" {
		if len(trimmedUA) > maxUserAgentLength {
			trimmedUA = trimmedUA[:maxUserAgentLength]
		}
		ua = &trimmedUA
	}

	var (
		res          AuthResult
		revokedCount int64
	)
	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		var user model.User
		if err := tx.QueryRow(ctx, `
			UPDATE users u
			SET password_hash = $1, password_changed_at = $2, updated_at = $2
			WHERE u.id = $3 AND u.is_deactivated = false
			RETURNING u.id, u.email, u.name, u.avatar_url,
			          (u.password_hash IS NOT NULL) AS has_password,
			          EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = u.id) AS sso_linked,
			          u.is_admin, u.is_deactivated,
			          u.password_changed_at, u.created_at, u.updated_at
		`, newHash, now, principal.User.ID).Scan(
			&user.ID, &user.Email, &user.Name, &user.AvatarURL,
			&user.HasPassword, &user.SSOLinked,
			&user.IsAdmin, &user.IsDeactivated, &user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
		); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrUnauthorized
			}
			return fmt.Errorf("update password: %w", err)
		}

		// Rotate current session token in place so this browser stays signed in and WS stays live.
		rotateTag, err := tx.Exec(ctx, `
			UPDATE user_sessions
			SET token_hash = $1,
			    user_agent = COALESCE($2, user_agent),
			    last_seen_at = $3,
			    expires_at = $4
			WHERE id = $5 AND user_id = $6 AND revoked_at IS NULL
		`, newTokenHash, ua, now, newExpiresAt, principal.SessionID, principal.User.ID)
		if err != nil {
			return fmt.Errorf("rotate current session: %w", err)
		}
		if rotateTag.RowsAffected() == 0 {
			return ErrUnauthorized
		}

		revokeTag, err := tx.Exec(ctx, `
			UPDATE user_sessions
			SET revoked_at = $1
			WHERE user_id = $2 AND id <> $3 AND revoked_at IS NULL
		`, now, principal.User.ID, principal.SessionID)
		if err != nil {
			return fmt.Errorf("revoke other sessions: %w", err)
		}
		revokedCount = revokeTag.RowsAffected()

		if err := notifyOtherSessionsRevokedTx(ctx, tx, principal.User.ID, principal.SessionID); err != nil {
			return err
		}

		res = AuthResult{
			User:         user,
			SessionID:    principal.SessionID,
			SessionToken: newToken,
			ExpiresAt:    newExpiresAt,
		}
		return nil
	})
	if err != nil {
		return AuthResult{}, 0, err
	}
	return res, revokedCount, nil
}

// ListUserSessions returns all currently active (non-revoked, non-expired, within idle TTL)
// sessions for principal.User.ID, with the current session first.
func (s *Service) ListUserSessions(ctx context.Context, principal SessionPrincipal) ([]model.UserSessionSummary, error) {
	now := s.now()
	idleCutoff := now.Add(-SessionIdleTTL)

	rows, err := s.pool.Query(ctx, `
		SELECT id, user_agent, created_at, last_seen_at, expires_at
		FROM user_sessions
		WHERE user_id = $1
		  AND revoked_at IS NULL
		  AND expires_at > $2
		  AND last_seen_at >= $3
		ORDER BY (id = $4) DESC, last_seen_at DESC, created_at DESC
	`, principal.User.ID, now, idleCutoff, principal.SessionID)
	if err != nil {
		return nil, fmt.Errorf("list user sessions: %w", err)
	}
	defer rows.Close()

	sessions := make([]model.UserSessionSummary, 0)
	for rows.Next() {
		var sess model.UserSessionSummary
		if err := rows.Scan(&sess.ID, &sess.UserAgent, &sess.CreatedAt, &sess.LastSeenAt, &sess.ExpiresAt); err != nil {
			return nil, fmt.Errorf("scan user session: %w", err)
		}
		sess.IsCurrent = sess.ID == principal.SessionID
		sessions = append(sessions, sess)
	}
	return sessions, rows.Err()
}

// RevokeUserSession revokes a single other session owned by principal.User.ID
// and immediately notifies control_events to evict its live WebSockets.
func (s *Service) RevokeUserSession(ctx context.Context, principal SessionPrincipal, targetSessionID uuid.UUID) error {
	if targetSessionID == principal.SessionID {
		return ErrCannotRevokeCurrentSession
	}

	now := s.now()
	return db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE user_sessions
			SET revoked_at = $1
			WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL
		`, now, targetSessionID, principal.User.ID)
		if err != nil {
			return fmt.Errorf("revoke target session: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrSessionNotFound
		}
		return notifySessionRevokedTx(ctx, tx, principal.User.ID, &targetSessionID)
	})
}

// RevokeOtherUserSessions revokes all active sessions owned by principal.User.ID
// except principal.SessionID, immediately evicting their live WebSockets.
func (s *Service) RevokeOtherUserSessions(ctx context.Context, principal SessionPrincipal) (int64, error) {
	now := s.now()
	var revoked int64
	err := db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE user_sessions
			SET revoked_at = $1
			WHERE user_id = $2 AND id <> $3 AND revoked_at IS NULL
		`, now, principal.User.ID, principal.SessionID)
		if err != nil {
			return fmt.Errorf("revoke other sessions: %w", err)
		}
		revoked = tag.RowsAffected()
		return notifyOtherSessionsRevokedTx(ctx, tx, principal.User.ID, principal.SessionID)
	})
	return revoked, err
}

func (s *Service) isLocalLoginDisabled(ctx context.Context) (bool, error) {
	if !s.sso.DisableLocalLogin {
		return false, nil
	}
	var hasUser bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users LIMIT 1)`).Scan(&hasUser); err != nil {
		return false, fmt.Errorf("check users existence: %w", err)
	}
	return hasUser, nil
}

func (s *Service) insertSessionTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID, userAgent, authMethod string) (uuid.UUID, string, time.Time, error) {
	plaintext, tokenHash, err := crypto.GenerateOpaqueToken()
	if err != nil {
		return uuid.Nil, "", time.Time{}, err
	}
	now := s.now()
	expiresAt := now.Add(SessionAbsoluteTTL)
	if authMethod != AuthMethodSSO {
		authMethod = AuthMethodPassword
	}

	var ua *string
	trimmedUA := strings.TrimSpace(userAgent)
	if trimmedUA != "" {
		if len(trimmedUA) > maxUserAgentLength {
			trimmedUA = trimmedUA[:maxUserAgentLength]
		}
		ua = &trimmedUA
	}

	var sessionID uuid.UUID
	err = tx.QueryRow(ctx, `
		INSERT INTO user_sessions (user_id, token_hash, user_agent, auth_method, last_seen_at, expires_at, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $5)
		RETURNING id
	`, userID, tokenHash, ua, authMethod, now, expiresAt).Scan(&sessionID)
	if err != nil {
		return uuid.Nil, "", time.Time{}, fmt.Errorf("insert user session: %w", err)
	}

	return sessionID, plaintext, expiresAt, nil
}

func insertUserWithPreferences(ctx context.Context, tx pgx.Tx, email, name string, passwordHash *string, isAdmin bool) (model.User, error) {
	var user model.User
	err := tx.QueryRow(ctx, `
		INSERT INTO users (email, name, password_hash, is_admin)
		VALUES ($1, $2, $3, $4)
		RETURNING id, email, name, avatar_url, (password_hash IS NOT NULL), is_admin, is_deactivated,
		          password_changed_at, created_at, updated_at
	`, email, name, passwordHash, isAdmin).Scan(
		&user.ID, &user.Email, &user.Name, &user.AvatarURL, &user.HasPassword, &user.IsAdmin,
		&user.IsDeactivated, &user.PasswordChangedAt, &user.CreatedAt, &user.UpdatedAt,
	)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return model.User{}, ErrEmailAlreadyExists
		}
		return model.User{}, fmt.Errorf("insert user: %w", err)
	}

	if _, err := tx.Exec(ctx, `INSERT INTO user_preferences (user_id) VALUES ($1)`, user.ID); err != nil {
		return model.User{}, fmt.Errorf("insert default user preferences: %w", err)
	}
	return user, nil
}

func notifySessionRevokedTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID, sessionID *uuid.UUID) error {
	payload := map[string]any{
		"type":   "SESSION_REVOKED",
		"userId": userID.String(),
	}
	if sessionID != nil {
		payload["sessionId"] = sessionID.String()
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal SESSION_REVOKED payload: %w", err)
	}
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, controlEventsChannel, string(raw)); err != nil {
		return fmt.Errorf("pg_notify control_events: %w", err)
	}
	return nil
}

func notifyOtherSessionsRevokedTx(ctx context.Context, tx pgx.Tx, userID, keepSessionID uuid.UUID) error {
	raw, err := json.Marshal(map[string]any{
		"type":            "SESSION_REVOKED",
		"userId":          userID.String(),
		"exceptSessionId": keepSessionID.String(),
	})
	if err != nil {
		return fmt.Errorf("marshal SESSION_REVOKED except payload: %w", err)
	}
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, controlEventsChannel, string(raw)); err != nil {
		return fmt.Errorf("pg_notify control_events: %w", err)
	}
	return nil
}
