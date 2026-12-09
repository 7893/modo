"""Zero-daemon maintenance CLI: bounded telemetry retention and forecast baseline/ML refresh."""
from __future__ import annotations

import argparse
import logging
import os
import re
import sys
import time
from pathlib import Path

from dotenv import load_dotenv

from db import direct_connection

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("modo-maint")

SQL_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
MODEL_HANDLE = "MODO_LATENCY_FORECAST"

AGGREGATE_FORECAST_SQL = """
WITH ranked AS (
    SELECT
        node_name,
        HOUR(recorded_at)      AS hour_of_day,
        DAYOFWEEK(recorded_at) AS day_of_week,
        cpu_usage_percent,
        mem_usage_percent,
        net_in_bytes_sec,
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


def refresh_forecast_baseline(lookback_days: int = 30, train_ml: bool = True) -> dict:
    """Rebuild latency_forecast_train from real RTT data and retrain HeatWave ML if enabled."""
    database = validate_sql_ident(os.getenv("MYSQL_DATABASE", "modo_db"), "MYSQL_DATABASE")
    mysql_user = os.getenv("MYSQL_USER", "")
    ml_schema = os.getenv("MYSQL_ML_SCHEMA") or (f"ML_SCHEMA_{mysql_user}" if mysql_user else "")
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

            ml_trained = False
            if train_ml:
                cur.execute("SHOW GLOBAL STATUS LIKE 'rapid_ml_status'")
                status_row = cur.fetchone()
                if status_row and status_row.get("Value") == "ON":
                    validate_sql_ident(ml_schema, "MYSQL_ML_SCHEMA")
                    train_table = f"{database}.latency_forecast_train"
                    try:
                        cur.execute("CALL sys.ML_MODEL_UNLOAD(%s)", (MODEL_HANDLE,))
                    except Exception:
                        pass
                    try:
                        cur.execute(
                            f"DELETE FROM `{ml_schema}`.MODEL_CATALOG WHERE model_handle = %s",
                            (MODEL_HANDLE,),
                        )
                    except Exception:
                        pass
                    t0 = time.time()
                    cur.execute("SET @model_handle = %s", (MODEL_HANDLE,))
                    cur.execute(
                        """
                        CALL sys.ML_TRAIN(
                            %s,
                            'scrape_duration_ms',
                            JSON_OBJECT('task', 'regression', 'exclude_column_list', JSON_ARRAY('id')),
                            @model_handle
                        )
                        """,
                        (train_table,),
                    )
                    cur.execute("CALL sys.ML_MODEL_LOAD(%s, NULL)", (MODEL_HANDLE,))
                    logger.info("HeatWave ML model trained & loaded in %.1fs", time.time() - t0)
                    ml_trained = True
                else:
                    logger.info("HeatWave rapid_ml_status is OFF; statistical baseline ready")
            return {"baseline_rows": len(batch), "ml_trained": ml_trained}
    finally:
        conn.close()


def main() -> int:
    root = Path(__file__).resolve().parents[2]
    load_dotenv(root / ".env")
    load_dotenv()

    parser = argparse.ArgumentParser(description="MODO MySQL maintenance and forecast refresh")
    parser.add_argument("--prune", action="store_true", help="Prune telemetry older than retention days")
    parser.add_argument("--refresh-forecast", action="store_true", help="Refresh latency baseline & HeatWave ML")
    parser.add_argument("--all", action="store_true", help="Run both prune and forecast refresh")
    parser.add_argument("--retention-days", type=int, default=int(os.getenv("RETENTION_DAYS", "60")))
    parser.add_argument("--lookback-days", type=int, default=30)
    args = parser.parse_args()

    if not (args.prune or args.refresh_forecast or args.all):
        parser.error("Specify --prune, --refresh-forecast, or --all")

    if args.prune or args.all:
        run_prune(max(7, args.retention_days))
    if args.refresh_forecast or args.all:
        refresh_forecast_baseline(lookback_days=max(1, args.lookback_days), train_ml=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
