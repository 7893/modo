import type { Connection, RowDataPacket } from "mysql2/promise";
import { QUERY_TIMEOUT_MS } from "./connection.ts";
import type { TelemetryNode } from "./latest.ts";

export interface ForecastPoint { h: number; ts: number; ms: number; }
export interface MetricForecastPoint { h: number; ts: number; v: number; }
export interface MetricForecast { predicted: number | null; baseline: number | null; horizon: MetricForecastPoint[]; }
export interface NodeAnomaly { flagged: boolean; score: number; engine: string; summary: string; }
export interface NodeForecast {
  predicted_ms: number | null; baseline_ms: number | null; ema_ms: number | null;
  period_s: number; trend: "ok" | "warn" | "bad"; anomaly: boolean; horizon: ForecastPoint[];
}
export interface ForecastPayload {
  engine: "heatwave-ml" | "statistical-baseline";
  generated_at: number;
  horizon_hours: number[];
  nodes: Record<string, NodeForecast>;
  metrics: Record<string, Partial<Record<"rtt" | "net" | "mem", MetricForecast>>>;
  anomalies: Record<string, NodeAnomaly>;
}

interface BaselineRow extends RowDataPacket { node_name: string; hour_of_day: number; day_of_week: number; base_ms: number; }
interface EmaRow extends RowDataPacket { node_name: string; ema_ms: number | null; ema_net: number | null; ema_mem: number | null; }
interface PrecomputedRow extends RowDataPacket {
  node_name: string; metric: string; horizon_h: number;
  predicted_value: number; baseline_value: number | null; engine: string;
}
interface AnomalyRow extends RowDataPacket {
  node_name: string; is_anomaly: number; anomaly_score: number; engine: string; summary: string;
}
export interface ForecastOptions { database?: string; mlSchema?: string; enableMl?: boolean; }
interface TimeSlot { idx: number; hour: number; dow: number; }

const HORIZON_HOURS = [1, 2, 3, 4, 5, 6];
const SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BASELINE_CACHE_TTL_MS = 300_000;
const PRECOMPUTE_CACHE_TTL_MS = 60_000;

let cachedTrainRows: { rows: BaselineRow[]; expiresAt: number } | null = null;
let cachedPrecomputed: { rows: PrecomputedRow[]; anomalies: AnomalyRow[]; expiresAt: number } | null = null;

export function resolveMlTarget(opts?: ForecastOptions): { mlSchema: string; trainTable: string } | null {
  const mlSchema = (opts?.mlSchema || "ML_SCHEMA_admin").trim() || "ML_SCHEMA_admin";
  const database = (opts?.database || "modo").trim() || "modo";
  if (!SQL_IDENT_RE.test(mlSchema) || !SQL_IDENT_RE.test(database)) {
    return null;
  }
  return { mlSchema, trainTable: `${database}.latency_forecast_train` };
}

export function parseMlPrediction(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const parsed = typeof raw === "string" ? JSON.parse(raw) : (raw as Record<string, unknown>);
  const mlResults = parsed?.ml_results as Record<string, unknown> | undefined;
  const predictions = mlResults?.predictions as Record<string, unknown> | undefined;
  const v = parsed?.Prediction ?? predictions?.scrape_duration_ms;
  const num = Number(v);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 10) / 10 : null;
}

