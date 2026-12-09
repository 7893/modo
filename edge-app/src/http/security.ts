export const ROBOTS_TAG =
  "noindex, nofollow, noarchive, nosnippet, noimageindex, notranslate, max-snippet:0, noai, noimageai";

export const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate, max-age=0";

export function normalizeHistoryRange(raw: string | null): "24h" | "7d" {
  return (raw || "24h").toLowerCase() === "7d" ? "7d" : "24h";
}

export function normalizeLongRange(raw: string | null): "30d" | "90d" | "all" {
  const v = (raw || "30d").toLowerCase();
  if (v === "90d" || v === "all") return v;
  return "30d";
}

export function canonicalCacheUrl(requestUrl: string): string {
  const url = new URL(requestUrl);
  if (url.pathname === "/api/history.json") {
    const range = normalizeHistoryRange(url.searchParams.get("range"));
    return `${url.origin}/api/history.json?range=${range}`;
  }
  if (url.pathname === "/api/long-history.json") {
    const range = normalizeLongRange(url.searchParams.get("range"));
    return `${url.origin}/api/long-history.json?range=${range}`;
  }
  return `${url.origin}${url.pathname}`;
}

const BOT_UA_RE =
  /(googlebot|bingbot|msnbot|baiduspider|yandexbot|duckduckbot|applebot|amazonbot|gptbot|oai-searchbot|claudebot|perplexitybot|ccbot|diffbot|imagesiftbot|youbot|petalbot|semrushbot|ahrefsbot|mj12bot|dotbot|rogerbot|twitterbot|linkedinbot|slackbot|telegrambot|discordbot|seznambot|adsbot|exabot|blexbot|coccocbot|barkrowler|qwantify|crawler|spider|slurp|archiver|wayback|bingpreview|googleother|google-inspectiontool|google-extended|apis-google|mediapartners|feedfetcher|chatgpt|openai|claude|anthropic|perplexity|cohere|bytespider|toutiaospider|yisouspider|sogou.*spider|360spider|haosouspider|naver|yeti|daum|facebookexternalhit|facebookcatalog|meta-external|pinterest|whatsapp|commoncrawl|omgili|imagesift|semrush|ahrefs|screaming|sitebulb|censys|shodan|zgrab|nuclei|headlesschrome|phantomjs|puppeteer|playwright|selenium|httrack|jina|firecrawl|crawl4ai|tavily|serpapi|brightdata|oxylabs|scrapingbee|zenrows|scraperapi)/i;

const PROBE_UA_RE =
  /(curl\/|wget|python-requests|python-urllib|aiohttp|httpx|scrapy|pycurl|go-http-client|apache-httpclient|okhttp|axios|node-fetch|undici|libwww-perl)/i;

const MOBILE_UA_RE =
  /(android.*mobile|iphone|ipod|blackberry|iemobile|opera mini|mobile safari|harmonyos|windows phone)/i;

export function isBotOrProbe(request: Request): boolean {
  const ua = request.headers.get("user-agent") ?? "";
  if (ua.trim().length === 0) return true;
  return BOT_UA_RE.test(ua) || PROBE_UA_RE.test(ua);
}

export function isMobileRequest(request: Request): boolean {
  const view = (new URL(request.url).searchParams.get("view") || "").trim().toLowerCase();
  if (view === "mobile") return true;
  if (view === "desktop") return false;
  if ((request.headers.get("sec-ch-ua-mobile") || "").trim() === "?1") return true;
  return MOBILE_UA_RE.test(request.headers.get("user-agent") ?? "");
}

export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function buildDocumentCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function securityHeaders(contentType: string, nonce?: string): Headers {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": NO_STORE_CACHE_CONTROL,
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Permitted-Cross-Domain-Policies": "none",
    "X-Robots-Tag": ROBOTS_TAG,
    "TDM-Reservation": "1",
  });
  if (nonce) {
    headers.set("Content-Security-Policy", buildDocumentCsp(nonce));
  }
  return headers;
}

export function plainError(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: securityHeaders("text/plain; charset=utf-8"),
  });
}

export function robotsResponse(): Response {
  const headers = securityHeaders("text/plain; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=86400");
  return new Response("User-agent: *\nDisallow: /\n", { status: 200, headers });
}
