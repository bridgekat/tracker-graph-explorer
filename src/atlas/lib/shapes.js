/* Where everything is, flat and in 3D, in each shape. In every shape one direction is the order of
   Lean's dependencies, and nothing else:
   - a cloud of the project has its place in the proof, from 0 to 1;
   - an area of a library has the mean of the longest chains below its stars;
   - in 3D, inside a cloud or an area, a star is further along than each star there that it uses.
   The water follows that direction: it reaches everything in this order, the main theorem last. */
export const SHAPES = { river: "River", sea: "Rising sea", spiral: "Spiral", nut: "Nut" };
export const CENTRES = { goal: "Main goal", library: "Mathlib" };
export const about = (name, inside, deep) => ({
  river: "River (flow layout in dependency order): " + (deep ? "higher is later in the proof. The libraries lie below its source." : "the proof flows from the basic definitions, on the left, to the main goal."),
  sea: `Rising sea (layered layout in dependency order): higher is later in the proof. The libraries are the sea bed (base layer), the five parts of the proof are five ${deep ? "rings" : "terraces"} (dependency layers) above it, and the main goal is the last rock the sea covers.`,
  spiral: "Spiral (spiral layout in dependency order): " + (deep ? "the river winds up round one axis. Higher is later in the proof." : "the river winds inwards. Nearer to the centre is later in the proof."),
  nut: "Nut (concentric layout in dependency order): " + (inside === "goal" ? "nearer to the centre is later in the proof. The main goal is in the centre, and the sea of the libraries closes in round it." : "further out is later in the proof. Lean core and Mathlib are in the centre, and the main goal is on the outer shell (outer layer). The sea grows from the centre like a drop."),
}[name]);
const TAU = 2 * Math.PI, GOLD = Math.PI * (3 - Math.sqrt(5));
/* as many stars at each height as a ball has there */
const ball = (q) => { let a = -1, b = 1; for (let i = 0; i < 20; i++) { const m = (a + b) / 2; if ((3 * m - m ** 3 + 2) / 4 < q) a = m; else b = m; } return a; };
const ballAt = Float32Array.from({ length: 2049 }, (_, i) => ball(Math.min(0.9995, Math.max(0.0005, i / 2048))));
const mix = (a, b, s) => a.map((v, k) => v + s * (b[k] - v)), far = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));

/* what all shapes are made from, once */
export function source(data) {
  const { meta, n, galaxy, chain } = data, G = meta.galaxies, parts = meta.parts.map((p) => p.galaxies), order = parts.flat(), N = order.length - 1;
  const t = new Float32Array(G.length).fill(-1), of = G.map(() => []), mean = new Float64Array(G.length);
  order.forEach((g, k) => { t[g] = k / N; });
  for (let r = 0; r < n; r++) { of[galaxy[r]].push(r); mean[galaxy[r]] += chain[r]; }
  of.forEach((l, g) => { mean[g] /= Math.max(1, l.length); l.sort((x, y) => chain[x] - chain[y] || ((x * 0.618034) % 1) - ((y * 0.618034) % 1)); });
  const libs = G.map((_, i) => i).filter((i) => !G[i].project), large = libs.filter((i) => G[i].count > 30), most = large.reduce((m, i) => Math.max(m, mean[i]), 1);
  /* how far along a library area is, 0 to 1; the square root because most areas have short chains */
  const along = (g) => Math.min(1, Math.sqrt(mean[g] / most)), xs = order.map((g) => [G[g].x - G[g].r, G[g].x + G[g].r]).flat(), x0 = Math.min(...xs), x1 = Math.max(...xs);
  /* the place of a star in its cloud, 0 to 1 */
  const inside = new Float32Array(n); of.forEach((l) => l.forEach((r, i) => { inside[r] = (i + 0.5) / l.length; }));
  return {
    data, meta, G, n, galaxy, order, parts, N, t, of, libs, large, along, inside, W: x1 - x0, px: (x0 + x1) / 2,
    off: Float32Array.from({ length: 2 * n }, (_, k) => (k % 2 ? data.y(k >> 1) - G[galaxy[k >> 1]].y : data.x(k >> 1) - G[galaxy[k >> 1]].x)),
    home: G.map((g) => [g.x, g.y]), homeUnused: meta.unused.map((u) => [u.x, u.y]), homePath: meta.river, world: { ...meta.world }, xy: data.xy.slice(),
    links: meta.links.filter((l) => G[l.a].project && G[l.b].project),
  };
}
/* the clouds of each part of the proof, in a ring or a row: turned so that the lines to the ring below are short */
const rings = (s, radius) => {
  const turn = []; let below = [];
  s.parts.forEach((p, k) => {
    const list = p.filter((g) => s.t[g] < 1), at = (a, i) => [radius(k) * Math.cos(a + (TAU * i) / list.length), radius(k) * Math.sin(a + (TAU * i) / list.length)];
    let best = [Infinity, 0];
    for (let a = 0; a < TAU; a += TAU / 72) {
      let cost = 0;
      list.forEach((g, i) => { for (const l of s.links) { const o = l.a === g ? l.b : l.b === g ? l.a : -1, q = below.find((x) => x[0] === o); if (q) cost += Math.sqrt(l.count) * far(at(a, i), q[1]); } });
      if (cost < best[0]) best = [cost, k ? a : 2.2];
    }
    turn[k] = list.map((g, i) => [g, at(best[1], i)]);
    below = [...below, ...turn[k]];
  });
  return turn;
};

