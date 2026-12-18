/* MODO 5-Screen State Controller, Live Polling & Screen Orchestrator */
(function () {
  const POLL_SEC = 15;
  const HISTORY_EVERY_TICKS = 4;
  const SCREENS = ["overview", "live", "nodes", "network", "history"];

  const state = {
    latestStatus: null,
    historySamples: [],
    forecastMap: {},
    metricForecasts: {},
    activeScreen: "overview",
    selectedNode: null,
    detailNode: null,
    hoveredNode: null,
    activeRegion: "all",
    activeMetric: "rtt",
    activeRange: "24h"
  };

  let syncStep = 0;
  let syncDir = -1;
  let lastFetchAt = 0;
  let lastHistoryFetchAt = 0;
  let fetchSeq = 0;

  function fmtAge(sec) {
    if (sec === null || sec === undefined) return window.ModoI18n.t("head.never");
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m";
    return Math.floor(sec / 3600) + "h";
  }

  function updateFilterButtons() {
    const i18n = window.ModoI18n;
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const counts = { all: nodes.length, CN: 0, SG: 0, JP: 0, US: 0 };
    for (const n of nodes) if (counts[n.group] !== undefined) counts[n.group]++;
    document.querySelectorAll(".ftab").forEach((btn) => {
      const k = btn.dataset.filter;
      btn.textContent = i18n.t("regShort." + k) + " " + (counts[k] ?? 0);
    });
    const hub = nodes.find((n) => n.hub);
    const coordEl = document.getElementById("plate-coord");
    if (coordEl && nodes.length > 0) {
      const hubName = hub ? hub.name : "HUB";
      coordEl.textContent = state.activeRegion === "all"
        ? i18n.t("map.coordAll", { count: nodes.length, hub: hubName })
        : i18n.t("map.coordFocus", { region: i18n.t("reg." + state.activeRegion), count: counts[state.activeRegion] ?? 0, hub: hubName });
    }
  }

  function updateMasthead() {
    if (!state.latestStatus) return;
    const s = state.latestStatus.summary;
    const nodes = state.latestStatus.nodes || [];
    const pip = document.getElementById("head-pip");
    const onlineEl = document.getElementById("head-online");

    onlineEl.textContent = s.online + "/" + s.total;
    if (state.latestStatus.stale || s.online === 0) {
      pip.className = "pip err"; onlineEl.className = "stat-v ver";
    } else if (s.online < s.total || s.anomalies > 0) {
      pip.className = "pip warn"; onlineEl.className = "stat-v bra";
    } else {
      pip.className = "pip"; onlineEl.className = "stat-v cel";
    }

    document.getElementById("head-logs").textContent = s.logs_ok + "/" + s.total;
    const rtts = nodes.filter((n) => !n.hub && n.rtt_ms !== null && n.rtt_ms > 0).map((n) => n.rtt_ms);
    const avgRtt = rtts.length ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null;
    const rttEl = document.getElementById("head-rtt");
    rttEl.textContent = avgRtt !== null ? avgRtt + "ms" : "--";
    rttEl.className = "stat-v " + (s.anomalies > 0 ? "ver" : "cel");

    const sumRx = nodes.reduce((a, n) => a + (n.rx_bps || 0), 0);
    const sumTx = nodes.reduce((a, n) => a + (n.tx_bps || 0), 0);
    document.getElementById("head-io").innerHTML =
      '<span class="stat-v cel">↓' + window.ModoChart.compactRate(sumRx) +
      '</span> <span class="stat-v bra">↑' + window.ModoChart.compactRate(sumTx) + "</span>";
    const i18n = window.ModoI18n;
    document.getElementById("head-sync").textContent =
      state.latestStatus.age_s !== null ? i18n.t("head.ago", { age: fmtAge(state.latestStatus.age_s) }) : i18n.t("head.waiting");
  }

  function renderMapHud() {
    const hud = document.getElementById("map-hud");
    if (!hud) return;
    const esc = window.ModoMiniChart.esc;
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const n = state.selectedNode ? nodes.find((x) => x.name === state.selectedNode) : null;
    if (!n) {
      hud.classList.remove("show");
      return;
    }
    const i18n = window.ModoI18n;
    const inv = n.inventory || {};
    const rttTxt = n.hub ? "HUB" : (n.rtt_ms !== null ? Math.round(n.rtt_ms) + "ms" : "--");
    hud.innerHTML =
      '<div class="map-hud-top"><span class="map-hud-name">' + esc(n.name) + '</span><span class="map-hud-city">' + esc(i18n.city(n.city)) + "</span></div>" +
      '<div class="map-hud-grid">' +
        '<div><span class="map-hud-k">RTT</span><span class="map-hud-v">' + esc(rttTxt) + "</span></div>" +
        '<div><span class="map-hud-k">CPU</span><span class="map-hud-v">' + (n.cpu_num !== null ? n.cpu_num.toFixed(1) + "%" : "--") + "</span></div>" +
        '<div><span class="map-hud-k">MEM</span><span class="map-hud-v">' + (n.mem_num !== null ? n.mem_num.toFixed(1) + "%" : "--") + "</span></div>" +
        '<div><span class="map-hud-k">DISK</span><span class="map-hud-v">' + (n.disk_num !== null ? n.disk_num.toFixed(1) + "%" : "--") + "</span></div>" +
      "</div>" +
      '<div class="map-hud-actions"><span>' + esc((inv.os_name || "UP " + n.uptime).slice(0, 32)) + '</span><button class="hud-btn" id="hud-inspect" type="button">' + esc(i18n.t("map.inspectBtn")) + "</button></div>";
    hud.classList.add("show");
    const btn = document.getElementById("hud-inspect");
    if (btn) btn.addEventListener("click", () => inspectNode(n.name));
  }

  function pickDetailNode(name) {
    state.detailNode = name;
    renderActiveScreen();
  }

  function renderActiveScreen() {
    if (!state.latestStatus) return;
    if (state.activeScreen === "overview") {
      window.ModoMap.renderMapNodes(state, {
        onHover: () => {},
        onSelect: (name) => selectNode(state.selectedNode === name ? null : name)
      });
      renderMapHud();
    } else if (state.activeScreen === "live") {
      window.ModoLiveMatrix.renderMatrix(state, selectNode);
      window.ModoLiveMatrix.renderChartHeader(state);
      window.ModoChart.drawChart(state, (name) => selectNode(state.selectedNode === name ? null : name));
    } else if (state.activeScreen === "nodes") {
      window.ModoNodes.render(state, pickDetailNode);
    } else if (state.activeScreen === "network") {
      window.ModoNetwork.render(state, inspectNode);
    } else if (state.activeScreen === "history") {
      window.ModoHistory.render(state, inspectNode);
    }
  }

  function switchScreen(name) {
    if (!SCREENS.includes(name)) return;
    state.activeScreen = name;
    document.querySelectorAll(".stab").forEach((b) => b.classList.toggle("active", b.dataset.screen === name));
    document.querySelectorAll(".screen-view").forEach((sec) => sec.classList.toggle("active", sec.id === "screen-" + name));
    window.scrollTo(0, 0);
    requestAnimationFrame(() => renderActiveScreen());
  }

  function inspectNode(name) {
    state.detailNode = name;
    state.selectedNode = name;
    switchScreen("nodes");
  }

  function selectNode(name) {
    state.selectedNode = name;
    if (name) state.detailNode = name;
    renderActiveScreen();
  }

  async function fetchAll(includeHistory) {
    const seq = ++fetchSeq;
    const reqRange = state.activeRange;
    try {
      const reqs = [fetch("/api/status.json", { cache: "no-cache" })];
      if (includeHistory) reqs.push(fetch("/api/history.json?range=" + reqRange, { cache: "no-cache" }));
      const res = await Promise.all(reqs);
      if (!res[0].ok) throw new Error("status HTTP " + res[0].status);
      const statusData = await res[0].json();
      const histData = includeHistory && res[1] && res[1].ok ? await res[1].json() : null;
      if (seq !== fetchSeq) return;

      state.latestStatus = statusData;
      const nextForecast = {}, nextMetricFc = {};
      if (statusData && Array.isArray(statusData.nodes)) {
        for (const n of statusData.nodes) {
          if (n.forecast) nextForecast[n.name] = n.forecast;
          if (n.metric_forecasts) nextMetricFc[n.name] = n.metric_forecasts;
        }
      }
      state.forecastMap = nextForecast;
      state.metricForecasts = nextMetricFc;

      const now = Date.now();
      lastFetchAt = now;
      if (histData) {
        state.historySamples = Array.isArray(histData.samples) ? histData.samples : [];
        lastHistoryFetchAt = now;
      }

      updateFilterButtons();
      updateMasthead();
      renderActiveScreen();
    } catch (err) {
      if (seq !== fetchSeq) return;
      console.error(err);
      document.getElementById("head-pip").className = "pip err";
      document.getElementById("head-sync").textContent = "ERR";
    }
  }

  document.querySelectorAll(".stab").forEach((btn) => {
    btn.addEventListener("click", () => switchScreen(btn.dataset.screen));
  });

  document.querySelectorAll(".lbtn").forEach((btn) => {
    btn.addEventListener("click", () => window.ModoI18n.setLang(btn.dataset.lang));
  });

  document.querySelectorAll(".ftab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeRegion = btn.dataset.filter;
      if (state.selectedNode && state.activeRegion !== "all" && state.latestStatus) {
        const sel = (state.latestStatus.nodes || []).find((n) => n.name === state.selectedNode);
        if (sel && sel.group !== state.activeRegion) state.selectedNode = null;
      }
      document.querySelectorAll(".ftab").forEach((b) => b.classList.toggle("active", b.dataset.filter === state.activeRegion));
      updateFilterButtons();
      renderActiveScreen();
    });
  });

  document.querySelectorAll(".mbtn:not(.hmbtn):not(.ntbtn)").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeMetric = btn.dataset.metric;
      document.querySelectorAll(".mbtn:not(.hmbtn):not(.ntbtn)").forEach((b) => b.classList.toggle("active", b === btn));
      renderActiveScreen();
    });
  });

  document.querySelectorAll(".rbtn:not(.hrbtn)").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.activeRange === btn.dataset.range) return;
      state.activeRange = btn.dataset.range;
      document.querySelectorAll(".rbtn:not(.hrbtn)").forEach((b) => b.classList.toggle("active", b.dataset.range === state.activeRange));
      fetchAll(true);
    });
  });

  document.getElementById("back-fleet").addEventListener("click", () => selectNode(null));
  document.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;
    if (e.key === "Escape" && state.selectedNode !== null) selectNode(null);
    const idx = Number(e.key) - 1;
    if (idx >= 0 && idx < SCREENS.length) switchScreen(SCREENS[idx]);
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (state.latestStatus && state.activeScreen !== "overview") renderActiveScreen();
    }).observe(document.querySelector(".workspace"));
  }

  window.ModoNetwork.initControls(() => state, inspectNode);
  window.ModoHistory.initControls(() => state, inspectNode);
  window.ModoMap.initMap(() => { if (state.selectedNode !== null) selectNode(null); });
  fetchAll(true);

  let tick = 0;
  const syncBar = document.getElementById("sync-bar");
  setInterval(() => {
    if (document.hidden) return;
    syncStep++;
    const ratio = syncDir === -1 ? (POLL_SEC - syncStep) / POLL_SEC : syncStep / POLL_SEC;
    syncBar.style.transform = "scaleX(" + Math.max(0, Math.min(1, ratio)).toFixed(4) + ")";
    if (syncStep >= POLL_SEC) {
      syncStep = 0;
      syncDir = -syncDir;
      tick++;
      fetchAll(tick % HISTORY_EVERY_TICKS === 0);
    }
  }, 1000);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    const now = Date.now();
    if (now - lastFetchAt >= POLL_SEC * 1000) {
      fetchAll(now - lastHistoryFetchAt >= POLL_SEC * HISTORY_EVERY_TICKS * 1000);
    }
  });
})();
