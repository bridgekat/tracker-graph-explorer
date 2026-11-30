/* Build the static atlas of a `tracker graph --workspace` export.

     node scripts/build-atlas.mjs graph.json[.gz] out-dir

   The atlas is a directory of files that a static server can serve as they are. The page
   opens on meta.json and points.bin.gz alone. Everything else is fetched when it is asked
   for: names.json.gz when the page has drawn its first frame, and one edge file in each
   direction (and one detail file) when a declaration is selected.

   Layout. Every declaration is one point, and every point takes the same area, so the
   size of a region says how many declarations it holds. The largest package other than
   the Lean toolchain is a disk at the centre; the toolchain is a ring around it; every
   other package is a smaller disk outside the ring, the root project first. Inside a
   region, the module tree divides the area: a cell is cut in two along its longer side,
   between two runs of children of equal weight, until each module's own declarations
   have a cell, and they fill it in name order on a Fibonacci lattice. Nothing is random,
   so the same export always gives the same picture, and a new declaration moves only the
   points of the modules whose share of a cell changed.

   Order. Declarations are renumbered in layout order: package, then the module tree
   depth first, then name. A module's declarations are then one run of indexes, and so is
   everything under it, which keeps the neighbours of a declaration in few edge files.

   Files (all gzip, except meta.json):
     meta.json            packages and regions, the module table, shard sizes, checks
     points.bin.gz        x and y as u16 per point, then kind as u8, then log2(1 + in-degree) as u8
     names.json.gz        the declaration ids, in layout order
     out/NNN.bin.gz       what each declaration uses     } a run of `step` declarations per
     in/NNN.bin.gz        what uses each declaration     } file: per declaration, a varint
                                                           count and then varint gaps between
                                                           the sorted indexes
     info/NNN.json.gz     whatever else the export says about a declaration (plan state,
                          metrics, doc comment), keyed by index within the file; only files
                          that have any are written */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const [src, outDir] = process.argv.slice(2);
if (!src || !outDir) {
  console.error("usage: node scripts/build-atlas.mjs graph.json[.gz] out-dir");
  process.exit(2);
}
const SHARDS = 256;
const KINDS = ["definition", "theorem", "axiom"];       /* anything else is 3 */
const PHI = (Math.sqrt(5) - 1) / 2;
const TAU = 2 * Math.PI;
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${s}`);

/* ---------- read ---------- */
const raw = readFileSync(src);
const bytes = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
const sha256 = createHash("sha256").update(bytes).digest("hex");
const g = JSON.parse(bytes.toString("utf8"));
for (const k of ["packages", "modules", "nodes"])
  if (!Array.isArray(g[k])) throw new Error(`missing "${k}": export with \`tracker graph --workspace\``);
const P = g.packages, M = g.modules, N = g.nodes;
const n = N.length;
let E = 0;
for (const x of N) E += x.deps ? x.deps.length : 0;
log(`read ${src}: ${n} declarations, ${E} edges, ${M.length} modules, ${P.length} packages`);

/* ---------- the module tree, per package ---------- */
const kids = M.map(() => []), own = M.map(() => []), sub = new Float64Array(M.length);
const roots = P.map(() => []);
M.forEach((m, i) => {
  const p = m.parent;
  if (Number.isInteger(p) && M[p] && M[p].package === m.package && p !== i) kids[p].push(i);
  else roots[m.package].push(i);
});
N.forEach((x, i) => {
  if (!Number.isInteger(x.module) || !M[x.module]) throw new Error(`${x.id}: no module`);
  own[x.module].push(i);
});
const byName = (a, b) => (M[a].name < M[b].name ? -1 : M[a].name > M[b].name ? 1 : 0);
const byId = (a, b) => (N[a].id < N[b].id ? -1 : N[a].id > N[b].id ? 1 : 0);
kids.forEach((k) => k.sort(byName));
roots.forEach((k) => k.sort(byName));
own.forEach((k) => k.sort(byId));
function weigh(m) {
  let w = own[m].length;
  for (const k of kids[m]) w += weigh(k);
  return (sub[m] = w);
}
const pkgCount = roots.map((r) => r.reduce((a, m) => a + weigh(m), 0));

