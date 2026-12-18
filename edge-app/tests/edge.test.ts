import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import {
  NO_STORE_CACHE_CONTROL,
  buildDocumentCsp,
  canonicalCacheUrl,
  generateCspNonce,
  isBotOrProbe,
  isMobileRequest,
  normalizeHistoryRange,
  robotsResponse,
  securityHeaders,
} from "../src/http/security.ts";
import {
  blendForecast,
  buildHorizonSeries,
  buildMetricHorizon,
  forecastTrend,
  isLatencyAnomaly,
  latencyToPeriod,
} from "../src/data/forecast.ts";
import { assignNodeColors, resolveRegion } from "../src/data/nodes.ts";
import {
  EN_DICT,
  ZH_DICT,
  createTranslator,
  resolveLocale,
  serializeClientI18n,
} from "../src/ui/i18n/index.ts";

test("anti-crawler guards block empty, curl, and bot user agents", () => {
  assert.equal(isBotOrProbe(new Request("https://example.com/")), true);
  assert.equal(
    isBotOrProbe(new Request("https://example.com/", { headers: { "User-Agent": "curl/8.10.0" } })),
    true,
  );
  assert.equal(
    isBotOrProbe(new Request("https://example.com/", { headers: { "User-Agent": "GPTBot/1.2" } })),
    true,
  );
  assert.equal(
    isBotOrProbe(
      new Request("https://example.com/", {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        },
      }),
    ),
    false,
  );
});

