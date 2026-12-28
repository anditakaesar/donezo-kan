package crypto

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

// OWASP Argon2id baseline parameters from docs/production-architecture.md Section 3.1.
const (
	ArgonMemoryKiB uint32 = 64 * 1024 // 64 MiB
	ArgonTime      uint32 = 3
	ArgonThreads   uint8  = 2
	ArgonSaltLen          = 16
	ArgonKeyLen    uint32 = 32

	MinPasswordLength = 12
	MaxPasswordLength = 128

	OpaqueTokenBytes = 32
)

var (
	ErrInvalidHashFormat = errors.New("invalid argon2id PHC hash format")
	ErrPasswordTooShort  = errors.New("password must be at least 12 characters")
	ErrPasswordTooLong   = errors.New("password must be at most 128 bytes")
)

var (
	dummyHashOnce sync.Once
	dummyHash     string
)

// ValidatePassword enforces the length bounds (>= 12 chars, <= 128 bytes) to prevent
// weak passwords and Argon2 CPU/memory DoS on oversized inputs.
func ValidatePassword(password string) error {
	if len(password) > MaxPasswordLength {
		return ErrPasswordTooLong
	}
	if utf8.RuneCountInString(password) < MinPasswordLength {
		return ErrPasswordTooShort
	}
	return nil
}

// HashPassword hashes a plaintext password with Argon2id (OWASP baseline) and returns
// a standard PHC string: $argon2id$v=19$m=65536,t=3,p=2$<salt>$<hash>.
func HashPassword(password string) (string, error) {
	if err := ValidatePassword(password); err != nil {
		return "", err
	}

	salt := make([]byte, ArgonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}

	key := argon2.IDKey([]byte(password), salt, ArgonTime, ArgonMemoryKiB, ArgonThreads, ArgonKeyLen)

	b64Salt := base64.RawStdEncoding.EncodeToString(salt)
	b64Key := base64.RawStdEncoding.EncodeToString(key)

	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, ArgonMemoryKiB, ArgonTime, ArgonThreads, b64Salt, b64Key), nil
}

// VerifyPassword verifies a plaintext password against a PHC-formatted Argon2id hash
// using constant-time comparison.
func VerifyPassword(password, encodedHash string) (bool, error) {
	// Cap input before running Argon2id to prevent CPU/memory DoS on login attempts.
	if len(password) > MaxPasswordLength {
		return false, nil
	}

	parts := strings.Split(encodedHash, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return false, ErrInvalidHashFormat
	}

	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false, ErrInvalidHashFormat
	}

	var memory, iterations uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &iterations, &threads); err != nil {
		return false, ErrInvalidHashFormat
	}
	if memory == 0 || iterations == 0 || threads == 0 {
		return false, ErrInvalidHashFormat
	}

	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return false, ErrInvalidHashFormat
	}
	expectedKey, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expectedKey) == 0 {
		return false, ErrInvalidHashFormat
	}

	derivedKey := argon2.IDKey([]byte(password), salt, iterations, memory, threads, uint32(len(expectedKey)))
	return subtle.ConstantTimeCompare(derivedKey, expectedKey) == 1, nil
}

// DummyVerifyPassword performs a full Argon2id verification against a precomputed dummy hash
// so login latency does not leak whether an email address exists.
func DummyVerifyPassword(password string) {
	dummyHashOnce.Do(func() {
		// Deterministic valid PHC hash generated once at startup using identical OWASP params.
		h, err := HashPassword("dummy-timing-safe-password-placeholder")
		if err != nil {
			panic("failed to initialize dummy Argon2id hash: " + err.Error())
		}
		dummyHash = h
	})
	_, _ = VerifyPassword(password, dummyHash)
}

// GenerateOpaqueToken generates a 32-byte CSPRNG token encoded with base64url (no padding)
// along with its SHA-256 hex digest for database storage.
func GenerateOpaqueToken() (plaintext string, sha256Hex string, err error) {
	buf := make([]byte, OpaqueTokenBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("generate random token: %w", err)
	}
	plaintext = base64.RawURLEncoding.EncodeToString(buf)
	sha256Hex = HashToken(plaintext)
	return plaintext, sha256Hex, nil
}

// HashToken returns the lowercase SHA-256 hex digest of an opaque token.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
