"""Lightweight localhost HTTP receiver bridging Vector batches into MySQL."""
from __future__ import annotations

import gzip
import hmac
import io
import json
import logging
import math
import os
import re
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from dotenv import load_dotenv

from db import db_connection

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("modo-ingest")

MAX_BODY_BYTES = 2 * 1024 * 1024
LOG_ACTIVE_WINDOW_SEC = 3600.0
VM_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")

INSERT_TELEMETRY_SQL = """
INSERT INTO vm_telemetry (
    node_name, host_ip, region, cpu_usage_percent,
    mem_total_bytes, mem_available_bytes, mem_usage_percent,
    disk_usage_percent, net_in_bytes_sec, net_out_bytes_sec,
    scrape_duration_ms, rtt_ms, status,
    load1, uptime_s, disk_total_gb, disk_used_gb, logs_ok, log_events
) VALUES (
    %(node_name)s, %(host_ip)s, %(region)s, %(cpu_usage_percent)s,
    %(mem_total_bytes)s, %(mem_available_bytes)s, %(mem_usage_percent)s,
    %(disk_usage_percent)s, %(net_in_bytes_sec)s, %(net_out_bytes_sec)s,
    %(scrape_duration_ms)s, %(rtt_ms)s, %(status)s,
    %(load1)s, %(uptime_s)s, %(disk_total_gb)s, %(disk_used_gb)s,
    %(logs_ok)s, %(log_events)s
)
"""


def _finite_float(val: Any, default: float = 0.0) -> float:
    try:
        out = float(val)
        return out if math.isfinite(out) else default
    except (TypeError, ValueError):
        return default


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _nonneg_int(val: Any, default: int = 0) -> int:
    try:
        out = int(round(float(val)))
        return out if out >= 0 else default
    except (TypeError, ValueError):
        return default


def _optional_rtt(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        out = int(round(float(val)))
        return out if 0 <= out <= 60_000 else None
    except (TypeError, ValueError):
        return None


def load_region_map(config_path: str | None) -> dict[str, str]:
    """Load node_name -> region lookup from JSON config if present."""
    if not config_path:
        return {}
    path = Path(config_path)
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    regions: dict[str, str] = {}
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict) and item.get("name"):
                regions[str(item["name"]).lower()] = str(item.get("region", ""))[:32]
    return regions


def load_ingest_token() -> str:
    """Read bearer token from INGEST_TOKEN or INGEST_TOKEN_FILE."""
    token = os.getenv("INGEST_TOKEN", "").strip()
    if token:
        return token
    token_file = os.getenv("INGEST_TOKEN_FILE", "").strip()
    if token_file and Path(token_file).is_file():
        return Path(token_file).read_text(encoding="utf-8").strip()
    return ""


def verify_bearer(auth_header: str | None, expected_token: str) -> bool:
    """Constant-time bearer token check."""
    if not expected_token or not auth_header:
        return False
    prefix = "Bearer "
    if not auth_header.startswith(prefix):
        return False
    provided = auth_header[len(prefix):].strip()
    return hmac.compare_digest(provided, expected_token)


class LogActivityTracker:
    """Thread-safe in-memory tracker of recent per-VM log activity."""

    def __init__(self, active_window_sec: float = LOG_ACTIVE_WINDOW_SEC) -> None:
        self._window = active_window_sec
        self._lock = threading.Lock()
        self._state: dict[str, tuple[float, int]] = {}

    def _prune_locked(self, ts: float) -> None:
        expired = [vm for vm, (seen_at, _) in self._state.items() if ts - seen_at > self._window]
        for vm in expired:
            del self._state[vm]

    def record(self, vm: str, count: int, now: float | None = None) -> None:
        ts = time.time() if now is None else now
        with self._lock:
            self._prune_locked(ts)
            self._state[vm] = (ts, max(0, count))

    def snapshot(self, vm: str, now: float | None = None) -> tuple[int, int]:
        ts = time.time() if now is None else now
        with self._lock:
            entry = self._state.get(vm)
        if not entry:
            return (0, 0)
        seen_at, count = entry
        if ts - seen_at <= self._window and count > 0:
            return (1, count)
        return (0, 0)

    def tracked_count(self, now: float | None = None) -> int:
        ts = time.time() if now is None else now
        with self._lock:
            self._prune_locked(ts)
            return len(self._state)


class PayloadTooLargeError(ValueError):
    """Raised when an encoded or decompressed payload exceeds MAX_BODY_BYTES."""


def decode_body(raw_body: bytes, content_encoding: str | None, max_bytes: int = MAX_BODY_BYTES) -> bytes:
    """Decode optional gzip request bodies with a hard decompression ceiling."""
    encoding = (content_encoding or "").strip().lower()
    if not encoding or encoding == "identity":
        return raw_body
    if encoding != "gzip":
        raise ValueError(f"unsupported content-encoding: {encoding}")
    with gzip.GzipFile(fileobj=io.BytesIO(raw_body)) as gz:
        out = gz.read(max_bytes + 1)
    if len(out) > max_bytes:
        raise PayloadTooLargeError("decompressed payload too large")
    return out


def parse_events(raw_body: bytes) -> list[dict[str, Any]]:
    """Decode a JSON array, JSON object, or NDJSON batch from Vector."""
    text = raw_body.decode("utf-8").strip()
    if not text:
        return []
    try:
        parsed = json.loads(text)
        if isinstance(parsed, list):
            return [e for e in parsed if isinstance(e, dict)]
        if isinstance(parsed, dict):
            return [parsed]
        return []
    except json.JSONDecodeError:
        events: list[dict[str, Any]] = []
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            item = json.loads(line)
            if isinstance(item, dict):
                events.append(item)
        return events


