"""HeatWave AutoML batch forecast (RTT/NET/MEM) and multi-metric anomaly precomputation."""
from __future__ import annotations

import json, logging, math, time
from datetime import datetime, timedelta, timezone
from typing import Any

from ml_sql import (
    AGGREGATE_ANOM_TRAIN_SQL, AGGREGATE_METRIC_TRAIN_SQL, DDL_STATEMENTS, LATEST_NODE_SNAPSHOT_SQL,
    PRED_IN_ANOM_DDL, PRED_IN_MEM_DDL, PRED_IN_NET_DDL, PRED_IN_RTT_DDL,
)

logger = logging.getLogger("modo-maint")

HORIZON_HOURS = (0, 1, 2, 3, 4, 5, 6)
RTT_MODEL = "MODO_LATENCY_FORECAST"
NET_MODEL = "MODO_NET_FORECAST"
MEM_MODEL = "MODO_MEM_FORECAST"
ANOM_MODEL = "MODO_ANOMALY_MODEL"


def mysql_dow(dt: datetime) -> int:
    """Return MySQL DAYOFWEEK (1=Sun .. 7=Sat) for a UTC datetime."""
    return ((dt.weekday() + 1) % 7) + 1


def build_horizon_slots(now_utc: datetime) -> list[dict[str, Any]]:
    """Build current (0h) plus +1h..+6h UTC forecast slots."""
    base = now_utc.replace(minute=0, second=0, microsecond=0, tzinfo=timezone.utc)
    return [
        {
            "h": h,
            "target_ts": (base + timedelta(hours=h)).strftime("%Y-%m-%d %H:%M:%S"),
            "hour_of_day": (base + timedelta(hours=h)).hour,
            "day_of_week": mysql_dow(base + timedelta(hours=h)),
        }
        for h in HORIZON_HOURS
    ]


def parse_regression_result(row: dict[str, Any], target_col: str) -> float | None:
    """Extract numeric regression prediction from ML_PREDICT_TABLE output row."""
    raw = row.get("Prediction")
    if raw is None and row.get("ml_results") is not None:
        res = row["ml_results"]
        if isinstance(res, (bytes, str)):
            res = json.loads(res)
        if isinstance(res, dict):
            raw = (res.get("predictions") or {}).get(target_col, res.get("Prediction"))
    if raw is None:
        return None
    try:
        val = float(raw)
        return val if math.isfinite(val) else None
    except (TypeError, ValueError):
        return None


def parse_anomaly_result(row: dict[str, Any]) -> tuple[bool, float]:
    """Extract (is_anomaly, score 0..1) from HeatWave anomaly_detection output row."""
    flagged = False
    score = 0.0
    pred = row.get("Prediction")
    if pred is not None:
        flagged = str(pred).strip().lower() in ("1", "true", "anomaly")
    res = row.get("ml_results")
    if isinstance(res, (bytes, str)):
        try:
            res = json.loads(res)
        except json.JSONDecodeError:
            res = {}
    if isinstance(res, dict):
        preds = res.get("predictions") or {}
        if "is_anomaly" in preds:
            flagged = bool(int(preds["is_anomaly"]))
        probs = res.get("probabilities") or {}
        if "anomaly" in probs:
            try:
                score = float(probs["anomaly"])
            except (TypeError, ValueError):
                score = 1.0 if flagged else 0.0
        elif "normal" in probs:
            try:
                score = max(0.0, min(1.0, 1.0 - float(probs["normal"])))
            except (TypeError, ValueError):
                score = 1.0 if flagged else 0.0
    if score == 0.0 and flagged:
        score = 0.85
    return flagged, round(max(0.0, min(1.0, score)), 3)


def ensure_forecast_tables(cur) -> None:
    for ddl in DDL_STATEMENTS:
        cur.execute(ddl)


def _replace_rows(conn, cur, delete_sql: str, insert_sql: str, batch: list[tuple]) -> None:
    conn.autocommit(False)
    try:
        cur.execute(delete_sql)
        if batch:
            cur.executemany(insert_sql, batch)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.autocommit(True)


