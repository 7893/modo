import baseCss from "./styles/base.css";
import liveCss from "./styles/live.css";
import screensCss from "./styles/screens.css";
import { createTranslator, serializeClientI18n, type Locale } from "./i18n/index.ts";
import { WORLD_LANDMASSES } from "./shared/map-data.ts";
import miniChartClientJs from "./shared/mini-chart.client.js";
import overviewMapClientJs from "./screens/overview-map.client.js";
import liveLanesClientJs from "./screens/live-lanes.client.js";
import liveMatrixClientJs from "./screens/live-matrix.client.js";
import nodesClientJs from "./screens/nodes.client.js";
import networkClientJs from "./screens/network.client.js";
import historyClientJs from "./screens/history.client.js";
import appClientJs from "./screens/app.client.js";

const LANDMASSES_JSON = JSON.stringify(WORLD_LANDMASSES).replace(/</g, "\\u003c");

export function renderDashboardHtml(nonce: string, locale: Locale = "en"): string {
  const t = createTranslator(locale);
  const htmlLang = locale === "zh" ? "zh-CN" : "en";
  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#0c1517">
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">
  <meta name="googlebot" content="noindex, nofollow">
  <meta name="bingbot" content="noindex, nofollow">
  <title>${t("doc.titleDesktop")}</title>
  <style>${baseCss}\n${liveCss}\n${screensCss}</style>
</head>
<body>
  <header class="masthead">
    <div class="head-left">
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
      </div>
      <span class="brand-divider" aria-hidden="true"></span>
      <nav class="screen-nav" role="tablist" aria-label="Dashboard screens">
        <button class="stab active" data-screen="overview" type="button">
          <svg class="stab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>
          <span>${t("nav.overview")}</span>
        </button>
        <button class="stab" data-screen="live" type="button">
          <svg class="stab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><polyline points="3 14 8 14 10.5 6 14 18 16.5 12 21 12"/></svg>
          <span>${t("nav.live")}</span>
        </button>
        <button class="stab" data-screen="nodes" type="button">
          <svg class="stab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><rect x="4" y="4" width="16" height="6" rx="1"/><rect x="4" y="14" width="16" height="6" rx="1"/><circle cx="8" cy="7" r="1" fill="currentColor"/><circle cx="8" cy="17" r="1" fill="currentColor"/></svg>
          <span>${t("nav.nodes")}</span>
        </button>
        <button class="stab" data-screen="network" type="button">
          <svg class="stab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M5 18L12 6l7 12M8.5 14h7"/><circle cx="12" cy="6" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/></svg>
          <span>${t("nav.network")}</span>
        </button>
        <button class="stab" data-screen="history" type="button">
          <svg class="stab-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="1"/><path d="M7 15v-4M11 15V9M15 15v-3M19 15"/></svg>
          <span>${t("nav.history")}</span>
        </button>
      </nav>
    </div>

    <div class="head-right">
      <div class="status-strip">
        <span class="stat-item"><span class="pip" id="head-pip"></span><span class="stat-k">${t("head.nodes")}</span><span class="stat-v cel" id="head-online">--/--</span></span>
        <span class="stat-item stat-hide-sm"><span class="stat-k">${t("head.logs")}</span><span class="stat-v" id="head-logs">--/--</span></span>
        <span class="stat-item"><span class="stat-k">${t("head.rtt")}</span><span class="stat-v cel" id="head-rtt">--ms</span></span>
        <span class="stat-item stat-hide-sm"><span class="stat-k">${t("head.flow")}</span><span class="stat-v" id="head-io">--</span></span>
        <span class="stat-item stat-hide-xs"><span class="stat-k">${t("head.sync")}</span><span class="stat-v" id="head-sync">--</span></span>
      </div>
      <span class="head-sep" aria-hidden="true"></span>
      <div class="lang-switch" role="group" aria-label="Language">
        <button class="lbtn${locale === "zh" ? " active" : ""}" data-lang="zh" type="button">CN</button>
        <span class="lang-slash" aria-hidden="true">/</span>
        <button class="lbtn${locale === "en" ? " active" : ""}" data-lang="en" type="button">EN</button>
      </div>
    </div>
    <div class="sync-bar" id="sync-bar"></div>
  </header>

  <main class="workspace">
    <!-- Screen 1: Full-Viewport Overview Map -->
    <section class="screen-view active" id="screen-overview" aria-label="${t("map.title")}">
      <div class="map-plate">
        <div class="plate-bar">
          <div class="plate-caption">
            <h2>${t("map.title")}</h2>
            <span class="plate-coord" id="plate-coord">${t("map.coordInit")}</span>
          </div>
          <div class="filter-tabs" role="tablist" aria-label="Region filter">
            <button class="ftab active" data-filter="all" type="button">${t("regShort.all")}</button>
            <button class="ftab" data-filter="CN" type="button">${t("regShort.CN")}</button>
            <button class="ftab" data-filter="SG" type="button">${t("regShort.SG")}</button>
            <button class="ftab" data-filter="JP" type="button">${t("regShort.JP")}</button>
            <button class="ftab" data-filter="US" type="button">${t("regShort.US")}</button>
          </div>
        </div>
        <div class="map-canvas">
          <svg id="node-map-svg" role="img" aria-label="MODO Node Map"></svg>
        </div>
        <div class="map-hud" id="map-hud"></div>
      </div>
    </section>

    <!-- Screen 2: Live Per-VM Lanes Chart + Horizontal Node Matrix -->
    <section class="screen-view" id="screen-live" aria-label="Live metrics and node matrix">
      <div class="chart-panel">
        <div class="chart-head">
          <div class="chart-head-top">
            <div class="chart-left">
              <button class="back-btn" id="back-fleet" type="button">${t("live.backAll")}</button>
              <span class="chart-title" id="chart-title">${t("live.titleRtt")}</span>
            </div>
            <span class="fc-pill" id="fc-pill">${t("live.fcBaseline")}</span>
          </div>
          <div class="chart-controls">
            <div class="filter-tabs" role="tablist" aria-label="Region filter">
              <button class="ftab active" data-filter="all" type="button">${t("regShort.all")}</button>
              <button class="ftab" data-filter="CN" type="button">${t("regShort.CN")}</button>
              <button class="ftab" data-filter="SG" type="button">${t("regShort.SG")}</button>
              <button class="ftab" data-filter="JP" type="button">${t("regShort.JP")}</button>
              <button class="ftab" data-filter="US" type="button">${t("regShort.US")}</button>
            </div>
            <div class="metric-switch" role="tablist" aria-label="Time range">
              <button class="rbtn active" data-range="24h" type="button">${t("range.24h")}</button>
              <button class="rbtn" data-range="7d" type="button">${t("range.7d")}</button>
            </div>
            <div class="metric-switch" role="tablist" aria-label="Trend metric">
              <button class="mbtn" data-metric="net" type="button">NET</button>
              <button class="mbtn" data-metric="cpu" type="button">CPU</button>
              <button class="mbtn" data-metric="mem" type="button">MEM</button>
              <button class="mbtn active" data-metric="rtt" type="button">RTT</button>
            </div>
          </div>
          <div class="chart-inline-stats" id="chart-stats">--</div>
        </div>
        <div class="chart-stage" id="chart-stage">
          <svg id="trend-svg"></svg>
          <div class="chart-hover-box" id="chart-hover"></div>
        </div>
      </div>
      <section class="sidebar bottom-deck" aria-label="Node status matrix">
        <div class="matrix-wrap" id="side-list"></div>
      </section>
    </section>

    <!-- Screen 3: NODES Deep Host Diagnostics -->
    <section class="screen-view" id="screen-nodes" aria-label="Host diagnostics">
      <aside class="node-rail" id="node-rail"></aside>
      <div class="node-detail">
        <div class="nodes-head-bar">
          <div class="host-banner" id="host-banner"></div>
          <div class="metric-switch" role="tablist" aria-label="Diagnostics time range">
            <button class="rbtn active" data-range="24h" type="button">${t("range.24h")}</button>
            <button class="rbtn" data-range="7d" type="button">${t("range.7d")}</button>
          </div>
        </div>
        <div class="diag-grid">
          <article class="diag-card">
            <div class="card-head"><span class="card-title">${t("nodes.cpuCard")}</span><span class="card-meta" id="diag-cpu-meta">--</span></div>
            <div class="card-body"><svg id="diag-cpu-svg"></svg></div>
          </article>
          <article class="diag-card">
            <div class="card-head"><span class="card-title">${t("nodes.memCard")}</span><span class="card-meta" id="diag-mem-meta">--</span></div>
            <div class="card-body"><svg id="diag-mem-svg"></svg></div>
          </article>
          <article class="diag-card">
            <div class="card-head"><span class="card-title">${t("nodes.diskCard")}</span><span class="card-meta" id="diag-disk-meta">--</span></div>
            <div class="card-body"><svg id="diag-disk-svg"></svg></div>
          </article>
          <article class="diag-card">
            <div class="card-head"><span class="card-title">${t("nodes.netCard")}</span><span class="card-meta" id="diag-net-meta">--</span></div>
            <div class="card-body"><svg id="diag-net-svg"></svg></div>
          </article>
        </div>
      </div>
    </section>

    <!-- Screen 4: NETWORK Quality, Regional Breakdown & Link Stability -->
    <section class="screen-view" id="screen-network" aria-label="Network quality">
      <div class="reg-strip" id="net-reg-strip"></div>
      <div class="net-grid">
        <article class="diag-card">
          <div class="card-head"><span class="card-title">${t("net.jitterCard")}</span><span class="card-meta" id="net-jit-meta">MIN — AVG — P95 — MAX</span></div>
          <div class="card-body"><div class="jit-list" id="net-jitter-list"></div></div>
        </article>
        <div class="net-right">
          <article class="diag-card">
            <div class="card-head">
              <span class="card-title">${t("net.bwCard")}</span>
              <div class="card-head-right">
                <span class="card-meta" id="net-bw-meta">--</span>
                <div class="metric-switch" role="tablist" aria-label="Bandwidth time range">
                  <button class="rbtn active" data-range="24h" type="button">${t("range.24h")}</button>
                  <button class="rbtn" data-range="7d" type="button">${t("range.7d")}</button>
                </div>
              </div>
            </div>
            <div class="card-body"><svg id="net-bw-svg"></svg></div>
          </article>
          <article class="diag-card">
            <div class="card-head">
              <span class="card-title">${t("net.tcpCard")}</span>
              <div class="card-head-right">
                <span class="card-meta" id="net-tcp-meta">--</span>
                <div class="metric-switch" role="tablist" aria-label="Socket trend metric">
                  <button class="mbtn ntbtn active" data-ntmode="tcp" type="button">TCP</button>
                  <button class="mbtn ntbtn" data-ntmode="err" type="button">ERR</button>
                </div>
              </div>
            </div>
            <div class="card-body"><svg id="net-tcp-svg"></svg></div>
          </article>
        </div>
      </div>
    </section>

    <!-- Screen 5: HISTORY Permanent Rollups & 90-Day SLA -->
    <section class="screen-view" id="screen-history" aria-label="Long-term history and SLA">
      <div class="hist-toolbar">
        <div class="hist-controls">
          <div class="metric-switch" role="tablist" aria-label="Long history range">
            <button class="rbtn hrbtn active" data-hrange="30d" type="button">${t("range.30d")}</button>
            <button class="rbtn hrbtn" data-hrange="90d" type="button">${t("range.90d")}</button>
            <button class="rbtn hrbtn" data-hrange="all" type="button">${t("range.all")}</button>
          </div>
          <div class="metric-switch" role="tablist" aria-label="Long history metric">
            <button class="mbtn hmbtn active" data-hmetric="rtt" type="button">RTT</button>
            <button class="mbtn hmbtn" data-hmetric="cpu" type="button">CPU</button>
            <button class="mbtn hmbtn" data-hmetric="mem" type="button">MEM</button>
            <button class="mbtn hmbtn" data-hmetric="disk" type="button">DSK</button>
          </div>
          <select class="node-select" id="hist-node-sel" aria-label="Filter node"><option value="ALL">${t("hist.allNodes")}</option></select>
        </div>
        <div class="hist-summary" id="hist-summary">${t("hist.loading")}</div>
      </div>

      <article class="diag-card">
        <div class="card-head"><span class="card-title">${t("hist.slaCard")}</span><span class="card-meta" id="sla-hover">${t("hist.slaHover")}</span></div>
        <div class="card-body"><div class="sla-wrap" id="sla-grid"></div></div>
      </article>

      <article class="diag-card">
        <div class="card-head"><span class="card-title">${t("hist.trendCard")}</span><span class="card-meta" id="long-trend-meta">--</span></div>
        <div class="card-body"><svg id="long-trend-svg"></svg></div>
      </article>
    </section>
  </main>

  <script nonce="${nonce}">window.__MODO_LANDMASSES__=${LANDMASSES_JSON};window.__MODO_I18N__=${serializeClientI18n(locale)};</script>
  <script nonce="${nonce}">${miniChartClientJs}</script>
  <script nonce="${nonce}">${overviewMapClientJs}</script>
  <script nonce="${nonce}">${liveLanesClientJs}</script>
  <script nonce="${nonce}">${liveMatrixClientJs}</script>
  <script nonce="${nonce}">${nodesClientJs}</script>
  <script nonce="${nonce}">${networkClientJs}</script>
  <script nonce="${nonce}">${historyClientJs}</script>
  <script nonce="${nonce}">${appClientJs}</script>
</body>
</html>`;
}
