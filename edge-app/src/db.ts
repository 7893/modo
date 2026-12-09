import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";
import { assignNodeColors, resolveRegion, type RegionGroup } from "./nodes.ts";

export interface NodeInventory {
  os_name: string;
  kernel: string;
  arch: string;
  cpu_cores: number | null;
  boot_at: string | null;
}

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
  load5: number | null;
  load15: number | null;
  cpu_num: number | null;
  cpu_iowait: number | null;
  cpu_steal: number | null;
  mem_num: number | null;
  mem_total_bytes: number | null;
  mem_avail_bytes: number | null;
  swap_pct: number | null;
  disk_num: number | null;
  disk_total_gb: number | null;
  disk_used_gb: number | null;
  disk_read_bps: number | null;
  disk_write_bps: number | null;
  rx_bps: number;
  tx_bps: number;
  net_err_sec: number | null;
  tcp_conns: number | null;
  failed_units: number | null;
  rtt_ms: number | null;
  log_status: "ok" | "quiet" | "offline";
  log_events: number;
  inventory: NodeInventory | null;
}

export interface HistoryNodeBucket {
  cpu: number | null;
  iow: number | null;
  stl: number | null;
  mem: number | null;
  swp: number | null;
  rx: number;
  tx: number;
  rtt: number | null;
  tcp: number | null;
  err: number | null;
  dr: number | null;
  dw: number | null;
  l1: number | null;
}

export interface HistorySample {
  ts: number;
  nodes: Record<string, HistoryNodeBucket>;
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
  cpu_iowait: number | null;
  cpu_steal: number | null;
  mem_usage_percent: number | null;
  mem_total_bytes: number | null;
  mem_available_bytes: number | null;
  swap_pct: number | null;
  disk_usage_percent: number | null;
  disk_total_gb: number | null;
  disk_used_gb: number | null;
  disk_read_bps: number | null;
  disk_write_bps: number | null;
  net_in_bytes_sec: number | null;
  net_out_bytes_sec: number | null;
  net_err_sec: number | null;
  tcp_conns: number | null;
  failed_units: number | null;
  rtt_ms: number | null;
  load1: number | null;
  load5: number | null;
  load15: number | null;
  uptime_s: number | null;
  logs_ok: number | null;
  log_events: number | null;
  age_s: number | null;
}

interface InventoryRow extends RowDataPacket {
  node_name: string;
  os_name: string | null;
  kernel: string | null;
  arch: string | null;
  cpu_cores: number | null;
  boot_at: Date | string | null;
}

