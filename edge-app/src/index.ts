import { fetchHistory, fetchLatestNodes, openDb } from "./db.ts";
import { fetchLatencyForecast } from "./forecast.ts";
import {
  generateCspNonce,
  isBotOrProbe,
  plainError,
  robotsResponse,
  securityHeaders,
} from "./security.ts";
import { renderDashboardHtml } from "./ui/template.ts";

export interface Env {
  MODO_DB: Hyperdrive;
  TOPOLOGY_HUB_NODE?: string;
}

const STATUS_CACHE_TTL_S = 15;
const HISTORY_CACHE_TTL_S = 30;

async function cachedJson(
  request: Request,
  ctx: ExecutionContext,
  ttlSeconds: number,
  producer: () => Promise<unknown>,
): Promise<Response> {
  const cache = caches.default;
  const cacheKey = new Request(request.url, { method: "GET" });
  const hit = await cache.match(cacheKey);
  if (hit) {
    const resp = new Response(hit.body, hit);
    resp.headers.set("X-Edge-Cache", "HIT");
    return resp;
  }

  const data = await producer();
  const body = JSON.stringify(data);
  const headers = securityHeaders("application/json; charset=utf-8");
  headers.set("X-Edge-Cache", "MISS");

  const clientResp = new Response(body, { status: 200, headers });

  const cacheHeaders = new Headers(headers);
  cacheHeaders.set("Cache-Control", `public, max-age=${ttlSeconds}`);
  ctx.waitUntil(cache.put(cacheKey, new Response(body, { status: 200, headers: cacheHeaders })));

  return clientResp;
}

async function handleStatus(env: Env): Promise<unknown> {
  const conn = await openDb(env.MODO_DB);
  try {
    const { nodes, minAgeS } = await fetchLatestNodes(conn, env.TOPOLOGY_HUB_NODE);
    const forecast = await fetchLatencyForecast(conn, nodes);
    const online = nodes.filter((n) => n.status === "online").length;
    const logsOk = nodes.filter((n) => n.log_status === "ok").length;
    const anomalies = nodes.filter((n) => forecast.nodes[n.name]?.anomaly).length;

    return {
      updated_at: Date.now(),
      age_s: minAgeS,
      stale: minAgeS === null || minAgeS > 120,
      summary: { online, total: nodes.length, logs_ok: logsOk, anomalies },
      forecast_engine: forecast.engine,
      nodes: nodes.map((n) => ({
        ...n,
        forecast: forecast.nodes[n.name] || null,
      })),
    };
  } finally {
    await conn.end().catch(() => {});
  }
}

async function handleHistory(env: Env, range: "24h" | "7d"): Promise<unknown> {
  const conn = await openDb(env.MODO_DB);
  try {
    const history = await fetchHistory(conn, range);
    const latest = await fetchLatestNodes(conn, env.TOPOLOGY_HUB_NODE);
    const forecast = await fetchLatencyForecast(conn, latest.nodes);
    return {
      ...history,
      forecast_engine: forecast.engine,
      forecast: forecast.nodes,
    };
  } finally {
    await conn.end().catch(() => {});
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/robots.txt" && request.method === "GET") {
      return robotsResponse();
    }

    if (isBotOrProbe(request)) {
      return plainError(403, "Forbidden\n");
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return plainError(405, "Method Not Allowed\n");
    }

    try {
      if (path === "/" || path === "/index.html") {
        const nonce = generateCspNonce();
        const html = renderDashboardHtml(nonce);
        return new Response(html, {
          status: 200,
          headers: securityHeaders("text/html; charset=utf-8", nonce),
        });
      }

      if (path === "/api/status.json") {
        return await cachedJson(request, ctx, STATUS_CACHE_TTL_S, () => handleStatus(env));
      }

      if (path === "/api/history.json") {
        const raw = (url.searchParams.get("range") || "24h").toLowerCase();
        const range = raw === "7d" ? "7d" : "24h";
        return await cachedJson(request, ctx, HISTORY_CACHE_TTL_S, () => handleHistory(env, range));
      }

      return plainError(404, "Not Found\n");
    } catch (err) {
      console.error("Worker error:", err);
      return plainError(503, "Service Unavailable\n");
    }
  },
} satisfies ExportedHandler<Env>;
