package auth

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/crypto"
	"donezo-kanban/server/internal/db"
)

func setupAuthTestDB(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL auth integration test")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("NewPool() error = %v", err)
	}
	if err := db.MigrateUp(ctx, pool); err != nil {
		pool.Close()
		t.Fatalf("MigrateUp() error = %v", err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE users, projects CASCADE`); err != nil {
		pool.Close()
		t.Fatalf("truncate setup: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `TRUNCATE users, projects CASCADE`)
		pool.Close()
	})
	return pool, dsn
}

func TestConcurrentBootstrapAdminSingleWinner(t *testing.T) {
	pool, _ := setupAuthTestDB(t)
	svc := NewService(pool, "http://localhost:5173", false)
	ctx := context.Background()

	const racers = 5
	var winners atomic.Int32
	var conflicts atomic.Int32
	var wg sync.WaitGroup

	for i := 0; i < racers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, err := svc.BootstrapAdmin(ctx, "Admin@Example.com", "Admin User", "super-secret-password-123", "test-agent", true)
			switch {
			case err == nil:
				winners.Add(1)
			case errors.Is(err, ErrAlreadyInitialized):
				conflicts.Add(1)
			default:
				t.Errorf("racer %d unexpected error: %v", idx, err)
			}
		}(i)
	}
	wg.Wait()

	if winners.Load() != 1 || conflicts.Load() != racers-1 {
		t.Fatalf("winners=%d conflicts=%d, want 1 and %d", winners.Load(), conflicts.Load(), racers-1)
	}
}

func TestSessionLifecycleTimeoutsAndRevocation(t *testing.T) {
	pool, dsn := setupAuthTestDB(t)
	svc := NewService(pool, "http://localhost:5173", false)
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }
	ctx := context.Background()

	admin, err := svc.BootstrapAdmin(ctx, "owner@example.com", "Owner", "owner-password-1234", "browser-1", true)
	if err != nil {
		t.Fatalf("BootstrapAdmin() error = %v", err)
	}

	// Verify plaintext token is NOT stored in user_sessions.
	var storedHash string
	if err := pool.QueryRow(ctx, `SELECT token_hash FROM user_sessions WHERE id = $1`, admin.SessionID).Scan(&storedHash); err != nil {
		t.Fatalf("query token_hash: %v", err)
	}
	if storedHash == admin.SessionToken || len(storedHash) != 64 {
		t.Fatalf("expected 64-char SHA-256 hash in DB, got len=%d", len(storedHash))
	}

	// Valid session check + 15-minute throttle verification.
	p, err := svc.ValidateSession(ctx, admin.SessionToken)
	if err != nil || p.User.ID != admin.User.ID {
		t.Fatalf("ValidateSession() = (%+v, %v), want valid principal", p, err)
	}

	// Advance 5 minutes -> last_seen_at should NOT be updated yet.
	now = now.Add(5 * time.Minute)
	if _, err := svc.ValidateSession(ctx, admin.SessionToken); err != nil {
		t.Fatalf("ValidateSession(+5m) error = %v", err)
	}
	var lastSeen time.Time
	if err := pool.QueryRow(ctx, `SELECT last_seen_at FROM user_sessions WHERE id = $1`, admin.SessionID).Scan(&lastSeen); err != nil {
		t.Fatalf("query last_seen_at: %v", err)
	}
	if !lastSeen.Equal(time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("expected throttled last_seen_at unchanged before 15m, got %v", lastSeen)
	}

	// Advance +11 minutes (16m total) -> last_seen_at SHOULD update.
	now = now.Add(11 * time.Minute)
	if _, err := svc.ValidateSession(ctx, admin.SessionToken); err != nil {
		t.Fatalf("ValidateSession(+16m) error = %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT last_seen_at FROM user_sessions WHERE id = $1`, admin.SessionID).Scan(&lastSeen); err != nil {
		t.Fatalf("query last_seen_at: %v", err)
	}
	if !lastSeen.Equal(now) {
		t.Fatalf("expected last_seen_at updated to %v, got %v", now, lastSeen)
	}

	// Idle timeout (> 7 days since last_seen_at) must reject session.
	now = now.Add(SessionIdleTTL + time.Minute)
	if _, err := svc.ValidateSession(ctx, admin.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected ErrUnauthorized after idle timeout, got %v", err)
	}

	// Re-login and verify absolute 30-day expiry.
	now = time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	loginRes, err := svc.Login(ctx, "OWNER@example.com", "owner-password-1234", "browser-2")
	if err != nil {
		t.Fatalf("Login() error = %v", err)
	}

	// Verify logout emits SESSION_REVOKED over pg_notify('control_events', ...).
	listenConn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatalf("connect listener: %v", err)
	}
	defer listenConn.Close(ctx)
	if _, err := listenConn.Exec(ctx, `LISTEN control_events`); err != nil {
		t.Fatalf("LISTEN control_events: %v", err)
	}

	if err := svc.Logout(ctx, SessionPrincipal{SessionID: loginRes.SessionID, User: loginRes.User}); err != nil {
		t.Fatalf("Logout() error = %v", err)
	}

	waitCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	notif, err := listenConn.WaitForNotification(waitCtx)
	if err != nil {
		t.Fatalf("WaitForNotification(control_events) error = %v", err)
	}
	var ctrl map[string]string
	if err := json.Unmarshal([]byte(notif.Payload), &ctrl); err != nil {
		t.Fatalf("unmarshal control payload: %v", err)
	}
	if ctrl["type"] != "SESSION_REVOKED" || ctrl["userId"] != loginRes.User.ID.String() {
		t.Fatalf("unexpected control payload: %+v", ctrl)
	}

	if _, err := svc.ValidateSession(ctx, loginRes.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected revoked session to fail validation, got %v", err)
	}
}

