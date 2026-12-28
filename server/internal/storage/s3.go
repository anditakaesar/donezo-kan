package storage

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const emptyPayloadSHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

// S3Config holds S3-compatible object storage parameters.
type S3Config struct {
	Endpoint        string
	PublicEndpoint  string
	Region          string
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
	UsePathStyle    bool
	KeyPrefix       string
	HTTPClient      *http.Client
	Now             func() time.Time
}

// S3Store is a zero-dependency AWS Signature Version 4 S3-compatible object store
// supporting AWS S3, MinIO, Cloudflare R2, Garage, RustFS, and DigitalOcean Spaces.
type S3Store struct {
	endpoint        *url.URL
	publicEndpoint  *url.URL
	region          string
	bucket          string
	accessKeyID     string
	secretAccessKey string
	usePathStyle    bool
	keyPrefix       string
	httpClient      *http.Client
	now             func() time.Time
}

// NewS3Store validates S3Config and constructs an S3Store.
func NewS3Store(cfg S3Config) (*S3Store, error) {
	if strings.TrimSpace(cfg.Endpoint) == "" {
		return nil, errors.New("s3 endpoint is required")
	}
	ep, err := parseEndpoint(cfg.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("invalid s3 endpoint: %w", err)
	}

	pubRaw := strings.TrimSpace(cfg.PublicEndpoint)
	if pubRaw == "" {
		pubRaw = cfg.Endpoint
	}
	pubEP, err := parseEndpoint(pubRaw)
	if err != nil {
		return nil, fmt.Errorf("invalid s3 public endpoint: %w", err)
	}

	bucket := strings.TrimSpace(cfg.Bucket)
	if bucket == "" {
		return nil, errors.New("s3 bucket is required")
	}
	if strings.TrimSpace(cfg.AccessKeyID) == "" || strings.TrimSpace(cfg.SecretAccessKey) == "" {
		return nil, errors.New("s3 credentials are required")
	}
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "us-east-1"
	}

	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{
			Timeout: 2 * time.Minute,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}

	prefix := strings.Trim(strings.TrimSpace(cfg.KeyPrefix), "/")
	if prefix != "" {
		if err := ValidateKey(prefix); err != nil {
			return nil, fmt.Errorf("invalid s3 key prefix: %w", err)
		}
	}

	return &S3Store{
		endpoint:        ep,
		publicEndpoint:  pubEP,
		region:          region,
		bucket:          bucket,
		accessKeyID:     strings.TrimSpace(cfg.AccessKeyID),
		secretAccessKey: strings.TrimSpace(cfg.SecretAccessKey),
		usePathStyle:    cfg.UsePathStyle,
		keyPrefix:       prefix,
		httpClient:      client,
		now:             nowFn,
	}, nil
}

func parseEndpoint(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil {
		return nil, err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("must include http/https scheme and host")
	}
	return u, nil
}

func (s *S3Store) Backend() string { return BackendS3 }

// PublicOrigin returns the exact browser-facing scheme://host origin used for presigned GET URLs.
func (s *S3Store) PublicOrigin() string {
	host := s.targetHost(s.publicEndpoint)
	return s.publicEndpoint.Scheme + "://" + host
}

func (s *S3Store) prefixedKey(key string) (string, error) {
	if err := ValidateKey(key); err != nil {
		return "", err
	}
	if s.keyPrefix == "" {
		return key, nil
	}
	return s.keyPrefix + "/" + key, nil
}

func (s *S3Store) targetHost(base *url.URL) string {
	h := normalizeHost(base.Scheme, base.Host)
	if s.usePathStyle {
		return h
	}
	return s.bucket + "." + h
}

func (s *S3Store) canonicalURI(base *url.URL, objectKey string) string {
	basePath := strings.Trim(base.Path, "/")
	var parts []string
	if basePath != "" {
		parts = append(parts, strings.Split(basePath, "/")...)
	}
	if s.usePathStyle {
		parts = append(parts, s.bucket)
	}
	parts = append(parts, strings.Split(objectKey, "/")...)

	var b strings.Builder
	for _, p := range parts {
		b.WriteByte('/')
		b.WriteString(awsURIEncode(p, true))
	}
	if b.Len() == 0 {
		return "/"
	}
	return b.String()
}