/* from A to B round the middle O, not through it: `turn` is how much of the angle is done, and `out` of the distance */
export function arc(O, A, B, turn, out) {
  const a = A.map((v, k) => v - O[k]), b = B.map((v, k) => v - O[k]), la = Math.hypot(...a), lb = Math.hypot(...b);
  if (Math.min(la, lb) < 300) return mix(A, B, out);
  const cos = Math.max(-1, Math.min(1, a.reduce((x, v, k) => x + (v / la) * (b[k] / lb), 0))), w = Math.acos(cos);
  if (w < 0.02) return mix(A, B, out);
  /* the way to turn: towards B, or any way if B is just opposite */
  let side = b.map((v, k) => v / lb - cos * (a[k] / la)), ls = Math.hypot(...side);
  if (ls < 1e-4) { side = [-a[1], a[0], 0].slice(0, a.length); ls = Math.hypot(...side) || 1; }
  const l = la + (lb - la) * out;
  return O.map((o, k) => o + l * (Math.cos(turn * w) * (a[k] / la) + Math.sin(turn * w) * (side[k] / ls)));
}
export const nearest = (path, c) => { let b = 0, d = Infinity; for (let i = 0; i < path.length; i++) { let e = 0; for (let k = 0; k < c.length; k++) e += (path[i][k] - c[k]) ** 2; if (e < d) { d = e; b = i; } } return b; };
/* how far along a flat place is, 0 to 1: up the page, along the path, or towards or from the middle; `g` is its cloud */
function timed(s, f) {
  const own = s.G.map((g, i) => [i, g]).filter(([i]) => s.of[i].length), L = f.path ? f.path.length - 1 : 1;
  if (f.kind === "path") return { ...f, when: (p, g = -1) => (g >= 0 && !s.G[g].project ? 0.25 * s.along(g) : 0.27 + (0.73 * nearest(f.path, g >= 0 ? f.C[g] : p)) / L) };
  const raw = f.kind === "level" ? (p) => -p[1] : (p) => (f.inside === "library" ? 1 : -1) * Math.hypot((p[0] - f.centre[0]) / 1.12, p[1]), sign = f.kind === "level" ? 1 : 1;
  const v = own.map(([i, g]) => [raw(f.C[i]), g.r]), lo = Math.min(...v.map(([a, r]) => a - r * sign)), hi = Math.min(f.kind === "round" && f.inside !== "library" ? 0 : Infinity, Math.max(...v.map(([a, r]) => a + r)));
  return { ...f, when: (p) => (raw(p) - lo) / (hi - lo), level: (q) => lo + q * (hi - lo) };
}

