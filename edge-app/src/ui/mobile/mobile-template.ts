import mobileCss from "./mobile.css";
import { WORLD_LANDMASSES } from "../shared/map-data.ts";
import miniChartClientJs from "../shared/mini-chart.client.js";
import overviewMapClientJs from "../screens/overview-map.client.js";
import liveLanesClientJs from "../screens/live-lanes.client.js";
import mobileHomeClientJs from "./mobile-home.client.js";
import mobileViewsClientJs from "./mobile-views.client.js";
import mobileAppClientJs from "./mobile-app.client.js";

const LANDMASSES_JSON = JSON.stringify(WORLD_LANDMASSES).replace(/</g, "\\u003c");

export function renderMobileHtml(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#0a1214">
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">
  <meta name="googlebot" content="noindex, nofollow">
  <meta name="bingbot" content="noindex, nofollow">
  <title>MODO · Mobile</title>
  <style>${mobileCss}</style>
</head>
<body>
  <header class="m-top">
    <div class="m-brand">
      <svg class="m-emblem" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" opacity="0.55"/>
        <circle cx="12" cy="12" r="4.5" opacity="0.35"/>
        <line x1="12" y1="1.5" x2="12" y2="5.5"/><line x1="12" y1="18.5" x2="12" y2="22.5"/>
        <line x1="1.5" y1="12" x2="5.5" y2="12"/><line x1="18.5" y1="12" x2="22.5" y2="12"/>
        <polygon points="12,7 14,12 12,17 10,12" fill="currentColor" stroke="none"/>
      </svg>
      <span class="m-title">MODO</span>
    </div>
    <div class="m-live-pill">
      <span class="m-pip" id="m-pip"></span>
      <span id="m-top-stat">--/--</span>
      <span style="color:var(--faint)">·</span>
      <span id="m-top-sync">--</span>
    </div>
    <div class="m-sync-line" id="m-sync-line"></div>
  </header>

  <main class="m-main">
    <!-- Tab 1: HOME (Health Hero + 16:9 Map + Native Fleet List) -->
    <section class="m-view active" id="m-home" aria-label="Fleet overview">
      <div class="m-card" id="m-hero"></div>

      <div class="m-card m-map-card">
        <div class="m-seg" role="tablist" aria-label="Region filter">
          <button class="m-seg-btn m-reg-btn active" data-filter="all" type="button">ALL</button>
          <button class="m-seg-btn m-reg-btn" data-filter="CN" type="button">CN</button>
          <button class="m-seg-btn m-reg-btn" data-filter="SG" type="button">SG</button>
          <button class="m-seg-btn m-reg-btn" data-filter="JP" type="button">JP</button>
          <button class="m-seg-btn m-reg-btn" data-filter="US" type="button">US</button>
        </div>
        <div class="m-map-box">
          <svg id="node-map-svg" role="img" aria-label="MODO Node Map"></svg>
        </div>
        <div class="m-map-pick" id="m-map-pick"></div>
      </div>

      <div id="m-fleet-list"></div>
    </section>

    <!-- Tab 2: LIVE (14-Node Multi-Lane Trends + 6h HeatWave Forecast) -->
    <section class="m-view" id="m-live" aria-label="Live fleet trends">
      <div class="m-seg" role="tablist" aria-label="Live region filter">
        <button class="m-seg-btn m-reg-btn active" data-filter="all" type="button">ALL</button>
        <button class="m-seg-btn m-reg-btn" data-filter="CN" type="button">CN</button>
        <button class="m-seg-btn m-reg-btn" data-filter="SG" type="button">SG</button>
        <button class="m-seg-btn m-reg-btn" data-filter="JP" type="button">JP</button>
        <button class="m-seg-btn m-reg-btn" data-filter="US" type="button">US</button>
      </div>
      <div class="m-seg" role="tablist" aria-label="Live metric">
        <button class="m-seg-btn m-met-btn active" data-metric="rtt" type="button">RTT</button>
        <button class="m-seg-btn m-met-btn" data-metric="cpu" type="button">CPU</button>
        <button class="m-seg-btn m-met-btn" data-metric="mem" type="button">MEM</button>
        <button class="m-seg-btn m-met-btn" data-metric="net" type="button">NET</button>
      </div>
      <div class="m-seg" role="tablist" aria-label="Live time window">
        <button class="m-seg-btn m-rng-btn active" data-range="24h" type="button">LAST 24 HOURS</button>
        <button class="m-seg-btn m-rng-btn" data-range="7d" type="button">LAST 7 DAYS</button>
      </div>
      <div class="m-card" style="padding:11px 10px">
        <div class="m-card-head" style="padding:0 4px"><span class="m-card-title" id="m-live-title">LATENCY LANES</span><span class="m-card-sub" id="m-live-sub">--</span></div>
        <div class="m-live-stage" id="chart-stage">
          <svg id="trend-svg" role="img" aria-label="Live Fleet Lanes"></svg>
          <div class="m-live-hover" id="chart-hover"></div>
        </div>
        <div class="m-map-pick" id="m-live-pick"></div>
      </div>
    </section>

    <!-- Tab 3: NODES (Single-Host Deep Diagnostics) -->
    <section class="m-view" id="m-nodes" aria-label="Node diagnostics">
      <div class="m-chips" id="m-node-chips"></div>
      <div class="m-seg" role="tablist" aria-label="Time window">
        <button class="m-seg-btn m-rng-btn active" data-range="24h" type="button">LAST 24 HOURS</button>
        <button class="m-seg-btn m-rng-btn" data-range="7d" type="button">LAST 7 DAYS</button>
      </div>
      <div class="m-tile-grid" id="m-node-tiles"></div>

      <div class="m-card" id="m-rtt-card">
        <div class="m-card-head"><span class="m-card-title">LATENCY &amp; +6H EST</span><span class="m-card-sub" id="m-rtt-sub">--</span></div>
        <div class="m-chart-wrap"><svg id="m-rtt-svg"></svg></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">CPU &amp; LOAD</span><span class="m-card-sub" id="m-cpu-sub">--</span></div>
        <div class="m-chart-wrap"><svg id="m-cpu-svg"></svg></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">MEMORY &amp; SWAP</span><span class="m-card-sub" id="m-mem-sub">--</span></div>
        <div class="m-chart-wrap"><svg id="m-mem-svg"></svg></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">DISK I/O</span><span class="m-card-sub" id="m-dsk-sub">--</span></div>
        <div class="m-chart-wrap"><svg id="m-dsk-svg"></svg></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">NETWORK RX / TX</span><span class="m-card-sub" id="m-net-sub">--</span></div>
        <div class="m-chart-wrap"><svg id="m-net-svg"></svg></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">HOST INVENTORY</span><span class="m-card-sub" id="m-inv-sub">--</span></div>
        <div id="m-inv-kv"></div>
      </div>
    </section>

    <!-- Tab 3: NETWORK (Regional Summary + Jitter + Bandwidth + TCP/ERR) -->
    <section class="m-view" id="m-network" aria-label="Network quality">
      <div class="m-seg" role="tablist" aria-label="Network window">
        <button class="m-seg-btn m-rng-btn active" data-range="24h" type="button">LAST 24 HOURS</button>
        <button class="m-seg-btn m-rng-btn" data-range="7d" type="button">LAST 7 DAYS</button>
      </div>
      <div class="m-tile-grid" id="m-reg-cards"></div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">LATENCY JITTER</span><span class="m-card-sub">MIN — AVG — P95 — MAX</span></div>
        <div id="m-jit-list"></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">FLEET RX vs TX</span><span class="m-card-sub" id="m-bw-sub">--</span></div>
        <div class="m-chart-wrap"><svg id="m-bw-svg"></svg></div>
      </div>
      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">TCP &amp; NIC ERRORS</span><span class="m-card-sub" id="m-tcp-sub">--</span></div>
        <div class="m-seg" style="margin-bottom:8px">
          <button class="m-seg-btn m-tcp-btn active" data-ntmode="tcp" type="button">TCP SOCKETS</button>
          <button class="m-seg-btn m-tcp-btn" data-ntmode="err" type="button">NIC ERRORS</button>
        </div>
        <div class="m-chart-wrap"><svg id="m-tcp-svg"></svg></div>
      </div>
    </section>

    <!-- Tab 4: SLA (30-Day Big Blocks + Long-Term Trend) -->
    <section class="m-view" id="m-sla" aria-label="Long-term SLA and history">
      <div class="m-card" id="m-sla-hero"></div>
      <div class="m-seg" role="tablist" aria-label="Long range">
        <button class="m-seg-btn m-hr-btn active" data-hrange="30d" type="button">30 DAYS</button>
        <button class="m-seg-btn m-hr-btn" data-hrange="90d" type="button">90 DAYS</button>
        <button class="m-seg-btn m-hr-btn" data-hrange="all" type="button">ALL TIME</button>
      </div>
      <div class="m-seg" role="tablist" aria-label="Long metric">
        <button class="m-seg-btn m-hm-btn active" data-hmetric="rtt" type="button">RTT</button>
        <button class="m-seg-btn m-hm-btn" data-hmetric="cpu" type="button">CPU</button>
        <button class="m-seg-btn m-hm-btn" data-hmetric="mem" type="button">MEM</button>
        <button class="m-seg-btn m-hm-btn" data-hmetric="disk" type="button">DISK</button>
      </div>
      <select class="m-select" id="m-sla-sel" aria-label="Filter node"><option value="ALL">ALL NODES</option></select>

      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">LONG-TERM TREND</span><span class="m-card-sub" id="m-long-sub">--</span></div>
        <div class="m-chart-wrap" style="height:215px"><svg id="m-long-svg"></svg></div>
      </div>

      <div class="m-card">
        <div class="m-card-head"><span class="m-card-title">90-DAY AVAILABILITY</span><span class="m-card-sub">SWIPE ← 90D · TAP BLOCK</span></div>
        <div class="m-sla-tip" id="m-sla-tip">Swipe left to view all 90 days; tap any block for daily SLA &amp; metrics.</div>
        <div id="m-sla-list"></div>
      </div>
    </section>
  </main>

  <nav class="m-bar" role="tablist" aria-label="Mobile navigation">
    <button class="m-tab active" data-mtab="home" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>
      <span>HOME</span>
    </button>
    <button class="m-tab" data-mtab="live" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M3 7h18M3 12h18M3 17h18"/><circle cx="9" cy="7" r="1.5" fill="currentColor"/><circle cx="15" cy="12" r="1.5" fill="currentColor"/><circle cx="11" cy="17" r="1.5" fill="currentColor"/></svg>
      <span>LIVE</span>
    </button>
    <button class="m-tab" data-mtab="nodes" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><rect x="4" y="4" width="16" height="6" rx="1.5"/><rect x="4" y="14" width="16" height="6" rx="1.5"/><circle cx="8" cy="7" r="1" fill="currentColor"/><circle cx="8" cy="17" r="1" fill="currentColor"/></svg>
      <span>NODES</span>
    </button>
    <button class="m-tab" data-mtab="network" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><polyline points="3 14 8 14 10.5 6 14 18 16.5 12 21 12"/></svg>
      <span>NETWORK</span>
    </button>
    <button class="m-tab" data-mtab="sla" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M7 15v-4M12 15V9M17 15v-3"/></svg>
      <span>SLA</span>
    </button>
  </nav>

  <script nonce="${nonce}">window.__MODO_LANDMASSES__=${LANDMASSES_JSON};</script>
  <script nonce="${nonce}">${miniChartClientJs}</script>
  <script nonce="${nonce}">${overviewMapClientJs}</script>
  <script nonce="${nonce}">${liveLanesClientJs}</script>
  <script nonce="${nonce}">${mobileHomeClientJs}</script>
  <script nonce="${nonce}">${mobileViewsClientJs}</script>
  <script nonce="${nonce}">${mobileAppClientJs}</script>
</body>
</html>`;
}
