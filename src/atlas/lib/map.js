/* The sky: every star and every project line, drawn by WebGL, with a 2D canvas over it for
   labels and the selection's edges.

   One camera and one coordinate system, the build's world units. Zooming is the only way
   in: as the stars move apart on screen the labels of a library's areas, then its modules,
   then its declarations appear.

   This is not a component, for the same reason as src/lib/canvas.js: the shell owns
   the state and hands the map what to show; the map owns two canvases and redraws them
   when the camera or the selection changes. */

const K_MAX = 80;
const PICK_PX = 8;               /* how near the pointer a point has to be */
const EDGE_CAP = 2500;           /* lines per direction; past it, bundles carry the rest */
const GRID = 2;                  /* world units per cell of the picking grid */

/* A star is a light, not a disc: a white centre and a glow in the colour of its part of the river
   that fades to nothing, both scaled by the radius its metrics give it (size.js). How bright it
   is, and how wide the halo around that, says its place in the dependencies (data.js, `glow`),
   and so do the rays of the strongest results. A definition is silver-white without halo or
   rays, and has a thin circle around it from near by.
   Where there is no room for a star by itself (ROOM) it is dust: a point of its galaxy's colour
   that is as much dimmer as the map is smaller, so that a galaxy is never brighter from afar.
   Light is added up in a half-float picture, and SKY_FS brings it into the range of the screen. */
const ROOM = 6;                  /* pixels a star keeps to the nearest brighter one, or it is dust */
const SILVER = "0.86, 0.89, 0.95";
const VS = `#version 300 es
in vec2 a_xy;
in vec4 a_color;
in float a_class;
in float a_radius;              /* in world units */
in float a_glow;                /* 0 to 1, and 2 for the main theorem */
in float a_kind;
in float a_spare;               /* to the nearest brighter star, in world units */
uniform vec2 u_origin;
uniform float u_span;
uniform vec2 u_c;
uniform float u_k;
uniform vec2 u_o;
uniform vec2 u_view;
uniform float u_dpr;
uniform float u_alpha;
uniform float u_most;           /* the widest sprite the GPU draws */
uniform float u_small;          /* below 1, the whole map is smaller than the sky it was made for */
uniform vec4 u_tint;
out vec3 v_light;
out vec3 v_core;
out float v_reach;              /* the sprite's radius, in star radii */
out float v_size;               /* a star radius, in pixels */
out float v_rays;
out float v_near;
out float v_ring;
out float v_soft;               /* how much light the glow has */
out vec2 v_halo;                /* its reach, in star radii, and its strength */
void main() {
  vec2 p = (u_origin + a_xy * u_span - u_c) * u_k + u_o;
  gl_Position = vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
  bool tint = u_tint.a > 0.0;       /* its alpha is the least radius, in pixels */
  bool river = a_class < 0.5, faint = a_class > 1.5 && a_class < 2.5, off = a_class > 2.5, notion = a_kind < 0.5;
  float k = u_k / u_dpr, g = min(a_glow, 1.0) * (notion ? 0.6 : 1.0), chief = a_glow > 1.5 ? 1.0 : 0.0;
  /* a star by itself, or dust whose light thins out as the stars crowd */
  float alone = smoothstep(ROOM, 1.5 * ROOM, a_spare * k), own = tint ? 1.0 : alone;
  float thin = min(0.5, 7.0 * k * k), dust = thin * (river ? 1.0 : off ? 0.4 : faint ? 0.12 : 0.5);
  float least = tint ? u_tint.a : mix(0.8, river ? 0.9 + 1.5 * g * g * u_small * u_small : off ? 0.7 : 0.75, own);
  float size = min(max(a_radius * u_k, least * u_dpr), u_most / 2.5), near = smoothstep(3.0, 14.0, size / u_dpr);
  float bright = river ? mix((notion ? 0.22 : 0.45) + 1.2 * g * g, 0.75 + 0.4 * g, near) : off ? 0.22 : faint ? 0.16 : mix(0.4, 0.6, near);
  float light = tint ? (u_tint.a < 1.0 ? mix(1.5 * thin, 1.0, alone) : 1.0) : mix(dust, bright * mix(0.5, 1.0, u_small), own) * u_alpha;
  vec3 hue = tint ? u_tint.rgb : mix(a_color.rgb, SILVER, notion ? 0.85 * own : 0.0);
  v_rays = tint || notion || !river ? 0.0 : own * smoothstep(0.45, 0.8, g) * u_small * u_small;
  v_near = near;
  v_ring = notion && !tint ? smoothstep(3.0, 6.0, size / u_dpr) : 0.0;
  v_soft = notion && !tint ? 0.45 : 1.0;
  /* the halo has a width on the screen, which shrinks with the map and grows a little on the way in */
  float halo = tint || !river || notion ? 0.0 : own * u_dpr * (chief > 0.0 ? 110.0 : 34.0 * g * g) * u_small * clamp(0.75 + 0.35 * log2(1.0 + 4.0 * k), 0.75, 2.2);
  if (chief > 0.0) { size = max(size, 3.0 * u_dpr * mix(0.6, 1.0, u_small)); light = 1.3 * u_alpha; v_near = 0.0; v_rays = 2.0; }
  v_size = size;
  v_reach = min(max(max(mix(5.0, 8.0, max(own * g, near)), v_rays > 0.0 ? 12.0 : 0.0), halo / size), u_most / (2.0 * size));
  v_halo = vec2(min(halo / size, v_reach), chief > 0.0 ? 0.75 : 0.5 * g);
  gl_PointSize = 2.0 * size * v_reach;
  /* a little deeper than the colour of the part: beside a white centre a pale glow looks white too */
  v_light = pow(hue, vec3(tint ? 1.0 : 1.25)) * light * (tint ? 1.0 : 1.0 + 0.3 * own);
  v_core = mix(hue, vec3(1.0), tint ? 0.35 : 0.97 * own) * light;
}`.replace(/ROOM/g, ROOM.toFixed(1)).replace("SILVER", `vec3(${SILVER})`);
const FS = `#version 300 es
precision highp float;
in vec3 v_light;
in vec3 v_core;
in float v_reach;
in float v_size;
in float v_rays;
in float v_near;
in float v_ring;
in float v_soft;
in vec2 v_halo;
out vec4 o;
void main() {
  vec2 q = (gl_PointCoord * 2.0 - 1.0) * v_reach;             /* in star radii */
  float r = length(q);
  if (r > v_reach) discard;
  float body = min(v_reach, 9.0), fade = max(0.0, 1.0 - r / body), end = max(0.0, 1.0 - r / v_reach);
  fade *= fade;
  float core = mix(5.0, 4.5, v_near) * exp(-mix(11.0, 30.0, v_near) * r * r);
  float glow = 1.3 * exp(-mix(4.0, 9.0, v_near) * r * r) + (0.85 * exp(-1.9 * r) + 0.13 * exp(-0.6 * r)) * fade * v_soft;
  if (v_halo.x > 0.0) { float h = r / v_halo.x; glow += v_halo.y * exp(-5.5 * h) * max(0.0, 1.0 - h); }
  float edge = (r - 2.3) / 0.11;                              /* the thin circle of a definition */
  glow += 0.2 * v_ring * exp(-edge * edge);
  /* the rays: white where they leave the star, thin however large it is */
  vec2 a = abs(q) * v_size, b = abs(q);
  float thin = 0.9 + 0.05 * v_size, far = v_rays > 1.5 ? 9.0 : 3.2;
  float rays = v_rays * end * end * (exp(-a.y * a.y / (thin * thin) - b.x / far) + exp(-a.x * a.x / (thin * thin) - b.y / far));
  o = vec4(v_core * (core + 0.3 * rays) + v_light * (glow + 0.45 * rays), 0.0);
}`;
/* The picture of all light, as an eye or a film shows it: bright light bends towards white
   instead of being cut off, so a crowd of stars keeps its colour. */
