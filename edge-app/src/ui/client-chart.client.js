/* Tall Multi-Series SVG Chart with +6h Dashed Forecast Extension (RTT/NET/MEM) */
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

  function drawChart(state) {
    const svgEl = window.ModoMap.svgEl;
    const stage = document.getElementById("chart-stage");
    const svg = document.getElementById("trend-svg");
    const hoverBox = document.getElementById("chart-hover");
    svg.innerHTML = "";
    hoverBox.classList.remove("show");

    const W = Math.max(280, Math.floor(stage.clientWidth || 480));
    const H = Math.max(140, Math.floor(stage.clientHeight || 520));
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);

    const padL = 52, padR = 8, padT = 14, padB = 22;
    const plotW = Math.max(80, W - padL - padR);
    const plotH = Math.max(40, H - padT - padB);

    const samples = state.historySamples || [];
    const nodes = (state.latestStatus && state.latestStatus.nodes) || [];
    if (samples.length < 2 || nodes.length === 0) {
      const t = svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", fill: "#768a86", "font-family": "var(--mono)", "font-size": 13 });
      t.textContent = "LOADING HISTORY...";
      svg.appendChild(t);
      return;
    }

    const focus = state.selectedNode;
    const metric = state.activeMetric;
    const isRtt = metric === "rtt";
    const isNet = metric === "net";
    const is7d = state.activeRange === "7d";
    const supportsForecast = metric !== "cpu";

    const visibleNodes = nodes.filter((n) => {
      if (isRtt && n.hub) return false;
      if (state.activeRegion !== "all" && n.group !== state.activeRegion && focus !== n.name) return false;
      return true;
    });

    const hasForecast = supportsForecast && visibleNodes.some((n) => getMetricHorizon(state, n.name, metric).length > 0);
    const histW = hasForecast ? plotW * 0.76 : plotW;
    const fcW = hasForecast ? plotW - histW : 0;
    const nowX = padL + histW;

    const seriesMap = {};
    const fcSeriesMap = {};
    let globalPeak = 0;

    for (const n of visibleNodes) {
      const vals = samples.map((s) => {
        const rec = s.nodes && s.nodes[n.name];
        if (!rec) return null;
        if (isNet) return (rec.rx || 0) + (rec.tx || 0);
        if (isRtt) return typeof rec.rtt === "number" && rec.rtt > 0 ? rec.rtt : null;
        const v = metric === "cpu" ? rec.cpu : rec.mem;
        return typeof v === "number" ? v : null;
      });
      seriesMap[n.name] = vals;
      for (const v of vals) if (v !== null && v > globalPeak) globalPeak = v;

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
          fcSeriesMap[n.name] = [{ h: 0, ts: samples[samples.length - 1].ts, v: anchor }].concat(hor);
          for (const pt of fcSeriesMap[n.name]) if (pt.v > globalPeak) globalPeak = pt.v;
        }
      }
    }

    let maxY = 1;
    if (isNet) {
      maxY = Math.max(1024, globalPeak) * 1.15;
    } else if (isRtt) {
      maxY = Math.max(40, Math.ceil((globalPeak * 1.15) / 20) * 20);
    } else {
      maxY = globalPeak <= 10 ? 15 : globalPeak <= 30 ? 35 : globalPeak <= 65 ? 75 : 100;
    }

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
        x: nowX + 4, y: padT + 11, fill: "#eebf70",
        "font-family": "var(--mono)", "font-size": 10, "letter-spacing": "0.06em"
      });
      nowLbl.textContent = "NOW → +6H";
      svg.appendChild(nowLbl);
    }

    const gridSteps = H > 500 ? 6 : (H > 280 ? 4 : (H < 110 ? 2 : 3));
    for (let i = 0; i <= gridSteps; i++) {
      const ratio = i / gridSteps;
      const y = padT + plotH * (1 - ratio);
      const val = maxY * ratio;
      svg.appendChild(svgEl("line", {
        x1: padL, y1: y, x2: W - padR, y2: y,
        stroke: "rgba(242, 237, 226, 0.08)", "stroke-width": 0.9
      }));
      const lbl = svgEl("text", {
        x: padL - 6, y: y + 3.5, "text-anchor": "end",
        fill: "#768a86", "font-family": "var(--mono)", "font-size": 11
      });
      lbl.textContent = isNet ? compactRate(val) : (isRtt ? Math.round(val) + "ms" : val.toFixed(0) + "%");
      svg.appendChild(lbl);
    }

    const nPts = samples.length;
    const toHistX = (i) => padL + (i / (nPts - 1)) * histW;
    const toFcX = (h) => nowX + (h / 6) * fcW;
    const toY = (v) => padT + plotH * (1 - Math.min(1, Math.max(0, v / maxY)));

    const histTicks = histW > 420 ? 5 : 4;
    for (let i = 0; i < histTicks; i++) {
      const idx = Math.round((i / (histTicks - 1)) * (nPts - 1));
      const x = toHistX(idx);
      const t = svgEl("text", {
        x, y: H - 5, "text-anchor": i === 0 ? "start" : (i === histTicks - 1 && !hasForecast ? "end" : "middle"),
        fill: "#768a86", "font-family": "var(--mono)", "font-size": 10.5
      });
      t.textContent = fmtTime(samples[idx].ts, is7d);
      svg.appendChild(t);
    }
    if (hasForecast) {
      for (const h of [3, 6]) {
        const t = svgEl("text", {
          x: toFcX(h), y: H - 5, "text-anchor": h === 6 ? "end" : "middle",
          fill: "#cfa357", "font-family": "var(--mono)", "font-size": 10.5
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
          "stroke-width": isFocused ? 2.2 : 1.25,
          opacity: isFocused ? 1 : (isDimmed ? 0.14 : 0.78),
          "stroke-linejoin": "round"
        }));
      }

      if (hasForecast && fcSeriesMap[name]) {
        const pts = fcSeriesMap[name];
        const fd = pts.map((pt, idx) => (idx === 0 ? "M" : "L") + toFcX(pt.h).toFixed(1) + "," + toY(pt.v).toFixed(1)).join(" ");
        svg.appendChild(svgEl("path", {
          d: fd, fill: "none", stroke: col,
          "stroke-width": isFocused ? 2.1 : 1.15,
          "stroke-dasharray": "4 3",
          opacity: isFocused ? 0.96 : (isDimmed ? 0.14 : 0.70)
        }));
      }
    }

    const guide = svgEl("line", {
      x1: padL, y1: padT, x2: padL, y2: padT + plotH,
      stroke: "rgba(238, 191, 112, 0.5)", "stroke-width": 0.9, "stroke-dasharray": "2 2",
      visibility: "hidden"
    });
    const focusDot = svgEl("circle", { r: 3.5, stroke: "#0c1517", "stroke-width": 1.3, visibility: "hidden" });
    svg.appendChild(guide);
    svg.appendChild(focusDot);

    const fmtVal = (v) => isNet ? compactRate(v) : (isRtt ? Math.round(v) + "ms" : v.toFixed(1) + "%");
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
          focusDot.setAttribute("cy", String(toY(pt.v)));
          focusDot.setAttribute("fill", colorByName.get(focus) || "#eebf70");
          focusDot.setAttribute("visibility", "visible");
          hoverBox.textContent = "FORECAST +" + h + "h · " + focus + " ~" + fmtVal(pt.v);
        } else {
          focusDot.setAttribute("visibility", "hidden");
          const ranked = Object.entries(fcSeriesMap)
            .map(([name, pts]) => ({ name, v: pts[h] ? pts[h].v : null }))
            .filter((x) => x.v !== null)
            .sort((a, b) => b.v - a.v)
            .slice(0, 4);
          hoverBox.textContent = "FORECAST +" + h + "h · " + ranked.map((r) => r.name + " ~" + fmtVal(r.v)).join("  ");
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
          .slice(0, 4);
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
