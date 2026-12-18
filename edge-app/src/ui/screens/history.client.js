/* MODO Screen 5 (HISTORY) Permanent Hourly/Daily Rollups & 90-Day SLA Grid */
(function () {
  const esc = (s) => window.ModoMiniChart.esc(s);

  const histState = {
    range: "30d",
    metric: "rtt",
    node: "ALL",
    cache: {},
    loading: false
  };

  function fmtDateShort(ts, is30d) {
    const d = new Date(ts);
    return is30d ? (d.getMonth() + 1) + "/" + d.getDate() : (d.getUTCMonth() + 1) + "/" + d.getUTCDate();
  }

  async function ensureData(range) {
    const entry = histState.cache[range];
    if (entry && Date.now() - entry.at < 180000) return entry.data;
    histState.loading = true;
    try {
      const resp = await fetch("/api/long-history.json?range=" + encodeURIComponent(range), { cache: "no-cache" });
      if (!resp.ok) throw new Error("long-history HTTP " + resp.status);
      const data = await resp.json();
      histState.cache[range] = { at: Date.now(), data };
      return data;
    } finally {
      histState.loading = false;
    }
  }

  function renderSlaGrid(data, state, onInspectNode) {
    const wrap = document.getElementById("sla-grid");
    const tip = document.getElementById("sla-hover");
    const sumEl = document.getElementById("hist-summary");
    if (!wrap || !data) return;

    const axis = data.days_axis || [];
    const slaMap = data.sla || {};
    const statusNodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const orderedNames = statusNodes.length
      ? statusNodes.map((n) => n.name)
      : Object.keys(slaMap).sort();

    let s30 = [], s90 = [];
    for (const nm of orderedNames) {
      const info = slaMap[nm];
      if (!info) continue;
      if (info.sla_30d !== null) s30.push(info.sla_30d);
      if (info.sla_90d !== null) s90.push(info.sla_90d);
    }
    const avg30 = s30.length ? (s30.reduce((a, b) => a + b, 0) / s30.length).toFixed(2) + "%" : "--";
    const avg90 = s90.length ? (s90.reduce((a, b) => a + b, 0) / s90.length).toFixed(2) + "%" : "--";
    const i18n = window.ModoI18n;
    if (sumEl) {
      sumEl.innerHTML = i18n.t("hist.summary", { s30: avg30, s90: avg90, buckets: (data.series || []).length });
    }

    let html = "";
    for (const nm of orderedNames) {
      const info = slaMap[nm] || { sla_90d: null, days: {} };
      const pct = info.sla_90d;
      const pctCls = pct === null ? "" : (pct >= 99.5 ? "" : (pct >= 95 ? " warn" : " bad"));
      let cells = "";
      for (const dayStr of axis) {
        const c = info.days[dayStr];
        if (!c) {
          cells += '<div class="sla-cell" data-n="' + esc(nm) + '" data-d="' + dayStr + '"></div>';
        } else {
          const p = c.r * 100;
          const cls = p >= 99.5 ? " ok" : (p >= 95 ? " warn" : " bad");
          cells += '<div class="sla-cell' + cls + '" data-n="' + esc(nm) + '" data-d="' + dayStr + '"></div>';
        }
      }
      html +=
        '<div class="sla-row">' +
          '<span class="sla-node" data-node="' + esc(nm) + '">' + esc(nm) + "</span>" +
          '<div class="sla-cells">' + cells + "</div>" +
          '<span class="sla-pct' + pctCls + '">' + (pct !== null ? pct.toFixed(2) + "%" : "--") + "</span>" +
        "</div>";
    }
    wrap.innerHTML = html;

    wrap.querySelectorAll(".sla-node").forEach((el) => {
      el.addEventListener("click", () => onInspectNode(el.dataset.node));
    });

    const showCellTip = (e) => {
      const cell = e.target && e.target.closest ? e.target.closest(".sla-cell") : null;
      if (!cell || !tip) return;
      const nm = cell.dataset.n;
      const d = cell.dataset.d;
      const info = slaMap[nm] && slaMap[nm].days[d];
      if (!info) {
        tip.textContent = d + " · " + nm + " · " + i18n.t("hist.noData");
      } else {
        tip.textContent =
          d + " · " + nm + " · UP " + (info.r * 100).toFixed(2) + "%" +
          (info.rtt !== null ? " · RTT " + Math.round(info.rtt) + "ms" : "") +
          (info.cpu !== null ? " · CPU " + info.cpu.toFixed(1) + "%" : "") +
          (info.dsk !== null ? " · DSK " + info.dsk.toFixed(1) + "%" : "");
      }
    };
    wrap.onmouseover = showCellTip;
    wrap.onclick = showCellTip;
  }

  function renderLongTrend(data, state) {
    const svg = document.getElementById("long-trend-svg");
    const meta = document.getElementById("long-trend-meta");
    if (!svg || !data) return;

    const statusNodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const colorMap = {};
    for (const n of statusNodes) colorMap[n.name] = n.color;

    const seriesBuckets = data.series || [];
    const targetNames = histState.node === "ALL"
      ? (statusNodes.length ? statusNodes.map((n) => n.name) : Object.keys(data.sla || {}).sort())
      : [histState.node];

    const key = histState.metric === "disk" ? "dsk" : histState.metric;
    const isPct = histState.metric !== "rtt";

    const peakLabel = data.peak_label || "P95";
    const lines = [];
    for (const nm of targetNames) {
      const pts = seriesBuckets.map((b) => ({
        ts: b.ts,
        v: b.nodes && b.nodes[nm] ? b.nodes[nm][key] : null
      }));
      lines.push({
        label: nm,
        color: colorMap[nm] || "#5db8a8",
        width: targetNames.length === 1 ? 1.8 : 1.1,
        fill: targetNames.length === 1,
        points: pts
      });
      if (targetNames.length === 1 && histState.metric === "rtt") {
        lines.push({
          label: peakLabel,
          color: "#eebf70",
          width: 1.2,
          dash: "4 3",
          points: seriesBuckets.map((b) => ({ ts: b.ts, v: b.nodes && b.nodes[nm] ? b.nodes[nm].rtt_peak : null }))
        });
      }
    }

    const i18n = window.ModoI18n;
    if (meta) {
      const label = histState.node === "ALL" ? i18n.t("live.nodesLabel", { count: targetNames.length }) : histState.node;
      meta.innerHTML =
        esc(label) + " · <b>" + histState.metric.toUpperCase() + "</b> · " + esc(i18n.t("range." + histState.range)) +
        (targetNames.length === 1 && histState.metric === "rtt" ? ' · <span class="c-bra">' + esc(i18n.t("hist.dashed", { label: peakLabel })) + "</span>" : "");
    }

    const isHubOnly = targetNames.length === 1 && statusNodes.some((n) => n.name === targetNames[0] && n.hub);
    window.ModoMiniChart.drawMultiLine(svg, lines, {
      clampMax: isPct ? 100 : null,
      minSpan: isPct ? 2 : 10,
      emptyText: isHubOnly && histState.metric === "rtt" ? i18n.t("hist.hubNoRtt") : null,
      fmtY: (v, sp) => isPct ? (sp < 10 ? v.toFixed(1) : Math.round(v)) + "%" : (sp < 5 ? v.toFixed(1) : Math.round(v)) + "ms",
      fmtHover: (v) => isPct ? v.toFixed(1) + "%" : Math.round(v) + "ms",
      fmtX: (ts) => fmtDateShort(ts, histState.range === "30d"),
      fmtTipX: (ts) => {
        const d = new Date(ts);
        if (histState.range === "30d") {
          const pad = (n) => String(n).padStart(2, "0");
          return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
        }
        return d.toISOString().slice(0, 10);
      }
    });
  }

  function syncNodeSelect(state) {
    const sel = document.getElementById("hist-node-sel");
    if (!sel || !state.latestStatus) return;
    const nodes = state.latestStatus.nodes || [];
    const cur = histState.node;
    const expected = nodes.length + 1;
    if (sel.options.length !== expected) {
      sel.innerHTML = '<option value="ALL">' + esc(window.ModoI18n.t("hist.allNodes")) + "</option>" +
        nodes.map((n) => '<option value="' + esc(n.name) + '">' + esc(n.name + " · " + n.group) + "</option>").join("");
    }
    sel.value = cur;
  }

  async function renderHistoryScreen(state, onInspectNode) {
    syncNodeSelect(state);
    try {
      const data = await ensureData(histState.range);
      renderSlaGrid(data, state, onInspectNode);
      renderLongTrend(data, state);
    } catch (err) {
      console.error(err);
      const sumEl = document.getElementById("hist-summary");
      if (sumEl) sumEl.textContent = window.ModoI18n.t("hist.failed");
    }
  }

  function initControls(getState, onInspectNode) {
    document.querySelectorAll(".hrbtn").forEach((btn) => {
      btn.addEventListener("click", () => {
        histState.range = btn.dataset.hrange;
        document.querySelectorAll(".hrbtn").forEach((b) => b.classList.toggle("active", b === btn));
        renderHistoryScreen(getState(), onInspectNode);
      });
    });
    document.querySelectorAll(".hmbtn").forEach((btn) => {
      btn.addEventListener("click", () => {
        histState.metric = btn.dataset.hmetric;
        document.querySelectorAll(".hmbtn").forEach((b) => b.classList.toggle("active", b === btn));
        renderHistoryScreen(getState(), onInspectNode);
      });
    });
    const sel = document.getElementById("hist-node-sel");
    if (sel) {
      sel.addEventListener("change", () => {
        histState.node = sel.value;
        renderHistoryScreen(getState(), onInspectNode);
      });
    }
  }

  window.ModoHistory = { render: renderHistoryScreen, initControls };
})();