const SKY_VS = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;
const SKY_FS = `#version 300 es
precision highp float;
uniform sampler2D u_sky;
out vec4 o;
void main() {
  vec3 c = texelFetch(u_sky, ivec2(gl_FragCoord.xy), 0).rgb;
  float m = max(c.r, max(c.g, c.b)), t = 1.0 - exp(-1.25 * m);
  /* the hue is kept: cut off channel by channel, orange would turn yellow */
  c = mix(c * (t / max(m, 1e-5)), vec3(t), 0.75 * smoothstep(1.0, 5.0, m));
  o = vec4(c, t);      /* bright light hides the links behind it */
}`;
/* A project line. Its ink falls with its length on the map, and never to nothing. */
const LINE_VS = `#version 300 es
in vec2 a_xy;
in float a_ink;
uniform vec2 u_origin;
uniform float u_span;
uniform vec2 u_c;
uniform float u_k;
uniform vec2 u_o;
uniform vec2 u_view;
out float v_ink;
void main() {
  vec2 p = (u_origin + a_xy * u_span - u_c) * u_k + u_o;
  gl_Position = vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
  v_ink = a_ink;
}`;
const LINE_FS = `#version 300 es
precision mediump float;
in float v_ink;
uniform float u_alpha;
out vec4 o;
void main() { o = vec4(vec3(0.62, 0.75, 1.0) * v_ink * u_alpha, 0.0); }`;
/* a line is a pale thread, fainter the longer it is; one to another galaxy is fainter still */
const lineInk = (length) => Math.max(0.05, Math.min(0.4, 7 / length)), THREAD = 0.012, AT_GATE = 0.002;

