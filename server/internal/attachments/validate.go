package attachments

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"donezo-kanban/server/internal/model"
)

var (
	ErrUnsupportedFileType = errors.New("file type is not allowed")
	ErrInvalidFilename     = errors.New("invalid filename")
	ErrEmptyFile           = errors.New("file must not be empty")
)

type fileSpec struct {
	mimeType string
	isImage  bool
	verify   func(head []byte, full io.ReadSeeker) bool
}

// AllowedExtensions lists all file extensions permitted by the strict attachment allowlist.
var AllowedExtensions = []string{
	".png", ".jpg", ".jpeg", ".webp", ".gif",
	".pdf", ".txt", ".md", ".csv", ".json",
	".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp",
	".zip", ".tar", ".tar.gz", ".tgz", ".gz",
}

var allowedSpecs = map[string]fileSpec{
	// Safe raster images (inline preview + lightbox permitted)
	".png":  {mimeType: "image/png", isImage: true, verify: isPNG},
	".jpg":  {mimeType: "image/jpeg", isImage: true, verify: isJPEG},
	".jpeg": {mimeType: "image/jpeg", isImage: true, verify: isJPEG},
	".webp": {mimeType: "image/webp", isImage: true, verify: isWebP},
	".gif":  {mimeType: "image/gif", isImage: true, verify: isGIF},

	// Documents & structured text (always downloaded as attachment)
	".pdf":  {mimeType: "application/pdf", isImage: false, verify: isPDF},
	".txt":  {mimeType: "text/plain; charset=utf-8", isImage: false, verify: isSafePlainText},
	".md":   {mimeType: "text/markdown; charset=utf-8", isImage: false, verify: isSafePlainText},
	".csv":  {mimeType: "text/csv; charset=utf-8", isImage: false, verify: isSafePlainText},
	".json": {mimeType: "application/json; charset=utf-8", isImage: false, verify: isValidJSONFile},
	".docx": {mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", isImage: false, verify: isZIPArchive},
	".xlsx": {mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", isImage: false, verify: isZIPArchive},
	".pptx": {mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", isImage: false, verify: isZIPArchive},
	".odt":  {mimeType: "application/vnd.oasis.opendocument.text", isImage: false, verify: isZIPArchive},
	".ods":  {mimeType: "application/vnd.oasis.opendocument.spreadsheet", isImage: false, verify: isZIPArchive},
	".odp":  {mimeType: "application/vnd.oasis.opendocument.presentation", isImage: false, verify: isZIPArchive},

	// Archives (always downloaded as attachment)
	".zip":    {mimeType: "application/zip", isImage: false, verify: isZIPArchive},
	".tar":    {mimeType: "application/x-tar", isImage: false, verify: isTARArchive},
	".gz":     {mimeType: "application/gzip", isImage: false, verify: isGZIPArchive},
	".tgz":    {mimeType: "application/gzip", isImage: false, verify: isGZIPArchive},
	".tar.gz": {mimeType: "application/gzip", isImage: false, verify: isGZIPArchive},
}

// ValidatedFile holds the server-verified filename, canonical MIME type, and safe preview flag.
type ValidatedFile struct {
	Filename string
	MimeType string
	IsImage  bool
}

// IsPreviewableImageMime returns true ONLY for the 4 safe raster image MIME types (never SVG/HTML).
func IsPreviewableImageMime(mimeType string) bool {
	return model.IsPreviewableImageMime(mimeType)
}

// SanitizeFilename strips directory paths, control chars, quotes, and overly long names while preserving extension.
func SanitizeFilename(raw string) (string, error) {
	// Normalize Windows backslashes before taking basename so "C:\foo\bar.png" -> "bar.png".
	normalized := strings.ReplaceAll(raw, "\\", "/")
	base := filepath.Base(normalized)
	if base == "." || base == "/" || base == ".." {
		return "", ErrInvalidFilename
	}

	var b strings.Builder
	for _, r := range base {
		if unicode.IsControl(r) || r == '"' || r == '\\' || r == '/' || r == 0 {
			continue
		}
		b.WriteRune(r)
	}
	clean := strings.TrimSpace(b.String())
	// Strip leading dots to avoid hidden dotfiles / traversal confusion.
	clean = strings.TrimLeft(clean, ".")
	clean = strings.TrimSpace(clean)
	if clean == "" {
		return "", ErrInvalidFilename
	}

	const maxLen = 200
	if len(clean) > maxLen {
		ext := extractExtension(clean)
		stem := strings.TrimSuffix(clean, ext)
		budget := maxLen - len(ext)
		if budget < 1 {
			return "", ErrInvalidFilename
		}
		clean = truncateUTF8(stem, budget) + ext
	}
	return clean, nil
}

// ValidateFile verifies filename, extension allowlist, and magic bytes against the uploaded stream.
func ValidateFile(rawFilename string, r io.ReadSeeker, size int64) (ValidatedFile, error) {
	if size <= 0 {
		return ValidatedFile{}, ErrEmptyFile
	}
	cleanName, err := SanitizeFilename(rawFilename)
	if err != nil {
		return ValidatedFile{}, err
	}

	ext := extractExtension(cleanName)
	spec, ok := allowedSpecs[ext]
	if !ok {
		return ValidatedFile{}, fmt.Errorf("%w: extension %q is not permitted", ErrUnsupportedFileType, ext)
	}

	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return ValidatedFile{}, fmt.Errorf("seek upload file for inspection: %w", err)
	}
	head := make([]byte, 8192)
	n, err := io.ReadFull(r, head)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return ValidatedFile{}, fmt.Errorf("read upload header: %w", err)
	}
	head = head[:n]

	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return ValidatedFile{}, fmt.Errorf("rewind upload file: %w", err)
	}

	if !spec.verify(head, r) {
		return ValidatedFile{}, fmt.Errorf("%w: file content does not match %s", ErrUnsupportedFileType, ext)
	}

	if _, err := r.Seek(0, io.SeekStart); err != nil {
		return ValidatedFile{}, fmt.Errorf("rewind upload file after verification: %w", err)
	}

	return ValidatedFile{
		Filename: cleanName,
		MimeType: spec.mimeType,
		IsImage:  spec.isImage,
	}, nil
}