export function buildMlBatchQuery(
  nodes: readonly Pick<TelemetryNode, "name" | "hub" | "cpu_num" | "mem_num" | "rx_bps">[],
  slots: readonly TimeSlot[],
  handle: string,
): { sql: string; params: (string | number)[] } | null {
  const activeNodes = nodes.filter((n) => !n.hub);
  if (activeNodes.length === 0 || slots.length === 0) return null;
  const unions: string[] = [];
  const params: (string | number)[] = [handle];
  for (const n of activeNodes) {
    const nodeName = n.name.toLowerCase();
    const cpu = n.cpu_num ?? 0;
    const mem = n.mem_num ?? 0;
    const netMb = Math.round((n.rx_bps / 1_000_000) * 100) / 100;
    for (const slot of slots) {
      unions.push(
        unions.length === 0
          ? "SELECT ? AS node_name, ? AS slot_idx, ? AS hour_of_day, ? AS day_of_week, ? AS cpu_usage_percent, ? AS mem_usage_percent, ? AS net_in_mb"
          : "SELECT ?, ?, ?, ?, ?, ?, ?",
      );
      params.push(nodeName, slot.idx, slot.hour, slot.dow, cpu, mem, netMb);
    }
  }
  const sql = `SELECT req.node_name, req.slot_idx, sys.ML_PREDICT_ROW(JSON_OBJECT('id',0,'node_name',req.node_name,'hour_of_day',req.hour_of_day,'day_of_week',req.day_of_week,'cpu_usage_percent',req.cpu_usage_percent,'mem_usage_percent',req.mem_usage_percent,'net_in_mb',req.net_in_mb), ?, NULL) AS pred FROM (${unions.join(" UNION ALL ")}) AS req`;
  return { sql, params };
}

export function blendForecast(modelMs: number | null, emaMs: number | null): number | null {
  const mOk = modelMs !== null && Number.isFinite(modelMs) && modelMs > 0;
  const eOk = emaMs !== null && Number.isFinite(emaMs) && emaMs > 0;
  if (mOk && eOk) return Math.round((modelMs * 0.6 + emaMs * 0.4) * 10) / 10;
  if (mOk) return Math.round(modelMs * 10) / 10;
  if (eOk) return Math.round(emaMs * 10) / 10;
  return null;
}

export function forecastTrend(
  predictedMs: number | null,
  baselineMs: number | null,
  futureMs: number | null,
  anomaly = false,
): "ok" | "warn" | "bad" {
  if (anomaly) return "bad";
  const target = futureMs ?? predictedMs;
  if (target !== null && baselineMs !== null && baselineMs >= 15) {
    if (target > baselineMs * 1.18 && target - baselineMs > 15) return "warn";
  }
  return "ok";
}

export function latencyToPeriod(
  ms: number | null,
  baselineMs: number | null = null,
  futureMs: number | null = null,
  anomaly = false,
): number {
  const clamped = Math.max(5, Math.min(800, ms ?? 180));
  const norm = (Math.log10(clamped) - Math.log10(5)) / (Math.log10(800) - Math.log10(5));
  let period = 1.1 + norm * 2.5;
  const target = futureMs ?? ms;
  if (target !== null && baselineMs !== null && baselineMs >= 15) {
    const ratio = target / baselineMs;
    if (ratio > 1.15 && target - baselineMs > 15) {
      period *= Math.min(1.65, 1 + (ratio - 1.1) * 0.9);
    } else if (ratio < 0.88 && baselineMs - target > 10) {
      period *= 0.9;
    }
  }
  if (anomaly) period = Math.max(period * 1.45, 5.4);
  return Math.round(Math.max(1.0, Math.min(6.8, period)) * 100) / 100;
}

export function isLatencyAnomaly(actualMs: number | null, predictedMs: number | null): boolean {
  if (actualMs === null || predictedMs === null || predictedMs <= 0) return false;
  return actualMs > predictedMs * 1.45 && actualMs - predictedMs > 25;
}

export function buildHorizonSeries(
  nowMs: number,
  baseNow: number | null,
  emaMs: number | null,
  futureBases: (number | null)[],
): ForecastPoint[] {
  const anchor = emaMs ?? baseNow;
  if (anchor === null || anchor <= 0) return [];
  const rawDrift = baseNow !== null && emaMs !== null ? emaMs - baseNow : 0;
  const drift = Math.max(-120, Math.min(120, rawDrift));
  return HORIZON_HOURS.map((h, idx) => {
    const base = futureBases[idx] ?? baseNow ?? anchor;
    const val = Math.max(1, Math.round((base + drift * Math.exp(-h / 3)) * 10) / 10);
    return { h, ts: nowMs + h * 3_600_000, ms: val };
  });
}

