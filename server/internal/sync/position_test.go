package sync

import (
	"math"
	"testing"

	"github.com/google/uuid"
)

func TestIsValidPosition(t *testing.T) {
	if IsValidPosition(0) || IsValidPosition(-1) || IsValidPosition(math.NaN()) || IsValidPosition(math.Inf(1)) || IsValidPosition(math.Inf(-1)) {
		t.Fatal("invalid positions must be rejected")
	}
	if !IsValidPosition(0.00001) || !IsValidPosition(DefaultGap) {
		t.Fatal("positive finite positions must be accepted")
	}
}

func TestNeedsRebalanceAndCompute(t *testing.T) {
	id1, id2, id3 := uuid.New(), uuid.New(), uuid.New()

	wide := []PositionedItem{
		{ID: id1, Position: DefaultGap},
		{ID: id2, Position: DefaultGap * 2},
		{ID: id3, Position: DefaultGap * 3},
	}
	if NeedsRebalance(wide) {
		t.Fatal("well-spaced items must not need rebalance")
	}

	tight := []PositionedItem{
		{ID: id1, Position: 100.0},
		{ID: id2, Position: 100.00005},
		{ID: id3, Position: 200.0},
	}
	if !NeedsRebalance(tight) {
		t.Fatal("gap < 0.0001 must trigger rebalance")
	}

	lowStart := []PositionedItem{
		{ID: id1, Position: 0.00005},
		{ID: id2, Position: 65536.0},
	}
	if !NeedsRebalance(lowStart) {
		t.Fatal("first position < 0.0001 must trigger rebalance")
	}

	rebalanced := ComputeRebalancedPositions(tight)
	if len(rebalanced) != 3 {
		t.Fatalf("len = %d, want 3", len(rebalanced))
	}
	if rebalanced[0].ID != id1 || rebalanced[0].Position != 65536 ||
		rebalanced[1].ID != id2 || rebalanced[1].Position != 131072 ||
		rebalanced[2].ID != id3 || rebalanced[2].Position != 196608 {
		t.Fatalf("unexpected rebalanced positions: %+v", rebalanced)
	}
}