func TestInviteConcurrencyPasswordResetAndDeactivation(t *testing.T) {
	pool, _ := setupAuthTestDB(t)
	svc := NewService(pool, "http://localhost:5173", false)
	ctx := context.Background()

	admin, err := svc.BootstrapAdmin(ctx, "admin@example.com", "Admin", "admin-password-1234", "cli", false)
	if err != nil {
		t.Fatalf("BootstrapAdmin() error = %v", err)
	}

	// Open signup disabled by default.
	if _, err := svc.Register(ctx, "", "bob@example.com", "Bob", "bob-password-1234", "ua"); !errors.Is(err, ErrSignupDisabled) {
		t.Fatalf("expected ErrSignupDisabled without invite, got %v", err)
	}

	// Unknown email vs wrong password return identical ErrInvalidCredentials.
	if _, err := svc.Login(ctx, "nobody@example.com", "any-password-1234", "ua"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected ErrInvalidCredentials for unknown email, got %v", err)
	}
	if _, err := svc.Login(ctx, "admin@example.com", "wrong-password-1234", "ua"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected ErrInvalidCredentials for wrong password, got %v", err)
	}

	// Admin creates invite; concurrent redemption allows strictly one winner.
	invite, err := svc.CreateInvite(ctx, admin.User.ID, "Bob@Example.com")
	if err != nil {
		t.Fatalf("CreateInvite() error = %v", err)
	}

	const racers = 5
	var winners atomic.Int32
	var invalidCount atomic.Int32
	var bobRes AuthResult
	var mu sync.Mutex
	var wg sync.WaitGroup

	for i := 0; i < racers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := svc.Register(ctx, invite.Token, "", "Bob Builder", "bob-initial-password", "ua")
			switch {
			case err == nil:
				mu.Lock()
				bobRes = res
				mu.Unlock()
				winners.Add(1)
			case errors.Is(err, ErrInvalidToken):
				invalidCount.Add(1)
			default:
				t.Errorf("unexpected concurrent register error: %v", err)
			}
		}()
	}
	wg.Wait()

	if winners.Load() != 1 || invalidCount.Load() != racers-1 {
		t.Fatalf("invite redeem winners=%d invalid=%d, want 1 and %d", winners.Load(), invalidCount.Load(), racers-1)
	}

	// Password reset revokes Bob's existing session and updates password.
	resetToken, err := svc.CreatePasswordResetLink(ctx, admin.User.ID, bobRes.User.ID)
	if err != nil {
		t.Fatalf("CreatePasswordResetLink() error = %v", err)
	}
	if err := svc.ConfirmPasswordReset(ctx, resetToken.Token, "bob-rotated-password-99"); err != nil {
		t.Fatalf("ConfirmPasswordReset() error = %v", err)
	}
	// Reusing reset token must fail.
	if err := svc.ConfirmPasswordReset(ctx, resetToken.Token, "another-password-1234"); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("expected ErrInvalidToken on reused reset token, got %v", err)
	}
	// Old session revoked.
	if _, err := svc.ValidateSession(ctx, bobRes.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected old session revoked after password reset, got %v", err)
	}
	// Old password fails, new password succeeds.
	if _, err := svc.Login(ctx, "bob@example.com", "bob-initial-password", "ua"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected old password to fail, got %v", err)
	}
	bobNewSess, err := svc.Login(ctx, "bob@example.com", "bob-rotated-password-99", "ua")
	if err != nil {
		t.Fatalf("login with new password failed: %v", err)
	}

	// Admin cannot deactivate self.
	if _, err := svc.SetUserDeactivated(ctx, admin.User.ID, admin.User.ID, true); !errors.Is(err, ErrCannotDeactivateSelf) {
		t.Fatalf("expected ErrCannotDeactivateSelf, got %v", err)
	}

	// Deactivating Bob revokes his new session and blocks login.
	if _, err := svc.SetUserDeactivated(ctx, admin.User.ID, bobRes.User.ID, true); err != nil {
		t.Fatalf("SetUserDeactivated() error = %v", err)
	}
	if _, err := svc.ValidateSession(ctx, bobNewSess.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected deactivated user's session to fail validation, got %v", err)
	}
	if _, err := svc.Login(ctx, "bob@example.com", "bob-rotated-password-99", "ua"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected deactivated user login to fail with generic ErrInvalidCredentials, got %v", err)
	}
}

