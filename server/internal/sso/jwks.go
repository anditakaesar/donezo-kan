package sso

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	jwksCacheTTL           = 15 * time.Minute
	jwksForceRefreshWindow = 30 * time.Second
	maxHTTPResponseBytes   = 1 << 20 // 1 MiB
)

type jwksDocument struct {
	Keys []jwkJSON `json:"keys"`
}

type jwkJSON struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	// RSA parameters
	N string `json:"n"`
	E string `json:"e"`
	// EC / OKP parameters
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

type jwkEntry struct {
	kid string
	alg string
	use string
	key any
}

type jwtHeader struct {
	Alg string `json:"alg"`
	Kid string `json:"kid"`
	Typ string `json:"typ"`
}

type jwksCache struct {
	mu               sync.Mutex
	uri              string
	keys             []jwkEntry
	fetchedAt        time.Time
	lastForceRefresh time.Time
}

func (c *jwksCache) getKeys(ctx context.Context, client *http.Client, uri string, now time.Time, force bool) ([]jwkEntry, error) {
	c.mu.Lock()
	sameURI := c.uri == uri
	if sameURI && len(c.keys) > 0 && !force && now.Sub(c.fetchedAt) < jwksCacheTTL {
		out := append([]jwkEntry(nil), c.keys...)
		c.mu.Unlock()
		return out, nil
	}
	if force && sameURI && !c.lastForceRefresh.IsZero() && now.Sub(c.lastForceRefresh) < jwksForceRefreshWindow {
		out := append([]jwkEntry(nil), c.keys...)
		c.mu.Unlock()
		return out, nil
	}
	c.mu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, uri, nil)
	if err != nil {
		return nil, fmt.Errorf("create jwks request: %w", err)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch jwks: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch jwks: unexpected HTTP status %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read jwks body: %w", err)
	}
	if len(body) > maxHTTPResponseBytes {
		return nil, errors.New("jwks response exceeds maximum size")
	}

	var doc jwksDocument
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, fmt.Errorf("decode jwks json: %w", err)
	}

	parsed := make([]jwkEntry, 0, len(doc.Keys))
	for _, raw := range doc.Keys {
		// Skip encryption-only keys (use == "enc")
		if raw.Use != "" && raw.Use != "sig" {
			continue
		}
		pub, err := parseJWK(raw)
		if err != nil {
			// Skip unsupported/malformed individual keys so one exotic key doesn't break valid ones.
			continue
		}
		parsed = append(parsed, jwkEntry{
			kid: raw.Kid,
			alg: raw.Alg,
			use: raw.Use,
			key: pub,
		})
	}
	if len(parsed) == 0 {
		return nil, errors.New("jwks contains no usable signing keys")
	}

	c.mu.Lock()
	c.uri = uri
	c.keys = parsed
	c.fetchedAt = now
	if force {
		c.lastForceRefresh = now
	}
	out := append([]jwkEntry(nil), parsed...)
	c.mu.Unlock()
	return out, nil
}

