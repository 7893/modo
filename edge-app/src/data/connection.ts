import { createConnection, type Connection } from "mysql2/promise";

export const QUERY_TIMEOUT_MS = 8_000;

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

export function fmtUptime(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "--";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