/* ---------- colour ---------- */
/* OKLCH, in which equal lightness looks equally light whatever the hue */
export function oklch(L, C, h) {
  while (C > 0.02 && !inScreen(L, C, h)) C -= 0.005;      /* as much colour as a screen has */
  return linear(L, C, h).map((v) => Math.max(0, Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
}
const inScreen = (L, C, h) => linear(L, C, h).every((v) => v > -0.002 && v < 1.002);
function linear(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963 * a + 0.2158 * b) ** 3, m = (L - 0.1056 * a - 0.0639 * b) ** 3, s = (L - 0.0895 * a - 1.2915 * b) ** 3;
  return [4.0767 * l - 3.3077 * m + 0.2310 * s, -1.2684 * l + 2.6098 * m - 0.3413 * s, -0.0042 * l - 0.7034 * m + 1.7076 * s];
}
/* Colour is a part of the river, from the springs to the mouth, and a library area has the
   colour of the part that uses it unusually often. The five are light, and as far apart as they
   can be so, for full and for colour-blind vision (worst pair: OKLab distance 15.1 and 8.3).
   What belongs to the whole river, and Lean's core, is white. Inside a part each galaxy has its
   own tone and each module a step near it. A definition that is a star by itself is silver-white. */
export const PARTS = [[0.86, 0.14, 200], [0.74, 0.14, 245], [0.86, 0.07, 15], [0.74, 0.14, 50], [0.74, 0.14, 335]];
const NEUTRAL = [0.8, 0.02, 260];
/* the same in the dark between the stars, where pale red looks grey and orange looks brown */
const HAZE = [[0.8, 0.14, 200], [0.7, 0.14, 245], [0.72, 0.15, 8], [0.7, 0.16, 32], [0.7, 0.16, 335]];
const step = (i, salt) => ((i * salt) % 1) * 2 - 1;
export function palette(data) {
  const { meta } = data, G = meta.galaxies;
  const tone = (i, m) => {
    const g = G[i], [L, C, h] = PARTS[g ? g.part : -1] || NEUTRAL;
    const a = step(i + 1, 0.618034), b = m < 0 ? 0 : step(m + 1, 0.754878), c = m < 0 ? 0 : step(m + 1, 0.569840);
    /* past 50, orange turns to gold */
    return oklch(L + 0.015 * a + 0.035 * b, C, h === 50 ? h - 2 - a - c : h + 3 * a + 5 * c);
  };
  const colorOf = G.map((g, i) => tone(i, -1)), shades = new Map();
  const colors = new Uint8Array(4 * data.n);
  for (let r = 0; r < data.n; r++) {
    const m = data.moduleOf[r], key = data.galaxy[r] * 65536 + m;
    if (!shades.has(key)) shades.set(key, [...tone(data.galaxy[r], m).map((v) => v * 255), 255]);
    colors.set(shades.get(key), 4 * r);
  }
  return { colors, galaxyColor: (g) => colorOf[g], haze: (g) => oklch(...(HAZE[G[g].part] || NEUTRAL)), areaColor: (a) => colorOf[data.galaxyOf[a]] || [0.7, 0.75, 0.85] };
}
export const cssColor = ([r, g, b], a = 1) => `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;

export function createMap({ under, gl: glCanvas, overlay, data, on }) {
  const { meta, n } = data, W0 = meta.world;
  const gl = glCanvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error("This browser has no WebGL2, which the atlas needs to draw its stars.");
  const ctx = overlay.getContext("2d"), back = under.getContext("2d");
  const G = meta.galaxies;

  /* ---------- GL ---------- */
  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const program = (vs, fs, uniforms) => {
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    return { prog, U: Object.fromEntries(uniforms.map((u) => [u, gl.getUniformLocation(prog, u)])) };
  };
  const CAMERA = ["u_origin", "u_span", "u_c", "u_k", "u_o", "u_view", "u_alpha"];
  const { prog, U } = program(VS, FS, [...CAMERA, "u_dpr", "u_most", "u_small", "u_tint"]);
  const line = program(LINE_VS, LINE_FS, CAMERA);
  const sky = program(SKY_VS, SKY_FS, []);
  const most = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  /* where half floats cannot be drawn to, the light is cut off at white instead */
  const format = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float") ? gl.RGBA16F : gl.RGBA8;
  const skyFrame = gl.createFramebuffer(), noVao = gl.createVertexArray();
  let skyTex = null;
  function sizeSky() {
    gl.deleteTexture(skyTex);
    skyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, Math.max(1, glCanvas.width), Math.max(1, glCanvas.height));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, skyFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, skyTex, 0);
  }
  const attrib = (p, name, size, type, normalized, stride, offset) => {
    const a = gl.getAttribLocation(p, name);
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, size, type, normalized, stride, offset);
  };
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffer = (bytes) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
  };
  const colors = palette(data);
  buffer(data.xy);
  attrib(prog, "a_xy", 2, gl.UNSIGNED_SHORT, true, 0, 0);
  buffer(colors.colors);
  attrib(prog, "a_color", 4, gl.UNSIGNED_BYTE, true, 0, 0);
  /* the other theorems of the list shine too, though the main theorem does not use them */
  const listed = new Set(meta.finals);
  buffer(data.cls.map((c, r) => (listed.has(r) ? 0 : c)));
  attrib(prog, "a_class", 1, gl.UNSIGNED_BYTE, false, 0, 0);
  buffer(data.radius);
  attrib(prog, "a_radius", 1, gl.FLOAT, false, 0, 0);
  buffer(data.glow.map((g, r) => (r === meta.main ? 2 : listed.has(r) ? Math.max(g, 0.75) : g)));
  attrib(prog, "a_glow", 1, gl.FLOAT, false, 0, 0);
  buffer(data.kind);
  attrib(prog, "a_kind", 1, gl.UNSIGNED_BYTE, false, 0, 0);
  buffer(data.spare);
  attrib(prog, "a_spare", 1, gl.FLOAT, false, 0, 0);

  /* Where a link leaves galaxy a for galaxy b: on a's rim, on the side of b. */
  const gate = (a, b) => {
    const A = G[a], B = G[b], d = Math.hypot(A.x - B.x, A.y - B.y) || 1;
    return [A.x + ((B.x - A.x) / d) * A.r * 0.9, A.y + ((B.y - A.y) / d) * A.r * 0.9];
  };
  /* The lines. One inside a galaxy is straight. One between two galaxies runs to the gate of
     its galaxy, along the link that all such lines share, and from the other gate to its
     other star, so that no line crosses the dark on its own. The main current follows them:
     from each gathered declaration down the river to its gatherer, as a line that keeps near
     the middle of the river.
     Each end is x and y as u16 and the line's ink as a float. */
  const lineVao = gl.createVertexArray();
  gl.bindVertexArray(lineVao);
  let lineEnds = 0, currentEnds = 0;
  const mid = meta.river, D = mid.length - 1;
  /* the nearest place on the middle of the river to a star */
  const placeOf = (r) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i <= D; i++) { const d = (mid[i][0] - data.x(r)) ** 2 + (mid[i][1] - data.y(r)) ** 2; if (d < bd) { bd = d; best = i; } }
    return best;
  };
  const between = (list, t) => { const i = Math.min(D - 1, Math.floor(t)), f = t - i; return [0, 1].map((k) => list[i][k] * (1 - f) + list[i + 1][k] * f); };
  const ease = (t) => t * t * (3 - 2 * t);
  function stream(a, b) {
    const [bx, by, ax, ay] = [data.x(b), data.y(b), data.x(a), data.y(a)];
    if (data.galaxy[a] === data.galaxy[b]) return [[bx, by], [ax, ay]];
    const i0 = placeOf(b), i1 = placeOf(a), steps = 14 + Math.round(Math.abs(i1 - i0) / 3);
    /* how far each end is from the middle, which fades away from the ends */
    const b0 = [bx - mid[i0][0], by - mid[i0][1]], a0 = [ax - mid[i1][0], ay - mid[i1][1]], out = [];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, [x, y] = between(mid, i0 + ease(t) * (i1 - i0)), p = (1 - t) ** 3, q = t ** 3, r = 0.12 * (1 - p - q);
      out.push([x + (p + r) * b0[0] + (q + r) * a0[0], y + (p + r) * b0[1] + (q + r) * a0[1]]);
    }
    return out;
  }
  {
    const L = data.lines, g = (r) => data.galaxy[r], C = data.current, streams = [];
    for (let e = 0; e < L.length; e += 2) lineEnds += g(L[e]) === g(L[e + 1]) ? 2 : 4;
    const plain = lineEnds, greatest = Math.log(Math.max(2, ...C.filter((_, j) => j % 3 === 2)));
    for (let e = 0; e < C.length; e += 3) streams.push([stream(C[e], C[e + 1]), Math.log(C[e + 2]) / greatest]);
    for (const [s] of streams) currentEnds += 2 * (s.length - 1);
    lineEnds = plain + currentEnds;
    const bytes = new ArrayBuffer(8 * lineEnds), xy = new Uint16Array(bytes), ink = new Float32Array(bytes);
    let v = 0;
    const end = (x, y, i) => {
      xy[4 * v] = Math.round(((x - W0.x0) / W0.span) * 65535); xy[4 * v + 1] = Math.round(((y - W0.y0) / W0.span) * 65535);
      ink[2 * v++ + 1] = i;
    };
    for (let e = 0; e < L.length; e += 2) {
      const a = L[e], b = L[e + 1], ga = g(a), gb = g(b);
      if (ga === gb) {
        const i = lineInk(Math.hypot(data.x(a) - data.x(b), data.y(a) - data.y(b)));
        end(data.x(a), data.y(a), i); end(data.x(b), data.y(b), i);
      } else {
        end(data.x(a), data.y(a), THREAD); end(...gate(ga, gb), AT_GATE);
        end(...gate(gb, ga), AT_GATE); end(data.x(b), data.y(b), THREAD);
      }
    }
    for (const [s, part] of streams) {
      const i = 0.012 + 0.75 * part ** 4;
      for (let k = 1; k < s.length; k++) { end(...s[k - 1], i); end(...s[k], i); }
    }
    lineEnds = plain;
    buffer(bytes);
    attrib(line.prog, "a_xy", 2, gl.UNSIGNED_SHORT, true, 8, 0);
    attrib(line.prog, "a_ink", 1, gl.FLOAT, false, 8, 4);
  }
  const usesBuf = gl.createBuffer(), usedByBuf = gl.createBuffer();
  let usesCount = 0, usedByCount = 0;

  const ink = [0.9, 0.93, 1], plane = "#05070f";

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
  const wholeK = () => Math.min((Wpx - insetR) / W0.w, Hpx / W0.h) * 0.92;      /* the whole map in view */
  const clampK = (k) => Math.max(wholeK() / 2, Math.min(K_MAX, k));
  /* 1, or less when the map is smaller than its titles and halos were given room for */
  const small = () => Math.min(1, cam.k / (0.8 * W0.k));
  function resize() {
    dpr = window.devicePixelRatio || 1;
    Wpx = glCanvas.clientWidth; Hpx = glCanvas.clientHeight;
    for (const c of [under, glCanvas, overlay]) { c.width = Math.round(Wpx * dpr); c.height = Math.round(Hpx * dpr); }
    sizeSky();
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
  const fit = (ms) => flyTo(W0.x0 + W0.w / 2, W0.y0 + W0.h / 2, fitK(W0.w, W0.h), ms);
  function flyToRegion(p) {
    const R = meta.packages[p].region;
    flyTo(R.cx, R.cy, fitK(2 * R.r, 2 * R.r));
  }
  function flyToGalaxy(g) {
    const r = Math.max(G[g].r, 25);
    flyTo(G[g].x, G[g].y, fitK(2.3 * r, 2.3 * r));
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
    drawUnder();
    drawPoints();
    drawOverlay();
    on.camera?.(cam);
  }
  const USES = [0.3, 0.62, 1, 1], USED_BY = [1, 0.38, 0.62, 1];
  /* ---------- behind the stars: each galaxy's glow, and the links between galaxies ---------- */
  let focus = -1;                           /* the galaxy the pane speaks of */
  function setFocus(g) { focus = g; dirty(); }
  /* every link is drawn, faintly; those of the galaxy in focus stand out */
  /* each link bows to the side, and as far, as keeps it clearest of the other galaxies */
  for (const l of meta.links) {
    const [x0, y0] = gate(l.a, l.b), [x1, y1] = gate(l.b, l.a), len = Math.hypot(x1 - x0, y1 - y0);
    let best = Infinity;
    for (const bow of [0.1, -0.1, 0.2, -0.2, 0.32, -0.32, 0.45, -0.45, 0.6, -0.6]) {
      let cost = 0.15 * Math.abs(bow) * len;
      const mx = (x0 + x1) / 2 - (y1 - y0) * bow, my = (y0 + y1) / 2 + (x1 - x0) * bow;
      for (let t = 0.04; t < 1; t += 0.04) {
        const x = (1 - t) ** 2 * x0 + 2 * t * (1 - t) * mx + t * t * x1, y = (1 - t) ** 2 * y0 + 2 * t * (1 - t) * my + t * t * y1;
        for (let j = 0; j < G.length; j++) if (j !== l.a && j !== l.b) cost += Math.max(0, 1.1 * G[j].r - Math.hypot(x - G[j].x, y - G[j].y)) * 0.04 * len / 40;
      }
      if (cost < best) { best = cost; l.bow = bow; }
    }
  }
  const own = G.filter((g) => g.project), riverWide = 1.5 * Math.sqrt(own.reduce((a, g) => a + g.r * g.r, 0) / Math.max(1, own.length));
  const riverColor = mid.map(([x, y]) => {
    /* the colour of the galaxies near it */
    const c = [0, 0, 0]; let all = 0;
    G.forEach((g, i) => { if (!g.project) return; const q = 1 / (1e4 + (g.x - x) ** 2 + (g.y - y) ** 2) ** 2; all += q; colors.haze(i).forEach((v, k) => { c[k] += q * v; }); });
    return c.map((v) => v / all);
  });
  const strongest = meta.links.length ? meta.links[0].count : 1;
  function drawUnder() {
    back.setTransform(dpr, 0, 0, dpr, 0, 0);
    back.globalCompositeOperation = "source-over";
    back.clearRect(0, 0, Wpx, Hpx);
    back.globalCompositeOperation = "lighter";
    back.globalAlpha = sel >= 0 ? 0.3 : 1;
    for (const l of meta.links) {
      const mine = focus >= 0 && (l.a === focus || l.b === focus);
      const strong = mine;
      /* from rim to rim, bowed a little so that links do not lie on each other */
      const [x0, y0] = toScreen(...gate(l.a, l.b)), [x1, y1] = toScreen(...gate(l.b, l.a));
      const part = Math.sqrt(l.count / strongest), bow = l.bow;
      back.beginPath();
      back.moveTo(x0, y0);
      back.quadraticCurveTo((x0 + x1) / 2 - (y1 - y0) * bow, (y0 + y1) / 2 + (x1 - x0) * bow, x1, y1);
      back.lineWidth = strong ? 0.8 + 1.6 * part : 0.5;
      const grad = back.createLinearGradient(x0, y0, x1, y1);
      const [from, to] = mine ? (l.a === focus ? [USES, USES] : [USED_BY, USED_BY]) : [colors.galaxyColor(l.a), colors.galaxyColor(l.b)];
      const a = strong ? 0.14 + 0.4 * part : 0.018;
      grad.addColorStop(0, cssColor(from, a)); grad.addColorStop(1, cssColor(to, a));
      back.strokeStyle = grad;
      back.stroke();
    }
    back.globalAlpha = 1;
    /* a link passes behind a galaxy, not over it */
    back.globalCompositeOperation = "destination-out";
    for (const g of G) {
      const [x, y] = toScreen(g.x, g.y), r = 0.95 * g.r * cam.k;
      if (r < 3 || x + r < 0 || y + r < 0 || x - r > Wpx || y - r > Hpx) continue;
      const hide = back.createRadialGradient(x, y, 0, x, y, r);
      hide.addColorStop(0, "rgba(0,0,0,1)"); hide.addColorStop(0.8, "rgba(0,0,0,1)"); hide.addColorStop(1, "rgba(0,0,0,0)");
      back.fillStyle = hide;
      back.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    back.globalCompositeOperation = "lighter";
    /* the river: a soft band of light down its middle, in the colours of its parts */
    const bandR = riverWide * cam.k;
    for (let i = 0; i <= D; i += 4) {
      const [x, y] = toScreen(...mid[i]);
      if (x + bandR < 0 || y + bandR < 0 || x - bandR > Wpx || y - bandR > Hpx) continue;
      const c = riverColor[i], a = 0.075 * (sel >= 0 || focus >= 0 ? 0.5 : 1), grad = back.createRadialGradient(x, y, 0, x, y, bandR);
      grad.addColorStop(0, cssColor(c, a)); grad.addColorStop(0.5, cssColor(c, a * 0.4)); grad.addColorStop(1, cssColor(c, 0));
      back.fillStyle = grad;
      back.fillRect(x - bandR, y - bandR, 2 * bandR, 2 * bandR);
    }
    G.forEach((g, i) => {
      const [x, y] = toScreen(g.x, g.y), r = 1.25 * g.r * cam.k;
      if (r < 3 || x + r < 0 || y + r < 0 || x - r > Wpx || y - r > Hpx) return;
      const a = (g.project ? 0.27 : 0.16) * Math.min(1, 260 / r) * (focus >= 0 && focus !== i ? 0.5 : 1), c = colors.haze(i);
      const grad = back.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, cssColor(c, a)); grad.addColorStop(0.45, cssColor(c, a * 0.4)); grad.addColorStop(1, cssColor(c, 0));
      back.fillStyle = grad;
      back.fillRect(x - r, y - r, 2 * r, 2 * r);
    });
  }
  function setCamera(u) {
    gl.uniform2f(u.u_origin, W0.x0, W0.y0);
    gl.uniform1f(u.u_span, W0.span);
    gl.uniform2f(u.u_c, cam.cx, cam.cy);
    gl.uniform1f(u.u_k, cam.k * dpr);
    gl.uniform2f(u.u_o, ox() * dpr, oy() * dpr);
    gl.uniform2f(u.u_view, glCanvas.width, glCanvas.height);
  }
  function drawPoints() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, skyFrame);
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);             /* light adds up */
    const selecting = sel >= 0;
    gl.useProgram(line.prog);
    gl.bindVertexArray(lineVao);
    setCamera(line.U);
    /* a line keeps its width on screen while the stars shrink, so it dims as they do */
    gl.uniform1f(line.U.u_alpha, ((selecting ? 0.5 : 1) * Math.max(0.14, Math.min(0.9, cam.k * 0.9))) * Math.max(0.15, Math.min(1, cam.k / 0.6)));
    gl.drawArrays(gl.LINES, 0, lineEnds);
    gl.uniform1f(line.U.u_alpha, (selecting ? 0.25 : 1) * small() ** 1.5);
    gl.drawArrays(gl.LINES, lineEnds, currentEnds);
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    setCamera(U);
    gl.uniform1f(U.u_dpr, dpr);
    gl.uniform1f(U.u_most, most);
    gl.uniform1f(U.u_small, small());
    gl.uniform1f(U.u_alpha, selecting ? 0.2 : 1);
    gl.uniform4f(U.u_tint, 0, 0, 0, 0);
    gl.drawArrays(gl.POINTS, 0, n);
    if (selecting) drawNeighbours();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.useProgram(sky.prog);
    gl.bindVertexArray(noVao);
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function drawNeighbours() {
    const least = (count) => (count > 500 ? 0.8 : 1.8);     /* below 1 pixel, as many: those without room are dust too */
    gl.uniform4f(U.u_tint, USED_BY[0], USED_BY[1], USED_BY[2], least(usedByCount));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usedByBuf);
    gl.drawElements(gl.POINTS, usedByCount, gl.UNSIGNED_INT, 0);
    gl.uniform4f(U.u_tint, USES[0], USES[1], USES[2], least(usesCount));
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
  function wrap(s, width) {
    const out = [];
    for (const word of s.split(" ")) {
      const line = out.length ? out[out.length - 1] + " " + word : word;
      if (out.length && ctx.measureText(line).width <= width) out[out.length - 1] = line;
      else out.push(word);
    }
    return out;
  }
  const inkC = (a) => cssColor(ink, a);
  const finalGalaxies = new Set(meta.finals.map((r) => data.galaxy[r]));
  const last = (s) => s.slice(s.lastIndexOf(".") + 1);

  function drawOverlay() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, Wpx, Hpx);
    const free = placer();
    if (sel >= 0 && edges) drawEdges(free);
    const M = meta.modules;

    /* the selected and hovered declarations are always named */
    for (const r of [sel, hover]) {
      if (r < 0) continue;
      const [sx, sy] = toScreen(data.x(r), data.y(r));
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(5, data.radius[r] * cam.k + 3), 0, 2 * Math.PI);
      ctx.lineWidth = 2;
      ctx.strokeStyle = inkC(0.9);
      ctx.stroke();
      if (names) {
        const s = names[r];
        ctx.font = fontMono(12);
        const w = ctx.measureText(s).width;
        if (free(sx + 5 + data.radius[r] * cam.k, sy - 9, w + 4, 18)) text(s, sx + 9 + data.radius[r] * cam.k, sy, fontMono(12), inkC(1), "left");
      }
    }

    /* the unused libraries: names in the dark */
    for (const u of small() < 0.99 ? [] : meta.unused) {
      const [sx, sy] = toScreen(u.x, u.y);
      ctx.font = fontSans(500, 12);
      const w = ctx.measureText(u.name).width;
      const dy = [0, -17, 17, -34, 34].find((d) => free(sx - w / 2, sy + d - 8, w, 16));
      if (dy !== undefined) text(u.name, sx, sy + dy, fontSans(500, 12), inkC(0.38));
    }
    /* galaxies: the title of each that is large enough on screen */
    const title = (g) => g.title || last(g.name);
    G.map((g, i) => i).filter((i) => (G[i].project && (G[i].count >= 10 || finalGalaxies.has(i) || G[i].r * cam.k > 8)) || (G[i].count > 100 && G[i].r * cam.k > 5 && small() > 0.99) || i === focus)
      .sort((a, b) => G[b].project - G[a].project || G[b].count - G[a].count)
      .forEach((i) => {
        const g = G[i], near = g.r * cam.k;
        if (near > 1.2 * Hpx) return;
        const [sx, top] = toScreen(g.x, g.y - g.r), low = toScreen(g.x, g.y + g.r)[1];
        const px = g.project ? Math.max(11, Math.min(19, 8.5 + near * 0.06)) : Math.max(11, Math.min(15, 8 + near * 0.06)), font = fontSans(600, px);
        ctx.font = font;
        const lines = wrap(title(g), g.project ? Math.max(112, 1.7 * near) : 400), w = Math.max(...lines.map((s) => ctx.measureText(s).width));
        const h = lines.length * (px + 2);
        /* above the galaxy, below it or beside it, where no other galaxy is if it can be */
        const mid = (top + low + h) / 2, spots = [[sx, low + h + 2], [sx, top], [sx + near + w / 2, mid], [sx - near - w / 2, mid]];
        const clear = ([x, y]) => G.every((o, j) => {
          if (j === i || o.project !== g.project) return true;
          const [ux, uy] = toScreen(o.x, o.y), dx = Math.max(0, Math.abs(ux - x) - w / 2), dy = Math.max(0, Math.abs(uy - y + h / 2) - h / 2);
          return Math.hypot(dx, dy) > (small() < 0.99 ? 0.5 : 0.85) * o.r * cam.k;
        });
        /* on a small map a title is under its galaxy or nowhere */
        const spot = [...spots.slice(0, small() < 0.99 ? 1 : 4).filter(clear), ...(near > 160 || i === focus ? [...spots, [sx, mid]] : [])].find(([x, y]) => free(x - w / 2, y - h - 1, w, h));
        if (!spot) return;
        const [tx, sy] = spot;
        lines.forEach((s, k) => text(s, tx, sy - h + (k + 0.5) * (px + 2), font, inkC(g.project ? 0.86 : 0.5)));
      });
    /* the theorems the project is for: always, each beside its star or on the nearest free
       line, with a thin rule back to it */
    for (const r of names ? (cam.k * 95 < 14 ? meta.finals.slice(0, 1) : meta.finals) : []) {
      if (r === sel || r === hover) continue;
      const [sx, sy] = toScreen(data.x(r), data.y(r)), full = last(names[r]);
      const s = full.length > 24 ? full.slice(0, 23) + "…" : full;
      const chief = r === meta.main, font = fontMono(chief ? 14 : 11);
      ctx.font = font;
      const w = ctx.measureText(s).width;
      for (let k = 0; k < 24; k++) {
        const y = sy + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 15, x = sx + 16 + w > Wpx - insetR - 8 ? sx - 16 - w : sx + 16;
        if (!free(x - 2, y - 7, w + 4, 14)) continue;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(x < sx ? x + w + 3 : x - 3, y);
        ctx.lineWidth = 0.7; ctx.strokeStyle = "rgba(200,215,255,.5)"; ctx.stroke();
        text(s, x, y, font, chief ? "#fff" : "rgb(236,241,255)", "left");
        break;
      }
    }

    /* each library over its galaxies */
    meta.packages.forEach((p) => {
      if (!p.region || p.region.r * cam.k < 40 || p.count < 1000) return;
      const [sx, sy] = toScreen(p.region.cx, p.region.top), font = fontSans(600, 17);
      ctx.font = font;
      const w = ctx.measureText(p.name).width;
      const up = [37, 57, 77, 97].find((d) => free(sx - w / 2, sy - d - 11, w, 22));
      if (up) text(p.name, sx, sy - up, font, inkC(0.5));
    });

    /* modules: the ones big enough on screen to be worth a name, broadest first */
    const cand = [];
    const [vx0, vy0] = toWorld(0, 0), [vx1, vy1] = toWorld(Wpx, Hpx);
    for (let m = 0; m < M.name.length; m++) {
      const s = M.size[m] * cam.k;
      if (s < 70 || cam.k < 1.4 || !M.sub[m]) continue;
      if (!isUnderArea(m)) continue;         /* galaxies have their titles */
      const x = M.x[m], y = M.y[m];
      if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;
      cand.push(m);
    }
    cand.sort((a, b) => depthOf(a) - depthOf(b) || M.sub[b] - M.sub[a]);
    let budget = 140;
    for (const m of cand) {
      if (!budget) break;
      const [sx, sy] = toScreen(M.x[m], M.y[m]);
      const label = last(M.name[m]), font = fontSans(500, 11);
      ctx.font = font;
      const w = ctx.measureText(label).width;
      if (!free(sx - w / 2 - 2, sy - 8, w + 4, 16)) continue;
      text(label, sx, sy, font, inkC(0.62));
      budget--;
    }

    /* the stars in view that glow most, once they are large enough on screen */
    if (names) {
      let left = cam.k < 0.5 ? 6 : cam.k < 2 ? 10 : 16;
      for (const r of byGlow) {
        if (!left || cam.k < 0.12 || (cam.k < 1 && data.glow[r] < 0.3)) break;
        const disc = data.radius[r] * cam.k;
        if (!data.glow[r] && disc < 4.5) break;
        const x = data.x(r), y = data.y(r);
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1 || r === sel || r === hover || meta.finals.includes(r)) continue;
        const [sx, sy] = toScreen(x, y), full = last(names[r]), s = full.length > 30 ? full.slice(0, 29) + "…" : full;
        ctx.font = fontMono(10.5);
        const w = ctx.measureText(s).width;
        if (!free(sx + disc + 3, sy - 7, w + 4, 14)) continue;
        text(s, sx + disc + 5, sy, fontMono(10.5), cssColor([0.86, 0.91, 1], 0.8), "left");
        left--;
      }
    }
    /* a red triangle on what is not fully proved, in every view */
    for (const r of meta.unproved) {
      const [x, y] = toScreen(data.x(r), data.y(r));
      if (x < -9 || y < -9 || x > Wpx + 9 || y > Hpx + 9) continue;
      ctx.beginPath(); ctx.moveTo(x, y - 8); ctx.lineTo(x + 8, y + 6); ctx.lineTo(x - 8, y + 6); ctx.closePath();
      ctx.fillStyle = "#ff2d2d"; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = "#fff"; ctx.stroke();
    }
  }
  /* first what glows most, then the rest by size */
  const byGlow = Uint32Array.from(data.radius.keys()).sort((a, b) => data.glow[b] - data.glow[a] || data.radius[b] - data.radius[a] || a - b);
  const bySize = Uint32Array.from(data.radius.keys()).sort((a, b) => data.radius[b] - data.radius[a] || a - b);
  const depthCache = new Int16Array(meta.modules.name.length).fill(-1);
  function depthOf(m) {
    if (depthCache[m] >= 0) return depthCache[m];
    const p = meta.modules.parent[m];
    return (depthCache[m] = p < 0 ? 0 : depthOf(p) + 1);
  }
  /* a module below its area (not one of the package-level roots above it) */
  const isUnderArea = (m) => data.areaOf[m] !== m && depthOf(m) > depthOf(data.areaOf[m]);

  function drawEdges(free) {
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
      const label = `${g.label} · ${g.items.length.toLocaleString("en-US")}`;
      ctx.font = fontSans(500, 11);
      const w = ctx.measureText(label).width;
      if (free(tx - w / 2, ty - 8, w, 16)) text(label, tx, ty, fontSans(500, 11), inkC(0.9));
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
  /* the star under the pointer, or the one whose rim is nearest within a few pixels */
  function pick(sx, sy, px = PICK_PX) {
    const [wx, wy] = toWorld(sx, sy);
    /* only a star by itself can be aimed at; the rest is galaxy */
    const near = cam.k < 1 ? 2 : px, rad = near / cam.k + data.radius[bySize[0]];
    let best = -1, bd = near / cam.k;
    for (const r of inRect(wx - rad, wy - rad, wx + rad, wy + rad)) {
      if (data.spare[r] * cam.k < ROOM) continue;
      const d = Math.hypot(data.x(r) - wx, data.y(r) - wy) - data.radius[r];
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
  /* the galaxy at a world point, or -1 */
  const galaxyAt = (wx, wy) => G.findIndex((g) => Math.hypot(wx - g.x, wy - g.y) <= Math.max(g.r, 12 / cam.k));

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
    /* a click elsewhere in a galaxy seen whole is a click on the galaxy */
    const g = galaxyAt(...toWorld(e.offsetX, e.offsetY));
    if (g < 0) on.select?.(-1);
    else if (G[g].r * cam.k < 0.8 * Math.min(Wpx - insetR, Hpx)) on.galaxy?.(g);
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
    cam, setFocus, flyToGalaxy, setSelection, setNames, setInset, fit, flyTo, flyToPoint, flyToRegion,
    zoomBy: (m) => zoomAt(ox(), oy(), m),
    toScreen, pick, dirty,
    areaColor: (a) => colors.areaColor(a), galaxyColor: (g) => colors.galaxyColor(g),
  };
}
