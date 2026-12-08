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
  normalizeHistoryRange,
  robotsResponse,
  securityHeaders,
} from "../src/security.ts";
import {
  blendForecast,
  buildHorizonSeries,
  isLatencyAnomaly,
  latencyToPeriod,
} from "../src/forecast.ts";
import { assignNodeColors, resolveRegion } from "../src/nodes.ts";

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
  assert.ok(fast < slow && fast >= 2.4 && slow <= 9.0);

  const now = 1_700_000_000_000;
  const horizon = buildHorizonSeries(now, 160, 190, [162, 165, 168, 170, 164, 160]);
  assert.equal(horizon.length, 6);
  assert.equal(horizon[0].h, 1);
  assert.equal(horizon[5].h, 6);
  // Drift (+30ms) decays over horizon hours
  assert.ok(horizon[0].ms > 175 && horizon[5].ms < horizon[0].ms);
});

test("dynamic region resolution and color assignment", () => {
  const tokyo = resolveRegion("node-1", "ap-tokyo");
  assert.equal(tokyo.group, "JP");
  assert.equal(tokyo.city, "Tokyo");

  const inferred = resolveRegion("us-demo", "");
  assert.equal(inferred.group, "US");

  const colors = assignNodeColors([
    { name: "HUB", group: "US", hub: true },
    { name: "JP1", group: "JP", hub: false },
  ]);
  assert.equal(colors.HUB, "#eebf70");
  assert.ok(colors.JP1.startsWith("#"));
});

test("client JavaScript modules parse with valid syntax", () => {
  const uiDir = path.resolve(import.meta.dirname, "../src/ui");
  for (const file of ["client-map.client.js", "client-chart.client.js", "client-app.client.js"]) {
    const code = fs.readFileSync(path.join(uiDir, file), "utf8");
    assert.doesNotThrow(() => new vm.Script(code, { filename: file }));
  }
});
