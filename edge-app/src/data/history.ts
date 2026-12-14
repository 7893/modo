import type { Connection, RowDataPacket } from "mysql2/promise";
import { numOrNull, QUERY_TIMEOUT_MS } from "./connection.ts";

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
      ROUND(AVG(CASE WHEN logs_ok IS NOT NULL THEN net_in_bytes_sec END), 1) AS rx,
      ROUND(AVG(CASE WHEN logs_ok IS NOT NULL THEN net_out_bytes_sec END), 1) AS tx,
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