/* ---------- flat ---------- */
/* Each shape has the same clouds, only moved, so a cloud looks the same in all of them. */
export function flat(s, name, inside) {
  const { G, order, W, N, t, libs, along } = s, k0 = 0.05, C = s.home.map((c) => [...c]), unused = s.homeUnused.map((c) => [...c]);
  if (name === "river") return timed(s, { name, C, unused, path: s.homePath, world: s.world, kind: "path" });
  /* a cloud and the room its title takes; boxes that overlap are pushed apart and stay near where they want to be */
  const title = (g) => (G[g].title || (G[g].package === s.meta.centre ? G[g].name.split(".").pop() : G[g].name)), box = (g) => { const l = title(g).length; return { w: Math.max(G[g].r, (Math.min(l, 18) * 6.8) / k0 / 2) + 120, up: G[g].r + 80, down: G[g].r + (15 * Math.ceil(l / 17) + 6) / k0 }; };
  /* `keep` puts a cloud back to its place in the order after each step, so that it moves only along its row or ring */
  const spread = (list, pull, steps = 900, keep = null) => {
    const B = list.map(box), want = list.map((g) => [...C[g]]);
    for (let q = 0; q < steps; q++) {
      const cool = 1 - q / steps;
      list.forEach((g, i) => { for (let k = 0; k < 2; k++) C[g][k] += pull * cool * (want[i][k] - C[g][k]); });
      for (let i = 0; i < list.length; i++) for (let j = 0; j < i; j++) {
        const a = C[list[i]], b = C[list[j]], dx = a[0] - b[0], dy = a[1] + (B[i].down - B[i].up) / 2 - b[1] - (B[j].down - B[j].up) / 2, ox = B[i].w + B[j].w - Math.abs(dx), oy = (B[i].up + B[i].down + B[j].up + B[j].down) / 2 - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        const pin = (g) => (t[g] === 1 ? 0 : 1), sum = pin(list[i]) + pin(list[j]) || 1;
        if (keep === "row" ? Math.abs(want[i][1] - want[j][1]) < 1300 || ox < oy : ox < oy) { const m = (dx < 0 ? -1 : 1) * ox; a[0] += (m * pin(list[i])) / sum; b[0] -= (m * pin(list[j])) / sum; } else { const m = (dy < 0 ? -1 : 1) * oy; a[1] += (m * pin(list[i])) / sum; b[1] -= (m * pin(list[j])) / sum; }
      }
      if (keep) list.forEach((g, i) => {
        if (keep === "row") { C[g][1] = want[i][1]; return; }
        const x = (C[g][0] - s.px) / keep, l = Math.hypot(x, C[g][1]) || 1, r = Math.hypot((want[i][0] - s.px) / keep, want[i][1]);
        C[g] = [s.px + (keep * x * r) / l, (C[g][1] * r) / l];
      });
    }
  };
  const big = libs.filter((g) => G[g].count > 100), tiny = libs.filter((g) => G[g].count <= 100);
  let path = null, kind = "path", centre = [s.px, 0], pool = null;
  if (name === "sea") {
    /* the sea seen from the side: five terraces, and the libraries along the bed */
    kind = "level";
    const rows = s.parts.map((p) => p.filter((g) => t[g] < 1)), half = [8200, 7700, 7000, 6700, 3600], step = 2700;
    const inner = new Map();
    rows.forEach((row, k) => {
      /* in a row each cloud is over those below it that it has most lines with */
      const x = (g) => { let a = 0, b = 0; for (const l of s.links) { const o = l.a === g ? l.b : l.b === g ? l.a : -1; if (inner.has(o)) { const w = Math.sqrt(l.count); a += w * inner.get(o); b += w; } } return b ? a / b : 0; };
      const line = k ? [...row].sort((a, b) => x(a) - x(b)) : row;
      line.forEach((g, i) => { const u = line.length > 1 ? (2 * i) / (line.length - 1) - 1 : 0; inner.set(g, u * half[k]); C[g] = [s.px + u * half[k], -step * k - 900 * (row.indexOf(g) / row.length)]; });
    });
    const top = order[N]; C[top] = [s.px, -step * 4.95 - 900];
    spread(order, 0.02, 900, "row");
    const bottom = Math.max(...order.map((g) => C[g][1] + box(g).down)) + 2500;
    pool = bottom - 1900;
    /* the areas with the longest chains are nearest to the proof; Lean core is below and outside */
    const sides = [...big].sort((a, b) => G[b].count - G[a].count), mine = sides.filter((g) => G[g].package === s.meta.centre), rest = sides.filter((g) => G[g].package !== s.meta.centre);
    mine.forEach((g, i) => { C[g] = [s.px + 900 * (i % 2 ? 1 : -1) * Math.ceil(i / 2), bottom + 2700 * (1 - along(g))]; });
    spread(mine, 0.03, 600);
    const floor = Math.max(...mine.map((g) => C[g][1] + box(g).down)) + 250;
    rest.forEach((g, i) => { C[g] = [s.px - 7600 + (15200 * (i + 0.5)) / rest.length, floor + 300 * (i % 2)]; });
    tiny.forEach((g, i) => { C[g] = [s.px - 8400 + (16800 * (i + 0.5)) / tiny.length, bottom + 3500 + 160 * Math.sin(i * 2.4)]; });
    const low = Math.max(...big.map((g) => C[g][1] + box(g).down)) + 350;
    tiny.forEach((g) => { C[g][1] += low - bottom - 3500; });
    let sum = 0; const letters = unused.map((_, i) => s.meta.unused[i].name.length + 6), all = letters.reduce((a, b) => a + b, 0);
    letters.forEach((l, i) => { unused[i] = [s.px - 8400 + (16800 * (sum + l / 2)) / all, low + 700]; sum += l; });
  } else if (name === "spiral") {
    const R = 7300, turns = 2.05, at = (u) => { const a = -TAU * turns * u ** 0.86 + 2.75, r = R * (1 - u) ** 0.8; return [s.px + 900 + 1.08 * r * Math.cos(a), r * Math.sin(a)]; };
    const fine = Array.from({ length: 4001 }, (_, i) => at(i / 4000)), run = [0]; for (let i = 1; i <= 4000; i++) run.push(run[i - 1] + far(fine[i], fine[i - 1]));
    const along2 = (q) => { let lo = 0, hi = 4000; while (lo < hi) { const m = (lo + hi) >> 1; if (run[m] < q * run[4000]) lo = m + 1; else hi = m; } return fine[lo]; };
    path = Array.from({ length: 241 }, (_, i) => along2(i / 240));
    const room = order.map((g) => G[g].r + 620), all = room.reduce((a, b) => a + b, 0); let sum = 0;
    order.forEach((g, k) => { C[g] = [...along2(k === N ? 1 : (sum + room[k] / 2) / all)]; sum += room[k]; });
    spread(order, 0.08);
    centre = at(1);
  } else {
    kind = "round";
    const out = inside === "library", put = (list, radius, first) => list.forEach((g, k) => { const a = first + GOLD * k, r = radius(g, k); C[g] = [s.px + 1.12 * r * Math.cos(a), r * Math.sin(a)]; });
    if (out) {
      /* Lean core and Mathlib inside, the proof in shells round them, the main theorem at the top */
      put([...libs].sort((a, b) => along(a) - along(b)), (g) => 400 + 2900 * along(g) ** 1.4, 0.4);
      spread(big, 0.02, 500);
      const edge = Math.max(...big.map((g) => Math.hypot((C[g][0] - s.px) / 1.12, C[g][1]) + G[g].r)) + 350;
      tiny.forEach((g, i) => { const a = (TAU * i) / tiny.length; C[g] = [s.px + 1.12 * edge * Math.cos(a), edge * Math.sin(a)]; });
      unused.forEach((_, i) => { const a = (TAU * (i + 0.5)) / unused.length; unused[i] = [s.px + 1.12 * (edge + 500) * Math.cos(a), (edge + 500) * Math.sin(a)]; });
      const from = edge + 1700, to = edge + 5200;
      order.forEach((g) => { const a = Math.PI / 2 + TAU * 2 * (1 - t[g]) ** 0.95 + Math.PI, r = from + (to - from) * t[g]; C[g] = [s.px + 1.12 * r * Math.cos(a), r * Math.sin(a)]; });
      spread(order, 0.02, 900, 1.12);
    } else {
      put(order, (g) => 7400 * Math.sqrt(1 - t[g]), 2.2);
      C[order[N]] = [s.px, 0];
      spread(order, 0.01, 1500, 1.12);
      const edge = Math.max(...order.map((g) => Math.hypot((C[g][0] - s.px) / 1.12, C[g][1]) + G[g].r)) + 1100;
      const wide = [...big].sort((a, b) => G[b].count - G[a].count); wide.forEach((g, k) => { const a = (TAU * ((k * 7) % wide.length)) / wide.length, r = edge + 1500 * (1 - along(g)); C[g] = [s.px + 1.12 * r * Math.cos(a), r * Math.sin(a)]; });
      spread(wide, 0.05, 500);
      const rim = Math.max(...wide.map((g) => Math.hypot((C[g][0] - s.px) / 1.12, C[g][1]) + G[g].r)) + 500;
      tiny.forEach((g, i) => { const a = (TAU * i) / tiny.length; C[g] = [s.px + 1.12 * rim * Math.cos(a), rim * Math.sin(a)]; });
      unused.forEach((_, i) => { const a = (TAU * (i + 0.5)) / unused.length; unused[i] = [s.px + 1.12 * (rim + 600) * Math.cos(a), (rim + 600) * Math.sin(a)]; });
    }
  }
  const b = [Infinity, -Infinity, Infinity, -Infinity], grow = (x, y, w, up, down) => { b[0] = Math.min(b[0], x - w); b[1] = Math.max(b[1], x + w); b[2] = Math.min(b[2], y - up); b[3] = Math.max(b[3], y + down); };
  G.forEach((g, i) => { const q = g.project ? box(i) : { w: g.r, up: g.r, down: g.r }; grow(C[i][0], C[i][1], q.w, q.up, q.down); });
  unused.forEach(([x, y], i) => grow(x, y, (3.6 * s.meta.unused[i].name.length) / k0, 160, 160));
  grow(C[order[N]][0], C[order[N]][1], 0, 1500, 0);
  const pad = 250, w = b[1] - b[0] + 2 * pad, h = b[3] - b[2] + 2 * pad;
  return timed(s, { name, inside, C, unused, path, kind, centre, pool, world: { x0: b[0] - pad, y0: b[2] - pad, w, h, span: Math.max(w, h), k: Math.min(960 / w, 850 / h) } });
}

