/* MODO Mobile Tabs 2–4: NODES Diagnostics, NETWORK Jitter & SLA 30-Day Blocks */
(function () {
  const REGION_KEYS = ["CN", "SG", "JP", "US"];

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  }

  function rttStats(samples, name) {
    const vals = [];
    for (const s of samples) {
      const b = s.nodes && s.nodes[name];
      if (b && b.rtt !== null && b.rtt !== undefined && b.rtt > 0) vals.push(b.rtt);
    }
    if (!vals.length) return null;
    vals.sort((a, b) => a - b);
    const min = vals[0], max = vals[vals.length - 1];
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const p95 = percentile(vals, 95);
    return { min, avg, p95, max, jitter: Math.max(0, p95 - min) };
  }

  function renderLive(state, onSelectLane, onInspectNode) {
    if (!state.latestStatus) return;
    const esc = window.ModoMiniChart.esc;
    const i18n = window.ModoI18n;
    const titles = { rtt: i18n.t("live.lanesRtt"), cpu: i18n.t("live.lanesCpu"), mem: i18n.t("live.lanesMem"), net: i18n.t("live.lanesNet") };
    const titleEl = document.getElementById("m-live-title");
    const subEl = document.getElementById("m-live-sub");
    if (titleEl) titleEl.textContent = titles[state.activeMetric] || i18n.t("live.lanesRtt");
    if (subEl) {
      const eng = i18n.t(state.latestStatus.forecast_engine === "heatwave-ml" ? "live.fcHeatwave" : "live.fcBaseline");
      subEl.textContent = i18n.t("range." + state.activeRange) + (state.activeMetric === "cpu" ? "" : " · " + eng);
    }
    window.ModoChart.drawChart(state, onSelectLane);
    const pickEl = document.getElementById("m-live-pick");
    const nodes = state.latestStatus.nodes || [];
    const picked = state.selectedNode ? nodes.find((n) => n.name === state.selectedNode) : null;
    if (picked && pickEl) {
      const rttTxt = picked.hub ? "HUB" : (picked.rtt_ms !== null ? Math.round(picked.rtt_ms) + "ms" : "--");
      pickEl.innerHTML =
        '<div><div style="font-size:13.5px;font-weight:600;color:var(--brass-bright)">' + esc(picked.name) + ' <span style="font-size:11px;color:var(--muted);font-weight:400">' + esc(i18n.city(picked.city)) + "</span></div>" +
        '<div style="font-size:11px;color:var(--sub);margin-top:2px">RTT ' + esc(rttTxt) + " · CPU " + (picked.cpu_num !== null ? picked.cpu_num.toFixed(0) + "%" : "--") + " · MEM " + (picked.mem_num !== null ? picked.mem_num.toFixed(0) + "%" : "--") + "</div></div>" +
        '<button class="m-pick-btn" id="m-live-go" type="button">' + esc(i18n.t("map.inspectShort")) + "</button>";
      pickEl.classList.add("show");
      document.getElementById("m-live-go").addEventListener("click", () => onInspectNode(picked.name));
    } else if (pickEl) {
      pickEl.classList.remove("show");
    }
  }

  function renderNodes(state, onPickNode) {
    if (!state.latestStatus) return;
    const mc = window.ModoMiniChart;
    const esc = mc.esc;
    const i18n = window.ModoI18n;
    const nodes = state.latestStatus.nodes || [];
    if (!nodes.length) return;

    let active = state.detailNode;
    if (!active || !nodes.some((n) => n.name === active)) {
      const preferred = nodes.find((n) => n.name === "JPA");
      active = preferred ? preferred.name : nodes[0].name;
      state.detailNode = active;
    }

    const chips = document.getElementById("m-node-chips");
    chips.innerHTML = nodes.map((n) => {
      const dot = n.status !== "online" ? "#df6547" : n.color;
      return '<button class="m-chip' + (n.name === active ? " active" : "") + '" data-node="' + esc(n.name) + '" type="button"><span class="m-dot" style="background:' + esc(dot) + '"></span>' + esc(n.name) + "</button>";
    }).join("");
    chips.querySelectorAll(".m-chip").forEach((el) => {
      el.addEventListener("click", () => onPickNode(el.dataset.node));
    });
    const actChip = chips.querySelector(".m-chip.active");
    if (actChip && actChip.scrollIntoView) actChip.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });

    const n = nodes.find((x) => x.name === active) || nodes[0];
    const inv = n.inventory || {};
    const memUsed = (n.mem_total_bytes && n.mem_avail_bytes !== null) ? mc.fmtBytes(n.mem_total_bytes - n.mem_avail_bytes) : "--";
    const rttTxt = n.hub ? "HUB" : (n.rtt_ms !== null ? Math.round(n.rtt_ms) + " ms" : "--");

    document.getElementById("m-node-tiles").innerHTML =
      '<div class="m-tile"><div class="m-tile-k">' + esc(i18n.t("nodes.tileCpu")) + '</div><div class="m-tile-v c-cel">' + (n.cpu_num !== null ? n.cpu_num.toFixed(1) + "%" : "--") + '</div><div class="m-tile-s">IOW ' + (n.cpu_iowait !== null ? n.cpu_iowait.toFixed(1) + "%" : "--") + " · STL " + (n.cpu_steal !== null ? n.cpu_steal.toFixed(1) + "%" : "--") + "</div></div>" +
      '<div class="m-tile"><div class="m-tile-k">' + esc(i18n.t("nodes.tileMem")) + '</div><div class="m-tile-v" style="color:var(--forest)">' + (n.mem_num !== null ? n.mem_num.toFixed(1) + "%" : "--") + '</div><div class="m-tile-s">' + esc(memUsed) + " · Swap " + (n.swap_pct !== null ? n.swap_pct.toFixed(0) + "%" : "N/A") + "</div></div>" +
      '<div class="m-tile"><div class="m-tile-k">' + esc(i18n.t("nodes.tileDisk")) + '</div><div class="m-tile-v">' + (n.disk_num !== null ? n.disk_num.toFixed(1) + "%" : "--") + '</div><div class="m-tile-s">' + (n.disk_used_gb !== null && n.disk_total_gb !== null ? n.disk_used_gb.toFixed(1) + " / " + n.disk_total_gb.toFixed(1) + " GB" : "--") + "</div></div>" +
      '<div class="m-tile"><div class="m-tile-k">' + esc(i18n.t("nodes.tileLink")) + '</div><div class="m-tile-v c-bra">' + esc(rttTxt) + '</div><div class="m-tile-s">TCP ' + (n.tcp_conns !== null ? n.tcp_conns : "--") + " · ERR " + (n.net_err_sec !== null ? n.net_err_sec.toFixed(1) + "/s" : "--") + "</div></div>";

    const samples = state.historySamples || [];
    const nowTs = samples.length ? samples[samples.length - 1].ts : null;
    const pts = (fn) => samples.map((s) => ({ ts: s.ts, v: s.nodes && s.nodes[n.name] ? fn(s.nodes[n.name]) : null }));
    const fmtX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate(); }
      : mc.fmtClock;
    const fmtTipX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate() + " " + mc.fmtClock(ts); }
      : mc.fmtClock;

    const rttCard = document.getElementById("m-rtt-card");
    if (rttCard) {
      if (n.hub) {
        rttCard.style.display = "none";
      } else {
        rttCard.style.display = "";
        const rf = n.forecast || null;
        const rttFc = [];
        if (rf && Array.isArray(rf.horizon) && rf.horizon.length > 0 && samples.length > 0) {
          rttFc.push({ ts: nowTs, v: n.rtt_ms });
          for (const h of rf.horizon) rttFc.push({ ts: h.ts, v: h.ms });
        }
        const rttH6 = rf && Array.isArray(rf.horizon) && rf.horizon.length > 0 ? rf.horizon[rf.horizon.length - 1].ms : (rf ? rf.predicted_ms : null);
        document.getElementById("m-rtt-sub").textContent = rttH6 !== null && rttH6 !== undefined
          ? i18n.t("nodes.nowEst", { now: n.rtt_ms !== null ? Math.round(n.rtt_ms) + "ms" : "--", est: Math.round(rttH6) + "ms" })
          : rttTxt;
        mc.drawMultiLine(document.getElementById("m-rtt-svg"), [
          { label: "RTT", color: "#5db8a8", fill: true, points: pts((b) => b.rtt) },
          { label: "EST", color: "#eebf70", width: 1.35, dash: "4 3", points: rttFc }
        ], { minSpan: 8, fmtY: (v, sp) => (sp < 5 ? v.toFixed(1) : Math.round(v)) + "ms", fmtHover: (v) => Math.round(v) + "ms", fmtX, fmtTipX, nowTs: rttFc.length ? nowTs : null });
      }
    }

    document.getElementById("m-cpu-sub").textContent = "LD " + (n.load1 !== null ? n.load1.toFixed(2) : "--") + " / " + (n.load5 !== null ? n.load5.toFixed(2) : "--") + " / " + (n.load15 !== null ? n.load15.toFixed(2) : "--");
    mc.drawMultiLine(document.getElementById("m-cpu-svg"), [
      { label: "CPU", color: "#5db8a8", fill: true, points: pts((b) => b.cpu) },
      { label: "IOW", color: "#eebf70", width: 1.2, points: pts((b) => b.iow) },
      { label: "STL", color: "#df6547", width: 1.2, points: pts((b) => b.stl) }
    ], { clampMax: 100, minSpan: 2, fmtY: (v, sp) => (sp < 10 ? v.toFixed(1) : Math.round(v)) + "%", fmtHover: (v) => v.toFixed(1) + "%", fmtX, fmtTipX });

    const mf = (n.metric_forecasts && n.metric_forecasts.mem) || null;
    const fcPts = [];
    if (mf && Array.isArray(mf.horizon) && mf.horizon.length > 0 && samples.length > 0) {
      fcPts.push({ ts: nowTs, v: n.mem_num });
      for (const h of mf.horizon) fcPts.push({ ts: h.ts, v: h.v });
    }
    const memH6 = mf && Array.isArray(mf.horizon) && mf.horizon.length > 0 ? mf.horizon[mf.horizon.length - 1].v : (mf ? mf.predicted : null);
    document.getElementById("m-mem-sub").textContent = memH6 !== null && memH6 !== undefined ? i18n.t("nodes.estPrefix") + " " + memH6.toFixed(1) + "%" : "Swap " + (n.swap_pct !== null ? n.swap_pct.toFixed(1) + "%" : "N/A");
    mc.drawMultiLine(document.getElementById("m-mem-svg"), [
      { label: "MEM", color: "#4da884", fill: true, points: pts((b) => b.mem) },
      { label: "SWP", color: "#eebf70", width: 1.2, points: pts((b) => b.swp) },
      { label: "EST", color: "#eebf70", width: 1.3, dash: "4 3", points: fcPts }
    ], { clampMax: 100, minSpan: 3, fmtY: (v, sp) => (sp < 10 ? v.toFixed(1) : Math.round(v)) + "%", fmtHover: (v) => v.toFixed(1) + "%", fmtX, fmtTipX, nowTs: fcPts.length ? nowTs : null });

    document.getElementById("m-dsk-sub").textContent = "R " + mc.fmtRate(n.disk_read_bps) + " · W " + mc.fmtRate(n.disk_write_bps);
    mc.drawMultiLine(document.getElementById("m-dsk-svg"), [
      { label: "R", color: "#5db8a8", fill: true, points: pts((b) => b.dr) },
      { label: "W", color: "#eebf70", width: 1.3, points: pts((b) => b.dw) }
    ], { minSpan: 1024, fmtY: (v) => mc.fmtRate(v), fmtX, fmtTipX });

    const nf = (n.metric_forecasts && n.metric_forecasts.net) || null;
    const netH6 = nf && Array.isArray(nf.horizon) && nf.horizon.length > 0 ? nf.horizon[nf.horizon.length - 1].v : (nf ? nf.predicted : null);
    document.getElementById("m-net-sub").textContent = "↓ " + mc.fmtRate(n.rx_bps) + " · ↑ " + mc.fmtRate(n.tx_bps) + (netH6 !== null && netH6 !== undefined ? " · " + i18n.t("nodes.totalEst") + " " + mc.fmtRate(netH6) : "");
    mc.drawMultiLine(document.getElementById("m-net-svg"), [
      { label: "RX", color: "#5db8a8", fill: true, points: pts((b) => b.rx) },
      { label: "TX", color: "#eebf70", width: 1.3, points: pts((b) => b.tx) }
    ], { minSpan: 1024, fmtY: (v) => mc.fmtRate(v), fmtX, fmtTipX });

    document.getElementById("m-inv-sub").textContent = i18n.city(n.city);
    const logVal = n.log_status === "ok"
      ? (n.log_events > 0 ? i18n.t("log.ok") + " · " + n.log_events + " ev / 30s" : i18n.t("log.ok"))
      : (n.log_status === "quiet" ? i18n.t("log.quiet") : i18n.t("log.offline"));
    const kv = [
      [i18n.t("nodes.invOs"), inv.os_name || "--"],
      [i18n.t("nodes.invKernel"), inv.kernel || "--"],
      [i18n.t("nodes.invArch"), (inv.arch || "--") + (inv.cpu_cores ? " · " + i18n.t("nodes.invCores", { count: inv.cpu_cores }) : "")],
      [i18n.t("nodes.invMem"), mc.fmtBytes(n.mem_total_bytes)],
      [i18n.t("nodes.invDisk"), n.disk_total_gb ? n.disk_total_gb.toFixed(1) + " GB" : "--"],
      [i18n.t("nodes.invUptime"), n.uptime],
      [i18n.t("nodes.invBoot"), mc.fmtBoot(inv.boot_at)],
      [i18n.t("nodes.invLogs"), logVal],
      [i18n.t("nodes.invUnits"), n.failed_units === null ? "N/A" : (n.failed_units === 0 ? i18n.t("nodes.unitsHealthy") : i18n.t("nodes.unitsFailedMob", { count: n.failed_units }))],
      [i18n.t("nodes.invAnom"), n.ml_anomaly && n.ml_anomaly.flagged ? (n.ml_anomaly.summary || i18n.t("nodes.anomFlagged")) : i18n.t("nodes.anomNormal")]
    ];
    document.getElementById("m-inv-kv").innerHTML = kv.map(([k, v]) =>
      '<div class="m-kv"><span class="m-kv-k">' + esc(k) + '</span><span class="m-kv-v">' + esc(v) + "</span></div>"
    ).join("");
  }

  function renderNetwork(state, onInspectNode) {
    if (!state.latestStatus) return;
    const mc = window.ModoMiniChart;
    const esc = mc.esc;
    const i18n = window.ModoI18n;
    const nodes = state.latestStatus.nodes || [];
    const samples = state.historySamples || [];

    const statsBy = {};
    for (const n of nodes) if (!n.hub) statsBy[n.name] = rttStats(samples, n.name);

    document.getElementById("m-reg-cards").innerHTML = REGION_KEYS.map((regKey) => {
      const sub = nodes.filter((n) => n.group === regKey);
      const sts = sub.map((n) => statsBy[n.name]).filter(Boolean);
      const avg = sts.length ? Math.round(sts.reduce((a, x) => a + x.avg, 0) / sts.length) : null;
      const jit = sts.length ? Math.round(sts.reduce((a, x) => a + x.jitter, 0) / sts.length) : null;
      const tcp = sub.reduce((a, n) => a + (n.tcp_conns || 0), 0);
      return (
        '<div class="m-tile"><div class="m-tile-k">' + regKey + " · " + esc(i18n.t("net.nodesCnt", { count: sub.length })) + "</div>" +
        '<div class="m-tile-v c-cel">' + (avg !== null ? avg + " ms" : "HUB") + "</div>" +
        '<div class="m-tile-s">' + (jit !== null ? esc(i18n.t("net.jitterLbl")) + " ±" + jit + "ms · " : "") + "TCP " + tcp + "</div></div>"
      );
    }).join("");

    const rows = nodes.filter((n) => !n.hub).map((n) => ({ n, st: statsBy[n.name] }))
      .sort((a, b) => (b.st ? b.st.jitter : -1) - (a.st ? a.st.jitter : -1));
    const maxS = Math.max(250, ...rows.map((r) => (r.st ? r.st.max : 0)));
    const jitWrap = document.getElementById("m-jit-list");
    jitWrap.innerHTML = rows.map(({ n, st }) => {
      if (!st) return "";
      const pMin = Math.min(100, (st.min / maxS) * 100);
      const pAvg = Math.min(100, (st.avg / maxS) * 100);
      const pP95 = Math.min(100, (st.p95 / maxS) * 100);
      const pMax = Math.min(100, (st.max / maxS) * 100);
      const cls = st.jitter >= 40 ? " bad" : (st.jitter >= 15 ? " warn" : "");
      return (
        '<div class="m-jit-item" data-node="' + esc(n.name) + '">' +
          '<div class="m-jit-top"><span style="font-size:14px;font-weight:600">' + esc(n.name) + ' <span style="font-size:11px;color:var(--muted);font-weight:400">' + esc(n.group) + "</span></span>" +
          '<span class="m-jit-badge' + cls + '">±' + Math.round(st.jitter) + " ms</span></div>" +
          '<div class="m-jit-bar"><div class="m-jit-wh" style="left:' + pMin.toFixed(1) + "%;width:" + Math.max(0.5, pMax - pMin).toFixed(1) + '%"></div>' +
          '<div class="m-jit-co' + cls + '" style="left:' + pMin.toFixed(1) + "%;width:" + Math.max(1, pP95 - pMin).toFixed(1) + '%"></div>' +
          '<div class="m-jit-avg" style="left:' + pAvg.toFixed(1) + '%"></div><div class="m-jit-p95" style="left:' + pP95.toFixed(1) + '%"></div></div>' +
          '<div class="m-jit-foot"><span>Min ' + Math.round(st.min) + "ms</span><span>Avg " + Math.round(st.avg) + "ms · P95 " + Math.round(st.p95) + "ms</span><span>Max " + Math.round(st.max) + "ms</span></div>" +
        "</div>"
      );
    }).join("");
    jitWrap.querySelectorAll(".m-jit-item").forEach((el) => {
      el.addEventListener("click", () => onInspectNode(el.dataset.node));
    });

    const fmtX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate(); }
      : mc.fmtClock;
    const fmtTipX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate() + " " + mc.fmtClock(ts); }
      : mc.fmtClock;

    const rxPts = [], txPts = [], tcpPts = [], errPts = [];
    for (const s of samples) {
      let rx = 0, tx = 0, tcp = 0, err = 0, ht = false, he = false;
      for (const b of Object.values(s.nodes || {})) {
        rx += b.rx || 0; tx += b.tx || 0;
        if (b.tcp !== null && b.tcp !== undefined) { tcp += b.tcp; ht = true; }
        if (b.err !== null && b.err !== undefined) { err += b.err; he = true; }
      }
      rxPts.push({ ts: s.ts, v: rx }); txPts.push({ ts: s.ts, v: tx });
      if (ht) tcpPts.push({ ts: s.ts, v: tcp });
      if (he) errPts.push({ ts: s.ts, v: err });
    }
    const sumRx = nodes.reduce((a, n) => a + (n.rx_bps || 0), 0);
    const sumTx = nodes.reduce((a, n) => a + (n.tx_bps || 0), 0);
    document.getElementById("m-bw-sub").textContent = "↓ " + mc.fmtRate(sumRx) + " · ↑ " + mc.fmtRate(sumTx);
    mc.drawMultiLine(document.getElementById("m-bw-svg"), [
      { label: "RX", color: "#5db8a8", fill: true, points: rxPts },
      { label: "TX", color: "#eebf70", width: 1.4, points: txPts }
    ], { minSpan: 1024, fmtY: (v) => mc.fmtRate(v), fmtX, fmtTipX });

    const curTcp = nodes.reduce((a, n) => a + (n.tcp_conns || 0), 0);
    const curErr = nodes.reduce((a, n) => a + (n.net_err_sec || 0), 0);
    document.getElementById("m-tcp-sub").textContent = "TCP " + curTcp + " · ERR " + curErr.toFixed(2) + "/s";
    if (state.tcpMode === "err") {
      mc.drawMultiLine(document.getElementById("m-tcp-svg"), [{ label: "ERR", color: "#df6547", fill: true, points: errPts }], { minSpan: 0.2, fmtY: (v) => v.toFixed(2), fmtHover: (v) => v.toFixed(2) + "/s", fmtX, fmtTipX });
    } else {
      mc.drawMultiLine(document.getElementById("m-tcp-svg"), [{ label: "TCP", color: "#5db8a8", fill: true, points: tcpPts }], { minSpan: 6, fmtY: (v) => Math.round(v), fmtHover: (v) => Math.round(v) + " " + i18n.t("net.conn"), fmtX, fmtTipX });
    }
  }

  function renderSla(state, data) {
    if (!data) return;
    const mc = window.ModoMiniChart;
    const esc = mc.esc;
    const i18n = window.ModoI18n;
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    const sel = document.getElementById("m-sla-sel");
    if (sel && sel.options.length !== nodes.length + 1) {
      sel.innerHTML = '<option value="ALL">' + esc(i18n.t("hist.allNodesCount", { count: nodes.length })) + "</option>" +
        nodes.map((n) => '<option value="' + esc(n.name) + '">' + esc(n.name + " · " + i18n.city(n.city)) + "</option>").join("");
    }
    if (sel) sel.value = state.slaNode;

    const names = nodes.length ? nodes.map((n) => n.name) : Object.keys(data.sla || {}).sort();
    const slaMap = data.sla || {};
    const a30 = names.map((nm) => slaMap[nm] && slaMap[nm].sla_30d).filter((v) => v !== null && v !== undefined);
    const a90 = names.map((nm) => slaMap[nm] && slaMap[nm].sla_90d).filter((v) => v !== null && v !== undefined);
    const avg30 = a30.length ? (a30.reduce((a, b) => a + b, 0) / a30.length).toFixed(2) + "%" : "--";
    const avg90 = a90.length ? (a90.reduce((a, b) => a + b, 0) / a90.length).toFixed(2) + "%" : "--";

    document.getElementById("m-sla-hero").innerHTML =
      '<div class="hero-kpis" style="grid-template-columns:repeat(2,minmax(0,1fr))">' +
        '<div class="hero-kpi"><div class="hero-kpi-k">' + esc(i18n.t("hist.fleet30")) + '</div><div class="hero-kpi-v c-cel">' + avg30 + "</div></div>" +
        '<div class="hero-kpi"><div class="hero-kpi-k">' + esc(i18n.t("hist.fleet90")) + '</div><div class="hero-kpi-v c-cel">' + avg90 + "</div></div>" +
      "</div>";

    const colorMap = {};
    for (const n of nodes) colorMap[n.name] = n.color;
    const target = state.slaNode === "ALL" ? names : [state.slaNode];
    const key = state.slaMetric === "disk" ? "dsk" : state.slaMetric;
    const isPct = state.slaMetric !== "rtt";
    const lines = target.map((nm) => ({
      label: nm,
      color: colorMap[nm] || "#5db8a8",
      width: target.length === 1 ? 1.8 : 1.15,
      fill: target.length === 1,
      points: (data.series || []).map((b) => ({ ts: b.ts, v: b.nodes && b.nodes[nm] ? b.nodes[nm][key] : null }))
    }));
    if (target.length === 1 && state.slaMetric === "rtt") {
      lines.push({
        label: data.peak_label || "P95",
        color: "#eebf70",
        width: 1.25,
        dash: "4 3",
        points: (data.series || []).map((b) => ({ ts: b.ts, v: b.nodes && b.nodes[target[0]] ? b.nodes[target[0]].rtt_peak : null }))
      });
    }
    const isHubOnly = target.length === 1 && nodes.some((n) => n.name === target[0] && n.hub);
    document.getElementById("m-long-sub").textContent = (state.slaNode === "ALL" ? i18n.t("live.nodesLabel", { count: target.length }) : state.slaNode) + " · " + state.slaMetric.toUpperCase() + " · " + i18n.t("range." + state.slaRange);
    mc.drawMultiLine(document.getElementById("m-long-svg"), lines, {
      clampMax: isPct ? 100 : null,
      minSpan: isPct ? 2 : 10,
      emptyText: isHubOnly && state.slaMetric === "rtt" ? i18n.t("hist.hubNoRtt") : null,
      fmtY: (v, sp) => isPct ? (sp < 10 ? v.toFixed(1) : Math.round(v)) + "%" : (sp < 5 ? v.toFixed(1) : Math.round(v)) + "ms",
      fmtHover: (v) => isPct ? v.toFixed(1) + "%" : Math.round(v) + "ms",
      fmtX: (ts) => {
        const d = new Date(ts);
        return state.slaRange === "30d" ? (d.getMonth() + 1) + "/" + d.getDate() : (d.getUTCMonth() + 1) + "/" + d.getUTCDate();
      },
      fmtTipX: (ts) => {
        const d = new Date(ts);
        if (state.slaRange === "30d") {
          const pad = (x) => String(x).padStart(2, "0");
          return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
        }
        return d.toISOString().slice(0, 10);
      }
    });

    // Full 90-day horizontally scrollable availability blocks (auto-scrolled to latest)
    const axis90 = data.days_axis || [];
    const list = document.getElementById("m-sla-list");
    const tip = document.getElementById("m-sla-tip");
    list.innerHTML = names.map((nm) => {
      const info = slaMap[nm] || { sla_90d: null, days: {} };
      const pct = info.sla_90d;
      const pctCls = pct === null ? "" : (pct >= 99.5 ? "c-cel" : (pct >= 95 ? "c-bra" : "c-ver"));
      const cells = axis90.map((d) => {
        const c = info.days[d];
        const cls = !c ? "" : (c.r * 100 >= 99.5 ? " ok" : (c.r * 100 >= 95 ? " warn" : " bad"));
        return '<div class="m-sla-c' + cls + '" data-n="' + esc(nm) + '" data-d="' + d + '"></div>';
      }).join("");
      return (
        '<div class="m-sla-item"><div class="m-sla-top"><span style="font-size:13.5px;font-weight:600">' + esc(nm) + '</span>' +
        '<span class="' + pctCls + '" style="font-size:13px;font-weight:600">90D ' + (pct !== null ? pct.toFixed(2) + "%" : "--") + "</span></div>" +
        '<div class="m-sla-scroll"><div class="m-sla-cells">' + cells + "</div></div></div>"
      );
    }).join("");
    list.querySelectorAll(".m-sla-scroll").forEach((el) => { el.scrollLeft = el.scrollWidth; });
    list.onclick = (e) => {
      const cell = e.target && e.target.closest ? e.target.closest(".m-sla-c") : null;
      if (!cell || !tip) return;
      const nm = cell.dataset.n, d = cell.dataset.d;
      const c = slaMap[nm] && slaMap[nm].days[d];
      tip.textContent = !c
        ? d + " · " + nm + " · " + i18n.t("hist.noData")
        : d + " · " + nm + " · UP " + (c.r * 100).toFixed(2) + "%" +
          (c.rtt !== null ? " · RTT " + Math.round(c.rtt) + "ms" : "") +
          (c.cpu !== null ? " · CPU " + c.cpu.toFixed(1) + "%" : "") +
          (c.dsk !== null ? " · DSK " + c.dsk.toFixed(1) + "%" : "");
    };
  }

  window.ModoMobileViews = { renderLive, renderNodes, renderNetwork, renderSla };
})();