func parseJWK(raw jwkJSON) (any, error) {
	switch raw.Kty {
	case "RSA":
		nBytes, err := base64.RawURLEncoding.DecodeString(raw.N)
		if err != nil || len(nBytes) == 0 {
			return nil, errors.New("invalid RSA modulus")
		}
		eBytes, err := base64.RawURLEncoding.DecodeString(raw.E)
		if err != nil || len(eBytes) == 0 || len(eBytes) > 8 {
			return nil, errors.New("invalid RSA exponent")
		}
		n := new(big.Int).SetBytes(nBytes)
		if n.BitLen() < 2048 {
			return nil, errors.New("RSA key size below 2048 bits")
		}
		eBig := new(big.Int).SetBytes(eBytes)
		if !eBig.IsInt64() {
			return nil, errors.New("RSA exponent overflow")
		}
		e := int(eBig.Int64())
		if e < 3 || e%2 == 0 {
			return nil, errors.New("invalid RSA exponent value")
		}
		return &rsa.PublicKey{N: n, E: e}, nil

	case "EC":
		var (
			curve   elliptic.Curve
			keySize int
		)
		switch raw.Crv {
		case "P-256":
			curve = elliptic.P256()
			keySize = 32
		case "P-384":
			curve = elliptic.P384()
			keySize = 48
		case "P-521":
			curve = elliptic.P521()
			keySize = 66
		default:
			return nil, fmt.Errorf("unsupported EC curve %q", raw.Crv)
		}
		xBytes, err := base64.RawURLEncoding.DecodeString(raw.X)
		if err != nil || len(xBytes) == 0 || len(xBytes) > keySize {
			return nil, errors.New("invalid EC x coordinate")
		}
		yBytes, err := base64.RawURLEncoding.DecodeString(raw.Y)
		if err != nil || len(yBytes) == 0 || len(yBytes) > keySize {
			return nil, errors.New("invalid EC y coordinate")
		}
		x := new(big.Int).SetBytes(xBytes)
		y := new(big.Int).SetBytes(yBytes)
		if !curve.IsOnCurve(x, y) {
			return nil, errors.New("EC point is not on curve")
		}
		return &ecdsa.PublicKey{Curve: curve, X: x, Y: y}, nil

	case "OKP":
		if raw.Crv != "Ed25519" {
			return nil, fmt.Errorf("unsupported OKP curve %q", raw.Crv)
		}
		xBytes, err := base64.RawURLEncoding.DecodeString(raw.X)
		if err != nil || len(xBytes) != ed25519.PublicKeySize {
			return nil, errors.New("invalid Ed25519 public key")
		}
		return ed25519.PublicKey(xBytes), nil

	default:
		return nil, fmt.Errorf("unsupported JWK kty %q", raw.Kty)
	}
}

func isAllowedJWSAlg(alg string) bool {
	switch alg {
	case "RS256", "RS384", "RS512",
		"PS256", "PS384", "PS512",
		"ES256", "ES384", "ES512",
		"EdDSA":
		return true
	default:
		return false
	}
}

func filterCandidateKeys(keys []jwkEntry, kid, alg string) []any {
	out := make([]any, 0, len(keys))
	for _, k := range keys {
		if kid != "" && k.kid != kid {
			continue
		}
		if k.alg != "" && k.alg != alg {
			continue
		}
		out = append(out, k.key)
	}
	return out
}

func verifyCompactJWS(
	ctx context.Context,
	rawJWT string,
	fetchKeys func(ctx context.Context, force bool) ([]jwkEntry, error),
) (jwtHeader, []byte, error) {
	parts := strings.Split(rawJWT, ".")
	if len(parts) != 3 {
		return jwtHeader{}, nil, errors.New("malformed JWT: expected 3 segments")
	}

	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return jwtHeader{}, nil, fmt.Errorf("decode JWT header: %w", err)
	}
	var hdr jwtHeader
	if err := json.Unmarshal(headerBytes, &hdr); err != nil {
		return jwtHeader{}, nil, fmt.Errorf("parse JWT header: %w", err)
	}
	if !isAllowedJWSAlg(hdr.Alg) {
		return jwtHeader{}, nil, fmt.Errorf("unsupported or disallowed JWT alg %q", hdr.Alg)
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return jwtHeader{}, nil, fmt.Errorf("decode JWT payload: %w", err)
	}
	sigBytes, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return jwtHeader{}, nil, fmt.Errorf("decode JWT signature: %w", err)
	}

	signingInput := []byte(parts[0] + "." + parts[1])

	keys, err := fetchKeys(ctx, false)
	if err != nil {
		return jwtHeader{}, nil, err
	}
	candidates := filterCandidateKeys(keys, hdr.Kid, hdr.Alg)
	if len(candidates) == 0 && hdr.Kid != "" {
		// Unknown kid: force one rate-limited refresh in case the IdP rotated keys.
		refreshed, refreshErr := fetchKeys(ctx, true)
		if refreshErr == nil {
			candidates = filterCandidateKeys(refreshed, hdr.Kid, hdr.Alg)
		}
	}
	if len(candidates) == 0 {
		return jwtHeader{}, nil, fmt.Errorf("no matching JWK found for kid=%q alg=%q", hdr.Kid, hdr.Alg)
	}

	for _, pub := range candidates {
		if verifyJWSSignature(hdr.Alg, pub, signingInput, sigBytes) == nil {
			return hdr, payloadBytes, nil
		}
	}

	// If signature failed with cached keys, try one rate-limited refresh before rejecting.
	if refreshed, refreshErr := fetchKeys(ctx, true); refreshErr == nil {
		for _, pub := range filterCandidateKeys(refreshed, hdr.Kid, hdr.Alg) {
			if verifyJWSSignature(hdr.Alg, pub, signingInput, sigBytes) == nil {
				return hdr, payloadBytes, nil
			}
		}
	}

	return jwtHeader{}, nil, errors.New("invalid JWT signature")
}

