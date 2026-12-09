import type { Connection, RowDataPacket } from "mysql2/promise";
import { numOrNull, QUERY_TIMEOUT_MS } from "./db.ts";

export interface SlaDayCell {
  d: string;
  r: number;
  rtt: number | null;
  cpu: number | null;
  mem: number | null;
  dsk: number | null;
}

export interface SlaNodeSummary {
  sla_30d: number | null;
  sla_90d: number | null;
  days_tracked: number;
  days: Record<string, SlaDayCell>;
}

export interface LongSeriesBucket {
  ts: number;
  nodes: Record<
    string,
    { cpu: number | null; mem: number | null; dsk: number | null; rtt: number | null; rtt_peak: number | null; ratio: number | null }
  >;
}

export interface LongHistoryPayload {
  range: "7d" | "30d" | "90d" | "all";
  peak_label: "P95" | "MAX";
  generated_at: number;
  days_axis: string[];
  sla: Record<string, SlaNodeSummary>;
  series: LongSeriesBucket[];
}

interface DailyRow extends RowDataPacket {
  node_name: string;
  day_str: string;
  ts_s: number;
  online_ratio: number | null;
  cpu_avg: number | null;
  mem_avg: number | null;
  disk_avg: number | null;
  latency_avg: number | null;
  latency_max: number | null;
}

interface HourlyRow extends RowDataPacket {
  bucket_s: number;
  node_name: string;
  cpu: number | null;
  mem: number | null;
  dsk: number | null;
  rtt: number | null;
  rtt_peak: number | null;
  ratio: number | null;
}

