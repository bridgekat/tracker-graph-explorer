/* Colour on a screen, and in OKLab, the space in which equal steps look equal. A colour here is [r, g, b], each 0 to 1,
   as the screen shows it (sRGB). OKLab is the work of Björn Ottosson; its matrices are his. */

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toScreen = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const times = (M, v) => M.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const LMS = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]];
const LAB = [[0.2104542553, 0.793617785, -0.0040720468], [1.9779984951, -2.428592205, 0.4505937099], [0.0259040371, 0.7827717662, -0.808675766]];
const FROM_LAB = [[1, 0.3963377774, 0.2158037573], [1, -0.1055613458, -0.0638541728], [1, -0.0894841775, -1.291485548]];
const FROM_LMS = [[4.0767416621, -3.3077115913, 0.2309699292], [-1.2684380046, 2.6097574011, -0.3413193965], [-0.0041960863, -0.7034186147, 1.707614701]];

const toLab = (rgb) => times(LAB, times(LMS, rgb.map(toLinear)).map((v) => Math.cbrt(Math.max(0, v))));
const linearOf = (lab) => times(FROM_LMS, times(FROM_LAB, lab).map((v) => v * v * v));
const clamp = (v) => Math.max(0, Math.min(1, v));
const fromLab = (lab) => linearOf(lab).map((v) => toScreen(clamp(v)));

/* the colour a part t of the way from a to b, without the dark, muddy middle a mix on the screen has */
export function between(a, b, t) {
  const p = toLab(a), q = toLab(b);
  return fromLab(p.map((v, k) => v + t * (q[k] - v)));
}

/* OKLCH, OKLab by lightness, chroma and hue in degrees: with as much colour as the screen can show */
export function oklch(L, C, h) {
  const at = (c) => [L, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  while (C > 0.02 && !linearOf(at(C)).every((v) => v > -0.002 && v < 1.002)) C -= 0.005;
  return fromLab(at(C));
}
/* a colour's hue in degrees and its chroma */
export function hueOf(rgb) {
  const [, a, b] = toLab(rgb);
  return [((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, Math.hypot(a, b)];
}

export const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
export const toHex = (rgb) => "#" + rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
export const cssColor = ([r, g, b], a = 1) => `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;

/* The same blend for the GPU, so that a star and a line change colour as the canvas does */
export const GLSL_LAB = `
vec3 toLab(vec3 c) {
  vec3 l = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  vec3 m = pow(max(mat3(0.4122214708, 0.2119034982, 0.0883024619, 0.5363325363, 0.6806995451, 0.2817188376, 0.0514459929, 0.1073969566, 0.6299787005) * l, 0.0), vec3(1.0 / 3.0));
  return mat3(0.2104542553, 1.9779984951, 0.0259040371, 0.7936177850, -2.4285922050, 0.7827717662, -0.0040720468, 0.4505937099, -0.8086757660) * m;
}
vec3 fromLab(vec3 c) {
  vec3 m = mat3(1.0, 1.0, 1.0, 0.3963377774, -0.1055613458, -0.0894841775, 0.2158037573, -0.0638541728, -1.2914855480) * c;
  vec3 l = clamp(mat3(4.0767416621, -1.2684380046, -0.0041960863, -3.3077115913, 2.6097574011, -0.7034186147, 0.2309699292, -0.3413193965, 1.7076147010) * (m * m * m), 0.0, 1.0);
  return mix(12.92 * l, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
}
vec3 between(vec3 a, vec3 b, float t) { return t >= 1.0 ? b : fromLab(mix(toLab(a), toLab(b), t)); }
`;
