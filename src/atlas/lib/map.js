/* The sky: every star and every project line, drawn by WebGL, with a 2D canvas over it for
   labels and the selection's edges.

   One camera and one coordinate system, the build's world units. Zooming is the only way
   in: as the stars move apart on screen the labels of a library's areas, then its modules,
   then its declarations appear.

   This is not a component, for the same reason as src/lib/canvas.js: the shell owns
   the state and hands the map what to show; the map owns two canvases and redraws them
   when the camera or the selection changes. */

import { source, flat, solid, streamer, nearest, arc } from "./shapes.js";
import { LOOK, families } from "./look.js";
import { GLSL_LAB, between, cssColor, hex, oklch } from "./colour.js";
import { cubicInOut, cubicOut } from "svelte/easing";
const K_MAX = 80;
const PICK_PX = 8;               /* how near the pointer a point has to be */
const EDGE_CAP = 2500;           /* lines per direction; past it, bundles carry the rest */

/* What the stars and the lines share: the camera, the shape, the water and the colours, and how a thing is placed on
   the screen. Its place is first flat and then in the shape (u_deep.z between); the view turns and tilts it and sees it
   in perspective. A thing the water has not reached is dark (wet); one under it wavers a little, slowly, as if seen
   through it, and the light on the floor of the water passes over it (play). */
const PLACE = `
uniform vec2 u_origin;
uniform float u_span;
uniform vec2 u_c;
uniform float u_k;
uniform vec2 u_o;
uniform vec2 u_view;
uniform vec4 u_turn;            /* cos and sin of the turn and of the tilt */
uniform vec4 u_deep;            /* the height looked at, the pixels to the viewer, how far from flat to the shape, how far the sea has lit the proof */
uniform vec4 u_flood;           /* the water: how far along it covers, its clock, how many pixels a thing under it wavers, how much light plays there */
uniform float u_cell;           /* the pixels of one cell of that light */
uniform float u_change;         /* how far a change of colours has come, 0 to 1 */
in vec3 a_p3;                   /* the place in the shape */
in float a_when;                /* how far along the proof, 0 to 1 */
float f, wet, under, play, seen;
${GLSL_LAB}
/* light on the floor of a pool: bright threads in a loose net that drifts */
float threads(vec2 p, float t) {
  p += 0.42 * vec2(sin(p.y * 1.7 + 0.45 * t), sin(p.x * 1.5 - 0.4 * t));
  p += 0.22 * vec2(sin(p.y * 3.1 - 0.55 * t + 1.0), sin(p.x * 2.9 + 0.5 * t + 2.0));
  float a = 1.0 - abs(sin(p.x * 2.1)), b = 1.0 - abs(sin(p.y * 2.1 + 1.3)), c = 1.0 - abs(sin((p.x - p.y) * 1.5 + 0.7));
  return pow(max(a, max(b, c)), 7.0);
}
vec3 shaped(vec2 flat2) { return mix(vec3(flat2, -u_deep.x), a_p3 - vec3(u_c, u_deep.x), u_deep.z); }
vec2 seenAt(vec3 q, vec2 flat2, float k, vec2 o) {
  vec2 d = vec2(q.x * u_turn.x - q.y * u_turn.y, q.x * u_turn.y + q.y * u_turn.x);
  float away = 1.0 - (d.y * u_turn.w + q.z * u_turn.z) * k * u_turn.w / u_deep.y;
  f = away < 0.12 ? 0.0 : 1.0 / away;
  wet = mix(1.0, 0.07, smoothstep(u_deep.w - 0.004, u_deep.w + 0.012, a_when));
  under = 1.0 - smoothstep(u_flood.x - 0.004, u_flood.x + 0.012, a_when);
  seen = 1.0 - 0.16 * under * smoothstep(0.0, 0.4, u_flood.x - a_when);
  vec2 cell = mix(flat2 + u_c, a_p3.xy, u_deep.z) * k / u_cell;
  float t = u_flood.y;
  vec2 waver = vec2(sin(1.9 * cell.y + 0.75 * t) + 0.45 * sin(4.3 * cell.y - 1.05 * t), cos(1.7 * cell.x - 0.7 * t) + 0.45 * cos(3.9 * cell.x + 1.15 * t)) / 1.45;
  play = under * u_flood.w * (0.7 * threads(cell, t) + 0.3 * threads(1.7 * cell + 3.1, 1.3 * t));
  return vec2(d.x, d.y * u_turn.z - q.z * u_turn.w) * k * f + o + under * u_flood.z * waver;
}`;
/* A star is a light, not a disc: a white centre and a glow in the colour of its cloud
   that fades to nothing, both scaled by the radius its metrics give it (size.js). How bright it
   is, and how wide the halo around that, says its place in the dependencies (data.js, `glow`),
   and so do the rays of the strongest results. A library star is a pale white light as bright as
   the proof uses it. A definition is silver-white without halo or
   rays, and has a thin circle around it from near by. On a light page light is ink:
   a star has a deep centre, a plain one is pale, and rays begin earlier, since a glow shows less there.
   Where there is no room for a star by itself (look.js) it is dust: a point of its galaxy's colour
   that is as much dimmer as the map is smaller, so that a galaxy is never brighter from afar.
   Light is added up in a half-float picture, and SKY_FS brings it into the range of the screen. */