interface BucketRow extends RowDataPacket {
  bucket_s: number;
  node_name: string;
  cpu: number | null;
  iow: number | null;
  stl: number | null;
  mem: number | null;
  swp: number | null;
  rx: number | null;
  tx: number | null;
  rtt: number | null;
  tcp: number | null;
  err: number | null;
  dr: number | null;
  dw: number | null;
  l1: number | null;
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

export function numOrNull(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

async function fetchInventoryMap(conn: Connection): Promise<Record<string, NodeInventory>> {
  try {
    const [rows] = await conn.query<InventoryRow[]>({
      sql: "SELECT node_name, os_name, kernel, arch, cpu_cores, boot_at FROM node_inventory",
      timeout: QUERY_TIMEOUT_MS,
    });
    const out: Record<string, NodeInventory> = {};
    for (const r of rows) {
      const boot = r.boot_at instanceof Date ? r.boot_at.toISOString() : (r.boot_at ? String(r.boot_at) : null);
      out[String(r.node_name).toUpperCase()] = {
        os_name: String(r.os_name || ""),
        kernel: String(r.kernel || ""),
        arch: String(r.arch || ""),
        cpu_cores: numOrNull(r.cpu_cores),
        boot_at: boot,
      };
    }
    return out;
  } catch {
    return {};
  }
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
          node_name, region, cpu_usage_percent, cpu_iowait, cpu_steal,
          mem_usage_percent, mem_total_bytes, mem_available_bytes, swap_pct,
          disk_usage_percent, disk_total_gb, disk_used_gb, disk_read_bps, disk_write_bps,
          net_in_bytes_sec, net_out_bytes_sec, net_err_sec, tcp_conns, failed_units,
          rtt_ms, load1, load5, load15, uptime_s, logs_ok, log_events,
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
  const [firstRows, invMap] = await Promise.all([queryWindow(2), fetchInventoryMap(conn)]);
  const rows = firstRows.length > 0 ? firstRows : await queryWindow(48);

  const hubHint = (hubOverride || "").trim().toUpperCase();
  const autoHub =
    hubHint || rows.find((r) => numOrNull(r.rtt_ms) === 0)?.node_name?.toUpperCase() || "";

  const preliminary: TelemetryNode[] = rows.map((r) => {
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
      status: online ? "online" : "offline",
      age_s: age,
      uptime_s: uptimeS,
      uptime: fmtUptime(uptimeS),
      load1: numOrNull(r.load1),
      load5: numOrNull(r.load5),
      load15: numOrNull(r.load15),
      cpu_num: numOrNull(r.cpu_usage_percent),
      cpu_iowait: numOrNull(r.cpu_iowait),
      cpu_steal: numOrNull(r.cpu_steal),
      mem_num: numOrNull(r.mem_usage_percent),
      mem_total_bytes: numOrNull(r.mem_total_bytes),
      mem_avail_bytes: numOrNull(r.mem_available_bytes),
      swap_pct: numOrNull(r.swap_pct),
      disk_num: numOrNull(r.disk_usage_percent),
      disk_total_gb: numOrNull(r.disk_total_gb),
      disk_used_gb: numOrNull(r.disk_used_gb),
      disk_read_bps: numOrNull(r.disk_read_bps),
      disk_write_bps: numOrNull(r.disk_write_bps),
      rx_bps: Math.max(0, numOrNull(r.net_in_bytes_sec) ?? 0),
      tx_bps: Math.max(0, numOrNull(r.net_out_bytes_sec) ?? 0),
      net_err_sec: numOrNull(r.net_err_sec),
      tcp_conns: numOrNull(r.tcp_conns),
      failed_units: numOrNull(r.failed_units),
      rtt_ms: numOrNull(r.rtt_ms),
      log_status: !online ? "offline" : logsOk ? "ok" : "quiet",
      log_events: Math.max(0, Math.round(numOrNull(r.log_events) ?? 0)),
      inventory: invMap[name] || null,
    };
  });

  const colors = assignNodeColors(preliminary);
  let minAgeS: number | null = null;
  for (const n of preliminary) {
    n.color = colors[n.name] || "#5db8a8";
    if (n.age_s !== null && (minAgeS === null || n.age_s < minAgeS)) minAgeS = n.age_s;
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
      ROUND(AVG(cpu_iowait), 2) AS iow,
      ROUND(AVG(cpu_steal), 2) AS stl,
      ROUND(AVG(mem_usage_percent), 2) AS mem,
      ROUND(AVG(swap_pct), 2) AS swp,
      ROUND(AVG(net_in_bytes_sec), 1) AS rx,
      ROUND(AVG(net_out_bytes_sec), 1) AS tx,
      ROUND(AVG(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms END), 1) AS rtt,
      ROUND(AVG(tcp_conns), 0) AS tcp,
      ROUND(AVG(net_err_sec), 2) AS err,
      ROUND(AVG(disk_read_bps), 0) AS dr,
      ROUND(AVG(disk_write_bps), 0) AS dw,
      ROUND(AVG(load1), 2) AS l1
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
      iow: numOrNull(r.iow),
      stl: numOrNull(r.stl),
      mem: numOrNull(r.mem),
      swp: numOrNull(r.swp),
      rx: Math.max(0, numOrNull(r.rx) ?? 0),
      tx: Math.max(0, numOrNull(r.tx) ?? 0),
      rtt: numOrNull(r.rtt),
      tcp: numOrNull(r.tcp),
      err: numOrNull(r.err),
      dr: numOrNull(r.dr),
      dw: numOrNull(r.dw),
      l1: numOrNull(r.l1),
    };
  }

  return { range, bucket_s: bucketSec, generated_at: Date.now(), samples: Array.from(byBucket.values()) };
}
