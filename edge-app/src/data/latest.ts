import type { Connection, RowDataPacket } from "mysql2/promise";
import { fmtUptime, numOrNull, QUERY_TIMEOUT_MS } from "./connection.ts";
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

const OFFLINE_AFTER_SEC = 120;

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
