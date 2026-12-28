package api

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"donezo-kanban/server/internal/auth"
)

func (h *authHandlers) handleSSOLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.allowSSOIP(w, r) {
		return
	}
	if h.ssoProvider == nil {
		WriteError(w, http.StatusNotFound, "SSO_DISABLED", "Single Sign-On is not enabled")
		return
	}

	next := auth.SanitizeRedirectPath(r.URL.Query().Get("next"))
	loginHint := strings.TrimSpace(r.URL.Query().Get("login_hint"))

	tx, err := h.authSvc.CreateSSOState(r.Context(), next)
	if err != nil {
		h.logWarn("failed to create SSO auth state", "error", err)
		redirectSSOError(w, r, "provider_error")
		return
	}

	authURL, err := h.ssoProvider.AuthorizationURL(r.Context(), tx.State, tx.Nonce, tx.CodeVerifier, loginHint)
	if err != nil {
		h.logWarn("failed to construct OIDC authorization URL", "error", err)
		redirectSSOError(w, r, "provider_error")
		return
	}

	auth.SetSSOTxCookie(w, tx.CookieToken, tx.ExpiresAt, h.secureCookies)
	http.Redirect(w, r, authURL, http.StatusFound)
}

func (h *authHandlers) handleSSOCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Always clear the transient transaction cookie regardless of outcome.
	auth.ClearSSOTxCookie(w, h.secureCookies)

	if !h.allowSSOIP(w, r) {
		return
	}
	if h.ssoProvider == nil {
		WriteError(w, http.StatusNotFound, "SSO_DISABLED", "Single Sign-On is not enabled")
		return
	}

	if idpErr := strings.TrimSpace(r.URL.Query().Get("error")); idpErr != "" {
		h.logWarn("OIDC provider returned error on callback", "idpError", idpErr)
		if idpErr == "access_denied" || idpErr == "login_required" || idpErr == "consent_required" {
			redirectSSOError(w, r, "access_denied")
			return
		}
		redirectSSOError(w, r, "provider_error")
		return
	}

	code := strings.TrimSpace(r.URL.Query().Get("code"))
	state := strings.TrimSpace(r.URL.Query().Get("state"))
	txCookie, hasCookie := auth.ReadSSOTxCookie(r, h.secureCookies)
	if code == "" || state == "" || !hasCookie {
		redirectSSOError(w, r, "state_invalid")
		return
	}

	consumed, err := h.authSvc.ConsumeSSOState(r.Context(), state, txCookie)
	if err != nil {
		h.logWarn("SSO state verification failed", "error", err)
		redirectSSOError(w, r, "state_invalid")
		return
	}

	identity, err := h.ssoProvider.ExchangeAndVerify(r.Context(), code, consumed.CodeVerifier, consumed.Nonce)
	if err != nil {
		h.logWarn("OIDC code exchange or ID token verification failed", "error", err)
		redirectSSOError(w, r, "provider_error")
		return
	}

	res, err := h.authSvc.LoginWithSSO(r.Context(), identity, r.UserAgent())
	if err != nil {
		code := mapSSOServiceErrorCode(err)
		h.logWarn("SSO account resolution rejected", "code", code, "error", err)
		redirectSSOError(w, r, code)
		return
	}

	auth.SetSessionCookie(w, res.SessionToken, res.ExpiresAt, h.secureCookies)
	http.Redirect(w, r, auth.SanitizeRedirectPath(consumed.RedirectTo), http.StatusFound)
}

func mapSSOServiceErrorCode(err error) string {
	switch {
	case errors.Is(err, auth.ErrNotInitialized):
		return "not_initialized"
	case errors.Is(err, auth.ErrSSOGroupForbidden):
		return "group_forbidden"
	case errors.Is(err, auth.ErrSSOEmailUnverified):
		return "email_unverified"
	case errors.Is(err, auth.ErrSSOAccountLinkDisabled):
		return "account_link_disabled"
	case errors.Is(err, auth.ErrSSOSignupDisabled):
		return "signup_disabled"
	case errors.Is(err, auth.ErrUserDeactivated):
		return "user_deactivated"
	case errors.Is(err, auth.ErrInvalidEmail):
		return "invalid_email"
	default:
		return "provider_error"
	}
}

func (h *authHandlers) allowSSOIP(w http.ResponseWriter, r *http.Request) bool {
	if h.ssoIPLimiter == nil {
		return true
	}
	ip := ClientIP(r, h.trustProxy, h.trustedProxyCIDRs)
	if !h.ssoIPLimiter.Allow(ip) {
		redirectSSOError(w, r, "rate_limited")
		return false
	}
	return true
}

func redirectSSOError(w http.ResponseWriter, r *http.Request, code string) {
	target := "/login?sso_error=" + url.QueryEscape(code)
	http.Redirect(w, r, target, http.StatusFound)
}

func (h *authHandlers) logWarn(msg string, args ...any) {
	if h.logger != nil {
		h.logger.Warn(msg, args...)
	}
}
