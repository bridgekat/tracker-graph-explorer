/* The look: one for a dark screen and one for a light one. Only the look is chosen here; which
   colour a cloud has is computed below. spectrum: the seven colours of the visible spectrum, red to violet,
   each as lightness, strength and hue in OKLCH, subdued; gap: the part of it between families; weight:
   the steps in lightness of neighbours, by threes. room: the pixels a
   star keeps to the nearest brighter one, or it is dust. The rest of the numbers say how much light
   the dust of the project and of the libraries, the haze, and all together have. */
const DARK = {
  day: false, plane: "#0b0c10", paper: "#14161a", rule: "#2b2f37", ink: "#ffffff", ink2: "#c3cad2", ink3: "#8d96a1", uses: "#58c4dd", usedBy: "#fc6255",
  title: "#ffffff", sub: "#c9d1da", lib: "#e6edf3", libTitle: "#b9c7d3", other: "#7f8a96", line: [0.66, 0.72, 0.8],
  gap: 0.09, weight: [0.02, -0.03, 0], spectrum: [[0.71, 0.15, 22], [0.77, 0.125, 52], [0.86, 0.1, 92], [0.79, 0.125, 150], [0.75, 0.12, 235], [0.68, 0.14, 274], [0.73, 0.15, 308]],
  dust: 1, libDust: 1, room: 6, haze: 0.42, exposure: 1.25, river: 0.05, current: 1,
};
const LIGHT = {
  day: true, plane: "#fbfcfd", paper: "#ffffff", rule: "#e0e4e9", ink: "#12151b", ink2: "#434a55", ink3: "#6b7480", uses: "#1c8fb0", usedBy: "#d9493d",
  title: "#12151b", sub: "#59616d", lib: "#a3abb6", libTitle: "#5a6472", other: "#828b97", line: [0.62, 0.68, 0.77],
  gap: 0.09, weight: [0.02, -0.03, 0], spectrum: [[0.67, 0.135, 22], [0.74, 0.115, 52], [0.82, 0.105, 92], [0.73, 0.105, 150], [0.69, 0.105, 235], [0.62, 0.12, 274], [0.66, 0.13, 308]],
  dust: 0.17, libDust: 0.3, room: 13, haze: 0.5, exposure: 1.4, river: 0.022, current: 0.7,
};
/* the map reads LOOK as it draws; the page around it has the same colours as CSS variables */
export let LOOK = DARK;
/* the hues a viewer can choose for a project in one colour: any hue of the spectrum, these seven at hand */
export const HUES = { Red: 20, Orange: 50, Yellow: 92, Green: 158, Blue: 248, Indigo: 275, Violet: 300 };
/* the pale end and the deep end of a single colour, by day or not, in OKLCH. Near orange and yellow both ends stay
   lighter, by degrees: dark, they would be brown and olive. strength: 0 is grey, 1 the full colour. */
const BASE = { day: [[0.84, 0.055], [0.5, 0.2]], night: [[0.89, 0.08], [0.64, 0.2]] };
const WARM = [
  { at: 50, wide: 26, day: [[0.85, 0.07], [0.62, 0.17]], night: [[0.9, 0.065], [0.71, 0.17]] },
  { at: 92, wide: 30, day: [[0.9, 0.085], [0.74, 0.15]], night: [[0.94, 0.06], [0.82, 0.155]] },
];
const around = (h, at) => Math.abs(((h - at + 540) % 360) - 180);
export function rampOf(h, day, strength = 1) {
  const key = day ? "day" : "night";
  let ends = BASE[key];
  for (const w of WARM) {
    const q = Math.max(0, 1 - around(h, w.at) / w.wide), s = q * q * (3 - 2 * q);
    ends = ends.map((e, i) => e.map((v, j) => v + s * (w[key][i][j] - v)));
  }
  return ends.map(([l, c]) => [l, Math.max(0.012, c * strength), h]);
}
/* the colour of the buttons, tabs, links and chosen controls: one hue, light enough to read on a dark page and dark
   enough on a light one */