// Put uploads an object using AWS SigV4 signed PUT Object.
func (s *S3Store) Put(ctx context.Context, key string, r io.ReadSeeker, size int64, sha256Hex, contentType string) error {
	fullKey, err := s.prefixedKey(key)
	if err != nil {
		return err
	}
	if len(sha256Hex) != 64 {
		return errors.New("sha256Hex must be a 64-char hex digest")
	}
	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("seek upload source: %w", err)
	}

	now := s.now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	host := s.targetHost(s.endpoint)
	canonURI := s.canonicalURI(s.endpoint, fullKey)
	targetURL := s.endpoint.Scheme + "://" + host + canonURI

	if strings.TrimSpace(contentType) == "" {
		contentType = "application/octet-stream"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, targetURL, io.NopCloser(io.LimitReader(r, size)))
	if err != nil {
		return fmt.Errorf("build s3 put request: %w", err)
	}
	req.Host = host
	req.ContentLength = size
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("X-Amz-Content-Sha256", sha256Hex)
	req.Header.Set("X-Amz-Date", amzDate)

	headersToSign := map[string]string{
		"content-type":         contentType,
		"host":                 host,
		"x-amz-content-sha256": sha256Hex,
		"x-amz-date":           amzDate,
	}
	authHeader := s.signHeaders(http.MethodPut, canonURI, "", headersToSign, sha256Hex, dateStamp, amzDate)
	req.Header.Set("Authorization", authHeader)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("s3 put request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("s3 put failed with status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

// Open is unsupported for S3Store because S3 downloads are served via PresignGet redirects.
func (s *S3Store) Open(_ context.Context, _ string) (io.ReadCloser, int64, error) {
	return nil, 0, ErrPresignUnsupported
}

// PresignGet generates a short-lived SigV4 query-string presigned GET URL against S3PublicEndpoint,
// locking response-content-type and response-content-disposition into the signature.
func (s *S3Store) PresignGet(_ context.Context, key string, ttl time.Duration, contentType, contentDisposition string) (string, error) {
	fullKey, err := s.prefixedKey(key)
	if err != nil {
		return "", err
	}
	expiresSec := int64(ttl.Seconds())
	if expiresSec < 1 {
		expiresSec = 60
	}
	if expiresSec > 7*24*3600 {
		expiresSec = 7 * 24 * 3600
	}

	now := s.now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	scope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, s.region)

	host := s.targetHost(s.publicEndpoint)
	canonURI := s.canonicalURI(s.publicEndpoint, fullKey)

	queryParams := [][2]string{
		{"X-Amz-Algorithm", "AWS4-HMAC-SHA256"},
		{"X-Amz-Credential", s.accessKeyID + "/" + scope},
		{"X-Amz-Date", amzDate},
		{"X-Amz-Expires", strconv.FormatInt(expiresSec, 10)},
		{"X-Amz-SignedHeaders", "host"},
	}
	if strings.TrimSpace(contentDisposition) != "" {
		queryParams = append(queryParams, [2]string{"response-content-disposition", contentDisposition})
	}
	if strings.TrimSpace(contentType) != "" {
		queryParams = append(queryParams, [2]string{"response-content-type", contentType})
	}

	canonQuery := buildCanonicalQuery(queryParams)
	canonHeaders := "host:" + host + "\n"
	canonicalRequest := strings.Join([]string{
		http.MethodGet,
		canonURI,
		canonQuery,
		canonHeaders,
		"host",
		"UNSIGNED-PAYLOAD",
	}, "\n")

	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		sha256HexString(canonicalRequest),
	}, "\n")

	sig := hex.EncodeToString(hmacSHA256(s.signingKey(dateStamp), []byte(stringToSign)))
	return s.publicEndpoint.Scheme + "://" + host + canonURI + "?" + canonQuery + "&X-Amz-Signature=" + sig, nil
}

