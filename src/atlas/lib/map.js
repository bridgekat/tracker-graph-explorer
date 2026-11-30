/* The map: every declaration as a point, drawn by WebGL, with a 2D canvas over it for
   what is written or drawn between points (labels, the selection's edges).

   One camera and one coordinate system, the build's world units, in which every point
   takes about one square unit. Zooming is the only way in: a package's region is a disk
   or a ring of points, and as the points move apart on screen the labels of its areas,
   then its modules, then its declarations appear.

   This is not a component, for the same reason as src/lib/canvas.js: the shell owns
   the state and hands the map what to show; the map owns two canvases and redraws them
   when the camera or the selection changes. */

const K_MIN = 0.05, K_MAX = 80;
const PICK_PX = 8;               /* how near the pointer a point has to be */
const EDGE_CAP = 2500;           /* lines per direction; past it, bundles carry the rest */
const GRID = 2;                  /* world units per cell of the picking grid */

const VS = `#version 300 es
in vec2 a_xy;
in vec4 a_color;
uniform vec2 u_origin;
uniform float u_span;
uniform vec2 u_c;
uniform float u_k;
uniform vec2 u_o;
uniform vec2 u_view;
uniform float u_size;
uniform float u_alpha;
uniform vec4 u_tint;
out vec4 v_color;
void main() {
  vec2 w = u_origin + a_xy * u_span;
  vec2 p = (w - u_c) * u_k + u_o;
  gl_Position = vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
  gl_PointSize = u_size;
  v_color = u_tint.a > 0.0 ? u_tint : vec4(a_color.rgb, a_color.a * u_alpha);
}`;
const FS = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = dot(d, d);
  if (r > 1.0) discard;
  float a = v_color.a * smoothstep(1.0, 0.6, r);
  o = vec4(v_color.rgb * a, a);
}`;

/* ---------- colour ---------- */
function hsl(h, s, l) {
  s /= 100; l /= 100;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
/* Hue says which package, and for the large ones which area: the centre package takes
   the whole wheel by area, the toolchain is cool and grey, the project is warm, and the
   small packages each have one muted hue. */
export function palette(data, dark) {
  const { meta, areaOf } = data, M = meta.modules, P = meta.packages;
  const L = dark ? 62 : 46;
  const centre = P.findIndex((p) => p.region && p.region.type === "disk" && p.region.cx === 0 && p.region.cy === 0);
  const areas = new Map();                          /* area module -> [r, g, b] */
  const byPkg = P.map(() => []);
  for (let m = 0; m < M.name.length; m++) if (data.isArea[m]) byPkg[M.package[m]].push(m);
  byPkg.forEach((list, p) => {
    list.sort((a, b) => M.sub[b] - M.sub[a]);
    list.forEach((a, i) => {
      let c;
      if (p === centre) c = hsl((200 + i * 137.508) % 360, 58, L);
      else if (P[p].toolchain) c = hsl(212 + 14 * i, 14, dark ? 56 : 52);
      else if (P[p].project) c = hsl(38 - 14 * i, 92, dark ? 60 : 48);
      else c = hsl((110 + p * 47) % 360, 34, L);
      areas.set(a, c);
    });
  });
  const colors = new Uint8Array(4 * data.n);
  for (let r = 0; r < data.n; r++) {
    const c = areas.get(areaOf[data.moduleOf[r]]) || [0.5, 0.5, 0.5];
    colors[4 * r] = c[0] * 255; colors[4 * r + 1] = c[1] * 255; colors[4 * r + 2] = c[2] * 255;
    colors[4 * r + 3] = data.kind[r] === 1 ? 190 : 255;    /* theorems a little fainter */
  }
  return { colors, areaColor: (a) => areas.get(a) || [0.5, 0.5, 0.5] };
}
export const cssColor = ([r, g, b], a = 1) => `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;