// SafeContentDisposition builds an RFC 6266 Content-Disposition header value.
// Inline disposition is permitted ONLY when both inline=true and isImage=true.
func SafeContentDisposition(inline, isImage bool, filename string) string {
	dispType := "attachment"
	if inline && isImage {
		dispType = "inline"
	}
	asciiFallback := toASCIIFilename(filename)
	encodedUTF8 := url.PathEscape(filename)
	return fmt.Sprintf(`%s; filename="%s"; filename*=UTF-8''%s`, dispType, asciiFallback, encodedUTF8)
}

func extractExtension(filename string) string {
	lower := strings.ToLower(filename)
	if strings.HasSuffix(lower, ".tar.gz") {
		return ".tar.gz"
	}
	return strings.ToLower(filepath.Ext(lower))
}

func truncateUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	out := s[:maxBytes]
	for len(out) > 0 && !utf8.ValidString(out) {
		out = out[:len(out)-1]
	}
	return out
}

func toASCIIFilename(name string) string {
	var b strings.Builder
	for _, r := range name {
		if r >= 0x20 && r <= 0x7E && r != '"' && r != '\\' && r != ';' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	res := strings.TrimSpace(b.String())
	if res == "" {
		return "download"
	}
	return res
}

func isPNG(head []byte, _ io.ReadSeeker) bool {
	return len(head) >= 8 && bytes.Equal(head[:8], []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A})
}

func isJPEG(head []byte, _ io.ReadSeeker) bool {
	return len(head) >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF
}

func isWebP(head []byte, _ io.ReadSeeker) bool {
	return len(head) >= 12 && bytes.Equal(head[:4], []byte("RIFF")) && bytes.Equal(head[8:12], []byte("WEBP"))
}

func isGIF(head []byte, _ io.ReadSeeker) bool {
	return len(head) >= 6 && (bytes.Equal(head[:6], []byte("GIF87a")) || bytes.Equal(head[:6], []byte("GIF89a")))
}

func isPDF(head []byte, _ io.ReadSeeker) bool {
	trimmed := bytes.TrimPrefix(head, []byte{0xEF, 0xBB, 0xBF})
	return bytes.HasPrefix(trimmed, []byte("%PDF-"))
}

func isZIPArchive(head []byte, _ io.ReadSeeker) bool {
	if len(head) < 4 {
		return false
	}
	return bytes.Equal(head[:4], []byte{'P', 'K', 0x03, 0x04}) ||
		bytes.Equal(head[:4], []byte{'P', 'K', 0x05, 0x06}) ||
		bytes.Equal(head[:4], []byte{'P', 'K', 0x07, 0x08})
}

func isGZIPArchive(head []byte, _ io.ReadSeeker) bool {
	return len(head) >= 2 && head[0] == 0x1F && head[1] == 0x8B
}

func isTARArchive(head []byte, _ io.ReadSeeker) bool {
	if len(head) < 263 {
		return false
	}
	magic := head[257:263]
	return bytes.Equal(magic, []byte("ustar\x00")) || bytes.Equal(magic, []byte("ustar "))
}

func isSafePlainText(head []byte, _ io.ReadSeeker) bool {
	if len(head) == 0 {
		return false
	}
	// Reject NUL bytes or binary control characters.
	for _, b := range head {
		if b == 0x00 {
			return false
		}
		if b < 0x20 && b != '\t' && b != '\n' && b != '\r' && b != '\f' {
			return false
		}
	}
	// Trim trailing partial UTF-8 sequence at the 8 KiB boundary before validating UTF-8.
	check := head
	for i := 0; i < 3 && len(check) > 0 && !utf8.Valid(check); i++ {
		check = check[:len(check)-1]
	}
	if !utf8.Valid(check) {
		return false
	}
	// Block HTML/SVG/script payloads disguised as plain text.
	trimmed := bytes.TrimSpace(bytes.TrimPrefix(head, []byte{0xEF, 0xBB, 0xBF}))
	lower := bytes.ToLower(trimmed)
	for _, forbidden := range [][]byte{
		[]byte("<!doctype html"),
		[]byte("<html"),
		[]byte("<svg"),
		[]byte("<script"),
		[]byte("<?xml"),
	} {
		if bytes.HasPrefix(lower, forbidden) {
			return false
		}
	}
	return true
}

func isValidJSONFile(head []byte, full io.ReadSeeker) bool {
	if !isSafePlainText(head, full) {
		return false
	}
	if _, err := full.Seek(0, io.SeekStart); err != nil {
		return false
	}
	// Bound full JSON read to 25 MiB+ already enforced by upload limit.
	raw, err := io.ReadAll(full)
	if err != nil {
		return false
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	return json.Valid(raw)
}
