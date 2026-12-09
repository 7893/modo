/* MODO Screen 4 (NETWORK) Cross-Region RTT, RX/TX Split & Connection Quality */
(function () {
  function esc(s) {
    return window.ModoMiniChart.esc(s);
  }

  function fmtRate(v) {
    return window.ModoMiniChart.fmtRate(v);
  }

  function renderNetworkScreen(state, onInspectNode) {
    if (!state.latestStatus) return;
    const nodes = state.latestStatus.nodes || [];
    const kpiEl = document.getElementById("net-kpi");
    const rttListEl = document.getElementById("net-rtt-list");
    const tblBody = document.getElementById("net-table-body");
    if (!kpiEl || !rttListEl || !tblBody) return;

    const rttNodes = nodes.filter((n) => !n.hub && n.rtt_ms !== null && n.rtt_ms > 0);
    const avgRtt = rttNodes.length ? Math.round(rttNodes.reduce((a, n) => a + n.rtt_ms, 0) / rttNodes.length) : null;
    const worst = rttNodes.reduce((m, n) => (!m || n.rtt_ms > m.rtt_ms ? n : m), null);
    const sumRx = nodes.reduce((a, n) => a + (n.rx_bps || 0), 0);
    const sumTx = nodes.reduce((a, n) => a + (n.tx_bps || 0), 0);
    const sumTcp = nodes.reduce((a, n) => a + (n.tcp_conns || 0), 0);
    const sumErr = nodes.reduce((a, n) => a + (n.net_err_sec || 0), 0);

    const regAvgs = ["CN", "SG", "JP", "US"].map((g) => {
      const sub = rttNodes.filter((n) => n.group === g);
      if (!sub.length) return null;
      return g + " " + Math.round(sub.reduce((a, x) => a + x.rtt_ms, 0) / sub.length) + "ms";
    }).filter(Boolean).join(" · ");

    kpiEl.innerHTML =
      '<div class="kpi-box"><div class="kpi-k">Fleet Avg RTT</div><div class="kpi-v" style="color:var(--celadon)">' + (avgRtt !== null ? avgRtt + " ms" : "--") + '</div><div class="kpi-sub">' + esc(regAvgs || "to hub") + "</div></div>" +
      '<div class="kpi-box"><div class="kpi-k">Peak Link RTT</div><div class="kpi-v" style="color:var(--brass-bright)">' + (worst ? Math.round(worst.rtt_ms) + " ms" : "--") + '</div><div class="kpi-sub">' + (worst ? esc(worst.name + " · " + worst.city) : "--") + "</div></div>" +
      '<div class="kpi-box"><div class="kpi-k">Aggregate RX ↓</div><div class="kpi-v" style="color:var(--celadon)">' + esc(fmtRate(sumRx)) + '</div><div class="kpi-sub">Inbound across ' + nodes.length + " nodes</div></div>" +
      '<div class="kpi-box"><div class="kpi-k">Aggregate TX ↑</div><div class="kpi-v" style="color:var(--brass-bright)">' + esc(fmtRate(sumTx)) + '</div><div class="kpi-sub">Outbound across ' + nodes.length + " nodes</div></div>" +
      '<div class="kpi-box"><div class="kpi-k">TCP Established</div><div class="kpi-v">' + sumTcp + '</div><div class="kpi-sub">Active fleet sockets</div></div>' +
      '<div class="kpi-box"><div class="kpi-k">NIC Errors / Drops</div><div class="kpi-v" style="color:' + (sumErr > 0 ? "var(--vermilion-bright)" : "var(--celadon)") + '">' + sumErr.toFixed(2) + '/s</div><div class="kpi-sub">' + (sumErr > 0 ? "Check link quality" : "Clean interfaces") + "</div></div>";

    // Left panel: sorted RTT vs +6h forecast bar list
    const sortedRtt = nodes.slice().sort((a, b) => (b.rtt_ms ?? -1) - (a.rtt_ms ?? -1));
    const maxRtt = Math.max(260, ...sortedRtt.map((n) => Math.max(n.rtt_ms || 0, (n.forecast && n.forecast.predicted_ms) || 0)));
    let rttHtml = "";
    for (const n of sortedRtt) {
      const val = n.hub ? 0 : (n.rtt_ms ?? 0);
      const fc = n.forecast && n.forecast.predicted_ms !== null ? n.forecast.predicted_ms : null;
      const isAnom = Boolean(n.forecast && n.forecast.anomaly);
      const pct = Math.min(100, (val / maxRtt) * 100);
      const estPct = fc !== null ? Math.min(100, (fc / maxRtt) * 100) : null;
      const cls = isAnom ? " anom" : (val >= 210 ? " high" : "");
      rttHtml +=
        '<div class="rtt-row" data-node="' + esc(n.name) + '">' +
          '<span style="color:var(--ink);font-weight:600">' + esc(n.name) + "</span>" +
          '<span style="color:var(--muted)">' + esc(n.group) + "</span>" +
          '<div class="rtt-bar-track"><div class="rtt-bar-fill' + cls + '" style="width:' + pct.toFixed(1) + '%"></div>' +
          (estPct !== null && !n.hub ? '<div class="rtt-est-mark" style="left:' + estPct.toFixed(1) + '%" title="+6h est ' + Math.round(fc) + 'ms"></div>' : "") + "</div>" +
          '<span style="text-align:right;color:' + (isAnom ? "var(--vermilion-bright)" : (n.hub ? "var(--brass-bright)" : "var(--celadon)")) + '">' + (n.hub ? "HUB" : (n.rtt_ms !== null ? Math.round(n.rtt_ms) + "ms" : "--")) + "</span>" +
          '<span style="text-align:right;color:var(--muted)">' + (!n.hub && fc !== null ? "est " + Math.round(fc) : "--") + "</span>" +
        "</div>";
    }
    rttListEl.innerHTML = rttHtml;
    rttListEl.querySelectorAll(".rtt-row").forEach((el) => {
      el.addEventListener("click", () => onInspectNode(el.dataset.node));
    });

    // Right top: Aggregate RX vs TX chart over active history window
    const samples = state.historySamples || [];
    const rxPts = [];
    const txPts = [];
    for (const s of samples) {
      let rx = 0, tx = 0;
      for (const b of Object.values(s.nodes || {})) {
        rx += b.rx || 0;
        tx += b.tx || 0;
      }
      rxPts.push({ ts: s.ts, v: rx });
      txPts.push({ ts: s.ts, v: tx });
    }
    document.getElementById("net-bw-meta").innerHTML =
      '<span class="c-cel">↓ RX ' + esc(fmtRate(sumRx)) + '</span> · <span class="c-bra">↑ TX ' + esc(fmtRate(sumTx)) + "</span>";
    const fmtTipX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate() + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
      : null;
    window.ModoMiniChart.drawMultiLine(document.getElementById("net-bw-svg"), [
      { label: "RX", color: "#5db8a8", fill: true, points: rxPts },
      { label: "TX", color: "#eebf70", width: 1.4, points: txPts }
    ], { fmtY: (v) => fmtRate(v), fmtTipX });

    // Right bottom: Per-node interface & connection table
    const byTraffic = nodes.slice().sort((a, b) => (b.rx_bps + b.tx_bps) - (a.rx_bps + a.tx_bps));
    tblBody.innerHTML = byTraffic.map((n) =>
      '<tr data-node="' + esc(n.name) + '">' +
        '<td style="color:var(--ink);font-weight:600">' + esc(n.name) + "</td>" +
        "<td>" + esc(n.group) + "</td>" +
        '<td style="color:var(--celadon)">' + esc(fmtRate(n.rx_bps)) + "</td>" +
        '<td style="color:var(--brass-bright)">' + esc(fmtRate(n.tx_bps)) + "</td>" +
        "<td>" + (n.tcp_conns !== null ? n.tcp_conns : "--") + "</td>" +
        '<td style="color:' + ((n.net_err_sec || 0) > 0 ? "var(--vermilion-bright)" : "var(--muted)") + '">' + (n.net_err_sec !== null ? n.net_err_sec.toFixed(2) : "--") + "</td>" +
        "<td>" + (n.hub ? "HUB" : (n.rtt_ms !== null ? Math.round(n.rtt_ms) + "ms" : "--")) + "</td>" +
      "</tr>"
    ).join("");
    tblBody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => onInspectNode(tr.dataset.node));
    });
  }

  window.ModoNetwork = { render: renderNetworkScreen };
})();