test("security headers and /robots.txt enforce strict isolation", async () => {
  const nonce = generateCspNonce();
  assert.ok(nonce.length >= 20);
  const headers = securityHeaders("text/html; charset=utf-8", nonce);
  assert.equal(headers.get("Cache-Control"), NO_STORE_CACHE_CONTROL);
  assert.equal(headers.get("X-Frame-Options"), "DENY");
  assert.equal(headers.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(headers.get("X-Permitted-Cross-Domain-Policies"), "none");
  assert.equal(headers.get("TDM-Reservation"), "1");
  assert.match(headers.get("X-Robots-Tag") || "", /noai/);
  assert.equal(headers.get("Content-Security-Policy"), buildDocumentCsp(nonce));

  const robots = robotsResponse();
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
});

test("canonical cache URLs strip busting query parameters", () => {
  assert.equal(normalizeHistoryRange("7D"), "7d");
  assert.equal(normalizeHistoryRange("invalid"), "24h");
  assert.equal(normalizeHistoryRange(null), "24h");
  assert.equal(
    canonicalCacheUrl("https://example.workers.dev/api/long-history.json?range=90d&x=1"),
    "https://example.workers.dev/api/long-history.json?range=90d",
  );
  assert.equal(
    canonicalCacheUrl("https://example.workers.dev/api/long-history.json?range=bogus"),
    "https://example.workers.dev/api/long-history.json?range=30d",
  );

  assert.equal(
    canonicalCacheUrl("https://modo.example/api/status.json?t=12345&foo=bar"),
    "https://modo.example/api/status.json",
  );
  assert.equal(
    canonicalCacheUrl("https://modo.example/api/history.json?range=7D&bust=999"),
    "https://modo.example/api/history.json?range=7d",
  );
  assert.equal(
    canonicalCacheUrl("https://modo.example/api/history.json?range=30d&x=1"),
    "https://modo.example/api/history.json?range=24h",
  );
});

test("latency forecast blending, horizon decay, and anomaly detection", () => {
  assert.equal(blendForecast(200, 150), 180);
  assert.equal(blendForecast(null, 150), 150);
  assert.equal(blendForecast(null, null), null);

  assert.equal(isLatencyAnomaly(260, 160), true);
  assert.equal(isLatencyAnomaly(175, 160), false);
  assert.equal(isLatencyAnomaly(25, 12), false); // below 25ms absolute noise floor

  const fast = latencyToPeriod(15);
  const slow = latencyToPeriod(250);
  const warn = latencyToPeriod(200, 150, 220, false);
  const anom = latencyToPeriod(200, 150, 220, true);
  assert.ok(fast < slow && fast >= 1.0 && slow <= 3.7);
  assert.ok(warn > latencyToPeriod(200, 200, 200, false));
  assert.ok(anom > warn && anom <= 6.8);

  const now = 1_700_000_000_000;
  const horizon = buildHorizonSeries(now, 160, 190, [162, 165, 168, 170, 164, 160]);
  assert.equal(horizon.length, 6);
  assert.equal(horizon[0].h, 1);
  assert.equal(horizon[5].h, 6);
  // Drift (+30ms) decays over horizon hours
  assert.ok(horizon[0].ms > 175 && horizon[5].ms < horizon[0].ms);

  const memHor = buildMetricHorizon(now, 45, 55, [46, 47, 48, 49, 48, 47], 0, 100);
  assert.equal(memHor.length, 6);
  assert.ok(memHor[0].v > 50 && memHor[5].v < memHor[0].v && memHor[0].v <= 100);

  const netHor = buildMetricHorizon(now, 5000, 1000, [4500, 4200, 4000, 3800, 3600, 3500], 0, null);
  assert.equal(netHor.length, 6);
  assert.ok(netHor.every((pt) => pt.v >= 0));
});

test("forecast trend classifies normal, rising, and anomalous links", () => {
  assert.equal(forecastTrend(170, 170, 175, false), "ok");
  assert.equal(forecastTrend(170, 150, 210, false), "warn");
  assert.equal(forecastTrend(170, 150, 170, true), "bad");
  assert.equal(forecastTrend(5, 4, 10, false), "ok"); // below 15ms baseline floor
});

test("dynamic region resolution and color assignment", () => {
  const tokyo = resolveRegion("node-1", "ap-tokyo");
  assert.equal(tokyo.group, "JP");
  assert.equal(tokyo.city, "Tokyo");

  const usAlias = resolveRegion("hub-us", "us-east");
  assert.equal(usAlias.group, "US");
  assert.equal(usAlias.city, "Ashburn");

  const inferred = resolveRegion("us-demo", "");
  assert.equal(inferred.group, "US");

  const colors = assignNodeColors([
    { name: "HUB", group: "US", hub: true },
    { name: "JP1", group: "JP", hub: false },
  ]);
  assert.equal(colors.HUB, "#eebf70");
  assert.ok(colors.JP1.startsWith("#"));
});

test("mobile device detection and explicit view override", () => {
  const iphone = new Request("https://example.com/", {
    headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" },
  });
  const desktop = new Request("https://example.com/", {
    headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0" },
  });
  assert.equal(isMobileRequest(iphone), true);
  assert.equal(isMobileRequest(desktop), false);
  assert.equal(isMobileRequest(new Request("https://example.com/?view=mobile", { headers: desktop.headers })), true);
  assert.equal(isMobileRequest(new Request("https://example.com/?view=desktop", { headers: iphone.headers })), false);
  assert.equal(isMobileRequest(new Request("https://example.com/", { headers: { "sec-ch-ua-mobile": "?1" } })), true);
});

test("client JavaScript modules parse with valid syntax", () => {
  const uiDir = path.resolve(import.meta.dirname, "../src/ui");
  for (const file of [
    "shared/mini-chart.client.js",
    "screens/overview-map.client.js",
    "screens/live-lanes.client.js",
    "screens/live-matrix.client.js",
    "screens/nodes.client.js",
    "screens/network.client.js",
    "screens/history.client.js",
    "screens/app.client.js",
    "mobile/mobile-home.client.js",
    "mobile/mobile-views.client.js",
    "mobile/mobile-app.client.js",
  ]) {
    const code = fs.readFileSync(path.join(uiDir, file), "utf8");
    assert.doesNotThrow(() => new vm.Script(code, { filename: file }));
  }
});

test("i18n locale resolution, dictionary parity, and template key references", () => {
  const enKeys = Object.keys(EN_DICT).sort();
  const zhKeys = Object.keys(ZH_DICT).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const k of zhKeys) {
    assert.ok(ZH_DICT[k as keyof typeof ZH_DICT].trim().length > 0, `empty zh key: ${k}`);
  }

  assert.deepEqual(
    resolveLocale(new Request("https://example.com/?lang=zh", { headers: { "accept-language": "en-US" } })),
    { locale: "zh", explicit: "zh" },
  );
  assert.deepEqual(
    resolveLocale(new Request("https://example.com/", { headers: { cookie: "foo=1; modo_lang=zh", "accept-language": "en-US" } })),
    { locale: "zh", explicit: null },
  );
  assert.deepEqual(
    resolveLocale(new Request("https://example.com/", { headers: { "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" } })),
    { locale: "zh", explicit: null },
  );
  assert.deepEqual(
    resolveLocale(new Request("https://example.com/", { headers: { "accept-language": "en-US,en;q=0.9,zh;q=0.5" } })),
    { locale: "en", explicit: null },
  );
  assert.deepEqual(resolveLocale(new Request("https://example.com/")), { locale: "en", explicit: null });

  const tZh = createTranslator("zh");
  assert.equal(tZh("hero.allOnline", { total: 11 }), "全部 11 台在线");
  const serialized = serializeClientI18n("zh");
  assert.ok(!serialized.includes("<"));
  assert.equal(JSON.parse(serialized).lang, "zh");

  const uiDir = path.resolve(import.meta.dirname, "../src/ui");
  const keySet = new Set(enKeys);
  for (const rel of [
    "template.ts",
    "mobile/mobile-template.ts",
    "shared/mini-chart.client.js",
    "screens/live-lanes.client.js",
    "screens/live-matrix.client.js",
    "screens/nodes.client.js",
    "screens/network.client.js",
    "screens/history.client.js",
    "screens/app.client.js",
    "mobile/mobile-home.client.js",
    "mobile/mobile-views.client.js",
    "mobile/mobile-app.client.js",
  ]) {
    const src = fs.readFileSync(path.join(uiDir, rel), "utf8");
    for (const m of src.matchAll(/\bt\("([a-zA-Z0-9_.]+)"\s*[,)]/g)) {
      assert.ok(keySet.has(m[1]), `missing i18n key "${m[1]}" in ${rel}`);
    }
  }
});