/* ---------- in 3D ---------- */
export function solid(s, name, inside) {
  const { G, order, N, W, px, t, libs, large, along, meta, n, galaxy, of } = s, C = G.map(() => [0, 0, 0]), unused = meta.unused.map(() => [0, 0, 0]), axis = G.map(() => [0, 0, 1]);
  const round = name === "nut", out = inside === "library", base = G[order[0]].r, H = { river: 0.8, sea: 0.62, spiral: 0.95, nut: 1 }[name] * W, under = name === "river" ? 0 : name === "sea" ? 0.2 * W : 0.17 * W;
  let path = null, pool = null, circles = [];
  const apart = (list, gap, steps) => { for (let q = 0; q < steps; q++) for (const i of list) for (const j of list) if (j < i) { const d = C[i].map((v, k) => v - C[j][k]), l = Math.hypot(...d) || 1, want = G[i].r + G[j].r + gap; if (l < want) { const m = (want - l) / l / 2; for (let k = 0; k < 2; k++) { C[i][k] += m * d[k]; C[j][k] -= m * d[k]; } } } };
  /* ---- the libraries */
  if (name === "river" || name === "spiral") {
    const turned = name === "spiral", high = turned ? 0.2 * W : 0.31 * W, put = ([x, y]) => (turned ? [px + y * 1.28, -x * 1.6] : [x * 1.05, y * 0.65]);
    for (const g of libs) C[g] = [...put(s.home[g]), -high * (1 - along(g)) - under];
    apart(large, 60, 60);
    s.homeUnused.forEach((u, i) => { unused[i] = [...put(u), -high - under]; });
  } else if (name === "sea") {
    /* the sea bed: the largest areas in the middle, as the seeds of a sunflower, the rest further out */
    const bySize = [...libs].sort((a, b) => G[b].count - G[a].count);
    bySize.forEach((g, k) => { const r = 0.6 * W * Math.sqrt((k + 0.35) / 40), a = GOLD * k + 0.9; C[g] = [px + Math.min(r, 0.66 * W) * Math.cos(a), Math.min(r, 0.66 * W) * Math.sin(a), -under - 0.2 * W * (1 - along(g))]; });
    apart(large, 260, 120);
    unused.forEach((_, i) => { const a = (TAU * i) / unused.length; unused[i] = [px + 0.76 * W * Math.cos(a), 0.76 * W * Math.sin(a), -under - 0.2 * W]; });
  }
  /* ---- the proof */
  if (name === "river") {
    for (const g of order) C[g] = [...s.home[g], base + H * t[g]];
    const mid = s.homePath, near = order.map((g) => { let b = 0, d = Infinity; mid.forEach((p, i) => { const e = far(p, s.home[g]); if (e < d) { d = e; b = i; } }); return b; }).sort((a, b) => a - b), zs = order.map((g) => C[g][2]);
    const z = mid.map((_, i) => { let k = near.findIndex((v) => v >= i); if (k < 0) return zs.at(-1); if (!k) return zs[0] * (near[0] ? i / near[0] : 1); const a = near[k - 1], b = near[k]; return zs[k - 1] + (zs[k] - zs[k - 1]) * (b > a ? (i - a) / (b - a) : 1); });
    path = mid.map(([x, y], i) => { const a = z.slice(Math.max(0, i - 6), i + 7); return [x, y, a.reduce((p, q) => p + q, 0) / a.length]; });
  } else if (name === "spiral") {
    const R = (u) => 0.4 * W * (1 - 0.45 * u), at = (u) => { const a = -TAU * 1.6 * u + 2.6; return [px + R(u) * Math.cos(a), R(u) * Math.sin(a), base + H * u]; };
    let sum = 0; const all = order.reduce((a, g) => a + G[g].r + 260, 0);
    order.forEach((g, k) => { const u = k === N ? 1 : (sum + (G[g].r + 260) / 2) / all, [x, y, z] = at(u), side = k === N ? 0 : (k % 2 ? 0.5 : -0.5) * G[g].r, l = Math.hypot(x - px, y); sum += G[g].r + 260; C[g] = [x + (side * (x - px)) / l, y + (side * y) / l, z]; });
    path = Array.from({ length: 241 }, (_, i) => at(i / 240));
  } else if (name === "sea") {
    /* five rings, each smaller than the one below; round a ring the clouds rise a little, so that their order is a climb */
    const R = (k) => [0.6, 0.53, 0.43, 0.33, 0.17][k] * W;
    rings(s, R).forEach((ring) => ring.forEach(([g, [x, y]]) => { C[g] = [px + x, y, base + H * t[g] ** 0.95]; }));
    C[order[N]] = [px, 0, base + 1.14 * H];
    pool = -0.06 * W;
    circles = s.parts.slice(0, 5).map((p, k) => { const l = p.filter((g) => t[g] < 1); return { r: R(k), z: l.reduce((a, g) => a + C[g][2], 0) / l.length, of: l }; });
  } else {
    /* shells round the middle */
    const big = [...libs].sort((a, b) => G[b].count - G[a].count), D = G.map(() => [0, 0, 1]);
    const R = out ? (g) => (t[g] < 0 ? 0.06 * W + 0.25 * W * along(g) ** 1.5 : 0.46 * W + 0.4 * W * t[g]) : (g) => (t[g] < 0 ? 0.74 * W + 0.2 * W * (1 - along(g)) : 0.62 * W * (1 - t[g]) ** 0.7);
    const dir = (k, all) => { const y = 1 - (2 * (k + 0.5)) / all, r = Math.sqrt(1 - y * y); return [r * Math.cos(GOLD * k), r * Math.sin(GOLD * k), y]; };
    order.forEach((g, k) => { D[g] = dir((k * 7) % order.length, order.length); });
    big.forEach((g, k) => { D[g] = dir((k * 17) % big.length, big.length); });
    const top = order[N]; if (out) D[top] = [0, 0, 1];
    for (let q = 0; q < 500; q++) {
      for (const l of s.links) { const w = (0.012 * (1 - q / 500) * Math.sqrt(l.count)) / Math.sqrt(s.links[0].count); for (let k = 0; k < 3; k++) { const d = D[l.b][k] - D[l.a][k]; D[l.a][k] += w * d; D[l.b][k] -= w * d; } }
      for (const list of [order, libs]) for (const i of list) for (const j of list) if (j < i) {
        const a = D[i], b = D[j], ra = R(i), rb = R(j), d = a.map((v, k) => ra * v - rb * b[k]), l = Math.hypot(...d) || 1, want = G[i].r + G[j].r + (t[i] >= 0 ? 2400 : out ? 100 : 900);
        if (l < want) { const m = (0.4 * (want - l)) / l; for (let k = 0; k < 3; k++) { a[k] += (m * d[k]) / Math.max(ra, 900); b[k] -= (m * d[k]) / Math.max(rb, 900); } }
      }
      for (const g of [...order, ...libs]) { const l = Math.hypot(...D[g]) || 1; D[g] = out && g === top ? [0, 0, 1] : D[g].map((v) => v / l); }
    }
    G.forEach((_, g) => { const r = R(g); C[g] = [px + r * D[g][0], r * D[g][1], r * D[g][2]]; axis[g] = D[g].map((v) => (out ? v : -v)); });
    const rim = out ? 0.4 * W : 1.02 * W; unused.forEach((_, i) => { const a = (TAU * i) / unused.length; unused[i] = [px + rim * Math.cos(a), rim * Math.sin(a), 0]; });
  }
  /* ---- the stars: each cloud a ball, along its axis in the order of the chains */
  const P = new Float32Array(3 * n), O = [px, 0, 0];
  of.forEach((list, g) => {
    const a = axis[g], r = G[g].r, up = a[2] > 0.95, e = Math.abs(a[2]) > 0.95 ? [1, 0, 0] : [-a[1], a[0], 0], el = Math.hypot(...e), e1 = e.map((v) => v / el), e2 = [a[1] * e1[2] - a[2] * e1[1], a[2] * e1[0] - a[0] * e1[2], a[0] * e1[1] - a[1] * e1[0]], R = far(C[g], O);
    list.forEach((b, i) => {
      const chief = b === meta.main, u = chief ? 1 : ballAt[Math.round(((i + 0.5) / list.length) * 2048)], w = chief ? 0 : 1.2 * Math.sqrt(Math.max(0, 1 - u * u)), dx = w * s.off[2 * b], dy = w * s.off[2 * b + 1], h = u * r * 0.95;
      let p = C[g].map((c, k) => c + (up ? [dx, dy, 0][k] : dx * e1[k] + dy * e2[k]) + h * a[k]);
      /* in a nut further along is nearer to the middle, or further from it: each star is put at just its distance */
      if (round) { const d = p.map((v, k) => v - O[k]), l = Math.hypot(...d) || 1, want = out ? R + h : R > 1.1 * r ? R - h : (R + r) * (1 - (i + 0.5) / list.length) + 20; p = d.map((v, k) => O[k] + (v / l) * want); }
      if (chief) p = round && !out ? [...O] : C[g].map((c, k) => c + 1.35 * r * a[k]);
      P.set(p, 3 * b);
    });
  });
  const M = meta.modules, modules = M.name.map((_, m) => { const q = [0, 0, 0], a = M.subStart[m], c = M.sub[m]; for (let r = a; r < a + c; r++) for (let k = 0; k < 3; k++) q[k] += P[3 * r + k]; return c ? q.map((v) => v / c) : q; });
  let lo = Infinity, hi = -Infinity;
  const raw = (x, y, z) => (round ? (out ? 1 : -1) * Math.hypot(x - px, y, z) : z);
  for (let r = 0; r < n; r++) { const v = raw(P[3 * r], P[3 * r + 1], P[3 * r + 2]); lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const all = [...C.map((c, g) => [c, G[g].r]), ...unused.map((c) => [c, 0])], middle = [0, 1, 2].map((k) => (Math.min(...all.map(([c, r]) => c[k] - r)) + Math.max(...all.map(([c, r]) => c[k] + r))) / 2);
  const view = { river: { yaw: -0.75, tilt: 1.05 }, sea: { yaw: 0.35, tilt: 1.22 }, spiral: { yaw: 0.2, tilt: 1.32 }, nut: { yaw: out ? 0.4 : 1.3, tilt: out ? 1.15 : 1.1 } }[name];
  return { name, inside, P, C, path, modules, unused, axis, view, middle, centre: O, reach: { river: 1.05, sea: 1.02, spiral: 0.8, nut: 1 }[name] * W, kind: round ? "round" : "level", out, pool, circles,
    near: name === "sea" || round ? 1.55 : 2.4, when: (p) => (raw(...p) - lo) / (hi - lo), level: (q) => lo + q * (hi - lo) };
}

/* A stream from star b to star a: along the path of the shape, or through the far sides of the two clouds, so that the
   streams of two clouds run together. `at` gives the place of a star, in two or three coordinates. */
export function streamer(s, f, at, axis) {
  const { galaxy } = s, ease = (q) => q * q * (3 - 2 * q);
  const path = f.path, last = (path?.length || 1) - 1, place = (c) => nearest(path, c);
  return (b, a, steps) => {
    const gb = galaxy[b], ga = galaxy[a], B = at(b), A = at(a), [pb, pa] = path && gb !== ga ? [place(B), place(A)] : [0, 0];
    return Array.from({ length: steps + 1 }, (_, i) => {
      const q = i / steps;
      if (gb === ga) return mix(B, A, q);
      if (path) {
        const u = pb + ease(q) * (pa - pb), j = Math.min(last - 1, Math.floor(u)), m = mix(path[j], path[j + 1], u - j), p = (1 - q) ** 3, r = q ** 3, c = 0.12 * (1 - p - r);
        return m.map((v, k) => v + (p + c) * (B[k] - path[pb][k]) + (r + c) * (A[k] - path[pa][k]));
      }
      if (f.kind === "round") {
        /* round the middle, not through it: the direction turns evenly while the distance changes */
        return arc(f.centre, B, A, ease(q), q * q);
      }
      const l = 0.42 * far(A, B), p1 = f.C[gb].map((v, k) => v + l * axis[gb][k]), p2 = f.C[ga].map((v, k) => v - l * axis[ga][k]);
      return B.map((v, k) => (1 - q) ** 3 * v + 3 * (1 - q) ** 2 * q * p1[k] + 3 * (1 - q) * q * q * p2[k] + q ** 3 * A[k]);
    });
  };
}
