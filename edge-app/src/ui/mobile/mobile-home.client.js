/* MODO Mobile Tab 1 (HOME): Fleet Health Hero, 16:9 Map Card & Native Fleet List */
(function () {
  const GROUP_KEYS = ["CN", "SG", "JP", "US", "OTHER"];

  function shortArch(inv) {
    if (!inv) return "";
    const a = inv.arch || "";
    const tag = a.indexOf("aarch64") >= 0 || a.indexOf("arm") >= 0 ? "ARM" : (a.indexOf("64") >= 0 ? "X64" : "");
    return (tag + (inv.cpu_cores ? " " + inv.cpu_cores + "C" : "")).trim();
  }

  function renderHome(state, onInspectNode, onSelectMapNode) {
    if (!state.latestStatus) return;
    const mc = window.ModoMiniChart;
    const esc = mc.esc;
    const i18n = window.ModoI18n;
    const s = state.latestStatus.summary;
    const nodes = state.latestStatus.nodes || [];

    // 1. Hero Fleet Health Card
    const heroEl = document.getElementById("m-hero");
    const rtts = nodes.filter((n) => !n.hub && n.rtt_ms !== null && n.rtt_ms > 0).map((n) => n.rtt_ms);
    const avgRtt = rtts.length ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null;
    const sumRx = nodes.reduce((a, n) => a + (n.rx_bps || 0), 0);
    const sumTx = nodes.reduce((a, n) => a + (n.tx_bps || 0), 0);
    const anomNodes = nodes.filter((n) => (n.forecast && n.forecast.anomaly) || (n.ml_anomaly && n.ml_anomaly.flagged) || (n.failed_units && n.failed_units > 0));

    let statusTxt = i18n.t("hero.allOnline", { total: s.total });
    let statusCls = "";
    if (state.latestStatus.stale || s.online === 0) {
      statusTxt = i18n.t("hero.stale"); statusCls = " err";
    } else if (s.online < s.total) {
      statusTxt = i18n.t("hero.offline", { count: s.total - s.online }); statusCls = " err";
    } else if (anomNodes.length > 0) {
      statusTxt = i18n.t("hero.anomaly", { count: anomNodes.length }); statusCls = " warn";
    }

    const alertList = anomNodes.map((n) => n.name + (n.ml_anomaly && n.ml_anomaly.summary ? " (" + n.ml_anomaly.summary + ")" : "")).join(", ");
    const alertHtml = anomNodes.length > 0
      ? '<div class="hero-alert">' + esc(i18n.t("hero.attention", { list: alertList })) + "</div>"
      : "";
    const engineTxt = i18n.t(state.latestStatus.forecast_engine === "heatwave-ml" ? "live.fcHeatwaveShort" : "live.fcBaselineShort");

    heroEl.innerHTML =
      '<div class="hero-top"><div><div class="hero-status' + statusCls + '">' + esc(statusTxt) + '</div>' +
      '<div class="hero-sub">' + esc(i18n.t("hero.sub", { online: s.online, total: s.total, engine: engineTxt })) + "</div></div></div>" +
      '<div class="hero-kpis">' +
        '<div class="hero-kpi"><div class="hero-kpi-k">' + esc(i18n.t("hero.avgRtt")) + '</div><div class="hero-kpi-v c-cel">' + (avgRtt !== null ? avgRtt + " ms" : "--") + "</div></div>" +
        '<div class="hero-kpi hero-kpi-flow"><div class="hero-kpi-k">' + esc(i18n.t("hero.flow")) + '</div><div class="hero-flow-rows"><div class="hero-flow-row c-cel"><span class="hero-flow-dir">↓</span><span class="hero-flow-val">' + esc(mc.fmtRate(sumRx)) + '/s</span></div><div class="hero-flow-row c-bra"><span class="hero-flow-dir">↑</span><span class="hero-flow-val">' + esc(mc.fmtRate(sumTx)) + '/s</span></div></div></div>' +
        '<div class="hero-kpi"><div class="hero-kpi-k">' + esc(i18n.t("hero.logsOk")) + '</div><div class="hero-kpi-v">' + s.logs_ok + "/" + s.total + "</div></div>" +
      "</div>" + alertHtml;

    // 2. 16:9 World Map & Inline Selected Strip
    window.ModoMap.renderMapNodes(state, { onHover: () => {}, onSelect: onSelectMapNode });
    const pickEl = document.getElementById("m-map-pick");
    const picked = state.selectedNode ? nodes.find((n) => n.name === state.selectedNode) : null;
    if (picked && pickEl) {
      const rttTxt = picked.hub ? "HUB" : (picked.rtt_ms !== null ? Math.round(picked.rtt_ms) + "ms" : "--");
      pickEl.innerHTML =
        '<div><div style="font-size:14px;font-weight:600;color:var(--brass-bright)">' + esc(picked.name) + ' <span style="font-size:11.5px;color:var(--muted);font-weight:400">' + esc(i18n.city(picked.city)) + "</span></div>" +
        '<div style="font-size:11.5px;color:var(--sub);margin-top:2px">RTT ' + esc(rttTxt) + " · CPU " + (picked.cpu_num !== null ? picked.cpu_num.toFixed(0) + "%" : "--") + " · MEM " + (picked.mem_num !== null ? picked.mem_num.toFixed(0) + "%" : "--") + "</div></div>" +
        '<button class="m-pick-btn" id="m-pick-go" type="button">' + esc(i18n.t("map.inspectShort")) + "</button>";
      pickEl.classList.add("show");
      document.getElementById("m-pick-go").addEventListener("click", () => onInspectNode(picked.name));
    } else if (pickEl) {
      pickEl.classList.remove("show");
    }

    // 3. Grouped Native Fleet List
    const listWrap = document.getElementById("m-fleet-list");
    const filtered = state.activeRegion === "all" ? nodes : nodes.filter((n) => n.group === state.activeRegion);
    const lvl = (p) => p >= 90 ? " err" : p >= 75 ? " warn" : "";
    let html = "";
    for (const grpKey of GROUP_KEYS) {
      const sub = filtered.filter((n) => n.group === grpKey);
      if (!sub.length) continue;
      const on = sub.filter((n) => n.status === "online").length;
      html += '<div class="m-sec-lbl"><span>' + esc(i18n.t("reg." + grpKey)) + "</span><span>" + esc(i18n.t("hero.onlineTag", { on, total: sub.length })) + "</span></div>";
      html += '<div class="m-list">';
      for (const n of sub) {
        const isOff = n.status !== "online";
        const isAnom = Boolean((n.forecast && n.forecast.anomaly) || (n.ml_anomaly && n.ml_anomaly.flagged));
        const dot = (isOff || isAnom) ? "#df6547" : n.color;
        const cpu = n.cpu_num !== null ? Math.min(100, Math.max(0, n.cpu_num)) : 0;
        const mem = n.mem_num !== null ? Math.min(100, Math.max(0, n.mem_num)) : 0;
        const dsk = n.disk_num !== null ? Math.min(100, Math.max(0, n.disk_num)) : 0;
        const spec = shortArch(n.inventory);
        let rttTxt = "--", rttCls = " off";
        if (!isOff) {
          if (n.hub) { rttTxt = "HUB"; rttCls = " hub"; }
          else if (n.rtt_ms !== null) {
            rttTxt = Math.round(n.rtt_ms) + "ms";
            rttCls = isAnom ? " anom" : (n.rtt_ms >= 210 ? " high" : "");
          }
        }
        const logTxt = n.log_status === "ok" ? (n.log_events > 0 ? n.log_events + "ev" : i18n.t("log.badgeOk")) : (n.log_status === "quiet" ? i18n.t("log.badgeQuiet") : i18n.t("log.badgeOff"));
        const logCls = n.log_status === "ok" ? " ok" : (n.log_status === "quiet" ? " stale" : " off");
        html +=
          '<div class="m-row" data-node="' + esc(n.name) + '">' +
            '<span class="m-dot" style="background:' + esc(dot) + '"></span>' +
            '<div class="m-row-id"><div class="m-row-name">' + esc(n.name) + '</div><div class="m-row-sub">' + esc(i18n.city(n.city).replace(" · HUB", "")) + (spec ? " · " + esc(spec) : "") + "</div></div>" +
            '<div class="m-row-bars">' +
              '<div class="m-mini-bar"><span>CPU</span><div class="m-bar-t"><div class="m-bar-f' + lvl(cpu) + '" style="width:' + cpu + '%"></div></div><span>' + Math.round(cpu) + "%</span></div>" +
              '<div class="m-mini-bar"><span>MEM</span><div class="m-bar-t"><div class="m-bar-f mem' + lvl(mem) + '" style="width:' + mem + '%"></div></div><span>' + Math.round(mem) + "%</span></div>" +
              '<div class="m-mini-bar"><span>DSK</span><div class="m-bar-t"><div class="m-bar-f dsk' + lvl(dsk) + '" style="width:' + dsk + '%"></div></div><span>' + Math.round(dsk) + "%</span></div>" +
            "</div>" +
            '<div class="m-row-right"><div class="m-row-rtt' + rttCls + '">' + esc(rttTxt) + '</div><div class="m-row-log' + logCls + '">' + esc(logTxt) + "</div></div>" +
            '<div class="m-row-chev">›</div>' +
          "</div>";
      }
      html += "</div>";
    }
    listWrap.innerHTML = html;
    listWrap.querySelectorAll(".m-row").forEach((el) => {
      el.addEventListener("click", () => onInspectNode(el.dataset.node));
    });
  }

  window.ModoMobileHome = { render: renderHome };
})();
