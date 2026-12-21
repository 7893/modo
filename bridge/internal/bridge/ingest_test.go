package bridge

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestParseEventsSupportsArrayObjectAndNDJSON(t *testing.T) {
	arr, err := ParseEvents([]byte(`[{"vm":"hub-us","source":"metrics"}]`))
	if err != nil || len(arr) != 1 || arr[0]["vm"] != "hub-us" {
		t.Fatalf("array parse failed: %v %+v", err, arr)
	}

	obj, err := ParseEvents([]byte(`{"vm":"node-jp","source":"metrics"}`))
	if err != nil || len(obj) != 1 || obj[0]["vm"] != "node-jp" {
		t.Fatalf("object parse failed: %v %+v", err, obj)
	}

	nd, err := ParseEvents([]byte("{\"vm\":\"node-sg\",\"source\":\"metrics\"}\n{\"vm\":\"node-cn\",\"source\":\"log_activity\"}\n"))
	if err != nil || len(nd) != 2 || nd[0]["vm"] != "node-sg" || nd[1]["vm"] != "node-cn" {
		t.Fatalf("ndjson parse failed: %v %+v", err, nd)
	}
}

func TestBuildTelemetryRowsCorrelatesLogActivityFirst(t *testing.T) {
	tracker := NewLogActivityTracker(180.0)
	regions := map[string]string{"node-jp": "ap-tokyo", "hub-us": "us-ashburn"}
	events := []map[string]any{
		{
			"vm": "node-jp", "source": "metrics", "cpu": 12.345, "mem": 45.6,
			"mem_total_bytes": 1000, "mem_avail_bytes": 544, "disk": 20.1,
			"disk_total_gb": 50.0, "disk_used_gb": 10.05, "rx_bps": 4096.4,
			"tx_bps": 1024.6, "load1": 0.42, "uptime_s": 86400, "rtt_ms": 172,
		},
		{"vm": "node-jp", "source": "log_activity", "log_count": 19},
		{"vm": "hub-us", "source": "metrics", "cpu": 150.0, "mem": -5.0, "disk": 15.0, "rtt_ms": 0},
	}

	rows := BuildTelemetryRows(events, tracker, regions, 1000.0)
	if len(rows) != 2 {
		t.Fatalf("expected 2 rows, got %d", len(rows))
	}

	jp := rows[0]
	if jp.NodeName != "node-jp" || jp.HostIP != "" || jp.Region != "ap-tokyo" {
		t.Fatalf("unexpected identity fields: %+v", jp)
	}
	if jp.CPUUsagePercent != 12.35 || jp.RTTMs == nil || *jp.RTTMs != 172 || jp.ScrapeDurationMs != 172 {
		t.Fatalf("unexpected cpu/rtt fields: %+v", jp)
	}
	if jp.LogsOK != 1 || jp.LogEvents != 19 || jp.Status != "ONLINE" {
		t.Fatalf("unexpected log correlation: %+v", jp)
	}

	us := rows[1]
	if us.CPUUsagePercent != 100.0 || us.MemUsagePercent != 0.0 || us.RTTMs == nil || *us.RTTMs != 0 || us.LogsOK != 0 {
		t.Fatalf("unexpected clamped hub-us fields: %+v", us)
	}
}

func TestLogActivityTrackerPrunesExpiredEntries(t *testing.T) {
	tracker := NewLogActivityTracker(60.0)
	tracker.Record("node-jp", 5, 100.0)
	tracker.Record("node-sg", 3, 130.0)
	if got := tracker.TrackedCount(150.0); got != 2 {
		t.Fatalf("expected 2 tracked, got %d", got)
	}
	if got := tracker.TrackedCount(170.0); got != 1 {
		t.Fatalf("expected 1 tracked after expiry, got %d", got)
	}
	if ok, cnt := tracker.Snapshot("node-jp", 170.0); ok != 0 || cnt != 0 {
		t.Fatalf("expected expired node-jp (0,0), got (%d,%d)", ok, cnt)
	}
	if ok, cnt := tracker.Snapshot("node-sg", 170.0); ok != 1 || cnt != 3 {
		t.Fatalf("expected active node-sg (1,3), got (%d,%d)", ok, cnt)
	}
}

