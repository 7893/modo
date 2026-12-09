import type { Connection, RowDataPacket } from "mysql2/promise";
import { QUERY_TIMEOUT_MS, type TelemetryNode } from "./db.ts";

export interface ForecastPoint {
  h: number;
  ts: number;
  ms: number;
}

export interface NodeForecast {
  predicted_ms: number | null;
  baseline_ms: number | null;
  ema_ms: number | null;
  period_s: number;
  anomaly: boolean;
  horizon: ForecastPoint[];
}

export interface ForecastPayload {
  engine: "heatwave-ml" | "statistical-baseline";
  generated_at: number;
  horizon_hours: number[];
  nodes: Record<string, NodeForecast>;
}

interface StatusRow extends RowDataPacket {
  Value?: string;
}

interface ModelRow extends RowDataPacket {
  model_handle: string;
}

interface BaselineRow extends RowDataPacket {
  node_name: string;
  hour_of_day: number;
  day_of_week: number;
  base_ms: number;
}

interface EmaRow extends RowDataPacket {
  node_name: string;
  ema_ms: number;
}

interface BatchPredRow extends RowDataPacket {
  node_name: string;
  slot_idx: number;
  pred: string | Record<string, unknown> | null;
}

export interface ForecastOptions {
  database?: string;
  mlSchema?: string;
  enableMl?: boolean;
}

interface TimeSlot {
  idx: number;
  hour: number;
  dow: number;
}

const HORIZON_HOURS = [1, 2, 3, 4, 5, 6];
const SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BASELINE_CACHE_TTL_MS = 300_000;

let cachedTrainRows: { rows: BaselineRow[]; expiresAt: number } | null = null;

export function resolveMlTarget(opts?: ForecastOptions): { mlSchema: string; trainTable: string } | null {
  const mlSchema = (opts?.mlSchema || "ML_SCHEMA_admin").trim() || "ML_SCHEMA_admin";
  const database = (opts?.database || "modo_db").trim() || "modo_db";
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
      if (unions.length === 0) {
        unions.push(
          "SELECT ? AS node_name, ? AS slot_idx, ? AS hour_of_day, ? AS day_of_week, ? AS cpu_usage_percent, ? AS mem_usage_percent, ? AS net_in_mb",
        );
      } else {
        unions.push("SELECT ?, ?, ?, ?, ?, ?, ?");
      }
      params.push(nodeName, slot.idx, slot.hour, slot.dow, cpu, mem, netMb);
    }
  }

  const sql = `
    SELECT
      req.node_name,
      req.slot_idx,
      sys.ML_PREDICT_ROW(
        JSON_OBJECT(
          'id', 0,
          'node_name', req.node_name,
          'hour_of_day', req.hour_of_day,
          'day_of_week', req.day_of_week,
          'cpu_usage_percent', req.cpu_usage_percent,
          'mem_usage_percent', req.mem_usage_percent,
          'net_in_mb', req.net_in_mb
        ),
        ?,
        NULL
      ) AS pred
    FROM (${unions.join(" UNION ALL ")}) AS req
  `;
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

