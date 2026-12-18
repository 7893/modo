import { openDb } from "./data/connection.ts";
import { fetchLatencyForecast } from "./data/forecast.ts";
import { fetchHistory } from "./data/history.ts";
import { fetchLatestNodes } from "./data/latest.ts";
import { fetchLongHistory } from "./data/long-history.ts";
import {
  NO_STORE_CACHE_CONTROL,
  canonicalCacheUrl,
  generateCspNonce,
  isBotOrProbe,
  isMobileRequest,
  normalizeHistoryRange,
  normalizeLongRange,
  plainError,
  robotsResponse,
  securityHeaders,
} from "./http/security.ts";
import { LANG_COOKIE, resolveLocale } from "./ui/i18n/index.ts";
import { renderMobileHtml } from "./ui/mobile/mobile-template.ts";
import { renderDashboardHtml } from "./ui/template.ts";

export interface Env {
  MODO_DB: Hyperdrive;
  TOPOLOGY_HUB_NODE?: string;
}

const STATUS_CACHE_TTL_S = 15;
const HISTORY_24H_CACHE_TTL_S = 60;
const HISTORY_7D_CACHE_TTL_S = 300;
const LONG_HISTORY_CACHE_TTL_S = 300;

async function cachedJson(
  cacheUrl: string,
  ctx: ExecutionContext,
  ttlSeconds: number,
  producer: () => Promise<unknown>,
): Promise<Response> {
  const cache = caches.default;
  const cacheKey = new Request(cacheUrl, { method: "GET" });
  const hit = await cache.match(cacheKey);
  if (hit) {
    const resp = new Response(hit.body, hit);
    resp.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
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
    const anomalies = nodes.filter((n) => forecast.nodes[n.name]?.anomaly || forecast.anomalies[n.name]?.flagged).length;

    return {
      updated_at: Date.now(),
      age_s: minAgeS,
      stale: minAgeS === null || minAgeS > 120,
      summary: { online, total: nodes.length, logs_ok: logsOk, anomalies },
      forecast_engine: forecast.engine,
      nodes: nodes.map((n) => ({
        ...n,
        forecast: forecast.nodes[n.name] || null,
        metric_forecasts: forecast.metrics[n.name] || {},
        ml_anomaly: forecast.anomalies[n.name] || null,
      })),
    };
  } finally {
    await conn.end().catch(() => {});
  }
}

async function handleHistory(env: Env, range: "24h" | "7d"): Promise<unknown> {
  const conn = await openDb(env.MODO_DB);
  try {
    return await fetchHistory(conn, range);
  } finally {
    await conn.end().catch(() => {});
  }
}

async function handleLongHistory(env: Env, range: "30d" | "90d" | "all"): Promise<unknown> {
  const conn = await openDb(env.MODO_DB);
  try {
    return await fetchLongHistory(conn, range);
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
        const mobile = isMobileRequest(request);
        const { locale, explicit } = resolveLocale(request);
        const html = mobile ? renderMobileHtml(nonce, locale) : renderDashboardHtml(nonce, locale);
        const headers = securityHeaders("text/html; charset=utf-8", nonce);
        headers.set("Vary", "User-Agent, Sec-CH-UA-Mobile, Accept-Language, Cookie");
        if (explicit) {
          headers.append("Set-Cookie", `${LANG_COOKIE}=${explicit}; Path=/; Max-Age=31536000; SameSite=Lax`);
        }
        return new Response(html, { status: 200, headers });
      }

      if (path === "/api/status.json") {
        return await cachedJson(canonicalCacheUrl(request.url), ctx, STATUS_CACHE_TTL_S, () => handleStatus(env));
      }

      if (path === "/api/history.json") {
        const range = normalizeHistoryRange(url.searchParams.get("range"));
        const ttl = range === "7d" ? HISTORY_7D_CACHE_TTL_S : HISTORY_24H_CACHE_TTL_S;
        return await cachedJson(canonicalCacheUrl(request.url), ctx, ttl, () => handleHistory(env, range));
      }

      if (path === "/api/long-history.json") {
        const range = normalizeLongRange(url.searchParams.get("range"));
        return await cachedJson(canonicalCacheUrl(request.url), ctx, LONG_HISTORY_CACHE_TTL_S, () => handleLongHistory(env, range));
      }

      return plainError(404, "Not Found\n");
    } catch (err) {
      console.error("Worker error:", err);
      return plainError(503, "Service Unavailable\n");
    }
  },
} satisfies ExportedHandler<Env>;