function buildDayAxis(numDays: number): string[] {
  const out: string[] = [];
  const now = new Date();
  const baseUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let i = numDays - 1; i >= 0; i--) {
    out.push(new Date(baseUtc - i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

export async function fetchLongHistory(
  conn: Connection,
  range: "7d" | "30d" | "90d" | "all",
): Promise<LongHistoryPayload> {
  const daysAxis = buildDayAxis(90);
  const cutoff30 = daysAxis[Math.max(0, daysAxis.length - 30)];

  const [[dailyRows], [todayRows]] = await Promise.all([
    conn.query<DailyRow[]>({
      sql: `
      SELECT
        UPPER(node_name) AS node_name,
        DATE_FORMAT(day_bucket, '%Y-%m-%d') AS day_str,
        UNIX_TIMESTAMP(day_bucket) AS ts_s,
        online_ratio, cpu_avg, mem_avg, disk_avg,
        CASE WHEN latency_avg > 0 THEN latency_avg END AS latency_avg,
        CASE WHEN latency_max > 0 THEN latency_max END AS latency_max
      FROM vm_telemetry_daily
      WHERE day_bucket >= UTC_DATE() - INTERVAL 90 DAY
      ORDER BY day_bucket ASC, node_name ASC
      `,
      timeout: QUERY_TIMEOUT_MS,
    }),
    conn.query<DailyRow[]>({
      sql: `
      SELECT
        UPPER(node_name) AS node_name,
        DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS day_str,
        UNIX_TIMESTAMP(UTC_DATE()) AS ts_s,
        ROUND(SUM(online_count) / NULLIF(SUM(sample_count), 0), 4) AS online_ratio,
        ROUND(AVG(cpu_avg), 2) AS cpu_avg,
        ROUND(AVG(mem_avg), 2) AS mem_avg,
        ROUND(AVG(disk_avg), 2) AS disk_avg,
        ROUND(AVG(CASE WHEN latency_avg > 0 THEN latency_avg END), 1) AS latency_avg,
        MAX(CASE WHEN latency_max > 0 THEN latency_max END) AS latency_max
      FROM vm_telemetry_hourly
      WHERE hour_bucket >= UTC_DATE()
      GROUP BY UPPER(node_name)
      `,
      timeout: QUERY_TIMEOUT_MS,
    }),
  ]);

  const combined90 = dailyRows.concat(todayRows);
  const sla: Record<string, SlaNodeSummary> = {};
  const acc30: Record<string, number[]> = {};
  const acc90: Record<string, number[]> = {};

  for (const r of combined90) {
    const nm = String(r.node_name).toUpperCase();
    const dayStr = String(r.day_str);
    const ratio = numOrNull(r.online_ratio);
    if (!sla[nm]) {
      sla[nm] = { sla_30d: null, sla_90d: null, days_tracked: 0, days: {} };
      acc30[nm] = [];
      acc90[nm] = [];
    }
    const hadDay = Boolean(sla[nm].days[dayStr]);
    sla[nm].days[dayStr] = {
      d: dayStr,
      r: ratio ?? 0,
      rtt: numOrNull(r.latency_avg),
      cpu: numOrNull(r.cpu_avg),
      mem: numOrNull(r.mem_avg),
      dsk: numOrNull(r.disk_avg),
    };
    if (!hadDay) {
      sla[nm].days_tracked++;
      if (ratio !== null) {
        acc90[nm].push(ratio);
        if (dayStr >= cutoff30) acc30[nm].push(ratio);
      }
    }
  }

  for (const nm of Object.keys(sla)) {
    const a30 = acc30[nm];
    const a90 = acc90[nm];
    sla[nm].sla_30d = a30.length ? Math.round((a30.reduce((s, x) => s + x, 0) / a30.length) * 10000) / 100 : null;
    sla[nm].sla_90d = a90.length ? Math.round((a90.reduce((s, x) => s + x, 0) / a90.length) * 10000) / 100 : null;
  }

  const byBucket = new Map<number, LongSeriesBucket>();
  const peakLabel: "P95" | "MAX" = range === "7d" || range === "30d" ? "P95" : "MAX";

  if (range === "7d" || range === "30d") {
    const days = range === "7d" ? 7 : 30;
    const bucketSec = range === "7d" ? 7200 : 21600;
    const [hourly] = await conn.query<HourlyRow[]>({
      sql: `
      SELECT
        FLOOR(UNIX_TIMESTAMP(hour_bucket) / ?) * ? AS bucket_s,
        UPPER(node_name) AS node_name,
        ROUND(AVG(cpu_avg), 2) AS cpu,
        ROUND(AVG(mem_avg), 2) AS mem,
        ROUND(AVG(disk_avg), 2) AS dsk,
        ROUND(AVG(CASE WHEN latency_avg > 0 THEN latency_avg END), 1) AS rtt,
        ROUND(AVG(CASE WHEN latency_p95 > 0 THEN latency_p95 END), 1) AS rtt_peak,
        ROUND(AVG(online_ratio), 4) AS ratio
      FROM vm_telemetry_hourly
      WHERE hour_bucket >= UTC_TIMESTAMP() - INTERVAL ? DAY
      GROUP BY bucket_s, UPPER(node_name)
      ORDER BY bucket_s ASC
      `,
      values: [bucketSec, bucketSec, days],
      timeout: QUERY_TIMEOUT_MS,
    });
    for (const r of hourly) {
      const ts = Number(r.bucket_s) * 1000;
      let b = byBucket.get(ts);
      if (!b) {
        b = { ts, nodes: {} };
        byBucket.set(ts, b);
      }
      b.nodes[String(r.node_name).toUpperCase()] = {
        cpu: numOrNull(r.cpu),
        mem: numOrNull(r.mem),
        dsk: numOrNull(r.dsk),
        rtt: numOrNull(r.rtt),
        rtt_peak: numOrNull(r.rtt_peak),
        ratio: numOrNull(r.ratio),
      };
    }
  } else {
    const sourceRows =
      range === "90d"
        ? combined90
        : (
            await conn.query<DailyRow[]>({
              sql: `
              SELECT
                UPPER(node_name) AS node_name,
                DATE_FORMAT(day_bucket, '%Y-%m-%d') AS day_str,
                UNIX_TIMESTAMP(day_bucket) AS ts_s,
                online_ratio, cpu_avg, mem_avg, disk_avg,
                CASE WHEN latency_avg > 0 THEN latency_avg END AS latency_avg,
                CASE WHEN latency_max > 0 THEN latency_max END AS latency_max
              FROM vm_telemetry_daily
              ORDER BY day_bucket ASC, node_name ASC
              `,
              timeout: QUERY_TIMEOUT_MS,
            })
          )[0].concat(todayRows);
    for (const r of sourceRows) {
      const ts = Number(r.ts_s) * 1000;
      let b = byBucket.get(ts);
      if (!b) {
        b = { ts, nodes: {} };
        byBucket.set(ts, b);
      }
      b.nodes[String(r.node_name).toUpperCase()] = {
        cpu: numOrNull(r.cpu_avg),
        mem: numOrNull(r.mem_avg),
        dsk: numOrNull(r.disk_avg),
        rtt: numOrNull(r.latency_avg),
        rtt_peak: numOrNull(r.latency_max),
        ratio: numOrNull(r.online_ratio),
      };
    }
  }

  return { range, peak_label: peakLabel, generated_at: Date.now(), days_axis: daysAxis, sla, series: Array.from(byBucket.values()) };
}
