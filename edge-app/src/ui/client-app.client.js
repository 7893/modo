/* MODO Dashboard State Controller, Sidebar Renderer & 15s Live Polling */
(function () {
  const POLL_SEC = 15;
  const HISTORY_EVERY_TICKS = 4;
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
    selectedNode: null,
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
      if (state.activeRegion === "all") {
        coordEl.textContent = "135°W — 155°E · " + nodes.length + " NODES → " + (hub ? hub.name : "HUB");
      } else {
        const subCount = counts[state.activeRegion] ?? 0;
        coordEl.textContent = state.activeRegion + " FOCUS · " + subCount + " NODES → " + (hub ? hub.name : "HUB");
      }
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
      pip.className = "pip err";
      onlineEl.className = "stat-v ver";
    } else if (s.online < s.total || s.anomalies > 0) {
      pip.className = "pip warn";
      onlineEl.className = "stat-v bra";
    } else {
      pip.className = "pip";
      onlineEl.className = "stat-v cel";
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

  function renderSidebar() {
    if (!state.latestStatus) return;
    const list = document.getElementById("side-list");
    const nodes = state.latestStatus.nodes || [];
    const rowTracks = [];
    let html = "";

    for (const grp of GROUPS) {
      const subset = nodes.filter((n) => n.group === grp.key);
      if (subset.length === 0) continue;
      const on = subset.filter((n) => n.status === "online").length;
      rowTracks.push("auto");
      rowTracks.push("repeat(" + subset.length + ", minmax(0, 1fr))");
      html += '<div class="s-reg-head"><span>' + grp.key + " · " + grp.label + "</span><span>" + on + "/" + subset.length + "</span></div>";

      for (const n of subset) {
        const isOff = n.status !== "online";
        const isAct = state.selectedNode === n.name;
        const isDim = state.activeRegion !== "all" && grp.key !== state.activeRegion;
        const cpuPct = n.cpu_num !== null ? Math.min(100, Math.max(0, n.cpu_num)) : 0;
        const memPct = n.mem_num !== null ? Math.min(100, Math.max(0, n.mem_num)) : 0;
        const dskPct = n.disk_num !== null ? Math.min(100, Math.max(0, n.disk_num)) : 0;
        const lvl = (p) => p >= 90 ? " err" : p >= 75 ? " warn" : "";
        const shortPct = (v) => v === null ? "--" : (v < 10 ? v.toFixed(1) : Math.round(v)) + "%";

        const isAnom = Boolean(n.forecast && n.forecast.anomaly);
        let rttTxt = "--";
        let rttCls = "off";
        if (!isOff) {
          if (n.hub) { rttTxt = "HUB"; rttCls = "hub"; }
          else if (n.rtt_ms !== null) {
            rttTxt = Math.round(n.rtt_ms) + "ms";
            rttCls = isAnom ? "anom" : (n.rtt_ms >= 210 ? "high" : "");
          }
        }
        const logTxt = n.log_status === "ok" ? (n.log_events > 0 ? n.log_events + " ev" : "log ok") : n.log_status;

        html +=
          '<div class="s-row' + (isAct ? " active" : "") + (isDim ? " dimmed" : "") + (isOff ? " is-offline" : "") + '" data-node="' + esc(n.name) + '">' +
            '<div class="s-id"><span class="s-swatch" style="background:' + esc(isOff ? "#df6547" : n.color) + '"></span><span class="s-code">' + esc(n.name) + "</span></div>" +
            '<div class="s-meters">' +
              '<div class="s-m"><div class="s-mv' + lvl(cpuPct) + '">' + esc(shortPct(n.cpu_num)) + '</div><div class="s-track"><div class="s-fill' + lvl(cpuPct) + '" style="width:' + cpuPct + '%"></div></div></div>' +
              '<div class="s-m"><div class="s-mv' + lvl(memPct) + '">' + esc(shortPct(n.mem_num)) + '</div><div class="s-track"><div class="s-fill mem' + lvl(memPct) + '" style="width:' + memPct + '%"></div></div></div>' +
              '<div class="s-m"><div class="s-mv' + lvl(dskPct) + '">' + esc(shortPct(n.disk_num)) + '</div><div class="s-track"><div class="s-fill dsk' + lvl(dskPct) + '" style="width:' + dskPct + '%"></div></div></div>' +
            "</div>" +
            '<div class="s-net"><div class="s-rx">↓' + esc(window.ModoChart.compactRate(n.rx_bps)) + '</div><div class="s-tx">↑' + esc(window.ModoChart.compactRate(n.tx_bps)) + "</div></div>" +
            '<div class="s-rtt"><div class="s-rtt-v ' + rttCls + '">' + esc(rttTxt) + '</div><div class="s-log-sub ' + esc(n.log_status) + '">' + esc(logTxt) + "</div></div>" +
          "</div>";
      }
    }

    list.style.gridTemplateRows = rowTracks.join(" ");
    list.innerHTML = html;

    list.querySelectorAll(".s-row").forEach((el) => {
      const name = el.dataset.node;
      el.addEventListener("mouseenter", () => { state.hoveredNode = name; syncInteraction(); });
      el.addEventListener("mouseleave", () => { state.hoveredNode = null; syncInteraction(); });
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
    const focus = state.selectedNode || state.hoveredNode;

    backBtn.classList.toggle("show", state.selectedNode !== null);
    const eng = state.latestStatus.forecast_engine === "heatwave-ml" ? "HEATWAVE ML +6H" : "BASELINE +6H";
    fcPill.textContent = eng;
    fcPill.classList.toggle("show", state.activeMetric === "rtt");

    if (focus) {
      const n = nodes.find((x) => x.name === focus);
      if (n) {
        titleEl.textContent = n.name + " · " + n.city;
        const fc = n.forecast;
        let rttPart = n.hub ? "<b>HUB</b>" : (n.rtt_ms !== null ? "<b>" + Math.round(n.rtt_ms) + "ms</b>" : "<b>--</b>");
        if (!n.hub && fc && fc.predicted_ms !== null) {
          const pCls = fc.anomaly ? "warn" : "pred";
          rttPart += ' (<span class="' + pCls + '">预测 ' + Math.round(fc.predicted_ms) + "ms</span>)";
        }
        statsEl.innerHTML =
          "RTT " + rttPart +
          " · UP <b>" + esc(n.uptime) + "</b>" +
          " · CPU <b>" + (n.cpu_num !== null ? n.cpu_num.toFixed(1) + "%" : "--") + "</b>" +
          " · MEM <b>" + (n.mem_num !== null ? n.mem_num.toFixed(1) + "%" : "--") + "</b>" +
          " · DSK <b>" + (n.disk_num !== null ? n.disk_num.toFixed(1) + "%" : "--") + "</b>" +
          " · <b>↓" + esc(window.ModoChart.compactRate(n.rx_bps)) + " ↑" + esc(window.ModoChart.compactRate(n.tx_bps)) + "</b>";
      }
    } else {
      const label = state.activeRegion === "all" ? nodes.length + " 节点" : state.activeRegion + " 节点";
      const titles = { net: "总带宽 (RX+TX)", cpu: "CPU 使用率", mem: "内存使用率", rtt: "跨洲延迟与未来 6h 预测" };
      titleEl.textContent = label + " · " + titles[state.activeMetric];
      const rngTxt = state.activeRange.toUpperCase();
      statsEl.innerHTML =
        "<b>" + state.historySamples.length + "</b> buckets · window <b>" + rngTxt +
        "</b> · 悬停或点击节点聚焦单线";
    }
  }

  function syncInteraction() {
    window.ModoMap.renderMapNodes(state, {
      onHover: (name) => { state.hoveredNode = name; syncInteraction(); },
      onSelect: (name) => selectNode(state.selectedNode === name ? null : name)
    });
    renderChartHeader();
    window.ModoChart.drawChart(state);
    document.querySelectorAll(".s-row").forEach((el) => {
      el.classList.toggle("active", state.selectedNode === el.dataset.node);
    });
  }

  function selectNode(name) {
    state.selectedNode = name;
    renderSidebar();
    syncInteraction();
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
      const nextForecast = {};
      if (statusData && Array.isArray(statusData.nodes)) {
        for (const n of statusData.nodes) {
          if (n.forecast) nextForecast[n.name] = n.forecast;
        }
      }
      state.forecastMap = nextForecast;

      const now = Date.now();
      lastFetchAt = now;
      if (histData) {
        state.historySamples = Array.isArray(histData.samples) ? histData.samples : [];
        lastHistoryFetchAt = now;
      }

      updateFilterButtons();
      updateMasthead();
      renderSidebar();
      syncInteraction();
    } catch (err) {
      if (seq !== fetchSeq) return;
      console.error(err);
      document.getElementById("head-pip").className = "pip err";
      document.getElementById("head-sync").textContent = "ERR";
    }
  }

  document.querySelectorAll(".ftab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeRegion = btn.dataset.filter;
      if (state.selectedNode && state.activeRegion !== "all" && state.latestStatus) {
        const sel = (state.latestStatus.nodes || []).find((n) => n.name === state.selectedNode);
        if (sel && sel.group !== state.activeRegion) state.selectedNode = null;
      }
      document.querySelectorAll(".ftab").forEach((b) => b.classList.toggle("active", b === btn));
      updateFilterButtons();
      renderSidebar();
      syncInteraction();
    });
  });

  document.querySelectorAll(".mbtn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeMetric = btn.dataset.metric;
      document.querySelectorAll(".mbtn").forEach((b) => b.classList.toggle("active", b === btn));
      renderChartHeader();
      window.ModoChart.drawChart(state);
    });
  });

  document.querySelectorAll(".rbtn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.activeRange === btn.dataset.range) return;
      state.activeRange = btn.dataset.range;
      document.querySelectorAll(".rbtn").forEach((b) => b.classList.toggle("active", b === btn));
      fetchAll(true);
    });
  });

  document.getElementById("back-fleet").addEventListener("click", () => selectNode(null));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.selectedNode !== null) selectNode(null);
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (state.historySamples.length > 0) window.ModoChart.drawChart(state);
    }).observe(document.getElementById("chart-stage"));
  }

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
