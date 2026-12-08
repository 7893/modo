/* 14-Line Multi-Series SVG Chart with RTT +6h Dashed Forecast Extension */
(function () {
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

  function drawChart(state) {
    const svgEl = window.ModoMap.svgEl;
    const stage = document.getElementById("chart-stage");
    const svg = document.getElementById("trend-svg");
    const hoverBox = document.getElementById("chart-hover");
    svg.innerHTML = "";
    hoverBox.classList.remove("show");

    const W = Math.max(300, Math.floor(stage.clientWidth || 900));
    const H = Math.max(72, Math.floor(stage.clientHeight || 130));
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);

    const padL = 50, padR = 12, padT = 10, padB = 18;
    const plotW = Math.max(60, W - padL - padR);
    const plotH = Math.max(24, H - padT - padB);

    const samples = state.historySamples || [];
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    if (samples.length < 2 || nodes.length === 0) {
      const t = svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", fill: "#768a86", "font-family": "var(--mono)", "font-size": 10.5 });
      t.textContent = "LOADING TELEMETRY HISTORY...";
      svg.appendChild(t);
      return;
    }

    const focus = state.hoveredNode || state.selectedNode;
    const isRtt = state.activeMetric === "rtt";
    const is7d = state.activeRange === "7d";
    const forecastMap = state.forecastMap || {};
    const hasForecast = isRtt && Object.values(forecastMap).some((f) => f && f.horizon && f.horizon.length > 0);

    const histW = hasForecast ? plotW * 0.78 : plotW;
    const fcW = hasForecast ? plotW - histW : 0;
    const nowX = padL + histW;

    const visibleNodes = nodes.filter((n) => {
      if (isRtt && n.hub) return false;
      if (state.activeRegion !== "all" && n.group !== state.activeRegion && focus !== n.name) return false;
      return true;
    });

    const seriesMap = {};
    const fcSeriesMap = {};
    let globalPeak = 0;

    for (const n of visibleNodes) {
      const vals = samples.map((s) => {
        const rec = s.nodes && s.nodes[n.name];
        if (!rec) return null;
        if (state.activeMetric === "net") return (rec.rx || 0) + (rec.tx || 0);
        if (state.activeMetric === "rtt") return typeof rec.rtt === "number" && rec.rtt > 0 ? rec.rtt : null;
        const v = state.activeMetric === "cpu" ? rec.cpu : rec.mem;
        return typeof v === "number" ? v : null;
      });
      seriesMap[n.name] = vals;
      for (const v of vals) if (v !== null && v > globalPeak) globalPeak = v;

      if (hasForecast) {
        const f = forecastMap[n.name];
        const hor = (f && Array.isArray(f.horizon)) ? f.horizon : [];
        if (hor.length > 0) {
          let lastReal = n.rtt_ms;
          if (lastReal === null || lastReal <= 0) {
            for (let i = vals.length - 1; i >= 0; i--) {
              if (vals[i] !== null) { lastReal = vals[i]; break; }
            }
          }
          const anchor = (lastReal && lastReal > 0) ? lastReal : (f.ema_ms || hor[0].ms);
          fcSeriesMap[n.name] = [{ h: 0, ts: samples[samples.length - 1].ts, ms: anchor }].concat(hor);
          for (const pt of fcSeriesMap[n.name]) if (pt.ms > globalPeak) globalPeak = pt.ms;
        }
      }
    }

    let maxY = 1;
    if (state.activeMetric === "net") {
      maxY = Math.max(1024, globalPeak) * 1.15;
    } else if (isRtt) {
      maxY = Math.max(40, Math.ceil((globalPeak * 1.15) / 20) * 20);
    } else {
      maxY = globalPeak <= 10 ? 15 : globalPeak <= 30 ? 35 : globalPeak <= 65 ? 75 : 100;
    }

    // Forecast zone shading + NOW divider
    if (hasForecast) {
      svg.appendChild(svgEl("rect", {
        x: nowX, y: padT, width: fcW, height: plotH,
        fill: "rgba(207, 163, 87, 0.045)"
      }));
      svg.appendChild(svgEl("line", {
        x1: nowX, y1: padT, x2: nowX, y2: padT + plotH,
        stroke: "rgba(238, 191, 112, 0.55)", "stroke-width": 1, "stroke-dasharray": "3 3"
      }));
      const nowLbl = svgEl("text", {
        x: nowX + 4, y: padT + 8, fill: "#eebf70",
        "font-family": "var(--mono)", "font-size": 8, "letter-spacing": "0.08em"
      });
      nowLbl.textContent = "NOW → +6H";
      svg.appendChild(nowLbl);
    }

    // Y gridlines
    const gridSteps = H < 110 ? 2 : 3;
    for (let i = 0; i <= gridSteps; i++) {
      const ratio = i / gridSteps;
      const y = padT + plotH * (1 - ratio);
      const val = maxY * ratio;
      svg.appendChild(svgEl("line", {
        x1: padL, y1: y, x2: W - padR, y2: y,
        stroke: "rgba(242, 237, 226, 0.08)", "stroke-width": 0.9
      }));
      const lbl = svgEl("text", {
        x: padL - 6, y: y + 3, "text-anchor": "end",
        fill: "#768a86", "font-family": "var(--mono)", "font-size": 9
      });
      lbl.textContent = state.activeMetric === "net" ? compactRate(val) : (isRtt ? Math.round(val) + "ms" : val.toFixed(0) + "%");
      svg.appendChild(lbl);
    }

    const nPts = samples.length;
    const toHistX = (i) => padL + (i / (nPts - 1)) * histW;
    const toFcX = (h) => nowX + (h / 6) * fcW;
    const toY = (v) => padT + plotH * (1 - Math.min(1, Math.max(0, v / maxY)));

    // X axis labels
    const histTicks = W > 880 ? 6 : 4;
    for (let i = 0; i < histTicks; i++) {
      const idx = Math.round((i / (histTicks - 1)) * (nPts - 1));
      const x = toHistX(idx);
      const t = svgEl("text", {
        x, y: H - 3, "text-anchor": i === 0 ? "start" : (i === histTicks - 1 && !hasForecast ? "end" : "middle"),
        fill: "#768a86", "font-family": "var(--mono)", "font-size": 8.8
      });
      t.textContent = fmtTime(samples[idx].ts, is7d);
      svg.appendChild(t);
    }
    if (hasForecast) {
      for (const h of [3, 6]) {
        const t = svgEl("text", {
          x: toFcX(h), y: H - 3, "text-anchor": h === 6 ? "end" : "middle",
          fill: "#cfa357", "font-family": "var(--mono)", "font-size": 8.8
        });
        t.textContent = "+" + h + "h";
        svg.appendChild(t);
      }
    }

    const colorByName = new Map(nodes.map((n) => [n.name, n.color]));
    const drawOrder = visibleNodes.map((n) => n.name).sort((a, b) => (a === focus ? 1 : b === focus ? -1 : 0));

    for (const name of drawOrder) {
      const vals = seriesMap[name] || [];
      let d = "";
      let started = false;
      for (let i = 0; i < vals.length; i++) {
        if (vals[i] === null) { started = false; continue; }
        d += (started ? " L" : "M") + toHistX(i).toFixed(1) + "," + toY(vals[i]).toFixed(1);
        started = true;
      }
      const col = colorByName.get(name) || "#5db8a8";
      const isFocused = focus === name;
      const isDimmed = Boolean(focus && !isFocused);

      if (d) {
        svg.appendChild(svgEl("path", {
          d, fill: "none", stroke: col,
          "stroke-width": isFocused ? 2.1 : 1.15,
          opacity: isFocused ? 1 : (isDimmed ? 0.14 : 0.74),
          "stroke-linejoin": "round"
        }));
      }

      if (hasForecast && fcSeriesMap[name]) {
        const pts = fcSeriesMap[name];
        const fd = pts.map((pt, idx) => (idx === 0 ? "M" : "L") + toFcX(pt.h).toFixed(1) + "," + toY(pt.ms).toFixed(1)).join(" ");
        svg.appendChild(svgEl("path", {
          d: fd, fill: "none", stroke: col,
          "stroke-width": isFocused ? 2.0 : 1.1,
          "stroke-dasharray": "4 3",
          opacity: isFocused ? 0.95 : (isDimmed ? 0.14 : 0.68)
        }));
      }
    }

    // Crosshair hover across both historical and +6h forecast zones
    const guide = svgEl("line", {
      x1: padL, y1: padT, x2: padL, y2: padT + plotH,
      stroke: "rgba(238, 191, 112, 0.5)", "stroke-width": 0.9, "stroke-dasharray": "2 2",
      visibility: "hidden"
    });
    const focusDot = svgEl("circle", { r: 3.2, stroke: "#0c1517", "stroke-width": 1.2, visibility: "hidden" });
    svg.appendChild(guide);
    svg.appendChild(focusDot);

    const fmtVal = (v) => state.activeMetric === "net" ? compactRate(v) : (isRtt ? Math.round(v) + "ms" : v.toFixed(1) + "%");
    const hit = svgEl("rect", { x: padL, y: padT, width: plotW, height: plotH, fill: "transparent", cursor: "crosshair" });

    hit.addEventListener("mousemove", (e) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;

      if (hasForecast && relX > nowX) {
        const h = Math.max(1, Math.min(6, Math.round(((relX - nowX) / fcW) * 6)));
        const x = toFcX(h);
        guide.setAttribute("x1", String(x));
        guide.setAttribute("x2", String(x));
        guide.setAttribute("visibility", "visible");

        if (focus && fcSeriesMap[focus] && fcSeriesMap[focus][h]) {
          const pt = fcSeriesMap[focus][h];
          focusDot.setAttribute("cx", String(x));
          focusDot.setAttribute("cy", String(toY(pt.ms)));
          focusDot.setAttribute("fill", colorByName.get(focus) || "#eebf70");
          focusDot.setAttribute("visibility", "visible");
          hoverBox.textContent = "FORECAST +" + h + "h · " + focus + " ~" + Math.round(pt.ms) + "ms";
        } else {
          focusDot.setAttribute("visibility", "hidden");
          const ranked = Object.entries(fcSeriesMap)
            .map(([name, pts]) => ({ name, v: pts[h] ? pts[h].ms : null }))
            .filter((x) => x.v !== null)
            .sort((a, b) => b.v - a.v)
            .slice(0, 5);
          hoverBox.textContent = "FORECAST +" + h + "h · " + ranked.map((r) => r.name + " ~" + Math.round(r.v) + "ms").join("  ");
        }
        hoverBox.classList.add("show");
        return;
      }

      const frac = Math.min(1, Math.max(0, (relX - padL) / histW));
      const idx = Math.round(frac * (nPts - 1));
      const x = toHistX(idx);
      const tsStr = fmtTime(samples[idx].ts, is7d);
      guide.setAttribute("x1", String(x));
      guide.setAttribute("x2", String(x));
      guide.setAttribute("visibility", "visible");

      if (focus && seriesMap[focus] && seriesMap[focus][idx] !== null) {
        const v = seriesMap[focus][idx];
        focusDot.setAttribute("cx", String(x));
        focusDot.setAttribute("cy", String(toY(v)));
        focusDot.setAttribute("fill", colorByName.get(focus) || "#eebf70");
        focusDot.setAttribute("visibility", "visible");
        hoverBox.textContent = tsStr + " · " + focus + " " + fmtVal(v);
      } else {
        focusDot.setAttribute("visibility", "hidden");
        const ranked = Object.entries(seriesMap)
          .map(([name, vals]) => ({ name, v: vals[idx] }))
          .filter((x) => x.v !== null)
          .sort((a, b) => b.v - a.v)
          .slice(0, 5);
        hoverBox.textContent = tsStr + " · " + ranked.map((r) => r.name + " " + fmtVal(r.v)).join("  ");
      }
      hoverBox.classList.add("show");
    });

    hit.addEventListener("mouseleave", () => {
      guide.setAttribute("visibility", "hidden");
      focusDot.setAttribute("visibility", "hidden");
      hoverBox.classList.remove("show");
    });
    svg.appendChild(hit);
  }

  window.ModoChart = { drawChart, fmtRate, compactRate };
})();