/* ---------- regions ---------- */
const toolchain = P.findIndex((p) => p.toolchain);
const project = Math.max(0, P.findIndex((p) => p.project));
const live = P.map((_, i) => i).filter((i) => pkgCount[i] > 0);
const centre = live.filter((i) => i !== toolchain)
  .reduce((a, i) => (a < 0 || pkgCount[i] > pkgCount[a] ? i : a), -1);
const radius = (count) => Math.sqrt(count / Math.PI);
const region = P.map(() => null);
let reach = 0;                                /* the outer radius of what is placed so far */
if (centre >= 0) {
  reach = radius(pkgCount[centre]);
  region[centre] = { type: "disk", cx: 0, cy: 0, r1: 0, r2: reach };
}
if (toolchain >= 0 && pkgCount[toolchain] > 0) {
  const r1 = reach + Math.max(4, reach * 0.03);
  const r2 = Math.sqrt(r1 * r1 + pkgCount[toolchain] / Math.PI);
  region[toolchain] = { type: "ring", cx: 0, cy: 0, r1, r2 };
  reach = r2;
}
/* the rest orbit the centre: the project due east, the others shared out around it,
   largest nearest the project, each far enough out to clear the ring */
const rest = live.filter((i) => !region[i])
  .sort((a, b) => (a === project ? -1 : b === project ? 1 : pkgCount[b] - pkgCount[a]));
const gap = Math.max(8, reach * 0.06);
const arc = Math.PI / (Math.ceil((rest.length - 1) / 2) + 1);
rest.forEach((p, k) => {
  const r = radius(pkgCount[p]);
  /* 0, then +1, -1, +2, -2, ... steps of `arc` either side of due east */
  const angle = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * arc;
  const d = reach + gap + r;
  region[p] = { type: "disk", cx: d * Math.cos(angle), cy: d * Math.sin(angle), r1: 0, r2: r };
});
/* two orbiting disks must not overlap; push the later one outwards until they do not */
for (let a = 1; a < rest.length; a++) {
  const A = region[rest[a]];
  for (let tries = 0; tries < 200; tries++) {
    const hit = rest.slice(0, a).some((b) => {
      const B = region[b];
      return Math.hypot(A.cx - B.cx, A.cy - B.cy) < A.r2 + B.r2 + gap / 2;
    });
    if (!hit) break;
    const d = Math.hypot(A.cx, A.cy), s = (d + gap / 2) / d;
    A.cx *= s; A.cy *= s;
  }
}
log(`regions: centre ${P[centre]?.name}, ring ${P[toolchain]?.name}, ${rest.length} orbiting`);

/* ---------- cells ----------
   A cell is an annular sector {r1, r2, t1, t2} around its region's centre. Its area is
   (t2 - t1)(r2² - r1²) / 2, so an angular cut divides the angle and a radial cut divides
   r², each in proportion to the weights on either side. */
const xs = new Float64Array(n), ys = new Float64Array(n);
const order = [];                               /* layout position -> export index */
const modCell = M.map(() => null);
const cellArea = (c) => ((c.t2 - c.t1) * (c.r2 * c.r2 - c.r1 * c.r1)) / 2;
function cut(c, f, angular) {
  if (angular) {
    const t = c.t1 + f * (c.t2 - c.t1);
    return [{ ...c, t2: t }, { ...c, t1: t }];
  }
  const r = Math.sqrt(c.r1 * c.r1 + f * (c.r2 * c.r2 - c.r1 * c.r1));
  return [{ ...c, r2: r }, { ...c, r1: r }];
}
const longAngular = (c) => (c.t2 - c.t1) * (c.r1 + c.r2) / 2 >= c.r2 - c.r1;
/* items are [weight, place(cell)]; split them into two runs of nearly equal weight and
   recurse, so that cells stay close to square however many children a module has */
