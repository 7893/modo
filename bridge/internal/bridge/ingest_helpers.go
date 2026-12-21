package bridge

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	LogActiveWindowSec  = 3600.0
	InventoryRefreshSec = 600.0
)

var (
	VMNameRe      = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
	controlCharRe = regexp.MustCompile(`[\x00-\x1f\x7f]+`)
)

func nullableInt64(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullableFloat64(v *float64) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullableString(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func toFloat(val any) (float64, bool) {
	switch v := val.(type) {
	case nil:
		return 0, false
	case float64:
		return v, !math.IsNaN(v) && !math.IsInf(v, 0)
	case float32:
		f := float64(v)
		return f, !math.IsNaN(f) && !math.IsInf(f, 0)
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case json.Number:
		f, err := v.Float64()
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case string:
		if strings.TrimSpace(v) == "" {
			return 0, false
		}
		f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	default:
		return 0, false
	}
}

func finiteFloat(val any, def float64) float64 {
	if f, ok := toFloat(val); ok {
		return f
	}
	return def
}

func clamp(val, lo, hi float64) float64 {
	return max(lo, min(hi, val))
}

func roundDigits(val float64, digits int) float64 {
	pow := math.Pow10(digits)
	return math.Round(val*pow) / pow
}

func nonnegInt(val any, def int64) int64 {
	if n, ok := val.(json.Number); ok {
		if i, err := n.Int64(); err == nil {
			if i >= 0 {
				return i
			}
			return def
		}
	}
	f, ok := toFloat(val)
	if !ok {
		return def
	}
	out := int64(math.Round(f))
	if out >= 0 {
		return out
	}
	return def
}

func optionalFloat(val any, lo, hi float64, digits int) *float64 {
	if val == nil || val == "" {
		return nil
	}
	f, ok := toFloat(val)
	if !ok {
		return nil
	}
	out := roundDigits(clamp(f, lo, hi), digits)
	return &out
}

func optionalInt(val any, lo, hi int64) *int64 {
	if val == nil || val == "" {
		return nil
	}
	var out int64
	if n, ok := val.(json.Number); ok {
		if i, err := n.Int64(); err == nil {
			out = i
		} else if f, ok := toFloat(val); ok {
			out = int64(math.Round(f))
		} else {
			return nil
		}
	} else if f, ok := toFloat(val); ok {
		out = int64(math.Round(f))
	} else {
		return nil
	}
	if out < lo {
		return nil
	}
	if out > hi {
		out = hi
	}
	return &out
}

func optionalRTT(val any) *int64 {
	if val == nil || val == "" {
		return nil
	}
	f, ok := toFloat(val)
	if !ok {
		return nil
	}
	out := int64(math.Round(f))
	if out < 0 || out > 60_000 {
		return nil
	}
	return &out
}

func cleanStr(val any, maxLen int) string {
	if val == nil {
		return ""
	}
	s := strings.TrimSpace(controlCharRe.ReplaceAllString(fmt.Sprint(val), " "))
	if len(s) > maxLen {
		return s[:maxLen]
	}
	return s
}

func strField(ev map[string]any, key string) string {
	v, ok := ev[key]
	if !ok || v == nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(fmt.Sprint(v)))
}

func nowSeconds(now float64) float64 {
	if now > 0 {
		return now
	}
	return float64(time.Now().UnixNano()) / 1e9
}

type logEntry struct {
	seenAt float64
	count  int64
}

// LogActivityTracker is a thread-safe in-memory tracker of recent per-VM log activity.
type LogActivityTracker struct {
	window float64
	mu     sync.Mutex
	state  map[string]logEntry
}

func NewLogActivityTracker(activeWindowSec float64) *LogActivityTracker {
	if activeWindowSec <= 0 {
		activeWindowSec = LogActiveWindowSec
	}
	return &LogActivityTracker{
		window: activeWindowSec,
		state:  make(map[string]logEntry),
	}
}

func (t *LogActivityTracker) pruneLocked(ts float64) {
	for vm, entry := range t.state {
		if ts-entry.seenAt > t.window {
			delete(t.state, vm)
		}
	}
}

func (t *LogActivityTracker) Record(vm string, count int64, now float64) {
	if count < 0 {
		count = 0
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pruneLocked(now)
	t.state[vm] = logEntry{seenAt: now, count: count}
}

func (t *LogActivityTracker) Snapshot(vm string, now float64) (int, int64) {
	t.mu.Lock()
	entry, ok := t.state[vm]
	t.mu.Unlock()
	if !ok {
		return 0, 0
	}
	if now-entry.seenAt <= t.window && entry.count > 0 {
		return 1, entry.count
	}
	return 0, 0
}

func (t *LogActivityTracker) TrackedCount(now float64) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pruneLocked(now)
	return len(t.state)
}

type inventorySig struct {
	osName        string
	kernel        string
	arch          string
	coresSet      bool
	cores         int64
	memSet        bool
	memTotalBytes int64
	diskSet       bool
	diskTotalGB   float64
}

type inventoryEntry struct {
	seenAt float64
	sig    inventorySig
}

// NodeInventoryCache throttles node_inventory upserts unless metadata changes or refresh window elapses.
type NodeInventoryCache struct {
	refresh float64
	mu      sync.Mutex
	seen    map[string]inventoryEntry
}

func NewNodeInventoryCache(refreshSec float64) *NodeInventoryCache {
	if refreshSec <= 0 {
		refreshSec = InventoryRefreshSec
	}
	return &NodeInventoryCache{
		refresh: refreshSec,
		seen:    make(map[string]inventoryEntry),
	}
}

func (c *NodeInventoryCache) ShouldUpsert(row InventoryRow, now float64) bool {
	sig := inventorySig{
		osName: row.OSName,
		kernel: row.Kernel,
		arch:   row.Arch,
	}
	if row.CPUCores != nil {
		sig.coresSet = true
		sig.cores = *row.CPUCores
	}
	if row.MemTotalBytes != nil {
		sig.memSet = true
		sig.memTotalBytes = *row.MemTotalBytes
	}
	if row.DiskTotalGB != nil {
		sig.diskSet = true
		sig.diskTotalGB = *row.DiskTotalGB
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if prev, ok := c.seen[row.NodeName]; ok && prev.sig == sig && (now-prev.seenAt) < c.refresh {
		return false
	}
	c.seen[row.NodeName] = inventoryEntry{seenAt: now, sig: sig}
	return true
}
