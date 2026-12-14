"""Zero-daemon maintenance CLI: bounded telemetry retention and forecast baseline/ML refresh."""
from __future__ import annotations

import argparse
import logging
import os
import re
import sys
from pathlib import Path

from dotenv import load_dotenv

from db import direct_connection
from ml_precompute import precompute_forecasts_and_anomalies

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("modo-maint")

SQL_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

AGGREGATE_FORECAST_SQL = """
WITH ranked AS (
    SELECT
        node_name,
        HOUR(recorded_at)      AS hour_of_day,
        DAYOFWEEK(recorded_at) AS day_of_week,
        cpu_usage_percent,
        mem_usage_percent,
        CASE WHEN logs_ok IS NOT NULL THEN net_in_bytes_sec END AS net_in_bytes_sec,
        rtt_ms                 AS target_latency,
        ROW_NUMBER() OVER (
            PARTITION BY node_name, HOUR(recorded_at), DAYOFWEEK(recorded_at)
            ORDER BY rtt_ms
        ) AS rn,
        COUNT(*) OVER (
            PARTITION BY node_name, HOUR(recorded_at), DAYOFWEEK(recorded_at)
        ) AS cnt
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL %s DAY
      AND status = 'ONLINE'
      AND rtt_ms IS NOT NULL
      AND rtt_ms > 0
)
SELECT
    node_name,
    hour_of_day,
    day_of_week,
    ROUND(AVG(cpu_usage_percent), 2)            AS cpu_usage_percent,
    ROUND(AVG(mem_usage_percent), 2)            AS mem_usage_percent,
    ROUND(AVG(net_in_bytes_sec) / 1000000.0, 2) AS net_in_mb,
    ROUND(
        COALESCE(
            AVG(CASE WHEN cnt >= 10
                      AND rn >  cnt * 0.1
                      AND rn <= cnt * 0.9
                     THEN target_latency END),
            AVG(target_latency)
        )
    )                                           AS latency_ms
FROM ranked
GROUP BY node_name, hour_of_day, day_of_week
"""


def validate_sql_ident(value: str, label: str) -> str:
    if not value or not SQL_IDENT_RE.fullmatch(value):
        raise RuntimeError(f"Invalid SQL identifier for {label}: {value!r}")
    return value


def prune_table_in_chunks(cur, table: str, days: int, chunk: int = 50_000) -> int:
    """Delete rows older than N days in bounded batches to avoid long table locks."""
    validate_sql_ident(table, "table")
    total = 0
    while True:
        cur.execute(
            f"DELETE FROM `{table}` WHERE recorded_at < UTC_TIMESTAMP() - INTERVAL %s DAY LIMIT %s",
            (days, chunk),
        )
        deleted = cur.rowcount or 0
        total += deleted
        if deleted < chunk:
            break
    return total


ROLLUP_HOURLY_SQL = """
INSERT INTO vm_telemetry_hourly (
    node_name, hour_bucket, sample_count, online_count,
    cpu_avg, cpu_max, cpu_min, cpu_stddev,
    mem_avg, mem_max, disk_avg, disk_max,
    latency_avg, latency_max, latency_p95
)
SELECT * FROM (
    WITH ranked AS (
        SELECT
            node_name,
            FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at) / 3600) * 3600) AS hour_bucket,
            status,
            cpu_usage_percent,
            mem_usage_percent,
            disk_usage_percent,
            rtt_ms,
            CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN
                ROW_NUMBER() OVER (
                    PARTITION BY node_name, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at) / 3600) * 3600),
                                 (rtt_ms IS NOT NULL AND rtt_ms >= 0)
                    ORDER BY rtt_ms
                )
            END AS rtt_rn,
            SUM(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN 1 ELSE 0 END) OVER (
                PARTITION BY node_name, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at) / 3600) * 3600)
            ) AS rtt_cnt
        FROM vm_telemetry
        WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL %s HOUR
          AND recorded_at < FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(UTC_TIMESTAMP()) / 3600) * 3600)
    )
    SELECT
        node_name,
        hour_bucket,
        COUNT(*) AS sample_count,
        SUM(CASE WHEN status = 'ONLINE' THEN 1 ELSE 0 END) AS online_count,
        ROUND(AVG(cpu_usage_percent), 2) AS cpu_avg,
        ROUND(MAX(cpu_usage_percent), 2) AS cpu_max,
        ROUND(MIN(cpu_usage_percent), 2) AS cpu_min,
        ROUND(STDDEV_POP(cpu_usage_percent), 2) AS cpu_stddev,
        ROUND(AVG(mem_usage_percent), 2) AS mem_avg,
        ROUND(MAX(mem_usage_percent), 2) AS mem_max,
        ROUND(AVG(disk_usage_percent), 2) AS disk_avg,
        ROUND(MAX(disk_usage_percent), 2) AS disk_max,
        ROUND(AVG(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms END)) AS latency_avg,
        MAX(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms END) AS latency_max,
        MAX(CASE WHEN rtt_cnt > 0 AND rtt_rn = CEIL(rtt_cnt * 0.95) THEN rtt_ms END) AS latency_p95
    FROM ranked
    GROUP BY node_name, hour_bucket
) AS nr
ON DUPLICATE KEY UPDATE
    sample_count = nr.sample_count,
    online_count = nr.online_count,
    cpu_avg = nr.cpu_avg,
    cpu_max = nr.cpu_max,
    cpu_min = nr.cpu_min,
    cpu_stddev = nr.cpu_stddev,
    mem_avg = nr.mem_avg,
    mem_max = nr.mem_max,
    disk_avg = nr.disk_avg,
    disk_max = nr.disk_max,
    latency_avg = nr.latency_avg,
    latency_max = nr.latency_max,
    latency_p95 = nr.latency_p95
"""

