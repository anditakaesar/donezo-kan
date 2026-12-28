package hlc

import (
	"errors"
	"testing"
)

func TestPackUnpackRoundTrip(t *testing.T) {
	cases := []struct {
		name string
		in   HLC
	}{
		{name: "zero", in: HLC{WallMs: 0, Counter: 0}},
		{name: "typical", in: HLC{WallMs: 1798385325000, Counter: 1}},
		{name: "max_counter", in: HLC{WallMs: 1798385325000, Counter: MaxCounter}},
		{name: "max_wall_and_counter", in: HLC{WallMs: MaxWallMs, Counter: MaxCounter}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			packed, err := tc.in.Pack()
			if err != nil {
				t.Fatalf("Pack() error = %v", err)
			}
			if packed < 0 {
				t.Fatalf("Pack() produced negative int64: %d", packed)
			}
			got, err := Unpack(packed)
			if err != nil {
				t.Fatalf("Unpack() error = %v", err)
			}
			if got != tc.in {
				t.Fatalf("round-trip mismatch: got %+v, want %+v", got, tc.in)
			}
		})
	}
}

func TestPackAndUnpackRejectInvalid(t *testing.T) {
	if _, err := (HLC{WallMs: -1, Counter: 0}).Pack(); !errors.Is(err, ErrInvalidHLC) {
		t.Fatalf("expected ErrInvalidHLC for negative wallMs, got %v", err)
	}
	if _, err := (HLC{WallMs: MaxWallMs + 1, Counter: 0}).Pack(); !errors.Is(err, ErrInvalidHLC) {
		t.Fatalf("expected ErrInvalidHLC for overflow wallMs, got %v", err)
	}
	if _, err := Unpack(-1); !errors.Is(err, ErrInvalidHLC) {
		t.Fatalf("expected ErrInvalidHLC for negative packed value, got %v", err)
	}
}

func TestParseAndString(t *testing.T) {
	valid := []struct {
		raw      string
		want     HLC
		wantForm string
	}{
		{raw: "0:0", want: HLC{WallMs: 0, Counter: 0}, wantForm: "0:00000"},
		{raw: "1798385325000:00001", want: HLC{WallMs: 1798385325000, Counter: 1}, wantForm: "1798385325000:00001"},
		{raw: "1798385325000:65535", want: HLC{WallMs: 1798385325000, Counter: 65535}, wantForm: "1798385325000:65535"},
	}

	for _, tc := range valid {
		got, err := Parse(tc.raw)
		if err != nil {
			t.Fatalf("Parse(%q) unexpected error: %v", tc.raw, err)
		}
		if got != tc.want {
			t.Fatalf("Parse(%q) = %+v, want %+v", tc.raw, got, tc.want)
		}
		if got.String() != tc.wantForm {
			t.Fatalf("String() = %q, want %q", got.String(), tc.wantForm)
		}
		packed, err := got.Pack()
		if err != nil {
			t.Fatalf("Pack() error = %v", err)
		}
		formatted, err := FormatPacked(packed)
		if err != nil || formatted != tc.wantForm {
			t.Fatalf("FormatPacked() = (%q, %v), want (%q, nil)", formatted, err, tc.wantForm)
		}
	}

	invalid := []string{
		"",
		"1798385325000",
		"1798385325000:",
		":00001",
		"1798385325000:1:2",
		"-100:00001",
		"+100:00001",
		"100:-1",
		"100:65536",
		"100:000001",
		"100:abc",
		" 100:1",
		"140737488355328:00000", // MaxWallMs + 1
	}

	for _, raw := range invalid {
		if _, err := Parse(raw); !errors.Is(err, ErrInvalidHLC) {
			t.Errorf("Parse(%q) expected ErrInvalidHLC, got %v", raw, err)
		}
	}
}

func TestClamp(t *testing.T) {
	const serverNow int64 = 1_800_000_000_000

	t.Run("within tolerance unchanged", func(t *testing.T) {
		in := HLC{WallMs: serverNow + MaxFutureSkewMs, Counter: 42}
		got, clamped, err := Clamp(in, serverNow)
		if err != nil {
			t.Fatalf("Clamp() error = %v", err)
		}
		if clamped {
			t.Fatalf("expected clamped=false at exact +5s boundary")
		}
		if got != in {
			t.Fatalf("got %+v, want %+v", got, in)
		}
	})

	t.Run("future skew beyond +5s clamped with counter 0", func(t *testing.T) {
		in := HLC{WallMs: serverNow + 60_000, Counter: 99}
		got, clamped, err := Clamp(in, serverNow)
		if err != nil {
			t.Fatalf("Clamp() error = %v", err)
		}
		if !clamped {
			t.Fatalf("expected clamped=true")
		}
		want := HLC{WallMs: serverNow + MaxFutureSkewMs, Counter: 0}
		if got != want {
			t.Fatalf("got %+v, want %+v", got, want)
		}
	})

	t.Run("exact 30-day past boundary allowed", func(t *testing.T) {
		in := HLC{WallMs: serverNow - MaxPastStaleMs, Counter: 7}
		got, clamped, err := Clamp(in, serverNow)
		if err != nil {
			t.Fatalf("Clamp() error = %v", err)
		}
		if clamped || got != in {
			t.Fatalf("got (%+v, %v), want (%+v, false)", got, clamped, in)
		}
	})

	t.Run("older than 30 days rejected with ErrClockTooStale", func(t *testing.T) {
		in := HLC{WallMs: serverNow - MaxPastStaleMs - 1, Counter: 0}
		_, _, err := Clamp(in, serverNow)
		if !errors.Is(err, ErrClockTooStale) {
			t.Fatalf("expected ErrClockTooStale, got %v", err)
		}
	})
}

func TestWinsAndOrdering(t *testing.T) {
	earlier, _ := (HLC{WallMs: 1_800_000_000_000, Counter: 1}).Pack()
	laterSameMs, _ := (HLC{WallMs: 1_800_000_000_000, Counter: 2}).Pack()
	laterNextMs, _ := (HLC{WallMs: 1_800_000_000_001, Counter: 0}).Pack()

	if !Wins(laterSameMs, "a:1", earlier, "z:9") {
		t.Fatal("higher counter in same ms must win")
	}
	if !Wins(laterNextMs, "a:1", laterSameMs, "z:9") {
		t.Fatal("higher wallMs must win")
	}
	if Wins(earlier, "z:9", laterSameMs, "a:1") {
		t.Fatal("lower HLC must lose")
	}
	if !Wins(earlier, "user-b:client-1", earlier, "user-a:client-9") {
		t.Fatal("lexicographically greater actorId must win tie")
	}
	if Wins(earlier, "user-a:client-1", earlier, "user-a:client-1") {
		t.Fatal("identical (hlc, actorId) must not strictly win")
	}
	if Compare(HLC{WallMs: 10, Counter: 1}, HLC{WallMs: 10, Counter: 2}) != -1 {
		t.Fatal("Compare counter ordering failed")
	}
}
