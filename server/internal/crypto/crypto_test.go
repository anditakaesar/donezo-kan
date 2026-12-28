package crypto

import (
	"errors"
	"strings"
	"testing"
)

func TestHashAndVerifyPassword(t *testing.T) {
	pw := "correct-horse-battery-staple"
	hash, err := HashPassword(pw)
	if err != nil {
		t.Fatalf("HashPassword() error = %v", err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$m=65536,t=3,p=2$") {
		t.Fatalf("unexpected PHC prefix: %s", hash)
	}

	ok, err := VerifyPassword(pw, hash)
	if err != nil || !ok {
		t.Fatalf("VerifyPassword(correct) = (%v, %v), want (true, nil)", ok, err)
	}

	ok, err = VerifyPassword("wrong-password-1234", hash)
	if err != nil || ok {
		t.Fatalf("VerifyPassword(wrong) = (%v, %v), want (false, nil)", ok, err)
	}

	// Oversized login password must not crash or match.
	ok, err = VerifyPassword(strings.Repeat("a", 500), hash)
	if err != nil || ok {
		t.Fatalf("VerifyPassword(oversized) = (%v, %v), want (false, nil)", ok, err)
	}
}

func TestValidatePasswordPolicy(t *testing.T) {
	if err := ValidatePassword("short123456"); !errors.Is(err, ErrPasswordTooShort) {
		t.Fatalf("expected ErrPasswordTooShort, got %v", err)
	}
	if err := ValidatePassword(strings.Repeat("x", 129)); !errors.Is(err, ErrPasswordTooLong) {
		t.Fatalf("expected ErrPasswordTooLong, got %v", err)
	}
	if err := ValidatePassword("exactly12chr"); err != nil {
		t.Fatalf("expected valid 12-char password, got %v", err)
	}
	if err := ValidatePassword(strings.Repeat("x", 128)); err != nil {
		t.Fatalf("expected valid 128-byte password, got %v", err)
	}
}

func TestVerifyInvalidPHCFormats(t *testing.T) {
	bad := []string{
		"",
		"$bcrypt$v=19$m=65536,t=3,p=2$aaaa$bbbb",
		"$argon2id$v=18$m=65536,t=3,p=2$aaaa$bbbb",
		"$argon2id$v=19$m=0,t=3,p=2$aaaa$bbbb",
		"$argon2id$v=19$m=65536,t=3,p=2$!!!$bbbb",
	}
	for _, h := range bad {
		if _, err := VerifyPassword("valid-password-123", h); !errors.Is(err, ErrInvalidHashFormat) {
			t.Errorf("VerifyPassword(%q) expected ErrInvalidHashFormat, got %v", h, err)
		}
	}
}

func TestDummyVerifyPassword(t *testing.T) {
	// Smoke-test that dummy verification runs cleanly without panicking.
	DummyVerifyPassword("non-existent-user-password")
}

func TestGenerateAndHashOpaqueToken(t *testing.T) {
	tok1, hash1, err := GenerateOpaqueToken()
	if err != nil {
		t.Fatalf("GenerateOpaqueToken() error = %v", err)
	}
	tok2, hash2, err := GenerateOpaqueToken()
	if err != nil {
		t.Fatalf("GenerateOpaqueToken() error = %v", err)
	}
	if tok1 == tok2 || hash1 == hash2 {
		t.Fatal("generated tokens must be unique")
	}
	if len(hash1) != 64 {
		t.Fatalf("expected 64-char SHA-256 hex digest, got len=%d", len(hash1))
	}
	if HashToken(tok1) != hash1 {
		t.Fatal("HashToken did not match returned digest")
	}
}
