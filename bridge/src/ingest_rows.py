"""Telemetry row normalization, log-activity correlation, and throttled node inventory."""
from __future__ import annotations

import math
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any

LOG_ACTIVE_WINDOW_SEC = 3600.0
INVENTORY_REFRESH_SEC = 600.0
VM_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")

INSERT_TELEMETRY_SQL = """
INSERT INTO vm_telemetry (
    node_name, host_ip, region, cpu_usage_percent,
    mem_total_bytes, mem_available_bytes, mem_usage_percent,
    disk_usage_percent, net_in_bytes_sec, net_out_bytes_sec,
    scrape_duration_ms, rtt_ms, status,
    load1, uptime_s, disk_total_gb, disk_used_gb, logs_ok, log_events,
    cpu_iowait, cpu_steal, load5, load15, swap_pct,
    tcp_conns, net_err_sec, disk_read_bps, disk_write_bps, failed_units
) VALUES (
    %(node_name)s, %(host_ip)s, %(region)s, %(cpu_usage_percent)s,
    %(mem_total_bytes)s, %(mem_available_bytes)s, %(mem_usage_percent)s,
    %(disk_usage_percent)s, %(net_in_bytes_sec)s, %(net_out_bytes_sec)s,
    %(scrape_duration_ms)s, %(rtt_ms)s, %(status)s,
    %(load1)s, %(uptime_s)s, %(disk_total_gb)s, %(disk_used_gb)s,
    %(logs_ok)s, %(log_events)s,
    %(cpu_iowait)s, %(cpu_steal)s, %(load5)s, %(load15)s, %(swap_pct)s,
    %(tcp_conns)s, %(net_err_sec)s, %(disk_read_bps)s, %(disk_write_bps)s, %(failed_units)s
)
"""

UPSERT_INVENTORY_SQL = """
INSERT INTO node_inventory (
    node_name, os_name, kernel, arch, cpu_cores,
    mem_total_bytes, disk_total_gb, boot_at, updated_at
) VALUES (
    %(node_name)s, %(os_name)s, %(kernel)s, %(arch)s, %(cpu_cores)s,
    %(mem_total_bytes)s, %(disk_total_gb)s, %(boot_at)s, UTC_TIMESTAMP()
)
ON DUPLICATE KEY UPDATE
    os_name = VALUES(os_name),
    kernel = VALUES(kernel),
    arch = VALUES(arch),
    cpu_cores = VALUES(cpu_cores),
    mem_total_bytes = VALUES(mem_total_bytes),
    disk_total_gb = VALUES(disk_total_gb),
    boot_at = VALUES(boot_at),
    updated_at = UTC_TIMESTAMP()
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


def _optional_float(val: Any, lo: float = 0.0, hi: float = 1e12, digits: int = 2) -> float | None:
    if val is None or val == "":
        return None
    try:
        out = float(val)
        if not math.isfinite(out):
            return None
        return round(_clamp(out, lo, hi), digits)
    except (TypeError, ValueError):
        return None


def _optional_int(val: Any, lo: int = 0, hi: int = 2**62) -> int | None:
    if val is None or val == "":
        return None
    try:
        out = int(round(float(val)))
        return max(lo, min(hi, out)) if out >= lo else None
    except (TypeError, ValueError):
        return None


def _optional_rtt(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        out = int(round(float(val)))
        return out if 0 <= out <= 60_000 else None
    except (TypeError, ValueError):
        return None


def _clean_str(val: Any, max_len: int) -> str:
    if val is None:
        return ""
    return re.sub(r"[\x00-\x1f\x7f]+", " ", str(val)).strip()[:max_len]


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


class NodeInventoryCache:
    """Throttle node_inventory upserts unless metadata changes or refresh window elapses."""

    def __init__(self, refresh_sec: float = INVENTORY_REFRESH_SEC) -> None:
        self._refresh = refresh_sec
        self._lock = threading.Lock()
        self._seen: dict[str, tuple[float, tuple[Any, ...]]] = {}

    def should_upsert(self, row: dict[str, Any], now: float | None = None) -> bool:
        ts = time.time() if now is None else now
        sig = (
            row["os_name"], row["kernel"], row["arch"],
            row["cpu_cores"], row["mem_total_bytes"], row["disk_total_gb"],
        )
        with self._lock:
            prev = self._seen.get(row["node_name"])
            if prev and prev[1] == sig and (ts - prev[0]) < self._refresh:
                return False
            self._seen[row["node_name"]] = (ts, sig)
            return True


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
                "cpu_iowait": _optional_float(ev.get("cpu_iowait"), 0.0, 100.0),
                "cpu_steal": _optional_float(ev.get("cpu_steal"), 0.0, 100.0),
                "load5": _optional_float(ev.get("load5"), 0.0, 1000.0),
                "load15": _optional_float(ev.get("load15"), 0.0, 1000.0),
                "swap_pct": _optional_float(ev.get("swap_pct"), 0.0, 100.0),
                "tcp_conns": _optional_int(ev.get("tcp_conns"), 0, 1_000_000),
                "net_err_sec": _optional_float(ev.get("net_err_sec"), 0.0, 1e9),
                "disk_read_bps": _optional_int(ev.get("disk_read_bps"), 0, 10**15),
                "disk_write_bps": _optional_int(ev.get("disk_write_bps"), 0, 10**15),
                "failed_units": _optional_int(ev.get("failed_units"), 0, 10_000),
            }
        )
    return rows


def build_inventory_rows(
    events: list[dict[str, Any]],
    cache: NodeInventoryCache,
    now: float | None = None,
) -> list[dict[str, Any]]:
    """Extract throttled node_inventory upsert rows from metrics events with host metadata."""
    ts = time.time() if now is None else now
    now_dt = datetime.fromtimestamp(ts, tz=timezone.utc)
    rows: list[dict[str, Any]] = []
    for ev in events:
        if str(ev.get("source", "")).strip().lower() != "metrics":
            continue
        vm = str(ev.get("vm", "")).strip().lower()
        if not VM_NAME_RE.match(vm):
            continue
        os_name = _clean_str(ev.get("os"), 64)
        kernel = _clean_str(ev.get("kernel"), 64)
        arch = _clean_str(ev.get("arch"), 32)
        cores = _optional_int(ev.get("cores"), 1, 4096)
        if not (os_name or kernel or arch or cores):
            continue
        uptime_s = _nonneg_int(ev.get("uptime_s"), 0)
        boot_at = (now_dt - timedelta(seconds=uptime_s)).strftime("%Y-%m-%d %H:%M:%S") if uptime_s > 0 else None
        row = {
            "node_name": vm,
            "os_name": os_name,
            "kernel": kernel,
            "arch": arch,
            "cpu_cores": cores,
            "mem_total_bytes": _nonneg_int(ev.get("mem_total_bytes"), 0) or None,
            "disk_total_gb": _optional_float(ev.get("disk_total_gb"), 0.0, 1e7),
            "boot_at": boot_at,
        }
        if cache.should_upsert(row, now=ts):
            rows.append(row)
    return rows