def _model_exists(cur, ml_schema: str, handle: str, train_table: str) -> bool:
    try:
        cur.execute(
            f"SELECT COUNT(*) AS c FROM `{ml_schema}`.MODEL_CATALOG "
            "WHERE model_handle = %s AND model_type IS NOT NULL AND REPLACE(train_table_name, '`', '') = %s",
            (handle, train_table),
        )
        row = cur.fetchone()
        return bool(row and int(row.get("c", 0)) > 0)
    except Exception:
        return False


def _train_model(cur, ml_schema: str, train_table: str, target_col: str | None, options_json: str, handle: str) -> None:
    for stmt in ("CALL sys.ML_MODEL_UNLOAD(%s)", f"DELETE FROM `{ml_schema}`.MODEL_CATALOG WHERE model_handle = %s"):
        try:
            cur.execute(stmt, (handle,))
        except Exception:
            pass
    t0 = time.time()
    cur.execute("SET @ml_h = %s", (handle,))
    cur.execute("CALL sys.ML_TRAIN(%s, %s, %s, @ml_h)", (train_table, target_col, options_json))
    logger.info("Trained HeatWave ML model %s in %.1fs", handle, time.time() - t0)


def _ensure_model_ready(
    cur, ml_schema: str, train_table: str, target_col: str | None, options_json: str, handle: str, retrain: bool,
) -> None:
    trained = retrain or not _model_exists(cur, ml_schema, handle, train_table)
    if trained:
        _train_model(cur, ml_schema, train_table, target_col, options_json, handle)
    try:
        cur.execute("CALL sys.ML_MODEL_LOAD(%s, NULL)", (handle,))
    except Exception as exc:
        if "already loaded" in str(exc).lower():
            return
        if trained:
            raise
        logger.warning("ML_MODEL_LOAD failed for %s (%s); retraining on %s", handle, exc, train_table)
        _train_model(cur, ml_schema, train_table, target_col, options_json, handle)
        cur.execute("CALL sys.ML_MODEL_LOAD(%s, NULL)", (handle,))


def _predict_regression(
    cur, database: str, handle: str, target_col: str, ddl: str, insert_sql: str, rows: list[tuple],
) -> dict[tuple[str, int], float]:
    cur.execute("DROP TABLE IF EXISTS modo_ml_pred_out")
    cur.execute("DROP TABLE IF EXISTS modo_ml_pred_in")
    cur.execute(ddl)
    try:
        cur.executemany(insert_sql, rows)
        cur.execute(
            "CALL sys.ML_PREDICT_TABLE(%s, %s, %s, NULL)",
            (f"{database}.modo_ml_pred_in", handle, f"{database}.modo_ml_pred_out"),
        )
        cur.execute("SELECT node_name, horizon_h, Prediction, ml_results FROM modo_ml_pred_out")
        out: dict[tuple[str, int], float] = {}
        for r in cur.fetchall():
            val = parse_regression_result(r, target_col)
            if val is not None:
                out[(str(r["node_name"]).lower(), int(r["horizon_h"]))] = val
        return out
    finally:
        cur.execute("DROP TABLE IF EXISTS modo_ml_pred_out")
        cur.execute("DROP TABLE IF EXISTS modo_ml_pred_in")


def _predict_anomalies(
    cur, database: str, now_hour: int, snaps: list[dict[str, Any]],
) -> dict[str, tuple[bool, float]]:
    cur.execute("DROP TABLE IF EXISTS modo_ml_pred_out")
    cur.execute("DROP TABLE IF EXISTS modo_ml_pred_in")
    cur.execute(PRED_IN_ANOM_DDL)
    try:
        cur.executemany(
            "INSERT INTO modo_ml_pred_in (node_name,hour_of_day,cpu_usage_percent,mem_usage_percent,"
            "disk_usage_percent,net_bps,load1,rtt_ms) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            [(s["node_name"], now_hour, float(s["cpu_usage_percent"] or 0),
              float(s["mem_usage_percent"] or 0), float(s["disk_usage_percent"] or 0),
              float(s["net_bps"] or 0), float(s["load1"] or 0), int(s["rtt_ms"] or 0))
             for s in snaps],
        )
        cur.execute(
            "CALL sys.ML_PREDICT_TABLE(%s, %s, %s, %s)",
            (f"{database}.modo_ml_pred_in", ANOM_MODEL, f"{database}.modo_ml_pred_out",
             json.dumps({"threshold": 0.65})),
        )
        cur.execute("SELECT node_name, Prediction, ml_results FROM modo_ml_pred_out")
        return {str(r["node_name"]).lower(): parse_anomaly_result(r) for r in cur.fetchall()}
    finally:
        cur.execute("DROP TABLE IF EXISTS modo_ml_pred_out")
        cur.execute("DROP TABLE IF EXISTS modo_ml_pred_in")


