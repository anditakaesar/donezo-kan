package hlc

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

const (
	// CounterBits is the number of low bits reserved for the logical counter (0..65535).
	CounterBits = 16
	// CounterMask extracts the 16-bit logical counter from a packed 64-bit HLC.
	CounterMask = (1 << CounterBits) - 1
	// MaxCounter is the maximum logical counter value within a single millisecond.
	MaxCounter uint16 = 0xFFFF
	// MaxWallMs is the maximum wall-clock milliseconds that fits in a positive signed 64-bit BIGINT
	// when left-shifted by 16 bits ((1 << 47) - 1 = 140,737,488,355,327 ms, year ~6429 CE).
	MaxWallMs int64 = (1 << 47) - 1

	// MaxFutureSkewMs bounds how far ahead of server time a client HLC may be (5 seconds).
	MaxFutureSkewMs int64 = 5_000
	// MaxPastStaleMs rejects HLC timestamps older than the 30-day retention window.
	MaxPastStaleMs int64 = 30 * 24 * 60 * 60 * 1000
)

var (
	// ErrInvalidHLC indicates a malformed or out-of-range HLC value.
	ErrInvalidHLC = errors.New("invalid HLC value")
	// ErrClockTooStale indicates the client HLC is older than serverNow - 30 days.
	ErrClockTooStale = errors.New("client HLC clock is too stale")
)

// HLC represents a Hybrid Logical Clock with millisecond wall time and 16-bit logical counter.
type HLC struct {
	WallMs  int64
	Counter uint16
}

// Pack encodes the HLC into a positive signed 64-bit integer: (wallMs << 16) | counter.
func (h HLC) Pack() (int64, error) {
	if h.WallMs < 0 || h.WallMs > MaxWallMs {
		return 0, fmt.Errorf("%w: wallMs out of range: %d", ErrInvalidHLC, h.WallMs)
	}
	return (h.WallMs << CounterBits) | int64(h.Counter), nil
}

// String formats the HLC in canonical JSON wire format "<wallMs>:<counter>" (5-digit zero-padded counter).
func (h HLC) String() string {
	return fmt.Sprintf("%d:%05d", h.WallMs, h.Counter)
}

// Unpack decodes a packed 64-bit PostgreSQL BIGINT into an HLC.
func Unpack(packed int64) (HLC, error) {
	if packed < 0 {
		return HLC{}, fmt.Errorf("%w: negative packed value: %d", ErrInvalidHLC, packed)
	}
	return HLC{
		WallMs:  packed >> CounterBits,
		Counter: uint16(packed & CounterMask),
	}, nil
}

// FormatPacked formats a packed 64-bit HLC integer into canonical "<wallMs>:<counter>" string form.
func FormatPacked(packed int64) (string, error) {
	h, err := Unpack(packed)
	if err != nil {
		return "", err
	}
	return h.String(), nil
}

// Parse parses a canonical wire string "<wallMs>:<counter>" into an HLC.
// Only ASCII decimal digits are accepted on both sides of the single colon.
func Parse(s string) (HLC, error) {
	wallPart, counterPart, ok := strings.Cut(s, ":")
	if !ok || strings.ContainsRune(counterPart, ':') {
		return HLC{}, fmt.Errorf("%w: expected <wallMs>:<counter>", ErrInvalidHLC)
	}
	if !isASCIIUnsignedDigits(wallPart) || !isASCIIUnsignedDigits(counterPart) {
		return HLC{}, fmt.Errorf("%w: non-digit component", ErrInvalidHLC)
	}
	if len(counterPart) > 5 {
		return HLC{}, fmt.Errorf("%w: counter exceeds 5 digits", ErrInvalidHLC)
	}

	wallMs, err := strconv.ParseInt(wallPart, 10, 64)
	if err != nil || wallMs < 0 || wallMs > MaxWallMs {
		return HLC{}, fmt.Errorf("%w: wallMs out of range", ErrInvalidHLC)
	}

	counterVal, err := strconv.ParseUint(counterPart, 10, 16)
	if err != nil {
		return HLC{}, fmt.Errorf("%w: counter out of range", ErrInvalidHLC)
	}

	return HLC{
		WallMs:  wallMs,
		Counter: uint16(counterVal),
	}, nil
}

// Clamp enforces server-side clock-skew protection against serverNowMs:
//   - Rejects HLCs older than serverNowMs - 30 days with ErrClockTooStale.
//   - Clamps HLCs further ahead than serverNowMs + 5 seconds down to (serverNowMs + 5s, 0).
func Clamp(clientHLC HLC, serverNowMs int64) (effective HLC, clamped bool, err error) {
	if clientHLC.WallMs < 0 || clientHLC.WallMs > MaxWallMs {
		return HLC{}, false, fmt.Errorf("%w: wallMs out of range", ErrInvalidHLC)
	}
	if serverNowMs < 0 || serverNowMs > MaxWallMs-MaxFutureSkewMs {
		return HLC{}, false, fmt.Errorf("%w: serverNowMs out of range", ErrInvalidHLC)
	}

	minAllowedMs := max(int64(0), serverNowMs-MaxPastStaleMs)
	if clientHLC.WallMs < minAllowedMs {
		return HLC{}, false, fmt.Errorf("%w: wallMs=%d minAllowedMs=%d", ErrClockTooStale, clientHLC.WallMs, minAllowedMs)
	}

	maxAllowedMs := serverNowMs + MaxFutureSkewMs
	if clientHLC.WallMs > maxAllowedMs {
		return HLC{WallMs: maxAllowedMs, Counter: 0}, true, nil
	}

	return clientHLC, false, nil
}

// Compare returns -1 if a < b, 0 if a == b, and +1 if a > b.
func Compare(a, b HLC) int {
	if a.WallMs < b.WallMs {
		return -1
	}
	if a.WallMs > b.WallMs {
		return 1
	}
	if a.Counter < b.Counter {
		return -1
	}
	if a.Counter > b.Counter {
		return 1
	}
	return 0
}

// Wins returns true strictly when (incomingPacked, incomingActor) > (storedPacked, storedActor).
func Wins(incomingPacked int64, incomingActor string, storedPacked int64, storedActor string) bool {
	if incomingPacked != storedPacked {
		return incomingPacked > storedPacked
	}
	return incomingActor > storedActor
}

func isASCIIUnsignedDigits(s string) bool {
	if len(s) == 0 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}
