"""Unit tests for MODO localhost Vector-to-MySQL ingest receiver."""
from __future__ import annotations

import json
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import ingest_server  # noqa: E402


def test_parse_events_supports_array_object_and_ndjson():
    arr = ingest_server.parse_events(b'[{"vm":"usa","source":"metrics"}]')
    assert len(arr) == 1 and arr[0]["vm"] == "usa"

    obj = ingest_server.parse_events(b'{"vm":"jpa","source":"metrics"}')
    assert len(obj) == 1 and obj[0]["vm"] == "jpa"

    nd = ingest_server.parse_events(b'{"vm":"sga","source":"metrics"}\n{"vm":"cnc","source":"log_activity"}\n')
    assert [e["vm"] for e in nd] == ["sga", "cnc"]


def test_build_telemetry_rows_correlates_log_activity_first():
    tracker = ingest_server.LogActivityTracker(active_window_sec=180.0)
    regions = {"jpa": "ap-osaka", "usa": "us-ashburn"}
    # Metrics arrives BEFORE log_activity in same batch; tracker must still correlate!
    events = [
        {
            "vm": "jpa",
            "source": "metrics",
            "cpu": 12.345,
            "mem": 45.6,
            "mem_total_bytes": 1000,
            "mem_avail_bytes": 544,
            "disk": 20.1,
            "disk_total_gb": 50.0,
            "disk_used_gb": 10.05,
            "rx_bps": 4096.4,
            "tx_bps": 1024.6,
            "load1": 0.42,
            "uptime_s": 86400,
            "rtt_ms": 172,
        },
        {"vm": "jpa", "source": "log_activity", "log_count": 19},
        {"vm": "usa", "source": "metrics", "cpu": 150.0, "mem": -5.0, "disk": 15.0, "rtt_ms": 0},
    ]
    rows = ingest_server.build_telemetry_rows(events, tracker, regions, now=1000.0)
    assert len(rows) == 2

    jpa = rows[0]
    assert jpa["node_name"] == "jpa"
    assert jpa["host_ip"] == ""
    assert jpa["region"] == "ap-osaka"
    assert jpa["cpu_usage_percent"] == 12.35
    assert jpa["rtt_ms"] == 172
    assert jpa["scrape_duration_ms"] == 172
    assert jpa["logs_ok"] == 1
    assert jpa["log_events"] == 19
    assert jpa["status"] == "ONLINE"

    usa = rows[1]
    assert usa["cpu_usage_percent"] == 100.0
    assert usa["mem_usage_percent"] == 0.0
    assert usa["rtt_ms"] == 0
    assert usa["logs_ok"] == 0


def test_log_activity_tracker_prunes_expired_entries():
    tracker = ingest_server.LogActivityTracker(active_window_sec=60.0)
    tracker.record("jpa", 5, now=100.0)
    tracker.record("sga", 3, now=130.0)
    assert tracker.tracked_count(now=150.0) == 2
    assert tracker.tracked_count(now=170.0) == 1
    assert tracker.snapshot("jpa", now=170.0) == (0, 0)
    assert tracker.snapshot("sga", now=170.0) == (1, 3)


def test_http_server_auth_and_ingest():
    captured = []

    def fake_writer(rows):
        captured.extend(rows)
        return len(rows)

    server = ingest_server.create_server("127.0.0.1", 0, "secret-token", {"cnc": "ap-hongkong"}, writer=fake_writer)
    assert server.daemon_threads is True
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        # Health check works without auth (including query string)
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health?check=1", timeout=5) as resp:
            assert resp.status == 200
            assert json.loads(resp.read())["ok"] is True

        # Missing auth -> 401
        req_bad = urllib.request.Request(
            f"http://127.0.0.1:{port}/_ingest",
            data=b"[]",
            method="POST",
            headers={"Content-Type": "application/json"},
        )
        try:
            urllib.request.urlopen(req_bad, timeout=5)
            assert False, "expected 401"
        except urllib.error.HTTPError as err:
            assert err.code == 401

        # Valid auth -> 200 and row captured (including query string)
        payload = json.dumps([
            {"vm": "cnc", "source": "log_activity", "log_count": 4},
            {"vm": "cnc", "source": "metrics", "cpu": 2.5, "mem": 27.0, "disk": 17.5, "rtt_ms": 218},
        ]).encode()
        req_ok = urllib.request.Request(
            f"http://127.0.0.1:{port}/_ingest?batch=1",
            data=payload,
            method="POST",
            headers={"Content-Type": "application/json", "Authorization": "Bearer secret-token"},
        )
        with urllib.request.urlopen(req_ok, timeout=5) as resp:
            body = json.loads(resp.read())
            assert resp.status == 200
            assert body == {"ok": True, "inserted": 1}
        assert len(captured) == 1
        assert captured[0]["node_name"] == "cnc"
        assert captured[0]["region"] == "ap-hongkong"
        assert captured[0]["rtt_ms"] == 218
        assert captured[0]["logs_ok"] == 1
    finally:
        server.shutdown()
        server.server_close()
