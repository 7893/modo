"""Unit tests for MODO maintenance retention and identifier safety."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import maintenance  # noqa: E402
import ml_precompute  # noqa: E402


def test_validate_sql_ident():
    assert maintenance.validate_sql_ident("modo_db", "db") == "modo_db"
    assert maintenance.validate_sql_ident("ML_SCHEMA_admin", "schema") == "ML_SCHEMA_admin"
    with pytest.raises(RuntimeError):
        maintenance.validate_sql_ident("modo_db; DROP TABLE x", "db")
    with pytest.raises(RuntimeError):
        maintenance.validate_sql_ident("", "db")


def test_prune_table_in_chunks_loops_until_drained():
    class FakeCursor:
        def __init__(self):
            self.calls = []
            self._counts = [50_000, 12_345]
            self.rowcount = 0

        def execute(self, sql, params):
            self.calls.append((sql, params))
            self.rowcount = self._counts.pop(0)

    cur = FakeCursor()
    deleted = maintenance.prune_table_in_chunks(cur, "vm_telemetry", days=60, chunk=50_000)
    assert deleted == 62_345
    assert len(cur.calls) == 2
    assert "UTC_TIMESTAMP()" in cur.calls[0][0]
    assert cur.calls[0][1] == (60, 50_000)


def test_run_prune_only_touches_vm_telemetry(monkeypatch):
    executed = []

    class FakeCursor:
        rowcount = 0

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql, params):
            executed.append((sql, params))
            self.rowcount = 0

    class FakeConn:
        def cursor(self):
            return FakeCursor()

        def close(self):
            pass

    monkeypatch.setattr(maintenance, "direct_connection", lambda read_timeout=180: FakeConn())
    result = maintenance.run_prune(60)
    assert result == {"deleted_raw": 0}
    assert len(executed) == 1
    assert "`vm_telemetry`" in executed[0][0]


def test_refresh_forecast_baseline_uses_atomic_transaction_and_rolls_back(monkeypatch):
    events = []

    class FakeCursor:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql, params=None):
            events.append(("execute", sql.strip().splitlines()[0]))

        def fetchall(self):
            return [
                {
                    "node_name": "node-jp",
                    "hour_of_day": 10,
                    "day_of_week": 2,
                    "cpu_usage_percent": 5.0,
                    "mem_usage_percent": 30.0,
                    "net_in_mb": 1.2,
                    "latency_ms": 170,
                }
            ]

        def executemany(self, sql, batch):
            events.append(("executemany", len(batch)))
            raise RuntimeError("simulated insert error")

    class FakeConn:
        def cursor(self):
            return FakeCursor()

        def autocommit(self, val):
            events.append(("autocommit", val))

        def commit(self):
            events.append(("commit",))

        def rollback(self):
            events.append(("rollback",))

        def close(self):
            events.append(("close",))

    monkeypatch.setattr(maintenance, "direct_connection", lambda read_timeout=600: FakeConn())
    with pytest.raises(RuntimeError, match="simulated insert error"):
        maintenance.refresh_forecast_baseline(lookback_days=7, train_ml=False)

    assert ("autocommit", False) in events
    assert ("execute", "DELETE FROM latency_forecast_train") in events
    assert ("rollback",) in events
    assert ("commit",) not in events
    assert ("autocommit", True) in events


def test_ml_precompute_parsers_and_horizon_slots():
    from datetime import datetime, timezone

    slots = ml_precompute.build_horizon_slots(datetime(2026, 12, 9, 10, 42, tzinfo=timezone.utc))
    assert len(slots) == 7
    assert slots[0]["h"] == 0 and slots[0]["hour_of_day"] == 10
    assert slots[6]["h"] == 6 and slots[6]["hour_of_day"] == 16
    assert slots[0]["day_of_week"] == 4  # Wednesday -> MySQL DAYOFWEEK = 4

    assert ml_precompute.parse_regression_result({"Prediction": 168.4}, "scrape_duration_ms") == 168.4
    assert (
        ml_precompute.parse_regression_result(
            {"Prediction": None, "ml_results": '{"predictions": {"net_bps": 4200.5}}'},
            "net_bps",
        )
        == 4200.5
    )

    flagged, score = ml_precompute.parse_anomaly_result(
        {"Prediction": 1, "ml_results": '{"predictions": {"is_anomaly": 1}, "probabilities": {"anomaly": 0.9124}}'}
    )
    assert flagged is True and score == 0.912

    flagged2, score2 = ml_precompute.parse_anomaly_result(
        {"Prediction": 0, "ml_results": '{"predictions": {"is_anomaly": 0}, "probabilities": {"normal": 0.96}}'}
    )
    assert flagged2 is False and score2 == 0.04


def test_run_rollup_upserts_hourly_then_daily(monkeypatch):
    calls = []

    class FakeCursor:
        def __init__(self):
            self.rowcount = 0

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def execute(self, sql, params=None):
            calls.append((sql.strip().splitlines()[0], params))
            self.rowcount = 14

    class FakeConn:
        def cursor(self):
            return FakeCursor()

        def close(self):
            pass

    monkeypatch.setattr(maintenance, "direct_connection", lambda read_timeout=180: FakeConn())
    out = maintenance.run_rollup(lookback_hours=48, lookback_days=3)
    assert out == {"hourly_affected": 14, "daily_affected": 14}
    assert calls[0][0] == "INSERT INTO vm_telemetry_hourly ("
    assert calls[0][1] == (48,)
    assert calls[1][0] == "INSERT INTO vm_telemetry_daily ("
    assert calls[1][1] == (3,)