// Delete removes an object using AWS SigV4 signed DELETE Object (idempotent on 404).
func (s *S3Store) Delete(ctx context.Context, key string) error {
	fullKey, err := s.prefixedKey(key)
	if err != nil {
		return err
	}

	now := s.now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	host := s.targetHost(s.endpoint)
	canonURI := s.canonicalURI(s.endpoint, fullKey)
	targetURL := s.endpoint.Scheme + "://" + host + canonURI

	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, targetURL, nil)
	if err != nil {
		return fmt.Errorf("build s3 delete request: %w", err)
	}
	req.Host = host
	req.Header.Set("X-Amz-Content-Sha256", emptyPayloadSHA256)
	req.Header.Set("X-Amz-Date", amzDate)

	headersToSign := map[string]string{
		"host":                 host,
		"x-amz-content-sha256": emptyPayloadSHA256,
		"x-amz-date":           amzDate,
	}
	authHeader := s.signHeaders(http.MethodDelete, canonURI, "", headersToSign, emptyPayloadSHA256, dateStamp, amzDate)
	req.Header.Set("Authorization", authHeader)

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("s3 delete request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return nil
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	return fmt.Errorf("s3 delete failed with status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
}

func (s *S3Store) signHeaders(method, canonURI, canonQuery string, headers map[string]string, payloadHash, dateStamp, amzDate string) string {
	keys := make([]string, 0, len(headers))
	for k := range headers {
		keys = append(keys, strings.ToLower(k))
	}
	sort.Strings(keys)

	var canonHeaders strings.Builder
	for _, k := range keys {
		canonHeaders.WriteString(k)
		canonHeaders.WriteByte(':')
		canonHeaders.WriteString(strings.TrimSpace(headers[k]))
		canonHeaders.WriteByte('\n')
	}
	signedHeaders := strings.Join(keys, ";")

	canonicalRequest := strings.Join([]string{
		method,
		canonURI,
		canonQuery,
		canonHeaders.String(),
		signedHeaders,
		payloadHash,
	}, "\n")

	scope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, s.region)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		sha256HexString(canonicalRequest),
	}, "\n")

	sig := hex.EncodeToString(hmacSHA256(s.signingKey(dateStamp), []byte(stringToSign)))
	return fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		s.accessKeyID, scope, signedHeaders, sig)
}

func (s *S3Store) signingKey(dateStamp string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+s.secretAccessKey), []byte(dateStamp))
	kRegion := hmacSHA256(kDate, []byte(s.region))
	kService := hmacSHA256(kRegion, []byte("s3"))
	return hmacSHA256(kService, []byte("aws4_request"))
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write(data)
	return mac.Sum(nil)
}

func sha256HexString(data string) string {
	sum := sha256.Sum256([]byte(data))
	return hex.EncodeToString(sum[:])
}

func normalizeHost(scheme, host string) string {
	h, port, err := net.SplitHostPort(host)
	if err != nil {
		return host
	}
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		return h
	}
	return host
}

func buildCanonicalQuery(params [][2]string) string {
	encoded := make([][2]string, len(params))
	for i, kv := range params {
		encoded[i] = [2]string{awsURIEncode(kv[0], true), awsURIEncode(kv[1], true)}
	}
	sort.Slice(encoded, func(i, j int) bool {
		if encoded[i][0] == encoded[j][0] {
			return encoded[i][1] < encoded[j][1]
		}
		return encoded[i][0] < encoded[j][0]
	})
	parts := make([]string, len(encoded))
	for i, kv := range encoded {
		parts[i] = kv[0] + "=" + kv[1]
	}
	return strings.Join(parts, "&")
}

func awsURIEncode(s string, encodeSlash bool) string {
	const hexDigits = "0123456789ABCDEF"
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') ||
			(c >= 'a' && c <= 'z') ||
			(c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' ||
			(!encodeSlash && c == '/') {
			b.WriteByte(c)
		} else {
			b.WriteByte('%')
			b.WriteByte(hexDigits[c>>4])
			b.WriteByte(hexDigits[c&0x0F])
		}
	}
	return b.String()
}