export function buildMetricHorizon(
  nowMs: number,
  predNow: number | null,
  liveNow: number | null,
  futurePreds: (number | null)[],
  minVal: number,
  maxVal: number | null,
): MetricForecastPoint[] {
  const anchor = liveNow ?? predNow;
  if (anchor === null || !Number.isFinite(anchor)) return [];
  const rawDrift = predNow !== null && liveNow !== null ? liveNow - predNow : 0;
  const cap = maxVal !== null ? maxVal * 0.35 : Math.max(50_000, anchor * 0.6);
  const drift = Math.max(-cap, Math.min(cap, rawDrift));
  return HORIZON_HOURS.map((h, idx) => {
    const base = futurePreds[idx] ?? predNow ?? anchor;
    let val = base + drift * Math.exp(-h / 3);
    if (val < minVal) val = minVal;
    if (maxVal !== null && val > maxVal) val = maxVal;
    return { h, ts: nowMs + h * 3_600_000, v: Math.round(val * 10) / 10 };
  });
}

function utcHourDow(tsMs: number): { hour: number; dow: number } {
  const d = new Date(tsMs);
  return { hour: d.getUTCHours(), dow: d.getUTCDay() + 1 };
}

async function loadPrecomputed(conn: Connection, nowMs: number): Promise<{ rows: PrecomputedRow[]; anomalies: AnomalyRow[] }> {
  if (cachedPrecomputed && cachedPrecomputed.expiresAt > nowMs) {
    return { rows: cachedPrecomputed.rows, anomalies: cachedPrecomputed.anomalies };
  }
  let rows: PrecomputedRow[] = [];
  let anomalies: AnomalyRow[] = [];
  try {
    const [r] = await conn.query<PrecomputedRow[]>({
      sql: `SELECT UPPER(node_name) AS node_name, metric, horizon_h, predicted_value, baseline_value, engine
            FROM modo_metric_forecasts
            WHERE updated_at >= UTC_TIMESTAMP() - INTERVAL 12 HOUR`,
      timeout: QUERY_TIMEOUT_MS,
    });
    rows = r;
  } catch {
    rows = [];
  }
  try {
    const [a] = await conn.query<AnomalyRow[]>({
      sql: `SELECT UPPER(node_name) AS node_name, is_anomaly, anomaly_score, engine, summary
            FROM modo_ml_anomalies
            WHERE updated_at >= UTC_TIMESTAMP() - INTERVAL 12 HOUR`,
      timeout: QUERY_TIMEOUT_MS,
    });
    anomalies = a;
  } catch {
    anomalies = [];
  }
  if (rows.length > 0 || anomalies.length > 0) {
    cachedPrecomputed = { rows, anomalies, expiresAt: nowMs + PRECOMPUTE_CACHE_TTL_MS };
  }
  return { rows, anomalies };
}