def _build_lookup(rows: list[dict[str, Any]], val_key: str):
    exact: dict[tuple[str, int, int], float] = {}
    by_hour: dict[tuple[str, int], list[float]] = {}
    by_node: dict[str, list[float]] = {}
    for r in rows:
        nm, v = str(r["node_name"]).lower(), r.get(val_key)
        if v is None:
            continue
        fv = float(v)
        if not math.isfinite(fv) or fv < 0:
            continue
        dow, hr = int(r["day_of_week"]), int(r["hour_of_day"])
        exact[(nm, dow, hr)] = fv
        by_hour.setdefault((nm, hr), []).append(fv)
        by_node.setdefault(nm, []).append(fv)
    return exact, by_hour, by_node


def _lookup_base(exact, by_hour, by_node, node: str, dow: int, hour: int) -> float | None:
    if (node, dow, hour) in exact:
        return exact[(node, dow, hour)]
    if by_hour.get((node, hour)):
        vals = by_hour[(node, hour)]
        return sum(vals) / len(vals)
    if by_node.get(node):
        vals = by_node[node]
        return sum(vals) / len(vals)
    return None


def summarize_deviations(snap: dict[str, Any], b_rtt: float | None, b_net: float | None, b_mem: float | None) -> str:
    notes: list[str] = []
    rtt, net, mem = snap.get("rtt_ms"), float(snap.get("net_bps") or 0), float(snap.get("mem_usage_percent") or 0)
    if rtt and b_rtt and b_rtt > 0 and rtt > b_rtt * 1.35 and (rtt - b_rtt) > 20: notes.append(f"RTT +{int((rtt / b_rtt - 1) * 100)}%")
    if b_net and b_net > 10_000 and net > b_net * 2.5: notes.append(f"NET {net / b_net:.1f}x")
    if b_mem and (mem - b_mem) >= 12: notes.append(f"MEM +{int(mem - b_mem)}%")
    if float(snap.get("cpu_usage_percent") or 0) >= 85: notes.append(f"CPU {int(float(snap['cpu_usage_percent']))}%")
    if float(snap.get("cpu_steal") or 0) >= 15: notes.append(f"STEAL {int(float(snap['cpu_steal']))}%")
    if float(snap.get("swap_pct") or 0) >= 50: notes.append(f"SWAP {int(float(snap['swap_pct']))}%")
    if float(snap.get("net_err_sec") or 0) >= 5: notes.append("NET ERR")
    if int(snap.get("failed_units") or 0) > 0: notes.append(f"{int(snap['failed_units'])} FAILED UNIT")
    return " · ".join(notes[:3]) or "Multi-metric drift"


