package sync

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	MaxTitleLen       = 200
	MaxDescriptionLen = 50_000
	MaxCommentLen     = 10_000
	MaxLabelNameLen   = 50
)

var (
	hexColorRegex = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

	ErrForbiddenBoardWrite = errors.New("forbidden board write")
	ErrForbiddenComment    = errors.New("forbidden comment action")
	ErrForbiddenBoardRead  = errors.New("forbidden board read")
	ErrInvalidPayload      = errors.New("invalid operation payload")
	ErrClockTooStale       = errors.New("client HLC clock is too stale")
	ErrSyncHistoryExpired  = errors.New("sync history expired")
	ErrBoardNotFound       = errors.New("board not found")
	ErrCardNotFound        = errors.New("card not found")
)

// HistoryExpiredError carries watermark bounds for 410 Gone responses.
type HistoryExpiredError struct {
	MinSeq  int64
	LastSeq int64
}

func (e *HistoryExpiredError) Error() string {
	return fmt.Sprintf("sync history expired: minSeq=%d lastSeq=%d", e.MinSeq, e.LastSeq)
}

func (e *HistoryExpiredError) Unwrap() error {
	return ErrSyncHistoryExpired
}

// Optional tracks whether a JSON field was explicitly provided (including explicit null)
// vs omitted from the payload.
type Optional[T any] struct {
	Set   bool
	Value *T
}

// UnmarshalJSON distinguishes omitted fields (Set=false), explicit null (Set=true, Value=nil),
// and explicit values (Set=true, Value=&v).
func (o *Optional[T]) UnmarshalJSON(data []byte) error {
	o.Set = true
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		o.Value = nil
		return nil
	}
	var v T
	if err := json.Unmarshal(trimmed, &v); err != nil {
		return err
	}
	o.Value = &v
	return nil
}

func decodeStrictPayload(raw json.RawMessage, dst any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return fmt.Errorf("%w: empty payload", ErrInvalidPayload)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidPayload, err)
	}
	return nil
}

func validateTitle(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" || utf8.RuneCountInString(s) > MaxTitleLen {
		return "", fmt.Errorf("%w: title must be 1..%d characters", ErrInvalidPayload, MaxTitleLen)
	}
	return s, nil
}

func validateLabelName(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" || utf8.RuneCountInString(s) > MaxLabelNameLen {
		return "", fmt.Errorf("%w: label name must be 1..%d characters", ErrInvalidPayload, MaxLabelNameLen)
	}
	return s, nil
}

func validateDescription(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	if utf8.RuneCountInString(*raw) > MaxDescriptionLen {
		return nil, fmt.Errorf("%w: description exceeds %d characters", ErrInvalidPayload, MaxDescriptionLen)
	}
	v := *raw
	return &v, nil
}

func validateCommentBody(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" || utf8.RuneCountInString(s) > MaxCommentLen {
		return "", fmt.Errorf("%w: comment body must be 1..%d characters", ErrInvalidPayload, MaxCommentLen)
	}
	return s, nil
}

func validateRequiredHexColor(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if !hexColorRegex.MatchString(s) {
		return "", fmt.Errorf("%w: color must match ^#[0-9a-fA-F]{6}$", ErrInvalidPayload)
	}
	return s, nil
}

func validateOptionalHexColor(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*raw)
	if s == "" {
		return nil, nil
	}
	if !hexColorRegex.MatchString(s) {
		return nil, fmt.Errorf("%w: color must match ^#[0-9a-fA-F]{6}$", ErrInvalidPayload)
	}
	return &s, nil
}
