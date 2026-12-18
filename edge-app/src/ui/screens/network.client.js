/* MODO Screen 4 (NETWORK) Regional Summary, Latency Jitter Range, RX/TX & TCP/ERR Trends */
(function () {
  const REGION_KEYS = ["CN", "SG", "JP", "US"];

  let tcpMode = "tcp";

  function esc(s) { return window.ModoMiniChart.esc(s); }
  function fmtRate(v) { return window.ModoMiniChart.fmtRate(v); }

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
  }

  function computeRttStats(samples, nodeName) {
    const vals = [];
    for (const s of samples) {
      const b = s.nodes && s.nodes[nodeName];
      if (b && b.rtt !== null && b.rtt !== undefined && b.rtt > 0) vals.push(b.rtt);
    }
    if (!vals.length) return null;
    vals.sort((a, b) => a - b);
    const min = vals[0];
    const max = vals[vals.length - 1];
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const p95 = percentile(vals, 95);
    return { min, avg, p95, max, jitter: Math.max(0, p95 - min), count: vals.length };
  }

  function renderNetworkScreen(state, onInspectNode) {
    if (!state.latestStatus) return;
    const i18n = window.ModoI18n;
    const nodes = state.latestStatus.nodes || [];
    const samples = state.historySamples || [];
    const regEl = document.getElementById("net-reg-strip");
    const jitEl = document.getElementById("net-jitter-list");
    if (!regEl || !jitEl) return;

    // 1. Top Strip: Regional Group Comparison Cards (CN / SG / JP / US)
    const statsByNode = {};
    for (const n of nodes) {
      if (!n.hub) statsByNode[n.name] = computeRttStats(samples, n.name);
    }

    regEl.innerHTML = REGION_KEYS.map((regKey) => {
      const sub = nodes.filter((n) => n.group === regKey);
      const on = sub.filter((n) => n.status === "online").length;
      const rttStats = sub.map((n) => statsByNode[n.name]).filter(Boolean);
      const regAvg = rttStats.length ? Math.round(rttStats.reduce((a, x) => a + x.avg, 0) / rttStats.length) : null;
      const regP95 = rttStats.length ? Math.round(Math.max(...rttStats.map((x) => x.p95))) : null;
      const regJit = rttStats.length ? Math.round(rttStats.reduce((a, x) => a + x.jitter, 0) / rttStats.length) : null;
      const rx = sub.reduce((a, n) => a + (n.rx_bps || 0), 0);
      const tx = sub.reduce((a, n) => a + (n.tx_bps || 0), 0);
      const tcp = sub.reduce((a, n) => a + (n.tcp_conns || 0), 0);
      const err = sub.reduce((a, n) => a + (n.net_err_sec || 0), 0);
      return (
        '<div class="reg-card">' +
          '<div class="reg-card-top"><span class="reg-card-title">' + regKey + " · " + esc(i18n.t("reg." + regKey)) + '</span><span class="reg-card-cnt">' + on + "/" + sub.length + " " + esc(i18n.t("net.on")) + "</span></div>" +
          '<div class="reg-card-main">' +
            '<span class="reg-rtt">' + (regAvg !== null ? regAvg + "ms" : "HUB") + "</span>" +
            '<span class="reg-jit">' + (regP95 !== null ? "P95 " + regP95 + "ms · ±" + regJit + "ms" : esc(i18n.t("net.localRegion"))) + "</span>" +
          "</div>" +
          '<div class="reg-card-foot">' +
            '<span class="c-cel">↓' + esc(fmtRate(rx)) + '</span>' +
            '<span class="c-bra">↑' + esc(fmtRate(tx)) + "</span>" +
            "<span>TCP <b>" + tcp + "</b></span>" +
            '<span class="' + (err > 0 ? "c-ver" : "") + '">ERR ' + err.toFixed(1) + "/s</span>" +
          "</div>" +
        "</div>"
      );
    }).join("");

    // 2. Left Panel: Latency Stability & Jitter Range (Min — Avg — P95 — Max)
    const rows = nodes
      .filter((n) => !n.hub)
      .map((n) => ({ node: n, st: statsByNode[n.name] }))
      .sort((a, b) => ((b.st ? b.st.jitter : -1) - (a.st ? a.st.jitter : -1)) || ((b.st ? b.st.p95 : -1) - (a.st ? a.st.p95 : -1)));

    const maxScale = Math.max(250, ...rows.map((r) => (r.st ? r.st.max : 0)));
    const jitMeta = document.getElementById("net-jit-meta");
    if (jitMeta) jitMeta.textContent = i18n.t("net.jitterMeta", { range: i18n.t("range." + state.activeRange) });

    let jitHtml = '<div class="jit-head"><span>' + esc(i18n.t("net.colNode")) + "</span><span>" + esc(i18n.t("net.colReg")) + "</span><span>MIN ── AVG ── P95 ── MAX</span><span>AVG / P95</span><span>" + esc(i18n.t("net.colJitter")) + "</span></div>";
    for (const { node, st } of rows) {
      if (!st) {
        jitHtml +=
          '<div class="jit-row" data-node="' + esc(node.name) + '">' +
            '<span class="jit-nm">' + esc(node.name) + "</span>" +
            '<span class="jit-reg">' + esc(node.group) + "</span>" +
            '<div class="jit-track"></div><span class="jit-num">--</span><span class="jit-val">--</span>' +
          "</div>";
        continue;
      }
      const pMin = Math.min(100, (st.min / maxScale) * 100);
      const pAvg = Math.min(100, (st.avg / maxScale) * 100);
      const pP95 = Math.min(100, (st.p95 / maxScale) * 100);
      const pMax = Math.min(100, (st.max / maxScale) * 100);
      const jitCls = st.jitter >= 40 ? " bad" : (st.jitter >= 15 ? " warn" : "");
      jitHtml +=
        '<div class="jit-row" data-node="' + esc(node.name) + '" title="Min ' + Math.round(st.min) + "ms · Avg " + Math.round(st.avg) + "ms · P95 " + Math.round(st.p95) + "ms · Max " + Math.round(st.max) + 'ms">' +
          '<span class="jit-nm">' + esc(node.name) + "</span>" +
          '<span class="jit-reg">' + esc(node.group) + "</span>" +
          '<div class="jit-track">' +
            '<div class="jit-whisker" style="left:' + pMin.toFixed(1) + "%;width:" + Math.max(0.5, pMax - pMin).toFixed(1) + '%"></div>' +
            '<div class="jit-core' + jitCls + '" style="left:' + pMin.toFixed(1) + "%;width:" + Math.max(1, pP95 - pMin).toFixed(1) + '%"></div>' +
            '<div class="jit-dot" style="left:' + pAvg.toFixed(1) + '%"></div>' +
            '<div class="jit-p95" style="left:' + pP95.toFixed(1) + '%"></div>' +
          "</div>" +
          '<span class="jit-num">' + Math.round(st.avg) + " / <b>" + Math.round(st.p95) + "</b>ms</span>" +
          '<span class="jit-val' + jitCls + '">±' + Math.round(st.jitter) + "ms</span>" +
        "</div>";
    }
    jitEl.innerHTML = jitHtml;
    jitEl.querySelectorAll(".jit-row").forEach((el) => {
      el.addEventListener("click", () => onInspectNode(el.dataset.node));
    });

    const fmtX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate(); }
      : null;
    const fmtTipX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate() + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
      : null;

    // 3. Right Top: Aggregate RX vs TX Bandwidth Split
    const sumRx = nodes.reduce((a, n) => a + (n.rx_bps || 0), 0);
    const sumTx = nodes.reduce((a, n) => a + (n.tx_bps || 0), 0);
    const rxPts = [], txPts = [];
    for (const s of samples) {
      let rx = 0, tx = 0;
      for (const b of Object.values(s.nodes || {})) { rx += b.rx || 0; tx += b.tx || 0; }
      rxPts.push({ ts: s.ts, v: rx });
      txPts.push({ ts: s.ts, v: tx });
    }
    document.getElementById("net-bw-meta").innerHTML =
      '<span class="c-cel">↓ RX ' + esc(fmtRate(sumRx)) + '</span> · <span class="c-bra">↑ TX ' + esc(fmtRate(sumTx)) + "</span>";
    window.ModoMiniChart.drawMultiLine(document.getElementById("net-bw-svg"), [
      { label: "RX", color: "#5db8a8", fill: true, points: rxPts },
      { label: "TX", color: "#eebf70", width: 1.4, points: txPts }
    ], { minSpan: 1024, fmtY: (v) => fmtRate(v), fmtX, fmtTipX });

    // 4. Right Bottom: TCP Connections & NIC Error/Drop Trend
    const tcpPts = [], errPts = [];
    let errBuckets = 0, peakTcp = 0;
    for (const s of samples) {
      let tcpSum = 0, hasTcp = false, errSum = 0, hasErr = false;
      for (const b of Object.values(s.nodes || {})) {
        if (b.tcp !== null && b.tcp !== undefined) { tcpSum += b.tcp; hasTcp = true; }
        if (b.err !== null && b.err !== undefined) { errSum += b.err; hasErr = true; }
      }
      if (hasTcp) { tcpPts.push({ ts: s.ts, v: tcpSum }); if (tcpSum > peakTcp) peakTcp = tcpSum; }
      if (hasErr) { errPts.push({ ts: s.ts, v: errSum }); if (errSum > 0) errBuckets++; }
    }
    const curTcp = nodes.reduce((a, n) => a + (n.tcp_conns || 0), 0);
    const curErr = nodes.reduce((a, n) => a + (n.net_err_sec || 0), 0);
    const topTcp = nodes.slice().sort((a, b) => (b.tcp_conns || 0) - (a.tcp_conns || 0))[0];
    document.getElementById("net-tcp-meta").innerHTML =
      "TCP <b>" + curTcp + "</b> (" + esc(i18n.t("net.peak")) + " " + Math.round(peakTcp) + (topTcp ? ", " + esc(i18n.t("net.top")) + " " + esc(topTcp.name) + " " + (topTcp.tcp_conns || 0) : "") + ")" +
      ' · ERR <b class="' + (curErr > 0 || errBuckets > 0 ? "c-ver" : "c-cel") + '">' + curErr.toFixed(2) + "/s</b> (" + errBuckets + " ev)";

    if (tcpMode === "err") {
      window.ModoMiniChart.drawMultiLine(document.getElementById("net-tcp-svg"), [
        { label: "ERR/S", color: "#df6547", fill: true, points: errPts }
      ], { minSpan: 0.2, fmtY: (v) => v.toFixed(2), fmtHover: (v) => v.toFixed(2) + "/s", fmtX, fmtTipX });
    } else {
      window.ModoMiniChart.drawMultiLine(document.getElementById("net-tcp-svg"), [
        { label: "TCP", color: "#5db8a8", fill: true, points: tcpPts }
      ], { minSpan: 6, fmtY: (v) => Math.round(v), fmtHover: (v) => Math.round(v) + " " + i18n.t("net.conn"), fmtX, fmtTipX });
    }
  }

  function initControls(getState, onInspectNode) {
    document.querySelectorAll(".ntbtn").forEach((btn) => {
      btn.addEventListener("click", () => {
        tcpMode = btn.dataset.ntmode;
        document.querySelectorAll(".ntbtn").forEach((b) => b.classList.toggle("active", b === btn));
        renderNetworkScreen(getState(), onInspectNode);
      });
    });
  }

  window.ModoNetwork = { render: renderNetworkScreen, initControls };
})();