def precompute_forecasts_and_anomalies(
    conn, database: str, ml_schema: str, lookback_days: int = 30, retrain_ml: bool = False,
) -> dict[str, Any]:
    """Refresh metric training tables and precompute RTT/NET/MEM +6h forecasts & ML anomalies."""
    now_utc = datetime.now(timezone.utc)
    slots = build_horizon_slots(now_utc)
    with conn.cursor() as cur:
        ensure_forecast_tables(cur)
        cur.execute(AGGREGATE_METRIC_TRAIN_SQL, (lookback_days,))
        metric_rows = cur.fetchall()
        if metric_rows:
            _replace_rows(
                conn, cur, "DELETE FROM modo_ml_metric_train",
                "INSERT INTO modo_ml_metric_train (node_name,hour_of_day,day_of_week,cpu_usage_percent,"
                "mem_usage_percent,disk_usage_percent,net_bps,load1) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                [(r["node_name"], int(r["hour_of_day"]), int(r["day_of_week"]),
                  float(r["cpu_usage_percent"] or 0), float(r["mem_usage_percent"] or 0),
                  float(r["disk_usage_percent"] or 0), float(r["net_bps"] or 0), float(r["load1"] or 0))
                 for r in metric_rows],
            )
        cur.execute(AGGREGATE_ANOM_TRAIN_SQL, (min(lookback_days, 14),))
        anom_rows = cur.fetchall()
        if anom_rows:
            _replace_rows(
                conn, cur, "DELETE FROM modo_ml_anom_train",
                "INSERT INTO modo_ml_anom_train (node_name,hour_of_day,cpu_usage_percent,mem_usage_percent,"
                "disk_usage_percent,net_bps,load1,rtt_ms) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                [(r["node_name"], int(r["hour_of_day"]), float(r["cpu_usage_percent"] or 0),
                  float(r["mem_usage_percent"] or 0), float(r["disk_usage_percent"] or 0),
                  float(r["net_bps"] or 0), float(r["load1"] or 0), int(r["rtt_ms"] or 0))
                 for r in anom_rows],
            )
        cur.execute(LATEST_NODE_SNAPSHOT_SQL)
        snaps = cur.fetchall()
        if not snaps:
            return {"forecast_rows": 0, "anomaly_rows": 0, "engine": "statistical-baseline"}

        cur.execute("SELECT node_name,hour_of_day,day_of_week,scrape_duration_ms AS rtt_ms FROM latency_forecast_train WHERE scrape_duration_ms > 0")
        rtt_base = _build_lookup(cur.fetchall(), "rtt_ms")
        net_base = _build_lookup(metric_rows, "net_bps")
        mem_base = _build_lookup(metric_rows, "mem_usage_percent")

        cur.execute("SHOW GLOBAL STATUS LIKE 'rapid_ml_status'")
        st = cur.fetchone()
        ml_on = bool(st and st.get("Value") == "ON" and ml_schema)

        rtt_ml: dict[tuple[str, int], float] = {}
        net_ml: dict[tuple[str, int], float] = {}
        mem_ml: dict[tuple[str, int], float] = {}
        anom_ml: dict[str, tuple[bool, float]] = {}
        engine = "statistical-baseline"

        if ml_on:
            try:
                reg_opts = json.dumps({"task": "regression", "exclude_column_list": ["id"]})
                _ensure_model_ready(cur, ml_schema, f"{database}.latency_forecast_train", "scrape_duration_ms", reg_opts, RTT_MODEL, retrain_ml)
                _ensure_model_ready(cur, ml_schema, f"{database}.modo_ml_metric_train", "net_bps", reg_opts, NET_MODEL, retrain_ml)
                _ensure_model_ready(cur, ml_schema, f"{database}.modo_ml_metric_train", "mem_usage_percent", reg_opts, MEM_MODEL, retrain_ml)
                _ensure_model_ready(
                    cur, ml_schema, f"{database}.modo_ml_anom_train", None,
                    json.dumps({"task": "anomaly_detection", "contamination": 0.02, "exclude_column_list": ["id"]}),
                    ANOM_MODEL, retrain_ml,
                )
                rtt_in = [
                    (s["node_name"], sl["h"], sl["hour_of_day"], sl["day_of_week"],
                     float(s["cpu_usage_percent"] or 0), float(s["mem_usage_percent"] or 0),
                     round(float(s["net_in_bytes_sec"] or 0) / 1_000_000.0, 2))
                    for s in snaps if s.get("rtt_ms") and int(s["rtt_ms"]) > 0 for sl in slots
                ]
                if rtt_in:
                    rtt_ml = _predict_regression(
                        cur, database, RTT_MODEL, "scrape_duration_ms", PRED_IN_RTT_DDL,
                        "INSERT INTO modo_ml_pred_in (node_name,horizon_h,hour_of_day,day_of_week,cpu_usage_percent,mem_usage_percent,net_in_mb) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                        rtt_in,
                    )
                net_ml = _predict_regression(
                    cur, database, NET_MODEL, "net_bps", PRED_IN_NET_DDL,
                    "INSERT INTO modo_ml_pred_in (node_name,horizon_h,hour_of_day,day_of_week,cpu_usage_percent,mem_usage_percent,disk_usage_percent,load1) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                    [(s["node_name"], sl["h"], sl["hour_of_day"], sl["day_of_week"],
                      float(s["cpu_usage_percent"] or 0), float(s["mem_usage_percent"] or 0),
                      float(s["disk_usage_percent"] or 0), float(s["load1"] or 0))
                     for s in snaps for sl in slots],
                )
                mem_ml = _predict_regression(
                    cur, database, MEM_MODEL, "mem_usage_percent", PRED_IN_MEM_DDL,
                    "INSERT INTO modo_ml_pred_in (node_name,horizon_h,hour_of_day,day_of_week,cpu_usage_percent,disk_usage_percent,net_bps,load1) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                    [(s["node_name"], sl["h"], sl["hour_of_day"], sl["day_of_week"],
                      float(s["cpu_usage_percent"] or 0), float(s["disk_usage_percent"] or 0),
                      float(s["net_bps"] or 0), float(s["load1"] or 0))
                     for s in snaps for sl in slots],
                )
                anom_ml = _predict_anomalies(cur, database, now_utc.hour, snaps)
                engine = "heatwave-ml"
            except Exception as exc:
                logger.warning("HeatWave ML precompute failed; falling back to baseline: %s", exc)

        fc_batch: list[tuple] = []
        anom_batch: list[tuple] = []
        for s in snaps:
            nm = str(s["node_name"]).lower()
            has_rtt = s.get("rtt_ms") is not None and int(s["rtt_ms"]) > 0
            for sl in slots:
                h, ts, hr, dow = sl["h"], sl["target_ts"], sl["hour_of_day"], sl["day_of_week"]
                if has_rtt:
                    b = _lookup_base(*rtt_base, nm, dow, hr)
                    p = rtt_ml.get((nm, h), b)
                    if p is not None and p > 0:
                        fc_batch.append((nm, "rtt", h, ts, round(max(1.0, p), 1), b, engine))
                bn = _lookup_base(*net_base, nm, dow, hr)
                pn = net_ml.get((nm, h), bn)
                if pn is not None:
                    fc_batch.append((nm, "net", h, ts, round(max(0.0, pn), 1), bn, engine))
                bm = _lookup_base(*mem_base, nm, dow, hr)
                pm = mem_ml.get((nm, h), bm)
                if pm is not None:
                    fc_batch.append((nm, "mem", h, ts, round(max(0.0, min(100.0, pm)), 1), bm, engine))

            b_rtt0 = _lookup_base(*rtt_base, nm, slots[0]["day_of_week"], slots[0]["hour_of_day"])
            b_net0 = _lookup_base(*net_base, nm, slots[0]["day_of_week"], slots[0]["hour_of_day"])
            b_mem0 = _lookup_base(*mem_base, nm, slots[0]["day_of_week"], slots[0]["hour_of_day"])
            if nm in anom_ml:
                flagged, score = anom_ml[nm]
                anom_batch.append((nm, int(flagged), score, "heatwave-ml", summarize_deviations(s, b_rtt0, b_net0, b_mem0) if flagged else ""))
            else:
                rtt_v, mem_v = float(s["rtt_ms"] or 0), float(s["mem_usage_percent"] or 0)
                flagged = bool(
                    (b_rtt0 and rtt_v > b_rtt0 * 1.45 and (rtt_v - b_rtt0) > 25)
                    or (b_mem0 and (mem_v - b_mem0) > 18 and mem_v > 80)
                    or float(s.get("cpu_steal") or 0) >= 20 or float(s.get("swap_pct") or 0) >= 60
                    or float(s.get("net_err_sec") or 0) >= 5 or int(s.get("failed_units") or 0) > 0
                )
                anom_batch.append((nm, int(flagged), 0.8 if flagged else 0.05, "statistical-baseline", summarize_deviations(s, b_rtt0, b_net0, b_mem0) if flagged else ""))

        _replace_rows(
            conn, cur, "DELETE FROM modo_metric_forecasts",
            "INSERT INTO modo_metric_forecasts (node_name,metric,horizon_h,target_ts,predicted_value,baseline_value,engine,updated_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,UTC_TIMESTAMP())",
            fc_batch,
        )
        _replace_rows(
            conn, cur, "DELETE FROM modo_ml_anomalies",
            "INSERT INTO modo_ml_anomalies (node_name,is_anomaly,anomaly_score,engine,summary,updated_at) "
            "VALUES (%s,%s,%s,%s,%s,UTC_TIMESTAMP())",
            anom_batch,
        )
        logger.info("Precomputed %d forecast rows and %d anomaly rows (%s)", len(fc_batch), len(anom_batch), engine)
        return {"forecast_rows": len(fc_batch), "anomaly_rows": len(anom_batch), "engine": engine}
