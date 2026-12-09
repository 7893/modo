"""Lightweight localhost HTTP receiver bridging Vector batches into MySQL."""
from __future__ import annotations

import gzip
import hmac
import io
import json
import logging
import os
import signal
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from dotenv import load_dotenv

from db import db_connection
from ingest_rows import (
    INSERT_TELEMETRY_SQL,
    LOG_ACTIVE_WINDOW_SEC,
    UPSERT_INVENTORY_SQL,
    VM_NAME_RE,
    LogActivityTracker,
    NodeInventoryCache,
    build_inventory_rows,
    build_telemetry_rows,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("modo-ingest")

MAX_BODY_BYTES = 2 * 1024 * 1024

__all__ = [
    "INSERT_TELEMETRY_SQL",
    "LOG_ACTIVE_WINDOW_SEC",
    "UPSERT_INVENTORY_SQL",
    "VM_NAME_RE",
    "LogActivityTracker",
    "NodeInventoryCache",
    "PayloadTooLargeError",
    "build_inventory_rows",
    "build_telemetry_rows",
    "create_server",
    "decode_body",
    "insert_rows",
    "load_ingest_token",
    "load_region_map",
    "parse_events",
    "verify_bearer",
]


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


def insert_rows(rows: list[dict[str, Any]], inv_rows: list[dict[str, Any]] | None = None) -> int:
    """Bulk-insert normalized telemetry rows and optional inventory upserts into MySQL."""
    if not rows and not inv_rows:
        return 0
    with db_connection() as conn:
        with conn.cursor() as cur:
            if rows:
                cur.executemany(INSERT_TELEMETRY_SQL, rows)
            if inv_rows:
                cur.executemany(UPSERT_INVENTORY_SQL, inv_rows)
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
    inv_cache = NodeInventoryCache()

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
            inv_rows = build_inventory_rows(events, inv_cache)
            try:
                inserted = writer(rows, inv_rows) if writer is insert_rows else writer(rows)
            except Exception as exc:
                logger.error("MySQL batch insert failed: %s", exc)
                self._send_json(503, {"error": "database unavailable"})
                return
            logger.info("Ingested %d telemetry rows (%d inv, %d raw)", inserted, len(inv_rows), len(events))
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
