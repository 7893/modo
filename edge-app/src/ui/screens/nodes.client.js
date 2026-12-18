/* MODO Screen 3 (NODES) Deep Host Diagnostics */
(function () {
  function shortArch(arch) {
    if (!arch) return "";
    if (arch.indexOf("aarch64") >= 0 || arch.indexOf("arm") >= 0) return "ARM";
    if (arch.indexOf("64") >= 0) return "X64";
    return arch.slice(0, 4).toUpperCase();
  }

  function renderNodesScreen(state, onPickNode) {
    const mc = window.ModoMiniChart;
    const esc = mc.esc;
    const i18n = window.ModoI18n;
    const rail = document.getElementById("node-rail");
    const banner = document.getElementById("host-banner");
    if (!rail || !banner || !state.latestStatus) return;

    const nodes = state.latestStatus.nodes || [];
    if (nodes.length === 0) return;

    let activeName = state.detailNode || state.selectedNode;
    if (!activeName || !nodes.some((n) => n.name === activeName)) {
      const preferred = nodes.find((n) => n.name === "JPA");
      activeName = preferred ? preferred.name : nodes[0].name;
      state.detailNode = activeName;
    }

    const groups = ["CN", "SG", "JP", "US", "OTHER"];
    let railHtml = "";
    for (const g of groups) {
      const sub = nodes.filter((n) => n.group === g);
      if (!sub.length) continue;
      railHtml += '<div class="rail-grp">' + g + " · " + sub.length + "</div>";
      for (const n of sub) {
        const inv = n.inventory || {};
        const isAct = n.name === activeName;
        const isAnom = Boolean((n.ml_anomaly && n.ml_anomaly.flagged) || (n.failed_units && n.failed_units > 0));
        const dot = (n.status !== "online" || isAnom) ? "#df6547" : n.color;
        const specTag = (shortArch(inv.arch) + (inv.cpu_cores ? " " + inv.cpu_cores + "C" : "")).trim();
        const badge = (n.failed_units && n.failed_units > 0)
          ? '<span class="rail-badge err">!' + n.failed_units + "</span>"
          : (specTag ? '<span class="rail-badge">' + esc(specTag) + "</span>" : "");
        railHtml +=
          '<div class="rail-item' + (isAct ? " active" : "") + '" data-node="' + esc(n.name) + '">' +
            '<span class="s-swatch" style="background:' + esc(dot) + '"></span>' +
            '<div class="rail-main"><div class="rail-name">' + esc(n.name) + " " + badge + '</div>' +
            '<div class="rail-sub">' + esc(inv.os_name || i18n.city(n.city)) + "</div></div>" +
            '<div class="rail-right"><div>' + (n.cpu_num !== null ? n.cpu_num.toFixed(0) + "%" : "--") + '</div><div style="color:var(--muted)">' + esc(n.uptime) + "</div></div>" +
          "</div>";
      }
    }
    rail.innerHTML = railHtml;
    rail.querySelectorAll(".rail-item").forEach((el) => {
      el.addEventListener("click", () => onPickNode(el.dataset.node));
    });

    const node = nodes.find((n) => n.name === activeName) || nodes[0];
    const inv = node.inventory || {};
    const cores = inv.cpu_cores || null;
    const normLoad = (node.load1 !== null && cores) ? (node.load1 / cores).toFixed(2) + "x" : "--";
    const unitHtml = node.failed_units === null
      ? "<span>" + esc(i18n.t("nodes.unitsNa")) + "</span>"
      : (node.failed_units > 0
          ? '<span class="warn">' + esc(i18n.t("nodes.unitsFailed", { count: node.failed_units })) + "</span>"
          : '<span class="ok">' + esc(i18n.t("nodes.unitsOk")) + "</span>");
    const anomHtml = (node.ml_anomaly && node.ml_anomaly.flagged)
      ? '<span class="warn">' + esc(i18n.t("live.anomaly")) + ": " + esc(node.ml_anomaly.summary || "DRIFT") + "</span>" : "";

    banner.innerHTML =
      '<div class="host-id"><span class="host-title">' + esc(node.name) + " · " + esc(i18n.city(node.city)) + "</span>" +
      '<span class="host-os">' + esc(inv.os_name || "Linux/BSD") + (inv.kernel ? " · " + esc(inv.kernel) : "") + "</span></div>" +
      '<div class="host-specs">' +
        "<span>ARCH <b>" + esc(inv.arch || "--") + "</b></span>" +
        "<span>CORES <b>" + (cores || "--") + "</b></span>" +
        "<span>RAM <b>" + esc(mc.fmtBytes(node.mem_total_bytes)) + "</b></span>" +
        "<span>DISK <b>" + (node.disk_total_gb ? node.disk_total_gb.toFixed(1) + " GB" : "--") + "</b></span>" +
        "<span>UP <b>" + esc(node.uptime) + "</b></span>" +
        "<span>BOOT <b>" + esc(mc.fmtBoot(inv.boot_at)) + "</b></span>" +
        unitHtml + anomHtml +
      "</div>";

    const samples = state.historySamples || [];
    const ptsOf = (fn) => samples.map((s) => ({ ts: s.ts, v: s.nodes && s.nodes[node.name] ? fn(s.nodes[node.name]) : null }));
    const fmtX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate(); }
      : mc.fmtClock;
    const fmtTipX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate() + " " + mc.fmtClock(ts); }
      : mc.fmtClock;
    const nowTs = samples.length ? samples[samples.length - 1].ts : null;

    document.getElementById("diag-cpu-meta").innerHTML =
      'CPU <b class="c-cel">' + (node.cpu_num !== null ? node.cpu_num.toFixed(1) + "%" : "--") + "</b>" +
      ' · IOW <b class="c-bra">' + (node.cpu_iowait !== null ? node.cpu_iowait.toFixed(1) + "%" : "--") + "</b>" +
      ' · STL <b class="c-ver">' + (node.cpu_steal !== null ? node.cpu_steal.toFixed(1) + "%" : "--") + "</b>" +
      " · LD <b>" + (node.load1 !== null ? node.load1.toFixed(2) : "--") + "/" +
      (node.load5 !== null ? node.load5.toFixed(2) : "--") + "/" +
      (node.load15 !== null ? node.load15.toFixed(2) : "--") + "</b> (" + normLoad + ")";
    mc.drawMultiLine(document.getElementById("diag-cpu-svg"), [
      { label: "CPU", color: "#5db8a8", fill: true, points: ptsOf((b) => b.cpu) },
      { label: "IOW", color: "#eebf70", width: 1.2, points: ptsOf((b) => b.iow) },
      { label: "STL", color: "#df6547", width: 1.2, points: ptsOf((b) => b.stl) }
    ], { clampMax: 100, minSpan: 2, fmtY: (v, sp) => (sp < 10 ? v.toFixed(1) : Math.round(v)) + "%", fmtHover: (v) => v.toFixed(1) + "%", fmtX, fmtTipX });

    const memUsed = (node.mem_total_bytes && node.mem_avail_bytes !== null) ? mc.fmtBytes(node.mem_total_bytes - node.mem_avail_bytes) : "--";
    const mf = (node.metric_forecasts && node.metric_forecasts.mem) || null;
    const memFcPts = [];
    if (mf && Array.isArray(mf.horizon) && mf.horizon.length > 0 && samples.length > 0) {
      memFcPts.push({ ts: samples[samples.length - 1].ts, v: node.mem_num });
      for (const h of mf.horizon) memFcPts.push({ ts: h.ts, v: h.v });
    }
    const memH6 = mf && Array.isArray(mf.horizon) && mf.horizon.length > 0 ? mf.horizon[mf.horizon.length - 1].v : (mf ? mf.predicted : null);
    document.getElementById("diag-mem-meta").innerHTML =
      'MEM <b class="c-cel">' + (node.mem_num !== null ? node.mem_num.toFixed(1) + "%" : "--") + "</b> (" + esc(memUsed) + ")" +
      ' · SWAP <b class="c-bra">' + (node.swap_pct !== null ? node.swap_pct.toFixed(1) + "%" : "N/A") + "</b>" +
      (memH6 !== null && memH6 !== undefined ? ' · +6H <b class="c-bra">' + memH6.toFixed(1) + "%</b>" : "");
    mc.drawMultiLine(document.getElementById("diag-mem-svg"), [
      { label: "MEM", color: "#4da884", fill: true, points: ptsOf((b) => b.mem) },
      { label: "SWP", color: "#eebf70", width: 1.2, points: ptsOf((b) => b.swp) },
      { label: "EST", color: "#eebf70", width: 1.3, dash: "4 3", points: memFcPts }
    ], { clampMax: 100, minSpan: 3, nowTs: memFcPts.length ? nowTs : null, fmtY: (v, sp) => (sp < 10 ? v.toFixed(1) : Math.round(v)) + "%", fmtHover: (v) => v.toFixed(1) + "%", fmtX, fmtTipX });

    document.getElementById("diag-disk-meta").innerHTML =
      "ROOT <b>" + (node.disk_num !== null ? node.disk_num.toFixed(1) + "%" : "--") + "</b>" +
      (node.disk_used_gb !== null && node.disk_total_gb !== null ? " (" + node.disk_used_gb.toFixed(1) + "/" + node.disk_total_gb.toFixed(1) + " GB)" : "") +
      ' · R <b class="c-cel">' + esc(mc.fmtRate(node.disk_read_bps)) + '</b> · W <b class="c-bra">' + esc(mc.fmtRate(node.disk_write_bps)) + "</b>";
    mc.drawMultiLine(document.getElementById("diag-disk-svg"), [
      { label: "R", color: "#5db8a8", fill: true, points: ptsOf((b) => b.dr) },
      { label: "W", color: "#eebf70", width: 1.3, points: ptsOf((b) => b.dw) }
    ], { minSpan: 1024, fmtY: (v) => mc.fmtRate(v), fmtX, fmtTipX });

    document.getElementById("diag-net-meta").innerHTML =
      'RX <b class="c-cel">' + esc(mc.fmtRate(node.rx_bps)) + '</b> · TX <b class="c-bra">' + esc(mc.fmtRate(node.tx_bps)) + "</b>" +
      " · TCP <b>" + (node.tcp_conns !== null ? node.tcp_conns : "--") + "</b>" +
      ' · ERR <b class="' + ((node.net_err_sec || 0) > 0 ? "c-ver" : "") + '">' + (node.net_err_sec !== null ? node.net_err_sec.toFixed(2) + "/s" : "--") + "</b>" +
      " · RTT <b>" + (node.hub ? "HUB" : (node.rtt_ms !== null ? Math.round(node.rtt_ms) + "ms" : "--")) + "</b>";
    mc.drawMultiLine(document.getElementById("diag-net-svg"), [
      { label: "RX", color: "#5db8a8", fill: true, points: ptsOf((b) => b.rx) },
      { label: "TX", color: "#eebf70", width: 1.3, points: ptsOf((b) => b.tx) }
    ], { minSpan: 1024, fmtY: (v) => mc.fmtRate(v), fmtX, fmtTipX });
  }

  window.ModoNodes = { render: renderNodesScreen };
})();
