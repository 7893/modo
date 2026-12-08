import type { Connection, RowDataPacket } from "mysql2/promise";
import type { TelemetryNode } from "./db.ts";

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

interface PredRow extends RowDataPacket {
  pred: string | Record<string, unknown> | null;
}

const HORIZON_HOURS = [1, 2, 3, 4, 5, 6];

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
): Promise<Map<string, (number | null)[]> | null> {
  try {
    const [stRows] = await conn.query<StatusRow[]>("SHOW GLOBAL STATUS LIKE 'rapid_ml_status'");
    if (!stRows[0] || stRows[0].Value !== "ON") return null;

    const [mRows] = await conn.query<ModelRow[]>(
      `SELECT model_handle FROM ML_SCHEMA_admin.MODEL_CATALOG
       WHERE train_table_name = 'modo_db.latency_forecast_train'
         AND task = 'regression' AND model_type IS NOT NULL
       ORDER BY model_id DESC LIMIT 1`,
    );
    const handle = mRows[0]?.model_handle;
    if (!handle) return null;

    const slots = [0, ...HORIZON_HOURS].map((h) => utcHourDow(nowMs + h * 3_600_000));
    const result = new Map<string, (number | null)[]>();

    for (const n of nodes) {
      if (n.hub) continue;
      const preds: (number | null)[] = [];
      for (const slot of slots) {
        const [pRows] = await conn.query<PredRow[]>(
          `SELECT sys.ML_PREDICT_ROW(
            JSON_OBJECT('id', 0, 'node_name', ?, 'hour_of_day', ?, 'day_of_week', ?,
              'cpu_usage_percent', ?, 'mem_usage_percent', ?, 'net_in_mb', ?),
            ?, NULL
          ) AS pred`,
          [
            n.name.toLowerCase(),
            slot.hour,
            slot.dow,
            n.cpu_num ?? 0,
            n.mem_num ?? 0,
            Math.round((n.rx_bps / 1_000_000) * 100) / 100,
            handle,
          ],
        );
        const raw = pRows[0]?.pred;
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        const v = parsed?.Prediction ?? parsed?.ml_results?.predictions?.scrape_duration_ms;
        const num = Number(v);
        preds.push(Number.isFinite(num) && num > 0 ? Math.round(num * 10) / 10 : null);
      }
      result.set(n.name, preds);
    }
    return result.size > 0 ? result : null;
  } catch {
    return null;
  }
}

export async function fetchLatencyForecast(
  conn: Connection,
  nodes: readonly TelemetryNode[],
): Promise<ForecastPayload> {
  const nowMs = Date.now();
  const [emaRows] = await conn.query<EmaRow[]>(`
    SELECT UPPER(node_name) AS node_name, ROUND(AVG(rtt_ms), 1) AS ema_ms
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL 15 MINUTE
      AND status = 'ONLINE' AND rtt_ms IS NOT NULL AND rtt_ms > 0
    GROUP BY UPPER(node_name)
  `);
  const emaMap = new Map(emaRows.map((r) => [String(r.node_name).toUpperCase(), Number(r.ema_ms)]));

  const mlPreds = await tryHeatwaveMl(conn, nodes, nowMs);

  // Load trimmed-mean diurnal baseline from latency_forecast_train + recent 7d telemetry fallback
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

  try {
    const [trainRows] = await conn.query<BaselineRow[]>(`
      SELECT UPPER(node_name) AS node_name, hour_of_day, day_of_week, scrape_duration_ms AS base_ms
      FROM latency_forecast_train
      WHERE scrape_duration_ms > 0
    `);
    ingestBaseline(trainRows);
  } catch {
    // Table may not exist in fresh installs; live telemetry fallback below handles it.
  }

  const missingNames = nodes
    .filter((n) => !n.hub && !nodeAvg.has(n.name))
    .map((n) => n.name.toLowerCase());

  if (missingNames.length > 0) {
    const placeholders = missingNames.map(() => "?").join(",");
    const [liveBaseRows] = await conn.query<BaselineRow[]>(
      `
      SELECT UPPER(node_name) AS node_name, HOUR(recorded_at) AS hour_of_day,
             DAYOFWEEK(recorded_at) AS day_of_week, ROUND(AVG(rtt_ms), 1) AS base_ms
      FROM vm_telemetry
      WHERE node_name IN (${placeholders})
        AND recorded_at >= UTC_TIMESTAMP() - INTERVAL 24 HOUR
        AND status = 'ONLINE' AND rtt_ms IS NOT NULL AND rtt_ms > 0
      GROUP BY UPPER(node_name), HOUR(recorded_at), DAYOFWEEK(recorded_at)
      `,
      missingNames,
    );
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