ROLLUP_DAILY_SQL = """
INSERT INTO vm_telemetry_daily (
    node_name, day_bucket, sample_count, online_ratio,
    cpu_avg, cpu_max, mem_avg, mem_max,
    disk_avg, disk_max, latency_avg, latency_max
)
SELECT * FROM (
    SELECT
        node_name,
        DATE(hour_bucket) AS day_bucket,
        SUM(sample_count) AS sample_count,
        ROUND(SUM(online_count) / NULLIF(SUM(sample_count), 0), 4) AS online_ratio,
        ROUND(AVG(cpu_avg), 2) AS cpu_avg,
        ROUND(MAX(cpu_max), 2) AS cpu_max,
        ROUND(AVG(mem_avg), 2) AS mem_avg,
        ROUND(MAX(mem_max), 2) AS mem_max,
        ROUND(AVG(disk_avg), 2) AS disk_avg,
        ROUND(MAX(disk_max), 2) AS disk_max,
        ROUND(AVG(latency_avg)) AS latency_avg,
        MAX(latency_max) AS latency_max
    FROM vm_telemetry_hourly
    WHERE hour_bucket >= DATE_SUB(UTC_DATE(), INTERVAL %s DAY)
      AND hour_bucket < UTC_DATE()
    GROUP BY node_name, DATE(hour_bucket)
) AS nr
ON DUPLICATE KEY UPDATE
    sample_count = nr.sample_count,
    online_ratio = nr.online_ratio,
    cpu_avg = nr.cpu_avg,
    cpu_max = nr.cpu_max,
    mem_avg = nr.mem_avg,
    mem_max = nr.mem_max,
    disk_avg = nr.disk_avg,
    disk_max = nr.disk_max,
    latency_avg = nr.latency_avg,
    latency_max = nr.latency_max
"""


def run_rollup(lookback_hours: int = 48, lookback_days: int = 3) -> dict[str, int]:
    """Upsert completed UTC hours and days into permanent rollup tables."""
    conn = direct_connection(read_timeout=180)
    try:
        with conn.cursor() as cur:
            cur.execute(ROLLUP_HOURLY_SQL, (lookback_hours,))
            hourly_affected = cur.rowcount or 0
            cur.execute(ROLLUP_DAILY_SQL, (lookback_days,))
            daily_affected = cur.rowcount or 0
        logger.info("Rolled up history (hourly_affected=%d, daily_affected=%d)", hourly_affected, daily_affected)
        return {"hourly_affected": hourly_affected, "daily_affected": daily_affected}
    finally:
        conn.close()


def run_prune(retention_days: int) -> dict[str, int]:
    """Prune expired rows from vm_telemetry."""
    conn = direct_connection(read_timeout=180)
    try:
        with conn.cursor() as cur:
            raw_del = prune_table_in_chunks(cur, "vm_telemetry", retention_days)
        logger.info("Pruned %d telemetry rows (>%dd)", raw_del, retention_days)
        return {"deleted_raw": raw_del}
    finally:
        conn.close()


