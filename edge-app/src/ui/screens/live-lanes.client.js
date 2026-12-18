/* Per-VM Horizontal Lanes SVG Chart (Y = VM Nodes, X = Time + 6h Forecast) */
(function () {
  const GROUP_ORDER = { CN: 0, SG: 1, JP: 2, US: 3, OTHER: 4 };

  function fmtRate(bps) {
    const u = ["B/s", "KB/s", "MB/s", "GB/s"];
    let v = Math.max(0, bps || 0);
    let i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + " " + u[i];
  }

  function compactRate(bps) {
    return fmtRate(bps).replace(" KB/s", "K").replace(" MB/s", "M").replace(" GB/s", "G").replace(" B/s", "B");
  }

  function fmtTime(ms, is7d) {
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    if (is7d) return (d.getMonth() + 1) + "/" + d.getDate() + " " + hh + "h";
    return hh + ":" + mm;
  }

  function getMetricHorizon(state, nodeName, metric) {
    if (metric === "cpu") return [];
    const mf = state.metricForecasts && state.metricForecasts[nodeName] && state.metricForecasts[nodeName][metric];
    if (mf && Array.isArray(mf.horizon) && mf.horizon.length > 0) return mf.horizon;
    if (metric === "rtt") {
      const f = state.forecastMap && state.forecastMap[nodeName];
      if (f && Array.isArray(f.horizon) && f.horizon.length > 0) {
        return f.horizon.map((pt) => ({ h: pt.h, ts: pt.ts, v: pt.ms }));
      }
    }
    return [];
  }

  function drawChart(state, onSelectNode) {
    const svgEl = window.ModoMap.svgEl;
    const stage = document.getElementById("chart-stage");
    const svg = document.getElementById("trend-svg");
    const hoverBox = document.getElementById("chart-hover");
    svg.innerHTML = "";
    svg.onmousemove = null;
    svg.onmouseleave = null;
    hoverBox.classList.remove("show");

    const W = Math.max(300, Math.floor(stage.clientWidth || 480));
    const H = Math.max(220, Math.floor(stage.clientHeight || 620));
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);

    const samples = state.historySamples || [];
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    if (samples.length < 2 || nodes.length === 0) {
      const t = svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", fill: "#768a86", "font-family": "var(--mono)", "font-size": 13 });
      t.textContent = window.ModoI18n.t("live.loading");
      svg.appendChild(t);
      return;
    }

    const focus = state.selectedNode;
    const metric = state.activeMetric;
    const isRtt = metric === "rtt";
    const isNet = metric === "net";
    const is7d = state.activeRange === "7d";
    const supportsForecast = metric !== "cpu";
    const fmtVal = (v) => {
      if (v === null || v === undefined || !Number.isFinite(v)) return "--";
      if (isNet) return compactRate(v);
      if (isRtt) return Math.round(v) + "ms";
      return (v < 10 ? v.toFixed(1) : Math.round(v)) + "%";
    };

    const visibleNodes = nodes
      .filter((n) => {
        if (isRtt && n.hub) return false;
        if (state.activeRegion !== "all" && n.group !== state.activeRegion && focus !== n.name) return false;
        return true;
      })
      .sort((a, b) => {
        const ga = GROUP_ORDER[a.group] ?? 9;
        const gb = GROUP_ORDER[b.group] ?? 9;
        return (ga - gb) || a.name.localeCompare(b.name);
      });

    if (visibleNodes.length === 0) return;

    const padL = 52, padR = 48, padT = 16, padB = 22;
    const plotW = Math.max(80, W - padL - padR);
    const plotH = Math.max(80, H - padT - padB);
    const hasForecast = supportsForecast && visibleNodes.some((n) => getMetricHorizon(state, n.name, metric).length > 0);
    const histW = hasForecast ? plotW * 0.74 : plotW;
    const fcW = hasForecast ? plotW - histW : 0;
    const nowX = padL + histW;
    const nPts = samples.length;
    const toHistX = (i) => padL + (i / (nPts - 1)) * histW;
    const toFcX = (h) => nowX + (h / 6) * fcW;

    // Subtle vertical time gridlines shared across all VM lanes
    const histTicks = histW > 260 ? 4 : 3;
    for (let i = 0; i < histTicks; i++) {
      const idx = Math.round((i / (histTicks - 1)) * (nPts - 1));
      const x = toHistX(idx);
      svg.appendChild(svgEl("line", {
        x1: x, y1: padT, x2: x, y2: padT + plotH,
        stroke: "rgba(242, 237, 226, 0.055)", "stroke-width": 0.8
      }));
      const t = svgEl("text", {
        x, y: H - 5, "text-anchor": i === 0 ? "start" : (i === histTicks - 1 && !hasForecast ? "end" : "middle"),
        fill: "#768a86", "font-family": "var(--mono)", "font-size": 10.5
      });
      t.textContent = fmtTime(samples[idx].ts, is7d);
      svg.appendChild(t);
    }

    if (hasForecast) {
      svg.appendChild(svgEl("rect", {
        x: nowX, y: padT, width: fcW, height: plotH,
        fill: "rgba(207, 163, 87, 0.045)"
      }));
      svg.appendChild(svgEl("line", {
        x1: nowX, y1: padT, x2: nowX, y2: padT + plotH,
        stroke: "rgba(238, 191, 112, 0.52)", "stroke-width": 1, "stroke-dasharray": "3 3"
      }));
      const nowLbl = svgEl("text", {
        x: nowX + 4, y: padT - 4, fill: "#eebf70",
        "font-family": "var(--mono)", "font-size": 9.5, "letter-spacing": "0.06em"
      });
      nowLbl.textContent = window.ModoI18n.t("live.nowTo6h");
      svg.appendChild(nowLbl);
      for (const h of [3, 6]) {
        const t = svgEl("text", {
          x: toFcX(h), y: H - 5, "text-anchor": h === 6 ? "end" : "middle",
          fill: "#cfa357", "font-family": "var(--mono)", "font-size": 10.5
        });
        t.textContent = "+" + h + "h";
        svg.appendChild(t);
      }
    }

    const rowH = plotH / visibleNodes.length;
    const lanePadY = Math.max(4, Math.min(9, rowH * 0.16));
    const lanes = [];

    visibleNodes.forEach((n, rowIdx) => {
      const yTop = padT + rowIdx * rowH;
      const yBot = yTop + rowH;
      const yMid = (yTop + yBot) / 2;
      const innerTop = yTop + lanePadY;
      const innerBot = yBot - lanePadY;
      const innerH = Math.max(8, innerBot - innerTop);

      const vals = samples.map((s) => {
        const rec = s.nodes && s.nodes[n.name];
        if (!rec) return null;
        if (isNet) return (rec.rx || 0) + (rec.tx || 0);
        if (isRtt) return typeof rec.rtt === "number" && rec.rtt > 0 ? rec.rtt : null;
        const v = metric === "cpu" ? rec.cpu : rec.mem;
        return typeof v === "number" ? v : null;
      });

      let fcPts = null;
      if (hasForecast) {
        const hor = getMetricHorizon(state, n.name, metric);
        if (hor.length > 0) {
          let lastReal = isRtt ? n.rtt_ms : (isNet ? (n.rx_bps + n.tx_bps) : n.mem_num);
          if (lastReal === null || lastReal === undefined || (isRtt && lastReal <= 0)) {
            for (let i = vals.length - 1; i >= 0; i--) {
              if (vals[i] !== null) { lastReal = vals[i]; break; }
            }
          }
          const anchor = (lastReal !== null && lastReal !== undefined && (!isRtt || lastReal > 0)) ? lastReal : hor[0].v;
          fcPts = [{ h: 0, ts: samples[samples.length - 1].ts, v: anchor }].concat(hor);
        }
      }

      // Per-VM lane vertical scaling with sensible minimum span so flat series don't amplify noise
      let lo = Infinity, hi = -Infinity;
      for (const v of vals) if (v !== null) { if (v < lo) lo = v; if (v > hi) hi = v; }
      if (fcPts) for (const pt of fcPts) { if (pt.v < lo) lo = pt.v; if (pt.v > hi) hi = pt.v; }
      if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
      const minSpan = isNet ? 1024 : (isRtt ? 12 : 4);
      if (hi - lo < minSpan) {
        const center = (hi + lo) / 2;
        lo = Math.max(0, center - minSpan / 2);
        hi = lo + minSpan;
      } else {
        const pad = (hi - lo) * 0.12;
        lo = Math.max(0, lo - pad);
        hi = hi + pad;
      }
      if (!isNet && !isRtt && hi > 100) hi = 100;
      const toLaneY = (v) => innerBot - Math.min(1, Math.max(0, (v - lo) / (hi - lo))) * innerH;

      const isFocused = focus === n.name;
      const isDimmed = Boolean(focus && !isFocused);
      const isOff = n.status !== "online";
      const isAnom = Boolean((n.forecast && n.forecast.anomaly) || (n.ml_anomaly && n.ml_anomaly.flagged));
      const col = (isOff || isAnom) ? "#df6547" : (n.color || "#5db8a8");

      const grp = svgEl("g", { opacity: isDimmed ? 0.24 : 1 });

      // Highlighted row backdrop + subtle divider
      if (isFocused) {
        grp.appendChild(svgEl("rect", {
          x: 0, y: yTop, width: W, height: rowH,
          fill: "rgba(238, 191, 112, 0.08)"
        }));
      }
      grp.appendChild(svgEl("line", {
        x1: 0, y1: yBot, x2: W, y2: yBot,
        stroke: "rgba(242, 237, 226, 0.075)", "stroke-width": 0.75
      }));

      // Left Y-axis VM label (dot + node name)
      grp.appendChild(svgEl("circle", { cx: 8, cy: yMid, r: isFocused ? 3.4 : 2.8, fill: col }));
      const nameLbl = svgEl("text", {
        x: 16, y: yMid + 3.8, fill: isFocused ? "#eebf70" : (isOff || isAnom ? "#df6547" : "#f2ede2"),
        "font-family": "var(--mono)", "font-size": 11, "font-weight": isFocused ? 700 : 600
      });
      nameLbl.textContent = n.name;
      grp.appendChild(nameLbl);

      // Historical curve + light area fill inside this VM's lane
      let d = "";
      let area = "";
      let segStartX = null;
      let lastX = null;
      for (let i = 0; i < nPts; i++) {
        if (vals[i] === null) {
          if (segStartX !== null && lastX !== null) {
            area += " L" + lastX.toFixed(1) + "," + innerBot.toFixed(1) + " L" + segStartX.toFixed(1) + "," + innerBot.toFixed(1) + " Z";
          }
          segStartX = null;
          continue;
        }
        const x = toHistX(i);
        const y = toLaneY(vals[i]);
        if (segStartX === null) {
          d += (d ? " M" : "M") + x.toFixed(1) + "," + y.toFixed(1);
          area += (area ? " M" : "M") + x.toFixed(1) + "," + y.toFixed(1);
          segStartX = x;
        } else {
          d += " L" + x.toFixed(1) + "," + y.toFixed(1);
          area += " L" + x.toFixed(1) + "," + y.toFixed(1);
        }
        lastX = x;
      }
      if (segStartX !== null && lastX !== null) {
        area += " L" + lastX.toFixed(1) + "," + innerBot.toFixed(1) + " L" + segStartX.toFixed(1) + "," + innerBot.toFixed(1) + " Z";
      }

      if (area) {
        grp.appendChild(svgEl("path", { d: area, fill: col, opacity: isFocused ? 0.16 : 0.08 }));
      }
      if (d) {
        grp.appendChild(svgEl("path", {
          d, fill: "none", stroke: col,
          "stroke-width": isFocused ? 2.0 : 1.35,
          "stroke-linejoin": "round"
        }));
      }

      // Dashed +6h forecast curve inside this VM's lane
      if (hasForecast && fcPts) {
        const fd = fcPts.map((pt, idx) => (idx === 0 ? "M" : "L") + toFcX(pt.h).toFixed(1) + "," + toLaneY(pt.v).toFixed(1)).join(" ");
        grp.appendChild(svgEl("path", {
          d: fd, fill: "none", stroke: col,
          "stroke-width": isFocused ? 1.9 : 1.2,
          "stroke-dasharray": "4 3",
          opacity: isFocused ? 0.96 : 0.78
        }));
      }

      // Right-edge live value label (updates dynamically during crosshair hover)
      let currentVal = isRtt ? n.rtt_ms : (isNet ? (n.rx_bps + n.tx_bps) : (metric === "cpu" ? n.cpu_num : n.mem_num));
      const baseText = isOff ? "OFF" : fmtVal(currentVal);
      const valLbl = svgEl("text", {
        x: W - 4, y: yMid + 3.6, "text-anchor": "end",
        fill: isFocused ? "#eebf70" : (isAnom ? "#df6547" : "#b7c2be"),
        "font-family": "var(--mono)", "font-size": 10.5
      });
      valLbl.textContent = baseText;
      grp.appendChild(valLbl);

      const dot = svgEl("circle", { r: 3.1, fill: col, stroke: "#0c1517", "stroke-width": 1.1, visibility: "hidden" });
      grp.appendChild(dot);

      // Clickable hit area for left label + entire lane
      const hitRow = svgEl("rect", { x: 0, y: yTop, width: W, height: rowH, fill: "transparent", class: "lane-hit" });
      hitRow.addEventListener("click", () => { if (onSelectNode) onSelectNode(n.name); });
      grp.appendChild(hitRow);

      svg.appendChild(grp);
      lanes.push({ name: n.name, vals, fcPts, toLaneY, valLbl, baseText, dot });
    });

    // Shared vertical time crosshair across all VM lanes
    const guide = svgEl("line", {
      x1: padL, y1: padT, x2: padL, y2: padT + plotH,
      stroke: "rgba(238, 191, 112, 0.55)", "stroke-width": 0.9, "stroke-dasharray": "2 2",
      visibility: "hidden", "pointer-events": "none"
    });
    svg.appendChild(guide);

    const updateAtClientX = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / Math.max(1, rect.width)) * W;
      if (relX < padL || relX > padL + plotW) {
        guide.setAttribute("visibility", "hidden");
        hoverBox.classList.remove("show");
        for (const ln of lanes) { ln.dot.setAttribute("visibility", "hidden"); ln.valLbl.textContent = ln.baseText; }
        return;
      }

      if (hasForecast && relX > nowX) {
        const h = Math.max(1, Math.min(6, Math.round(((relX - nowX) / fcW) * 6)));
        const x = toFcX(h);
        guide.setAttribute("x1", String(x));
        guide.setAttribute("x2", String(x));
        guide.setAttribute("visibility", "visible");
        hoverBox.textContent = window.ModoI18n.t("live.forecastHover", { h });
        hoverBox.classList.add("show");
        for (const ln of lanes) {
          if (ln.fcPts && ln.fcPts[h]) {
            ln.dot.setAttribute("cx", String(x));
            ln.dot.setAttribute("cy", String(ln.toLaneY(ln.fcPts[h].v)));
            ln.dot.setAttribute("visibility", "visible");
            ln.valLbl.textContent = "~" + fmtVal(ln.fcPts[h].v);
          } else {
            ln.dot.setAttribute("visibility", "hidden");
            ln.valLbl.textContent = "--";
          }
        }
        return;
      }

      const frac = Math.min(1, Math.max(0, (relX - padL) / histW));
      const idx = Math.round(frac * (nPts - 1));
      const x = toHistX(idx);
      guide.setAttribute("x1", String(x));
      guide.setAttribute("x2", String(x));
      guide.setAttribute("visibility", "visible");
      hoverBox.textContent = fmtTime(samples[idx].ts, is7d);
      hoverBox.classList.add("show");
      for (const ln of lanes) {
        const v = ln.vals[idx];
        if (v !== null && v !== undefined) {
          ln.dot.setAttribute("cx", String(x));
          ln.dot.setAttribute("cy", String(ln.toLaneY(v)));
          ln.dot.setAttribute("visibility", "visible");
          ln.valLbl.textContent = fmtVal(v);
        } else {
          ln.dot.setAttribute("visibility", "hidden");
          ln.valLbl.textContent = "--";
        }
      }
    };

    let touchTimer = null;
    const clearHover = () => {
      if (touchTimer) { clearTimeout(touchTimer); touchTimer = null; }
      guide.setAttribute("visibility", "hidden");
      hoverBox.classList.remove("show");
      for (const ln of lanes) { ln.dot.setAttribute("visibility", "hidden"); ln.valLbl.textContent = ln.baseText; }
    };

    svg.onmousemove = (e) => updateAtClientX(e.clientX);
    svg.onmouseleave = clearHover;
    svg.ontouchstart = (e) => { if (touchTimer) clearTimeout(touchTimer); if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
    svg.ontouchmove = (e) => { if (touchTimer) clearTimeout(touchTimer); if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
    svg.ontouchend = () => { if (touchTimer) clearTimeout(touchTimer); touchTimer = setTimeout(clearHover, 3500); };
  }

  window.ModoChart = { drawChart, fmtRate, compactRate };
})();