function divide(c, items, forceAngular) {
  if (items.length === 1) return items[0][1](c);
  const total = items.reduce((a, it) => a + it[0], 0);
  let acc = 0, k = 0;
  while (k < items.length - 1 && acc + items[k][0] / 2 < total / 2) acc += items[k++][0];
  k = Math.max(1, Math.min(items.length - 1, k));
  const left = items.slice(0, k), right = items.slice(k);
  const f = left.reduce((a, it) => a + it[0], 0) / total;
  const [a, b] = cut(c, f, forceAngular || longAngular(c));
  divide(a, left, forceAngular);
  divide(b, right, forceAngular);
}
function fill(c, decls, region) {
  const k = decls.length;
  for (let j = 0; j < k; j++) {
    const u = (j + 0.5) / k, v = ((j + 0.5) * PHI) % 1;
    const r = Math.sqrt(c.r1 * c.r1 + u * (c.r2 * c.r2 - c.r1 * c.r1));
    const t = c.t1 + v * (c.t2 - c.t1);
    const i = decls[j];
    xs[i] = region.cx + r * Math.cos(t);
    ys[i] = region.cy + r * Math.sin(t);
    order.push(i);
  }
}
const centroid = (c, region) => {
  const r = (c.r1 + c.r2) / 2, t = (c.t1 + c.t2) / 2;
  return [region.cx + r * Math.cos(t), region.cy + r * Math.sin(t), Math.sqrt(cellArea(c))];
};
/* a module's cell holds its own declarations, first, and then its children */
function placeModule(m, c, region) {
  modCell[m] = centroid(c, region);
  const items = [];
  if (own[m].length) items.push([own[m].length, (cc) => fill(cc, own[m], region)]);
  for (const k of kids[m]) if (sub[k]) items.push([sub[k], (cc) => placeModule(k, cc, region)]);
  if (items.length) divide(c, items, false);
}
const layoutOrder = [...(centre >= 0 ? [centre] : []), ...(toolchain >= 0 && region[toolchain] ? [toolchain] : []), ...rest];
const moduleOrder = [];                         /* new module index -> export module index */
for (const p of layoutOrder) {
  const R = region[p];
  /* the angle runs from due north clockwise, which is where a reader starts a clock */
  const c = { r1: R.r1, r2: R.r2, t1: -Math.PI / 2, t2: -Math.PI / 2 + TAU };
  const items = roots[p].filter((m) => sub[m]).map((m) => [sub[m], (cc) => placeModule(m, cc, R)]);
  /* the first cut of a region is always by angle, so its top modules are sectors */
  divide(c, items, true);
}
if (order.length !== n) throw new Error(`placed ${order.length} of ${n} declarations`);
log("placed every declaration");

/* ---------- renumber ---------- */
const rank = new Uint32Array(n);
order.forEach((i, r) => { rank[i] = r; });
/* modules in depth-first order, each with the run of its own declarations and the run of
   everything under it */
const modRank = new Int32Array(M.length).fill(-1);
function visit(m) {
  if (!sub[m]) return;
  modRank[m] = moduleOrder.length;
  moduleOrder.push(m);
  for (const k of kids[m]) visit(k);
}
for (const p of layoutOrder) for (const m of roots[p]) visit(m);
const modStart = moduleOrder.map((m) => (own[m].length ? rank[own[m][0]] : -1));
/* the first declaration under a module: its own, or else the first of its first child's */
const subStart = new Int32Array(M.length);
function firstUnder(m) {
  if (own[m].length) return rank[own[m][0]];
  for (const k of kids[m]) if (sub[k]) return firstUnder(k);
  return -1;
}
moduleOrder.forEach((m) => { subStart[m] = firstUnder(m); });

