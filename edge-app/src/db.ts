import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { assignNodeColors, resolveRegion, type RegionGroup } from "./nodes.ts";

export interface TelemetryNode {
  name: string;
  region: string;
  group: RegionGroup;
  city: string;
  lon: number;
  lat: number;
  hub: boolean;
  color: string;
  status: "online" | "offline";
  age_s: number | null;
  uptime_s: number | null;
  uptime: string;
  load1: number | null;
  cpu_num: number | null;
  mem_num: number | null;
  disk_num: number | null;
  disk_total_gb: number | null;
  disk_used_gb: number | null;
  rx_bps: number;
  tx_bps: number;
  rtt_ms: number | null;
  log_status: "ok" | "quiet" | "offline";
  log_events: number;
}

export interface HistorySample {
  ts: number;
  nodes: Record<string, { cpu: number | null; mem: number | null; rx: number; tx: number; rtt: number | null }>;
}

export interface HistoryPayload {
  range: "24h" | "7d";
  bucket_s: number;
  generated_at: number;
  samples: HistorySample[];
}

interface LatestRow extends RowDataPacket {
  node_name: string;
  region: string | null;
  cpu_usage_percent: number | null;
  mem_usage_percent: number | null;
  disk_usage_percent: number | null;
  net_in_bytes_sec: number | null;
  net_out_bytes_sec: number | null;
  rtt_ms: number | null;
  load1: number | null;
  uptime_s: number | null;
  disk_total_gb: number | null;
  disk_used_gb: number | null;
  logs_ok: number | null;
  log_events: number | null;
  age_s: number | null;
}

interface BucketRow extends RowDataPacket {
  bucket_s: number;
  node_name: string;
  cpu: number | null;
  mem: number | null;
  rx: number | null;
  tx: number | null;
  rtt: number | null;
}

const OFFLINE_AFTER_SEC = 120;
export const QUERY_TIMEOUT_MS = 8_000;

export function fmtUptime(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "--";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export async function openDb(hd: Hyperdrive): Promise<Connection> {
  return createConnection({
    host: hd.host,
    port: hd.port,
    user: hd.user,
    password: hd.password,
    database: hd.database,
    disableEval: true,
    connectTimeout: 10_000,
    timezone: "Z",
  });
}

function numOrNull(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export async function fetchLatestNodes(
  conn: Connection,
  hubOverride?: string,
): Promise<{ nodes: TelemetryNode[]; minAgeS: number | null }> {
  const queryWindow = async (hours: number) => {
    const [r] = await conn.query<LatestRow[]>({
      sql: `
      WITH recent AS (
        SELECT
          node_name, region, cpu_usage_percent, mem_usage_percent,
          disk_usage_percent, net_in_bytes_sec, net_out_bytes_sec,
          rtt_ms, load1, uptime_s, disk_total_gb, disk_used_gb,
          logs_ok, log_events,
          GREATEST(0, TIMESTAMPDIFF(SECOND, recorded_at, UTC_TIMESTAMP())) AS age_s,
          ROW_NUMBER() OVER (PARTITION BY node_name ORDER BY id DESC) AS rn
        FROM vm_telemetry
        WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL ? HOUR
          AND logs_ok IS NOT NULL
      )
      SELECT * FROM recent WHERE rn = 1 ORDER BY node_name ASC
      `,
      values: [hours],
      timeout: QUERY_TIMEOUT_MS,
    });
    return r;
  };
  let rows = await queryWindow(2);
  if (rows.length === 0) rows = await queryWindow(48);

  const hubHint = (hubOverride || "").trim().toUpperCase();
  const autoHub =
    hubHint ||
    rows.find((r) => numOrNull(r.rtt_ms) === 0)?.node_name?.toUpperCase() ||
    "";

  const preliminary = rows.map((r) => {
    const name = String(r.node_name).toUpperCase();
    const geo = resolveRegion(name, r.region);
    const hub = Boolean(autoHub && name === autoHub);
    const age = numOrNull(r.age_s);
    const online = age !== null && age <= OFFLINE_AFTER_SEC;
    const logsOk = Number(r.logs_ok ?? 0) === 1;
    const uptimeS = numOrNull(r.uptime_s);
    return {
      name,
      region: (r.region || "").trim() || geo.city,
      group: geo.group,
      city: hub ? `${geo.city} · HUB` : geo.city,
      lon: geo.lon,
      lat: geo.lat,
      hub,
      color: "#5db8a8",
      status: online ? ("online" as const) : ("offline" as const),
      age_s: age,
      uptime_s: uptimeS,
      uptime: fmtUptime(uptimeS),
      load1: numOrNull(r.load1),
      cpu_num: numOrNull(r.cpu_usage_percent),
      mem_num: numOrNull(r.mem_usage_percent),
      disk_num: numOrNull(r.disk_usage_percent),
      disk_total_gb: numOrNull(r.disk_total_gb),
      disk_used_gb: numOrNull(r.disk_used_gb),
      rx_bps: Math.max(0, numOrNull(r.net_in_bytes_sec) ?? 0),
      tx_bps: Math.max(0, numOrNull(r.net_out_bytes_sec) ?? 0),
      rtt_ms: numOrNull(r.rtt_ms),
      log_status: !online ? ("offline" as const) : logsOk ? ("ok" as const) : ("quiet" as const),
      log_events: Math.max(0, Math.round(numOrNull(r.log_events) ?? 0)),
    };
  });

  const colors = assignNodeColors(preliminary);
  let minAgeS: number | null = null;
  for (const n of preliminary) {
    n.color = colors[n.name] || "#5db8a8";
    if (n.age_s !== null && (minAgeS === null || n.age_s < minAgeS)) {
      minAgeS = n.age_s;
    }
  }
  return { nodes: preliminary, minAgeS };
}

export async function fetchHistory(conn: Connection, range: "24h" | "7d"): Promise<HistoryPayload> {
  const hours = range === "7d" ? 168 : 24;
  const bucketSec = range === "7d" ? 7200 : 900;

  const [rows] = await conn.query<BucketRow[]>({
    sql: `
    SELECT
      FLOOR(UNIX_TIMESTAMP(recorded_at) / ?) * ? AS bucket_s,
      UPPER(node_name) AS node_name,
      ROUND(AVG(cpu_usage_percent), 2) AS cpu,
      ROUND(AVG(mem_usage_percent), 2) AS mem,
      ROUND(AVG(net_in_bytes_sec), 1) AS rx,
      ROUND(AVG(net_out_bytes_sec), 1) AS tx,
      ROUND(AVG(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms END), 1) AS rtt
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL ? HOUR
      AND status = 'ONLINE'
    GROUP BY bucket_s, UPPER(node_name)
    ORDER BY bucket_s ASC
    `,
    values: [bucketSec, bucketSec, hours],
    timeout: QUERY_TIMEOUT_MS,
  });

  const byBucket = new Map<number, HistorySample>();
  for (const r of rows) {
    const ts = Number(r.bucket_s) * 1000;
    let sample = byBucket.get(ts);
    if (!sample) {
      sample = { ts, nodes: {} };
      byBucket.set(ts, sample);
    }
    sample.nodes[String(r.node_name).toUpperCase()] = {
      cpu: numOrNull(r.cpu),
      mem: numOrNull(r.mem),
      rx: Math.max(0, numOrNull(r.rx) ?? 0),
      tx: Math.max(0, numOrNull(r.tx) ?? 0),
      rtt: numOrNull(r.rtt),
    };
  }

  return {
    range,
    bucket_s: bucketSec,
    generated_at: Date.now(),
    samples: Array.from(byBucket.values()),
  };
}