export function createMap({ gl: glCanvas, overlay, data, on }) {
  const { meta, n } = data, W0 = meta.world;
  const gl = glCanvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error("This browser has no WebGL2, which the atlas needs to draw half a million points.");
  const ctx = overlay.getContext("2d");

  /* ---------- GL ---------- */
  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  const U = {};
  for (const u of ["u_origin", "u_span", "u_c", "u_k", "u_o", "u_view", "u_size", "u_alpha", "u_tint"])
    U[u] = gl.getUniformLocation(prog, u);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const xyBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, xyBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data.xy, gl.STATIC_DRAW);
  const aXY = gl.getAttribLocation(prog, "a_xy");
  gl.enableVertexAttribArray(aXY);
  gl.vertexAttribPointer(aXY, 2, gl.UNSIGNED_SHORT, true, 0, 0);
  const colorBuf = gl.createBuffer();
  const aColor = gl.getAttribLocation(prog, "a_color");
  gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
  gl.enableVertexAttribArray(aColor);
  gl.vertexAttribPointer(aColor, 4, gl.UNSIGNED_BYTE, true, 0, 0);
  const usesBuf = gl.createBuffer(), usedByBuf = gl.createBuffer();
  let usesCount = 0, usedByCount = 0;

  let colors = null, dark = false, ink = [0, 0, 0], plane = "#fff";
  function setTheme(isDark) {
    dark = isDark;
    colors = palette(data, dark);
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors.colors, gl.STATIC_DRAW);
    const cs = getComputedStyle(document.documentElement);
    plane = cs.getPropertyValue("--plane").trim() || (dark ? "#0b0b0b" : "#f1f1ee");
    ink = dark ? [1, 1, 1] : [0.04, 0.04, 0.04];
    dirty();
  }

  /* ---------- picking grid ---------- */
  const GW = Math.ceil(W0.span / GRID) + 1;
  const cellStart = new Int32Array(GW * GW + 1);
  const cellItems = new Uint32Array(n);
  const cellOf = (r) => Math.floor((data.xy[2 * r + 1] / 65535) * W0.span / GRID) * GW
    + Math.floor((data.xy[2 * r] / 65535) * W0.span / GRID);
  for (let r = 0; r < n; r++) cellStart[cellOf(r) + 1]++;
  for (let c = 0; c < GW * GW; c++) cellStart[c + 1] += cellStart[c];
  {
    const fillAt = cellStart.slice(0, GW * GW);
    for (let r = 0; r < n; r++) cellItems[fillAt[cellOf(r)]++] = r;
  }
  /* every point in a world rectangle, by cell */
  function* inRect(wx0, wy0, wx1, wy1) {
    const gx0 = Math.max(0, Math.floor((wx0 - W0.x0) / GRID)), gx1 = Math.min(GW - 1, Math.floor((wx1 - W0.x0) / GRID));
    const gy0 = Math.max(0, Math.floor((wy0 - W0.y0) / GRID)), gy1 = Math.min(GW - 1, Math.floor((wy1 - W0.y0) / GRID));
    for (let gy = gy0; gy <= gy1; gy++)
      for (let gx = gx0; gx <= gx1; gx++) {
        const c = gy * GW + gx;
        for (let j = cellStart[c]; j < cellStart[c + 1]; j++) yield cellItems[j];
      }
  }

  /* ---------- camera ---------- */
  const cam = { cx: 0, cy: 0, k: 1 };
  let Wpx = 1, Hpx = 1, dpr = 1, insetR = 0;
  const ox = () => (Wpx - insetR) / 2, oy = () => Hpx / 2;
  const toScreen = (wx, wy) => [(wx - cam.cx) * cam.k + ox(), (wy - cam.cy) * cam.k + oy()];
  const toWorld = (sx, sy) => [(sx - ox()) / cam.k + cam.cx, (sy - oy()) / cam.k + cam.cy];
  const clampK = (k) => Math.max(K_MIN, Math.min(K_MAX, k));
  function resize() {
    dpr = window.devicePixelRatio || 1;
    Wpx = glCanvas.clientWidth; Hpx = glCanvas.clientHeight;
    for (const c of [glCanvas, overlay]) { c.width = Math.round(Wpx * dpr); c.height = Math.round(Hpx * dpr); }
    dirty();
  }
  /* the k that fits a world box of the given size into the uncovered part of the window */
  const fitK = (w, h) => clampK(Math.min((Wpx - insetR) / w, Hpx / h) * 0.92);
  let anim = null;
  function flyTo(cx, cy, k, ms = 650) {
    const from = { ...cam }, t0 = performance.now();
    k = clampK(k);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) ms = 0;
    anim = (now) => {
      const t = ms ? Math.min(1, (now - t0) / ms) : 1;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      /* zoom in log space, and pan so the screen centre moves at an even pace on screen */
      cam.k = Math.exp(Math.log(from.k) + (Math.log(k) - Math.log(from.k)) * e);
      cam.cx = from.cx + (cx - from.cx) * e;
      cam.cy = from.cy + (cy - from.cy) * e;
      if (t >= 1) anim = null;
      return t < 1;
    };
    dirty();
  }
  const fit = (ms) => {
    const cx = W0.x0 + W0.span / 2, cy = W0.y0 + W0.span / 2;
    flyTo(cx, cy, fitK(W0.span, W0.span), ms);
  };
  const regionOf = (p) => meta.packages[p].region;
  function flyToRegion(p) {
    const R = regionOf(p);
    flyTo(R.cx, R.cy, fitK(2 * R.r2, 2 * R.r2));
  }
  function flyToPoint(r, k) {
    flyTo(data.x(r), data.y(r), Math.max(cam.k, k ?? 14));
  }
  function zoomAt(sx, sy, mult) {
    const [wx, wy] = toWorld(sx, sy);
    cam.k = clampK(cam.k * mult);
    cam.cx = wx - (sx - ox()) / cam.k;
    cam.cy = wy - (sy - oy()) / cam.k;
    anim = null;
    dirty();
  }

  /* ---------- what to show ---------- */
  let sel = -1, hover = -1, edges = null, names = null, groups = null;
  function setSelection(r, nb, groupList) {
    sel = r;
    edges = nb;
    groups = groupList || null;
    usesCount = nb ? nb.uses.length : 0;
    usedByCount = nb ? nb.usedBy.length : 0;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usesBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, nb ? nb.uses : new Uint32Array(0), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usedByBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, nb ? nb.usedBy : new Uint32Array(0), gl.DYNAMIC_DRAW);
    dirty();
  }
  const setNames = (list) => { names = list; dirty(); };
  const setInset = (px) => { insetR = px; dirty(); };

  /* ---------- drawing ---------- */
  let queued = false;
  function dirty() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(frame);
  }
  function frame(now) {
    queued = false;
    if (anim && anim(now)) dirty();
    drawPoints();
    drawOverlay();
    on.camera?.(cam);
  }
  const USES = [0.16, 0.47, 0.84, 1], USED_BY = [0.93, 0.45, 0.2, 1];
  function drawPoints() {
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.uniform2f(U.u_origin, W0.x0, W0.y0);
    gl.uniform1f(U.u_span, W0.span);
    gl.uniform2f(U.u_c, cam.cx, cam.cy);
    gl.uniform1f(U.u_k, cam.k * dpr);
    gl.uniform2f(U.u_o, ox() * dpr, oy() * dpr);
    gl.uniform2f(U.u_view, glCanvas.width, glCanvas.height);
    /* a point is about one world unit across; never smaller than a pixel, so a region
       seen from far away is a field of colour whose density is its size */
    const size = Math.max(1.2, Math.min(18, cam.k * 1.05)) * dpr;
    const selecting = sel >= 0;
    gl.uniform1f(U.u_size, size);
    gl.uniform1f(U.u_alpha, (selecting ? 0.28 : 1) * Math.min(1, 0.45 + cam.k * 0.4));
    gl.uniform4f(U.u_tint, 0, 0, 0, 0);
    gl.drawArrays(gl.POINTS, 0, n);
    if (!selecting) return;
    const big = Math.max(2.5 * dpr, size * 1.25);
    gl.uniform1f(U.u_size, big);
    gl.uniform4f(U.u_tint, ...USED_BY);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usedByBuf);
    gl.drawElements(gl.POINTS, usedByCount, gl.UNSIGNED_INT, 0);
    gl.uniform4f(U.u_tint, ...USES);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usesBuf);
    gl.drawElements(gl.POINTS, usesCount, gl.UNSIGNED_INT, 0);
  }

  const fontSans = (w, px) => `${w} ${px}px "IBM Plex Sans", system-ui, sans-serif`;
  const fontMono = (px) => `400 ${px}px "IBM Plex Mono", ui-monospace, monospace`;
  /* a label goes down only where no earlier one is */
  function placer() {
    const boxes = [];
    return (x, y, w, h) => {
      for (const b of boxes) if (x < b[2] && x + w > b[0] && y < b[3] && y + h > b[1]) return false;
      boxes.push([x, y, x + w, y + h]);
      return true;
    };
  }
  function text(s, x, y, font, color, align = "center") {
    ctx.font = font;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3.5;
    ctx.lineJoin = "round";
    ctx.strokeStyle = plane;
    ctx.strokeText(s, x, y);
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
  }
  const inkC = (a) => cssColor(ink, a);
  const last = (s) => s.slice(s.lastIndexOf(".") + 1);

  function drawOverlay() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, Wpx, Hpx);
    const free = placer();
    if (sel >= 0 && edges) drawEdges();
    const M = meta.modules;

    /* the selected and hovered declarations are always named */
    for (const r of [sel, hover]) {
      if (r < 0) continue;
      const [sx, sy] = toScreen(data.x(r), data.y(r));
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(5, Math.min(13, cam.k * 0.9)), 0, 2 * Math.PI);
      ctx.lineWidth = 2;
      ctx.strokeStyle = inkC(0.9);
      ctx.stroke();
      if (names) {
        const s = names[r];
        ctx.font = fontMono(12);
        const w = ctx.measureText(s).width;
        if (free(sx + 9, sy - 9, w + 4, 18)) text(s, sx + 10, sy, fontMono(12), inkC(1), "left");
      }
    }

    /* packages: always, above their region */
    meta.packages.forEach((p, i) => {
      const R = p.region;
      if (!R) return;
      const [sx, sy] = toScreen(R.cx, R.cy - R.r2);
      const label = p.toolchain ? "Lean core" : p.name;
      const size = R.r2 * cam.k > 60 ? 15 : 12;
      ctx.font = fontSans(600, size);
      const w = ctx.measureText(label).width;
      if (free(sx - w / 2, sy - 22, w, 18)) text(label, sx, sy - 13, fontSans(600, size), inkC(0.85));
    });

    /* areas and modules: the ones big enough on screen to be worth a name, broadest first */
    const cand = [];
    const [vx0, vy0] = toWorld(0, 0), [vx1, vy1] = toWorld(Wpx, Hpx);
    for (let m = 0; m < M.name.length; m++) {
      const s = M.size[m] * cam.k;
      if (s < 70 || !M.sub[m]) continue;
      if (!data.isArea[m] && !isUnderArea(m)) continue;
      const x = M.x[m], y = M.y[m];
      if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;
      cand.push(m);
    }
    cand.sort((a, b) => depthOf(a) - depthOf(b) || M.sub[b] - M.sub[a]);
    let budget = 140;
    for (const m of cand) {
      if (!budget) break;
      const [sx, sy] = toScreen(M.x[m], M.y[m]);
      const isArea = data.isArea[m] === 1;
      const label = isArea ? M.name[m] : last(M.name[m]);
      const font = isArea ? fontSans(600, 13) : fontSans(500, 11);
      ctx.font = font;
      const w = ctx.measureText(label).width;
      if (!free(sx - w / 2 - 2, sy - 8, w + 4, 16)) continue;
      text(label, sx, sy, font, inkC(isArea ? 0.8 : 0.62));
      budget--;
    }

    /* declarations, once points are far enough apart to be told apart: the most used first */
    if (names && cam.k >= 7) {
      const pts = [];
      for (const r of inRect(vx0, vy0, vx1, vy1)) pts.push(r);
      pts.sort((a, b) => data.weight[b] - data.weight[a]);
      let left = 120;
      ctx.font = fontMono(11);
      for (const r of pts) {
        if (!left) break;
        const [sx, sy] = toScreen(data.x(r), data.y(r));
        const s = last(names[r]);
        const w = ctx.measureText(s).width;
        if (!free(sx + 5, sy - 7, w + 4, 14)) continue;
        text(s, sx + 6, sy, fontMono(11), inkC(0.75), "left");
        left--;
      }
    }
  }
  const depthCache = new Int16Array(meta.modules.name.length).fill(-1);
  function depthOf(m) {
    if (depthCache[m] >= 0) return depthCache[m];
    const p = meta.modules.parent[m];
    return (depthCache[m] = p < 0 ? 0 : depthOf(p) + 1);
  }
  /* a module below its area (not one of the package-level roots above it) */
  const isUnderArea = (m) => data.areaOf[m] !== m && depthOf(m) > depthOf(data.areaOf[m]);

  function drawEdges() {
    const [sx, sy] = toScreen(data.x(sel), data.y(sel));
    const draw = (list, rgb) => {
      const shown = Math.min(list.length, EDGE_CAP);
      ctx.lineWidth = 1;
      ctx.strokeStyle = cssColor(rgb, Math.max(0.08, Math.min(0.55, 40 / Math.sqrt(shown + 1) / 10)));
      ctx.beginPath();
      /* past the cap, the rarest are drawn: they are the ones that say most */
      const pick = list.length > EDGE_CAP ? rarest(list, EDGE_CAP) : list;
      for (let j = 0; j < pick.length; j++) {
        const r = pick[j];
        const [tx, ty] = toScreen(data.x(r), data.y(r));
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
      }
      ctx.stroke();
    };
    draw(edges.usedBy, USED_BY);
    draw(edges.uses, USES);
    /* bundles: one line per area to where its neighbours are, as thick as there are many */
    if (!groups) return;
    for (const g of groups) {
      if (g.items.length <= 0 || (g.dir === "uses" ? edges.uses : edges.usedBy).length <= EDGE_CAP) continue;
      const [tx, ty] = toScreen(g.cx, g.cy);
      ctx.lineWidth = Math.min(14, 1 + Math.log2(g.items.length));
      ctx.strokeStyle = cssColor(g.dir === "uses" ? USES : USED_BY, 0.35);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      text(`${g.label} · ${g.items.length.toLocaleString("en-US")}`, tx, ty, fontSans(500, 11), inkC(0.9));
    }
  }
  const rarestCache = new WeakMap();
  function rarest(list, k) {
    if (rarestCache.has(list)) return rarestCache.get(list);
    const out = Uint32Array.from(list).sort((a, b) => data.weight[a] - data.weight[b] || a - b).subarray(0, k);
    rarestCache.set(list, out);
    return out;
  }

  /* ---------- picking ---------- */
  function pick(sx, sy, px = PICK_PX) {
    const [wx, wy] = toWorld(sx, sy);
    const rad = px / cam.k;
    let best = -1, bd = rad * rad;
    for (const r of inRect(wx - rad, wy - rad, wx + rad, wy + rad)) {
      const dx = data.x(r) - wx, dy = data.y(r) - wy, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
  /* the package whose region holds a world point */
  function regionAt(wx, wy) {
    return meta.packages.findIndex((p) => {
      const R = p.region;
      if (!R) return false;
      const d = Math.hypot(wx - R.cx, wy - R.cy);
      return d >= R.r1 && d <= R.r2;
    });
  }

  /* ---------- input ---------- */
  let drag = null;
  const pinch = new Map();
  overlay.addEventListener("pointerdown", (e) => {
    overlay.setPointerCapture(e.pointerId);
    pinch.set(e.pointerId, [e.offsetX, e.offsetY]);
    drag = { x: e.offsetX, y: e.offsetY, moved: false, cx: cam.cx, cy: cam.cy };
    anim = null;
  });
  overlay.addEventListener("pointermove", (e) => {
    if (pinch.has(e.pointerId) && pinch.size === 2) {
      const [a, b] = [...pinch.values()];
      const before = Math.hypot(a[0] - b[0], a[1] - b[1]);
      pinch.set(e.pointerId, [e.offsetX, e.offsetY]);
      const [c, d] = [...pinch.values()];
      const after = Math.hypot(c[0] - d[0], c[1] - d[1]);
      if (before > 0) zoomAt((c[0] + d[0]) / 2, (c[1] + d[1]) / 2, after / before);
      drag = null;
      return;
    }
    if (drag && e.buttons) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) {
        cam.cx = drag.cx - dx / cam.k;
        cam.cy = drag.cy - dy / cam.k;
        dirty();
      }
      return;
    }
    const r = pick(e.offsetX, e.offsetY);
    if (r !== hover) { hover = r; dirty(); }
    on.hover?.(r, e.clientX, e.clientY);
  });
  const release = (e) => { pinch.delete(e.pointerId); };
  overlay.addEventListener("pointerup", (e) => {
    release(e);
    const d = drag;
    drag = null;
    if (!d || d.moved) return;
    const r = pick(e.offsetX, e.offsetY);
    if (r >= 0) { on.select?.(r); return; }
    /* a click on a region seen from far away goes into it */
    const [wx, wy] = toWorld(e.offsetX, e.offsetY);
    const p = regionAt(wx, wy);
    if (p >= 0 && regionOf(p).r2 * cam.k < 0.35 * Math.min(Wpx - insetR, Hpx)) { flyToRegion(p); return; }
    if (p < 0) on.select?.(-1);
  });
  overlay.addEventListener("pointercancel", release);
  overlay.addEventListener("pointerleave", () => { if (hover >= 0) { hover = -1; dirty(); on.hover?.(-1); } });
  overlay.addEventListener("wheel", (e) => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(e.offsetX, e.offsetY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0022)));
  }, { passive: false });
  overlay.addEventListener("dblclick", (e) => zoomAt(e.offsetX, e.offsetY, 2.5));
  new ResizeObserver(resize).observe(glCanvas);
  resize();
  fit(0);

  return {
    cam, setTheme, setSelection, setNames, setInset, fit, flyTo, flyToPoint, flyToRegion,
    zoomBy: (m) => zoomAt(ox(), oy(), m),
    toScreen, pick, dirty,
    areaColor: (a) => colors.areaColor(a),
  };
}