func verifyJWSSignature(alg string, pub any, signingInput, sig []byte) error {
	switch alg {
	case "RS256", "RS384", "RS512":
		rsaPub, ok := pub.(*rsa.PublicKey)
		if !ok {
			return errors.New("key type mismatch for RSA")
		}
		h, digest := hashByAlg(alg, signingInput)
		return rsa.VerifyPKCS1v15(rsaPub, h, digest, sig)

	case "PS256", "PS384", "PS512":
		rsaPub, ok := pub.(*rsa.PublicKey)
		if !ok {
			return errors.New("key type mismatch for RSA-PSS")
		}
		h, digest := hashByAlg(alg, signingInput)
		return rsa.VerifyPSS(rsaPub, h, digest, sig, &rsa.PSSOptions{
			SaltLength: rsa.PSSSaltLengthEqualsHash,
		})

	case "ES256", "ES384", "ES512":
		ecPub, ok := pub.(*ecdsa.PublicKey)
		if !ok {
			return errors.New("key type mismatch for ECDSA")
		}
		expectedCurve, coordSize := ecCurveForAlg(alg)
		if ecPub.Curve != expectedCurve {
			return errors.New("EC curve mismatch for algorithm")
		}
		if len(sig) != 2*coordSize {
			return errors.New("invalid ECDSA signature length")
		}
		_, digest := hashByAlg(alg, signingInput)
		r := new(big.Int).SetBytes(sig[:coordSize])
		s := new(big.Int).SetBytes(sig[coordSize:])
		if r.Sign() <= 0 || s.Sign() <= 0 {
			return errors.New("invalid ECDSA signature components")
		}
		if !ecdsa.Verify(ecPub, digest, r, s) {
			return errors.New("ECDSA signature verification failed")
		}
		return nil

	case "EdDSA":
		edPub, ok := pub.(ed25519.PublicKey)
		if !ok {
			return errors.New("key type mismatch for Ed25519")
		}
		if len(sig) != ed25519.SignatureSize {
			return errors.New("invalid Ed25519 signature length")
		}
		if !ed25519.Verify(edPub, signingInput, sig) {
			return errors.New("Ed25519 signature verification failed")
		}
		return nil

	default:
		return fmt.Errorf("unsupported alg %q", alg)
	}
}

func hashByAlg(alg string, data []byte) (crypto.Hash, []byte) {
	var (
		h      crypto.Hash
		hasher hash.Hash
	)
	switch alg {
	case "RS256", "PS256", "ES256":
		h = crypto.SHA256
		hasher = sha256.New()
	case "RS384", "PS384", "ES384":
		h = crypto.SHA384
		hasher = sha512.New384()
	case "RS512", "PS512", "ES512":
		h = crypto.SHA512
		hasher = sha512.New()
	}
	hasher.Write(data)
	return h, hasher.Sum(nil)
}

func ecCurveForAlg(alg string) (elliptic.Curve, int) {
	switch alg {
	case "ES256":
		return elliptic.P256(), 32
	case "ES384":
		return elliptic.P384(), 48
	case "ES512":
		return elliptic.P521(), 66
	default:
		return nil, 0
	}
}
