package api

import (
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"

	"github.com/google/uuid"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/crypto"
	"donezo-kanban/server/internal/sso"
	"donezo-kanban/server/internal/version"
)

type authHandlers struct {
	authSvc           *auth.Service
	ssoProvider       *sso.Provider
	logger            *slog.Logger
	secureCookies     bool
	trustProxy        bool
	trustedProxyCIDRs []netip.Prefix
	authIPLimiter     *TokenBucketLimiter
	ssoIPLimiter      *TokenBucketLimiter
	authEmailLimit    *TokenBucketLimiter
}

func (h *authHandlers) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	if principal, ok := auth.PrincipalFromContext(r.Context()); ok {
		u := principal.User
		status, err := h.authSvc.Status(r.Context(), &u)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to load auth status")
			return
		}
		WriteJSON(w, http.StatusOK, status)
		return
	}

	status, err := h.authSvc.Status(r.Context(), nil)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to load auth status")
		return
	}
	WriteJSON(w, http.StatusOK, status)
}

func (h *authHandlers) handleSetup(w http.ResponseWriter, r *http.Request) {
	if !h.allowIP(w, r) {
		return
	}

	var req struct {
		Email    string `json:"email"`
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	res, err := h.authSvc.BootstrapAdmin(r.Context(), req.Email, req.Name, req.Password, r.UserAgent(), true)
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}

	auth.SetSessionCookie(w, res.SessionToken, res.ExpiresAt, h.secureCookies)
	WriteJSON(w, http.StatusCreated, map[string]any{"user": res.User})
}

func (h *authHandlers) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !h.allowIP(w, r) {
		return
	}

	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	if norm := strings.ToLower(strings.TrimSpace(req.Email)); norm != "" {
		if !h.authEmailLimit.Allow("login:" + norm) {
			WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many authentication attempts, please try again later")
			return
		}
	}

	res, err := h.authSvc.Login(r.Context(), req.Email, req.Password, r.UserAgent())
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}

	auth.SetSessionCookie(w, res.SessionToken, res.ExpiresAt, h.secureCookies)
	WriteJSON(w, http.StatusOK, map[string]any{"user": res.User})
}

func (h *authHandlers) handleLogout(w http.ResponseWriter, r *http.Request) {
	principal, hasPrincipal := auth.PrincipalFromContext(r.Context())
	if hasPrincipal {
		if err := h.authSvc.Logout(r.Context(), principal); err != nil {
			WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to revoke session")
			return
		}
	}
	auth.ClearSessionCookie(w, h.secureCookies)

	resp := map[string]any{"ok": true}
	if hasPrincipal && principal.AuthMethod == auth.AuthMethodSSO && h.ssoProvider != nil {
		if logoutURL, ok := h.ssoProvider.EndSessionURL(r.Context()); ok {
			resp["logoutRedirectUrl"] = logoutURL
		}
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *authHandlers) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !h.allowIP(w, r) {
		return
	}

	var req struct {
		Token    string `json:"token"`
		Email    string `json:"email"`
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	if norm := strings.ToLower(strings.TrimSpace(req.Email)); norm != "" {
		if !h.authEmailLimit.Allow("register:" + norm) {
			WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many registration attempts, please try again later")
			return
		}
	}

	res, err := h.authSvc.Register(r.Context(), req.Token, req.Email, req.Name, req.Password, r.UserAgent())
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}

	auth.SetSessionCookie(w, res.SessionToken, res.ExpiresAt, h.secureCookies)
	WriteJSON(w, http.StatusCreated, map[string]any{"user": res.User})
}

func (h *authHandlers) handleConfirmPasswordReset(w http.ResponseWriter, r *http.Request) {
	if !h.allowIP(w, r) {
		return
	}

	var req struct {
		Token       string `json:"token"`
		NewPassword string `json:"newPassword"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	if err := h.authSvc.ConfirmPasswordReset(r.Context(), req.Token, req.NewPassword); err != nil {
		h.writeAuthServiceError(w, err)
		return
	}

	auth.ClearSessionCookie(w, h.secureCookies)
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *authHandlers) handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	var req struct {
		Email string `json:"email"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	issued, err := h.authSvc.CreateInvite(r.Context(), principal.User.ID, req.Email)
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}
	WriteJSON(w, http.StatusCreated, issued)
}

func (h *authHandlers) handleCreatePasswordResetLink(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	targetUserID, err := uuid.Parse(r.PathValue("userId"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "INVALID_USER_ID", "Invalid user ID")
		return
	}

	issued, err := h.authSvc.CreatePasswordResetLink(r.Context(), principal.User.ID, targetUserID)
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}
	WriteJSON(w, http.StatusCreated, issued)
}