const VS = `#version 300 es
in vec2 a_xy;
in vec4 a_color;
in vec3 a_was;                  /* the colour before a change of colours */
in float a_class;
in float a_radius;              /* in world units */
in float a_glow;                /* 0 to 1, and 2 for the main theorem */
in float a_kind;
in vec2 a_lib;                  /* a library star: its light by itself, and as dust */
in float a_spare;               /* to the nearest brighter star, in world units */
uniform float u_dpr;
uniform float u_alpha;
uniform float u_most;           /* the widest sprite the GPU draws */
uniform float u_small;          /* below 1, the whole map is smaller than the sky it was made for */
uniform vec4 u_tint;
uniform float u_rank;           /* 1 while a list is open: a_glow is then the light of its stars, a_radius their size in pixels */
uniform vec4 u_look;            /* the dust of the project and of the libraries, the room of a star, and 1 by day */
uniform vec3 u_silver;
out float v_ink;                /* how much there is of the two colours below, which a day sky needs */
out vec3 v_light;
out vec3 v_core;
out float v_reach;              /* the sprite's radius, in star radii */
out float v_size;               /* a star radius, in pixels */
out float v_rays;
out float v_near;
out float v_ring;
out float v_soft;               /* how much light the glow has */
out vec2 v_halo;                /* its reach, in star radii, and its strength */
in vec3 a_old;                  /* where the star was before the shape changed */
in float a_galaxy;
uniform float u_morph;          /* how far it has come, 0 to 1 */
uniform vec3 u_shift[CLOUDS];   /* what its cloud adds, to go round the middle of a nut */
${PLACE}
vec2 put(vec2 flat2, float k, vec2 o) {
  vec3 q = shaped(flat2);
  if (u_morph < 1.0) q = mix(a_old - vec3(u_c, u_deep.x), q, u_morph) + u_shift[int(a_galaxy)];
  return seenAt(q, flat2, k, o);
}
void main() {
  vec2 p = put(u_origin + a_xy * u_span - u_c, u_k, u_o);
  gl_Position = f == 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
  float kk = u_k * f;
  bool tint = u_tint.a > 0.0;       /* its alpha is the least radius, in pixels */
  bool ranked = u_rank > 0.5, river = ranked ? a_glow > 0.0 : a_class < 0.5, off = !ranked && a_class > 2.5, notion = !ranked && a_kind < 0.5 && (river || off);
  float k = kk / u_dpr, g = min(a_glow, 1.0) * (notion ? 0.6 : 1.0), chief = a_glow > 1.5 ? 1.0 : 0.0;
  /* a star by itself, or dust whose light thins out as the stars crowd */
  bool day = u_look.w > 0.5;
  float alone = smoothstep(u_look.z, 1.5 * u_look.z, a_spare * k), own = tint ? 1.0 : alone;
  float thin = min(day ? 0.15 : 0.5, 7.0 * k * k), dust = thin * (ranked ? (day ? 0.12 : 0.08) + 1.1 * g * g : river ? u_look.x : off ? 0.4 : a_lib.y * u_look.y);
  if (ranked && a_glow == 0.0 && a_class > 0.5 && a_class < 2.5) dust += 0.4 * thin * a_lib.y * u_look.y;      /* the libraries stay in sight */
  float least = tint ? u_tint.a : mix(day ? 1.5 : 0.8, river ? 0.9 + 1.5 * g * g * u_small * u_small : off ? 0.7 : 0.75, own);
  float size = min(ranked ? mix(min(a_radius, 0.8), a_radius, own) * u_dpr : max(a_radius * kk, least * u_dpr), u_most / 2.5), near = smoothstep(3.0, 14.0, size / u_dpr);
  float bright = ranked ? 0.06 + 1.6 * g * g : river ? mix((notion ? 0.22 : 0.45) + 1.2 * g * g, 0.75 + 0.4 * g, near) : off ? 0.22 : 0.07 + 2.2 * pow(a_lib.x, 1.3);
  if (day && !ranked) bright *= river ? mix(0.35 + 0.9 * g, 1.0, near) : off ? 0.4 : 1.1;
  float light = tint ? (u_tint.a < 1.0 ? mix(1.5 * thin, 1.0, alone) : 1.0) : mix(dust, bright * mix(0.5, 1.0, u_small), own) * u_alpha;
  vec3 hue = tint ? u_tint.rgb : mix(between(a_was, a_color.rgb, u_change), u_silver, notion ? 0.85 * own : 0.0);
  v_rays = tint || notion || !river ? 0.0 : own * smoothstep(day ? 0.3 : 0.45, day ? 0.6 : 0.8, g) * u_small * u_small;
  v_near = near;
  v_ring = !ranked && a_kind < 0.5 && !tint ? smoothstep(3.0, 6.0, size / u_dpr) : 0.0;
  v_soft = !ranked && a_kind < 0.5 && !tint ? 0.45 : 1.0;
  /* the halo has a width on the screen, which shrinks with the map and grows a little on the way in */
  float halo = tint || !river || notion ? 0.0 : own * u_dpr * (chief > 0.0 ? 110.0 : 34.0 * g * g) * u_small * clamp(0.75 + 0.35 * log2(1.0 + 4.0 * k), 0.75, 2.2);
  if (chief > 0.0) { size = max(size, 3.0 * u_dpr * mix(0.6, 1.0, u_small)); light = 1.3 * u_alpha; v_near = 0.0; v_rays = 2.0; }
  v_size = size;
  v_reach = min(max(max(mix(5.0, 8.0, max(own * g, near)), v_rays > 0.0 ? 12.0 : 0.0), halo / size), u_most / (2.0 * size));
  v_halo = vec2(min(halo / size, v_reach), chief > 0.0 ? 0.75 : 0.5 * g);
  gl_PointSize = 2.0 * size * v_reach;
  /* a little deeper than the colour of the cloud: beside a white centre a pale glow looks white too */
  v_light = pow(hue, vec3(tint ? 1.0 : 1.25)) * light * (tint ? 1.0 : 1.0 + 0.3 * own);
  v_core = mix(hue, vec3(1.0), tint ? 0.35 : 0.97 * own) * light;
  float fog = mix(1.0, clamp(f * f, 0.45, 1.15), u_turn.w);       /* what is further is fainter */
  fog *= a_color.a * wet * seen * (1.0 + play);      /* dark until the sea reaches it */
  light *= fog; v_light *= fog; v_core *= fog;
  v_ink = light;
  if (day) { float deep = river && !notion ? own : 0.0; v_light = pow(hue, vec3(1.0 + 0.5 * deep)) * light; v_core = pow(hue, vec3(1.0 + 1.6 * deep)) * light; }
}`;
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
in float v_ink;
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
  float c = core + 0.3 * rays, g = glow + 0.45 * rays;
  o = vec4(v_core * c + v_light * g, v_ink * (c + g));
}`;
/* The picture of all light, as an eye or a film shows it: bright light bends towards white
   instead of being cut off, so a crowd of stars keeps its colour. */
const SKY_VS = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;
const SKY_FS = `#version 300 es
precision highp float;
uniform sampler2D u_sky;
uniform vec2 u_show;            /* exposure, and 1 by day */
uniform sampler2D u_water;      /* how far the water bends what is behind it, in pixels, its tint and its highlights */
uniform vec4 u_sea;             /* the colour of the water, and 1 if there is some */
out vec4 o;
void main() {
  vec4 s = texelFetch(u_sky, ivec2(gl_FragCoord.xy), 0);
  if (u_sea.a > 0.5) {
    vec4 w = texelFetch(u_water, ivec2(gl_FragCoord.xy), 0);
    s = texture(u_sky, (gl_FragCoord.xy + clamp(w.xy, -9.0, 9.0)) / vec2(textureSize(u_sky, 0)));
    s += vec4(u_sea.rgb * w.z + (u_show.y > 0.5 ? u_sea.rgb : mix(u_sea.rgb, vec3(1.0), 0.6)) * w.w, w.z + w.w);
  }
  vec3 c = s.rgb;
  float m = max(c.r, max(c.g, c.b)), t = 1.0 - exp(-u_show.x * (u_show.y > 0.5 ? s.a : m));
  /* by day light is ink: its mean colour, a little deeper where there is much of it */
  if (u_show.y > 0.5) { o = vec4(c / max(s.a, 1e-5) * mix(1.0, 0.88, smoothstep(1.0, 6.0, s.a)) * t, t); return; }
  /* the hue is kept: cut off channel by channel, orange would turn yellow */
  o = vec4(mix(c * (t / max(m, 1e-5)), vec3(t), 0.75 * smoothstep(1.0, 5.0, m)), t);      /* bright light hides the links behind it */
}`;
/* A project line. Its ink falls with its length on the map, and never to nothing. */
const LINE_VS = `#version 300 es
in vec2 a_xy;
in float a_ink;
in vec4 a_tint;
in vec3 a_tintWas;              /* the colour before a change of colours */
uniform float u_stream;         /* how bright the streaks of the current are, while the river drifts */
out vec3 v_tint;
out float v_ink;
${PLACE}
vec2 put(vec2 flat2, float k, vec2 o) { return seenAt(shaped(flat2), flat2, k, o); }
void main() {
  vec2 p = put(u_origin + a_xy * u_span - u_c, u_k, u_o);
  gl_Position = f == 0.0 ? vec4(0.0 / 0.0) : vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
  v_ink = a_ink * mix(1.0, clamp(f * f, 0.45, 1.15), u_turn.w) * wet * seen * (1.0 + 0.5 * play);
  /* a streak: bright at its front, fading behind it, carried towards the main goal */
  float ph = fract(a_when * 16.0 - u_flood.y * 0.06);
  v_ink *= 1.0 + u_stream * smoothstep(0.0, 0.32, ph) * (1.0 - smoothstep(0.32, 0.36, ph));
  v_tint = between(a_tintWas, a_tint.rgb, u_change);
}`;
const LINE_FS = `#version 300 es
precision mediump float;
in float v_ink;
in vec3 v_tint;
uniform float u_alpha;
uniform vec4 u_line;            /* its alpha is how much of the own colour a line has */
out vec4 o;
void main() { o = vec4(mix(u_line.rgb, v_tint, u_line.a), 1.0) * v_ink * u_alpha; }`;
/* a line is a pale thread, fainter the longer it is; one to another galaxy is fainter still */
const lineInk = (length) => Math.max(0.05, Math.min(0.4, 7 / length)), THREAD = 0.012, AT_GATE = 0.002;

/* ---------- colour ---------- */
/* The colour of a cloud of the project is its place in Lean's module names (look.js), and each of its
   modules is a step near it. A definition that is a star by itself has no colour. The libraries are one
   pale grey, so that only their light differs. */
const NEUTRAL = [0.8, 0.02, 260];
const step = (i, salt) => ((i * salt) % 1) * 2 - 1;
/* by day more used is deeper: from a pale grey to a dark blue-grey */
export const shadeOfUse = (v) => oklch(0.84 - 0.52 * v ** 0.8, 0.012 + 0.045 * v, 258);
export function palette(data) {
  const { meta } = data, G = meta.galaxies, own = new Map(families(meta).flatMap((f) => f.clouds.map((c) => [c.i, c.lch])));
  const tone = (i, m) => {
    if (!G[i]?.project) return LOOK.day ? shadeOfUse(data.level[i] || 0) : hex(LOOK.lib);
    const [L, C, h] = own.get(i) || NEUTRAL;
    const a = step(i + 1, 0.618034), b = m < 0 ? 0 : step(m + 1, 0.754878), c = m < 0 ? 0 : step(m + 1, 0.569840);
    return oklch(L + 0.03 * b, C, h + 4 * c);
  };
  const colorOf = G.map((g, i) => tone(i, -1)), shades = new Map();
  const colors = new Uint8Array(4 * data.n);
  for (let r = 0; r < data.n; r++) {
    const m = data.moduleOf[r], key = data.galaxy[r] * 65536 + m;
    if (!shades.has(key)) shades.set(key, [...tone(data.galaxy[r], m).map((v) => v * 255), 255]);
    colors.set(shades.get(key), 4 * r);
  }
  return { colors, galaxyColor: (g) => colorOf[g], haze: (g) => (G[g].project && own.has(g) ? oklch(...own.get(g)) : LOOK.day ? shadeOfUse(data.level[g] || 0) : oklch(...NEUTRAL)), areaColor: (a) => colorOf[data.galaxyOf[a]] || [0.7, 0.75, 0.85] };
}
/* the radius of a star while a list is open, in pixels: its area is the number */
export const listRadius = (value, most) => 0.4 + 5 * Math.sqrt(value / Math.max(1, most));

export function createMap({ under, gl: glCanvas, overlay, data, on }) {
  const { meta, n } = data, W0 = meta.world;
  const gl = glCanvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error("This browser has no WebGL2, which the atlas needs to draw its stars.");
  const ctx = overlay.getContext("2d"), back = under.getContext("2d");
  const G = meta.galaxies;

  /* ---------- motion ---------- */
  /* where the reader asks for less motion, every change is at once */
  const lessMotion = matchMedia("(prefers-reduced-motion: reduce)"), still = () => lessMotion.matches;
  /* A number that eases to where it is sent, in the time given; the frames go on while it moves. */
  const tweens = [];
  function tween(value) {
    let from = value, to = value, t0 = 0, ms = 0, ease = cubicOut;
    const t = {
      get value() { return from + (to - from) * ease(ms ? Math.min(1, (performance.now() - t0) / ms) : 1); },
      get moving() { return ms > 0 && performance.now() - t0 < ms; },
      go(v, time, how = cubicOut, start = t.value) { from = start; to = v; t0 = performance.now(); ms = still() ? 0 : time; ease = how; dirty(); },
    };
    tweens.push(t);
    return t;
  }
  /* the pane's room on the right; a selection, which quiets the rest; its neighbours, which come in; a change of colours */
  const inset = tween(0), chosen = tween(0), neighbours = tween(1), recolour = tween(1);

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
  const CAMERA = ["u_origin", "u_span", "u_c", "u_k", "u_o", "u_view", "u_alpha", "u_turn", "u_deep", "u_flood", "u_cell", "u_change"];
  const CLOUDS = Math.min(150, G.length);
  const { prog, U } = program(VS.replace("CLOUDS", CLOUDS), FS, ["u_morph", "u_shift", ...CAMERA, "u_dpr", "u_most", "u_small", "u_tint", "u_rank", "u_look", "u_silver"]);
  const line = program(LINE_VS, LINE_FS, [...CAMERA, "u_line", "u_stream"]);
  const sky = program(SKY_VS, SKY_FS, ["u_show", "u_sky", "u_water", "u_sea"]);
  const most = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  /* where half floats cannot be drawn to, the light is cut off at white instead */
  const format = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float") ? gl.RGBA16F : gl.RGBA8;
  const skyFrame = gl.createFramebuffer(), waterFrame = gl.createFramebuffer(), noVao = gl.createVertexArray();
  let skyTex = null, waterTex = null;
  function sizeSky() {
    const picture = (old, frame) => {
      gl.deleteTexture(old);
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, Math.max(1, glCanvas.width), Math.max(1, glCanvas.height));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      return t;
    };
    skyTex = picture(skyTex, skyFrame); waterTex = picture(waterTex, waterFrame);
  }
  const attrib = (p, name, size, type, normalized, stride, offset) => {
    const a = gl.getAttribLocation(p, name);
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, size, type, normalized, stride, offset);
  };
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const fill = (b, x) => { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, x, gl.STATIC_DRAW); };
  const buffer = (bytes) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    return b;
  };
  let colors = palette(data);
  /* The chosen shape, flat and in 3D; every cloud and star is moved to its place in it. All that a shape needs is made
     once, in small steps, so that the other shapes can be made while the page has nothing else to do. */
  const src = source(data), M0 = meta.modules, homeModules = [M0.x.slice(), M0.y.slice()], homeRegions = meta.packages.map((p) => p.region), forms = new Map();
  const L = data.lines, current = data.current, cloudOf = (r) => data.galaxy[r], steps = [];
  let plain = 0, currentEnds = 0;
  for (let e = 0; e < L.length; e += 2) plain += cloudOf(L[e]) === cloudOf(L[e + 1]) ? 2 : 4;
  /* how many pieces a thread of the current has: more, the further it runs along the proof */
  for (let e = 0; e < current.length; e += 3) { const at = (r) => nearest(src.homePath, [data.x(r), data.y(r)]), [a, b] = [current[e], current[e + 1]]; steps.push(cloudOf(a) === cloudOf(b) ? 1 : 14 + Math.round(Math.abs(at(a) - at(b)) / 3)); currentEnds += 2 * steps.at(-1); }
  const all = plain + currentEnds;
  function* make(name, inside) {
    const F = flat(src, name, inside); yield;
    const form = solid(src, name, inside); yield;
    const w = F.world, xy = new Uint16Array(2 * n), starWhen = [new Float32Array(n), new Float32Array(n)];
    for (let r = 0; r < n; r++) {
      const c = F.C[data.galaxy[r]];
      for (let k = 0; k < 2; k++) xy[2 * r + k] = name === "river" ? src.xy[2 * r + k] : ((c[k] + src.off[2 * r + k] - (k ? w.y0 : w.x0)) / w.span) * 65535;
    }
    const at = (r) => [w.x0 + (xy[2 * r] / 65535) * w.span, w.y0 + (xy[2 * r + 1] / 65535) * w.span], at3 = (r) => [form.P[3 * r], form.P[3 * r + 1], form.P[3 * r + 2]];
    for (let r = 0; r < n; r++) { starWhen[0][r] = F.when(at(r), data.galaxy[r]); starWhen[1][r] = form.when(at3(r)); if (r % 8192 === 0) yield; }
    /* every end of every line, flat or in 3D */
    function* ends(size, f, star, axis, put) {
      const go = streamer(src, f, star, axis), gate = (a, b) => { const A = f.C[a], B = f.C[b], d = Math.hypot(...A.map((v, k) => v - B[k])) || 1; return A.map((v, k) => v + ((B[k] - v) / d) * G[a].r * 0.9); };
      for (let e = 0; e < L.length; e += 2) {
        const a = L[e], b = L[e + 1], ga = cloudOf(a), gb = cloudOf(b);
        put(star(a)); if (ga !== gb) { put(gate(ga, gb)); put(gate(gb, ga)); } put(star(b));
        if (e % 4096 === 0) yield;
      }
      for (const [e, k] of steps.entries()) {
        const s = go(current[3 * e + 1], current[3 * e], k); for (let i = 1; i <= k; i++) { put(s[i - 1], e, (i - 1) / k); put(s[i], e, i / k); }
        if (e % 32 === 0) yield;
      }
    }
    const lineXy = new Uint16Array(2 * all), lineP = new Float32Array(3 * all), lineWhen = [new Float32Array(all), new Float32Array(all)], spots = [], mx = F.centre?.[0] ?? 0, D = F.path ? F.path.length - 1 : 0;
    const turn = F.inside === "library" ? 1 : -1, axis = F.C.map(([x, y]) => { if (F.kind === "level") return [0, -1]; const l = Math.hypot(x - mx, y) || 1; return [(turn * (x - mx)) / l, (turn * y) / l]; });
    let v = 0;
    yield* ends(2, F, at, axis, (p, e, q) => {
      lineXy[2 * v] = Math.round(((p[0] - w.x0) / w.span) * 65535); lineXy[2 * v + 1] = Math.round(((p[1] - w.y0) / w.span) * 65535);
      const i = F.path ? nearest(F.path, p) : 0;
      if (e !== undefined) spots.push(F.path ? i : [cloudOf(current[3 * e + 1]), cloudOf(current[3 * e]), q]);
      lineWhen[0][v++] = F.path ? 0.27 + (0.73 * i) / D : F.when(p);
    });
    v = 0;
    yield* ends(3, form, at3, form.axis, (p) => { lineP.set(p, 3 * v); lineWhen[1][v++] = form.when(p); });
    /* in the river and the spiral the water flows along the course, so in 3D too a star's turn is its place along it */
    if (name === "river" || name === "spiral") { starWhen[1] = starWhen[0]; lineWhen[1] = lineWhen[0]; }
    return { F, form, xy, starWhen, lineXy, lineP, lineWhen, spots, bows: bows(F.C) };
  }
  /* each link bows to the side, and as far, as keeps it clearest of the other galaxies */
  const bows = (C) => meta.links.map((l) => {
    const A = C[l.a], B = C[l.b], d = Math.hypot(A[0] - B[0], A[1] - B[1]) || 1, rim = (P, Q, r) => [0, 1].map((k) => P[k] + ((Q[k] - P[k]) / d) * r * 0.9), [x0, y0] = rim(A, B, G[l.a].r), [x1, y1] = rim(B, A, G[l.b].r), len = Math.hypot(x1 - x0, y1 - y0);
    let best = Infinity, chosen = 0;
    for (const bow of [0.1, -0.1, 0.2, -0.2, 0.32, -0.32, 0.45, -0.45, 0.6, -0.6]) {
      let cost = 0.15 * Math.abs(bow) * len;
      const mx = (x0 + x1) / 2 - (y1 - y0) * bow, my = (y0 + y1) / 2 + (x1 - x0) * bow;
      for (let t = 0.04; t < 1; t += 0.04) {
        const x = (1 - t) ** 2 * x0 + 2 * t * (1 - t) * mx + t * t * x1, y = (1 - t) ** 2 * y0 + 2 * t * (1 - t) * my + t * t * y1;
        for (let j = 0; j < G.length; j++) if (j !== l.a && j !== l.b) cost += Math.max(0, 1.1 * G[j].r - Math.hypot(x - C[j][0], y - C[j][1])) * 0.04 * len / 40;
      }
      if (cost < best) { best = cost; chosen = bow; }
    }
    return chosen;
  });
  let F, form, mid, D, made;
  const formOf = (name, inside = "goal") => {
    const key = name + (name === "nut" ? inside : "");
    if (!forms.has(key)) forms.set(key, { job: make(name, inside) });
    return forms.get(key);
  };
  const advance = (f) => { const s = f.job.next(); if (s.done) Object.assign(f, { job: null, ...s.value }); };
  const finish = (f) => { while (f.job) advance(f); return f; };
  /* the other shapes, when there is nothing else to do; never while something moves */
  function prepare(list = [["sea"], ["spiral"], ["nut", "goal"], ["nut", "library"], ["river"]]) {
    (window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 30)))((idle) => {
      const f = list.map((a) => formOf(...a)).find((x) => x.job);
      if (!f) return;
      if (!change && !anim && !drag && !queued) do advance(f); while (f.job && idle.timeRemaining() > 4);
      prepare(list);
    });
  }
  function settle(name, inside) {
    made = finish(formOf(name, inside));
    ({ F, form } = made);
    Object.assign(W0, F.world);
    mid = F.path; D = mid ? mid.length - 1 : 0;
    G.forEach((g, i) => { [g.x, g.y] = F.C[i]; });
    meta.links.forEach((l, i) => { l.bow = made.bows[i]; });
    meta.unused.forEach((u, i) => { [u.x, u.y] = F.unused[i]; });
    M0.galaxy.forEach((g, m) => { for (const [k, v] of [[0, M0.x], [1, M0.y]]) v[m] = homeModules[k][m] + (g < 0 ? 0 : F.C[g][k] - src.home[g][k]); });
    data.xy.set(made.xy);
    meta.packages.forEach((p, i) => {
      const own = G.filter((g) => g.package === i);
      if (name === "river" || !own.length) { p.region = homeRegions[i]; return; }
      const x = own.flatMap((g) => [g.x - g.r, g.x + g.r]), y = own.flatMap((g) => [g.y - g.r, g.y + g.r]), [x0, x1, y0, y1] = [Math.min(...x), Math.max(...x), Math.min(...y), Math.max(...y)];
      p.region = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, r: Math.max(x1 - x0, y1 - y0) / 2, top: y0 };
    });
  }
  settle("river", "goal");
  let deep = false;                         /* 3D: the map can be turned and tilted */
  const p3Buf = buffer(form.P); attrib(prog, "a_p3", 3, gl.FLOAT, false, 0, 0);
  const whenBuf = buffer(made.starWhen[0]); attrib(prog, "a_when", 1, gl.FLOAT, false, 0, 0);
  const oldBuf = buffer(new Float32Array(3 * n)); attrib(prog, "a_old", 3, gl.FLOAT, false, 0, 0);
  buffer(data.galaxy.map((g) => Math.min(g, CLOUDS - 1))); attrib(prog, "a_galaxy", 1, gl.UNSIGNED_SHORT, false, 0, 0);
  const xyBuf = buffer(data.xy);
  attrib(prog, "a_xy", 2, gl.UNSIGNED_SHORT, true, 0, 0);
  const colorBuf = buffer(colors.colors);
  attrib(prog, "a_color", 4, gl.UNSIGNED_BYTE, true, 0, 0);
  const colorWasBuf = buffer(colors.colors); attrib(prog, "a_was", 4, gl.UNSIGNED_BYTE, true, 0, 0);
  let lastTints = null, tintWasBuf = null;      /* the colours of the lines, and their buffer for before a change */
  /* the other theorems of the list shine too, though the main theorem does not use them */
  const listed = new Set(meta.finals);
  buffer(data.cls.map((c, r) => (listed.has(r) ? 0 : c)));
  attrib(prog, "a_class", 1, gl.UNSIGNED_BYTE, false, 0, 0);
  const radBuf = buffer(data.radius);
  attrib(prog, "a_radius", 1, gl.FLOAT, false, 0, 0);
  const usual = data.glow.map((g, r) => (r === meta.main ? 2 : listed.has(r) ? Math.max(g, 0.75) : g)), glowBuf = buffer(usual);
  attrib(prog, "a_glow", 1, gl.FLOAT, false, 0, 0);
  buffer(data.kind);
  attrib(prog, "a_kind", 1, gl.UNSIGNED_BYTE, false, 0, 0);
  buffer(data.lib);
  attrib(prog, "a_lib", 2, gl.FLOAT, false, 0, 0);
  const spareBuf = buffer(data.spare);
  attrib(prog, "a_spare", 1, gl.FLOAT, false, 0, 0);

  const in3 = (r) => [form.P[3 * r], form.P[3 * r + 1], form.P[3 * r + 2]], gate3 = (a, b) => { const A = form.C[a], B = form.C[b], d = Math.hypot(...A.map((v, k) => v - B[k])) || 1; return A.map((v, k) => v + ((B[k] - v) / d) * G[a].r * 0.9); };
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
  let retint, reshape, relines;
  {
    const greatest = Math.log(Math.max(2, ...current.filter((_, j) => j % 3 === 2))), ink = new Float32Array(all);
    let v = 0;
    for (let e = 0; e < L.length; e += 2) {
      const a = L[e], b = L[e + 1];
      if (cloudOf(a) === cloudOf(b)) { ink[v++] = ink[v++] = lineInk(Math.hypot(data.x(a) - data.x(b), data.y(a) - data.y(b))); } else { ink[v++] = THREAD; ink[v++] = AT_GATE; ink[v++] = AT_GATE; ink[v++] = THREAD; }
    }
    steps.forEach((k, e) => { ink.fill(0.012 + 0.75 * (Math.log(current[3 * e + 2]) / greatest) ** 4, v, (v += 2 * k)); });
    /* a thread of the current has the colour of the proof where it is, only deeper */
    const tints = () => {
      const out = new Uint8Array(4 * all), deeper = (c) => c.map((x) => 255 * x ** 1.8), along = mid && shadesOfRiver().map(deeper), own = G.map((_, i) => deeper(colors.haze(i)));
      made.spots.forEach((s, i) => { const o = 4 * (plain + i), a = mid ? along[s] : own[s[0]], b = mid ? a : own[s[1]], q = mid ? 0 : s[2]; for (let k = 0; k < 3; k++) out[o + k] = a[k] + q * (b[k] - a[k]); });
      return out;
    };
    const bufs = { xy: buffer(made.lineXy) }; attrib(line.prog, "a_xy", 2, gl.UNSIGNED_SHORT, true, 0, 0);
    buffer(ink); attrib(line.prog, "a_ink", 1, gl.FLOAT, false, 0, 0);
    lastTints = tints();
    const tintBuf = buffer(lastTints); attrib(line.prog, "a_tint", 4, gl.UNSIGNED_BYTE, true, 0, 0);
    tintWasBuf = buffer(lastTints); attrib(line.prog, "a_tintWas", 4, gl.UNSIGNED_BYTE, true, 0, 0);
    bufs.p3 = buffer(made.lineP); attrib(line.prog, "a_p3", 3, gl.FLOAT, false, 0, 0);
    bufs.when = buffer(made.lineWhen[0]); attrib(line.prog, "a_when", 1, gl.FLOAT, false, 0, 0);
    retint = () => { lastTints = tints(); fill(tintBuf, lastTints); fill(tintWasBuf, lastTints); };
    /* the stars take their new places at once; the lines, unseen at first, one piece in each of the next frames */
    reshape = () => { fill(p3Buf, form.P); fill(xyBuf, data.xy); fill(whenBuf, made.starWhen[+deep]); };
    relines = [() => fill(bufs.xy, made.lineXy), () => fill(bufs.p3, made.lineP), () => fill(bufs.when, made.lineWhen[+deep]), () => retint()];
  }
  const usesBuf = gl.createBuffer(), usedByBuf = gl.createBuffer();
  let usesCount = 0, usedByCount = 0;

  let ink = hex(LOOK.title), plane = LOOK.plane;

  /* ---------- camera ---------- */
  const cam = { cx: 0, cy: 0, cz: 0, k: 1, yaw: 0, tilt: 0, mix: 0 };
  /* River and Spiral: the water flows along the course, in 3D as in 2D, and does not rise as a level */
  const followsCourse = () => F.name === "river" || F.name === "spiral";
  const whenOf = (g) => (deep && !followsCourse() ? form.when(form.C[g]) : F.when(F.C[g], g)), wet = (w) => (sea >= 1 || w <= sea ? 1 : 0.15);
  let sea = 1;                              /* how high the water stands, 0 to 1 */
  /* once the sea has risen it stays up, and then goes down to its rest: held = [where it stays, how far down it has gone, 0 to 1];
     faded: how far the surface of the risen sea has faded, 0 to 1 */
  let held = null, faded = 0;
  let Wpx = 1, Hpx = 1, dpr = 1, insetR = 0;
  const ox = () => (Wpx - insetR) / 2, oy = () => Hpx / 2;
  const away = () => (old && morph < 1 ? old.near + morph * (form.near - old.near) : form.near) * Math.max(Hpx, 0.7 * Wpx);      /* pixels from the viewer to what is looked at */
  /* where a place of the sky is on the screen, and how much nearer than what is looked at; 0 is behind the viewer */
  const project = (c, wx, wy, wz) => {
    const cw = Math.cos(c.yaw), sw = Math.sin(c.yaw), cp = Math.cos(c.tilt), sp = Math.sin(c.tilt), dx = wx - c.cx, dy = wy - c.cy, z = wz - c.cz, x = dx * cw - dy * sw, y = dx * sw + dy * cw;
    const a = 1 - ((y * sp + z * cp) * c.k * sp) / away(), f = a < 0.12 ? 0 : 1 / a;
    return f ? [x * c.k * f + ox(), (y * cp - z * sp) * c.k * f + oy(), f] : [-1e5, -1e5, 0];
  };
  /* a place of the flat map and its place in the shape, or between the two on the way from one to the other */
  const place = (c, x, y, [u, v, w]) => [x + (u - x) * c.mix, y + (v - y) * c.mix, w * c.mix];
  const toScreen = (wx, wy, wz = 0) => project(cam, wx, wy, wz), both = (x, y, p) => project(cam, ...place(cam, x, y, p));
  /* While the shape changes: where everything was, how far it has come, and what each cloud adds to a straight way.
     `veil` is how much of the lines is seen: they go before the stars move, and come back as they arrive. */
  let old = null, morph = 1, veil = 1, change = null;
  const shifts = new Float32Array(3 * CLOUDS), moved = (now, from, g) => (morph < 1 ? now.map((v, k) => from[k] + morph * (v - from[k]) + (g < CLOUDS ? shifts[3 * g + k] : 0)) : now);
  const starAt = (r) => moved(place(cam, data.x(r), data.y(r), in3(r)), old ? [old.P[3 * r], old.P[3 * r + 1], old.P[3 * r + 2]] : null, data.galaxy[r]), cloudAt = (g) => moved(place(cam, G[g].x, G[g].y, form.C[g]), old?.C[g], g);
  const soft = (v) => v * v * (3 - 2 * v), part = (v, a, b) => soft(Math.max(0, Math.min(1, (v - a) / (b - a))));
  const star = (r) => project(cam, ...starAt(r)), centreOf = (g) => project(cam, ...cloudAt(g)), moduleAt = (m) => both(M0.x[m], M0.y[m], form.modules[m]);
  /* moves what is looked at by pixels of the screen */
  const slide = (c, px, py) => {
    const cw = Math.cos(c.yaw), sw = Math.sin(c.yaw), cp = Math.cos(c.tilt), sp = Math.sin(c.tilt), a = px / c.k, b = py / c.k;
    return { cx: c.cx + a * cw + b * sw * cp, cy: c.cy - a * sw + b * cw * cp, cz: c.cz - b * sp };
  };
  const wholeK = () => Math.min((Wpx - insetR) / W0.w, Hpx / W0.h) * 0.92;      /* the whole map in view */
  const clampK = (k) => Math.max(wholeK() / 2, Math.min(K_MAX, k));
  /* 1, or less when the map is smaller than its titles and halos were given room for */
  const small = () => Math.min(1, cam.k / ((0.8 - 0.45 * cam.mix) * (old && morph < 1 ? old.k + morph * (W0.k - old.k) : W0.k)));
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
  function flyTo(cx, cy, k, ms = 650, to = {}) {
    to = { cz: deep ? cam.cz : 0, yaw: cam.yaw, tilt: cam.tilt, mix: deep ? 1 : 0, ...to };
    const from = { ...cam }, t0 = performance.now();
    k = clampK(k);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) ms = 0;
    anim = (now) => {
      const t = ms ? Math.min(1, (now - t0) / ms) : 1;
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      /* zoom in log space, and pan so the screen centre moves at an even pace on screen */
      cam.k = Math.exp(Math.log(from.k) + (Math.log(k) - Math.log(from.k)) * e);
      cam.cx = from.cx + (cx - from.cx) * e;
      cam.cy = from.cy + (cy - from.cy) * e;
      for (const q of ["cz", "yaw", "tilt", "mix"]) cam[q] = from[q] + (to[q] - from[q]) * e;
      if (t >= 1) anim = null;
      return t < 1;
    };
    dirty();
  }
  /* the whole sky from where it is seen best */
  function whole(view) {
    let c = { cx: form.middle[0], cy: form.middle[1], cz: form.middle[2], k: wholeK(), mix: 1, ...view };
    for (let i = 0; i < 25; i++) {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      G.forEach((g, j) => { const [x, y, f] = project(c, ...form.C[j]), r = g.r * c.k * f; x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r); });
      for (const [j, u] of meta.unused.entries()) { const [x, y] = project(c, ...form.unused[j]), w = 3.6 * u.name.length; y0 = Math.min(y0, y - 9); x0 = Math.min(x0, x - w); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + 9); }
      /* below the buttons, above the hint, and with room for the title over the highest cloud */
      const top = Math.min(120, 0.14 * Hpx), low = 96, side = 16;
      c = { ...c, ...slide(c, (x0 + x1) / 2 - ox(), (y0 + y1) / 2 - (top + Hpx - low) / 2) };
      c.k *= Math.min((Wpx - insetR - 2 * side) / (x1 - x0), (Hpx - top - low) / (y1 - y0)) ** 0.7;
    }
    return c;
  }
  const fit = (ms) => {
    if (!deep) {
      /* above the sea's button, where the shape reaches down to it */
      const low = F.name === "river" ? 0 : 92, k = low ? clampK(Math.min((Wpx - insetR) / W0.w, (Hpx - low - 30) / W0.h) * 0.97) : fitK(W0.w, W0.h);
      return flyTo(W0.x0 + W0.w / 2, W0.y0 + W0.h / 2 + (low ? (low - 30) / 2 / k : 0), k, ms, { cz: 0, yaw: 0, tilt: 0, mix: 0 });
    }
    const c = whole(form.view);
    flyTo(c.cx, c.cy, c.k, ms, c);
  };
  function flyToModule(m, k) { const [x, y, z] = deep ? form.modules[m] : [M0.x[m], M0.y[m], 0]; flyTo(x, y, k, undefined, deep ? { cz: z } : {}); }
  function setShape(name, inside = "goal", ms = 0) {
    hover = -1;
    const go = () => {
      const was = { P: new Float32Array(3 * n), C: G.map((_, g) => cloudAt(g)), near: form.near, k: W0.k }, P = form.P, o = [W0.x0, W0.y0], s = W0.span / 65535, m = cam.mix;
      if (ms && morph < 1) for (let r = 0; r < n; r++) was.P.set(starAt(r), 3 * r);
      else if (ms) for (let i = 0; i < 3 * n; i += 3) {
        const j = (i / 3) * 2, x = o[0] + data.xy[j] * s, y = o[1] + data.xy[j + 1] * s;
        was.P[i] = x + m * (P[i] - x); was.P[i + 1] = y + m * (P[i + 1] - y); was.P[i + 2] = m * P[i + 2];
      }
      settle(name, inside); river(); reshape();
      if (ms) late = [...relines]; else relines.forEach((f) => f());
      if (!ms) { old = null; morph = veil = 1; fit(0); return; }
      old = was; morph = 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, oldBuf); gl.bufferData(gl.ARRAY_BUFFER, old.P, gl.STATIC_DRAW);
      fit(0.8 * ms);
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) ms = 0;
    change = ms ? { go, ms, t0: 0, v0: veil } : null;
    if (ms) dirty(); else go();
  }
  let late = [];                            /* what is left to do for the lines */
  /* first the lines go, then the stars move, then the lines come back */
  function step(now) {
    if (!change) return;
    const c = change; c.t0 ||= now;
    const t = (now - c.t0) / c.ms;
    if (late.length) late.shift()();
    if (t >= 0.12 && c.go) { c.go(); c.go = null; }
    veil = c.go ? Math.min(c.v0, 1 - part(t, 0, 0.12)) : part(t, 0.85, 1.15);
    if (!c.go) {
      morph = part(t, 0.12, 0.95);
      /* to and from a nut a cloud goes round the middle, so that what was inside comes out without a crush */
      G.forEach((g, i) => { if (i >= CLOUDS) return; const a = old.C[i], b = place(cam, g.x, g.y, form.C[i]), p = form.kind === "round" ? arc([...(deep ? form.centre : [F.centre[0], 0, 0])], a, b, morph, morph) : null; for (let k = 0; k < 3; k++) shifts[3 * i + k] = p ? p[k] - a[k] - morph * (b[k] - a[k]) : 0; });
    }
    if (t >= 1.15) { change = old = null; morph = veil = 1; }
    dirty();
  }
  function setSea(v) { sea = v; dirty(); }
  /* Where the water is in a shape, flat (F) or solid (form): at, how far along the proof it covers, which is where its
     surface is; seen, how much of the surface shows; settled, whether it stands (at rest or risen) or moves through the
     proof; down, how far it has gone down to its rest. It rises with the sea; risen, it stays and its surface fades;
     lowered, it goes down to its bed, or, in a shape without one, sinks and fades. null: there is no water. */
  function waterIn(shape) {
    const pool = shape.pool ?? null, bed = pool === null ? null : shape.when(shape === form ? [0, 0, pool] : [0, pool]);
    if (held) {
      const [q, e] = held;
      if (bed !== null) return { at: q + e * (bed - q), seen: 1 - faded, settled: true, down: e };
      return e < 1 ? { at: q * (1 - e), seen: (1 - e * e) * (1 - faded), settled: true, down: e } : null;
    }
    if (sea < 1) return { at: sea, seen: Math.min(1, sea * 12, (1 - sea) * 25), settled: false, down: 0 };
    return bed === null ? null : { at: bed, seen: 1, settled: true, down: 1 };
  }
  /* what the stars and lines under the water are measured against */
  const flooded = () => waterIn(deep && !followsCourse() ? form : F)?.at ?? -1;
  function setWater(q, down = 0, fade = 0) { held = q === null ? null : [q, down]; faded = q === null ? 0 : fade; dirty(); }
  /* the flat map and the shape hold the same stars, which move from one place to the other */
  function setDeep(on, ms = 1300) { deep = on; reshape(); relines[2](); cam.yaw = Math.atan2(Math.sin(cam.yaw), Math.cos(cam.yaw)); hover = -1; fit(ms); }
  function flyToRegion(p) {
    const R = meta.packages[p].region;
    flyTo(R.cx, R.cy, fitK(2 * R.r, 2 * R.r));
  }
  function flyToGalaxy(g) {
    const r = Math.max(G[g].r, 25);
    const [x, y, z] = deep ? form.C[g] : [G[g].x, G[g].y, 0];
    flyTo(x, y, fitK(2.3 * r, 2.3 * r), undefined, deep ? { cz: z } : {});
  }
  function flyToPoint(r, k) {
    const [x, y, z] = deep ? in3(r) : [data.x(r), data.y(r), 0];
    flyTo(x, y, Math.max(cam.k, k ?? (deep ? 4 : 14)), undefined, deep ? { cz: z } : {});
  }
  function zoomAt(sx, sy, mult) {
    const k = clampK(cam.k * mult), part = 1 - cam.k / k;
    Object.assign(cam, slide(cam, (sx - ox()) * part, (sy - oy()) * part), { k });
    if (!deep && !cam.tilt) cam.cz = 0;
    anim = null;
    dirty();
  }

  const last = (s) => s.slice(s.lastIndexOf(".") + 1);

  /* ---------- what to show ---------- */
  let sel = -1, hover = -1, edges = null, names = null, groups = null;
  function setSelection(r, nb, groupList) {
    if (r !== sel) neighbours.go(1, 380, cubicOut, 0);
    if ((r >= 0) !== (sel >= 0)) chosen.go(r >= 0 ? 1 : 0, 260);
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
  /* An open list sets the light of every star it ranks to its place, and its size to its number, in
     pixels. All other light steps back. Its first fifty are drawn as stars by themselves wherever they
     are, and the first ten carry their place and name and are never too small to see. */
  let rank = null, first = new Set(), flags = [], pointed = null, radii = data.radius;
  const radiusPx = (r) => radii[r] * (rank ? 1 : cam.k);
  function setRank(list) {
    rank = list; pointed = null; flags = [];
    if (list) for (let i = 0; i < Math.min(10, list.total); i++) {
      const r = list.rows[i];
      if (list.modules) flags.push({ m: r, name: M0.name[r].split(".").slice(-2).join("."), i, place: i + 1 });
      else flags.push({ name: names ? last(names[r]) : "", i, r, place: list.place[r] });
    }
    first = new Set(list && !list.modules ? [...list.rows.slice(0, 50), ...(list.others ? list.others.slice(0, 50) : [])] : []);
    const put = (b, bytes) => { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW); };
    put(glowBuf, list ? list.light : usual);
    radii = list ? data.radius.map((_, r) => listRadius(list.value[r], list.values[0])) : data.radius;
    for (const f of flags) for (const r of list.modules ? [] : list.others ? [f.r, list.others[f.i]] : [f.r]) radii[r] = Math.max(1.6, radii[r]);
    put(radBuf, radii);
    put(spareBuf, first.size ? data.spare.map((v, r) => (first.has(r) ? 1e6 : v)) : data.spare);
    dirty();
  }
  /* the row one points at: its star or module, and the lines the list is about, as pairs of stars */
  function setPointed(at, pairs = [], dir = "") { pointed = at && { ...at, pairs, dir }; dirty(); }
  const setNames = (list) => { names = list; dirty(); };
  const setInset = (px) => inset.go(px, 320);

  /* ---------- drawing ---------- */
  let queued = false;
  function dirty() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(frame);
  }
  function frame(now) {
    queued = false;
    clock += Math.min(40, now - lastFrame) / 1000; lastFrame = now;
    if (deep && sea >= 1 && calm < 1) { calm = Math.min(1, calm + 0.025); dirty(); } else if (sea < 1 || !deep) calm = 0;
    insetR = inset.value; waving = false;
    if (tweens.some((t) => t.moving)) dirty();
    if (anim && anim(now)) dirty();
    step(now);
    drawUnder();
    drawPoints();
    drawOverlay();
    on.camera?.(cam);
    if (waving && !still() && !document.hidden && !queued) setTimeout(dirty, 33);
  }
  let USES = [...hex(LOOK.uses), 1], USED_BY = [...hex(LOOK.usedBy), 1];
  /* ---------- behind the stars: each galaxy's glow, and the links between galaxies ---------- */
  let focus = -1;                           /* the galaxy the pane speaks of */
  function setFocus(g) { focus = g; dirty(); }
  /* every link is drawn, faintly; those of the galaxy in focus stand out */
  const own = G.filter((g) => g.project), riverWide = 1.5 * Math.sqrt(own.reduce((a, g) => a + g.r * g.r, 0) / Math.max(1, own.length));
  function shadesOfRiver() { return mid.map(([x, y]) => {
    /* the colour of the galaxies near it */
    const c = [0, 0, 0]; let all = 0;
    G.forEach((g, i) => { if (!g.project) return; const q = 1 / (1e4 + (g.x - x) ** 2 + (g.y - y) ** 2) ** 2; all += q; colors.haze(i).forEach((v, k) => { c[k] += q * v; }); });
    return c.map((v) => v / all);
  }); }
  /* how many lines between clouds pass each place of the river, against the most: the square root of it */
  const flows = () => {
    const at = G.map((g) => nearest(mid, [g.x, g.y])), f = new Float64Array(D + 1);
    for (const l of meta.links) if (G[l.a].project && G[l.b].project) for (let i = Math.min(at[l.a], at[l.b]); i <= Math.max(at[l.a], at[l.b]); i++) f[i] += l.count;
    const s = f.map((_, i) => { const a = f.slice(Math.max(0, i - 8), i + 9); return a.reduce((p, q) => p + q, 0) / a.length; }), top = Math.max(1, ...s);
    return s.map((v) => Math.sqrt(v / top));
  };
  let riverColor, flowAt;
  /* a point of the river's course on the screen, flat or in 3D */
  const onCourse = (i) => (form.path ? both(...mid[i], form.path[i]) : toScreen(...mid[i]));
  function river() { riverColor = mid && shadesOfRiver(); flowAt = mid && flows(); }
  river();
  /* ---------- the water ---------- */
  let clock = 0, lastFrame = 0, calm = 0, waving = false;      /* the clock of the waves runs while the water is seen */
  /* a system that asks for less transparency gets thicker water */
  const thick = matchMedia("(prefers-reduced-transparency: reduce)").matches ? 2 : 1;
  /* the water has no colour of its own: its line, glints and sheen are a cool white light, or a grey ink by day */
  const SEA = () => (LOOK.day ? [0.34, 0.4, 0.47] : [0.86, 0.9, 0.95]);
  /* the clouds the water has just reached, each with how far its ripple has come, 0 to 1 */
  const RIPPLE = 0.12, justReached = () => (sea >= 1 ? [] : src.order.map((g) => [g, (sea - whenOf(g)) / RIPPLE]).filter(([, a]) => a > 0 && a < 1));
  /* points of light on the flat water: scattered over the map, or along the proof */
  const lights = () => (F.lights ??= Array.from({ length: 1500 }, (_, i) => {
    const a = (i * 0.754878) % 1, b = (i * 0.56984) % 1, p = mid ? mid[Math.floor(a * D)].map((v, k) => v + 900 * (((i * [0.3247, 0.6823][k]) % 1) + ((i * [0.8191, 0.4142][k]) % 1) - 1)) : [W0.x0 + W0.w * (1.6 * a - 0.3), W0.y0 + W0.h * (1.3 * b - 0.15)];
    return { p, w: mid ? 0.27 + 0.73 * a : F.when(p), phase: (i * 2.39996) % 6.2832, pace: 0.5 + 0.9 * ((i * 0.618034) % 1) };
  }));
  /* a calm sea seen from the side: short, low wavelets under its line. Near the line they are many, thin and close
     together; further down, as nearer to the eye, they are fewer, longer and fainter. Each rocks slowly where it is, and
     now and then one catches the light. They keep their place on the water as the map moves. */
  const WAVELETS = Array.from({ length: 520 }, (_, i) => ({ a: (i * 0.618034) % 1, d: ((i * 0.754878) % 1) ** 1.8, ph: (i * 2.39996) % 6.2832, pace: 0.35 + 0.5 * ((i * 0.41421) % 1) }));
  function wavelets(c, m, place) {
    const shine = LOOK.day ? c.map((v) => 0.75 * v) : c.map((v) => v + 0.55 * (1 - v));
    back.lineWidth = 0.9;
    for (const w of WAVELETS) {
      const at = place(w);
      if (!at) continue;
      const [x, y, dx, dy, near] = at, len = 6 + 34 * (1 - near) * 0.8 + 4 * w.d;
      if (x < -len || y < -len || x > Wpx + len || y > Hpx + len) continue;
      const glint = Math.max(0, Math.sin(clock * 0.9 * w.pace + 3 * w.ph)) ** 12, a = m * (0.05 + 0.13 * near * near + 0.5 * glint * near);
      if (a < 0.015) continue;
      const hx = (dx * len) / 2, hy = (dy * len) / 2, bow = 0.35 + 0.5 * (1 - near);
      back.beginPath(); back.moveTo(x - hx, y - hy); back.quadraticCurveTo(x + dy * bow, y - dx * bow, x + hx, y + hy);
      back.strokeStyle = cssColor(glint > 0.3 ? shine : c, a); back.stroke();
    }
  }
  /* where each wavelet is on the water: under a level line, along a ring on its water side, or along the tide of the river */
  const bob = (w) => 1.2 * Math.sin(clock * w.pace + w.ph);
  function underLine(level) {
    const span = Math.max(Wpx, 900), [x0] = toScreen(0, 0);
    return (w) => {
      const y = level + 5 + w.d * (level < 0.3 * Hpx ? 0.3 : 0.55) * Hpx + bob(w), len = 6 + 34 * w.d;
      if (y > Hpx) return null;
      return [((((w.a * span + 0.25 * x0 + 4 * Math.sin(clock * 0.2 * w.pace + w.ph)) % span) + span) % span) * (Wpx + 2 * len) / span - len, y, 1, 0, 1 - w.d];
    };
  }
  function alongRing(x, y, r, inward) {
    const wide = Math.min(inward ? 0.85 * r : 1e9, 0.16 * Math.max(Wpx, Hpx));
    return (w) => {
      const b = 2 * Math.PI * w.a + 0.01 * Math.sin(clock * 0.2 * w.pace + w.ph), q = r + (inward ? -1 : 1) * (5 + w.d * wide) + bob(w);
      if (q <= 2) return null;
      const tx = -1.12 * Math.sin(b), ty = Math.cos(b), l = Math.hypot(tx, ty);
      return [x + 1.12 * q * Math.cos(b), y + q * Math.sin(b), tx / l, ty / l, 1 - w.d];
    };
  }
  function alongPath(on) {
    return (w) => {
      if (on.length < 2) return null;
      const u = w.a * (on.length - 1), i = Math.min(on.length - 2, Math.floor(u)), f = u - i, p = on[i], q = on[i + 1];
      let tx = q[0] - p[0], ty = q[1] - p[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const across = (2 * ((w.ph / 6.2832) % 1) - 1) * 19 * (0.4 + 0.6 * w.d) + 0.3 * bob(w);
      return [p[0] + f * (q[0] - p[0]) - ty * across, p[1] + f * (q[1] - p[1]) + tx * across, tx, ty, 1 - Math.abs(across) / 22];
    };
  }
  /* flat: a sea seen from the side, a ring that closes in or grows, or a tide that runs along the proof */
  function drawWater() {
    const wa = waterIn(F), m = wa ? veil * (followsCourse() ? 1 : 1 - cam.mix) * wa.seen : 0, c = SEA();
    if (m < 0.02) return;
    waving = true;      /* the water moves whenever it is seen; its small glints are only on a calm sea, at rest or risen */
    const { at, settled } = wa, swell = (u) => 0.9 * Math.sin(0.35 * u + clock * 0.35) + 0.45 * Math.sin(0.8 * u - clock * 0.3);
    const level = F.kind === "level" ? toScreen(0, -F.level(at))[1] : 0;
    back.save(); back.globalCompositeOperation = "source-over"; back.lineJoin = back.lineCap = "round"; back.lineWidth = 0.8; back.strokeStyle = cssColor(c, 0.5 * m);
    back.beginPath();
    if (F.kind === "level") {
      /* clear water seen through the side of a tank: a bright line, and under it a thin sheen, where one looks along the surface */
      for (let x = -4; x <= Wpx + 4; x += 4) back.lineTo(x, level + swell(x / 70));
      back.stroke();
      const g = back.createLinearGradient(0, level, 0, level + 26);
      g.addColorStop(0, cssColor(c, 0.1 * thick * m)); g.addColorStop(0.35, cssColor(c, 0.035 * thick * m)); g.addColorStop(1, cssColor(c, 0));
      back.fillStyle = g; back.fillRect(0, level - 2, Wpx, 28);
      if (settled) wavelets(c, m, underLine(level));
    } else if (F.kind === "round") {
      const [x, y] = toScreen(F.centre[0], 0), out = F.inside === "library", r = Math.abs(F.level(at)) * cam.k;
      for (let i = 0; i <= 180; i++) { const b = (i * Math.PI) / 90, q = Math.max(0, r + swell(6 * b) * Math.min(1, r / 60)); back.lineTo(x + 1.12 * q * Math.cos(b), y + q * Math.sin(b)); }
      back.closePath(); back.stroke();
      /* the same thin sheen as the level sea's, on the water side of the ring */
      for (const [d, wide, a] of [[3, 6, 0.06], [9, 14, 0.03]]) {
        const q = r + (out ? -d : d);
        if (q <= 1) continue;
        back.beginPath(); back.ellipse(x, y, 1.12 * q, q, 0, 0, 2 * Math.PI); back.lineWidth = wide; back.strokeStyle = cssColor(c, a * thick * m); back.stroke();
      }
      if (settled && r > 8) wavelets(c, m, alongRing(x, y, r, out));
    } else {
      const u = Math.max(0, (at - 0.27) / 0.73) * D, n0 = Math.floor(u);
      if (u > 0) {
        /* the course on the screen, flat or in 3D, up to where the water has come */
        const on = [];
        for (let i = 0; i <= n0; i++) on.push(onCourse(i));
        if (n0 < D) { const a = onCourse(n0), b = onCourse(n0 + 1); on.push([a[0] + (u - n0) * (b[0] - a[0]), a[1] + (u - n0) * (b[1] - a[1])]); }
        for (const [w, a] of [[46, 0.03], [44, 0.02], [16, 0.03]]) { back.beginPath(); on.forEach((p, i) => back.lineTo(p[0], p[1] + swell(i / 9))); back.lineWidth = w; back.strokeStyle = cssColor(c, a * m); back.stroke(); }
        if (settled) wavelets(c, m, alongPath(on.map((p, i) => [p[0], p[1] + swell(i / 9)])));
        /* the front of the flowing water: a soft light that leads it along the course */
        if (!settled) {
          const [hx, hy] = on.at(-1), R = 30, glow = back.createRadialGradient(hx, hy, 0, hx, hy, R), shine = LOOK.day ? c : c.map((v) => v + 0.6 * (1 - v)), a = m * (0.32 + 0.06 * Math.sin(2.2 * clock));
          glow.addColorStop(0, cssColor(shine, a)); glow.addColorStop(0.35, cssColor(shine, 0.4 * a)); glow.addColorStop(1, cssColor(shine, 0));
          back.fillStyle = glow; back.fillRect(hx - R, hy - R, 2 * R, 2 * R);
        }
      }
    }
    /* a thin ripple runs out from each cloud the water has just reached: on the surface where the sea is seen from the side */
    for (const [g, a] of justReached()) for (let j = 0; j < 2; j++) {
      const q = a - 0.2 * j, [x, y] = deep ? centreOf(g) : toScreen(G[g].x, G[g].y), R = (0.4 * G[g].r + 2300 * q) * cam.k;
      if (q <= 0) continue;
      back.beginPath(); back.ellipse(x, F.kind === "level" ? level : y, R, (F.kind === "level" ? 0.16 : 1) * R, 0, 0, 2 * Math.PI);
      back.lineWidth = 0.6; back.strokeStyle = cssColor(c, 0.42 * (1 - q) ** 2 * Math.min(1, 8 * q) * (1 - 0.25 * j) * m); back.stroke();
    }
    /* and points of light twinkle, most near the edge of the water */
    const shine = LOOK.day ? c : c.map((v) => v + 0.5 * (1 - v));
    for (const l of deep ? [] : lights()) {
      if (l.w > at) continue;
      const a = Math.exp((l.w - at) / 0.09) * (0.12 + 0.88 * Math.max(0, Math.sin(l.phase + l.pace * clock)) ** 4) * m;
      if (a < 0.03) continue;
      const [x, y] = toScreen(...l.p), s = 0.5 + 0.7 * a;
      if (x < 0 || y < 0 || x > Wpx || y > Hpx) continue;
      back.beginPath(); back.arc(x, y, s, 0, 2 * Math.PI); back.fillStyle = cssColor(shine, 0.85 * a); back.fill();
    }
    back.restore();
  }
  /* in 3D: one thin sheet of water, level or a shell, almost still and almost clear, as glass is. One slope, of a few
     long swells and the ripples, decides all one sees: how the light of the stars behind is bent, the sheen where one
     looks along the water, and the lane of light on it */
  const water = program(...[`#version 300 es