func TestHTTPServerAuthAndIngest(t *testing.T) {
	var mu sync.Mutex
	var captured []TelemetryRow
	writer := func(_ context.Context, rows []TelemetryRow, _ []InventoryRow) (int, error) {
		mu.Lock()
		defer mu.Unlock()
		captured = append(captured, rows...)
		return len(rows), nil
	}

	ts := httptest.NewServer(NewIngestHandler("secret-token", map[string]string{"node-cn": "cn-beijing"}, writer))
	defer ts.Close()

	// Health check works without auth (including query string).
	resp, err := http.Get(ts.URL + "/health?check=1")
	if err != nil {
		t.Fatalf("health GET failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var health map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil || health["ok"] != true {
		t.Fatalf("unexpected health body: %v %+v", err, health)
	}

	// Missing auth -> 401.
	reqBad, _ := http.NewRequest(http.MethodPost, ts.URL+"/_ingest", strings.NewReader("[]"))
	respBad, err := http.DefaultClient.Do(reqBad)
	if err != nil {
		t.Fatalf("unauth POST failed: %v", err)
	}
	respBad.Body.Close()
	if respBad.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", respBad.StatusCode)
	}

	// Valid auth -> 200 and row captured.
	payload := `[{"vm":"node-cn","source":"log_activity","log_count":4},{"vm":"node-cn","source":"metrics","cpu":2.5,"mem":27.0,"disk":17.5,"rtt_ms":218}]`
	reqOK, _ := http.NewRequest(http.MethodPost, ts.URL+"/_ingest?batch=1", strings.NewReader(payload))
	reqOK.Header.Set("Content-Type", "application/json")
	reqOK.Header.Set("Authorization", "Bearer secret-token")
	respOK, err := http.DefaultClient.Do(reqOK)
	if err != nil {
		t.Fatalf("valid POST failed: %v", err)
	}
	var body map[string]any
	_ = json.NewDecoder(respOK.Body).Decode(&body)
	respOK.Body.Close()
	if respOK.StatusCode != http.StatusOK || body["ok"] != true || body["inserted"] != float64(1) {
		t.Fatalf("unexpected ingest response: %d %+v", respOK.StatusCode, body)
	}

	mu.Lock()
	if len(captured) != 1 || captured[0].NodeName != "node-cn" || captured[0].Region != "cn-beijing" ||
		captured[0].RTTMs == nil || *captured[0].RTTMs != 218 || captured[0].LogsOK != 1 {
		t.Fatalf("unexpected captured row: %+v", captured)
	}
	mu.Unlock()

	// Gzip-compressed batch works transparently.
	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	_, _ = gw.Write([]byte(`[{"vm":"node-cn","source":"metrics","cpu":4.0,"mem":25.0,"disk":18.0,"rtt_ms":205}]`))
	_ = gw.Close()
	reqGZ, _ := http.NewRequest(http.MethodPost, ts.URL+"/_ingest", bytes.NewReader(gzBuf.Bytes()))
	reqGZ.Header.Set("Content-Type", "application/json")
	reqGZ.Header.Set("Content-Encoding", "gzip")
	reqGZ.Header.Set("Authorization", "Bearer secret-token")
	respGZ, err := http.DefaultClient.Do(reqGZ)
	if err != nil {
		t.Fatalf("gzip POST failed: %v", err)
	}
	respGZ.Body.Close()
	if respGZ.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for gzip, got %d", respGZ.StatusCode)
	}

	// Chunked transfer encoding is explicitly rejected with 411.
	reqChunked := httptest.NewRequest(http.MethodPost, "/_ingest", strings.NewReader("[]"))
	reqChunked.TransferEncoding = []string{"chunked"}
	reqChunked.Header.Set("Authorization", "Bearer secret-token")
	rec := httptest.NewRecorder()
	NewIngestHandler("secret-token", nil, writer).ServeHTTP(rec, reqChunked)
	if rec.Code != http.StatusLengthRequired {
		t.Fatalf("expected 411 for chunked, got %d", rec.Code)
	}
}

func TestDecodeBodyEnforcesGzipLimit(t *testing.T) {
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	_, _ = gw.Write(bytes.Repeat([]byte("a"), 2048))
	_ = gw.Close()
	_, err := DecodeBody(buf.Bytes(), "gzip", 1024)
	if !errors.Is(err, ErrPayloadTooLarge) {
		t.Fatalf("expected ErrPayloadTooLarge, got %v", err)
	}
}

func TestExtendedMetricsAndInventoryCache(t *testing.T) {
	tracker := NewLogActivityTracker(LogActiveWindowSec)
	cache := NewNodeInventoryCache(600.0)
	ev := []map[string]any{{
		"vm": "node-us", "source": "metrics", "cpu": 18.5, "cpu_iowait": 1.2, "cpu_steal": 0.4,
		"load1": 0.5, "load5": 0.45, "load15": 0.4, "mem": 42.0, "swap_pct": 3.5,
		"mem_total_bytes": int64(4_000_000_000), "disk": 25.0, "disk_total_gb": 50.0,
		"tcp_conns": 24, "net_err_sec": 0.1, "disk_read_bps": 4096, "disk_write_bps": 8192,
		"failed_units": 0, "uptime_s": 3600, "os": "Ubuntu 24.04", "kernel": "6.8.0", "arch": "aarch64", "cores": 4,
	}}
	rows := BuildTelemetryRows(ev, tracker, map[string]string{"node-us": "us-ashburn"}, 2000.0)
	if len(rows) != 1 {
		t.Fatalf("expected 1 row, got %d", len(rows))
	}
	r := rows[0]
	if r.CPUIOWait == nil || *r.CPUIOWait != 1.2 || r.CPUSteal == nil || *r.CPUSteal != 0.4 ||
		r.SwapPct == nil || *r.SwapPct != 3.5 || r.TCPConns == nil || *r.TCPConns != 24 ||
		r.DiskWriteBps == nil || *r.DiskWriteBps != 8192 || r.FailedUnits == nil || *r.FailedUnits != 0 {
		t.Fatalf("unexpected extended metrics: %+v", r)
	}

	inv1 := BuildInventoryRows(ev, cache, 2000.0)
	if len(inv1) != 1 || inv1[0].CPUCores == nil || *inv1[0].CPUCores != 4 || inv1[0].Arch != "aarch64" {
		t.Fatalf("unexpected inventory row: %+v", inv1)
	}
	if inv2 := BuildInventoryRows(ev, cache, 2030.0); len(inv2) != 0 {
		t.Fatalf("expected throttled inventory, got %+v", inv2)
	}
	if inv3 := BuildInventoryRows(ev, cache, 2700.0); len(inv3) != 1 {
		t.Fatalf("expected inventory after refresh window, got %+v", inv3)
	}
}
