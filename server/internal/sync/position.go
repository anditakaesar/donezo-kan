package sync

import (
	"math"

	"github.com/google/uuid"
)

const (
	// DefaultGap is the standard spacing between sibling items (65536).
	DefaultGap = 65536.0
	// MinGap triggers an automatic in-transaction rebalance when adjacent positions fall below this threshold.
	MinGap = 0.0001
)

// PositionedItem represents an entity ID and its fractional position for gap checks and rebalancing.
type PositionedItem struct {
	ID       uuid.UUID `json:"id"`
	Position float64   `json:"position"`
}

// IsValidPosition returns true iff pos is finite and strictly greater than 0.
func IsValidPosition(pos float64) bool {
	return !math.IsNaN(pos) && !math.IsInf(pos, 0) && pos > 0
}

// NeedsRebalance returns true if any adjacent pair in an already position-ordered slice
// has a gap strictly less than MinGap (0.0001), or if the first item is below MinGap.
func NeedsRebalance(sorted []PositionedItem) bool {
	if len(sorted) == 0 {
		return false
	}
	if sorted[0].Position < MinGap {
		return true
	}
	for i := 1; i < len(sorted); i++ {
		if sorted[i].Position-sorted[i-1].Position < MinGap {
			return true
		}
	}
	return false
}

// ComputeRebalancedPositions assigns fresh 65536 * (i + 1) positions while preserving order.
func ComputeRebalancedPositions(sorted []PositionedItem) []PositionedItem {
	out := make([]PositionedItem, len(sorted))
	for i, item := range sorted {
		out[i] = PositionedItem{
			ID:       item.ID,
			Position: DefaultGap * float64(i+1),
		}
	}
	return out
}
