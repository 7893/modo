/* Pacific Cartographic Map Renderer with Forecast-Driven Arc Pulse & Dynamic Layout */
(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const LON_MIN = 88;
  const LON_SPAN = 204; // 88E -> 68W
  const LAT_MAX = 65;
  const LAT_SPAN = 79;  // 65N -> 14S

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    }
    return el;
  }

  function proj(lon, lat) {
    const lon360 = lon < 0 ? lon + 360 : lon;
    const x = ((lon360 - LON_MIN) / LON_SPAN) * 908 + 30;
    const y = ((LAT_MAX - lat) / LAT_SPAN) * 474 + 24;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  }

  function polyPath(coords) {
    return coords.map((pt, i) => {
      const [x, y] = proj(pt[0], pt[1]);
      return (i === 0 ? "M" : "L") + x + "," + y;
    }).join(" ") + " Z";
  }

  function arcPath(x1, y1, x2, y2) {
    const mx = (x1 + x2) / 2;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const lift = Math.min(112, Math.max(18, dist * 0.19));
    const my = (y1 + y2) / 2 - lift;
    return "M" + x1 + "," + y1 + " Q" + mx.toFixed(1) + "," + my.toFixed(1) + " " + x2 + "," + y2;
  }

  /* Compute collision-free map dot offsets & callout tag coordinates dynamically */
  function layoutNodes(nodes) {
    const byCluster = new Map();
    for (const n of nodes) {
      const key = n.group + ":" + Math.round(n.lon) + ":" + Math.round(n.lat);
      const list = byCluster.get(key) || [];
      list.push(n);
      byCluster.set(key, list);
    }

    const pos = new Map();
    for (const groupNodes of byCluster.values()) {
      groupNodes.sort((a, b) => (a.hub ? -1 : b.hub ? 1 : a.name.localeCompare(b.name)));
      const mid = (groupNodes.length - 1) / 2;
      groupNodes.forEach((n, idx) => {
        const dLon = (idx - mid) * 0.45;
        const dLat = -(idx - mid) * 0.35;
        const [nx, ny] = proj(n.lon + dLon, n.lat + dLat);
        pos.set(n.name, { nx, ny, lx: nx, ly: ny });
      });
    }

    // Organize tags cleanly by geographic region band
    const cnNorth = nodes.filter((n) => n.group === "CN" && n.lat >= 30).sort((a, b) => a.name.localeCompare(b.name));
    cnNorth.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 88, ly: 146 + i * 26 }));

    const cnSouth = nodes.filter((n) => n.group === "CN" && n.lat < 30).sort((a, b) => a.name.localeCompare(b.name));
    cnSouth.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 88, ly: 278 + i * 26 }));

    const sgNodes = nodes.filter((n) => n.group === "SG").sort((a, b) => a.name.localeCompare(b.name));
    sgNodes.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 174, ly: 414 + i * 24 }));

    const jpNodes = nodes.filter((n) => n.group === "JP").sort((a, b) => (b.lat - a.lat) || a.name.localeCompare(b.name));
    jpNodes.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 344, ly: 142 + i * 26 }));

    const usWest = nodes.filter((n) => n.group === "US" && n.lon < -110).sort((a, b) => a.name.localeCompare(b.name));
    usWest.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 608, ly: 132 + i * 26 }));

    const usMid = nodes.filter((n) => n.group === "US" && n.lon >= -110 && n.lon < -85).sort((a, b) => a.name.localeCompare(b.name));
    usMid.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 762, ly: 102 + i * 26 }));

    const usEast = nodes.filter((n) => n.group === "US" && n.lon >= -85)
      .sort((a, b) => (a.hub ? -1 : b.hub ? 1 : a.name.localeCompare(b.name)));
    usEast.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 868, ly: 246 + i * 26 }));

    const otherNodes = nodes.filter((n) => n.group === "OTHER").sort((a, b) => a.name.localeCompare(b.name));
    otherNodes.forEach((n, i) => Object.assign(pos.get(n.name), { lx: 480, ly: 64 + i * 24 }));

    return pos;
  }

  let mapLayers = null;

  function initMap(onClearSelection) {
    const svg = document.getElementById("radar-svg");
    svg.innerHTML = "";
    const bgLayer = svgEl("g");
    bgLayer.appendChild(svgEl("rect", { x: 30, y: 24, width: 908, height: 474, class: "map-frame" }));

    for (const lon of [100, 120, 140, 160, 180, -160, -140, -120, -100, -80]) {
      const [x] = proj(lon, 0);
      bgLayer.appendChild(svgEl("line", {
        x1: x, y1: 24, x2: x, y2: 498,
        class: lon === 180 ? "map-grid-eq" : "map-grid-line"
      }));
      const t = svgEl("text", { x, y: 17, "text-anchor": "middle", class: "map-deg" });
      t.textContent = lon === 180 ? "180°" : (lon > 0 ? lon + "°E" : Math.abs(lon) + "°W");
      bgLayer.appendChild(t);
    }

    for (const lat of [60, 50, 40, 30, 20, 10, 0, -10]) {
      const [, y] = proj(180, lat);
      bgLayer.appendChild(svgEl("line", {
        x1: 30, y1: y, x2: 938, y2: y,
        class: lat === 0 ? "map-grid-eq" : "map-grid-line"
      }));
      const t = svgEl("text", { x: 25, y: y + 3, "text-anchor": "end", class: "map-deg" });
      t.textContent = lat === 0 ? "0°" : (lat > 0 ? lat + "°N" : Math.abs(lat) + "°S");
      bgLayer.appendChild(t);
    }

    const [cx, cy] = proj(185, 25);
    for (const r of [85, 175, 270, 365]) {
      bgLayer.appendChild(svgEl("circle", { cx, cy, r, class: "radar-ring" }));
    }

    const landLayer = svgEl("g");
    for (const coords of window.__MODO_LANDMASSES__ || []) {
      landLayer.appendChild(svgEl("path", { d: polyPath(coords), class: "land" }));
    }

    const arcLayer = svgEl("g");
    const nodeLayer = svgEl("g");
    svg.appendChild(bgLayer);
    svg.appendChild(landLayer);
    svg.appendChild(arcLayer);
    svg.appendChild(nodeLayer);

    svg.addEventListener("click", (e) => {
      if (!e.target.closest(".node-g") && onClearSelection) onClearSelection();
    });

    mapLayers = { arcLayer, nodeLayer };
  }

  function renderMapNodes(state, callbacks) {
    if (!mapLayers || !state.latestStatus) return;
    const { arcLayer, nodeLayer } = mapLayers;
    arcLayer.innerHTML = "";
    nodeLayer.innerHTML = "";

    const nodes = state.latestStatus.nodes || [];
    if (nodes.length === 0) return;

    const layout = layoutNodes(nodes);
    const hub = nodes.find((n) => n.hub) || nodes[0];
    const hubPos = layout.get(hub.name) || { nx: 895, ny: 180 };
    const focus = state.hoveredNode || state.selectedNode;

    for (const n of nodes) {
      if (n.hub) continue;
      const p = layout.get(n.name);
      if (!p) continue;
      const d = arcPath(p.nx, p.ny, hubPos.nx, hubPos.ny);
      const isOff = n.status !== "online";
      const isAnom = Boolean(n.forecast && n.forecast.anomaly);
      const isAct = focus === n.name;
      const isDim = (state.activeRegion !== "all" && n.group !== state.activeRegion) ||
                    (focus && focus !== n.name && focus !== hub.name);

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

    const tagW = 66;
    const tagH = 17;

    for (const n of nodes) {
      const p = layout.get(n.name);
      if (!p) continue;
      const isOff = n.status !== "online";
      const isAnom = Boolean(n.forecast && n.forecast.anomaly);
      const isAct = focus === n.name;
      const isDim = (state.activeRegion !== "all" && n.group !== state.activeRegion && !n.hub) ||
                    (focus && focus !== n.name);

      const gCls = "node-g" + (isAct ? " active" : "") + (isOff ? " offline" : "") +
                   (isAnom && !isOff ? " anomaly" : "") + (isDim && !isAct ? " dimmed" : "");
      const grp = svgEl("g", { class: gCls });
      grp.dataset.node = n.name;

      const anchorX = p.lx < p.nx - 18 ? p.lx + tagW / 2 : (p.lx > p.nx + 18 ? p.lx - tagW / 2 : p.lx);
      grp.appendChild(svgEl("line", { x1: p.nx, y1: p.ny, x2: anchorX, y2: p.ly, class: "leader" }));

      const fillCol = isOff || isAnom ? "#df6547" : n.color;
      if (n.hub) {
        grp.appendChild(svgEl("circle", { cx: p.nx, cy: p.ny, r: 9.5, fill: "none", stroke: fillCol, "stroke-width": 0.9, opacity: 0.5 }));
        grp.appendChild(svgEl("polygon", {
          points: p.nx + "," + (p.ny - 5.2) + " " + (p.nx + 5.2) + "," + p.ny + " " + p.nx + "," + (p.ny + 5.2) + " " + (p.nx - 5.2) + "," + p.ny,
          fill: fillCol
        }));
      } else {
        grp.appendChild(svgEl("circle", { cx: p.nx, cy: p.ny, r: isAct ? 5.2 : 3.6, fill: fillCol, stroke: "#091012", "stroke-width": 1.1 }));
      }

      grp.appendChild(svgEl("rect", {
        x: p.lx - tagW / 2, y: p.ly - tagH / 2, width: tagW, height: tagH, rx: 1.5, class: "n-tag-bg"
      }));
      grp.appendChild(svgEl("circle", { cx: p.lx - tagW / 2 + 6, cy: p.ly, r: 2.2, fill: fillCol }));

      const tName = svgEl("text", { x: p.lx - tagW / 2 + 11, y: p.ly + 3.2, class: "n-tag-txt" });
      tName.textContent = n.name;
      grp.appendChild(tName);

      const tSub = svgEl("text", { x: p.lx + tagW / 2 - 4, y: p.ly + 3.1, "text-anchor": "end", class: "n-tag-sub" });
      if (isOff) tSub.textContent = "OFF";
      else if (n.hub) tSub.textContent = "HUB";
      else if (n.rtt_ms !== null) tSub.textContent = Math.round(n.rtt_ms) + "ms";
      else tSub.textContent = n.cpu_num !== null ? Math.round(n.cpu_num) + "%" : "--";
      grp.appendChild(tSub);

      grp.addEventListener("mouseenter", () => callbacks.onHover(n.name));
      grp.addEventListener("mouseleave", () => callbacks.onHover(null));
      grp.addEventListener("click", (e) => {
        e.stopPropagation();
        callbacks.onSelect(n.name);
      });

      nodeLayer.appendChild(grp);
    }
  }

  window.ModoMap = { initMap, renderMapNodes, svgEl };
})();