/* ---------- points ---------- */
let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
for (let i = 0; i < n; i++) {
  x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]);
  y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]);
}
const pad = 1;
x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
const span = Math.max(x1 - x0, y1 - y0);
const Q = 65535 / span;
const indeg = new Uint32Array(n);
for (const x of N) if (x.deps) for (const v of x.deps) indeg[v]++;
const pts = Buffer.alloc(n * 6);
for (let r = 0; r < n; r++) {
  const i = order[r];
  pts.writeUInt16LE(Math.round((xs[i] - x0) * Q), 4 * r);
  pts.writeUInt16LE(Math.round((ys[i] - y0) * Q), 4 * r + 2);
  const kind = KINDS.indexOf(N[i].kind);
  pts[4 * n + r] = kind < 0 ? 3 : kind;
  pts[5 * n + r] = Math.min(255, Math.round(Math.log2(1 + indeg[i]) * 8));
}

/* ---------- write ---------- */
rmSync(outDir, { recursive: true, force: true });
for (const d of ["out", "in", "info"]) mkdirSync(join(outDir, d), { recursive: true });
const sizes = {};
const put = (path, data) => {
  const z = gzipSync(data, { level: 9 });
  writeFileSync(join(outDir, path), z);
  sizes[path] = z.length;
};
put("points.bin.gz", pts);
put("names.json.gz", Buffer.from(JSON.stringify(order.map((i) => N[i].id))));

const step = Math.ceil(n / SHARDS);
const fwd = new Array(n), rev = new Array(n);
for (let r = 0; r < n; r++) rev[r] = [];
for (let r = 0; r < n; r++) {
  const deps = N[order[r]].deps || [];
  const L = new Uint32Array(deps.length);
  for (let j = 0; j < deps.length; j++) L[j] = rank[deps[j]];
  L.sort();
  fwd[r] = L;
  for (const v of L) rev[v].push(r);
}
function encode(lists, a, b) {
  const out = [];
  const varint = (d) => { while (d >= 0x80) { out.push((d & 0x7f) | 0x80); d = Math.floor(d / 128); } out.push(d); };
  for (let r = a; r < b; r++) {
    const L = lists[r];
    varint(L.length);
    let prev = 0;
    for (const v of L) { varint(v - prev); prev = v; }
  }
  return Buffer.from(out);
}
const pad3 = (s) => String(s).padStart(3, "0");
const shardCount = Math.ceil(n / step);
const infoShards = [];
const SKIP = new Set(["id", "module", "deps", "kind"]);
for (let s = 0; s < shardCount; s++) {
  const a = s * step, b = Math.min(n, a + step);
  put(`out/${pad3(s)}.bin.gz`, encode(fwd, a, b));
  put(`in/${pad3(s)}.bin.gz`, encode(rev, a, b));
  const info = {};
  for (let r = a; r < b; r++) {
    const x = N[order[r]], rec = {};
    for (const k in x) if (!SKIP.has(k)) rec[k] = k === "suggested" ? x[k].map((v) => rank[v]).sort((p, q) => p - q) : x[k];
    if (Object.keys(rec).length) info[r - a] = rec;
  }
  if (Object.keys(info).length) { put(`info/${pad3(s)}.json.gz`, Buffer.from(JSON.stringify(info))); infoShards.push(s); }
}
log(`wrote ${shardCount} edge files in each direction and ${infoShards.length} detail files`);

const meta = {
  format: 1,
  source: { sha256, declarations: n, edges: E, modules: M.length },
  world: { x0, y0, span },
  shards: { step, count: shardCount, info: infoShards },
  packages: P.map((p, i) => ({
    name: p.name, project: !!p.project, toolchain: !!p.toolchain,
    count: pkgCount[i], compiledModules: p.compiledModules ?? null, region: region[i],
  })),
  /* columns, in depth-first order; parent is an index into these columns or -1 */
  modules: {
    name: moduleOrder.map((m) => M[m].name),
    package: moduleOrder.map((m) => M[m].package),
    parent: moduleOrder.map((m) => (Number.isInteger(M[m].parent) && modRank[M[m].parent] >= 0
      && M[M[m].parent].package === M[m].package ? modRank[M[m].parent] : -1)),
    start: modStart,
    own: moduleOrder.map((m) => own[m].length),
    subStart: moduleOrder.map((m) => subStart[m]),
    sub: moduleOrder.map((m) => sub[m]),
    x: moduleOrder.map((m) => +modCell[m][0].toFixed(2)),
    y: moduleOrder.map((m) => +modCell[m][1].toFixed(2)),
    size: moduleOrder.map((m) => +modCell[m][2].toFixed(2)),
  },
  sizes,
};
writeFileSync(join(outDir, "meta.json"), JSON.stringify(meta));
sizes["meta.json"] = Buffer.byteLength(JSON.stringify(meta));