func (h *authHandlers) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	targetUserID, err := uuid.Parse(r.PathValue("userId"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "INVALID_USER_ID", "Invalid user ID")
		return
	}

	var req struct {
		IsDeactivated *bool `json:"isDeactivated"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}
	if req.IsDeactivated == nil {
		WriteError(w, http.StatusBadRequest, "INVALID_REQUEST", "isDeactivated is required")
		return
	}

	user, err := h.authSvc.SetUserDeactivated(r.Context(), principal.User.ID, targetUserID, *req.IsDeactivated)
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (h *authHandlers) handleListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := h.authSvc.ListUsers(r.Context())
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to list users")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (h *authHandlers) handleGetMe(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	prefs, err := h.authSvc.GetUserPreferences(r.Context(), principal.User.ID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to load user preferences")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{
		"user":        principal.User,
		"preferences": prefs,
		"version":     version.Current(),
	})
}

func (h *authHandlers) handleUpdateMyPreferences(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	var patch auth.PreferencesPatch
	if !DecodeJSON(w, r, &patch) {
		return
	}
	prefs, err := h.authSvc.UpdateUserPreferences(r.Context(), principal.User.ID, patch)
	if err != nil {
		WriteError(w, http.StatusBadRequest, "INVALID_PREFERENCES", err.Error())
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"preferences": prefs})
}

func (h *authHandlers) handleUpdateMe(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	var req struct {
		Name string `json:"name"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}
	user, err := h.authSvc.UpdateMyProfile(r.Context(), principal.User.ID, req.Name)
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (h *authHandlers) handleChangeMyPassword(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	if !h.authEmailLimit.Allow("pwchange:" + principal.User.ID.String()) {
		WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many password change attempts, please try again later")
		return
	}

	var req struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !DecodeJSON(w, r, &req) {
		return
	}

	res, revokedCount, err := h.authSvc.ChangeMyPassword(r.Context(), principal, req.CurrentPassword, req.NewPassword, r.UserAgent())
	if err != nil {
		h.writeAuthServiceError(w, err)
		return
	}

	auth.SetSessionCookie(w, res.SessionToken, res.ExpiresAt, h.secureCookies)
	WriteJSON(w, http.StatusOK, map[string]any{
		"user":                 res.User,
		"revokedOtherSessions": revokedCount,
	})
}

func (h *authHandlers) handleListMySessions(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	sessions, err := h.authSvc.ListUserSessions(r.Context(), principal)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to list active sessions")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (h *authHandlers) handleRevokeMySession(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	sessionID, err := uuid.Parse(r.PathValue("sessionId"))
	if err != nil {
		WriteError(w, http.StatusBadRequest, "INVALID_SESSION_ID", "Invalid session ID")
		return
	}
	if err := h.authSvc.RevokeUserSession(r.Context(), principal, sessionID); err != nil {
		h.writeAuthServiceError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *authHandlers) handleRevokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	principal, _ := auth.PrincipalFromContext(r.Context())
	revokedCount, err := h.authSvc.RevokeOtherUserSessions(r.Context(), principal)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Failed to revoke other sessions")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"revokedCount": revokedCount})
}

func (h *authHandlers) allowIP(w http.ResponseWriter, r *http.Request) bool {
	ip := ClientIP(r, h.trustProxy, h.trustedProxyCIDRs)
	if !h.authIPLimiter.Allow(ip) {
		WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many requests, please try again later")
		return false
	}
	return true
}

func (h *authHandlers) writeAuthServiceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		WriteError(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "Invalid email or password")
	case errors.Is(err, auth.ErrUnauthorized):
		WriteError(w, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required")
	case errors.Is(err, auth.ErrAlreadyInitialized):
		WriteError(w, http.StatusConflict, "ALREADY_INITIALIZED", "Instance has already been initialized")
	case errors.Is(err, auth.ErrEmailAlreadyExists):
		WriteError(w, http.StatusConflict, "EMAIL_ALREADY_EXISTS", "An account with this email already exists")
	case errors.Is(err, auth.ErrSignupDisabled):
		WriteError(w, http.StatusForbidden, "SIGNUP_DISABLED", "Open signup is disabled; an invite link is required")
	case errors.Is(err, auth.ErrInvalidToken):
		WriteError(w, http.StatusBadRequest, "INVALID_OR_EXPIRED_TOKEN", "Token is invalid, expired, or already used")
	case errors.Is(err, auth.ErrEmailMismatch):
		WriteError(w, http.StatusBadRequest, "EMAIL_MISMATCH", "Email address does not match invite")
	case errors.Is(err, auth.ErrInvalidEmail):
		WriteError(w, http.StatusBadRequest, "INVALID_EMAIL", "Please provide a valid email address")
	case errors.Is(err, auth.ErrInvalidName):
		WriteError(w, http.StatusBadRequest, "INVALID_NAME", "Please provide a valid name (1-120 characters)")
	case errors.Is(err, crypto.ErrPasswordTooShort), errors.Is(err, crypto.ErrPasswordTooLong):
		WriteError(w, http.StatusBadRequest, "INVALID_PASSWORD", err.Error())
	case errors.Is(err, auth.ErrUserNotFound):
		WriteError(w, http.StatusNotFound, "USER_NOT_FOUND", "User not found")
	case errors.Is(err, auth.ErrCannotDeactivateSelf):
		WriteError(w, http.StatusBadRequest, "CANNOT_DEACTIVATE_SELF", "Administrators cannot deactivate their own account")
	case errors.Is(err, auth.ErrSessionNotFound):
		WriteError(w, http.StatusNotFound, "SESSION_NOT_FOUND", "Active session not found")
	case errors.Is(err, auth.ErrCannotRevokeCurrentSession):
		WriteError(w, http.StatusBadRequest, "CANNOT_REVOKE_CURRENT_SESSION", "Cannot revoke your current session here; use sign out instead")
	case errors.Is(err, auth.ErrSamePassword):
		WriteError(w, http.StatusBadRequest, "SAME_PASSWORD", "New password must be different from your current password")
	case errors.Is(err, auth.ErrLocalLoginDisabled):
		WriteError(w, http.StatusForbidden, "LOCAL_LOGIN_DISABLED", "Local email/password authentication is disabled; use Single Sign-On")
	case errors.Is(err, auth.ErrPasswordNotSet):
		WriteError(w, http.StatusBadRequest, "PASSWORD_NOT_SET", "This account uses Single Sign-On and has no local password")
	case errors.Is(err, auth.ErrNotInitialized):
		WriteError(w, http.StatusConflict, "NOT_INITIALIZED", "Instance has not been initialized yet")
	case errors.Is(err, auth.ErrUserDeactivated):
		WriteError(w, http.StatusForbidden, "USER_DEACTIVATED", "Account is deactivated")
	default:
		WriteError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Internal server error")
	}
}