export const ACCENTS = { Starlight: [272, 1], Ice: [225, 1], Aurora: [165, 1], Ember: [48, 1], Rose: [355, 1], Graphite: [260, 0] };
export function accentOf(h, strength, day) {
  const c = strength * (day ? 0.15 : 0.1);
  return { text: day ? [0.5, c, h] : [0.82, c, h], strong: day ? [0.42, c, h] : [0.9, 0.7 * c, h], wash: day ? [0.95, 0.03 * strength + 0.004, h] : [0.33, 0.045 * strength + 0.004, h] };
}
export function setLook(dark, one = null, accent = [272, 1]) {
  const hue = one ? one[0] : null;
  LOOK = { ...(dark ? DARK : LIGHT), hue, ramp: one && rampOf(one[0], !dark, one[1]) };
  /* a line of the selection keeps clear of the chosen hue */
  if (hue !== null && around(hue, 220) < 45) LOOK.uses = dark ? "#63d69c" : "#1c8a55";
  if (hue !== null && around(hue, 28) < 40) LOOK.usedBy = dark ? "#b79bff" : "#7a4fd0";
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  for (const key of ["plane", "paper", "rule", "ink", "ink2", "ink3", "uses", "usedBy"]) root.style.setProperty(`--${key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`, LOOK[key]);
  LOOK.accent = accentOf(accent[0], accent[1], !dark);
  for (const [k, v] of Object.entries(LOOK.accent)) root.style.setProperty(k === "text" ? "--accent" : `--accent-${k}`, `oklch(${v[0]} ${v[1]} ${v[2]})`);
}

/* The colour of a project cloud, from Lean alone. Its top module is its family, and the family with more
   declarations comes first. The spectrum is shared by the families, and a
   family's share by its clouds in the order of the proof. Neighbours also differ in weight, by threes.
   The last steps have no folder: they take the family they use most. */
export function families({ galaxies: G, parts, links }) {
  const river = parts.flatMap((p) => p.galaxies), root = (i) => (G[i].module < 0 && !G[i].name.includes(".") ? null : G[i].name.split(".")[0]);
  const of = new Map(river.map((i) => [i, root(i)]));
  for (const i of river) if (!of.get(i)) {
    const sum = {};
    for (const l of links) if (l.a === i && of.get(l.b)) sum[of.get(l.b)] = (sum[of.get(l.b)] || 0) + l.count;
    of.set(i, Object.entries(sum).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "");
  }
  const names = [...new Set(of.values())], size = (f) => river.reduce((a, i) => a + (of.get(i) === f ? G[i].count : 0), 0);
  names.sort((a, b) => size(b) - size(a));
  const gap = names.length > 1 ? LOOK.gap / (names.length - 1) : 0, share = (1 + gap) / names.length - gap, step = share + gap, S = LOOK.spectrum;
  const many = (q, k) => { const u = Math.min(S.length - 1.0001, q * (S.length - 1)), i = Math.floor(u), [l, c, h] = S[i].map((v, j) => v + (u - i) * (S[i + 1][j] - v)); return [l + LOOK.weight[k % 3], c, h]; };
  /* One colour: the first family has the pale part and the last the deep part, with a clear step between two
     families, and inside a family the colour deepens a little along the proof. */
  const one = (f, k, all) => {
    const F = names.length, q = all > 1 ? k / (all - 1) : 0.5, at = F > 1 ? (f + 0.45 * q) / (F - 0.55) : q, [pale, deep] = LOOK.ramp;
    return pale.map((v, j) => v + (deep[j] - v) * at);
  };
  return names.map((name, f) => {
    const clouds = river.filter((i) => of.get(i) === name);
    if (LOOK.hue !== null) return { name, count: size(name), clouds: clouds.map((i, k) => ({ i, lch: one(f, k, clouds.length) })) };
    return { name, count: size(name), clouds: clouds.map((i, k) => ({ i, lch: many(f * step + (clouds.length > 1 ? (share * k) / (clouds.length - 1) : share / 2), k) })) };
  });
}