/* ---------- check what was written against the export ---------- */
function decode(buf, a, b) {
  const lists = [];
  let p = 0;
  const varint = () => { let v = 0, s = 1, c; do { c = buf[p++]; v += (c & 0x7f) * s; s *= 128; } while (c & 0x80); return v; };
  for (let r = a; r < b; r++) {
    const k = varint(), L = new Array(k);
    let prev = 0;
    for (let j = 0; j < k; j++) { prev += varint(); L[j] = prev; }
    lists.push(L);
  }
  if (p !== buf.length) throw new Error("trailing bytes in an edge file");
  return lists;
}
/* whether the sorted list L holds v */
function has(L, v) {
  let lo = 0, hi = L.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (L[mid] < v) lo = mid + 1; else hi = mid; }
  return lo < L.length && L[lo] === v;
}
const read = (path) => gunzipSync(readFileSync(join(outDir, path)));
let outTotal = 0, inTotal = 0;
const seen = new Uint8Array(n);
for (const i of order) { if (seen[i]) throw new Error("a declaration was placed twice"); seen[i] = 1; }
const names = JSON.parse(read("names.json.gz"));
for (let r = 0; r < n; r++) if (names[r] !== N[order[r]].id) throw new Error(`name ${r} differs`);
for (let s = 0; s < shardCount; s++) {
  const a = s * step, b = Math.min(n, a + step);
  const outs = decode(read(`out/${pad3(s)}.bin.gz`), a, b);
  const ins = decode(read(`in/${pad3(s)}.bin.gz`), a, b);
  for (let r = a; r < b; r++) {
    const want = (N[order[r]].deps || []).map((v) => N[v].id).sort();
    const got = outs[r - a].map((v) => names[v]).sort();
    if (want.length !== got.length || want.some((w, j) => w !== got[j]))
      throw new Error(`the uses of ${names[r]} differ from the export`);
    outTotal += got.length;
    inTotal += ins[r - a].length;
    for (const u of ins[r - a]) if (!has(fwd[u], r)) throw new Error(`a "used by" edge of ${names[r]} has no matching "uses" edge`);
  }
}
if (outTotal !== E || inTotal !== E) throw new Error(`edge totals ${outTotal} and ${inTotal}, expected ${E}`);
const back = gunzipSync(readFileSync(join(outDir, "points.bin.gz")));
for (let r = 0; r < n; r++) {
  const i = order[r];
  const x = x0 + back.readUInt16LE(4 * r) / Q, y = y0 + back.readUInt16LE(4 * r + 2) / Q;
  if (Math.hypot(x - xs[i], y - ys[i]) > span / 65535) throw new Error(`point ${r} moved`);
}
log(`checked: ${n} declarations once each; ${outTotal} "uses" and ${inTotal} "used by" edges match the export`);
const MiB = (b) => (b / 1048576).toFixed(2);
const sum = (re) => Object.entries(sizes).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0);
/* the page, if it has been built, goes beside its data, so the directory is the site */
const page = new URL("../dist-atlas/index.html", import.meta.url);
if (existsSync(page)) {
  copyFileSync(page, join(outDir, "index.html"));
  log(`copied the atlas page to ${join(outDir, "index.html")}`);
} else log("no dist-atlas/index.html to copy; run `npm run build:atlas` for the page");
log(`sizes (MiB): first view ${MiB(sizes["meta.json"] + sizes["points.bin.gz"])}, names ${MiB(sizes["names.json.gz"])}, `
  + `uses ${MiB(sum(/^out\//))}, used by ${MiB(sum(/^in\//))}, details ${MiB(sum(/^info\//))}`);
