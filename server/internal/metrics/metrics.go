package metrics

import (
	"fmt"
	"net/http"
	"sync/atomic"
)

// Registry holds lock-free atomic counters and gauges exposed in Prometheus text format
// on the internal loopback metrics endpoint (127.0.0.1:9090/metrics).
type Registry struct {
	wsConnections   atomic.Int64
	wsSubscriptions atomic.Int64

	opsWon              atomic.Int64
	opsLWWStale         atomic.Int64
	opsAlreadyProcessed atomic.Int64
	opsForbidden        atomic.Int64
	opsError            atomic.Int64

	rebalances atomic.Int64
	hlcClamped atomic.Int64

	gcProcessedOps atomic.Int64
	gcBoardEvents  atomic.Int64
	gcTombstones   atomic.Int64
	gcSessions     atomic.Int64
	gcAuthTokens   atomic.Int64
}

// NewRegistry constructs a new Registry.
func NewRegistry() *Registry {
	return &Registry{}
}

// OnWSConnect increments active WebSocket connections.
func (r *Registry) OnWSConnect() { r.wsConnections.Add(1) }

// OnWSDisconnect decrements active WebSocket connections.
func (r *Registry) OnWSDisconnect() { r.wsConnections.Add(-1) }

// OnWSSubscribe increments active board subscriptions.
func (r *Registry) OnWSSubscribe() { r.wsSubscriptions.Add(1) }

// OnWSUnsubscribe decrements active board subscriptions.
func (r *Registry) OnWSUnsubscribe() { r.wsSubscriptions.Add(-1) }

// OnOpOutcome records a board sync /ops outcome (implements sync.Observer).
func (r *Registry) OnOpOutcome(outcome string) {
	switch outcome {
	case "won":
		r.opsWon.Add(1)
	case "lww_stale":
		r.opsLWWStale.Add(1)
	case "already_processed":
		r.opsAlreadyProcessed.Add(1)
	case "forbidden":
		r.opsForbidden.Add(1)
	default:
		r.opsError.Add(1)
	}
}

// OnHLCClamped records a server-side future clock-skew clamp (implements sync.Observer).
func (r *Registry) OnHLCClamped() { r.hlcClamped.Add(1) }

// OnRebalance records a fractional position rebalance (implements sync.Observer).
func (r *Registry) OnRebalance() { r.rebalances.Add(1) }

// OnGCPruned records rows pruned by the background GC worker (implements gc.Observer).
func (r *Registry) OnGCPruned(category string, count int64) {
	if count <= 0 {
		return
	}
	switch category {
	case "processed_ops":
		r.gcProcessedOps.Add(count)
	case "board_events":
		r.gcBoardEvents.Add(count)
	case "tombstones":
		r.gcTombstones.Add(count)
	case "user_sessions":
		r.gcSessions.Add(count)
	case "auth_tokens":
		r.gcAuthTokens.Add(count)
	}
}

// Handler returns an http.Handler serving Prometheus text exposition format.
func (r *Registry) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		fmt.Fprintf(w, "# HELP kanban_ws_connections Active multiplexed WebSocket connections.\n# TYPE kanban_ws_connections gauge\nkanban_ws_connections %d\n", r.wsConnections.Load())
		fmt.Fprintf(w, "# HELP kanban_ws_board_subscriptions Active board WebSocket subscriptions.\n# TYPE kanban_ws_board_subscriptions gauge\nkanban_ws_board_subscriptions %d\n", r.wsSubscriptions.Load())
		fmt.Fprintf(w, "# HELP kanban_sync_ops_total Total board sync /ops outcomes.\n# TYPE kanban_sync_ops_total counter\n")
		fmt.Fprintf(w, "kanban_sync_ops_total{outcome=\"won\"} %d\n", r.opsWon.Load())
		fmt.Fprintf(w, "kanban_sync_ops_total{outcome=\"lww_stale\"} %d\n", r.opsLWWStale.Load())
		fmt.Fprintf(w, "kanban_sync_ops_total{outcome=\"already_processed\"} %d\n", r.opsAlreadyProcessed.Load())
		fmt.Fprintf(w, "kanban_sync_ops_total{outcome=\"forbidden\"} %d\n", r.opsForbidden.Load())
		fmt.Fprintf(w, "kanban_sync_ops_total{outcome=\"error\"} %d\n", r.opsError.Load())
		fmt.Fprintf(w, "# HELP kanban_sync_rebalances_total Total fractional position rebalances.\n# TYPE kanban_sync_rebalances_total counter\nkanban_sync_rebalances_total %d\n", r.rebalances.Load())
		fmt.Fprintf(w, "# HELP kanban_sync_hlc_clamped_total Total client HLC timestamps clamped for future skew.\n# TYPE kanban_sync_hlc_clamped_total counter\nkanban_sync_hlc_clamped_total %d\n", r.hlcClamped.Load())
		fmt.Fprintf(w, "# HELP kanban_gc_pruned_rows_total Total rows pruned by background GC.\n# TYPE kanban_gc_pruned_rows_total counter\n")
		fmt.Fprintf(w, "kanban_gc_pruned_rows_total{category=\"processed_ops\"} %d\n", r.gcProcessedOps.Load())
		fmt.Fprintf(w, "kanban_gc_pruned_rows_total{category=\"board_events\"} %d\n", r.gcBoardEvents.Load())
		fmt.Fprintf(w, "kanban_gc_pruned_rows_total{category=\"tombstones\"} %d\n", r.gcTombstones.Load())
		fmt.Fprintf(w, "kanban_gc_pruned_rows_total{category=\"user_sessions\"} %d\n", r.gcSessions.Load())
		fmt.Fprintf(w, "kanban_gc_pruned_rows_total{category=\"auth_tokens\"} %d\n", r.gcAuthTokens.Load())
	})
}
