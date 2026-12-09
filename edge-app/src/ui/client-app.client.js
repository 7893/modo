/* MODO 5-Screen State Controller, Live Polling & Screen Orchestrator */
(function () {
  const POLL_SEC = 15;
  const HISTORY_EVERY_TICKS = 4;
  const SCREENS = ["overview", "live", "nodes", "network", "history"];
  const GROUPS = [
    { key: "CN", label: "CHINA" },
    { key: "SG", label: "SINGAPORE" },
    { key: "JP", label: "JAPAN" },
    { key: "US", label: "UNITED STATES" },
    { key: "OTHER", label: "GLOBAL" }
  ];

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

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function fmtAge(sec) {
    if (sec === null || sec === undefined) return "never";
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m";
    return Math.floor(sec / 3600) + "h";
  }

  function updateFilterButtons() {
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const counts = { all: nodes.length, CN: 0, SG: 0, JP: 0, US: 0 };
    for (const n of nodes) if (counts[n.group] !== undefined) counts[n.group]++;
    document.querySelectorAll(".ftab").forEach((btn) => {
      const k = btn.dataset.filter;
      btn.textContent = (k === "all" ? "ALL " : k + " ") + (counts[k] ?? 0);
    });
    const hub = nodes.find((n) => n.hub);
    const coordEl = document.getElementById("plate-coord");
    if (coordEl && nodes.length > 0) {
      coordEl.textContent = state.activeRegion === "all"
        ? "135°W — 155°E · " + nodes.length + " NODES → " + (hub ? hub.name : "HUB")
        : state.activeRegion + " FOCUS · " + (counts[state.activeRegion] ?? 0) + " NODES → " + (hub ? hub.name : "HUB");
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
    document.getElementById("head-sync").textContent =
      state.latestStatus.age_s !== null ? fmtAge(state.latestStatus.age_s) + " ago" : "waiting";
  }

  function renderMapHud() {
    const hud = document.getElementById("map-hud");
    if (!hud) return;
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const n = state.selectedNode ? nodes.find((x) => x.name === state.selectedNode) : null;
    if (!n) {
      hud.classList.remove("show");
      return;
    }
    const inv = n.inventory || {};
    const rttTxt = n.hub ? "HUB" : (n.rtt_ms !== null ? Math.round(n.rtt_ms) + "ms" : "--");
    hud.innerHTML =
      '<div class="map-hud-top"><span class="map-hud-name">' + esc(n.name) + '</span><span class="map-hud-city">' + esc(n.city) + "</span></div>" +
      '<div class="map-hud-grid">' +
        '<div><span class="map-hud-k">RTT</span><span class="map-hud-v">' + esc(rttTxt) + "</span></div>" +
        '<div><span class="map-hud-k">CPU</span><span class="map-hud-v">' + (n.cpu_num !== null ? n.cpu_num.toFixed(1) + "%" : "--") + "</span></div>" +
        '<div><span class="map-hud-k">MEM</span><span class="map-hud-v">' + (n.mem_num !== null ? n.mem_num.toFixed(1) + "%" : "--") + "</span></div>" +
        '<div><span class="map-hud-k">DISK</span><span class="map-hud-v">' + (n.disk_num !== null ? n.disk_num.toFixed(1) + "%" : "--") + "</span></div>" +
      "</div>" +
      '<div class="map-hud-actions"><span>' + esc((inv.os_name || "UP " + n.uptime).slice(0, 32)) + '</span><button class="hud-btn" id="hud-inspect" type="button">INSPECT NODE →</button></div>';
    hud.classList.add("show");
    const btn = document.getElementById("hud-inspect");
    if (btn) btn.addEventListener("click", () => inspectNode(n.name));
  }

  function renderSidebar() {
    if (!state.latestStatus) return;
    const container = document.getElementById("side-list");
    const nodes = state.latestStatus.nodes || [];
    const activeGroups = GROUPS
      .map((grp) => ({ grp, subset: nodes.filter((n) => n.group === grp.key) }))
      .filter((entry) => entry.subset.length > 0);
    const lvl = (p) => p >= 90 ? " err" : p >= 75 ? " warn" : "";
    const shortPct = (v) => v === null ? "--" : (v < 10 ? v.toFixed(1) : Math.round(v)) + "%";

    const labelsHtml =
      '<div class="m-labels">' +
        '<div class="m-lbl-cell reg-spacer">REG</div><div class="m-lbl-cell node-spacer">NODE</div>' +
        '<div class="m-lbl-cell">CPU</div><div class="m-lbl-cell">MEM</div><div class="m-lbl-cell">DSK</div>' +
        '<div class="m-lbl-cell">NET ↓</div><div class="m-lbl-cell">NET ↑</div><div class="m-lbl-cell">RTT</div><div class="m-lbl-cell">LOG</div>' +
      "</div>";

    let groupsHtml = "";
    for (const { grp, subset } of activeGroups) {
      const on = subset.filter((n) => n.status === "online").length;
      const isDim = state.activeRegion !== "all" && grp.key !== state.activeRegion;
      const grpTitle = subset.length > 1 ? grp.key + " · " + grp.label : grp.key;
      let colsHtml = "";
      for (const n of subset) {
        const isOff = n.status !== "online";
        const isAct = state.selectedNode === n.name;
        const cpuPct = n.cpu_num !== null ? Math.min(100, Math.max(0, n.cpu_num)) : 0;
        const memPct = n.mem_num !== null ? Math.min(100, Math.max(0, n.mem_num)) : 0;
        const dskPct = n.disk_num !== null ? Math.min(100, Math.max(0, n.disk_num)) : 0;
        const isAnom = Boolean((n.forecast && n.forecast.anomaly) || (n.ml_anomaly && n.ml_anomaly.flagged));
        let rttTxt = "--", rttCls = "off";
        if (!isOff) {
          if (n.hub) { rttTxt = "HUB"; rttCls = "hub"; }
          else if (n.rtt_ms !== null) { rttTxt = Math.round(n.rtt_ms) + "ms"; rttCls = isAnom ? "anom" : (n.rtt_ms >= 210 ? "high" : ""); }
        }
        const logTxt = n.log_status === "ok" ? (n.log_events > 0 ? n.log_events + "ev" : "ok") : (n.log_status === "offline" ? "off" : n.log_status);
        const dotCol = (isOff || isAnom) ? "#df6547" : n.color;
        colsHtml +=
          '<div class="m-col' + (isAct ? " active" : "") + (isOff ? " is-offline" : "") + '" data-node="' + esc(n.name) + '">' +
            '<div class="m-node-head"><span class="s-swatch" style="background:' + esc(dotCol) + '"></span><span class="s-code">' + esc(n.name) + "</span></div>" +
            '<div class="m-cell" data-k="CPU"><div class="s-mv' + lvl(cpuPct) + '">' + esc(shortPct(n.cpu_num)) + '</div><div class="s-track"><div class="s-fill' + lvl(cpuPct) + '" style="width:' + cpuPct + '%"></div></div></div>' +
            '<div class="m-cell" data-k="MEM"><div class="s-mv' + lvl(memPct) + '">' + esc(shortPct(n.mem_num)) + '</div><div class="s-track"><div class="s-fill mem' + lvl(memPct) + '" style="width:' + memPct + '%"></div></div></div>' +
            '<div class="m-cell" data-k="DSK"><div class="s-mv' + lvl(dskPct) + '">' + esc(shortPct(n.disk_num)) + '</div><div class="s-track"><div class="s-fill dsk' + lvl(dskPct) + '" style="width:' + dskPct + '%"></div></div></div>' +
            '<div class="m-cell" data-k="RX ↓"><span class="s-rx">' + esc(window.ModoChart.compactRate(n.rx_bps)) + "</span></div>" +
            '<div class="m-cell" data-k="TX ↑"><span class="s-tx">' + esc(window.ModoChart.compactRate(n.tx_bps)) + "</span></div>" +
            '<div class="m-cell" data-k="RTT"><span class="s-rtt-v ' + rttCls + '">' + esc(rttTxt) + "</span></div>" +
            '<div class="m-cell" data-k="LOG"><span class="s-log-sub ' + esc(n.log_status) + '">' + esc(logTxt) + "</span></div>" +
          "</div>";
      }
      groupsHtml +=
        '<div class="m-grp' + (isDim ? " dimmed" : "") + '" style="flex:' + subset.length + ' 1 0">' +
          '<div class="m-grp-head"><span>' + grpTitle + "</span><span>" + on + "/" + subset.length + "</span></div>" +
          '<div class="m-grp-cols" style="grid-template-columns:repeat(' + subset.length + ', minmax(0, 1fr))">' + colsHtml + "</div>" +
        "</div>";
    }
    container.innerHTML = labelsHtml + '<div class="m-groups">' + groupsHtml + "</div>";
    container.querySelectorAll(".m-col").forEach((el) => {
      const name = el.dataset.node;
      el.addEventListener("click", () => selectNode(state.selectedNode === name ? null : name));
    });
  }

  function renderChartHeader() {
    if (!state.latestStatus) return;
    const nodes = state.latestStatus.nodes || [];
    const backBtn = document.getElementById("back-fleet");
    const titleEl = document.getElementById("chart-title");
    const statsEl = document.getElementById("chart-stats");
    const fcPill = document.getElementById("fc-pill");
    const focus = state.selectedNode;

    backBtn.classList.toggle("show", focus !== null);
    fcPill.textContent = state.latestStatus.forecast_engine === "heatwave-ml" ? "HEATWAVE ML +6H" : "BASELINE +6H";
    fcPill.classList.toggle("show", state.activeMetric !== "cpu");

    if (focus) {
      const n = nodes.find((x) => x.name === focus);
      if (n) {
        titleEl.textContent = n.name + " · " + n.city;
        const fc = n.forecast;
        const mf = n.metric_forecasts || {};
        let rttPart = n.hub ? "<b>HUB</b>" : (n.rtt_ms !== null ? "<b>" + Math.round(n.rtt_ms) + "ms</b>" : "<b>--</b>");
        if (!n.hub && fc && fc.predicted_ms !== null) {
          rttPart += ' (<span class="' + (fc.anomaly ? "warn" : "pred") + '">est. ' + Math.round(fc.predicted_ms) + "ms</span>)";
        }
        let extraEst = "";
        if (state.activeMetric === "net" && mf.net && mf.net.predicted !== null) {
          extraEst = ' · <span class="pred">NET est. ' + esc(window.ModoChart.compactRate(mf.net.predicted)) + "</span>";
        } else if (state.activeMetric === "mem" && mf.mem && mf.mem.predicted !== null) {
          extraEst = ' · <span class="pred">MEM est. ' + mf.mem.predicted.toFixed(1) + "%</span>";
        }
        const anomPart = (n.ml_anomaly && n.ml_anomaly.flagged)
          ? ' · <span class="warn">ANOMALY (' + esc(n.ml_anomaly.summary || n.ml_anomaly.score.toFixed(2)) + ")</span>" : "";
        statsEl.innerHTML =
          "RTT " + rttPart + " · UP <b>" + esc(n.uptime) + "</b>" +
          " · CPU <b>" + (n.cpu_num !== null ? n.cpu_num.toFixed(1) + "%" : "--") + "</b>" +
          " · MEM <b>" + (n.mem_num !== null ? n.mem_num.toFixed(1) + "%" : "--") + "</b>" +
          " · DSK <b>" + (n.disk_num !== null ? n.disk_num.toFixed(1) + "%" : "--") + "</b>" +
          " · <b>↓" + esc(window.ModoChart.compactRate(n.rx_bps)) + " ↑" + esc(window.ModoChart.compactRate(n.tx_bps)) + "</b>" +
          extraEst + anomPart;
      }
    } else {
      const label = state.activeRegion === "all" ? nodes.length + " Nodes" : state.activeRegion + " Nodes";
      const titles = { net: "Bandwidth & +6h Forecast", cpu: "CPU Usage", mem: "Memory & +6h Forecast", rtt: "Latency & +6h Forecast" };
      titleEl.textContent = label + " · " + titles[state.activeMetric];
      const anomCnt = state.latestStatus.summary ? state.latestStatus.summary.anomalies : 0;
      const anomHint = anomCnt > 0 ? ' · <span class="warn">' + anomCnt + " anomaly</span>" : "";
      statsEl.innerHTML = "<b>" + state.historySamples.length + "</b> buckets · window <b>" + state.activeRange.toUpperCase() + "</b>" + anomHint;
    }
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
      renderSidebar();
      renderChartHeader();
      window.ModoChart.drawChart(state, (name) => selectNode(state.selectedNode === name ? null : name));
    } else if (state.activeScreen === "nodes") {
      window.ModoNodes.render(state, pickDetailNode);
    } else if (state.activeScreen === "network") {
      window.ModoNetwork.render(state, inspectNode);
    } else if (state.activeScreen === "history") {
      window.ModoHistory.render(state, inspectNode);
    }
  }

  function pickDetailNode(name) {
    state.detailNode = name;
    renderActiveScreen();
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
