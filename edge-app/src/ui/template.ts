import baseCss from "./base.css";
import panelsCss from "./panels.css";
import { WORLD_LANDMASSES } from "./map-data.ts";
import mapClientJs from "./client-map.client.js";
import chartClientJs from "./client-chart.client.js";
import appClientJs from "./client-app.client.js";

const LANDMASSES_JSON = JSON.stringify(WORLD_LANDMASSES).replace(/</g, "\\u003c");

export function renderDashboardHtml(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">
  <meta name="googlebot" content="noindex, nofollow">
  <meta name="bingbot" content="noindex, nofollow">
  <title>MODO · Node Status</title>
  <style>${baseCss}\n${panelsCss}</style>
</head>
<body>
  <header class="masthead">
    <div class="brand">
      <svg class="compass-emblem" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" opacity="0.55"/>
        <circle cx="12" cy="12" r="4.5" opacity="0.35"/>
        <line x1="12" y1="1.5" x2="12" y2="5.5"/>
        <line x1="12" y1="18.5" x2="12" y2="22.5"/>
        <line x1="1.5" y1="12" x2="5.5" y2="12"/>
        <line x1="18.5" y1="12" x2="22.5" y2="12"/>
        <polygon points="12,7 14,12 12,17 10,12" fill="currentColor" stroke="none"/>
      </svg>
      <span class="brand-title">MODO</span>
      <span class="brand-divider"></span>
      <span class="brand-sub">Node Status &amp; Latency</span>
    </div>

    <div class="status-strip">
      <span class="stat-item"><span class="pip" id="head-pip"></span><span class="stat-k">Nodes</span><span class="stat-v cel" id="head-online">--</span></span>
      <span class="stat-item"><span class="stat-k">Logs</span><span class="stat-v" id="head-logs">--</span></span>
      <span class="stat-item"><span class="stat-k">Avg RTT</span><span class="stat-v cel" id="head-rtt">--</span></span>
      <span class="stat-item"><span class="stat-k">Flow</span><span class="stat-v" id="head-io">--</span></span>
      <span class="stat-item"><span class="stat-k">Sync</span><span class="stat-v" id="head-sync">--</span></span>
    </div>
    <div class="sync-bar" id="sync-bar"></div>
  </header>

  <main class="workspace">
    <section class="stage">
      <div class="map-plate">
        <div class="plate-bar">
          <div class="plate-caption">
            <h2>NODE MAP</h2>
            <span class="plate-coord" id="plate-coord">135°W — 0° — 155°E · WORLD VIEW</span>
          </div>
          <div class="filter-tabs" role="tablist" aria-label="Region filter">
            <button class="ftab active" data-filter="all" type="button">ALL</button>
            <button class="ftab" data-filter="CN" type="button">CN</button>
            <button class="ftab" data-filter="SG" type="button">SG</button>
            <button class="ftab" data-filter="JP" type="button">JP</button>
            <button class="ftab" data-filter="US" type="button">US</button>
          </div>
        </div>

        <div class="map-canvas">
          <svg id="node-map-svg" role="img" aria-label="MODO Node Map"></svg>
        </div>
      </div>

      <div class="chart-panel">
        <div class="chart-head">
          <div class="chart-left">
            <button class="back-btn" id="back-fleet" type="button">← ALL</button>
            <span class="chart-title" id="chart-title">Latency &amp; +6h Forecast</span>
            <span class="chart-inline-stats" id="chart-stats">--</span>
          </div>
          <div class="chart-controls">
            <span class="fc-pill" id="fc-pill">BASELINE +6H</span>
            <div class="metric-switch" role="tablist" aria-label="Time range">
              <button class="rbtn active" data-range="24h" type="button">24H</button>
              <button class="rbtn" data-range="7d" type="button">7D</button>
            </div>
            <div class="metric-switch" role="tablist" aria-label="Trend metric">
              <button class="mbtn" data-metric="net" type="button">NET</button>
              <button class="mbtn" data-metric="cpu" type="button">CPU</button>
              <button class="mbtn" data-metric="mem" type="button">MEM</button>
              <button class="mbtn active" data-metric="rtt" type="button">RTT</button>
            </div>
          </div>
        </div>

        <div class="chart-stage" id="chart-stage">
          <svg id="trend-svg"></svg>
          <div class="chart-hover-box" id="chart-hover"></div>
        </div>
      </div>
    </section>

    <aside class="sidebar">
      <div class="side-head">
        <span>Node</span>
        <span>CPU · MEM · DSK</span>
        <span class="r">Net</span>
        <span class="r">RTT</span>
      </div>
      <div class="side-list" id="side-list"></div>
    </aside>
  </main>

  <script nonce="${nonce}">window.__MODO_LANDMASSES__=${LANDMASSES_JSON};</script>
  <script nonce="${nonce}">${mapClientJs}</script>
  <script nonce="${nonce}">${chartClientJs}</script>
  <script nonce="${nonce}">${appClientJs}</script>
</body>
</html>`;
}