export async function fetchLatencyForecast(
  conn: Connection,
  nodes: readonly TelemetryNode[],
  _opts?: ForecastOptions,
): Promise<ForecastPayload> {
  const nowMs = Date.now();
  const [emaRows] = await conn.query<EmaRow[]>({
    sql: `SELECT UPPER(node_name) AS node_name,
                 ROUND(AVG(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms > 0 THEN rtt_ms END), 1) AS ema_ms,
                 ROUND(AVG(net_in_bytes_sec + net_out_bytes_sec), 1) AS ema_net,
                 ROUND(AVG(mem_usage_percent), 1) AS ema_mem
          FROM vm_telemetry
          WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL 15 MINUTE AND status = 'ONLINE'
          GROUP BY UPPER(node_name)`,
    timeout: QUERY_TIMEOUT_MS,
  });
  const emaByNode = new Map(emaRows.map((r) => [String(r.node_name).toUpperCase(), r]));

  const pre = await loadPrecomputed(conn, nowMs);
  const preMap = new Map<string, Map<number, PrecomputedRow>>();
  let hasHeatwaveEngine = false;
  for (const r of pre.rows) {
    const key = `${String(r.node_name).toUpperCase()}:${String(r.metric).toLowerCase()}`;
    let slots = preMap.get(key);
    if (!slots) {
      slots = new Map();
      preMap.set(key, slots);
    }
    slots.set(Number(r.horizon_h), r);
    if (r.engine === "heatwave-ml") hasHeatwaveEngine = true;
  }

  const anomalyOut: Record<string, NodeAnomaly> = {};
  for (const a of pre.anomalies) {
    const nm = String(a.node_name).toUpperCase();
    anomalyOut[nm] = {
      flagged: Number(a.is_anomaly) === 1,
      score: Math.round(Number(a.anomaly_score || 0) * 1000) / 1000,
      engine: String(a.engine || "statistical-baseline"),
      summary: String(a.summary || ""),
    };
    if (a.engine === "heatwave-ml") hasHeatwaveEngine = true;
  }

  // Fallback diurnal RTT baseline when precomputed table is absent or stale
  const slotMap = new Map<string, number>();
  const hourMap = new Map<string, number[]>();
  const nodeAvg = new Map<string, number[]>();
  if (pre.rows.length === 0) {
    let trainRows: BaselineRow[] = [];
    if (cachedTrainRows && cachedTrainRows.expiresAt > nowMs) {
      trainRows = cachedTrainRows.rows;
    } else {
      try {
        const [tr] = await conn.query<BaselineRow[]>({
          sql: `SELECT UPPER(node_name) AS node_name, hour_of_day, day_of_week, scrape_duration_ms AS base_ms
                FROM latency_forecast_train WHERE scrape_duration_ms > 0`,
          timeout: QUERY_TIMEOUT_MS,
        });
        trainRows = tr;
        if (tr.length > 0) cachedTrainRows = { rows: tr, expiresAt: nowMs + BASELINE_CACHE_TTL_MS };
      } catch {
        trainRows = [];
      }
    }
    for (const r of trainRows) {
      const nm = String(r.node_name).toUpperCase();
      const val = Number(r.base_ms);
      if (!Number.isFinite(val) || val <= 0) continue;
      slotMap.set(`${nm}:${r.day_of_week}:${r.hour_of_day}`, val);
      const hk = `${nm}:${r.hour_of_day}`;
      (hourMap.get(hk) ?? (hourMap.set(hk, []), hourMap.get(hk)!)).push(val);
      (nodeAvg.get(nm) ?? (nodeAvg.set(nm, []), nodeAvg.get(nm)!)).push(val);
    }
  }

  const lookupBase = (name: string, tsMs: number): number | null => {
    const { hour, dow } = utcHourDow(tsMs);
    const exact = slotMap.get(`${name}:${dow}:${hour}`);
    if (exact !== undefined) return exact;
    const sameHour = hourMap.get(`${name}:${hour}`);
    if (sameHour?.length) return Math.round((sameHour.reduce((a, b) => a + b, 0) / sameHour.length) * 10) / 10;
    const all = nodeAvg.get(name);
    if (all?.length) return Math.round((all.reduce((a, b) => a + b, 0) / all.length) * 10) / 10;
    return null;
  };

  const out: Record<string, NodeForecast> = {};
  const metricsOut: Record<string, Partial<Record<"rtt" | "net" | "mem", MetricForecast>>> = {};

  for (const n of nodes) {
    const emaRow = emaByNode.get(n.name);
    const netLive = emaRow?.ema_net !== null && emaRow?.ema_net !== undefined ? Number(emaRow.ema_net) : (n.rx_bps + n.tx_bps);
    const memLive = emaRow?.ema_mem !== null && emaRow?.ema_mem !== undefined ? Number(emaRow.ema_mem) : n.mem_num;
    const mBag: Partial<Record<"rtt" | "net" | "mem", MetricForecast>> = {};

    const netSlots = preMap.get(`${n.name}:net`);
    if (netSlots && netSlots.size > 0) {
      const p0 = netSlots.get(0);
      const pred0 = p0 ? Number(p0.predicted_value) : null;
      const future = HORIZON_HOURS.map((h) => (netSlots.has(h) ? Number(netSlots.get(h)!.predicted_value) : null));
      mBag.net = {
        predicted: pred0 !== null ? Math.round(pred0) : null,
        baseline: p0?.baseline_value != null ? Math.round(Number(p0.baseline_value)) : null,
        horizon: buildMetricHorizon(nowMs, pred0, netLive, future, 0, null),
      };
    }

    const memSlots = preMap.get(`${n.name}:mem`);
    if (memSlots && memSlots.size > 0) {
      const p0 = memSlots.get(0);
      const pred0 = p0 ? Number(p0.predicted_value) : null;
      const future = HORIZON_HOURS.map((h) => (memSlots.has(h) ? Number(memSlots.get(h)!.predicted_value) : null));
      mBag.mem = {
        predicted: pred0 !== null ? Math.round(pred0 * 10) / 10 : null,
        baseline: p0?.baseline_value != null ? Math.round(Number(p0.baseline_value) * 10) / 10 : null,
        horizon: buildMetricHorizon(nowMs, pred0, memLive, future, 0, 100),
      };
    }

    if (n.hub) {
      out[n.name] = { predicted_ms: 0, baseline_ms: 0, ema_ms: 0, period_s: 1.4, trend: "ok", anomaly: false, horizon: [] };
      metricsOut[n.name] = mBag;
      continue;
    }

    const rttEma = emaRow?.ema_ms !== null && emaRow?.ema_ms !== undefined
      ? Number(emaRow.ema_ms)
      : (n.rtt_ms && n.rtt_ms > 0 ? n.rtt_ms : null);
    const rttSlots = preMap.get(`${n.name}:rtt`);
    const baseNow = rttSlots?.has(0) ? Number(rttSlots.get(0)!.predicted_value) : lookupBase(n.name, nowMs);
    const futureBases = HORIZON_HOURS.map((h) =>
      rttSlots?.has(h) ? Number(rttSlots.get(h)!.predicted_value) : lookupBase(n.name, nowMs + h * 3_600_000),
    );
    const predicted = blendForecast(baseNow, rttEma);
    const horizon = buildHorizonSeries(nowMs, baseNow, rttEma, futureBases);
    const rttAnom = isLatencyAnomaly(n.rtt_ms, predicted);
    const mlFlag = Boolean(anomalyOut[n.name]?.flagged);

    const isAnom = rttAnom || mlFlag;
    const nearPts = horizon.slice(0, 3);
    const futureMs = nearPts.length
      ? Math.round((nearPts.reduce((s, pt) => s + pt.ms, 0) / nearPts.length) * 10) / 10
      : null;
    const trend = forecastTrend(predicted ?? rttEma, baseNow, futureMs, isAnom);

    out[n.name] = {
      predicted_ms: predicted,
      baseline_ms: baseNow,
      ema_ms: rttEma,
      period_s: latencyToPeriod(predicted ?? rttEma, baseNow, futureMs, isAnom),
      trend,
      anomaly: isAnom,
      horizon,
    };
    if (horizon.length > 0) {
      mBag.rtt = {
        predicted,
        baseline: baseNow,
        horizon: horizon.map((pt) => ({ h: pt.h, ts: pt.ts, v: pt.ms })),
      };
    }
    metricsOut[n.name] = mBag;
  }

  return {
    engine: hasHeatwaveEngine ? "heatwave-ml" : "statistical-baseline",
    generated_at: nowMs,
    horizon_hours: HORIZON_HOURS,
    nodes: out,
    metrics: metricsOut,
    anomalies: anomalyOut,
  };
}