def build_telemetry_rows(
    events: list[dict[str, Any]],
    tracker: LogActivityTracker,
    region_map: dict[str, str],
    now: float | None = None,
) -> list[dict[str, Any]]:
    """Update log activity first, then normalize metrics events into SQL rows."""
    ts = time.time() if now is None else now
    metric_events: list[dict[str, Any]] = []
    for ev in events:
        vm = str(ev.get("vm", "")).strip().lower()
        if not VM_NAME_RE.match(vm):
            continue
        source = str(ev.get("source", "")).strip().lower()
        if source == "log_activity":
            tracker.record(vm, _nonneg_int(ev.get("log_count"), 0), now=ts)
        elif source == "metrics":
            metric_events.append(ev)

    rows: list[dict[str, Any]] = []
    for ev in metric_events:
        vm = str(ev.get("vm", "")).strip().lower()
        logs_ok, log_events = tracker.snapshot(vm, now=ts)
        rtt_ms = _optional_rtt(ev.get("rtt_ms"))
        rows.append(
            {
                "node_name": vm,
                "host_ip": "",
                "region": region_map.get(vm, ""),
                "cpu_usage_percent": round(_clamp(_finite_float(ev.get("cpu")), 0.0, 100.0), 2),
                "mem_total_bytes": _nonneg_int(ev.get("mem_total_bytes"), 0),
                "mem_available_bytes": _nonneg_int(ev.get("mem_avail_bytes"), 0),
                "mem_usage_percent": round(_clamp(_finite_float(ev.get("mem")), 0.0, 100.0), 2),
                "disk_usage_percent": round(_clamp(_finite_float(ev.get("disk")), 0.0, 100.0), 2),
                "net_in_bytes_sec": _nonneg_int(ev.get("rx_bps"), 0),
                "net_out_bytes_sec": _nonneg_int(ev.get("tx_bps"), 0),
                "scrape_duration_ms": rtt_ms if rtt_ms is not None else 0,
                "rtt_ms": rtt_ms,
                "status": "ONLINE",
                "load1": round(max(0.0, _finite_float(ev.get("load1"))), 2),
                "uptime_s": _nonneg_int(ev.get("uptime_s"), 0),
                "disk_total_gb": round(max(0.0, _finite_float(ev.get("disk_total_gb"))), 2),
                "disk_used_gb": round(max(0.0, _finite_float(ev.get("disk_used_gb"))), 2),
                "logs_ok": logs_ok,
                "log_events": log_events,
            }
        )
    return rows


def insert_rows(rows: list[dict[str, Any]]) -> int:
    """Bulk-insert normalized telemetry rows into MySQL."""
    if not rows:
        return 0
    with db_connection() as conn:
        with conn.cursor() as cur:
            cur.executemany(INSERT_TELEMETRY_SQL, rows)
    return len(rows)


def create_server(
    bind: str,
    port: int,
    token: str,
    region_map: dict[str, str],
    writer=insert_rows,
) -> ThreadingHTTPServer:
    """Create the localhost ingest HTTP server."""
    tracker = LogActivityTracker()

    class IngestHandler(BaseHTTPRequestHandler):
        timeout = 15

        def log_message(self, fmt: str, *args: Any) -> None:
            logger.debug("%s - " + fmt, self.address_string(), *args)

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if urlsplit(self.path).path == "/health":
                self._send_json(200, {"ok": True, "tracked_logs": tracker.tracked_count()})
                return
            self._send_json(404, {"error": "not found"})

        def do_POST(self) -> None:
            if urlsplit(self.path).path != "/_ingest":
                self._send_json(404, {"error": "not found"})
                return
            if not verify_bearer(self.headers.get("Authorization"), token):
                self._send_json(401, {"error": "unauthorized"})
                return
            transfer_encoding = (self.headers.get("Transfer-Encoding") or "").lower()
            if "chunked" in transfer_encoding:
                self._send_json(411, {"error": "chunked transfer encoding not supported"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(400, {"error": "invalid content-length"})
                return
            if length < 0 or length > MAX_BODY_BYTES:
                self._send_json(413, {"error": "payload too large"})
                return
            raw = self.rfile.read(length) if length else b""
            try:
                decoded = decode_body(raw, self.headers.get("Content-Encoding"))
                events = parse_events(decoded)
            except PayloadTooLargeError:
                self._send_json(413, {"error": "payload too large"})
                return
            except (UnicodeDecodeError, json.JSONDecodeError, OSError, EOFError, ValueError):
                self._send_json(400, {"error": "invalid payload"})
                return
            rows = build_telemetry_rows(events, tracker, region_map)
            try:
                inserted = writer(rows)
            except Exception as exc:
                logger.error("MySQL batch insert failed: %s", exc)
                self._send_json(503, {"error": "database unavailable"})
                return
            logger.info("Ingested %d telemetry rows (%d raw events)", inserted, len(events))
            self._send_json(200, {"ok": True, "inserted": inserted})

    server = ThreadingHTTPServer((bind, port), IngestHandler)
    server.daemon_threads = True
    return server


def main() -> int:
    root = Path(__file__).resolve().parents[2]
    load_dotenv(root / ".env")
    load_dotenv()

    bind = os.getenv("INGEST_BIND", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.getenv("INGEST_PORT", "8120"))
    token = load_ingest_token()
    if not token:
        logger.error("INGEST_TOKEN or INGEST_TOKEN_FILE must be configured")
        return 1

    cfg_path = os.getenv("NODES_CONFIG_PATH") or str(root / "bridge" / "config" / "nodes.json")
    region_map = load_region_map(cfg_path)
    server = create_server(bind, port, token, region_map)

    def _stop(_signum: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    logger.info("MODO local ingest listening on %s:%d (%d node regions)", bind, port, len(region_map))
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
