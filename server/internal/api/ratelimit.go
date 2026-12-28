package api

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

const DefaultMaxLimiterBuckets = 50_000

type tokenBucket struct {
	tokens   float64
	lastTick time.Time
}

// TokenBucketLimiter is an in-memory per-key token bucket rate limiter
// with bounded memory for single-node deployments.
type TokenBucketLimiter struct {
	mu           sync.Mutex
	capacity     float64
	refillPerSec float64
	staleAfter   time.Duration
	maxBuckets   int
	now          func() time.Time
	buckets      map[string]*tokenBucket
	opsCount     int
}

// NewTokenBucketLimiter constructs a token bucket limiter.
func NewTokenBucketLimiter(capacity float64, refillPerSec float64, staleAfter time.Duration) *TokenBucketLimiter {
	if staleAfter <= 0 {
		staleAfter = 30 * time.Minute
	}
	return &TokenBucketLimiter{
		capacity:     capacity,
		refillPerSec: refillPerSec,
		staleAfter:   staleAfter,
		maxBuckets:   DefaultMaxLimiterBuckets,
		now:          time.Now,
		buckets:      make(map[string]*tokenBucket),
	}
}

// NewAuthIPLimiter creates the 5 requests/minute per IP limiter for auth endpoints.
func NewAuthIPLimiter() *TokenBucketLimiter {
	return NewTokenBucketLimiter(5, 5.0/60.0, 15*time.Minute)
}

// NewSSOIPRateLimiter creates a dedicated per-IP limiter for OIDC SSO redirect/callback endpoints.
// Defaults to 20 requests/minute (burst 20) when perMin <= 0.
func NewSSOIPRateLimiter(perMin int) *TokenBucketLimiter {
	if perMin <= 0 {
		perMin = 20
	}
	return NewTokenBucketLimiter(float64(perMin), float64(perMin)/60.0, 15*time.Minute)
}

// NewAuthEmailLimiter creates the 10 requests/15 minutes per normalized email limiter.
func NewAuthEmailLimiter() *TokenBucketLimiter {
	return NewTokenBucketLimiter(10, 10.0/(15.0*60.0), 30*time.Minute)
}

// NewOpsLimiter creates the 60 burst / 20 ops/sec per (userId, boardId) limiter.
func NewOpsLimiter() *TokenBucketLimiter {
	return NewTokenBucketLimiter(60, 20.0, 15*time.Minute)
}

// NewWSUpgradeLimiter creates the 30 requests/minute per IP limiter for GET /ws upgrades.
func NewWSUpgradeLimiter() *TokenBucketLimiter {
	return NewTokenBucketLimiter(30, 30.0/60.0, 15*time.Minute)
}

// NewMemberInviteLimiter creates the 20 requests/minute per caller userId limiter for
// project/board membership additions to prevent bulk email enumeration.
func NewMemberInviteLimiter() *TokenBucketLimiter {
	return NewTokenBucketLimiter(20, 20.0/60.0, 15*time.Minute)
}

// NewAttachmentUploadLimiter creates the 20 uploads/minute (burst 10) per caller userId limiter.
func NewAttachmentUploadLimiter() *TokenBucketLimiter {
	return NewTokenBucketLimiter(10, 20.0/60.0, 15*time.Minute)
}

// Allow consumes one token for key if available and returns true; otherwise returns false.
func (l *TokenBucketLimiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	l.opsCount++
	if l.opsCount%512 == 0 && len(l.buckets) > 256 {
		l.sweepLocked(now)
	}

	b, ok := l.buckets[key]
	if !ok {
		if l.maxBuckets > 0 && len(l.buckets) >= l.maxBuckets {
			l.sweepLocked(now)
			if len(l.buckets) >= l.maxBuckets {
				l.evictOldestLocked()
			}
		}
		l.buckets[key] = &tokenBucket{
			tokens:   l.capacity - 1,
			lastTick: now,
		}
		return true
	}

	elapsed := now.Sub(b.lastTick).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * l.refillPerSec
		if b.tokens > l.capacity {
			b.tokens = l.capacity
		}
		b.lastTick = now
	}

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

func (l *TokenBucketLimiter) sweepLocked(now time.Time) {
	for k, b := range l.buckets {
		if now.Sub(b.lastTick) > l.staleAfter {
			delete(l.buckets, k)
		}
	}
}

func (l *TokenBucketLimiter) evictOldestLocked() {
	var oldestKey string
	var oldestTick time.Time
	first := true
	for k, b := range l.buckets {
		if first || b.lastTick.Before(oldestTick) {
			oldestKey = k
			oldestTick = b.lastTick
			first = false
		}
	}
	if !first {
		delete(l.buckets, oldestKey)
	}
}

// ClientIP extracts the caller IP address securely:
//   - Proxy headers are trusted ONLY when trustProxy is true AND r.RemoteAddr falls inside trustedCIDRs.
//   - When trusted, X-Real-IP (if valid IP) is preferred; otherwise X-Forwarded-For is walked
//     right-to-left to select the first hop outside trustedCIDRs (preventing leftmost spoofing).
//   - Untrusted peers always resolve strictly to r.RemoteAddr.
func ClientIP(r *http.Request, trustProxy bool, trustedCIDRs []netip.Prefix) string {
	rawRemote := extractRemoteHost(r.RemoteAddr)
	remoteAddr, remoteOK := parseIP(rawRemote)

	if trustProxy && remoteOK && isTrustedProxy(remoteAddr, trustedCIDRs) {
		if realIP, ok := parseIP(r.Header.Get("X-Real-IP")); ok {
			return realIP.String()
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			var fallback netip.Addr
			hasFallback := false
			for i := len(parts) - 1; i >= 0; i-- {
				ip, ok := parseIP(parts[i])
				if !ok {
					// Malformed hop breaks the chain; stop trusting further left entries.
					break
				}
				fallback = ip
				hasFallback = true
				if !isTrustedProxy(ip, trustedCIDRs) {
					return ip.String()
				}
			}
			if hasFallback {
				return fallback.String()
			}
		}
	}

	if remoteOK {
		return remoteAddr.String()
	}
	return rawRemote
}

func extractRemoteHost(remoteAddr string) string {
	trimmed := strings.TrimSpace(remoteAddr)
	host, _, err := net.SplitHostPort(trimmed)
	if err == nil && host != "" {
		return host
	}
	return trimmed
}

func parseIP(raw string) (netip.Addr, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return netip.Addr{}, false
	}
	addr, err := netip.ParseAddr(trimmed)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}

func isTrustedProxy(addr netip.Addr, trustedCIDRs []netip.Prefix) bool {
	if !addr.IsValid() || len(trustedCIDRs) == 0 {
		return false
	}
	for _, pfx := range trustedCIDRs {
		if pfx.Contains(addr) {
			return true
		}
	}
	return false
}
