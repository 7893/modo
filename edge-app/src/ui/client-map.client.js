/* Responsive Atlantic-Centered World Node Map with Region Auto-Zoom & Ring Spread */
(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ALL_LAT_MAX = 58;
  const ALL_LAT_MIN = -10;
  // Standard signed longitude bands (-135W -> -65W -> +95E -> +155E):
  // Left 36% North America | Center 28% Atlantic + Europe/Africa | Right 36% Asia-Pacific
  const LON_MIN = -135;
  const BAND_US_END = -65;
  const BAND_MID_END = 95;
  const LON_MAX = 155;
  const U_US = 0.36;
  const U_MID = 0.64;

  const REGION_BOUNDS = {
    US: { lonMin: -130, lonMax: -66, latMin: 21, latMax: 52 },
    CN: { lonMin: 98, lonMax: 130, latMin: 14, latMax: 47 },
    SG: { lonMin: 92, lonMax: 120, latMin: -8, latMax: 18 },
    JP: { lonMin: 123, lonMax: 149, latMin: 27, latMax: 47 }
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

  function worldLonU(lon) {
    if (lon <= BAND_US_END) return ((lon - LON_MIN) / (BAND_US_END - LON_MIN)) * U_US;
    if (lon <= BAND_MID_END) return U_US + ((lon - BAND_US_END) / (BAND_MID_END - BAND_US_END)) * (U_MID - U_US);
    return U_MID + ((lon - BAND_MID_END) / (LON_MAX - BAND_MID_END)) * (1 - U_MID);
  }

  function makeProjector(region, W, H) {
    const box = REGION_BOUNDS[region];
    if (!box) {
      return function (lon, lat) {
        const u = worldLonU(lon);
        const v = (ALL_LAT_MAX - lat) / (ALL_LAT_MAX - ALL_LAT_MIN);
        return [Math.round(u * W * 10) / 10, Math.round(v * H * 10) / 10];
      };
    }
    const lonSpan = box.lonMax - box.lonMin;
    const latSpan = box.latMax - box.latMin;
    return function (lon, lat) {
      const u = (lon - box.lonMin) / lonSpan;
      const v = (box.latMax - lat) / latSpan;
      return [Math.round(u * W * 10) / 10, Math.round(v * H * 10) / 10];
    };
  }

  function polyPath(coords, proj) {
    return coords.map((pt, i) => {
      const [x, y] = proj(pt[0], pt[1]);
      return (i === 0 ? "M" : "L") + x + "," + y;
    }).join(" ") + " Z";
  }

  function arcPath(x1, y1, x2, y2, H) {
    const mx = (x1 + x2) / 2;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const lift = Math.min(H * 0.24, Math.max(18, dist * 0.14));
    const my = (y1 + y2) / 2 - lift;
    return "M" + x1 + "," + y1 + " Q" + mx.toFixed(1) + "," + my.toFixed(1) + " " + x2 + "," + y2;
  }

  function drawBaseMap(region, W, H) {
    const { svg, bgLayer, landLayer } = mapState;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    bgLayer.innerHTML = "";
    landLayer.innerHTML = "";

    const proj = makeProjector(region, W, H);
    const zoomed = Boolean(REGION_BOUNDS[region]);

    const lons = zoomed
      ? (region === "US" ? [-120, -110, -100, -90, -80, -70] : [100, 105, 110, 115, 120, 125, 130, 135, 140, 145])
      : [-120, -95, -70, 0, 60, 105, 125, 145];
    for (const lon of lons) {
      const [x] = proj(lon, 0);
      if (x < 18 || x > W - 18) continue;
      bgLayer.appendChild(svgEl("line", {
        x1: x, y1: 0, x2: x, y2: H,
        class: lon === 0 ? "map-grid-eq" : "map-grid-line"
      }));
      const t = svgEl("text", { x, y: H - 6, "text-anchor": "middle", class: "map-deg" });
      t.textContent = lon === 0 ? "0°" : (lon > 0 ? lon + "°E" : Math.abs(lon) + "°W");
      bgLayer.appendChild(t);
    }

    const lats = zoomed ? [50, 45, 40, 35, 30, 25, 20, 15, 10, 5, 0, -5] : [50, 40, 30, 20, 10, 0];
    for (const lat of lats) {
      const [, y] = proj(0, lat);
      if (y < 36 || y > H - 22) continue;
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
  }

  /* Spread nearby dots on a generous ring and solve tag box overlaps dynamically */
  function layoutNodes(nodes, region, W, H) {
    const proj = makeProjector(region, W, H);
    const zoomed = Boolean(REGION_BOUNDS[region]);
    const tagW = 70;
    const tagH = 18;
    const minY = 44;
    const maxY = H - 26;
    const minX = tagW / 2 + 8;
    const maxX = W - tagW / 2 - 8;

    const raw = nodes.map((n) => {
      const [bx, by] = proj(n.lon, n.lat);
      return { n, bx, by, nx: bx, ny: by, lx: bx, ly: by };
    });

    // Cluster dots closer than 22px and separate them generously on a ring
    const visited = new Set();
    for (let i = 0; i < raw.length; i++) {
      if (visited.has(i)) continue;
      const cluster = [raw[i]];
      visited.add(i);
      for (let j = i + 1; j < raw.length; j++) {
        if (visited.has(j)) continue;
        if (Math.hypot(raw[j].bx - raw[i].bx, raw[j].by - raw[i].by) < 22) {
          cluster.push(raw[j]);
          visited.add(j);
        }
      }
      if (cluster.length > 1) {
        cluster.sort((a, b) => (a.n.hub ? -1 : b.n.hub ? 1 : a.n.name.localeCompare(b.n.name)));
        const r = Math.min(34, 15 + cluster.length * 3.5);
        cluster.forEach((item, idx) => {
          const ang = -Math.PI / 2 + (idx / cluster.length) * Math.PI * 2;
          item.nx = Math.max(16, Math.min(W - 16, Math.round((item.bx + Math.cos(ang) * r) * 10) / 10));
          item.ny = Math.max(40, Math.min(H - 24, Math.round((item.by + Math.sin(ang) * r) * 10) / 10));
        });
      }
    }

    // Side-aware tag anchors matching Americas-left / Asia-right composition
    for (const item of raw) {
      const { n, nx, ny } = item;
      let dx = 56;
      let dy = 0;
      if (!zoomed) {
        if (n.group === "US") dx = n.lon < -105 ? (nx > 110 ? -54 : 56) : (n.lon < -85 ? -50 : 58);
        else if (n.group === "CN" || n.group === "SG") dx = -60;
        else if (n.group === "JP") dx = nx < W - 95 ? 58 : -58;
        else { dx = 0; dy = -22; }
      } else {
        dx = nx > W * 0.62 ? -60 : 60;
      }
      item.lx = Math.max(minX, Math.min(maxX, nx + dx));
      item.ly = Math.max(minY, Math.min(maxY, ny + dy));
    }

    // Iterative box collision resolution for visible tags
    const active = raw.filter((item) => !zoomed || item.n.group === region);
    for (let pass = 0; pass < 18; pass++) {
      let moved = false;
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const a = active[i];
          const b = active[j];
          const ox = (tagW + 6) - Math.abs(a.lx - b.lx);
          const oy = (tagH + 5) - Math.abs(a.ly - b.ly);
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
    const W = Math.max(480, Math.floor((canvas && canvas.clientWidth) || 1000));
    const H = Math.max(220, Math.floor((canvas && canvas.clientHeight) || 460));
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
    Object.assign(mapState, { svg, bgLayer, landLayer, arcLayer, nodeLayer });

    const { W, H } = measureSize();
    mapState.width = W;
    mapState.height = H;
    drawBaseMap("all", W, H);

    if (typeof ResizeObserver !== "undefined" && svg.parentElement) {
      new ResizeObserver(() => {
        const next = measureSize();
        if (next.W === mapState.width && next.H === mapState.height) return;
        mapState.width = next.W;
        mapState.height = next.H;
        drawBaseMap(mapState.region, next.W, next.H);
        if (mapState.lastRenderState && mapState.lastCallbacks) {
          renderMapNodes(mapState.lastRenderState, mapState.lastCallbacks);
        }
      }).observe(svg.parentElement);
    }
  }

  function renderMapNodes(state, callbacks) {
    if (!mapState.svg || !state.latestStatus) return;
    mapState.lastRenderState = state;
    mapState.lastCallbacks = callbacks;

    const region = state.activeRegion || "all";
    const { W, H } = measureSize();
    if (region !== mapState.region || W !== mapState.width || H !== mapState.height) {
      mapState.region = region;
      mapState.width = W;
      mapState.height = H;
      drawBaseMap(region, W, H);
    }

    const { arcLayer, nodeLayer } = mapState;
    arcLayer.innerHTML = "";
    nodeLayer.innerHTML = "";

    const nodes = state.latestStatus.nodes || [];
    if (nodes.length === 0) return;

    const zoomed = Boolean(REGION_BOUNDS[region]);
    const layout = layoutNodes(nodes, region, W, H);
    const hub = nodes.find((n) => n.hub) || nodes[0];
    const hubPos = layout.get(hub.name) || { nx: W * 0.3, ny: H * 0.35 };
    const focus = state.hoveredNode || state.selectedNode;

    for (const n of nodes) {
      if (n.hub) continue;
      if (zoomed && n.group !== region) continue;
      const p = layout.get(n.name);
      if (!p) continue;
      const d = arcPath(p.nx, p.ny, hubPos.nx, hubPos.ny, H);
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

    const tagW = 70;
    const tagH = 18;

    for (const n of nodes) {
      if (zoomed && n.group !== region) continue;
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

      const anchorX = p.lx < p.nx - 16 ? p.lx + tagW / 2 : (p.lx > p.nx + 16 ? p.lx - tagW / 2 : p.lx);
      grp.appendChild(svgEl("line", { x1: p.nx, y1: p.ny, x2: anchorX, y2: p.ly, class: "leader" }));

      const fillCol = isOff || isAnom ? "#df6547" : n.color;
      if (n.hub) {
        grp.appendChild(svgEl("circle", { cx: p.nx, cy: p.ny, r: 10.5, fill: "none", stroke: fillCol, "stroke-width": 1, opacity: 0.55 }));
        grp.appendChild(svgEl("polygon", {
          points: p.nx + "," + (p.ny - 5.6) + " " + (p.nx + 5.6) + "," + p.ny + " " + p.nx + "," + (p.ny + 5.6) + " " + (p.nx - 5.6) + "," + p.ny,
          fill: fillCol
        }));
      } else {
        grp.appendChild(svgEl("circle", {
          cx: p.nx, cy: p.ny, r: isAct ? 5.8 : (zoomed ? 5.0 : 4.3),
          fill: fillCol, stroke: "#091012", "stroke-width": 1.2
        }));
      }

      grp.appendChild(svgEl("rect", {
        x: p.lx - tagW / 2, y: p.ly - tagH / 2, width: tagW, height: tagH, rx: 2, class: "n-tag-bg"
      }));
      grp.appendChild(svgEl("circle", { cx: p.lx - tagW / 2 + 6.5, cy: p.ly, r: 2.5, fill: fillCol }));

      const tName = svgEl("text", { x: p.lx - tagW / 2 + 12, y: p.ly + 3.2, class: "n-tag-txt" });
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
      grp.addEventListener("click", (e) => { e.stopPropagation(); callbacks.onSelect(n.name); });

      nodeLayer.appendChild(grp);
    }
  }

  window.ModoMap = { initMap, renderMapNodes, svgEl };
})();
