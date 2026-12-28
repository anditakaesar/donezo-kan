package attachments

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestValidateFileAllowedTypes(t *testing.T) {
	tarBuf := make([]byte, 512)
	copy(tarBuf[257:], []byte("ustar\x00"))

	cases := []struct {
		name      string
		filename  string
		data      []byte
		wantMime  string
		wantImage bool
	}{
		{"png", "shot.png", []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0}, "image/png", true},
		{"jpeg", "photo.JPG", []byte{0xFF, 0xD8, 0xFF, 0xE0, 0, 0}, "image/jpeg", true},
		{"webp", "img.webp", []byte("RIFF\x24\x00\x00\x00WEBP"), "image/webp", true},
		{"gif", "anim.gif", []byte("GIF89a\x01\x00"), "image/gif", true},
		{"pdf", "spec.pdf", []byte("%PDF-1.7\n%"), "application/pdf", false},
		{"txt", "notes.txt", []byte("Hello world\nLine 2"), "text/plain; charset=utf-8", false},
		{"md", "README.md", []byte("# Heading\n- item 1\n"), "text/markdown; charset=utf-8", false},
		{"csv", "data.csv", []byte("a,b,c\n1,2,3\n"), "text/csv; charset=utf-8", false},
		{"json", "config.json", []byte(`{"ok":true,"items":[1,2]}`), "application/json; charset=utf-8", false},
		{"docx", "report.docx", []byte{'P', 'K', 0x03, 0x04, 0x14, 0x00}, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", false},
		{"zip", "bundle.zip", []byte{'P', 'K', 0x03, 0x04, 0x14, 0x00}, "application/zip", false},
		{"tar", "arch.tar", tarBuf, "application/x-tar", false},
		{"targz", "arch.tar.gz", []byte{0x1F, 0x8B, 0x08, 0x00}, "application/gzip", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ValidateFile(tc.filename, bytes.NewReader(tc.data), int64(len(tc.data)))
			if err != nil {
				t.Fatalf("ValidateFile(%s) error = %v", tc.filename, err)
			}
			if got.MimeType != tc.wantMime || got.IsImage != tc.wantImage {
				t.Fatalf("ValidateFile(%s) = %+v, want mime=%s isImage=%v", tc.filename, got, tc.wantMime, tc.wantImage)
			}
		})
	}
}

func TestValidateFileRejectsUnsafeAndSpoofedFiles(t *testing.T) {
	cases := []struct {
		name     string
		filename string
		data     []byte
		wantErr  error
	}{
		{"empty", "empty.txt", nil, ErrEmptyFile},
		{"svg blocked", "vector.svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), ErrUnsupportedFileType},
		{"html blocked", "page.html", []byte(`<!doctype html><script>alert(1)</script>`), ErrUnsupportedFileType},
		{"js blocked", "app.js", []byte(`console.log(1)`), ErrUnsupportedFileType},
		{"exe blocked", "run.exe", []byte{'M', 'Z', 0x90, 0x00}, ErrUnsupportedFileType},
		{"html disguised as txt", "evil.txt", []byte(`<html><body><script>alert(1)</script></body></html>`), ErrUnsupportedFileType},
		{"svg disguised as md", "evil.md", []byte(`  <svg onload=alert(1)>`), ErrUnsupportedFileType},
		{"binary disguised as txt", "bin.txt", []byte{0x00, 0x01, 0x02, 0x03}, ErrUnsupportedFileType},
		{"html disguised as png", "fake.png", []byte(`<html>not a png</html>`), ErrUnsupportedFileType},
		{"txt disguised as pdf", "fake.pdf", []byte(`not a pdf`), ErrUnsupportedFileType},
		{"invalid json", "bad.json", []byte(`{broken`), ErrUnsupportedFileType},
		{"txt disguised as docx", "fake.docx", []byte(`hello world`), ErrUnsupportedFileType},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ValidateFile(tc.filename, bytes.NewReader(tc.data), int64(len(tc.data)))
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("ValidateFile(%s) err = %v, want %v", tc.filename, err, tc.wantErr)
			}
		})
	}
}

func TestSanitizeFilenameAndContentDisposition(t *testing.T) {
	got, err := SanitizeFilename(`C:\Users\alice\..\..\secret "file"` + "\r\n.png")
	if err != nil {
		t.Fatalf("SanitizeFilename: %v", err)
	}
	if strings.ContainsAny(got, `/\"`+"\r\n") || !strings.HasSuffix(got, ".png") {
		t.Fatalf("unexpected sanitized filename: %q", got)
	}

	// Safe image with inline=true -> inline
	dImg := SafeContentDisposition(true, true, "preview shot.png")
	if !strings.HasPrefix(dImg, "inline; ") {
		t.Fatalf("expected inline disposition for image, got %q", dImg)
	}

	// Non-image even with inline=true -> MUST force attachment
	dPDF := SafeContentDisposition(true, false, "report.pdf")
	if !strings.HasPrefix(dPDF, "attachment; ") {
		t.Fatalf("expected forced attachment disposition for PDF, got %q", dPDF)
	}
}
