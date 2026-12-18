/* MODO Shared Interactive SVG Multi-Line Chart, Formatting & Client i18n Utilities */
(function () {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const I18N = window.__MODO_I18N__ || { lang: "en", dict: {} };

  function t(key, vars) {
    let s = (I18N.dict && I18N.dict[key] !== undefined) ? I18N.dict[key] : key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) s = s.split("{" + k + "}").join(String(v));
    }
    return s;
  }

  function city(raw) {
    if (!raw) return "";
    const idx = raw.indexOf(" · ");
    const base = idx >= 0 ? raw.slice(0, idx) : raw;
    const suffix = idx >= 0 ? raw.slice(idx) : "";
    return ((I18N.dict && I18N.dict["city." + base]) || base) + suffix;
  }

  function setLang(next) {
    if (next !== "zh" && next !== "en") return;
    document.cookie = "modo_lang=" + next + "; Path=/; Max-Age=31536000; SameSite=Lax";
    const u = new URL(location.href);
    u.searchParams.delete("lang");
    location.assign(u.toString());
  }

  window.ModoI18n = { lang: I18N.lang || "en", t, city, setLang };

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
    const u = ["B", "K", "M", "G"];
    let v = Math.max(0, bps || 0);
    let i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + u[i];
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
    svg.ontouchstart = null;
    svg.ontouchmove = null;
    svg.ontouchend = null;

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
      svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", fill: "#768a86", "font-family": "var(--mono)", "font-size": 12.5 }, svg).textContent = opts.emptyText || t("chart.awaiting");
      return;
    }

    const minTs = Math.min(...allPts.map((p) => p.ts));
    const maxTs = Math.max(...allPts.map((p) => p.ts));
    const spanTs = Math.max(1, maxTs - minTs);

    let yMin = Math.min(...allPts.map((p) => p.v));
    let yMax = Math.max(...allPts.map((p) => p.v));
    const minSpan = opts.minSpan || (yMax <= 1 ? 1 : yMax * 0.1);
    if (yMax - yMin < minSpan) {
      const mid = (yMax + yMin) / 2;
      yMin = Math.max(0, mid - minSpan / 2);
      yMax = yMin + minSpan;
    } else {
      const vPad = (yMax - yMin) * 0.15;
      yMin = Math.max(0, yMin - vPad);
      yMax = yMax + vPad;
    }
    if (opts.clampMax !== undefined && opts.clampMax !== null && yMax > opts.clampMax) {
      yMax = opts.clampMax;
      yMin = Math.max(0, Math.min(yMin, yMax - minSpan));
    }
    const ySpan = Math.max(1e-6, yMax - yMin);

    const xOf = (ts) => pad.l + ((ts - minTs) / spanTs) * cw;
    const yOf = (v) => pad.t + ch - (Math.max(0, Math.min(1, (v - yMin) / ySpan))) * ch;

    for (let i = 0; i <= 3; i++) {
      const val = yMin + (ySpan * i) / 3;
      const y = yOf(val);
      svgEl("line", { x1: pad.l, y1: y.toFixed(1), x2: W - pad.r, y2: y.toFixed(1), stroke: "rgba(242,237,226,0.08)", "stroke-width": 0.7 }, svg);
      svgEl("text", { x: pad.l - 5, y: (y + 3.5).toFixed(1), "text-anchor": "end", fill: "#768a86", "font-family": "var(--mono)", "font-size": 11 }, svg).textContent = opts.fmtY ? opts.fmtY(val, ySpan) : Math.round(val);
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

    if (opts.nowTs && opts.nowTs > minTs && opts.nowTs < maxTs) {
      const nx = xOf(opts.nowTs);
      const remW = Math.max(0, W - pad.r - nx);
      svgEl("rect", { x: nx.toFixed(1), y: pad.t, width: remW.toFixed(1), height: ch, fill: "rgba(207,163,87,0.055)" }, svg);
      svgEl("line", { x1: nx.toFixed(1), y1: pad.t, x2: nx.toFixed(1), y2: pad.t + ch, stroke: "rgba(238,191,112,0.52)", "stroke-width": 0.9, "stroke-dasharray": "3 3" }, svg);
      const tight = remW < 58;
      svgEl("text", { x: (tight ? nx - 4 : nx + 4).toFixed(1), y: pad.t + 9, "text-anchor": tight ? "end" : "start", fill: "#eebf70", "font-family": "var(--mono)", "font-size": 9 }, svg).textContent = t("live.nowTo6h");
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
      let snapTs = targetTs, bestDist = Infinity;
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

    let touchTimer = null;
    const clearHover = () => {
      if (touchTimer) { clearTimeout(touchTimer); touchTimer = null; }
      guide.setAttribute("visibility", "hidden");
      hoverBox.classList.remove("show");
      for (const r of rendered) r.dot.setAttribute("visibility", "hidden");
    };

    svg.onmousemove = (e) => updateAtClientX(e.clientX);
    svg.onmouseleave = clearHover;
    svg.ontouchstart = (e) => { if (touchTimer) clearTimeout(touchTimer); if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
    svg.ontouchmove = (e) => { if (touchTimer) clearTimeout(touchTimer); if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
    svg.ontouchend = () => { if (touchTimer) clearTimeout(touchTimer); touchTimer = setTimeout(clearHover, 3500); };
  }

  window.ModoMiniChart = { drawMultiLine, fmtRate, fmtBytes, fmtClock, fmtBoot, esc };
})();