precision highp float;
in vec3 a_q;
uniform vec4 u_turn, u_deep;
uniform vec3 u_c, u_mid, u_size;      /* u_size: how wide, the level, 1 for a shell */
uniform vec2 u_o, u_view;
uniform float u_k, u_time, u_alpha, u_points;      /* u_points: the pixels of a point of light, or 0 for the sheet */
out float v_light;
out vec3 v_at, v_place, v_eye, v_up;
void main() {
  bool shell = u_size.z > 0.5;
  v_at = a_q * (shell ? 0.6 : 1.0);
  /* a shell of water trembles a little, as a drop does */
  v_place = shell ? u_mid + a_q * u_size.y * (1.0 + 0.007 * sin(dot(a_q, vec3(2.0, 3.0, 1.0)) + 0.6 * u_time) + 0.005 * sin(dot(a_q, vec3(-3.0, 1.0, 2.0)) - 0.45 * u_time)) : vec3(u_mid.xy + a_q.xy * u_size.x, u_size.y);
  vec3 q = v_place - u_c;
  vec2 d = vec2(q.x * u_turn.x - q.y * u_turn.y, q.x * u_turn.y + q.y * u_turn.x);
  float e = max(0.12, 1.0 - (d.y * u_turn.w + q.z * u_turn.z) * u_k * u_turn.w / u_deep.y), away = u_deep.y / (u_k * max(u_turn.w, 0.05));
  vec2 c = vec2(d.x, d.y * u_turn.z - q.z * u_turn.w) * u_k / e + u_o;
  gl_Position = vec4(c.x / u_view.x * 2.0 - 1.0, 1.0 - c.y / u_view.y * 2.0, 0.0, 1.0);
  v_eye = vec3(-d.x, away * u_turn.w - d.y, away * u_turn.z - q.z) / away;
  v_up = shell ? a_q : vec3(0.0, 0.0, 1.0);
  v_light = u_alpha * (shell ? 1.0 : 1.0 - smoothstep(0.7, 1.0, length(a_q.xy)));
  if (u_points > 0.0) {
    /* each point has its own time, and most are nearly dark at any moment; they shine in the lane of the light */
    float id = float(gl_VertexID), own = fract(sin(id * 0.129898) * 43758.5453), wink = pow(max(0.0, sin(6.2832 * fract(sin(id * 0.78233) * 12578.1459) + (0.3 + 0.7 * own) * u_time)), 6.0);
    vec3 n = vec3(v_up.x * u_turn.x - v_up.y * u_turn.y, v_up.x * u_turn.y + v_up.y * u_turn.x, v_up.z), eye = normalize(v_eye), sun = normalize(vec3(-0.2, -u_turn.w, u_turn.z + 0.04));
    v_light *= (0.04 + 0.96 * wink) * (0.22 + 0.9 * pow(max(0.0, dot(n, normalize(eye + sun))), 60.0)) * clamp(1.0 / (e * e), 0.3, 1.6);
    gl_PointSize = u_points * (1.0 + 0.9 * wink) * clamp(1.0 / e, 0.7, 1.5);
  }
}`, `#version 300 es
precision highp float;
in float v_light;
in vec3 v_at, v_place, v_eye, v_up;
uniform vec3 u_size;
uniform vec4 u_turn;
uniform highp float u_time;
uniform float u_points, u_fine, u_day, u_bubble;       /* u_fine: the pixels of the screen for one of the page */
uniform vec4 u_drops[8];        /* where a cloud is, and how far its ripple has come, 0 to 1 */
out vec4 o;
/* the slope of the water: three long, slow swells, and round each cloud just reached one soft ring that runs out and fades */
vec3 slope() {
  vec3 p = v_at + 0.1 * sin(v_at.yzx * 4.7 + 0.13 * u_time), w1 = vec3(2.6, 9.4, 4.6), w2 = vec3(-5.2, 15.1, 6.3), w3 = vec3(8.3, 23.6, -8.7), g;
  g = 0.0042 * w1 * cos(dot(p, w1) + 0.32 * u_time) + 0.0026 * w2 * cos(dot(p, w2) + 0.41 * u_time) + 0.0013 * w3 * cos(dot(p, w3) - 0.5 * u_time);
  /* and small waves, short and low, that cross the swells from four sides */
  vec3 r1 = vec3(41.0, -17.0, 9.0), r2 = vec3(-23.0, 47.0, -13.0), r3 = vec3(61.0, 29.0, 19.0), r4 = vec3(-37.0, -58.0, 23.0);
  g += 0.00055 * r1 * cos(dot(p, r1) + 0.9 * u_time) + 0.00045 * r2 * cos(dot(p, r2) - 1.05 * u_time) + 0.0003 * r3 * cos(dot(p, r3) + 1.3 * u_time) + 0.00025 * r4 * cos(dot(p, r4) - 1.2 * u_time);
  for (int i = 0; i < 8; i++) {
    float a = u_drops[i].w;
    if (a <= 0.0 || a >= 1.0) continue;
    vec3 away = v_place - u_drops[i].xyz;
    float l = length(away), x = (l / u_size.x - 0.015 - 0.17 * a) / 0.016;
    g += away / max(l, 1.0) * 0.55 * x * exp(-x * x) * (1.0 - a) * (1.0 - a) * min(1.0, 8.0 * a);
  }
  return g;
}
void main() {
  if (u_points > 0.0) { vec2 q = gl_PointCoord * 2.0 - 1.0; o = vec4(0.0, 0.0, 0.0, v_light * max(0.0, 1.0 - dot(q, q))); return; }
  vec3 up = normalize(v_up), g = slope(); g -= dot(g, up) * up;
  vec3 n = normalize(up - g), eye = normalize(v_eye), sun = normalize(vec3(-0.2, -u_turn.w, u_turn.z + 0.04));
  n = vec3(n.x * u_turn.x - n.y * u_turn.y, n.x * u_turn.y + n.y * u_turn.x, n.z);
  vec2 tilt = vec2(g.x * u_turn.x - g.y * u_turn.y, (g.x * u_turn.y + g.y * u_turn.x) * u_turn.z - g.z * u_turn.w);
  float face = dot(n, eye), back = u_size.z > 0.5 && face < 0.0 ? 0.45 : 1.0;
  /* water is clear where one looks into it, and a mirror where one looks along it; the lane is the light it mirrors */
  float mirror = pow(1.0 - min(1.0, abs(face)), 4.0), shine = max(0.0, dot(n, normalize(eye + (u_size.z > 0.5 ? normalize(vec3(-0.5, 0.35, 0.9)) : sun)))), lane = u_size.z > 0.5 ? 0.75 * pow(shine, 900.0) + 0.25 * pow(shine, 120.0) : 0.2 * pow(shine, 3600.0) + 0.1 * pow(shine, 500.0);
  float sheen = 0.5 * mirror, light = 2.0 * lane * back;
  /* on a light page the mirrored light is where the water has no tint */
  /* a shell is seen from its front only. With the main goal in the centre it is a bubble of air in the water: clear,
     with a bright thin rim, and it makes what is behind it smaller. With Mathlib in the centre it is a drop of water:
     tinted, with a fainter rim, and it makes what is behind its edge larger, as a lens does. */
  if (u_size.z > 0.5) {
    vec3 N = normalize(v_up); N = vec3(N.x * u_turn.x - N.y * u_turn.y, N.x * u_turn.y + N.y * u_turn.x, N.z);
    float f = dot(N, eye);
    if (f < 0.0) discard;
    float edge = 1.0 - f, ring = pow(edge, u_bubble > 0.5 ? 7.0 : 12.0), strong = min(1.0, v_light * 20.0);
    vec2 rim = vec2(N.x, N.y * u_turn.z - N.z * u_turn.w), bend = strong * (-70.0 * u_fine * tilt + (u_bubble > 0.5 ? -1.0 : 1.0) * 14.0 * u_fine * pow(edge, 2.5) * rim);
    float tint = u_bubble > 0.5 ? 0.0 : 0.5 * mirror, light = u_bubble > 0.5 ? 2.2 * ring + 0.6 * lane : 1.2 * ring + 2.0 * lane;
    if (u_day > 0.5) { tint = u_bubble > 0.5 ? 1.3 * ring : (tint + 1.2 * ring) * (1.0 - 0.9 * min(1.0, 1.6 * lane)); light = 0.0; }
    o = vec4(bend, v_light * vec2(tint, light));
    return;
  }
  if (u_day > 0.5) { sheen = max(0.0, 0.5 * mirror * (1.0 - 0.9 * min(1.0, 1.6 * lane))); light = 0.0; }
  o = vec4(-70.0 * u_fine * tilt * min(1.0, v_light * 20.0), v_light * vec2(sheen * back, light));
}`], ["u_turn", "u_deep", "u_c", "u_mid", "u_size", "u_o", "u_view", "u_k", "u_time", "u_alpha", "u_points", "u_fine", "u_day", "u_bubble", "u_drops"]);
  /* a net of triangles: rings round the middle of the sheet, or circles of latitude of the shell */
  const RINGS = 90, SPOKES = 180, surfaces = [0, 1].map((shell) => {
    const q = [], v = gl.createVertexArray(), at = (i, j) => { const u = i / RINGS, a = (j * 2 * Math.PI) / SPOKES, r = shell ? Math.sin(u * Math.PI) : u; q.push(r * Math.cos(a), r * Math.sin(a), shell ? Math.cos(u * Math.PI) : 0); };
    for (let i = 0; i < RINGS; i++) for (let j = 0; j < SPOKES; j++) { at(i, j); at(i + 1, j); at(i, j + 1); at(i, j + 1); at(i + 1, j); at(i + 1, j + 1); }
    gl.bindVertexArray(v); buffer(new Float32Array(q)); attrib(water.prog, "a_q", 3, gl.FLOAT, false, 0, 0);
    return v;
  });
  const LIGHTS = 3600, lightsOn = [0, 1].map((shell) => {
    const q = new Float32Array(3 * LIGHTS), v = gl.createVertexArray();
    for (let i = 0; i < LIGHTS; i++) { const u = (((i + 1) * 0.7548776662) % 1), z = shell ? 1 - 2 * u : 0, r = shell ? Math.sqrt(1 - z * z) : Math.sqrt(u), a = 2 * Math.PI * (((i + 1) * 0.5698402910 + 0.09 * Math.sin(i * 12.9898)) % 1); q.set([r * Math.cos(a), r * Math.sin(a), z], 3 * i); }
    gl.bindVertexArray(v); buffer(q); attrib(water.prog, "a_q", 3, gl.FLOAT, false, 0, 0);
    return v;
  });
  function drawSea() {
    const wa = followsCourse() ? null : waterIn(form), m = wa ? veil * cam.mix ** 3 * wa.seen * Math.max(0.75 * calm, 1 - wa.down) : 0;
    if (m < 0.02) return false;
    waving = true;
    const round = form.kind === "round", bubble = round && !form.out, strength = m * (sel >= 0 || rank ? 0.35 : 1) * (LOOK.day ? 0.24 : 0.22) * thick;
    /* round a bubble, all is water: its tint first fills the picture, and the bubble then takes its place */
    gl.bindFramebuffer(gl.FRAMEBUFFER, waterFrame); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (round) gl.disable(gl.BLEND);
    const u = water.U, level = form.level(wa.at), [mx, my] = form.name === "river" ? form.middle : form.centre;
    gl.useProgram(water.prog); gl.bindVertexArray(surfaces[round ? 1 : 0]);
    gl.uniform4f(u.u_turn, Math.cos(cam.yaw), Math.sin(cam.yaw), Math.cos(cam.tilt), Math.sin(cam.tilt)); gl.uniform4f(u.u_deep, cam.cz, away() * dpr, cam.mix, 0);
    gl.uniform3f(u.u_c, cam.cx, cam.cy, cam.cz); gl.uniform3f(u.u_mid, mx, my, 0); gl.uniform3f(u.u_size, form.reach * (form.name === "river" ? 1.25 : 1.5), round ? Math.abs(level) : level, round ? 1 : 0);
    gl.uniform1f(u.u_fine, dpr); gl.uniform1f(u.u_day, LOOK.day ? 1 : 0); gl.uniform2f(u.u_o, ox() * dpr, oy() * dpr); gl.uniform2f(u.u_view, glCanvas.width, glCanvas.height);
    gl.uniform1f(u.u_k, cam.k * dpr); gl.uniform1f(u.u_time, clock); gl.uniform1f(u.u_alpha, strength); gl.uniform1f(u.u_bubble, bubble ? 1 : 0);
    const drops = new Float32Array(32);
    justReached().slice(-8).forEach(([g, a], i) => drops.set([...form.C[g], a], 4 * i));
    gl.uniform4fv(u.u_drops, drops); gl.uniform1f(u.u_points, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6 * RINGS * SPOKES);
    if (round) { gl.enable(gl.BLEND); return true; }
    gl.bindVertexArray(lightsOn[round ? 1 : 0]);
    gl.uniform1f(u.u_points, 1.25 * dpr); gl.uniform1f(u.u_alpha, m * (sel >= 0 || rank ? 0.35 : 1) * (LOOK.day ? 0.45 : 0.55) * (round ? 0.7 : 1));
    gl.drawArrays(gl.POINTS, 0, LIGHTS);
    return true;
  }
  const strongest = meta.links.length ? meta.links[0].count : 1;
  function drawUnder() {
    back.setTransform(dpr, 0, 0, dpr, 0, 0);
    back.globalCompositeOperation = "source-over";
    back.clearRect(0, 0, Wpx, Hpx);
    back.globalCompositeOperation = LOOK.day ? "source-over" : "lighter";
    const quiet = rank ? 0.3 : 1;
    back.globalAlpha = (rank ? 0.3 : 1 - 0.7 * chosen.value) * veil;
    for (const l of meta.links) {
      const mine = focus >= 0 && (l.a === focus || l.b === focus);
      const strong = mine;
      /* from rim to rim, bowed a little so that links do not lie on each other */
      const [x0, y0, f0] = both(...gate(l.a, l.b), gate3(l.a, l.b)), [x1, y1, f1] = both(...gate(l.b, l.a), gate3(l.b, l.a));
      if (!f0 || !f1) continue;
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
    if (cam.tilt < 0.01 && morph === 1) for (const g of G) {
      const [x, y] = toScreen(g.x, g.y), r = 0.95 * g.r * cam.k;
      if (r < 3 || x + r < 0 || y + r < 0 || x - r > Wpx || y - r > Hpx) continue;
      const hide = back.createRadialGradient(x, y, 0, x, y, r);
      hide.addColorStop(0, "rgba(0,0,0,1)"); hide.addColorStop(0.8, "rgba(0,0,0,1)"); hide.addColorStop(1, "rgba(0,0,0,0)");
      back.fillStyle = hide;
      back.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    back.globalCompositeOperation = LOOK.day ? "source-over" : "lighter";
    /* the river: a soft band of light down its middle, in the colours of its parts */
    const sp = Math.sin(cam.tilt);
    drawWater();
    back.globalCompositeOperation = LOOK.day ? "source-over" : "lighter";
    for (let i = 0; mid && i <= D; i += LOOK.day ? 2 : 4) {
      if (!form.path && cam.mix > 0.5) break;
      const at = form.path ? form.path[i] : [...mid[i], 0], [x, y, f] = both(...mid[i], at), day = LOOK.day, bandR = (1 - 0.35 * sp) * riverWide * (day ? 0.42 + 0.5 * flowAt[i] : 1) * cam.k * f;
      if (!f) continue;
      if (x + bandR < 0 || y + bandR < 0 || x - bandR > Wpx || y - bandR > Hpx) continue;
      const rc = riverOf(i), c = day ? rc.map((v) => v ** 1.5) : rc, a = (day ? 0.03 + 0.05 * flowAt[i] + 0.02 * (i / D) : LOOK.river) * wet(sea >= 1 ? 0 : deep && !followsCourse() ? form.when(at) : 0.27 + (0.73 * i) / D) * (form.path ? 1 : 1 - cam.mix) * veil * quiet * (sel >= 0 || focus >= 0 ? 0.5 : 1), grad = back.createRadialGradient(x, y, 0, x, y, bandR);
      grad.addColorStop(0, cssColor(c, a)); grad.addColorStop(0.5, cssColor(c, a * 0.4)); grad.addColorStop(1, cssColor(c, 0));
      back.fillStyle = grad;
      back.fillRect(x - bandR, y - bandR, 2 * bandR, 2 * bandR);
    }
    /* the five rings of the rising sea, each in the colour of its part */
    if (cam.mix > 0.5) for (const o of form.circles) {
      const c = [0, 1, 2].map((k) => o.of.reduce((a, g) => a + hazeOf(g)[k], 0) / o.of.length), [mx, my] = form.centre, w = wet(deep ? form.when([mx, my, o.z]) : 1);
      back.lineWidth = 1;
      for (let i = 0; i < 90; i++) {
        const p = [i, i + 1].map((j) => toScreen(mx + o.r * Math.cos((j * Math.PI) / 45), my + o.r * Math.sin((j * Math.PI) / 45), o.z));
        if (!p[0][2] || !p[1][2]) continue;
        back.beginPath(); back.moveTo(p[0][0], p[0][1]); back.lineTo(p[1][0], p[1][1]);
        back.strokeStyle = cssColor(c, Math.min(0.6, (LOOK.day ? 0.5 : 0.3) * p[0][2] ** 3) * w * (cam.mix * 2 - 1) * veil * quiet); back.stroke();
      }
    }
    G.forEach((g, i) => {
      const [x, y, f] = centreOf(i), r = 1.1 * g.r * cam.k * f, flat = 1;
      if (r < 3 || x + r < 0 || y + r < 0 || x - r > Wpx || y - r > Hpx) return;
      const a = wet(whenOf(i)) * (dim && g.project && !dim.has(i) ? 0.25 : 1) * quiet * (g.project ? LOOK.haze : (LOOK.day ? 0.95 : 0.5) * data.level[i] ** 1.2) * Math.min(1, 260 / r) * (focus >= 0 && focus !== i ? 0.5 : 1), c = hazeOf(i);
      const grad = back.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, cssColor(c, a)); grad.addColorStop(0.45, cssColor(c, a * 0.4)); grad.addColorStop(0.75, cssColor(c, a * 0.1)); grad.addColorStop(1, cssColor(c, 0));
      back.fillStyle = grad;
      /* a library lies on the ground: its glow is as flat as it is */
      back.save(); back.translate(x, y); back.scale(1, flat); back.translate(-x, -y);
      back.fillRect(x - r, y - r, 2 * r, 2 * r); back.restore();
    });
  }
  function setCamera(u) {
    gl.uniform2f(u.u_origin, W0.x0, W0.y0);
    gl.uniform1f(u.u_span, W0.span);
    gl.uniform2f(u.u_c, cam.cx, cam.cy);
    gl.uniform1f(u.u_k, cam.k * dpr);
    gl.uniform2f(u.u_o, ox() * dpr, oy() * dpr);
    gl.uniform2f(u.u_view, glCanvas.width, glCanvas.height);
    gl.uniform4f(u.u_turn, Math.cos(cam.yaw), Math.sin(cam.yaw), Math.cos(cam.tilt), Math.sin(cam.tilt));
    gl.uniform4f(u.u_deep, cam.cz, away() * dpr, cam.mix, sea >= 1 ? 9 : sea);
    gl.uniform1f(u.u_change, recolour.value);
    gl.uniform4f(u.u_flood, flooded(), clock, still() ? 0 : 1.8 * dpr, still() ? 0 : LOOK.day ? 0.6 : 0.9); gl.uniform1f(u.u_cell, 75 * dpr);
  }
  function drawPoints() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, skyFrame);
    gl.viewport(0, 0, glCanvas.width, glCanvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);             /* light adds up */
    const selecting = sel >= 0, sm = chosen.value;
    gl.useProgram(line.prog);
    gl.bindVertexArray(lineVao);
    setCamera(line.U);
    /* a line keeps its width on screen while the stars shrink, so it dims as they do */
    gl.uniform1f(line.U.u_alpha, veil * ((1 - 0.5 * sm) * (rank ? 0.35 : 1) * Math.max(0.14, Math.min(0.9, cam.k * 0.9))) * Math.max(0.15, Math.min(1, cam.k / 0.6)));
    gl.uniform4f(line.U.u_line, ...LOOK.line, 0);
    gl.uniform1f(line.U.u_stream, 0);
    gl.drawArrays(gl.LINES, 0, plain);
    if (LOOK.day) gl.uniform4f(line.U.u_line, ...LOOK.line, 1);
    gl.uniform1f(line.U.u_alpha, veil * (rank ? 0.25 : 1 - 0.75 * sm) * (LOOK.day ? 2.1 : LOOK.current) * small() ** 1.5);
    gl.uniform1f(line.U.u_stream, drifting && followsCourse() && !still() ? 1.6 : 0);
    gl.drawArrays(gl.LINES, plain, currentEnds);
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    setCamera(U);
    gl.uniform1f(U.u_morph, morph); gl.uniform3fv(U.u_shift, shifts);
    gl.uniform1f(U.u_dpr, dpr);
    gl.uniform1f(U.u_most, most);
    gl.uniform1f(U.u_small, small());
    gl.uniform1f(U.u_alpha, 1 - 0.8 * sm);
    gl.uniform4f(U.u_tint, 0, 0, 0, 0);
    gl.uniform1f(U.u_rank, rank ? 1 : 0);
    gl.uniform4f(U.u_look, LOOK.dust, LOOK.libDust, LOOK.room, LOOK.day ? 1 : 0);
    gl.uniform3f(U.u_silver, ...hex(LOOK.lib));
    gl.drawArrays(gl.POINTS, 0, n);
    if (selecting) drawNeighbours();
    const watered = cam.mix > 0.02 && drawSea();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.useProgram(sky.prog);
    gl.uniform2f(sky.U.u_show, LOOK.exposure, LOOK.day ? 1 : 0);
    gl.uniform1i(sky.U.u_sky, 0); gl.uniform1i(sky.U.u_water, 1); gl.uniform4f(sky.U.u_sea, ...SEA(), watered ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, waterTex); gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(noVao);
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function drawNeighbours() {
    const least = (count) => (count > 500 ? 0.8 : 1.8);     /* below 1 pixel, as many: those without room are dust too */
    const f = neighbours.value;
    gl.uniform4f(U.u_tint, f * USED_BY[0], f * USED_BY[1], f * USED_BY[2], least(usedByCount));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usedByBuf);
    gl.drawElements(gl.POINTS, usedByCount, gl.UNSIGNED_INT, 0);
    gl.uniform4f(U.u_tint, f * USES[0], f * USES[1], f * USES[2], least(usesCount));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, usesBuf);
    gl.drawElements(gl.POINTS, usesCount, gl.UNSIGNED_INT, 0);
  }

  const fontSans = (w, px) => `${w} ${px}px "IBM Plex Sans", system-ui, sans-serif`;
  const fontMono = (px) => `400 ${px}px "IBM Plex Mono", ui-monospace, monospace`;
  /* Every name on the map is in one modern face. Weight says the rank: a library, a cloud, a module. */
  const face = (w, px) => `${w} ${px}px Geist, "IBM Plex Sans", system-ui, sans-serif`;
  const isCentre = (g) => g.package === meta.centre;
  const galaxyStyle = (i) => ({ font: (px) => face(G[i].project || isCentre(G[i]) ? 500 : 400, px), color: hex(G[i].project ? LOOK.title : isCentre(G[i]) ? LOOK.libTitle : LOOK.other) });
  const moduleStyle = (m) => ({ font: face(400, 11.5), color: hex(G[M0.galaxy[m]]?.project ? LOOK.sub : LOOK.other) });
  const loadFonts = () => document.fonts && Promise.all([face(600, 20), face(500, 14), face(400, 12), fontSans(500, 11), fontMono(11)].map((f) => document.fonts.load(f))).then(() => dirty(), () => {});
  loadFonts();
  /* all clouds but these step back; none with null */
  let dim = null;
  function setDim(set) {
    dim = set;
    for (let r = 0; r < n; r++) colors.colors[4 * r + 3] = dim && G[data.galaxy[r]].project && !dim.has(data.galaxy[r]) ? 45 : 255;
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf); gl.bufferData(gl.ARRAY_BUFFER, colors.colors, gl.STATIC_DRAW); dirty();
  }
  /* The look changed: every colour is taken again. A change of colours, as from the spectrum to one colour, blends
     each from the old to the new in OKLab in ms milliseconds, slowly at the start and at the end; previous holds the old. */
  let previous = null;
  const hazeOf = (g) => (recolour.moving ? between(previous.colors.haze(g), colors.haze(g), recolour.value) : colors.haze(g));
  const riverOf = (i) => (recolour.moving && previous.river ? between(previous.river[i], riverColor[i], recolour.value) : riverColor[i]);
  function relook(ms = 0) {
    previous = { colors, river: riverColor, tints: lastTints };
    colors = palette(data); ink = hex(LOOK.title); plane = LOOK.plane; river(); retint();
    fill(colorWasBuf, previous.colors.colors);
    if (previous.tints) fill(tintWasBuf, previous.tints);
    recolour.go(1, ms, cubicInOut, 0);
    USES = [...hex(LOOK.uses), 1]; USED_BY = [...hex(LOOK.usedBy), 1];
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf); gl.bufferData(gl.ARRAY_BUFFER, colors.colors, gl.STATIC_DRAW); setDim(dim);
    loadFonts(); dirty();
  }
  /* a label goes down only where no earlier one is */
  function placer(gap = 0) {
    const boxes = [];
    return (x, y, w, h) => {
      x -= gap; w += 2 * gap; y -= gap / 2; h += gap;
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
  /* over the highest of the clouds of a library on the screen */
  const topOf = (p) => { let best = [0, 1e9]; G.forEach((g, i) => { if (g.package !== p) return; const [x, y, f] = centreOf(i), t = y - g.r * cam.k * f - (g.project ? 34 : 14); if (f && t < best[1]) best = [x, t]; }); return best; };
  const inkC = (a) => cssColor(ink, a);
  const finalGalaxies = new Set(meta.finals.map((r) => data.galaxy[r]));
  
  function drawOverlay() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, Wpx, Hpx);
    const free = placer(cam.mix > 0.02 ? 5 : 0);
    if (sel >= 0 && edges) drawEdges(free);
    const M = meta.modules;

    /* the selected and hovered declarations are always named */
    for (const r of [sel, hover]) {
      if (r < 0) continue;
      const [sx, sy] = star(r);
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(5, radiusPx(r) + 3), 0, 2 * Math.PI);
      ctx.lineWidth = 2;
      ctx.strokeStyle = inkC(0.9);
      ctx.stroke();
      if (names) {
        const s = names[r];
        ctx.font = fontMono(12);
        const w = ctx.measureText(s).width;
        if (free(sx + 5 + radiusPx(r), sy - 9, w + 4, 18)) text(s, sx + 9 + radiusPx(r), sy, fontMono(12), inkC(1), "left");
      }
    }

    if (rank?.others) rank.rows.forEach((a, i) => {
      const b = rank.others[i];
      ctx.beginPath(); ctx.moveTo(...star(a)); ctx.lineTo(...star(b));
      ctx.lineWidth = 1.2; ctx.strokeStyle = inkC(i < 10 ? 0.7 : 0.35); ctx.stroke();
    });
    if (pointed) {
      const { r, m, pairs, dir } = pointed, at = r === undefined ? moduleAt(m) : star(r);
      ctx.lineWidth = 1; ctx.strokeStyle = cssColor(dir === "usedBy" ? USED_BY : USES, Math.max(0.05, Math.min(0.6, 6 / Math.sqrt(pairs.length + 1))));
      /* a few at a time, so that it is darker where many run together */
      for (let i = 0; i < pairs.length; i += 10) {
        ctx.beginPath();
        for (const [a, b] of pairs.slice(i, i + 10)) { ctx.moveTo(...star(a)); ctx.lineTo(...star(b)); }
        ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(...at, Math.max(7, r === undefined ? M.size[m] * cam.k : radiusPx(r) + 4), 0, 2 * Math.PI);
      ctx.lineWidth = 2; ctx.strokeStyle = inkC(0.9); ctx.stroke();
    }
    /* the theorems the project is for, or the first ten of an open list: always, each beside its star
       or on the nearest free line, with a thin rule back to it */
    const goals = (cam.k * 95 < 14 ? meta.finals.slice(0, 1) : meta.finals).map((r) => ({ r, name: names ? last(names[r]) : "" }));
    for (const { m, r, name, place } of names ? (rank ? flags : goals) : []) {
      if (r !== undefined && (r === sel || r === hover)) continue;
      const [sx, sy] = r === undefined ? moduleAt(m) : star(r), s = (rank ? `${place}  ` : "") + (name.length > 24 ? name.slice(0, 23) + "…" : name);
      const chief = !rank && r === meta.main, font = fontMono(chief ? 14 : 11);
      ctx.font = font;
      const w = ctx.measureText(s).width;
      for (let k = 0; k < 24; k++) {
        const y = sy + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 15, x = sx + 16 + w > Wpx - insetR - 8 ? sx - 16 - w : sx + 16;
        if (!free(x - 2, y - 7, w + 4, 14)) continue;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(x < sx ? x + w + 3 : x - 3, y);
        ctx.lineWidth = 0.7; ctx.strokeStyle = cssColor(hex(LOOK.sub), 0.5); ctx.stroke();
        text(s, x, y, font, cssColor(hex(LOOK.title), !rank && sea < 1 && wet(whenOf(data.galaxy[r])) < 1 ? 0.45 : 1), "left");
        break;
      }
    }
    /* each library that has many galaxies, over them: before their titles, as it names them all */
    for (const p of [meta.packages.findIndex((q) => q.project), meta.centre]) {
      const R = meta.packages[p]?.region;
      if (!R || R.r * cam.k < 40) continue;
      const own = meta.packages[p].project, [sx, sy] = deep || cam.tilt > 0.01 || F.name !== "river" || morph < 1 ? topOf(p) : toScreen(R.cx, R.top), name = own ? meta.packages[p].name : meta.packages[p].name[0].toUpperCase() + meta.packages[p].name.slice(1);
      const px = Math.max(13, Math.min(own ? 30 : 22, R.r * cam.k * (own ? 0.075 : 0.14))), font = face(600, px * 1.15);
      ctx.font = font;
      const w = ctx.measureText(name).width, up = [0.8, 1.6, 2.4].map((f) => (sy > 0 ? Math.min(f * px, sy - 0.75 * px) : f * px)).find((d) => free(sx - w / 2, sy - d - px / 2, w, px));
      if (up !== undefined) text(name, sx, sy - up, font, own ? cssColor(hex(LOOK.title), rank ? 0.6 : 0.95) : cssColor(hex(LOOK.libTitle), rank ? 0.5 : 0.85));
    }
    /* the unused libraries: names in the dark */
    for (const [j, u] of (small() < 0.99 && !deep) || morph < 1 ? [] : meta.unused.entries()) {
      const [sx, sy] = both(u.x, u.y, form.unused[j]);
      ctx.font = face(400, 12);
      const w = ctx.measureText(u.name).width;
      const dy = [0, -17, 17, -34, 34].find((d) => free(sx - w / 2, sy + d - 8, w, 16));
      if (dy !== undefined) text(u.name, sx, sy + dy, face(400, 12), cssColor(hex(LOOK.other), (rank ? 0.25 : 0.42) * veil));
    }
    /* galaxies: the title of each that is large enough on screen */
    const title = (g) => g.title || (g.project || isCentre(g) ? last(g.name) : g.name);
    const ringed = (g) => !g.project && !isCentre(g) && (g.count > 100 || g.module < 0 || M0.parent[g.module] < 0);
    G.map((g, i) => i).filter((i) => (G[i].project && (G[i].count >= 10 || finalGalaxies.has(i) || G[i].r * cam.k > 8)) || (G[i].count > 100 && G[i].r * cam.k > 5 && small() > 0.99) || (ringed(G[i]) && small() > 0.99) || i === focus)
      .sort((a, b) => G[b].project - G[a].project || G[b].count - G[a].count)
      .filter((i) => morph === 1 || G[i].project)      /* while the shape changes, only the titles of the proof go along */
      .forEach((i) => {
        const g = G[i], [sx, my, ff] = centreOf(i), near = g.r * cam.k * ff, high = near;
        if (!ff || near > 1.2 * Hpx) return;
        const top = my - high, low = my + high;
        const px = g.project ? Math.max(11, Math.min(19, 8.5 + near * 0.06)) : Math.max(11, Math.min(15, 8 + near * 0.06)), style = galaxyStyle(i), font = style.font(px);
        ctx.font = font;
        const lines = wrap(title(g), g.project ? Math.max(112, 1.7 * near) : 400), w = Math.max(...lines.map((s) => ctx.measureText(s).width));
        const h = lines.length * (px + 2);
        /* above the galaxy, below it or beside it, where no other galaxy is if it can be */
        const mid = (top + low + h) / 2, spots = [[sx, low + h + 2], [sx, top], [sx + near + w / 2, mid], [sx - near - w / 2, mid], ...(cam.mix > 0.02 && g.project ? [0.75, 1.15, 1.6].flatMap((q) => [1, -1].flatMap((a) => [[sx + a * (q * near + w / 2), top + 4], [sx + a * (q * near + w / 2), low + h - 4]])) : [])];
        const clear = ([x, y]) => G.every((o, j) => {
          if (j === i || o.project !== g.project) return true;
          const [ux, uy, uf] = centreOf(j), dx = Math.max(0, Math.abs(ux - x) - w / 2), dy = Math.max(0, Math.abs(uy - y + h / 2) - h / 2);
          return Math.hypot(dx, dy) > (small() < 0.99 ? 0.5 : cam.tilt > 0.01 ? 0.35 : 0.85) * o.r * cam.k * uf;
        });
        /* on a small map a title is under its galaxy or nowhere */
        const spot = [...spots.slice(0, small() < 0.99 ? 1 : isCentre(g) && near < 60 ? 2 : 16).filter(clear), ...(near > 160 || i === focus ? [...spots, [sx, mid]] : [])].find(([x, y]) => free(x - w / 2, y - h - 1, w, h));
        if (!spot) return;
        const [tx, sy] = spot;
        lines.forEach((s, k) => text(s, tx, sy - h + (k + 0.5) * (px + 2), font, cssColor(style.color, (wet(whenOf(i)) < 1 ? 0.32 : 1) * (dim && g.project && !dim.has(i) ? 0.4 : 1) * (rank ? 0.5 : 1) * (g.project ? 0.95 : 0.35 + 0.6 * data.level[i]))));
      });
    /* modules: the ones big enough on screen to be worth a name, broadest first */
    const cand = [];
    const seen = ([x, y, f]) => f && x >= 0 && y >= 0 && x <= Wpx && y <= Hpx;
    for (let m = 0; m < M.name.length; m++) {
      const s = M.size[m] * cam.k;
      if (s < 70 || cam.k < 1.4 || !M.sub[m]) continue;
      if (!isUnderArea(m)) continue;         /* galaxies have their titles */
      if (!seen(moduleAt(m))) continue;
      cand.push(m);
    }
    cand.sort((a, b) => depthOf(a) - depthOf(b) || M.sub[b] - M.sub[a]);
    let budget = 140;
    for (const m of cand) {
      if (!budget) break;
      const [sx, sy] = moduleAt(m);
      const label = last(M.name[m]), { font, color } = moduleStyle(m);
      ctx.font = font;
      const w = ctx.measureText(label).width;
      if (!free(sx - w / 2 - 2, sy - 8, w + 4, 16)) continue;
      text(label, sx, sy, font, cssColor(color, rank ? 0.45 : 0.8));
      budget--;
    }

    /* the stars in view that glow most, once they are large enough on screen */
    if (names && !rank) {
      let left = cam.k < 0.5 ? 6 : cam.k < 2 ? 10 : 16;
      for (const r of byGlow) {
        if (!left || sea < 1 || cam.k < 0.12 || (cam.k < 1 && data.glow[r] < 0.3)) break;
        const disc = data.radius[r] * cam.k;
        if (!data.glow[r] && disc < 4.5) break;
        if (!seen(star(r)) || r === sel || r === hover || meta.finals.includes(r)) continue;
        const [sx, sy] = star(r), full = last(names[r]), s = full.length > 30 ? full.slice(0, 29) + "…" : full;
        ctx.font = fontMono(10.5);
        const w = ctx.measureText(s).width;
        if (!free(sx + disc + 3, sy - 7, w + 4, 14)) continue;
        text(s, sx + disc + 5, sy, fontMono(10.5), cssColor(hex(LOOK.sub), 0.9), "left");
        left--;
      }
    }
    /* a red triangle on what is not fully proved, in every view */
    for (const r of meta.unproved) {
      const [x, y] = star(r);
      if (x < -9 || y < -9 || x > Wpx + 9 || y > Hpx + 9) continue;
      ctx.beginPath(); ctx.moveTo(x, y - 8); ctx.lineTo(x + 8, y + 6); ctx.lineTo(x - 8, y + 6); ctx.closePath();
      ctx.fillStyle = "#ff2d2d"; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = "#fff"; ctx.stroke();
    }
  }
  /* first what glows most, then the larger */
  const byGlow = Uint32Array.from(data.radius.keys()).sort((a, b) => data.glow[b] - data.glow[a] || data.radius[b] - data.radius[a] || a - b);
  const depthCache = new Int16Array(meta.modules.name.length).fill(-1);
  function depthOf(m) {
    if (depthCache[m] >= 0) return depthCache[m];
    const p = meta.modules.parent[m];
    return (depthCache[m] = p < 0 ? 0 : depthOf(p) + 1);
  }
  /* a module below its area (not one of the package-level roots above it) */
  const isUnderArea = (m) => data.areaOf[m] !== m && depthOf(m) > depthOf(data.areaOf[m]);

  function drawEdges(free) {
    const [sx, sy] = star(sel);
    ctx.save(); ctx.globalAlpha = neighbours.value;
    const draw = (list, rgb) => {
      const shown = Math.min(list.length, EDGE_CAP);
      ctx.lineWidth = 1;
      ctx.strokeStyle = cssColor(rgb, Math.max(0.08, Math.min(0.55, 40 / Math.sqrt(shown + 1) / 10)));
      ctx.beginPath();
      /* past the cap, the rarest are drawn: they are the ones that say most */
      const pick = list.length > EDGE_CAP ? rarest(list, EDGE_CAP) : list;
      for (let j = 0; j < pick.length; j++) {
        const r = pick[j];
        const [tx, ty] = star(r);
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
      const [tx, ty] = both(g.cx, g.cy, [0, 1, 2].map((k) => g.items.reduce((s, r) => s + form.P[3 * r + k], 0) / g.items.length));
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
    ctx.restore();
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
    /* only a star by itself can be aimed at; the rest is galaxy */
    let best = -1, bd = cam.k < 1 ? 2 : px;
    for (let r = 0; r < n; r++) {
      if (data.spare[r] * cam.k * 2 < LOOK.room && !first.has(r)) continue;
      const [x, y, f] = star(r);
      if (!f || (data.spare[r] * cam.k * f < LOOK.room && !first.has(r))) continue;
      const d = Math.hypot(x - sx, y - sy) - radiusPx(r) * (rank ? 1 : f);
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
  /* the galaxy at a world point, or -1 */
  const galaxyAt = (sx, sy) => {
    let best = -1, near = 0;
    G.forEach((g, i) => { const [x, y, f] = centreOf(i), r = Math.max(g.r * cam.k * f, 12), flat = 1; if (f > near && Math.hypot(sx - x, (sy - y) / flat) <= r) { best = i; near = f; } });
    return best;
  };

  /* ---------- input ---------- */
  let canTurn = true;                       /* whether a drag turns the 3D view */
  function setTurning(on) { canTurn = on; if (!on && deep) fit(); }
  /* the view moves by itself, as slowly as a cloud of stars seems to: in 3D it turns, and in both it sways and comes a
     little nearer and goes back. It rests while the reader moves it, points at a star or reads about one. */
  let drifting = 0, touched = 0, pace = 0, before = 0, since = 0, course = null;
  /* the way the river's course runs through the middle of the view, on the screen: looked for again every half second */
  function courseHere(now) {
    if (course && now - course.t < 500) return course;
    let b = 0, d = Infinity;
    for (let i = 0; i <= D; i += 2) { const [x, y] = onCourse(i), e = (x - ox()) ** 2 + (y - oy()) ** 2; if (e < d) { d = e; b = i; } }
    const [ax, ay] = onCourse(Math.max(0, b - 3)), [bx, by] = onCourse(Math.min(D, b + 3)), l = Math.hypot(bx - ax, by - ay) || 1;
    return (course = { t: now, x: (bx - ax) / l, y: (by - ay) / l });
  }
  function drift(now) {
    const dt = Math.min(250, now - before) / 1000, wait = anim || change || drag || pinch.size || hover >= 0 || sel >= 0 || now - touched < 1500;
    before = now; pace += ((wait ? 0 : 1) - pace) * Math.min(1, dt * (wait ? 6 : 0.8));
    if (!anim && !change && !drag && !pinch.size && pace > 0.01) {
      const v = 0.6 * pace * dt, w = Math.min(Wpx, Hpx);
      since += v;
      if (followsCourse() && mid) {
        /* in River and Spiral, a long slow float down the course and back, and a little across it */
        const { x, y } = courseHere(now), along = 0.005 * w * Math.cos(0.05 * since) * v, across = 0.00135 * w * Math.cos(0.09 * since + 1) * v;
        Object.assign(cam, slide(cam, along * x - across * y, along * y + across * x));
      } else Object.assign(cam, slide(cam, 0.06 * w * 0.11 * Math.cos(0.11 * since) * v, 0.04 * w * 0.083 * Math.cos(0.083 * since + 1) * v));
      cam.k = clampK(cam.k * Math.exp(0.035 * 0.07 * Math.cos(0.07 * since) * v));
      /* in 3D the view turns, but not along a river: it only tilts a little */
      if (deep) { if (!followsCourse()) cam.yaw += 0.04 * v; cam.tilt = Math.max(0, Math.min(1.5, cam.tilt + (followsCourse() ? 0.05 : 0.08) * 0.06 * Math.cos(0.06 * since) * v)); }
      dirty();
    }
    drifting = requestAnimationFrame(drift);
  }
  function setDrift(on) {
    cancelAnimationFrame(drifting); drifting = 0; pace = 0;
    if (on && !matchMedia("(prefers-reduced-motion: reduce)").matches) { before = performance.now(); drifting = requestAnimationFrame(drift); }
  }
  let drag = null;
  const pinch = new Map();
  overlay.addEventListener("pointerdown", (e) => {
    overlay.setPointerCapture(e.pointerId);
    pinch.set(e.pointerId, [e.offsetX, e.offsetY]);
    drag = { x: e.offsetX, y: e.offsetY, moved: false, turn: deep && canTurn && !e.shiftKey && !e.ctrlKey && e.button === 0, from: { ...cam } };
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
      Object.assign(cam, slide(cam, (a[0] + b[0] - c[0] - d[0]) / 2, (a[1] + b[1] - c[1] - d[1]) / 2)); dirty();
      drag = null;
      return;
    }
    if (drag && e.buttons) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) {
        if (drag.turn) { cam.yaw = drag.from.yaw - dx * 0.006; cam.tilt = Math.max(0, Math.min(1.5, drag.from.tilt - dy * 0.006)); }
        else Object.assign(cam, slide(drag.from, -dx, -dy));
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
    const g = galaxyAt(e.offsetX, e.offsetY);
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
  overlay.addEventListener("contextmenu", (e) => { if (deep) e.preventDefault(); });
  for (const kind of ["pointerdown", "pointerup", "wheel"]) overlay.addEventListener(kind, () => { touched = performance.now(); }, { passive: true });
  new ResizeObserver(resize).observe(glCanvas);
  resize();
  fit(0);
  setTimeout(() => prepare(), 2500);

  return {
    cam, setDeep, setTurning, setDrift, whole, project, setShape, setSea, setDim, get flat() { return F; }, get source() { return src; }, flyToModule, get form() { return form; }, star, centreOf, setFocus, setRank, setPointed, flyToGalaxy, setSelection, setNames, setInset, fit, flyTo, flyToPoint, flyToRegion,
    zoomBy: (m) => zoomAt(ox(), oy(), m),
    toScreen, pick, dirty,
    /* where a star is on the screen, if it is seen by itself there, with its size */
    shown: (r) => { const [x, y, f] = star(r); return f && (data.spare[r] * cam.k * f >= LOOK.room || first.has(r)) && x > 8 && y > 8 && x < Wpx - insetR - 8 && y < Hpx - 8 ? [x, y, Math.max(1, radiusPx(r) * f)] : null; },
    relook, setWater, get recolouring() { return recolour.value; }, get water() { return waterIn(deep && !followsCourse() ? form : F) ?? { at: -1, seen: 0 }; }, get families() { return families(meta); }, areaColor: (a) => colors.areaColor(a), galaxyColor: (g) => colors.galaxyColor(g),
  };
}
