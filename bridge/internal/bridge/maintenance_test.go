package bridge

import (
	"context"
	"database/sql"
	"strings"
	"testing"
	"time"
)

type fakeResult struct {
	affected int64
}

func (f fakeResult) LastInsertId() (int64, error) { return 0, nil }
func (f fakeResult) RowsAffected() (int64, error) { return f.affected, nil }

type fakeExecCall struct {
	sql  string
	args []any
}

type fakeExecutor struct {
	calls  []fakeExecCall
	counts []int64
}

func (f *fakeExecutor) ExecContext(_ context.Context, query string, args ...any) (sql.Result, error) {
	f.calls = append(f.calls, fakeExecCall{sql: query, args: args})
	var n int64
	if len(f.counts) > 0 {
		n = f.counts[0]
		f.counts = f.counts[1:]
	}
	return fakeResult{affected: n}, nil
}

func TestValidateSQLIdent(t *testing.T) {
	if got, err := ValidateSQLIdent("modo", "db"); err != nil || got != "modo" {
		t.Fatalf("expected valid modo, got %q %v", got, err)
	}
	if got, err := ValidateSQLIdent("ML_SCHEMA_admin", "schema"); err != nil || got != "ML_SCHEMA_admin" {
		t.Fatalf("expected valid ML_SCHEMA_admin, got %q %v", got, err)
	}
	if _, err := ValidateSQLIdent("modo; DROP TABLE x", "db"); err == nil {
		t.Fatalf("expected error on injection identifier")
	}
	if _, err := ValidateSQLIdent("", "db"); err == nil {
		t.Fatalf("expected error on empty identifier")
	}
}

func TestPruneTableInChunksLoopsUntilDrained(t *testing.T) {
	exec := &fakeExecutor{counts: []int64{50_000, 12_345}}
	deleted, err := PruneTableInChunks(context.Background(), exec, "vm_telemetry", 60, 50_000)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if deleted != 62_345 {
		t.Fatalf("expected 62345 deleted, got %d", deleted)
	}
	if len(exec.calls) != 2 {
		t.Fatalf("expected 2 delete calls, got %d", len(exec.calls))
	}
	if !strings.Contains(exec.calls[0].sql, "UTC_TIMESTAMP()") || !strings.Contains(exec.calls[0].sql, "`vm_telemetry`") {
		t.Fatalf("unexpected delete SQL: %s", exec.calls[0].sql)
	}
	if len(exec.calls[0].args) != 2 || exec.calls[0].args[0] != 60 || exec.calls[0].args[1] != 50_000 {
		t.Fatalf("unexpected delete args: %+v", exec.calls[0].args)
	}
}

func TestRunRollupOnUpsertsHourlyThenDaily(t *testing.T) {
	exec := &fakeExecutor{counts: []int64{14, 14}}
	res, err := RunRollupOn(context.Background(), exec, 48, 3)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.HourlyAffected != 14 || res.DailyAffected != 14 {
		t.Fatalf("unexpected rollup result: %+v", res)
	}
	if len(exec.calls) != 2 {
		t.Fatalf("expected 2 rollup calls, got %d", len(exec.calls))
	}
	if !strings.HasPrefix(strings.TrimSpace(exec.calls[0].sql), "INSERT INTO vm_telemetry_hourly (") || exec.calls[0].args[0] != 48 {
		t.Fatalf("unexpected hourly rollup call: %+v", exec.calls[0])
	}
	if !strings.HasPrefix(strings.TrimSpace(exec.calls[1].sql), "INSERT INTO vm_telemetry_daily (") || exec.calls[1].args[0] != 3 {
		t.Fatalf("unexpected daily rollup call: %+v", exec.calls[1])
	}
}

func TestMLPrecomputeParsersAndHorizonSlots(t *testing.T) {
	slots := BuildHorizonSlots(time.Date(2026, 12, 9, 10, 42, 0, 0, time.UTC))
	if len(slots) != 7 {
		t.Fatalf("expected 7 horizon slots, got %d", len(slots))
	}
	if slots[0].H != 0 || slots[0].HourOfDay != 10 || slots[0].DayOfWeek != 4 {
		t.Fatalf("unexpected slot 0: %+v", slots[0])
	}
	if slots[6].H != 6 || slots[6].HourOfDay != 16 {
		t.Fatalf("unexpected slot 6: %+v", slots[6])
	}

	if v, ok := ParseRegressionResult(168.4, nil, "scrape_duration_ms"); !ok || v != 168.4 {
		t.Fatalf("expected 168.4, got %v %v", v, ok)
	}
	if v, ok := ParseRegressionResult(nil, `{"predictions": {"net_bps": 4200.5}}`, "net_bps"); !ok || v != 4200.5 {
		t.Fatalf("expected 4200.5, got %v %v", v, ok)
	}

	flagged, score := ParseAnomalyResult(1, `{"predictions": {"is_anomaly": 1}, "probabilities": {"anomaly": 0.9124}}`)
	if !flagged || score != 0.912 {
		t.Fatalf("expected (true, 0.912), got (%v, %v)", flagged, score)
	}

	flagged2, score2 := ParseAnomalyResult(0, `{"predictions": {"is_anomaly": 0}, "probabilities": {"normal": 0.96}}`)
	if flagged2 || score2 != 0.04 {
		t.Fatalf("expected (false, 0.04), got (%v, %v)", flagged2, score2)
	}
}