export function latencyToPeriod(ms: number | null): number {
  const clamped = Math.max(10, Math.min(1000, ms ?? 180));
  const norm = Math.log10(clamped) / Math.log10(1000);
  return Math.round((2.4 + norm * 6.4) * 100) / 100;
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

function utcHourDow(tsMs: number): { hour: number; dow: number } {
  const d = new Date(tsMs);
  return { hour: d.getUTCHours(), dow: d.getUTCDay() + 1 }; // MySQL DAYOFWEEK: 1=Sun..7=Sat
}

async function tryHeatwaveMl(
  conn: Connection,
  nodes: readonly TelemetryNode[],
  nowMs: number,
  opts?: ForecastOptions,
): Promise<Map<string, (number | null)[]> | null> {
  try {
    const target = resolveMlTarget(opts);
    if (!target) return null;

    const [stRows] = await conn.query<StatusRow[]>({
      sql: "SHOW GLOBAL STATUS LIKE 'rapid_ml_status'",
      timeout: QUERY_TIMEOUT_MS,
    });
    if (!stRows[0] || stRows[0].Value !== "ON") return null;

    const [mRows] = await conn.query<ModelRow[]>({
      sql: `SELECT model_handle FROM \`${target.mlSchema}\`.MODEL_CATALOG
       WHERE train_table_name = ?
         AND task = 'regression' AND model_type IS NOT NULL
       ORDER BY model_id DESC LIMIT 1`,
      values: [target.trainTable],
      timeout: QUERY_TIMEOUT_MS,
    });
    const handle = mRows[0]?.model_handle;
    if (!handle) return null;

    const slots: TimeSlot[] = [0, ...HORIZON_HOURS].map((h, idx) => ({
      idx,
      ...utcHourDow(nowMs + h * 3_600_000),
    }));
    const batch = buildMlBatchQuery(nodes, slots, handle);
    if (!batch) return null;

    const [pRows] = await conn.query<BatchPredRow[]>({
      sql: batch.sql,
      values: batch.params,
      timeout: QUERY_TIMEOUT_MS,
    });
    const result = new Map<string, (number | null)[]>();
    for (const row of pRows) {
      const name = String(row.node_name).toUpperCase();
      const idx = Number(row.slot_idx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= slots.length) continue;
      let preds = result.get(name);
      if (!preds) {
        preds = new Array<number | null>(slots.length).fill(null);
        result.set(name, preds);
      }
      preds[idx] = parseMlPrediction(row.pred);
    }
    return result.size > 0 ? result : null;
  } catch {
    return null;
  }
}

export async function fetchLatencyForecast(
  conn: Connection,
  nodes: readonly TelemetryNode[],
  opts?: ForecastOptions,
): Promise<ForecastPayload> {
  const nowMs = Date.now();
  const [emaRows] = await conn.query<EmaRow[]>({
    sql: `
    SELECT UPPER(node_name) AS node_name, ROUND(AVG(rtt_ms), 1) AS ema_ms
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL 15 MINUTE
      AND status = 'ONLINE' AND rtt_ms IS NOT NULL AND rtt_ms > 0
    GROUP BY UPPER(node_name)
    `,
    timeout: QUERY_TIMEOUT_MS,
  });
  const emaMap = new Map(emaRows.map((r) => [String(r.node_name).toUpperCase(), Number(r.ema_ms)]));

  const mlPreds = opts?.enableMl ? await tryHeatwaveMl(conn, nodes, nowMs, opts) : null;

  // Load trimmed-mean diurnal baseline from latency_forecast_train (cached 5m in-isolate)
  const slotMap = new Map<string, number>();
  const hourMap = new Map<string, number[]>();
  const nodeAvg = new Map<string, number[]>();

  const ingestBaseline = (rows: BaselineRow[]) => {
    for (const r of rows) {
      const nm = String(r.node_name).toUpperCase();
      const val = Number(r.base_ms);
      if (!Number.isFinite(val) || val <= 0) continue;
      const k = `${nm}:${r.day_of_week}:${r.hour_of_day}`;
      if (!slotMap.has(k)) slotMap.set(k, val);
      const hk = `${nm}:${r.hour_of_day}`;
      const hArr = hourMap.get(hk) || [];
      hArr.push(val);
      hourMap.set(hk, hArr);
      const nArr = nodeAvg.get(nm) || [];
      nArr.push(val);
      nodeAvg.set(nm, nArr);
    }
  };

  if (cachedTrainRows && cachedTrainRows.expiresAt > nowMs) {
    ingestBaseline(cachedTrainRows.rows);
  } else {
    try {
      const [trainRows] = await conn.query<BaselineRow[]>({
        sql: `
        SELECT UPPER(node_name) AS node_name, hour_of_day, day_of_week, scrape_duration_ms AS base_ms
        FROM latency_forecast_train
        WHERE scrape_duration_ms > 0
        `,
        timeout: QUERY_TIMEOUT_MS,
      });
      if (trainRows.length > 0) {
        cachedTrainRows = { rows: trainRows, expiresAt: nowMs + BASELINE_CACHE_TTL_MS };
      }
      ingestBaseline(trainRows);
    } catch {
      // Table may not exist in fresh installs; live fallback below handles it.
    }
  }

  const missingNames = nodes
    .filter((n) => !n.hub && !nodeAvg.has(n.name))
    .map((n) => n.name.toLowerCase());

  if (missingNames.length > 0) {
    const placeholders = missingNames.map(() => "?").join(",");
    const [liveBaseRows] = await conn.query<BaselineRow[]>({
      sql: `
      SELECT UPPER(node_name) AS node_name, HOUR(recorded_at) AS hour_of_day,
             DAYOFWEEK(recorded_at) AS day_of_week, ROUND(AVG(rtt_ms), 1) AS base_ms
      FROM vm_telemetry
      WHERE node_name IN (${placeholders})
        AND recorded_at >= UTC_TIMESTAMP() - INTERVAL 24 HOUR
        AND status = 'ONLINE' AND rtt_ms IS NOT NULL AND rtt_ms > 0
      GROUP BY UPPER(node_name), HOUR(recorded_at), DAYOFWEEK(recorded_at)
      `,
      values: missingNames,
      timeout: QUERY_TIMEOUT_MS,
    });
    ingestBaseline(liveBaseRows);
  }

  const lookupBase = (name: string, tsMs: number): number | null => {
    const { hour, dow } = utcHourDow(tsMs);
    const exact = slotMap.get(`${name}:${dow}:${hour}`);
    if (exact !== undefined) return exact;
    const sameHour = hourMap.get(`${name}:${hour}`);
    if (sameHour && sameHour.length) {
      return Math.round((sameHour.reduce((a, b) => a + b, 0) / sameHour.length) * 10) / 10;
    }
    const all = nodeAvg.get(name);
    if (all && all.length) {
      return Math.round((all.reduce((a, b) => a + b, 0) / all.length) * 10) / 10;
    }
    return null;
  };

  const out: Record<string, NodeForecast> = {};
  for (const n of nodes) {
    if (n.hub) {
      out[n.name] = { predicted_ms: 0, baseline_ms: 0, ema_ms: 0, period_s: 3.0, anomaly: false, horizon: [] };
      continue;
    }
    const ema = emaMap.get(n.name) ?? (n.rtt_ms && n.rtt_ms > 0 ? n.rtt_ms : null);
    const mlVec = mlPreds?.get(n.name);
    const baseNow = mlVec?.[0] ?? lookupBase(n.name, nowMs);
    const futureBases = HORIZON_HOURS.map((h, idx) => mlVec?.[idx + 1] ?? lookupBase(n.name, nowMs + h * 3_600_000));
    const predicted = blendForecast(baseNow, ema);
    const horizon = buildHorizonSeries(nowMs, baseNow, ema, futureBases);

    out[n.name] = {
      predicted_ms: predicted,
      baseline_ms: baseNow,
      ema_ms: ema,
      period_s: latencyToPeriod(predicted ?? ema),
      anomaly: isLatencyAnomaly(n.rtt_ms, predicted),
      horizon,
    };
  }

  return {
    engine: mlPreds ? "heatwave-ml" : "statistical-baseline",
    generated_at: nowMs,
    horizon_hours: HORIZON_HOURS,
    nodes: out,
  };
}
