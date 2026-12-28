package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"donezo-kanban/server/internal/sso"
)

func TestSanitizeRedirectPath(t *testing.T) {
	cases := map[string]string{
		"":                                   "/",
		"   ":                                "/",
		"/":                                  "/",
		"/projects/p1/boards/b1?card=c1":     "/projects/p1/boards/b1?card=c1",
		"//evil.com":                         "/",
		"/\\evil.com":                        "/",
		"https://evil.com/phish":             "/",
		"javascript:alert(1)":                "/",
		"/good\r\nSet-Cookie: evil=1":        "/",
		"/good\\path":                        "/",
	}
	for input, want := range cases {
		if got := SanitizeRedirectPath(input); got != want {
			t.Errorf("SanitizeRedirectPath(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestSSOStateLifecycleAndCSRFBinding(t *testing.T) {
	pool, _ := setupAuthTestDB(t)
	ctx := context.Background()

	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	svc := NewService(pool, "http://localhost:5173", false)
	svc.now = func() time.Time { return now }

	// 1. Happy path + open-redirect sanitization
	tx1, err := svc.CreateSSOState(ctx, "//evil.com/steal")
	if err != nil {
		t.Fatalf("CreateSSOState error: %v", err)
	}
	if tx1.RedirectTo != "/" {
		t.Fatalf("expected open redirect sanitized to '/', got %q", tx1.RedirectTo)
	}

	tx2, err := svc.CreateSSOState(ctx, "/projects/1/boards/2?view=timeline")
	if err != nil {
		t.Fatalf("CreateSSOState error: %v", err)
	}

	// Wrong cookie must consume/reject state (Login CSRF defense)
	if _, err := svc.ConsumeSSOState(ctx, tx1.State, "wrong-cookie"); !errors.Is(err, ErrInvalidSSOState) {
		t.Fatalf("expected ErrInvalidSSOState on cookie mismatch, got %v", err)
	}
	// Even with right cookie afterward, state was atomically burned (single-use)
	if _, err := svc.ConsumeSSOState(ctx, tx1.State, tx1.CookieToken); !errors.Is(err, ErrInvalidSSOState) {
		t.Fatalf("expected ErrInvalidSSOState on replay after failed attempt, got %v", err)
	}

	// Valid consume succeeds once, then replay fails
	consumed, err := svc.ConsumeSSOState(ctx, tx2.State, tx2.CookieToken)
	if err != nil {
		t.Fatalf("ConsumeSSOState error: %v", err)
	}
	if consumed.Nonce != tx2.Nonce || consumed.CodeVerifier != tx2.CodeVerifier || consumed.RedirectTo != "/projects/1/boards/2?view=timeline" {
		t.Fatalf("unexpected consumed state: %+v", consumed)
	}
	if _, err := svc.ConsumeSSOState(ctx, tx2.State, tx2.CookieToken); !errors.Is(err, ErrInvalidSSOState) {
		t.Fatalf("expected replay to fail with ErrInvalidSSOState, got %v", err)
	}

	// Expired state rejected
	tx3, err := svc.CreateSSOState(ctx, "/")
	if err != nil {
		t.Fatalf("CreateSSOState error: %v", err)
	}
	now = now.Add(SSOStateTTL + time.Second)
	if _, err := svc.ConsumeSSOState(ctx, tx3.State, tx3.CookieToken); !errors.Is(err, ErrInvalidSSOState) {
		t.Fatalf("expected expired state to fail with ErrInvalidSSOState, got %v", err)
	}
}

func TestSSOLoginProvisioningLinkingGroupsAndLocalDisable(t *testing.T) {
	pool, _ := setupAuthTestDB(t)
	ctx := context.Background()

	svc := NewService(pool, "http://localhost:5173", false).WithSSOOptions(SSOOptions{
		Enabled:              true,
		DisplayName:          "Corp SSO",
		AutoRegister:         true,
		AutoLinkByEmail:      true,
		RequireVerifiedEmail: true,
		DisableLocalLogin:    false,
		AllowedGroups:        []string{"engineering", "ops"},
		AdminGroup:           "ops",
	})

	// 1. Rejects SSO before instance bootstrap
	_, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-before-init",
		Email:         "early@example.com",
		EmailVerified: true,
		Name:          "Early",
		Groups:        []string{"engineering"},
	}, "test-ua")
	if !errors.Is(err, ErrNotInitialized) {
		t.Fatalf("expected ErrNotInitialized before bootstrap, got %v", err)
	}

	// Bootstrap initial local admin
	adminRes, err := svc.BootstrapAdmin(ctx, "admin@example.com", "Local Admin", "super-secret-password-123", "test-ua", true)
	if err != nil {
		t.Fatalf("BootstrapAdmin error: %v", err)
	}
	if !adminRes.User.HasPassword || adminRes.User.SSOLinked {
		t.Fatalf("unexpected bootstrap user flags: %+v", adminRes.User)
	}

	// 2. Rejects user outside SSO_ALLOWED_GROUPS
	_, err = svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-forbidden",
		Email:         "outsider@example.com",
		EmailVerified: true,
		Name:          "Outsider",
		Groups:        []string{"sales"},
	}, "test-ua")
	if !errors.Is(err, ErrSSOGroupForbidden) {
		t.Fatalf("expected ErrSSOGroupForbidden, got %v", err)
	}

	// 3. Rejects unverified email when RequireVerifiedEmail=true
	_, err = svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-unverified",
		Email:         "unverified@example.com",
		EmailVerified: false,
		Name:          "Unverified",
		Groups:        []string{"engineering"},
	}, "test-ua")
	if !errors.Is(err, ErrSSOEmailUnverified) {
		t.Fatalf("expected ErrSSOEmailUnverified, got %v", err)
	}

	// 4. JIT creates SSO-only user with password_hash=NULL and auth_method='sso'
	jitRes, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-alice",
		Email:         "Alice@Example.com",
		EmailVerified: true,
		Name:          "Alice SSO",
		Groups:        []string{"engineering"},
	}, "test-ua")
	if err != nil {
		t.Fatalf("JIT LoginWithSSO error: %v", err)
	}
	if jitRes.User.HasPassword || !jitRes.User.SSOLinked || jitRes.User.IsAdmin {
		t.Fatalf("unexpected JIT user flags: %+v", jitRes.User)
	}

	principal, err := svc.ValidateSession(ctx, jitRes.SessionToken)
	if err != nil {
		t.Fatalf("ValidateSession error: %v", err)
	}
	if principal.AuthMethod != AuthMethodSSO || principal.User.HasPassword || !principal.User.SSOLinked {
		t.Fatalf("unexpected SSO session principal: %+v", principal)
	}

	// Password login against SSO-only user must fail with generic ErrInvalidCredentials
	if _, err := svc.Login(ctx, "alice@example.com", "any-password-1234", "test-ua"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected ErrInvalidCredentials for SSO-only password login, got %v", err)
	}
	// Password reset link & password change must return ErrPasswordNotSet
	if _, err := svc.CreatePasswordResetLink(ctx, adminRes.User.ID, jitRes.User.ID); !errors.Is(err, ErrPasswordNotSet) {
		t.Fatalf("expected ErrPasswordNotSet on reset link for SSO-only user, got %v", err)
	}
	if _, _, err := svc.ChangeMyPassword(ctx, principal, "old-password-1234", "new-password-5678", "test-ua"); !errors.Is(err, ErrPasswordNotSet) {
		t.Fatalf("expected ErrPasswordNotSet on ChangeMyPassword for SSO-only user, got %v", err)
	}

	// 5. Re-login by permanent (issuer, sub) works even if email changed at IdP + promotes via SSO_ADMIN_GROUP
	promotedRes, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-alice",
		Email:         "alice.new@example.com",
		EmailVerified: true,
		Name:          "Alice SSO",
		Groups:        []string{"ops"},
	}, "test-ua")
	if err != nil {
		t.Fatalf("re-login by sub error: %v", err)
	}
	if promotedRes.User.ID != jitRes.User.ID || !promotedRes.User.IsAdmin {
		t.Fatalf("expected same user promoted to admin, got %+v", promotedRes.User)
	}

	// Demoting Alice succeeds because Local Admin is still active
	demotedRes, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-alice",
		Email:         "alice.new@example.com",
		EmailVerified: true,
		Name:          "Alice SSO",
		Groups:        []string{"engineering"},
	}, "test-ua")
	if err != nil {
		t.Fatalf("demote re-login error: %v", err)
	}
	if demotedRes.User.IsAdmin {
		t.Fatal("expected Alice demoted when removed from SSO_ADMIN_GROUP and another admin exists")
	}

	// 6. Auto-link existing local user by verified email, AND guard against demoting the LAST active admin
	linkedAdmin, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-local-admin",
		Email:         "admin@example.com",
		EmailVerified: true,
		Name:          "Local Admin",
		Groups:        []string{"engineering"}, // not in "ops", but admin@example.com is the ONLY active admin!
	}, "test-ua")
	if err != nil {
		t.Fatalf("auto-link admin error: %v", err)
	}
	if linkedAdmin.User.ID != adminRes.User.ID || !linkedAdmin.User.SSOLinked || !linkedAdmin.User.HasPassword {
		t.Fatalf("expected existing local admin linked, got %+v", linkedAdmin.User)
	}
	if !linkedAdmin.User.IsAdmin {
		t.Fatal("last active admin must NOT be demoted by SSO_ADMIN_GROUP sync")
	}

	// 7. Deactivated user cannot log in via SSO
	if _, err := svc.SetUserDeactivated(ctx, adminRes.User.ID, jitRes.User.ID, true); err != nil {
		t.Fatalf("deactivate user: %v", err)
	}
	if _, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-alice",
		Email:         "alice@example.com",
		EmailVerified: true,
		Name:          "Alice SSO",
		Groups:        []string{"engineering"},
	}, "test-ua"); !errors.Is(err, ErrUserDeactivated) {
		t.Fatalf("expected ErrUserDeactivated, got %v", err)
	}

	// 8. Invite-only mode (AutoRegister=false): rejects uninvited, consumes matching invite
	svc.WithSSOOptions(SSOOptions{
		Enabled:              true,
		DisplayName:          "Corp SSO",
		AutoRegister:         false,
		AutoLinkByEmail:      false,
		RequireVerifiedEmail: true,
		DisableLocalLogin:    true,
	})

	if _, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-uninvited",
		Email:         "uninvited@example.com",
		EmailVerified: true,
		Name:          "Uninvited",
	}, "test-ua"); !errors.Is(err, ErrSSOSignupDisabled) {
		t.Fatalf("expected ErrSSOSignupDisabled, got %v", err)
	}

	if _, err := svc.CreateInvite(ctx, adminRes.User.ID, "invited@example.com"); err != nil {
		t.Fatalf("CreateInvite error: %v", err)
	}
	invitedRes, err := svc.LoginWithSSO(ctx, sso.Identity{
		Issuer:        "https://sso.example.com",
		Subject:       "sub-invited",
		Email:         "invited@example.com",
		EmailVerified: true,
		Name:          "Invited SSO User",
	}, "test-ua")
	if err != nil {
		t.Fatalf("invited SSO login error: %v", err)
	}
	if invitedRes.User.Email != "invited@example.com" || !invitedRes.User.SSOLinked {
		t.Fatalf("unexpected invited user: %+v", invitedRes.User)
	}

	// 9. DisableLocalLogin=true blocks local Login, Register, ConfirmPasswordReset, ChangeMyPassword
	if _, err := svc.Login(ctx, "admin@example.com", "super-secret-password-123", "test-ua"); !errors.Is(err, ErrLocalLoginDisabled) {
		t.Fatalf("expected ErrLocalLoginDisabled on Login, got %v", err)
	}
	if _, err := svc.Register(ctx, "", "x@example.com", "X", "super-secret-password-123", "test-ua"); !errors.Is(err, ErrLocalLoginDisabled) {
		t.Fatalf("expected ErrLocalLoginDisabled on Register, got %v", err)
	}
	if err := svc.ConfirmPasswordReset(ctx, "tok", "super-secret-password-123"); !errors.Is(err, ErrLocalLoginDisabled) {
		t.Fatalf("expected ErrLocalLoginDisabled on ConfirmPasswordReset, got %v", err)
	}
	status, err := svc.Status(ctx, nil)
	if err != nil {
		t.Fatalf("Status error: %v", err)
	}
	if status.LocalLoginEnabled || !status.SSO.Enabled || status.SSO.DisplayName != "Corp SSO" {
		t.Fatalf("unexpected auth status: %+v", status)
	}
}
