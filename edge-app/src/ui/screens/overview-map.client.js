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
    const topPad = Math.max(12, H * 0.07), botPad = Math.max(16, H * 0.09);
    const clampY = (y) => Math.max(topPad, Math.min(H - botPad, y));
    if (fanTotal > 0) {
      let dir = 1;
      if (fanTotal > 1) {
        const up = Math.ceil(fanTotal / 2), dn = fanTotal - up;
        dir = fanIndex < up
          ? 0.28 + 0.72 * (up === 1 ? 1 : 1 - fanIndex / (up - 1))
          : -(0.28 + 0.72 * (dn === 1 ? 1 : (fanIndex - up) / (dn - 1)));
      }
      const my = 2 * clampY(yAvg - Math.min(H * 0.25, Math.max(24, dist * 0.24)) * dir) - yAvg;
      return "M" + x1 + "," + y1 + " Q" + mx.toFixed(1) + "," + my.toFixed(1) + " " + x2 + "," + y2;
    }
    const sign = shortSign || 1, lift = Math.min(H * 0.22, Math.max(16, dist * 0.24));
    const my = 2 * clampY(yAvg - sign * lift) - yAvg;
    const mxShift = Math.abs(x2 - x1) < Math.abs(y2 - y1) ? sign * lift * 0.6 : 0;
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
    const lonStart = Math.ceil(view.lonMin / lonStep) * lonStep;
    for (let lon = lonStart; lon <= view.lonMax; lon += lonStep) {
      if (lon < -180 || lon > 180) continue;
      const [x] = proj(lon, 0);
      if (x < 20 || x > W - 20) continue;
      bgLayer.appendChild(svgEl("line", {
        x1: x, y1: 0, x2: x, y2: H,
        class: lon === 0 ? "map-grid-eq" : "map-grid-line"
      }));
      const t = svgEl("text", { x, y: H - 6, "text-anchor": "middle", class: "map-deg" });
      t.textContent = lon === 0 ? "0°" : (lon === 180 || lon === -180 ? "180°" : (lon > 0 ? lon + "°E" : Math.abs(lon) + "°W"));
      bgLayer.appendChild(t);
    }

    const latStep = zoomed ? 10 : 20;
    const latStart = Math.ceil(view.latMin / latStep) * latStep;
    for (let lat = latStart; lat <= view.latMax; lat += latStep) {
      if (lat < -60 || lat > 80) continue;
      const [, y] = proj(0, lat);
      if (y < 38 || y > H - 22) continue;
      bgLayer.appendChild(svgEl("line", {
        x1: 0, y1: y, x2: W, y2: y,
        class: lat === 0 ? "map-grid-eq" : "map-grid-line"
      }));
      const t = svgEl("text", { x: 7, y: y - 3, "text-anchor": "start", class: "map-deg" });
      t.textContent = lat === 0 ? "0°" : (lat > 0 ? lat + "°N" : Math.abs(lat) + "°S");
      bgLayer.appendChild(t);
    }

    for (const coords of window.__MODO_LANDMASSES__ || []) {
      landLayer.appendChild(svgEl("path", { d: polyPath(coords, proj), class: "land" }));
    }
    return view;
  }

  /* Spread nearby nodes on an airy ellipse and place lightweight labels with zero overlap */
  function layoutNodes(nodes, region, W, H, view) {
    const proj = makeProjector(view, W, H);
    const zoomed = region !== "all" && Boolean(VIEW_BOUNDS[region]);
    const lblW = 36;
    const lblH = 14;
    const minY = 46;
    const maxY = H - 24;
    const minX = lblW / 2 + 8;
    const maxX = W - lblW / 2 - 8;

    const raw = nodes.map((n) => {
      const [bx, by] = proj(n.lon, n.lat);
      return { n, bx, by, nx: bx, ny: by, lx: bx, ly: by, radial: null };
    });

    // Cluster nearby dots (< 26px) and separate them on a spacious ellipse
    const visited = new Set();
    for (let i = 0; i < raw.length; i++) {
      if (visited.has(i)) continue;
      const cluster = [raw[i]];
      visited.add(i);
      for (let j = i + 1; j < raw.length; j++) {
        if (visited.has(j)) continue;
        if (Math.hypot(raw[j].bx - raw[i].bx, raw[j].by - raw[i].by) < 26) {
          cluster.push(raw[j]);
          visited.add(j);
        }
      }
      if (cluster.length > 1) {
        cluster.sort((a, b) => (a.n.hub ? -1 : b.n.hub ? 1 : a.n.name.localeCompare(b.n.name)));
        const rx = Math.min(34, 18 + cluster.length * 4);
        const ry = Math.min(42, 22 + cluster.length * 5);
        cluster.forEach((item, idx) => {
          const ang = -Math.PI / 2 + (idx / cluster.length) * Math.PI * 2;
          item.nx = Math.max(20, Math.min(W - 20, Math.round((item.bx + Math.cos(ang) * rx) * 10) / 10));
          item.ny = Math.max(46, Math.min(H - 26, Math.round((item.by + Math.sin(ang) * ry) * 10) / 10));
          item.radial = ang;
        });
      }
    }

    // Place compact frameless label closely outside each dot
    for (const item of raw) {
      const { nx, ny, radial } = item;
      const dx = radial !== null ? Math.cos(radial) * 18 : 0;
      const dy = radial !== null ? Math.sin(radial) * 15 : -13;
      item.lx = Math.max(minX, Math.min(maxX, nx + dx));
      item.ly = Math.max(minY, Math.min(maxY, ny + dy));
    }

    // Resolve label-label overlaps in 2D
    const active = raw.filter((item) => !zoomed || item.n.group === region);
    for (let pass = 0; pass < 20; pass++) {
      let moved = false;
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const a = active[i];
          const b = active[j];
          const ox = (lblW + 4) - Math.abs(a.lx - b.lx);
          const oy = (lblH + 3) - Math.abs(a.ly - b.ly);
          if (ox > 0 && oy > 0) {
            const push = oy / 2 + 0.5;
            if (a.ly <= b.ly) {
              a.ly = Math.max(minY, a.ly - push);
              b.ly = Math.min(maxY, b.ly + push);
            } else {
              a.ly = Math.min(maxY, a.ly + push);
              b.ly = Math.max(minY, b.ly - push);
            }
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    const pos = new Map();
    for (const item of raw) pos.set(item.n.name, item);
    return pos;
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

    const longHaul = nodes
      .filter((n) => {
        if (n.hub || (zoomed && n.group !== region)) return false;
        const p = layout.get(n.name);
        return Boolean(p && Math.abs(p.nx - hubPos.nx) > W * 0.25);
      })
      .sort((a, b) => {
        const pa = layout.get(a.name);
        const pb = layout.get(b.name);
        return (pa.ny - pb.ny) || (pb.nx - pa.nx) || a.name.localeCompare(b.name);
      });
    const fanRank = new Map(longHaul.map((n, idx) => [n.name, idx]));
    let shortSeq = 0;

    for (const n of nodes) {
      if (n.hub) continue;
      if (zoomed && n.group !== region) continue;
      const p = layout.get(n.name);
      if (!p) continue;
      const idx = fanRank.has(n.name) ? fanRank.get(n.name) : -1;
      const shortSign = idx < 0 ? (shortSeq++ % 2 === 0 ? 1 : -1) : 1;
      const d = arcPath(p.nx, p.ny, hubPos.nx, hubPos.ny, W, H, idx, idx >= 0 ? longHaul.length : 0, shortSign);
      const isOff = n.status !== "online";
      const isAnom = Boolean(n.forecast && n.forecast.anomaly);
      const isAct = focus === n.name;
      const isDim = Boolean(focus && focus !== n.name && focus !== hub.name);

      const cls = ["arc-base"];
      if (isOff) cls.push("offline");
      else if (isAnom) cls.push("anomaly");
      if (isAct) cls.push("active");
      else if (isDim) cls.push("dimmed");
      arcLayer.appendChild(svgEl("path", { d, class: cls.join(" "), stroke: n.color }));

      if (!isOff) {
        const pCls = ["arc-pulse"];
        if (isDim && !isAct) pCls.push("dimmed");
        const pulse = svgEl("path", { d, class: pCls.join(" "), stroke: isAnom ? "#df6547" : n.color });
        const period = (n.forecast && n.forecast.period_s) ? n.forecast.period_s : 4.2;
        pulse.style.animationDuration = period + "s";
        pulse.style.animationDelay = ((n.name.charCodeAt(n.name.length - 1) % 7) * -0.55) + "s";
        arcLayer.appendChild(pulse);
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
        const lbl = svgEl("text", { x: p.lx, y: p.ly + 4, "text-anchor": "middle", class: "n-lbl" });
        lbl.textContent = n.name;
        grp.appendChild(lbl);
      }

      grp.addEventListener("click", (e) => { e.stopPropagation(); callbacks.onSelect(n.name); });

      nodeLayer.appendChild(grp);
    }
  }

  window.ModoMap = { initMap, renderMapNodes, svgEl };
})();
