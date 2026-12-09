/* MODO Screen 3 (NODES) Deep Host Diagnostics & Reusable Interactive SVG Chart */
(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    if (parent) parent.appendChild(el);
    return el;
  }

  function fmtBytes(b) {
    if (b === null || b === undefined || !Number.isFinite(b)) return "--";
    if (b >= 1073741824) return (b / 1073741824).toFixed(1) + " GB";
    if (b >= 1048576) return (b / 1048576).toFixed(0) + " MB";
    return Math.round(b / 1024) + " KB";
  }

  function fmtRate(bps) {
    return window.ModoChart ? window.ModoChart.compactRate(bps || 0) : Math.round(bps || 0) + "B";
  }

  function fmtClock(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function fmtBoot(iso) {
    if (!iso) return "--";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    const pad = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function ensureHoverBox(parent) {
    let box = parent.querySelector(".mini-hover-box");
    if (!box) {
      box = document.createElement("div");
      box.className = "mini-hover-box";
      parent.appendChild(box);
    }
    box.classList.remove("show");
    return box;
  }

  function drawMultiLine(svg, seriesList, opts) {
    if (!svg || !svg.parentElement) return;
    const parent = svg.parentElement;
    const hoverBox = ensureHoverBox(parent);
    const rect = parent.getBoundingClientRect();
    const W = Math.max(240, Math.round(rect.width || 420));
    const H = Math.max(110, Math.round(rect.height || 170));
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.innerHTML = "";
    svg.onmousemove = null;
    svg.onmouseleave = null;

    const pad = { l: 48, r: 10, t: 10, b: 22 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const allPts = [];
    for (const s of seriesList) {
      for (const p of s.points) {
        if (p.v !== null && p.v !== undefined && Number.isFinite(p.v)) allPts.push(p);
      }
    }
    if (allPts.length === 0) {
      svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", fill: "#768a86", "font-family": "var(--mono)", "font-size": 12.5 }, svg).textContent = "Awaiting samples...";
      return;
    }

    const minTs = Math.min(...allPts.map((p) => p.ts));
    const maxTs = Math.max(...allPts.map((p) => p.ts));
    const spanTs = Math.max(1, maxTs - minTs);
    let maxVal = opts.fixedMax || Math.max(...allPts.map((p) => p.v));
    if (!opts.fixedMax) maxVal = maxVal <= 0 ? 1 : maxVal * 1.15;

    const xOf = (ts) => pad.l + ((ts - minTs) / spanTs) * cw;
    const yOf = (v) => pad.t + ch - (Math.max(0, Math.min(maxVal, v)) / maxVal) * ch;

    for (let i = 0; i <= 3; i++) {
      const val = (maxVal * i) / 3;
      const y = yOf(val);
      svgEl("line", { x1: pad.l, y1: y.toFixed(1), x2: W - pad.r, y2: y.toFixed(1), stroke: "rgba(242,237,226,0.08)", "stroke-width": 0.7 }, svg);
      svgEl("text", { x: pad.l - 5, y: (y + 3.5).toFixed(1), "text-anchor": "end", fill: "#768a86", "font-family": "var(--mono)", "font-size": 11 }, svg).textContent = opts.fmtY ? opts.fmtY(val) : Math.round(val);
    }

    const tickCount = Math.min(5, Math.max(2, Math.floor(cw / 95)));
    for (let i = 0; i < tickCount; i++) {
      const ts = minTs + (spanTs * i) / (tickCount - 1);
      const x = xOf(ts);
      svgEl("text", {
        x: x.toFixed(1), y: H - 5,
        "text-anchor": i === 0 ? "start" : (i === tickCount - 1 ? "end" : "middle"),
        fill: "#768a86", "font-family": "var(--mono)", "font-size": 11
      }, svg).textContent = opts.fmtX ? opts.fmtX(ts) : fmtClock(ts);
    }

    const rendered = [];
    for (const s of seriesList) {
      const pts = s.points.filter((p) => p.v !== null && p.v !== undefined && Number.isFinite(p.v));
      if (pts.length === 0) continue;
      if (s.fill && pts.length > 1) {
        const areaD = pts.map((p, i) => (i === 0 ? "M" : "L") + xOf(p.ts).toFixed(1) + "," + yOf(p.v).toFixed(1)).join(" ") +
          " L" + xOf(pts[pts.length - 1].ts).toFixed(1) + "," + (pad.t + ch) +
          " L" + xOf(pts[0].ts).toFixed(1) + "," + (pad.t + ch) + " Z";
        svgEl("path", { d: areaD, fill: s.color, "fill-opacity": s.fillOpacity || 0.12, stroke: "none" }, svg);
      }
      if (pts.length === 1) {
        svgEl("circle", { cx: xOf(pts[0].ts).toFixed(1), cy: yOf(pts[0].v).toFixed(1), r: 2.5, fill: s.color }, svg);
      } else {
        const d = pts.map((p, i) => (i === 0 ? "M" : "L") + xOf(p.ts).toFixed(1) + "," + yOf(p.v).toFixed(1)).join(" ");
        const attrs = { d, fill: "none", stroke: s.color, "stroke-width": s.width || 1.45, "stroke-linejoin": "round", "stroke-linecap": "round" };
        if (s.dash) attrs["stroke-dasharray"] = s.dash;
        svgEl("path", attrs, svg);
      }
      const dot = svgEl("circle", { r: 2.8, fill: s.color, stroke: "#0c1517", "stroke-width": 1, visibility: "hidden", "pointer-events": "none" }, svg);
      rendered.push({ label: s.label || "", color: s.color, pts, dot });
    }

    const guide = svgEl("line", {
      x1: pad.l, y1: pad.t, x2: pad.l, y2: pad.t + ch,
      stroke: "rgba(238,191,112,0.5)", "stroke-width": 0.85, "stroke-dasharray": "2 2",
      visibility: "hidden", "pointer-events": "none"
    }, svg);

    const fmtVal = opts.fmtHover || opts.fmtY || ((v) => v.toFixed(1));
    const fmtTipTs = opts.fmtTipX || opts.fmtX || fmtClock;

    const updateAtClientX = (clientX) => {
      const box = svg.getBoundingClientRect();
      const relX = ((clientX - box.left) / Math.max(1, box.width)) * W;
      if (relX < pad.l || relX > W - pad.r) {
        guide.setAttribute("visibility", "hidden");
        hoverBox.classList.remove("show");
        for (const r of rendered) r.dot.setAttribute("visibility", "hidden");
        return;
      }
      const targetTs = minTs + ((relX - pad.l) / cw) * spanTs;
      let snapTs = targetTs;
      let bestDist = Infinity;
      const hits = [];
      for (const r of rendered) {
        let best = null, bd = Infinity;
        for (const p of r.pts) {
          const d = Math.abs(p.ts - targetTs);
          if (d < bd) { bd = d; best = p; }
        }
        if (best && bd <= spanTs * 0.15) {
          if (bd < bestDist) { bestDist = bd; snapTs = best.ts; }
          r.dot.setAttribute("cx", xOf(best.ts).toFixed(1));
          r.dot.setAttribute("cy", yOf(best.v).toFixed(1));
          r.dot.setAttribute("visibility", "visible");
          hits.push({ label: r.label, v: best.v });
        } else {
          r.dot.setAttribute("visibility", "hidden");
        }
      }
      const gx = xOf(snapTs);
      guide.setAttribute("x1", gx.toFixed(1));
      guide.setAttribute("x2", gx.toFixed(1));
      guide.setAttribute("visibility", "visible");
      if (hits.length > 0) {
        const shown = hits.slice(0, 4).map((h) => (h.label ? h.label + " " : "") + fmtVal(h.v));
        if (hits.length > 4) shown.push("+" + (hits.length - 4));
        hoverBox.textContent = fmtTipTs(snapTs) + " · " + shown.join(" · ");
        hoverBox.classList.add("show");
      } else {
        hoverBox.classList.remove("show");
      }
    };

    const clearHover = () => {
      guide.setAttribute("visibility", "hidden");
      hoverBox.classList.remove("show");
      for (const r of rendered) r.dot.setAttribute("visibility", "hidden");
    };

    svg.onmousemove = (e) => updateAtClientX(e.clientX);
    svg.onmouseleave = clearHover;
    svg.ontouchstart = (e) => { if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
    svg.ontouchmove = (e) => { if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
    svg.ontouchend = clearHover;
  }

  function shortArch(arch) {
    if (!arch) return "";
    if (arch.indexOf("aarch64") >= 0 || arch.indexOf("arm") >= 0) return "ARM";
    if (arch.indexOf("64") >= 0) return "X64";
    return arch.slice(0, 4).toUpperCase();
  }

  function renderNodesScreen(state, onPickNode) {
    const rail = document.getElementById("node-rail");
    const banner = document.getElementById("host-banner");
    if (!rail || !banner || !state.latestStatus) return;

    const nodes = state.latestStatus.nodes || [];
    if (nodes.length === 0) return;

    let activeName = state.detailNode || state.selectedNode;
    if (!activeName || !nodes.some((n) => n.name === activeName)) {
      activeName = nodes[0].name;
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
            '<div class="rail-sub">' + esc(inv.os_name || n.city) + "</div></div>" +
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
      ? "<span>UNITS <b>N/A</b></span>"
      : (node.failed_units > 0
          ? '<span class="warn">FAILED UNITS ' + node.failed_units + "</span>"
          : '<span class="ok">UNITS OK</span>');
    const anomHtml = (node.ml_anomaly && node.ml_anomaly.flagged)
      ? '<span class="warn">ANOMALY: ' + esc(node.ml_anomaly.summary || "DRIFT") + "</span>" : "";

    banner.innerHTML =
      '<div class="host-id"><span class="host-title">' + esc(node.name) + " · " + esc(node.city) + "</span>" +
      '<span class="host-os">' + esc(inv.os_name || "Linux/BSD") + (inv.kernel ? " · " + esc(inv.kernel) : "") + "</span></div>" +
      '<div class="host-specs">' +
        "<span>ARCH <b>" + esc(inv.arch || "--") + "</b></span>" +
        "<span>CORES <b>" + (cores || "--") + "</b></span>" +
        "<span>RAM <b>" + esc(fmtBytes(node.mem_total_bytes)) + "</b></span>" +
        "<span>DISK <b>" + (node.disk_total_gb ? node.disk_total_gb.toFixed(1) + " GB" : "--") + "</b></span>" +
        "<span>UP <b>" + esc(node.uptime) + "</b></span>" +
        "<span>BOOT <b>" + esc(fmtBoot(inv.boot_at)) + "</b></span>" +
        unitHtml + anomHtml +
      "</div>";

    const samples = state.historySamples || [];
    const ptsOf = (fn) => samples.map((s) => ({ ts: s.ts, v: s.nodes && s.nodes[node.name] ? fn(s.nodes[node.name]) : null }));
    const fmtTipX = state.activeRange === "7d"
      ? (ts) => { const d = new Date(ts); return (d.getMonth() + 1) + "/" + d.getDate() + " " + fmtClock(ts); }
      : fmtClock;

    document.getElementById("diag-cpu-meta").innerHTML =
      'CPU <b class="c-cel">' + (node.cpu_num !== null ? node.cpu_num.toFixed(1) + "%" : "--") + "</b>" +
      ' · IOW <b class="c-bra">' + (node.cpu_iowait !== null ? node.cpu_iowait.toFixed(1) + "%" : "--") + "</b>" +
      ' · STL <b class="c-ver">' + (node.cpu_steal !== null ? node.cpu_steal.toFixed(1) + "%" : "--") + "</b>" +
      " · LD <b>" + (node.load1 !== null ? node.load1.toFixed(2) : "--") + "/" +
      (node.load5 !== null ? node.load5.toFixed(2) : "--") + "/" +
      (node.load15 !== null ? node.load15.toFixed(2) : "--") + "</b> (" + normLoad + ")";
    drawMultiLine(document.getElementById("diag-cpu-svg"), [
      { label: "CPU", color: "#5db8a8", fill: true, points: ptsOf((b) => b.cpu) },
      { label: "IOW", color: "#eebf70", width: 1.2, points: ptsOf((b) => b.iow) },
      { label: "STL", color: "#df6547", width: 1.2, points: ptsOf((b) => b.stl) }
    ], { fixedMax: 100, fmtY: (v) => Math.round(v) + "%", fmtHover: (v) => v.toFixed(1) + "%", fmtTipX });

    const memUsed = (node.mem_total_bytes && node.mem_avail_bytes !== null) ? fmtBytes(node.mem_total_bytes - node.mem_avail_bytes) : "--";
    const mf = (node.metric_forecasts && node.metric_forecasts.mem) || null;
    const memFcPts = [];
    if (mf && Array.isArray(mf.horizon) && mf.horizon.length > 0 && samples.length > 0) {
      memFcPts.push({ ts: samples[samples.length - 1].ts, v: node.mem_num });
      for (const h of mf.horizon) memFcPts.push({ ts: h.ts, v: h.v });
    }
    document.getElementById("diag-mem-meta").innerHTML =
      'MEM <b class="c-cel">' + (node.mem_num !== null ? node.mem_num.toFixed(1) + "%" : "--") + "</b> (" + esc(memUsed) + ")" +
      ' · SWAP <b class="c-bra">' + (node.swap_pct !== null ? node.swap_pct.toFixed(1) + "%" : "N/A") + "</b>" +
      (mf && mf.predicted !== null ? ' · +6H <b class="c-bra">' + mf.predicted.toFixed(1) + "%</b>" : "");
    drawMultiLine(document.getElementById("diag-mem-svg"), [
      { label: "MEM", color: "#4da884", fill: true, points: ptsOf((b) => b.mem) },
      { label: "SWP", color: "#eebf70", width: 1.2, points: ptsOf((b) => b.swp) },
      { label: "EST", color: "#eebf70", width: 1.3, dash: "4 3", points: memFcPts }
    ], { fixedMax: 100, fmtY: (v) => Math.round(v) + "%", fmtHover: (v) => v.toFixed(1) + "%", fmtTipX });

    document.getElementById("diag-disk-meta").innerHTML =
      "ROOT <b>" + (node.disk_num !== null ? node.disk_num.toFixed(1) + "%" : "--") + "</b>" +
      (node.disk_used_gb !== null && node.disk_total_gb !== null ? " (" + node.disk_used_gb.toFixed(1) + "/" + node.disk_total_gb.toFixed(1) + " GB)" : "") +
      ' · R <b class="c-cel">' + esc(fmtRate(node.disk_read_bps)) + '</b> · W <b class="c-bra">' + esc(fmtRate(node.disk_write_bps)) + "</b>";
    drawMultiLine(document.getElementById("diag-disk-svg"), [
      { label: "R", color: "#5db8a8", fill: true, points: ptsOf((b) => b.dr) },
      { label: "W", color: "#eebf70", width: 1.3, points: ptsOf((b) => b.dw) }
    ], { fmtY: (v) => fmtRate(v), fmtTipX });

    document.getElementById("diag-net-meta").innerHTML =
      'RX <b class="c-cel">' + esc(fmtRate(node.rx_bps)) + '</b> · TX <b class="c-bra">' + esc(fmtRate(node.tx_bps)) + "</b>" +
      " · TCP <b>" + (node.tcp_conns !== null ? node.tcp_conns : "--") + "</b>" +
      ' · ERR <b class="' + ((node.net_err_sec || 0) > 0 ? "c-ver" : "") + '">' + (node.net_err_sec !== null ? node.net_err_sec.toFixed(2) + "/s" : "--") + "</b>" +
      " · RTT <b>" + (node.hub ? "HUB" : (node.rtt_ms !== null ? Math.round(node.rtt_ms) + "ms" : "--")) + "</b>";
    drawMultiLine(document.getElementById("diag-net-svg"), [
      { label: "RX", color: "#5db8a8", fill: true, points: ptsOf((b) => b.rx) },
      { label: "TX", color: "#eebf70", width: 1.3, points: ptsOf((b) => b.tx) }
    ], { fmtY: (v) => fmtRate(v), fmtTipX });
  }

  window.ModoMiniChart = { drawMultiLine, fmtRate, fmtBytes, esc };
  window.ModoNodes = { render: renderNodesScreen };
})();
