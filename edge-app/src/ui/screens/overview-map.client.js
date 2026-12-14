/* Aspect-Locked True-Proportion Atlantic-Centered World Map with Region Auto-Zoom */
(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";

  // Target geographic bounds & cos(midLat) horizontal/vertical scale ratio k.
  // Dynamic fitting expands the shorter axis to fill 100% of W x H with zero distortion.
  const VIEW_BOUNDS = {
    all: { lonMin: -136, lonMax: 154, latMin: -20, latMax: 66, k: 0.78 },
    US:  { lonMin: -128, lonMax: -68, latMin: 22,  latMax: 52, k: 0.79 },
    CN:  { lonMin: 98,   lonMax: 128, latMin: 15,  latMax: 46, k: 0.86 },
    SG:  { lonMin: 94,   lonMax: 116, latMin: -7,  latMax: 15, k: 0.98 },
    JP:  { lonMin: 124,  lonMax: 147, latMin: 28,  latMax: 46, k: 0.80 }
  };

  const mapState = {
    svg: null, bgLayer: null, landLayer: null, arcLayer: null, nodeLayer: null,
    width: 1000, height: 460, region: "all", lastRenderState: null, lastCallbacks: null
  };

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    }
    return el;
  }

  function fitView(region, W, H) {
    const b = VIEW_BOUNDS[region] || VIEW_BOUNDS.all;
    const lonCenter = (b.lonMin + b.lonMax) / 2;
    const latCenter = (b.latMin + b.latMax) / 2;
    let lonSpan = b.lonMax - b.lonMin;
    let latSpan = b.latMax - b.latMin;
    const geoRatio = (lonSpan * b.k) / latSpan;
    const canvasRatio = W / H;

    if (canvasRatio > geoRatio) {
      lonSpan = (latSpan * canvasRatio) / b.k;
    } else {
      latSpan = (lonSpan * b.k) / canvasRatio;
    }
    return {
      lonMin: lonCenter - lonSpan / 2,
      lonMax: lonCenter + lonSpan / 2,
      latMin: latCenter - latSpan / 2,
      latMax: latCenter + latSpan / 2,
      lonSpan,
      latSpan
    };
  }

  function makeProjector(view, W, H) {
    return function (lon, lat) {
      const x = ((lon - view.lonMin) / view.lonSpan) * W;
      const y = ((view.latMax - lat) / view.latSpan) * H;
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    };
  }

  function polyPath(coords, proj) {
    return coords.map((pt, i) => {
      const [x, y] = proj(pt[0], pt[1]);
      return (i === 0 ? "M" : "L") + x + "," + y;
    }).join(" ") + " Z";
  }

  function arcPath(x1, y1, x2, y2, W, H, fanIndex, fanTotal, shortSign) {
    const mx = (x1 + x2) / 2, yAvg = (y1 + y2) / 2, dist = Math.hypot(x2 - x1, y2 - y1);
    const topPad = Math.max(14, H * 0.08), botPad = Math.max(18, H * 0.10);
    const clampY = (y) => Math.max(topPad, Math.min(H - botPad, y));
    if (fanTotal > 0) {
      let dir = 1;
      if (fanTotal > 1) {
        const up = Math.ceil(fanTotal / 2), dn = fanTotal - up;
        dir = fanIndex < up
          ? 0.22 + 0.78 * (up === 1 ? 1 : 1 - fanIndex / (up - 1))
          : -(0.22 + 0.78 * (dn === 1 ? 1 : (fanIndex - up) / (dn - 1)));
      }
      const my = 2 * clampY(yAvg - Math.min(H * 0.13, Math.max(12, dist * 0.11)) * dir) - yAvg;
      return "M" + x1 + "," + y1 + " Q" + mx.toFixed(1) + "," + my.toFixed(1) + " " + x2 + "," + y2;
    }
    const sign = shortSign || 1, lift = Math.min(H * 0.11, Math.max(8, dist * 0.12));
    const my = 2 * clampY(yAvg - sign * lift) - yAvg;
    const mxShift = Math.abs(x2 - x1) < Math.abs(y2 - y1) ? sign * lift * 0.45 : 0;
    return "M" + x1 + "," + y1 + " Q" + (mx + mxShift).toFixed(1) + "," + my.toFixed(1) + " " + x2 + "," + y2;
  }

  function drawBaseMap(region, W, H) {
    const { svg, bgLayer, landLayer } = mapState;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    bgLayer.innerHTML = "";
    landLayer.innerHTML = "";

    const view = fitView(region, W, H);
    const proj = makeProjector(view, W, H);
    const zoomed = region !== "all" && Boolean(VIEW_BOUNDS[region]);

    const lonStep = zoomed ? 10 : 30;
    for (let lon = Math.ceil(view.lonMin / lonStep) * lonStep; lon <= view.lonMax; lon += lonStep) {
      if (lon < -180 || lon > 180) continue;
      const [x] = proj(lon, 0);
      if (x < 20 || x > W - 20) continue;
      bgLayer.appendChild(svgEl("line", { x1: x, y1: 0, x2: x, y2: H, class: lon === 0 ? "map-grid-eq" : "map-grid-line" }));
      const t = svgEl("text", { x, y: H - 6, "text-anchor": "middle", class: "map-deg" });
      t.textContent = lon === 0 ? "0°" : (lon === 180 || lon === -180 ? "180°" : (lon > 0 ? lon + "°E" : Math.abs(lon) + "°W"));
      bgLayer.appendChild(t);
    }

    const latStep = zoomed ? 10 : 20;
    for (let lat = Math.ceil(view.latMin / latStep) * latStep; lat <= view.latMax; lat += latStep) {
      if (lat < -60 || lat > 80) continue;
      const [, y] = proj(0, lat);
      if (y < 38 || y > H - 22) continue;
      bgLayer.appendChild(svgEl("line", { x1: 0, y1: y, x2: W, y2: y, class: lat === 0 ? "map-grid-eq" : "map-grid-line" }));
      const t = svgEl("text", { x: 7, y: y - 3, "text-anchor": "start", class: "map-deg" });
      t.textContent = lat === 0 ? "0°" : (lat > 0 ? lat + "°N" : Math.abs(lat) + "°S");
      bgLayer.appendChild(t);
    }

    for (const coords of window.__MODO_LANDMASSES__ || []) {
      landLayer.appendChild(svgEl("path", { d: polyPath(coords, proj), class: "land" }));
    }
    return view;
  }

  /* Spread nearby nodes on an airy ellipse and place tight, overlap-free labels */
  function layoutNodes(nodes, region, W, H, view) {
    const proj = makeProjector(view, W, H), zoomed = region !== "all" && Boolean(VIEW_BOUNDS[region]);
    const compact = W < 560, lblW = compact ? 22 : 26, lblH = compact ? 10 : 11;
    const minY = compact ? 9 : 18, maxY = H - (compact ? 11 : 20);
    const minX = lblW / 2 + (compact ? 4 : 8), maxX = W - lblW / 2 - (compact ? 4 : 8);
    const clusterR = compact ? 16 : 26;
    const raw = nodes.map((n) => {
      const [bx, by] = proj(n.lon, n.lat);
      return { n, bx, by, nx: bx, ny: by, lx: bx, ly: by, radial: null };
    });

    const visited = new Set();
    for (let i = 0; i < raw.length; i++) {
      if (visited.has(i)) continue;
      const cluster = [raw[i]];
      visited.add(i);
      for (let j = i + 1; j < raw.length; j++) {
        if (!visited.has(j) && Math.hypot(raw[j].bx - raw[i].bx, raw[j].by - raw[i].by) < clusterR) {
          cluster.push(raw[j]); visited.add(j);
        }
      }
      if (cluster.length > 1) {
        cluster.sort((a, b) => (a.n.hub ? -1 : b.n.hub ? 1 : a.n.name.localeCompare(b.n.name)));
        const rx = compact ? Math.min(20, 10 + cluster.length * 2.2) : Math.min(34, 18 + cluster.length * 4);
        const ry = compact ? Math.min(24, 12 + cluster.length * 2.6) : Math.min(42, 22 + cluster.length * 5);
        const px = compact ? 15 : 24, pt = compact ? 15 : 28, pb = compact ? 16 : 26;
        const cx = Math.max(px + rx, Math.min(W - px - rx, cluster.reduce((s, x) => s + x.bx, 0) / cluster.length));
        const cy = Math.max(pt + ry, Math.min(H - pb - ry, cluster.reduce((s, x) => s + x.by, 0) / cluster.length));
        cluster.forEach((item, idx) => {
          const ang = -Math.PI / 2 + (idx / cluster.length) * Math.PI * 2;
          item.nx = Math.round((cx + Math.cos(ang) * rx) * 10) / 10;
          item.ny = Math.round((cy + Math.sin(ang) * ry) * 10) / 10;
          item.radial = ang;
        });
      } else {
        raw[i].nx = Math.max(10, Math.min(W - 10, raw[i].bx));
        raw[i].ny = Math.max(compact ? 14 : 24, Math.min(H - (compact ? 15 : 24), raw[i].by));
      }
    }

    const slots = compact
      ? [[0, -10.5], [15, -9], [-15, -9], [16.5, 0], [-16.5, 0], [15, 9], [-15, 9], [0, 10.5]]
      : [[0, -11], [16.5, -9.5], [-16.5, -9.5], [18.5, 0], [-18.5, 0], [16.5, 9.5], [-16.5, 9.5], [0, 11]];
    const active = raw.filter((item) => !zoomed || item.n.group === region), placed = [];
    for (const item of active) {
      const ang = item.radial !== null ? item.radial : -Math.PI / 2;
      const pX = Math.cos(ang), pY = Math.sin(ang), boost = item.n.hub ? 1.25 : 1;
      let best = { lx: item.nx, ly: item.ny }, bestScore = Infinity;
      for (const [sx, sy] of slots) {
        const lx = Math.max(minX, Math.min(maxX, item.nx + sx * boost));
        const ly = Math.max(minY, Math.min(maxY, item.ny + sy * boost));
        let pen = (1 - (sx * pX + sy * pY) / Math.hypot(sx, sy)) * 6 + Math.hypot(lx - item.nx, ly - item.ny) * 0.25;
        for (const o of active) {
          const gap = Math.hypot(Math.max(0, Math.abs(o.nx - lx) - lblW / 2), Math.max(0, Math.abs(o.ny - ly) - lblH / 2)) - (o.n.hub ? 7.5 : 5.6);
          if (gap < 0) pen += 600 - gap * 80;
        }
        for (const p of placed) {
          const ox = (lblW + 2.5) - Math.abs(lx - p.lx), oy = (lblH + 2) - Math.abs(ly - p.ly);
          if (ox > 0 && oy > 0) pen += 1200 + ox * oy * 15;
        }
        if (pen < bestScore) { bestScore = pen; best = { lx, ly }; }
      }
      item.lx = best.lx; item.ly = best.ly; placed.push(item);
    }

    const cl = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    for (let pass = 0; pass < 16; pass++) {
      let moved = false;
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const a = active[i], b = active[j];
          const ox = (lblW + 2) - Math.abs(a.lx - b.lx), oy = (lblH + 1.5) - Math.abs(a.ly - b.ly);
          if (ox <= 0 || oy <= 0) continue;
          const k = oy <= ox ? "ly" : "lx", lo = oy <= ox ? minY : minX, hi = oy <= ox ? maxY : maxX;
          const p = (oy <= ox ? oy : ox) / 2 + 0.4, s = a[k] <= b[k] ? -1 : 1;
          a[k] = cl(a[k] + s * p, lo, hi); b[k] = cl(b[k] - s * p, lo, hi);
          moved = true;
        }
      }
      if (!moved) break;
    }

    return new Map(raw.map((item) => [item.n.name, item]));
  }

  function measureSize() {
    const canvas = mapState.svg && mapState.svg.parentElement;
    if (!canvas || canvas.clientWidth === 0 || canvas.clientHeight === 0) return null;
    const W = Math.max(280, Math.floor(canvas.clientWidth));
    const H = Math.max(150, Math.floor(canvas.clientHeight));
    return { W, H };
  }

  function initMap(onClearSelection) {
    const svg = document.getElementById("node-map-svg");
    svg.innerHTML = "";
    const bgLayer = svgEl("g"), landLayer = svgEl("g"), arcLayer = svgEl("g"), nodeLayer = svgEl("g");
    svg.appendChild(bgLayer);
    svg.appendChild(landLayer);
    svg.appendChild(arcLayer);
    svg.appendChild(nodeLayer);
    svg.addEventListener("click", (e) => { if (!e.target.closest(".node-g") && onClearSelection) onClearSelection(); });
    Object.assign(mapState, { svg, bgLayer, landLayer, arcLayer, nodeLayer, width: 0, height: 0 });

    const syncSize = () => {
      const next = measureSize();
      if (!next) return;
      if (next.W === mapState.width && next.H === mapState.height) return;
      mapState.width = next.W;
      mapState.height = next.H;
      drawBaseMap(mapState.region, next.W, next.H);
      if (mapState.lastRenderState && mapState.lastCallbacks) {
        renderMapNodes(mapState.lastRenderState, mapState.lastCallbacks);
      }
    };

    syncSize();
    if (!mapState.width) requestAnimationFrame(syncSize);

    if (typeof ResizeObserver !== "undefined" && svg.parentElement) {
      new ResizeObserver(syncSize).observe(svg.parentElement);
    }
  }

  function renderMapNodes(state, callbacks) {
    if (!mapState.svg || !state.latestStatus) return;
    mapState.lastRenderState = state;
    mapState.lastCallbacks = callbacks;

    const region = state.activeRegion || "all";
    const measured = measureSize();
    if (!measured) return;
    const { W, H } = measured;
    let view = fitView(region, W, H);
    if (region !== mapState.region || W !== mapState.width || H !== mapState.height) {
      mapState.region = region;
      mapState.width = W;
      mapState.height = H;
      view = drawBaseMap(region, W, H);
    }

    const { arcLayer, nodeLayer } = mapState;
    arcLayer.innerHTML = "";
    nodeLayer.innerHTML = "";

    const nodes = state.latestStatus.nodes || [];
    if (nodes.length === 0) return;

    const zoomed = region !== "all" && Boolean(VIEW_BOUNDS[region]);
    const layout = layoutNodes(nodes, region, W, H, view);
    const hub = nodes.find((n) => n.hub) || nodes[0];
    const hubPos = layout.get(hub.name) || { nx: W * 0.22, ny: H * 0.35 };
    const focus = state.hoveredNode || state.selectedNode;

    const peerNodes = nodes.filter((n) => !n.hub && (!zoomed || n.group === region) && layout.has(n.name));
    const byY = (a, b) => (layout.get(a.name).ny - layout.get(b.name).ny) || (layout.get(b.name).nx - layout.get(a.name).nx) || a.name.localeCompare(b.name);
    const longHaul = peerNodes.filter((n) => Math.abs(layout.get(n.name).nx - hubPos.nx) > W * 0.25).sort(byY);
    const fanRank = new Map(longHaul.map((n, idx) => [n.name, idx]));
    const shortRank = new Map(peerNodes.filter((n) => !fanRank.has(n.name)).sort(byY).map((n, idx) => [n.name, idx]));

    const compact = W < 560;
    const speedBase = Math.max(64, Math.min(125, W * 0.115));
    const dartD = compact ? "M-3.8,-2.1 L3.6,0 L-3.8,2.1 L-2.0,0 Z" : "M-4.8,-2.6 L4.4,0 L-4.8,2.6 L-2.5,0 Z";
    const dartActD = compact ? "M-4.6,-2.5 L4.4,0 L-4.6,2.5 L-2.4,0 Z" : "M-5.8,-3.1 L5.4,0 L-5.8,3.1 L-3.0,0 Z";

    for (const n of nodes) {
      if (n.hub || (zoomed && n.group !== region)) continue;
      const p = layout.get(n.name);
      if (!p) continue;
      const idx = fanRank.has(n.name) ? fanRank.get(n.name) : -1;
      const shortSign = idx < 0 ? ((shortRank.get(n.name) || 0) % 2 === 0 ? 1 : -1) : 1;
      const d = arcPath(p.nx, p.ny, hubPos.nx, hubPos.ny, W, H, idx, idx >= 0 ? longHaul.length : 0, shortSign);
      const isOff = n.status !== "online";
      const isAnom = Boolean(n.forecast && n.forecast.anomaly);
      const isAct = focus === n.name;
      const isDim = Boolean(focus && focus !== n.name && focus !== hub.name);

      const cls = "arc-base" + (isOff ? " offline" : (isAnom ? " anomaly" : "")) + (isAct ? " active" : (isDim ? " dimmed" : ""));
      const baseEl = svgEl("path", { d, class: cls, stroke: n.color });
      arcLayer.appendChild(baseEl);

      if (!isOff) {
        const len = typeof baseEl.getTotalLength === "function" ? baseEl.getTotalLength() : Math.hypot(hubPos.nx - p.nx, hubPos.ny - p.ny) * 1.08;
        const period = (n.forecast && n.forecast.period_s) ? n.forecast.period_s : 2.8;
        const dur = Math.max(1.15, Math.min(24, len / (speedBase / period)));
        const count = len >= 460 ? 3 : (len >= 190 ? 2 : 1);
        const trend = (n.forecast && n.forecast.trend) || (isAnom ? "bad" : "ok");
        const fill = isAnom || trend === "bad" ? "#df6547" : (trend === "warn" ? "#eebf70" : n.color);
        const aGrp = svgEl("g", { class: "arc-arrow" + (isAct ? " active" : (isDim ? " dimmed" : "")) });
        const jitter = ((n.name.charCodeAt(n.name.length - 1) % 7) / 7) * (dur / count);
        for (let k = 0; k < count; k++) {
          const begin = (-((k * dur) / count + jitter)).toFixed(2) + "s";
          const mover = svgEl("g");
          const dart = svgEl("path", { d: isAct ? dartActD : dartD, fill, class: "arc-arrow-shape" });
          dart.appendChild(svgEl("animate", { attributeName: "opacity", values: "0;0.94;0.94;0", keyTimes: "0;0.08;0.9;1", dur: dur.toFixed(2) + "s", repeatCount: "indefinite", begin }));
          mover.appendChild(dart);
          mover.appendChild(svgEl("animateMotion", { path: d, dur: dur.toFixed(2) + "s", repeatCount: "indefinite", rotate: "auto", begin }));
          aGrp.appendChild(mover);
        }
        arcLayer.appendChild(aGrp);
      }
    }

    const cardW = 90;
    const cardH = 22;
    const ordered = nodes
      .filter((n) => !zoomed || n.group === region)
      .sort((a, b) => (a.name === focus ? 1 : b.name === focus ? -1 : 0));

    for (const n of ordered) {
      const p = layout.get(n.name);
      if (!p) continue;
      const isOff = n.status !== "online";
      const isAnom = Boolean(n.forecast && n.forecast.anomaly);
      const isAct = focus === n.name;
      const isDim = Boolean(focus && focus !== n.name);

      const gCls = "node-g" + (isAct ? " active" : "") + (isOff ? " offline" : "") +
                   (isAnom && !isOff ? " anomaly" : "") + (isDim && !isAct ? " dimmed" : "");
      const grp = svgEl("g", { class: gCls });
      grp.dataset.node = n.name;

      // Invisible hit target for effortless hovering and clicking
      grp.appendChild(svgEl("circle", { cx: p.nx, cy: p.ny, r: 13, fill: "transparent" }));

      const fillCol = isOff || isAnom ? "#df6547" : n.color;
      if (n.hub) {
        grp.appendChild(svgEl("circle", { cx: p.nx, cy: p.ny, r: 10.5, fill: "none", stroke: fillCol, "stroke-width": 1, opacity: 0.55 }));
        grp.appendChild(svgEl("polygon", {
          points: p.nx + "," + (p.ny - 5.6) + " " + (p.nx + 5.6) + "," + p.ny + " " + p.nx + "," + (p.ny + 5.6) + " " + (p.nx - 5.6) + "," + p.ny,
          fill: fillCol
        }));
      } else {
        grp.appendChild(svgEl("circle", {
          cx: p.nx, cy: p.ny, r: isAct ? 6.0 : (zoomed ? 5.2 : 4.5),
          fill: fillCol, stroke: "#091012", "stroke-width": 1.2
        }));
      }

      if (isAct) {
        const cx = Math.max(cardW / 2 + 8, Math.min(W - cardW / 2 - 8, p.nx));
        const cy = p.ny > 74 ? p.ny - 22 : p.ny + 24;
        grp.appendChild(svgEl("rect", {
          x: cx - cardW / 2, y: cy - cardH / 2, width: cardW, height: cardH, rx: 2, class: "n-tag-bg"
        }));
        grp.appendChild(svgEl("circle", { cx: cx - cardW / 2 + 8, cy, r: 3, fill: fillCol }));
        const tName = svgEl("text", { x: cx - cardW / 2 + 15, y: cy + 4, class: "n-tag-txt" });
        tName.textContent = n.name;
        grp.appendChild(tName);
        const tSub = svgEl("text", { x: cx + cardW / 2 - 6, y: cy + 3.8, "text-anchor": "end", class: "n-tag-sub" });
        if (isOff) tSub.textContent = "OFF";
        else if (n.hub) tSub.textContent = "HUB";
        else if (n.rtt_ms !== null) tSub.textContent = Math.round(n.rtt_ms) + "ms";
        else tSub.textContent = n.cpu_num !== null ? Math.round(n.cpu_num) + "%" : "--";
        grp.appendChild(tSub);
      } else {
        const lbl = svgEl("text", { x: p.lx, y: p.ly + 3.5, "text-anchor": "middle", class: "n-lbl" });
        lbl.textContent = n.name;
        grp.appendChild(lbl);
      }

      grp.addEventListener("click", (e) => { e.stopPropagation(); callbacks.onSelect(n.name); });

      nodeLayer.appendChild(grp);
    }
  }

  window.ModoMap = { initMap, renderMapNodes, svgEl };
})();