func TestSelfServiceProfilePasswordChangeAndSessionManagement(t *testing.T) {
	pool, _ := setupAuthTestDB(t)
	svc := NewService(pool, "http://localhost:5173", false)
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }
	ctx := context.Background()

	// Create two users so we can also test cross-user isolation.
	admin, err := svc.BootstrapAdmin(ctx, "alice@example.com", "Alice", "alice-initial-password", "Chrome/Linux", true)
	if err != nil {
		t.Fatalf("BootstrapAdmin: %v", err)
	}
	invite, err := svc.CreateInvite(ctx, admin.User.ID, "bob@example.com")
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}
	bob, err := svc.Register(ctx, invite.Token, "", "Bob", "bob-initial-password", "Firefox/macOS")
	if err != nil {
		t.Fatalf("Register: %v", err)
	}

	// 1. UpdateMyProfile validation & persistence.
	if _, err := svc.UpdateMyProfile(ctx, admin.User.ID, "   "); !errors.Is(err, ErrInvalidName) {
		t.Fatalf("expected ErrInvalidName for blank name, got %v", err)
	}
	updatedUser, err := svc.UpdateMyProfile(ctx, admin.User.ID, "Alice Wonderland")
	if err != nil {
		t.Fatalf("UpdateMyProfile: %v", err)
	}
	if updatedUser.Name != "Alice Wonderland" {
		t.Fatalf("got name %q, want Alice Wonderland", updatedUser.Name)
	}

	// 2. Open two additional sessions for Alice (S2, S3).
	now = now.Add(time.Minute)
	s2, err := svc.Login(ctx, "alice@example.com", "alice-initial-password", "Firefox/macOS")
	if err != nil {
		t.Fatalf("Login s2: %v", err)
	}
	now = now.Add(time.Minute)
	s3, err := svc.Login(ctx, "alice@example.com", "alice-initial-password", "Safari/iOS")
	if err != nil {
		t.Fatalf("Login s3: %v", err)
	}

	principalS1 := SessionPrincipal{SessionID: admin.SessionID, User: updatedUser}

	// 3. ListUserSessions orders current session first and includes all 3 active sessions.
	sessions, err := svc.ListUserSessions(ctx, principalS1)
	if err != nil {
		t.Fatalf("ListUserSessions: %v", err)
	}
	if len(sessions) != 3 || !sessions[0].IsCurrent || sessions[0].ID != admin.SessionID {
		t.Fatalf("unexpected sessions list: %+v", sessions)
	}

	// 4. RevokeUserSession blocks current session and cross-user session.
	if err := svc.RevokeUserSession(ctx, principalS1, admin.SessionID); !errors.Is(err, ErrCannotRevokeCurrentSession) {
		t.Fatalf("expected ErrCannotRevokeCurrentSession, got %v", err)
	}
	if err := svc.RevokeUserSession(ctx, principalS1, bob.SessionID); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("expected ErrSessionNotFound for another user's session, got %v", err)
	}
	// Revoking own non-current session S2 succeeds.
	if err := svc.RevokeUserSession(ctx, principalS1, s2.SessionID); err != nil {
		t.Fatalf("RevokeUserSession(s2): %v", err)
	}
	if _, err := svc.ValidateSession(ctx, s2.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected s2 revoked, got %v", err)
	}

	// 5. ChangeMyPassword rejects wrong current, identical, and weak passwords.
	if _, _, err := svc.ChangeMyPassword(ctx, principalS1, "wrong-password-1234", "alice-new-password-2026", "Chrome/Linux"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected ErrInvalidCredentials for wrong current password, got %v", err)
	}
	if _, _, err := svc.ChangeMyPassword(ctx, principalS1, "alice-initial-password", "alice-initial-password", "Chrome/Linux"); !errors.Is(err, ErrSamePassword) {
		t.Fatalf("expected ErrSamePassword, got %v", err)
	}
	if _, _, err := svc.ChangeMyPassword(ctx, principalS1, "alice-initial-password", "short", "Chrome/Linux"); !errors.Is(err, crypto.ErrPasswordTooShort) {
		t.Fatalf("expected crypto.ErrPasswordTooShort for short password, got %v", err)
	}

	// 6. Valid ChangeMyPassword rotates S1 token in place and revokes S3.
	now = now.Add(5 * time.Minute)
	changeRes, revokedOthers, err := svc.ChangeMyPassword(ctx, principalS1, "alice-initial-password", "alice-new-password-2026", "Chrome/Linux")
	if err != nil {
		t.Fatalf("ChangeMyPassword: %v", err)
	}
	if changeRes.SessionID != admin.SessionID {
		t.Fatalf("expected in-place session rotation on %s, got %s", admin.SessionID, changeRes.SessionID)
	}
	if changeRes.SessionToken == admin.SessionToken {
		t.Fatal("expected new rotated session token, got identical token")
	}
	if revokedOthers != 1 {
		t.Fatalf("expected 1 other session (s3) revoked, got %d", revokedOthers)
	}
	if !changeRes.User.PasswordChangedAt.Equal(now) {
		t.Fatalf("expected PasswordChangedAt=%v, got %v", now, changeRes.User.PasswordChangedAt)
	}

	// Old S1 token is invalid; rotated S1 token is valid on the same SessionID; S3 is invalid.
	if _, err := svc.ValidateSession(ctx, admin.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected old S1 token rejected after rotation, got %v", err)
	}
	validatedS1, err := svc.ValidateSession(ctx, changeRes.SessionToken)
	if err != nil || validatedS1.SessionID != admin.SessionID {
		t.Fatalf("expected rotated S1 token valid on same sessionID, got (%+v, %v)", validatedS1, err)
	}
	if _, err := svc.ValidateSession(ctx, s3.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected s3 revoked by password change, got %v", err)
	}

	// 7. Login with new password & test RevokeOtherUserSessions.
	s4, err := svc.Login(ctx, "alice@example.com", "alice-new-password-2026", "Edge/Windows")
	if err != nil {
		t.Fatalf("Login with new password: %v", err)
	}
	revokedCount, err := svc.RevokeOtherUserSessions(ctx, validatedS1)
	if err != nil || revokedCount != 1 {
		t.Fatalf("RevokeOtherUserSessions = (%d, %v), want (1, nil)", revokedCount, err)
	}
	if _, err := svc.ValidateSession(ctx, s4.SessionToken); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected s4 revoked by RevokeOtherUserSessions, got %v", err)
	}
	if _, err := svc.ValidateSession(ctx, changeRes.SessionToken); err != nil {
		t.Fatalf("expected current session still valid, got %v", err)
	}
}