def refresh_forecast_baseline(
    lookback_days: int = 30,
    train_ml: bool = True,
    precompute: bool = True,
) -> dict:
    """Rebuild latency_forecast_train and precompute multi-metric HeatWave ML forecasts/anomalies."""
    database = validate_sql_ident(os.getenv("MYSQL_DATABASE", "modo"), "MYSQL_DATABASE")
    mysql_user = os.getenv("MYSQL_USER", "")
    ml_schema = os.getenv("MYSQL_ML_SCHEMA") or (f"ML_SCHEMA_{mysql_user}" if mysql_user else "")
    if ml_schema:
        validate_sql_ident(ml_schema, "MYSQL_ML_SCHEMA")
    conn = direct_connection(read_timeout=600)
    try:
        with conn.cursor() as cur:
            cur.execute(AGGREGATE_FORECAST_SQL, (lookback_days,))
            rows = cur.fetchall()
            if not rows:
                logger.warning("No valid rtt_ms rows found in last %d days; keeping existing baseline", lookback_days)
                return {"baseline_rows": 0, "ml_trained": False}

            batch = [
                (
                    r["node_name"],
                    int(r["hour_of_day"]),
                    int(r["day_of_week"]),
                    float(r["cpu_usage_percent"] or 0.0),
                    float(r["mem_usage_percent"] or 0.0),
                    float(r["net_in_mb"] or 0.0),
                    int(r["latency_ms"] or 0),
                )
                for r in rows
            ]
            conn.autocommit(False)
            try:
                cur.execute("DELETE FROM latency_forecast_train")
                cur.executemany(
                    """
                    INSERT INTO latency_forecast_train
                    (node_name, hour_of_day, day_of_week, cpu_usage_percent, mem_usage_percent, net_in_mb, scrape_duration_ms)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    batch,
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.autocommit(True)
            logger.info("Refreshed latency_forecast_train with %d aggregated rows", len(batch))

        pre = (
            precompute_forecasts_and_anomalies(
                conn, database, ml_schema, lookback_days=lookback_days, retrain_ml=train_ml
            )
            if precompute
            else {"forecast_rows": 0, "anomaly_rows": 0, "engine": "statistical-baseline"}
        )
        return {
            "baseline_rows": len(batch),
            "ml_trained": pre["engine"] == "heatwave-ml",
            "forecast_rows": pre["forecast_rows"],
            "anomaly_rows": pre["anomaly_rows"],
            "engine": pre["engine"],
        }
    finally:
        conn.close()


def run_precompute_only(lookback_days: int = 30) -> dict:
    """Fast hourly refresh of precomputed RTT/NET/MEM forecasts and ML anomalies."""
    database = validate_sql_ident(os.getenv("MYSQL_DATABASE", "modo"), "MYSQL_DATABASE")
    mysql_user = os.getenv("MYSQL_USER", "")
    ml_schema = os.getenv("MYSQL_ML_SCHEMA") or (f"ML_SCHEMA_{mysql_user}" if mysql_user else "")
    if ml_schema:
        validate_sql_ident(ml_schema, "MYSQL_ML_SCHEMA")
    conn = direct_connection(read_timeout=600)
    try:
        return precompute_forecasts_and_anomalies(
            conn, database, ml_schema, lookback_days=lookback_days, retrain_ml=False
        )
    finally:
        conn.close()


def main() -> int:
    root = Path(__file__).resolve().parents[2]
    load_dotenv(root / ".env")
    load_dotenv()

    parser = argparse.ArgumentParser(description="MODO MySQL maintenance and forecast refresh")
    parser.add_argument("--rollup", action="store_true", help="Roll up completed hours/days into permanent history tables")
    parser.add_argument("--prune", action="store_true", help="Prune telemetry older than retention days")
    parser.add_argument("--refresh-forecast", action="store_true", help="Refresh baselines, retrain HeatWave ML & precompute")
    parser.add_argument("--precompute", action="store_true", help="Fast hourly precompute of RTT/NET/MEM forecasts & anomalies")
    parser.add_argument("--all", action="store_true", help="Run rollup, prune, baseline refresh, ML retrain, and precompute")
    parser.add_argument("--retention-days", type=int, default=int(os.getenv("RETENTION_DAYS", "60")))
    parser.add_argument("--lookback-days", type=int, default=30)
    args = parser.parse_args()

    if not (args.rollup or args.prune or args.refresh_forecast or args.precompute or args.all):
        parser.error("Specify --rollup, --prune, --refresh-forecast, --precompute, or --all")

    if args.rollup or args.all:
        run_rollup()
    if args.prune or args.all:
        run_prune(max(7, args.retention_days))
    if args.refresh_forecast or args.all:
        refresh_forecast_baseline(lookback_days=max(1, args.lookback_days), train_ml=True, precompute=True)
    elif args.precompute:
        run_precompute_only(lookback_days=max(1, args.lookback_days))
    return 0


if __name__ == "__main__":
    sys.exit(main())
