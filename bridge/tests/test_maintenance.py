"""Unit tests for MODO maintenance retention and identifier safety."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import maintenance  # noqa: E402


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
