/* MODO Screen 2 (LIVE) Horizontal Node Matrix & Trend Chart Header */
(function () {
  const GROUP_KEYS = ["CN", "SG", "JP", "US", "OTHER"];

  function renderMatrix(state, onSelectNode) {
    if (!state.latestStatus) return;
    const esc = window.ModoMiniChart.esc;
    const i18n = window.ModoI18n;
    const container = document.getElementById("side-list");
    const nodes = state.latestStatus.nodes || [];
    const activeGroups = GROUP_KEYS
      .map((key) => ({ key, label: i18n.t("reg." + key), subset: nodes.filter((n) => n.group === key) }))
      .filter((entry) => entry.subset.length > 0);
    const lvl = (p) => p >= 90 ? " err" : p >= 75 ? " warn" : "";
    const shortPct = (v) => v === null ? "--" : (v < 10 ? v.toFixed(1) : Math.round(v)) + "%";

    const labelsHtml =
      '<div class="m-labels">' +
        '<div class="m-lbl-cell reg-spacer">' + esc(i18n.t("live.colReg")) + '</div><div class="m-lbl-cell node-spacer">' + esc(i18n.t("live.colNode")) + "</div>" +
        '<div class="m-lbl-cell">CPU</div><div class="m-lbl-cell">MEM</div><div class="m-lbl-cell">DSK</div>' +
        '<div class="m-lbl-cell">NET ↓</div><div class="m-lbl-cell">NET ↑</div><div class="m-lbl-cell">RTT</div><div class="m-lbl-cell">' + esc(i18n.t("live.colLog")) + "</div>" +
      "</div>";

    let groupsHtml = "";
    for (const grp of activeGroups) {
      const subset = grp.subset;
      const on = subset.filter((n) => n.status === "online").length;
      const isDim = state.activeRegion !== "all" && grp.key !== state.activeRegion;
      const grpTitle = subset.length > 1 ? grp.key + " · " + esc(grp.label) : grp.key;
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
        const logTxt = n.log_status === "ok"
          ? (n.log_events > 0 ? n.log_events + "ev" : i18n.t("log.ok"))
          : (n.log_status === "quiet" ? i18n.t("log.quiet") : i18n.t("log.offline"));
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
      el.addEventListener("click", () => onSelectNode(state.selectedNode === name ? null : name));
    });
  }

  function renderChartHeader(state) {
    if (!state.latestStatus) return;
    const esc = window.ModoMiniChart.esc;
    const i18n = window.ModoI18n;
    const nodes = state.latestStatus.nodes || [];
    const backBtn = document.getElementById("back-fleet");
    const titleEl = document.getElementById("chart-title");
    const statsEl = document.getElementById("chart-stats");
    const fcPill = document.getElementById("fc-pill");
    const focus = state.selectedNode;

    backBtn.classList.toggle("show", focus !== null);
    fcPill.textContent = i18n.t(state.latestStatus.forecast_engine === "heatwave-ml" ? "live.fcHeatwave" : "live.fcBaseline");
    fcPill.classList.toggle("show", state.activeMetric !== "cpu");

    if (focus) {
      const n = nodes.find((x) => x.name === focus);
      if (n) {
        titleEl.textContent = n.name + " · " + i18n.city(n.city);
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
          ? ' · <span class="warn">' + esc(i18n.t("live.anomaly")) + " (" + esc(n.ml_anomaly.summary || n.ml_anomaly.score.toFixed(2)) + ")</span>" : "";
        statsEl.innerHTML =
          "RTT " + rttPart + " · UP <b>" + esc(n.uptime) + "</b>" +
          " · CPU <b>" + (n.cpu_num !== null ? n.cpu_num.toFixed(1) + "%" : "--") + "</b>" +
          " · MEM <b>" + (n.mem_num !== null ? n.mem_num.toFixed(1) + "%" : "--") + "</b>" +
          " · DSK <b>" + (n.disk_num !== null ? n.disk_num.toFixed(1) + "%" : "--") + "</b>" +
          " · <b>↓" + esc(window.ModoChart.compactRate(n.rx_bps)) + " ↑" + esc(window.ModoChart.compactRate(n.tx_bps)) + "</b>" +
          extraEst + anomPart;
      }
    } else {
      const label = state.activeRegion === "all"
        ? i18n.t("live.nodesLabel", { count: nodes.length })
        : i18n.t("live.regionNodes", { region: i18n.t("reg." + state.activeRegion) });
      const titles = { net: i18n.t("live.titleNet"), cpu: i18n.t("live.titleCpu"), mem: i18n.t("live.titleMem"), rtt: i18n.t("live.titleRtt") };
      titleEl.textContent = label + " · " + titles[state.activeMetric];
      const anomCnt = state.latestStatus.summary ? state.latestStatus.summary.anomalies : 0;
      const anomHint = anomCnt > 0 ? ' · <span class="warn">' + esc(i18n.t("live.anomalyCount", { count: anomCnt })) + "</span>" : "";
      statsEl.innerHTML = i18n.t("live.bucketsWindow", { count: state.historySamples.length, range: esc(i18n.t("range." + state.activeRange)) }) + anomHint;
    }
  }

  window.ModoLiveMatrix = { renderMatrix, renderChartHeader };
})();
