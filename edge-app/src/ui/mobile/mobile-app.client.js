/* MODO Mobile App Controller: 4-Tab Router, 15s Polling & On-Demand SLA Loader */
(function () {
  const POLL_SEC = 15;
  const HISTORY_EVERY_TICKS = 4;

  const state = {
    latestStatus: null,
    historySamples: [],
    forecastMap: {},
    metricForecasts: {},
    activeTab: "home",
    activeRegion: "all",
    activeMetric: "rtt",
    activeRange: "24h",
    selectedNode: null,
    detailNode: null,
    tcpMode: "tcp",
    slaRange: "30d",
    slaMetric: "rtt",
    slaNode: "ALL",
    slaCache: {}
  };

  let syncStep = 0;
  let syncDir = -1;
  let fetchSeq = 0;
  let lastFetchAt = 0;
  let lastHistoryAt = 0;

  function fmtAge(sec) {
    if (sec === null || sec === undefined) return "--";
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m";
    return Math.floor(sec / 3600) + "h";
  }

  function updateHeader() {
    if (!state.latestStatus) return;
    const s = state.latestStatus.summary;
    const pip = document.getElementById("m-pip");
    document.getElementById("m-top-stat").textContent = s.online + "/" + s.total;
    document.getElementById("m-top-sync").textContent = fmtAge(state.latestStatus.age_s);
    pip.className = "m-pip" + (state.latestStatus.stale || s.online === 0 ? " err" : (s.online < s.total || s.anomalies > 0 ? " warn" : ""));
  }

  async function ensureSlaData(range) {
    const hit = state.slaCache[range];
    if (hit && Date.now() - hit.at < 180000) return hit.data;
    const res = await fetch("/api/long-history.json?range=" + encodeURIComponent(range), { cache: "no-cache" });
    if (!res.ok) throw new Error("long-history HTTP " + res.status);
    const data = await res.json();
    state.slaCache[range] = { at: Date.now(), data };
    return data;
  }

  async function renderActive() {
    if (!state.latestStatus) return;
    if (state.activeTab === "home") {
      window.ModoMobileHome.render(state, inspectNode, (name) => {
        state.selectedNode = state.selectedNode === name ? null : name;
        renderActive();
      });
    } else if (state.activeTab === "live") {
      window.ModoMobileViews.renderLive(state, (name) => {
        state.selectedNode = state.selectedNode === name ? null : name;
        renderActive();
      }, inspectNode);
    } else if (state.activeTab === "nodes") {
      window.ModoMobileViews.renderNodes(state, (name) => {
        state.detailNode = name;
        renderActive();
      });
    } else if (state.activeTab === "network") {
      window.ModoMobileViews.renderNetwork(state, inspectNode);
    } else if (state.activeTab === "sla") {
      try {
        const data = await ensureSlaData(state.slaRange);
        window.ModoMobileViews.renderSla(state, data);
      } catch (err) {
        console.error(err);
      }
    }
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".m-tab").forEach((b) => b.classList.toggle("active", b.dataset.mtab === tab));
    document.querySelectorAll(".m-view").forEach((v) => v.classList.toggle("active", v.id === "m-" + tab));
    window.scrollTo(0, 0);
    requestAnimationFrame(() => renderActive());
  }

  function inspectNode(name) {
    state.detailNode = name;
    state.selectedNode = name;
    switchTab("nodes");
  }

  async function fetchAll(includeHistory) {
    const seq = ++fetchSeq;
    try {
      const reqs = [fetch("/api/status.json", { cache: "no-cache" })];
      if (includeHistory) reqs.push(fetch("/api/history.json?range=" + state.activeRange, { cache: "no-cache" }));
      const res = await Promise.all(reqs);
      if (!res[0].ok) throw new Error("status HTTP " + res[0].status);
      const statusData = await res[0].json();
      const histData = includeHistory && res[1] && res[1].ok ? await res[1].json() : null;
      if (seq !== fetchSeq) return;

      state.latestStatus = statusData;
      const fm = {}, mfm = {};
      for (const n of statusData.nodes || []) {
        if (n.forecast) fm[n.name] = n.forecast;
        if (n.metric_forecasts) mfm[n.name] = n.metric_forecasts;
      }
      state.forecastMap = fm;
      state.metricForecasts = mfm;
      lastFetchAt = Date.now();
      if (histData) {
        state.historySamples = Array.isArray(histData.samples) ? histData.samples : [];
        lastHistoryAt = lastFetchAt;
      }
      updateHeader();
      renderActive();
    } catch (err) {
      if (seq !== fetchSeq) return;
      console.error(err);
      document.getElementById("m-pip").className = "m-pip err";
      document.getElementById("m-top-sync").textContent = "ERR";
    }
  }

  document.querySelectorAll(".m-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.mtab));
  });

  document.querySelectorAll(".lbtn").forEach((btn) => {
    btn.addEventListener("click", () => window.ModoI18n.setLang(btn.dataset.lang));
  });

  document.querySelectorAll(".m-reg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeRegion = btn.dataset.filter;
      state.selectedNode = null;
      document.querySelectorAll(".m-reg-btn").forEach((b) => b.classList.toggle("active", b.dataset.filter === state.activeRegion));
      renderActive();
    });
  });

  document.querySelectorAll(".m-met-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.activeMetric === btn.dataset.metric) return;
      state.activeMetric = btn.dataset.metric;
      document.querySelectorAll(".m-met-btn").forEach((b) => b.classList.toggle("active", b.dataset.metric === state.activeMetric));
      renderActive();
    });
  });

  document.querySelectorAll(".m-rng-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.activeRange === btn.dataset.range) return;
      state.activeRange = btn.dataset.range;
      document.querySelectorAll(".m-rng-btn").forEach((b) => b.classList.toggle("active", b.dataset.range === state.activeRange));
      fetchAll(true);
    });
  });

  document.querySelectorAll(".m-tcp-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tcpMode = btn.dataset.ntmode;
      document.querySelectorAll(".m-tcp-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderActive();
    });
  });

  document.querySelectorAll(".m-hr-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.slaRange = btn.dataset.hrange;
      document.querySelectorAll(".m-hr-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderActive();
    });
  });

  document.querySelectorAll(".m-hm-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.slaMetric = btn.dataset.hmetric;
      document.querySelectorAll(".m-hm-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderActive();
    });
  });

  const slaSel = document.getElementById("m-sla-sel");
  if (slaSel) {
    slaSel.addEventListener("change", () => {
      state.slaNode = slaSel.value;
      renderActive();
    });
  }

  window.ModoMap.initMap(() => { if (state.selectedNode !== null) { state.selectedNode = null; renderActive(); } });
  fetchAll(true);

  let tick = 0;
  const syncLine = document.getElementById("m-sync-line");
  setInterval(() => {
    if (document.hidden) return;
    syncStep++;
    const ratio = syncDir === -1 ? (POLL_SEC - syncStep) / POLL_SEC : syncStep / POLL_SEC;
    syncLine.style.transform = "scaleX(" + Math.max(0, Math.min(1, ratio)).toFixed(4) + ")";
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
      fetchAll(now - lastHistoryAt >= POLL_SEC * HISTORY_EVERY_TICKS * 1000);
    }
  });

  let lastViewportW = window.innerWidth;
  let resizeTimer = null;
  function onViewportResize(force) {
    if (!force && window.innerWidth === lastViewportW) return;
    lastViewportW = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.latestStatus && state.activeTab !== "home") renderActive();
    }, 120);
  }
  window.addEventListener("resize", () => onViewportResize(false));
  window.addEventListener("orientationchange", () => onViewportResize(true));
})();
