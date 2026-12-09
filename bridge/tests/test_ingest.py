"""Unit tests for MODO localhost Vector-to-MySQL ingest receiver."""
from __future__ import annotations

import gzip
import json
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import ingest_server  # noqa: E402


def test_parse_events_supports_array_object_and_ndjson():
    arr = ingest_server.parse_events(b'[{"vm":"hub-us","source":"metrics"}]')
    assert len(arr) == 1 and arr[0]["vm"] == "hub-us"

    obj = ingest_server.parse_events(b'{"vm":"node-jp","source":"metrics"}')
    assert len(obj) == 1 and obj[0]["vm"] == "node-jp"

    nd = ingest_server.parse_events(b'{"vm":"node-sg","source":"metrics"}\n{"vm":"node-cn","source":"log_activity"}\n')
    assert [e["vm"] for e in nd] == ["node-sg", "node-cn"]


def test_build_telemetry_rows_correlates_log_activity_first():
    tracker = ingest_server.LogActivityTracker(active_window_sec=180.0)
    regions = {"node-jp": "ap-tokyo", "hub-us": "us-ashburn"}
    # Metrics arrives BEFORE log_activity in same batch; tracker must still correlate!
    events = [
        {
            "vm": "node-jp",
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
        {"vm": "node-jp", "source": "log_activity", "log_count": 19},
        {"vm": "hub-us", "source": "metrics", "cpu": 150.0, "mem": -5.0, "disk": 15.0, "rtt_ms": 0},
    ]
    rows = ingest_server.build_telemetry_rows(events, tracker, regions, now=1000.0)
    assert len(rows) == 2

    node_jp = rows[0]
    assert node_jp["node_name"] == "node-jp"
    assert node_jp["host_ip"] == ""
    assert node_jp["region"] == "ap-tokyo"
    assert node_jp["cpu_usage_percent"] == 12.35
    assert node_jp["rtt_ms"] == 172
    assert node_jp["scrape_duration_ms"] == 172
    assert node_jp["logs_ok"] == 1
    assert node_jp["log_events"] == 19
    assert node_jp["status"] == "ONLINE"

    hub_us = rows[1]
    assert hub_us["cpu_usage_percent"] == 100.0
    assert hub_us["mem_usage_percent"] == 0.0
    assert hub_us["rtt_ms"] == 0
    assert hub_us["logs_ok"] == 0


def test_log_activity_tracker_prunes_expired_entries():
    tracker = ingest_server.LogActivityTracker(active_window_sec=60.0)
    tracker.record("node-jp", 5, now=100.0)
    tracker.record("node-sg", 3, now=130.0)
    assert tracker.tracked_count(now=150.0) == 2
    assert tracker.tracked_count(now=170.0) == 1
    assert tracker.snapshot("node-jp", now=170.0) == (0, 0)
    assert tracker.snapshot("node-sg", now=170.0) == (1, 3)


def test_http_server_auth_and_ingest():
    captured = []

    def fake_writer(rows):
        captured.extend(rows)
        return len(rows)

    server = ingest_server.create_server("127.0.0.1", 0, "secret-token", {"node-cn": "cn-beijing"}, writer=fake_writer)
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
            {"vm": "node-cn", "source": "log_activity", "log_count": 4},
            {"vm": "node-cn", "source": "metrics", "cpu": 2.5, "mem": 27.0, "disk": 17.5, "rtt_ms": 218},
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
        assert captured[0]["node_name"] == "node-cn"
        assert captured[0]["region"] == "cn-beijing"
        assert captured[0]["rtt_ms"] == 218
        assert captured[0]["logs_ok"] == 1

        # Gzip-compressed batch works transparently
        gz_payload = gzip.compress(
            json.dumps([{"vm": "node-cn", "source": "metrics", "cpu": 4.0, "mem": 25.0, "disk": 18.0, "rtt_ms": 205}]).encode()
        )
        req_gz = urllib.request.Request(
            f"http://127.0.0.1:{port}/_ingest",
            data=gz_payload,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Content-Encoding": "gzip",
                "Authorization": "Bearer secret-token",
            },
        )
        with urllib.request.urlopen(req_gz, timeout=5) as resp:
            assert resp.status == 200
            assert json.loads(resp.read()) == {"ok": True, "inserted": 1}

        # Chunked transfer encoding is explicitly rejected with 411 instead of silently dropping
        req_chunked = urllib.request.Request(
            f"http://127.0.0.1:{port}/_ingest",
            data=b"[]",
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Transfer-Encoding": "chunked",
                "Authorization": "Bearer secret-token",
            },
        )
        try:
            urllib.request.urlopen(req_chunked, timeout=5)
            assert False, "expected 411"
        except urllib.error.HTTPError as err:
            assert err.code == 411
    finally:
        server.shutdown()
        server.server_close()


def test_decode_body_enforces_gzip_decompression_limit():
    bomb = gzip.compress(b"a" * 2048)
    try:
        ingest_server.decode_body(bomb, "gzip", max_bytes=1024)
        assert False, "expected PayloadTooLargeError"
    except ingest_server.PayloadTooLargeError:
        pass


def test_extended_metrics_and_inventory_cache():
    tracker = ingest_server.LogActivityTracker()
    cache = ingest_server.NodeInventoryCache(refresh_sec=600.0)
    ev = [{
        "vm": "node-us", "source": "metrics", "cpu": 18.5, "cpu_iowait": 1.2, "cpu_steal": 0.4,
        "load1": 0.5, "load5": 0.45, "load15": 0.4, "mem": 42.0, "swap_pct": 3.5,
        "mem_total_bytes": 4_000_000_000, "disk": 25.0, "disk_total_gb": 50.0,
        "tcp_conns": 24, "net_err_sec": 0.1, "disk_read_bps": 4096, "disk_write_bps": 8192,
        "failed_units": 0, "uptime_s": 3600, "os": "Ubuntu 24.04", "kernel": "6.8.0", "arch": "aarch64", "cores": 4,
    }]
    rows = ingest_server.build_telemetry_rows(ev, tracker, {"node-us": "us-ashburn"}, now=2000.0)
    assert rows[0]["cpu_iowait"] == 1.2
    assert rows[0]["cpu_steal"] == 0.4
    assert rows[0]["swap_pct"] == 3.5
    assert rows[0]["tcp_conns"] == 24
    assert rows[0]["disk_write_bps"] == 8192
    assert rows[0]["failed_units"] == 0

    inv1 = ingest_server.build_inventory_rows(ev, cache, now=2000.0)
    assert len(inv1) == 1 and inv1[0]["cpu_cores"] == 4 and inv1[0]["arch"] == "aarch64"
    # Second call within refresh window with same metadata is throttled
    assert ingest_server.build_inventory_rows(ev, cache, now=2030.0) == []
    # Call after refresh window emits again
    assert len(ingest_server.build_inventory_rows(ev, cache, now=2700.0)) == 1
