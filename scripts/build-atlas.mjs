/* Build the static star map of a `tracker graph --workspace --metrics` export.

     node scripts/build-atlas.mjs graph.json[.gz] out-dir [titles.json] [comparator.json] [declaration-data.bmp]

   The atlas is a directory of files that a static server can serve as they are. The page
   opens on meta.json, points.bin.gz and lines.bin.gz. Everything else is fetched when it
   is asked for: names.json.gz when the page has drawn its first frame, and one edge file
   in each direction (and one detail file) when a declaration is selected.

   Stars. A star is a project declaration, or a library declaration the project needs:
   `direct` when a project declaration refers to it, `indirect` when only other library
   declarations do. Library declarations the project does not need are not drawn. A
   library is a package, except that the Lean toolchain is one library per root module
   (Init, Std, Lean, Lake). A library with no star is drawn as its name alone.

   Size. The area of a star is proportional to size^0.6 chars^0.3 lines^0.1, the same for
   the project and the libraries (src/atlas/lib/size.js). Every star keeps dark sky around
   it: no two stars touch, and the build fails if two do.

   Lines. Of the dependencies between project declarations, those a longer chain already
   implies are left out, so every one of them is still a line or a chain of lines.

   The river. It is the main theorem and every project declaration it uses. The main theorem is
   `#main` in titles.json, or else the first of Comparator's `theorem_names`, or else the theorem
   that uses the most project declarations. What a star *gathers* is what the main theorem cannot
   reach without it: its subtree in the dominator tree of the dependencies. The `pull` of a result
   is what it gathers besides itself, and that of a definition is how many river stars use it.
   Nothing here is anyone's judgement of what matters: it is all read off Lean's dependencies.

   Galaxies. An area of the project, of the largest library or of the largest library of the Lean
   toolchain (a module name's first two parts) is a galaxy, and so is each other library. The results
   that gather at least half of the river are a galaxy of their own, the last steps. The others of the
   project are put in the order with the fewest dependencies against the flow, and stand along the river
   in that order. Of the orders that are as good, the one is taken that can be cut into five parts which
   hold together best. The colour of a galaxy is its place in the module names (src/atlas/lib/look.js). The largest library lies together left of the river, and the other libraries are a closed ring
   around it. Inside a project galaxy, each module is a cluster and its declarations are placed along
   their lines. A library galaxy is a spiral along which its modules follow each other. Nothing is random
   from one run to the next, so the same export gives the same picture. titles.json may give galaxies a
   title a reader understands: { "Lib.Weil": "The Weil representation" }, and "#docs" the address of the
   doc-gen4 pages, from which the page takes Lean's statements.

   Use. The `use` of a library star is how many river declarations use it directly. It is its light.

   Rankings. Lists of project and library declarations by one number each, with every place and not only
   the first. "Plumbing" is left out of those about use: instances, and the links A.toB that a structure
   or class A has to B. Their kinds come from doc-gen4's index, declaration-data.bmp, if it is given.

   Order. Declarations are renumbered in layout order: library, then the module tree
   depth first, then name. A module's declarations are then one run of indexes, and so is
   everything under it, which keeps the neighbours of a declaration in few edge files.

   Files (all gzip, except meta.json):
     meta.json            libraries and regions, the module table, shard sizes
     points.bin.gz        columns: size and pull (or use) u32, x and y u16, chars, lines and galaxy u16, then
                          u8: kind, 8 log2(1 + in-degree), class (0 river, 1 direct, 2 indirect,
                          3 project outside the river), 16 log2(1 + distance to a brighter star)
     lines.bin.gz         the project lines, as pairs of u32 star indexes, and then the main
                          current: (the star that gathers, the star, how much flows through it)
     names.json.gz        the declaration ids, in layout order
     ranks.bin.gz         u32: for each list of meta.ranks its stars (or modules) from the first place,
                          then the value of each, and for pairs then the other star of each; with
                          `next`, then for each star the next on the way the list is about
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
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import { starRadius } from "../src/atlas/lib/size.js";

const [src, outDir, ...given] = process.argv.slice(2);
if (!src || !outDir) {
  console.error("usage: node scripts/build-atlas.mjs graph.json[.gz] out-dir [titles.json] [comparator.json] [declaration-data.bmp]");
  process.exit(2);
}
const EXPORT = 1;                                       /* the format of tracker's export that this script reads */
const SHARDS = 256;
const KINDS = ["definition", "theorem", "axiom"];       /* anything else is 3 */
const PROJECT = 0, DIRECT = 1, INDIRECT = 2, ASIDE = 3; /* classes of star; ASIDE is a project star outside the river */
const FEWEST = 10;                                      /* river stars a galaxy has at least */
const PARTS = 5;                                        /* parts of the river, which settle its order */
const TAU = 2 * Math.PI;
const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${s}`);

/* ---------- read ---------- */
const raw = readFileSync(src);
const bytes = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
const sha256 = createHash("sha256").update(bytes).digest("hex");
const g = JSON.parse(bytes.toString("utf8"));
if (g.format !== EXPORT)
  throw new Error(`the export has ${g.format === undefined ? "no format number" : `format ${JSON.stringify(g.format)}`}, and this atlas reads format ${EXPORT}: `
    + "use the versions of tracker and of the atlas that belong together");
for (const k of ["packages", "modules", "nodes"])
  if (!Array.isArray(g[k])) throw new Error(`missing "${k}": export with \`tracker graph --workspace\``);
const M = g.modules, all = g.nodes;
const allEdges = all.reduce((a, x) => a + (x.deps ? x.deps.length : 0), 0);
log(`read ${src}: ${all.length} declarations, ${allEdges} edges, ${M.length} modules, ${g.packages.length} packages`);

/* ---------- libraries: packages, with the toolchain split by root module ---------- */
const P = g.packages.filter((p) => !p.toolchain).map((p) => ({ name: p.name, project: !!p.project }));
{
  const index = new Map(P.map((p, i) => [p.name, i])), core = new Map();
  for (const m of M) {
    const p = g.packages[m.package];
    if (!p.toolchain) { m.package = index.get(p.name); continue; }
    const root = m.name.split(".")[0];
    if (!core.has(root)) { core.set(root, P.length); P.push({ name: root, project: false, toolchain: true }); }
    m.package = core.get(root);
  }
}
const project = P.findIndex((p) => p.project);
if (project < 0) throw new Error("the export has no project package");

/* ---------- which declarations are stars ---------- */
const cls = new Int8Array(all.length).fill(-1), todo = [];
all.forEach((x, i) => {
  if (!Number.isInteger(x.module) || !M[x.module]) throw new Error(`${x.id}: no module`);
  if (M[x.module].package === project) cls[i] = PROJECT;
});
all.forEach((x, i) => {
  if (cls[i] === PROJECT) for (const d of x.deps || []) if (cls[d] < 0) { cls[d] = DIRECT; todo.push(d); }
});
while (todo.length) for (const d of all[todo.pop()].deps || []) if (cls[d] < 0) { cls[d] = INDIRECT; todo.push(d); }
const keep = [], slot = new Int32Array(all.length).fill(-1);
all.forEach((_, i) => { if (cls[i] >= 0) { slot[i] = keep.length; keep.push(i); } });
/* everything a star depends on is a star */
const starClass = keep.map((i) => cls[i]);
const N = keep.map((i) => {
  const x = { ...all[i] };
  if (x.deps) x.deps = x.deps.map((d) => slot[d]);
  if (x.suggested) x.suggested = x.suggested.map((d) => slot[d]).filter((d) => d >= 0);
  return x;
});
const n = N.length;
const E = N.reduce((a, x) => a + (x.deps ? x.deps.length : 0), 0);
const counts = [0, 0, 0];
for (const c of starClass) counts[c]++;
log(`stars: ${counts[PROJECT]} project, ${counts[DIRECT]} direct, ${counts[INDIRECT]} indirect, of ${all.length}; ${E} edges between them`);

/* ---------- how large each star is ---------- */
if (!N.some((x) => x.size)) throw new Error("no declaration has a size: export with `tracker graph --workspace --metrics`");
const radius = N.map((x) => starRadius(x.size || 0, x.chars || 0, x.lines || 0));
/* a fraction that looks random and is the same every time */
const hash = (j, salt) => {
  let h = Math.imul(j + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x7f4a7c15);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/* a star and the dark around it: more around some than others, or the sky looks woven */
const room = (i) => (starClass[i] === PROJECT ? 1.5 + 1.2 * hash(i, 3) : 1.4 + 0.9 * hash(i, 3)) * radius[i] + (starClass[i] === PROJECT ? 1.2 : 0.3);
const roomFor = (list, fill) => Math.sqrt(list.reduce((a, i) => a + room(i) ** 2, 0) / fill);

/* the longest chain of dependencies below each one */
function longest(depsOf) {
  const depth = new Int32Array(depsOf.length).fill(-1), seen = new Uint8Array(depsOf.length);
  for (let s = 0; s < depsOf.length; s++) {
    if (seen[s]) continue;
    const stack = [[s, 0]];
    seen[s] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1], deps = depsOf[top[0]];
      if (top[1] < deps.length) {
        const d = deps[top[1]++];
        if (!seen[d]) { seen[d] = 1; stack.push([d, 0]); }
      } else {
        depth[top[0]] = deps.reduce((a, d) => Math.max(a, depth[d] + 1), 0);
        stack.pop();
      }
    }
  }
  return depth;
}

/* ---------- the project's dependencies, and the lines that say them all ---------- */
const proj = [];                                        /* project stars */
for (let i = 0; i < n; i++) if (starClass[i] === PROJECT) proj.push(i);
const at = new Int32Array(n).fill(-1);
proj.forEach((i, k) => { at[i] = k; });
const inner = proj.map((i) => (N[i].deps || []).map((d) => at[d]).filter((d) => d >= 0));
const depth = longest(inner);                            /* the longest chain below each one */
/* what each one reaches, as a bitset, shallowest first; a direct dependency another one
   already reaches is left out */
const byDepth = proj.map((_, k) => k).sort((a, b) => depth[a] - depth[b] || a - b);
const words = Math.ceil(proj.length / 32);
function reachable(depsOf, onDep) {
  const R = new Uint32Array(proj.length * words);
  for (const k of byDepth) {
    const base = k * words;
    for (const d of depsOf(k)) {
      const known = (R[base + (d >>> 5)] >>> (d & 31)) & 1;
      onDep?.(k, d, known);
      if (known) continue;
      for (let w = 0; w < words; w++) R[base + w] |= R[d * words + w];
      R[base + (d >>> 5)] |= 1 << (d & 31);
    }
  }
  return R;
}
const kept = inner.map(() => []);
const beneath = reachable((k) => [...inner[k]].sort((a, b) => depth[b] - depth[a]), (k, d, known) => { if (!known) kept[k].push(d); });
const lines = [];
kept.forEach((ds, k) => { for (const d of ds) lines.push([k, d]); });
{
  const R = reachable((k) => kept[k]);
  inner.forEach((ds, k) => {
    for (const d of ds) if (d !== k && !((R[k * words + (d >>> 5)] >>> (d & 31)) & 1))
      throw new Error(`${N[proj[k]].id}: no chain of lines to ${N[proj[d]].id}`);
  });
}
const innerEdges = inner.reduce((a, d) => a + d.length, 0);
log(`lines: ${lines.length} of ${innerEdges} project dependencies; the rest follow from them`);

/* ---------- the main theorem, and the river of all it uses ---------- */
/* the three files are told apart by their keys, so any may be missing */
const { declarations: documented, ...titles } = Object.assign({}, ...given.map((f) => JSON.parse(readFileSync(f, "utf8"))));
const named = (id) => {
  const k = proj.findIndex((i) => N[i].id === id);
  if (k < 0) throw new Error(`the theorem ${id} is not a declaration of the project`);
  return k;
};
const listed = (titles.theorem_names || []).map(named);
const ones = (k) => {
  let c = 0;
  for (let w = k * words; w < (k + 1) * words; w++) for (let v = beneath[w]; v; v &= v - 1) c++;
  return c;
};
const main = titles["#main"] ? named(titles["#main"]) : listed.length ? listed[0]
  : proj.map((i, k) => [N[i].kind === "theorem" ? ones(k) : -1, k]).reduce((a, b) => (b[0] > a[0] ? b : a))[1];
const inRiver = new Uint8Array(proj.length), users = proj.map(() => []);
inRiver[main] = 1;
/* what uses a declaration is deeper than it, so it comes before it */
const down = [...byDepth].reverse().filter((k) => {
  if (inRiver[k]) for (const d of inner[k]) if (d !== k) { inRiver[d] = 1; users[d].push(k); }
  return inRiver[k];
});
/* The gatherer of a declaration is the nearest one that every chain from the main theorem to
   it goes through. What a declaration gathers is what the main theorem needs only through it,
   itself included. (These are the dominator tree and the sizes of its subtrees.) */
const gatherer = new Int32Array(proj.length).fill(-1), gathers = new Float64Array(proj.length);
{
  const place = new Int32Array(proj.length);
  down.forEach((k, j) => {
    place[k] = j;
    for (const u of users[k]) {
      let a = u, b = gatherer[k] < 0 ? u : gatherer[k];
      while (a !== b) { while (place[a] > place[b]) a = gatherer[a]; while (place[b] > place[a]) b = gatherer[b]; }
      gatherer[k] = a;
    }
  });
  for (const k of [...down].reverse()) { gathers[k]++; if (k !== main) gathers[gatherer[k]] += gathers[k]; }
}
/* the steps at least half of the river flows through, the main theorem last */
const lastSteps = down.filter((k) => 2 * gathers[k] >= down.length).reverse();
const isLast = new Set(lastSteps.map((k) => proj[k])), aside = (i) => starClass[i] === PROJECT && !inRiver[at[i]];
/* what makes a star glow: for a result what it gathers beside itself, for a definition what uses it */
const pull = (k) => (!inRiver[k] ? 0 : N[proj[k]].kind === "definition" ? users[k].length : gathers[k] - 1);
/* how many river declarations use each star directly */
const use = new Uint32Array(n);
for (const k of down) for (const d of N[proj[k]].deps || []) if (d !== proj[k]) use[d]++;
log(`river: ${down.length} of ${proj.length} project declarations are used by ${N[proj[main]].id}; ${lastSteps.length} last steps`);

/* ---------- the module tree, per library ---------- */
const kids = M.map(() => []), own = M.map(() => []), sub = new Float64Array(M.length);
const roots = P.map(() => []);
M.forEach((m, i) => {
  const p = m.parent;
  if (Number.isInteger(p) && M[p] && M[p].package === m.package && p !== i) kids[p].push(i);
  else roots[m.package].push(i);
});
N.forEach((x, i) => own[x.module].push(i));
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

/* ---------- galaxies ---------- */
const live = P.map((_, i) => i).filter((i) => i !== project && pkgCount[i] > 0)
  .sort((a, b) => pkgCount[b] - pkgCount[a]);
const centre = live.length ? live[0] : -1, core = live.find((i) => P[i].toolchain);
const moduleAt = new Map(M.map((m, i) => [m.package + " " + m.name, i]));
/* the module a module's galaxy is named after */
const areaOf = M.map((m) => {
  const parts = m.name.split("."), deep = [project, centre, core].includes(m.package) ? 2 : 1;
  return moduleAt.get(m.package + " " + parts.slice(0, deep).join("."));
});
const order = [];                               /* layout position -> star */
const layoutOrder = [project, ...live];
function walk(m) {
  for (const i of own[m]) order.push(i);
  for (const k of kids[m]) if (sub[k]) walk(k);
}
for (const p of layoutOrder) for (const m of roots[p]) if (sub[m]) walk(m);
if (order.length !== n) throw new Error(`ordered ${order.length} of ${n} declarations`);
/* An area is a galaxy, the last steps are one of their own, and a project area with few river
   stars joins the galaxy it shares most dependencies with. */
const LAST = -1, joined = new Map(), home = (i) => {
  let a = isLast.has(i) ? LAST : areaOf[N[i].module];
  while (joined.has(a)) a = joined.get(a);
  return a;
};
for (;;) {
  const river = new Map();
  for (const i of proj) { const a = home(i); river.set(a, (river.get(a) || 0) + (aside(i) ? 0 : 1)); }
  const small = [...river].filter(([a, c]) => a !== LAST && c < FEWEST).sort((x, y) => x[1] - y[1] || x[0] - y[0]);
  const next = small.map(([a]) => {
    const shared = new Map(), add = (b) => shared.set(b, (shared.get(b) || 0) + 1);
    inner.forEach((ds, k) => { const x = home(proj[k]); for (const d of ds) { const y = home(proj[d]); if (x !== y) { if (x === a) add(y); if (y === a) add(x); } } });
    return [a, [...shared].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]?.[0]];
  }).find(([, to]) => to !== undefined);
  if (!next) break;
  joined.set(...next);
}
const galaxies = [], galaxyAt = new Map(), galaxy = new Int32Array(n);
for (const i of order) {
  const a = home(i), m = N[i].module;
  if (!galaxyAt.has(a)) {
    galaxyAt.set(a, galaxies.length);
    galaxies.push({ area: a, name: a === LAST ? "The last steps" : M[a].name, package: M[m].package, project: M[m].package === project, stars: [], mods: [] });
  }
  const G = galaxies[(galaxy[i] = galaxyAt.get(a))];
  G.stars.push(i);
  if (!G.mods.includes(m)) G.mods.push(m);
}
const mouth = galaxyAt.get(LAST);
const moduleGalaxy = areaOf.map((a) => { while (joined.has(a)) a = joined.get(a); return galaxyAt.get(a) ?? -1; });
const median = (v) => v.sort((a, b) => a - b)[v.length >> 1];
/* project lines from each galaxy to each other one */
const bridges = new Map();
for (const [a, b] of lines) {
  const x = galaxy[proj[a]], y = galaxy[proj[b]];
  if (x !== y) bridges.set(x + " " + y, (bridges.get(x + " " + y) || 0) + 1);
}
const links = [...bridges].map(([k, count]) => { const [a, b] = k.split(" ").map(Number); return { a, b, count }; })
  .sort((x, y) => y.count - x.count);

/* ---------- the order of the river, and its parts ---------- */
/* dependencies between the galaxies of the river */
const G0 = galaxies.length, w = new Float64Array(G0 * G0);
for (const k of down) for (const d of inner[k]) if (d !== k) w[galaxy[proj[k]] * G0 + galaxy[proj[d]]]++;
/* Orders from the springs to the mouth with few dependencies against the flow: from many
   starts, each galaxy moves to its best place until none can. Those within a hundredth of the
   best are as good as it, and of them the one whose parts hold together best is taken. */
const orders = (() => {
  const rest = galaxies.map((_, g) => g).filter((g) => galaxies[g].project && g !== mouth);
  const found = new Map();
  for (let start = 0; start < 400; start++) {
    const o = [...rest].sort((a, b) => hash(a, 100 + start) - hash(b, 100 + start));
    for (let moved = true; moved;) {
      moved = false;
      for (const g of rest) {
        const from = o.indexOf(g);
        o.splice(from, 1);
        /* against the flow: what comes before g uses g, or g uses what comes after it */
        let cost = o.reduce((a, h) => a + w[g * G0 + h], 0), low = Infinity, to = 0, here = 0;
        for (let j = 0; j <= o.length; j++) {
          if (j === from) here = cost;
          if (cost < low) { low = cost; to = j; }
          if (j < o.length) cost += w[o[j] * G0 + g] - w[g * G0 + o[j]];
        }
        if (low < here) moved = true; else to = from;
        o.splice(to, 0, g);
      }
    }
    let cost = 0;
    o.forEach((a, i) => { for (let j = i + 1; j < o.length; j++) cost += w[a * G0 + o[j]]; });
    found.set([...o, mouth].join(), cost);
  }
  const least = Math.min(...found.values());
  return [...found].filter(([, c]) => c <= 1.01 * least).map(([o]) => o.split(",").map(Number));
})();
/* The order cut into parts that keep more dependencies inside them, compared with chance
   (Newman's modularity), than any other cut into as many. */
const cutUp = (flow) => {
  const m = flow.length, K = Math.min(PARTS, m), W = (a, b) => w[flow[a] * G0 + flow[b]];
  const degree = flow.map((_, a) => flow.reduce((s, _g, b) => s + W(a, b) + W(b, a), 0)), all2 = degree.reduce((a, b) => a + b, 0) || 1;
  const gain = (i, j) => {
    let inside = 0, d = 0;
    for (let a = i; a < j; a++) { d += degree[a]; for (let b = i; b < j; b++) inside += W(a, b); }
    return (2 * inside) / all2 - (d / all2) ** 2;
  };
  const F = Array.from({ length: K + 1 }, () => Array(m + 1).fill([-Infinity, 0]));
  F[0][0] = [0, 0];
  for (let k = 1; k <= K; k++) for (let j = 1; j <= m; j++) for (let i = 0; i < j; i++) {
    const v = F[k - 1][i][0] + gain(i, j);
    if (v > F[k][j][0]) F[k][j] = [v, i];
  }
  const out = [];
  for (let k = K, j = m; k > 0; k--) { const i = F[k][j][1]; out.unshift(flow.slice(i, j)); j = i; }
  return { flow, parts: out, score: F[K][m][0] };
};
const { flow, parts, score } = orders.map(cutUp).reduce((a, b) => (b.score > a.score ? b : a));
galaxies.forEach((G, g) => { G.part = parts.findIndex((p) => p.includes(g)); G.place = flow.indexOf(g); });
{
  let against = 0, all2 = 0;
  for (const a of flow) for (const b of flow) if (a !== b) { all2 += w[a * G0 + b]; if (galaxies[a].place < galaxies[b].place) against += w[a * G0 + b]; }
  log(`order: ${against} of ${all2} dependencies between galaxies are against the flow; ${orders.length} orders as good, parts score ${score.toFixed(3)}`);
  parts.forEach((p, k) => log(`  part ${k + 1}: ${p.map((g) => galaxies[g].name).join(", ")}`));
}
const xs = new Float64Array(n), ys = new Float64Array(n);
const normal = (j, salt) => Math.max(-1.9, Math.min(1.9, Math.sqrt(-2 * Math.log(1 - hash(j, salt))) * Math.cos(TAU * hash(j, salt + 50))));

/* two stars {x, y, disc} of a list whose discs overlap, or null */
function touching(stars) {
  const C = 2 * stars.reduce((a, s) => Math.max(a, s.disc), 0), cells = new Map();
  for (const s of stars) {
    const cx = Math.floor(s.x / C), cy = Math.floor(s.y / C);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
      for (const t of cells.get((cx + a) * 100003 + cy + b) || [])
        if ((s.x - t.x) ** 2 + (s.y - t.y) ** 2 < (s.disc + t.disc) ** 2) return [s, t];
    const k = cx * 100003 + cy;
    if (cells.has(k)) cells.get(k).push(s); else cells.set(k, [s]);
  }
  return null;
}
/* Push the stars of a galaxy apart until each has its room, then move the galaxy's middle
   to the origin and turn it by its own angle. Its outskirts thin out: the map is stretched
   outwards, more the further out, which never brings two stars closer. */
function settle(G, stars, k) {
  G.stars.forEach((i, j) => { stars[j].disc = 1.05 * radius[i]; });
  const apart = forceSimulation(stars).stop().force("collide", forceCollide((s) => s.r).iterations(3));
  for (let round = 0; round < 40; round++) { apart.tick(40); if (round > 0 && !touching(stars)) break; }
  const mx = stars.reduce((a, s) => a + s.x, 0) / stars.length, my = stars.reduce((a, s) => a + s.y, 0) / stars.length;
  const far = stars.map((s) => Math.hypot(s.x - mx, s.y - my)).sort((a, b) => a - b);
  const R = far[Math.floor(0.95 * (far.length - 1))] || 1, t = TAU * hash(k, 9);
  G.r = 0;
  G.stars.forEach((i, j) => {
    const x = stars[j].x - mx, y = stars[j].y - my, out = 1 + 0.12 * Math.min(1.2, Math.hypot(x, y) / R) ** 4;
    xs[i] = out * (x * Math.cos(t) - y * Math.sin(t));
    ys[i] = out * (x * Math.sin(t) + y * Math.cos(t));
  });
  for (const i of G.stars) G.r = Math.max(G.r, Math.hypot(xs[i], ys[i]) + radius[i]);
}
/* A library galaxy: its modules, in order, along the arms of a spiral around its middle. */
function placeSpiral(G, k) {
  const count = G.stars.length, arms = count > 3000 ? 3 : 2, flat = 0.62 + 0.3 * hash(k, 10);
  const R = roomFor(G.stars, 0.6 * flat);
  settle(G, G.stars.map((i, j) => {
    const along = (arms * (j + 0.5)) / count, v = along % 1;
    const r = R * v ** 0.6, wide = 0.1 + 0.07 * (1 - v), t = (Math.floor(along) * TAU) / arms + 3.6 * v;
    return { x: r * Math.cos(t) + R * wide * normal(i, 1), y: flat * (r * Math.sin(t) + R * wide * normal(i, 2)), r: room(i) };
  }), k);
}
/* A project galaxy: modules packed round the middle, each pulled towards those it shares
   lines with, then each module's declarations along their lines. */
function placeCluster(G, g) {
  const of = new Map(G.mods.map((m, k) => [m, k]));
  const inside = lines.filter(([a, b]) => galaxy[proj[a]] === g && galaxy[proj[b]] === g);
  const shared = new Map();
  for (const [a, b] of inside) {
    const x = of.get(N[proj[a]].module), y = of.get(N[proj[b]].module);
    if (x !== y) shared.set(x * G.mods.length + y, (shared.get(x * G.mods.length + y) || 0) + 1);
  }
  const bodies = G.mods.map((m) => ({ r: roomFor(own[m], 0.3) + 5 }));
  forceSimulation(bodies).stop()
    .force("link", forceLink([...shared].map(([key, c]) => ({ source: Math.floor(key / G.mods.length), target: key % G.mods.length, c })))
      .distance((l) => l.source.r + l.target.r).strength((l) => Math.min(0.3, 0.02 * l.c)))
    .force("x", forceX(0).strength(0.2)).force("y", forceY(0).strength(0.28))
    .force("collide", forceCollide((b) => b.r).iterations(4))
    .tick(400);
  const slotOf = new Map(), rim = Math.max(...bodies.map((b) => Math.hypot(b.x, b.y) + 0.5 * b.r));
  const stars = G.stars.map((i, s) => {
    const b = bodies[of.get(N[i].module)], a = TAU * hash(i, 4), r = 1.15 * b.r * hash(i, 5) ** 0.58;
    slotOf.set(i, s);
    /* a star outside the river is at the edge, on its module's side */
    if (aside(i)) {
      const t = Math.atan2(b.y, b.x) + 0.9 * (hash(i, 4) - 0.5), d = rim * (1 + 0.12 * hash(i, 5)), x = d * Math.cos(t), y = d * Math.sin(t);
      return { x, y, b: { x, y, r: 1 }, r: room(i) };
    }
    return { x: b.x + r * Math.cos(a), y: b.y + r * Math.sin(a), b, r: room(i) };
  });
  forceSimulation(stars).stop()
    .force("link", forceLink(inside.map(([a, b]) => ({ source: slotOf.get(proj[a]), target: slotOf.get(proj[b]) })))
      .distance((l) => l.source.r + l.target.r + 0.6 * l.source.b.r).strength((l) => (l.source.b === l.target.b && l.source.b.r > 1 ? 0.03 : 0)))
    .force("x", forceX((s) => s.b.x).strength(0.001)).force("y", forceY((s) => s.b.y).strength(0.001))
    .force("collide", forceCollide((s) => s.r).iterations(2))
    .tick(60);
  settle(G, stars.map((s) => ({ x: s.x, y: s.y, r: s.r })), g);
}
/* The mouth: the last steps in a line that the main theorem ends, and what joined them, the
   other theorems of the list first, in an arc beyond it. */
const STEP = 95;
function placeMouth(G) {
  const chain = lastSteps.map((k) => proj[k]), first = new Set(listed.map((k) => proj[k]));
  let x = 0;
  chain.forEach((i, j) => {
    if (j) x += Math.max(Math.min(STEP, 1200 / chain.length), radius[i] + radius[chain[j - 1]] + 4);
    xs[i] = x; ys[i] = j === chain.length - 1 ? 0 : 16 * Math.sin(2.2 * j);
  });
  const others = G.stars.filter((i) => !isLast.has(i)).sort((a, b) => first.has(b) - first.has(a) || a - b);
  others.forEach((i, j) => {
    const t = others.length > 1 ? 2.6 * (j / (others.length - 1) - 0.5) : 0, d = 1.5 * STEP + (first.has(i) ? 0 : 40) + 2 * others.length;
    xs[i] = x + d * Math.cos(t); ys[i] = d * Math.sin(t);
  });
  const mx = (Math.min(...G.stars.map((i) => xs[i])) + Math.max(...G.stars.map((i) => xs[i]))) / 2;
  for (const i of G.stars) xs[i] -= mx;
  G.r = Math.max(...G.stars.map((i) => Math.hypot(xs[i], ys[i]) + radius[i])) + 20;
}
galaxies.forEach((G, k) => {
  if (k === mouth) placeMouth(G);
  else if (G.project) placeCluster(G, k);
  else placeSpiral(G, k);
  if (G.stars.length > 4000) log(`  ${G.name}: radius ${G.r.toFixed(0)}`);
});
log(`shaped ${galaxies.length} galaxies, ${links.length} pairs of project galaxies linked`);

/* where the galaxies are: the project's along the river, the largest library's together on its
   left, and the other libraries, the unused as names, in a ring around that */
let k0 = 0.1;                                   /* about the pixels a unit takes with the whole sky in view */
const mine = flow.map((g) => galaxies[g]), theirs = galaxies.filter((G) => G.package === centre);
const letters = (G) => (titles[G.name] || G.name).length;
/* the middle line of the river in a W by H box, as points at even steps along it */
const RIVER = 240;
function course(W, H) {
  const fine = Array.from({ length: 4001 }, (_, j) => { const t = j / 4000; return [W * (t - 0.5), 0.34 * H * Math.sin(TAU * (1.12 * t + 0.3)) ]; });
  const far = [0];
  for (let j = 1; j < fine.length; j++) far.push(far[j - 1] + Math.hypot(fine[j][0] - fine[j - 1][0], fine[j][1] - fine[j - 1][1]));
  let j = 0;
  return Array.from({ length: RIVER + 1 }, (_, i) => { while (j < 4000 && far[j] < (i / RIVER) * far[4000]) j++; return fine[j]; });
}
const along = (line, t) => {                    /* the point at t, and the way across */
  const i = Math.max(1, Math.min(RIVER - 1, Math.round(t * RIVER))), [x, y] = line[i], dx = line[i + 1][0] - line[i - 1][0], dy = line[i + 1][1] - line[i - 1][1], d = Math.hypot(dx, dy) || 1;
  return [x, y, -dy / d, dx / d];
};
let line = [];
const box = (list) => ({
  x0: Math.min(...list.map((G) => G.x - G.r)), x1: Math.max(...list.map((G) => G.x + G.r)),
  y0: Math.min(...list.map((G) => G.y - G.r)), y1: Math.max(...list.map((G) => G.y + G.r)) });
const ring = [...galaxies.filter((G) => !G.project && G.package !== centre),
  ...P.map((p, i) => ({ name: p.name, r: 0, i })).filter((u) => u.i !== project && !pkgCount[u.i])];
const GAP = 108;                                /* pixels of dark between the ring and the proof, of which about 90 are left once there is room round the map */
const TALL = 2.4;                               /* how much taller than wide the ring is */
let around = null;                              /* the ring's middle line: its centre and half axes */
for (let pass = 0; pass < 5; pass++) {
  /* Each galaxy is a box: its disc, and under it the room its title takes when the whole sky
     is in view. It is pulled to its place along the river, on alternate sides of the middle,
     and the boxes are pushed apart along the shorter way out. */
  for (const G of mine) {
    const wide = letters(G) > 18 ? 18 * 6.6 : letters(G) * 6.6, high = 15 * Math.ceil(letters(G) / 17);
    G.hw = Math.max(G.r, wide / k0 / 2) + 4 / k0; G.up = G.r + 5 / k0; G.down = G.r + (high + 8) / k0;
  }
  const size = (G) => 2 * G.hw * (G.up + G.down), area = mine.reduce((a, G) => a + size(G), 0), H = Math.sqrt((1.3 * area) / 0.72), W = 0.72 * H;
  line = course(W, H);
  let sum = 0;
  mine.forEach((G, k) => {
    const t = k === mine.length - 1 ? 1 : (sum + size(G) / 2) / area, [x, y, nx, ny] = along(line, t), side = k === mine.length - 1 ? 0 : (k % 2 ? 1 : -1) * 0.55 * G.r;
    sum += size(G);
    G.t = t; G.wx = x + nx * side; G.wy = y + ny * side;
    G.x = G.wx; G.y = G.wy;
  });
  for (let t = 0; t < 1500; t++) {
    const cool = 1 - t / 1500;
    for (const G of mine) { G.x += 0.08 * cool * (G.wx - G.x); G.y += 0.08 * cool * (G.wy - G.y); }
    for (let i = 0; i < mine.length; i++) for (let j = 0; j < i; j++) {
      const A = mine[i], B = mine[j], dx = B.x - A.x, dy = (B.y + (B.down - B.up) / 2) - (A.y + (A.down - A.up) / 2);
      const ox = A.hw + B.hw - Math.abs(dx), oy = (A.up + A.down + B.up + B.down) / 2 - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      if (ox < oy) { const m = (dx < 0 ? -1 : 1) * ox * 0.5; A.x -= m; B.x += m; }
      else { const m = (dy < 0 ? -1 : 1) * oy * 0.5; A.y -= m; B.y += m; }
    }
  }
  /* the areas of the largest library fill an upright ellipse */
  theirs.forEach((G) => { delete G.x; delete G.y; delete G.vx; delete G.vy; });
  forceSimulation([...theirs].sort((a, b) => b.r - a.r)).stop()
    .force("x", forceX(0).strength(0.2)).force("y", forceY(0).strength(0.2 / TALL ** 2))
    .force("collide", forceCollide((G) => 1.02 * G.r + (G.stars.length > 100 ? 11 : 2) / k0).iterations(4))
    .tick(500);
  /* and the ring stands round it, as far out as it needs to be: each galaxy or name takes its width
     or its height of the way, whichever the way runs along, and the rest is shared out as even gaps */
  const named = (G) => !G.stars || G.stars.length > 100 || G.package !== core;
  let a = theirs.reduce((m, G) => Math.max(m, Math.hypot(G.x, G.y / TALL) + G.r), 0) + Math.max(0, ...ring.map((G) => G.r)) + 14 / k0;
  for (let gap = 0, over = Infinity; over > 0.002; ) {
    const path = Array.from({ length: 4001 }, (_, j) => [a * Math.sin((TAU * j) / 4000), -TALL * a * Math.cos((TAU * j) / 4000)]);
    const far = [0];
    for (let j = 1; j <= 4000; j++) far.push(far[j - 1] + Math.hypot(path[j][0] - path[j - 1][0], path[j][1] - path[j - 1][1]));
    let s = 0, j = 0, need = 0;
    const go = (d) => { s += d; while (j < 3999 && far[j] < s) j++; };
    const room = (G) => {
      const l = far[j + 1] - far[j], tx = Math.abs(path[j + 1][0] - path[j][0]) / l, ty = Math.abs(path[j + 1][1] - path[j][1]) / l;
      const way = Math.max(2 * G.r, named(G) ? Math.min(((G.stars ? 6 : 7) * G.name.length) / k0 / (tx + 1e-6), ((G.stars ? 2 * G.r * k0 + 15 : 15) / k0) / (ty + 1e-6)) : 0);
      need += way;
      return way;
    };
    for (const G of ring) { const r = room(G) / 2; go(r + gap / 2); [G.x, G.y] = path[j]; go(r + gap / 2); }
    over = Math.abs(need + gap * ring.length - far[4000]) / far[4000];
    if (need + (4 / k0) * ring.length > far[4000]) { a *= 1.02; gap = 0; over = Infinity; } else gap = 0.5 * gap + 0.5 * (far[4000] - need) / ring.length;
  }
  around = { x: 0, y: 0, a, b: TALL * a };
  /* the proof is right of it, at the same height */
  const b = box(mine), dx = Math.max(...ring.map((G) => G.x + G.r)) + GAP / k0 - Math.min(...mine.map((G) => G.x - G.r)), dy = -(b.y0 + b.y1) / 2;
  for (const G of mine) { G.x += dx; G.y += dy; }
  line = line.map(([x, y]) => [x + dx, y + dy]);
  const all = box([...mine, ...ring]), x = all.x1 - all.x0, y = all.y1 - all.y0;
  k0 = (k0 + Math.min(960 / x, 850 / y)) / 2;
  log(`  title room: ${k0.toFixed(3)} pixels a unit, ${x.toFixed(0)} by ${y.toFixed(0)}, of which the proof ${(b.x1 - b.x0).toFixed(0)}`);
}
const unused = ring.filter((G) => !G.stars).map(({ name, x, y }) => ({ name, x, y }));
galaxies.forEach((G) => { for (const i of G.stars) { xs[i] += G.x; ys[i] += G.y; } });
const region = P.map((_, p) => {
  const list = galaxies.filter((G) => G.package === p);
  if (!list.length) return null;
  const b = box(list);
  return { cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, r: Math.max(b.x1 - b.x0, b.y1 - b.y0) / 2, top: b.y0 };
});
/* a module is at the middle of everything under it, and as large as its spread */
const modCell = M.map(() => null);
const moduleOrder = [];                         /* new module index -> export module index */
function measure(m) {
  const under = [...own[m]];
  for (const k of kids[m]) if (sub[k]) for (const i of measure(k)) under.push(i);
  /* the last steps have left their module */
  const here = under.filter((i) => !isLast.has(i)), near = here.length ? here : under;
  const mean = (v) => near.reduce((a, i) => a + v[i], 0) / near.length;
  const cx = mean(xs), cy = mean(ys);
  modCell[m] = [cx, cy, 2 * Math.sqrt(near.reduce((a, i) => a + (xs[i] - cx) ** 2 + (ys[i] - cy) ** 2, 0) / near.length)];
  return under;
}
for (const p of layoutOrder) for (const m of roots[p]) if (sub[m]) measure(m);
const pair = touching(N.map((x, i) => ({ x: xs[i], y: ys[i], disc: radius[i], id: x.id })));
if (pair) throw new Error(`the stars of ${pair[0].id} and ${pair[1].id} touch`);
log("placed every star, and no two touch");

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
for (const u of unused) {
  x0 = Math.min(x0, u.x - (3.4 * u.name.length + 6) / k0); x1 = Math.max(x1, u.x);
  y0 = Math.min(y0, u.y); y1 = Math.max(y1, u.y);
}
/* room around the map for the labels that stand outside the stars */
const pad = 30;
x0 -= pad; y0 -= pad; x1 += pad + (x1 - x0) * 0.06; y1 += pad;
const span = Math.max(x1 - x0, y1 - y0);
const Q = 65535 / span;
const indeg = new Uint32Array(n);
for (const x of N) if (x.deps) for (const v of x.deps) indeg[v]++;
/* The room of a star: how far it is to the nearest brighter one. The page shows a star by
   itself once that is wide enough on the screen, so the brightest come first and no two ever
   crowd. Brighter is: the main theorem, the list, a greater pull against the most of its kind
   (a definition counts 0.6 of that, as results are the lights), the river before a library, of a library the more used, and then the larger. */
const spare = new Float64Array(n);
{
  const isMain = new Set([main, ...listed].map((k) => proj[k])), most = new Map(), pulls = N.map((_, i) => (starClass[i] === PROJECT ? pull(at[i]) : 0));
  pulls.forEach((v, i) => { if (!isMain.has(i)) most.set(N[i].kind, Math.max(v, most.get(N[i].kind) || 0)); });
  const bright = N.map((x, i) => (i === proj[main] ? 3 : isMain.has(i) ? 2 : pulls[i] && (x.kind === "definition" ? 0.6 : 1) * Math.log1p(pulls[i]) / Math.log1p(most.get(x.kind))));
  const tier = (i) => (aside(i) ? 2 : starClass[i] === PROJECT ? 0 : starClass[i] === DIRECT ? 1 : 3);
  const grids = [];
  for (let s = 4; s < 2 * span; s *= 2) grids.push([s, new Map()]);
  const key = (s, i, a, b) => (Math.floor((xs[i] - x0) / s) + a + 1) * 1048576 + Math.floor((ys[i] - y0) / s) + b + 1;
  for (const i of [...N.keys()].sort((a, b) => bright[b] - bright[a] || tier(a) - tier(b) || (tier(a) ? use[b] - use[a] : 0) || radius[b] - radius[a] || a - b)) {
    let best = Infinity;
    for (const [s, cells] of grids) {
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
        for (const j of cells.get(key(s, i, a, b)) || []) best = Math.min(best, Math.hypot(xs[i] - xs[j], ys[i] - ys[j]));
      if (best <= s) break;                     /* nothing nearer is outside these cells */
    }
    spare[i] = best;
    for (const [s, cells] of grids) { const k = key(s, i, 0, 0); if (cells.has(k)) cells.get(k).push(i); else cells.set(k, [i]); }
  }
}
const pts = Buffer.alloc(n * 22);
for (let r = 0; r < n; r++) {
  const i = order[r], kind = KINDS.indexOf(N[i].kind);
  pts.writeUInt32LE(N[i].size || 0, 4 * r);
  pts.writeUInt32LE(starClass[i] === PROJECT ? pull(at[i]) : use[i], 4 * n + 4 * r);
  pts.writeUInt16LE(Math.round((xs[i] - x0) * Q), 8 * n + 4 * r);
  pts.writeUInt16LE(Math.round((ys[i] - y0) * Q), 8 * n + 4 * r + 2);
  pts.writeUInt16LE(Math.min(65535, N[i].chars || 0), 12 * n + 2 * r);
  pts.writeUInt16LE(Math.min(65535, N[i].lines || 0), 14 * n + 2 * r);
  pts.writeUInt16LE(galaxy[i], 16 * n + 2 * r);
  pts[18 * n + r] = kind < 0 ? 3 : kind;
  pts[19 * n + r] = Math.min(255, Math.round(Math.log2(1 + indeg[i]) * 8));
  pts[20 * n + r] = aside(i) ? ASIDE : starClass[i];
  pts[21 * n + r] = Math.min(255, Math.floor(16 * Math.log2(1 + spare[i])));
}
/* the lines, and then the main current: who gathers, what, and how much flows through it */
const current = down.filter((k) => k !== main && gathers[k] > 1);
const pairs = Buffer.from(Uint32Array.from([...lines.flatMap(([a, b]) => [rank[proj[a]], rank[proj[b]]]),
  ...current.flatMap((k) => [rank[proj[gatherer[k]]], rank[proj[k]], gathers[k]])]).buffer);
const finals = [...new Set([main, ...listed])].map((k) => rank[proj[k]]);
/* project declarations that are not fully proved: they rest on sorry or on another axiom */
const unproved = proj.filter((i) => N[i].state && N[i].state !== "proved").map((i) => rank[i]).sort((a, b) => a - b);

/* for the page's key: the middle radius of project stars of about each term size */
const scale = [100, 1000, 10000, 100000].map((size) => {
  const near = proj.filter((i) => N[i].size > size / 1.5 && N[i].size < size * 1.5).map((i) => radius[i]);
  return near.length ? { size, radius: +median(near).toFixed(2) } : null;
}).filter(Boolean);

/* ---------- rankings ---------- */
/* Each is a number read off Lean's data. What it is of, and what it tells, is in its `about`.
   `dir` says which lines of a row to show: what it uses or what uses it. */
const ranks = [], rankColumns = [];
let chainOf = null;
{
  const river = down.map((k) => proj[k]), library = order.filter((i) => M[N[i].module].package === centre);
  const thm = (i) => N[i].kind === "theorem", def = (i) => N[i].kind === "definition";
  const plain = (i) => {                        /* not plumbing */
    if (!documented) return true;
    const own = documented[N[i].id], of = documented[N[i].id.match(/^(.*)\.to[A-Z][^.]*$/)?.[1]];
    return !!own && own.kind !== "instance" && !["structure", "class"].includes(of?.kind);
  };
  const add = (group, title, unit, about, rows, { next, ...rest } = {}) => {
    rows = rows.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    if (!rows.length) return;
    ranks.push({ group, title, unit, about, total: rows.length, ...(next && { next: true }), ...rest });
    for (const c of rows[0].keys()) rankColumns.push(Uint32Array.from(rows, (x) => x[c]));
    if (next) rankColumns.push(next);
  };
  /* for each star the next one on the way that a list is about, or itself at the end of it */
  const way = (of) => { const next = Uint32Array.from(N.keys()); for (const i of N.keys()) { const j = of(i); if (j >= 0) next[rank[i]] = rank[j]; } return next; };
  const list = (group, title, unit, about, stars, value, dir) => add(group, title, unit, about, stars.map((i) => [rank[i], value(i)]), dir);
  /* how many galaxies hold the stars that use each one, and how many of the largest library each one uses */
  const usedIn = N.map(() => null), reaches = new Map();
  for (const i of river) {
    const theirs = new Set();
    for (const d of N[i].deps || []) if (d !== i) { (usedIn[d] ??= new Set()).add(galaxy[i]); if (M[N[d].module].package === centre) theirs.add(galaxy[d]); }
    reaches.set(i, theirs.size);
  }
  const P0 = "The proof", PL = P[centre] && P[centre].name[0].toUpperCase() + P[centre].name.slice(1);
  list(`${P0}: importance`, "Key theorems", "declarations", "The number of other project declarations that the main goal depends on only through this theorem. Without it, the main goal would no longer depend on them. The last steps are left out, because at least half of the proof passes through each of them.", river.filter((i) => thm(i) && !isLast.has(i)), (i) => gathers[at[i]] - 1, { dir: "holds", next: way((i) => (at[i] >= 0 && gatherer[at[i]] >= 0 ? proj[gatherer[at[i]]] : -1)) });
  list(`${P0}: importance`, "Most used theorems", "uses", "The number of declarations in the proof that use this theorem directly.", river.filter((i) => thm(i) && plain(i)), (i) => use[i], { dir: "usedBy" });
  list(`${P0}: importance`, "Most used definitions", "uses", "The number of declarations in the proof that use this definition directly.", river.filter((i) => def(i) && plain(i)), (i) => use[i], { dir: "usedBy" });
  list(`${P0}: links between areas`, "Used by most galaxies", "galaxies", "The number of project areas with at least one declaration that uses this theorem directly. A high number means that the theorem serves many parts of the proof.", river.filter((i) => thm(i) && plain(i)), (i) => usedIn[i]?.size || 0, { dir: "usedBy" });
  if (PL) list(`${P0}: links between areas`, `Uses most areas of ${PL}`, "areas", `The number of ${PL} areas, such as ${PL}.Algebra, from which this theorem uses at least one declaration directly. A high number means that the theorem combines many subjects.`, river.filter(thm), (i) => reaches.get(i), { dir: "uses" });
  const all = proj.filter(thm);
  list(`${P0}: size`, "Largest proof terms", "term size", "The size of the proof after Lean compiles it. It is the number of distinct subterms: a part that occurs many times counts once.", all, (i) => N[i].size || 0);
  list(`${P0}: size`, "Longest written proofs", "lines", "The number of lines of Lean source code. The statement and the proof both count.", all, (i) => N[i].lines || 0);
  list(`${P0}: size`, "Largest compiled size per written character", "per character", "The size of the compiled proof divided by the number of characters in its source code. A high number means that automation, such as simp, produces much of the proof. Sources of 100 characters or fewer are left out.", all.filter((i) => N[i].chars > 100), (i) => Math.round((N[i].size || 0) / N[i].chars));
  list(`${P0}: reading difficulty`, "Most facts to remember at once", "facts", "The largest number of hypotheses and named steps that a reader must remember at one point of the proof, because a later step still uses them.", all, (i) => N[i].load || 0);
  list(`${P0}: possible improvements`, "Unused steps", "steps", "The number of named steps, such as have, that no later step of the same proof uses. It may be possible to delete them.", all, (i) => N[i].unusedSteps || 0);
  const same = new Map();
  for (const i of [...all, ...N.keys()]) if (N[i].statement && !(starClass[i] === PROJECT && same.get(N[i].statement)?.includes(i))) { const k = N[i].statement; if (same.has(k)) same.get(k).push(i); else same.set(k, [i]); }
  add(`${P0}: possible improvements`, "Same statement proved twice", "characters", "Pairs of theorems with the same statement. At least one of the two is in the project. The number is the length of the shorter source code, in characters. A line joins each pair on the map.",
    [...same.values()].filter((v) => starClass[v[0]] === PROJECT).flatMap((v) => v.slice(1).map((j) => [rank[v[0]], Math.min(N[v[0]].chars || 1, N[j].chars || 1), rank[j]])), { pairs: true });
  list(`${P0}: possible improvements`, "Most used without a doc comment", "uses", "Declarations without a doc comment in their source code. The number is how many declarations in the proof use each one directly. The first ones gain most from a comment.", river.filter((i) => plain(i) && !N[i].desc), (i) => use[i], { dir: "usedBy" });
  if (PL) {
    const F = `${PL} for this proof`, USED = `${F}: most used`, BRINGS = `${F}: what it contributes`, WHERE = `${F}: where it is used`, QUALITY = `${F}: overlap with the project`;
    const used = library.filter((i) => thm(i) && use[i]), kindOf = (i) => documented?.[N[i].id]?.kind, uses = `The number of declarations in the proof that use`;
    /* ---- most used, down Mathlib's own tree: area, folder, module, and then each kind of declaration */
    const under = new Map();
    for (const i of library) if (use[i]) for (let m = N[i].module; ; m = M[m].parent) { under.set(m, (under.get(m) || 0) + use[i]); if (!Number.isInteger(M[m].parent) || M[M[m].parent].package !== centre) break; }
    const deep = (m) => M[m].name.split(".").length, level = (d) => [...under].filter(([m]) => deep(m) === d && (d === 2 || kids[m].some((k) => sub[k]))).map(([m, c]) => [modRank[m], c]);
    add(USED, "Areas", "uses", `The top-level areas of ${PL}, such as ${PL}.Algebra. The number is the sum of all direct uses of their declarations by the proof.`, level(2), { modules: true, tree: true });
    add(USED, "Folders", "uses", `The folders one level below the areas, such as ${PL}.Algebra.Group. The number is the sum of all direct uses of their declarations by the proof.`, level(3), { modules: true, tree: true });
    const ofModule = new Map();
    for (const i of library) ofModule.set(N[i].module, (ofModule.get(N[i].module) || 0) + use[i]);
    add(USED, "Modules", "uses", `The single files of ${PL}. The number is the sum of all direct uses of their declarations by the proof.`, [...ofModule].map(([m, c]) => [modRank[m], c]), { modules: true });
    list(USED, "Theorems and lemmas", "uses", `${uses} this theorem or lemma directly. The two are in one list because Lean stores both as theorems.`, library.filter((i) => thm(i) && plain(i)), (i) => use[i], { dir: "usedBy" });
    if (documented) {
      list(USED, "Definitions", "uses", `${uses} this definition directly. Structures, classes and instances are in separate lists.`, library.filter((i) => def(i) && plain(i) && ["def", "abbrev", "definition", "opaque"].includes(kindOf(i))), (i) => use[i], { dir: "usedBy" });
      list(USED, "Structures and classes", "uses", `${uses} this structure, class or inductive type directly. These are the kinds of mathematical objects in the proof, such as groups or fields.`, library.filter((i) => ["structure", "class", "inductive", "classInductive"].includes(kindOf(i))), (i) => use[i], { dir: "usedBy" });
      list(USED, "Instances", "uses", `${uses} this instance directly. An instance tells Lean that an object has a structure, for example that the integers form a ring. Lean usually finds it automatically.`, library.filter((i) => kindOf(i) === "instance"), (i) => use[i], { dir: "usedBy" });
    } else list(USED, "Definitions", "uses", `${uses} this definition directly.`, library.filter(def), (i) => use[i], { dir: "usedBy" });

    /* ---- what it brings: how much more stands behind a theorem */
    const deps = N.map((x) => x.deps || []), chain = longest(deps), byChain = [...N.keys()].sort((a, b) => chain[b] - chain[a] || a - b);
    const reach = new Uint8Array(n), dom = new Int32Array(n).fill(-1), place = new Int32Array(n), behind = new Float64Array(n), root = proj[main];
    /* the nearest star that every chain from the main theorem to a star goes through, as for the keystones, but for all stars */
    reach[root] = 1;
    const line2 = byChain.filter((i) => { if (reach[i]) for (const d of deps[i]) reach[d] = 1; return reach[i]; });
    line2.forEach((i, k) => { place[i] = k; });
    for (const i of line2) for (const d of deps[i]) if (d !== i) {
      let a = i, b = dom[d] < 0 ? i : dom[d];
      while (a !== b) { while (place[a] > place[b]) a = dom[a]; while (place[b] > place[a]) b = dom[b]; }
      dom[d] = a;
    }
    for (const i of [...line2].reverse()) { if (M[N[i].module].package === centre) behind[i]++; if (i !== root) behind[dom[i]] += behind[i]; }
    const toDom = way((i) => (i !== root && reach[i] ? dom[i] : -1));
    list(BRINGS, `Key theorems of ${PL}`, "declarations", `Theorems of ${PL} that the proof uses directly. The number is how many other ${PL} declarations the main goal depends on only through this theorem. Without it, the proof would no longer depend on them.`, used.filter((i) => reach[i]), (i) => behind[i] - 1, { dir: "holds", library: true, next: toDom });
    list(BRINGS, `Project theorems that add the most ${PL} dependencies`, "declarations", `Theorems of the project. The number is how many ${PL} declarations the main goal depends on only through this theorem. The last steps are left out, because at least half of the proof passes through each of them.`, river.filter((i) => thm(i) && !isLast.has(i)), (i) => behind[i], { dir: "holds", library: true, next: toDom });
    list(BRINGS, "Theorems with the longest dependency chains", "steps", `Theorems of ${PL} that the proof uses directly. The number is the length of the longest chain of dependencies from the theorem down to a declaration that depends on nothing else. A high number means that the theorem is built on many earlier layers.`, used, (i) => chain[i], { dir: "rests", next: way((i) => (N[i].deps || []).find((d) => d !== i && chain[d] === chain[i] - 1) ?? -1) });
    list(BRINGS, "Largest proof terms used directly", "term size", `Theorems of ${PL} that the proof uses directly. The number is the size of their compiled proof in distinct subterms. It estimates how much proof the project takes from ${PL} instead of writing it.`, used, (i) => N[i].size || 0);
    list(BRINGS, "Longest written proofs used directly", "lines", `Theorems of ${PL} that the proof uses directly. The number is how many lines of Lean source code they have, with the statement.`, used, (i) => N[i].lines || 0);

    /* ---- where it works */
    list(WHERE, `${PL} theorems used in only one galaxy`, "uses", `Theorems of ${PL} that only one area of the project uses directly. The number is how many declarations in that area use the theorem.`, library.filter((i) => thm(i) && plain(i) && usedIn[i]?.size === 1), (i) => use[i], { dir: "usedBy" });
    const inside = new Uint32Array(n);
    for (const i of library) for (const d of deps[i]) if (d !== i) inside[d]++;
    list(WHERE, `Most used inside ${PL}`, "uses", `The number of ${PL} declarations on this map that use this theorem directly. It shows which theorems are basic for ${PL} itself.`, library.filter((i) => thm(i) && plain(i)), (i) => inside[i]);

    /* ---- quality of this proof, against the library */
    add(QUALITY, `Already in ${PL}`, "characters", `Theorems of the project with the same statement as a theorem of ${PL}. The project could use the one from ${PL}. The number is the length of the project's source code, in characters. A line joins each pair on the map.`,
      [...same.values()].flatMap((v) => { const a = v.filter((i) => starClass[i] === PROJECT), b = v.find((i) => M[N[i].module].package === centre); return b === undefined ? [] : a.map((i) => [rank[i], N[i].chars || 1, rank[b]]); }), { pairs: true });
    const theirs = (i) => (N[i].deps || []).filter((d) => d !== i && M[N[d].module].package === centre && thm(d) && plain(d));
    list(QUALITY, `May only restate a ${PL} theorem`, "uses", `Theorems of the project whose direct dependencies include exactly one theorem of ${PL} and nothing from the project. They may only restate that theorem. The number is how many declarations in the proof use them directly.`, river.filter((i) => thm(i) && theirs(i).length === 1 && !(N[i].deps || []).some((d) => d !== i && starClass[d] === PROJECT)), (i) => use[i], { dir: "usedBy" });
    list(QUALITY, `Uses most theorems of ${PL}`, "theorems", `The number of different ${PL} theorems that each theorem of the project uses directly.`, river.filter(thm), (i) => theirs(i).length, { dir: "uses", among: [USED, "Theorems and lemmas"] });

    /* ---- the other libraries */
    const rest = order.filter((i) => starClass[i] !== PROJECT && M[N[i].module].package !== centre), O = "Lean core and the other libraries";
    list(O, "Theorems and lemmas", "uses", `${uses} this theorem directly.`, rest.filter((i) => thm(i) && plain(i)), (i) => use[i], { dir: "usedBy" });
    list(O, "Definitions", "uses", `${uses} this definition, structure or class directly.`, rest.filter((i) => def(i) && plain(i)), (i) => use[i], { dir: "usedBy" });

    /* what each galaxy brings from the library: of the theorems it uses directly, those most stands behind */
    const brought = galaxies.map(() => new Set());
    for (const i of river) for (const d of N[i].deps || []) if (M[N[d].module].package === centre && thm(d) && reach[d]) brought[galaxy[i]].add(d);
    galaxies.forEach((G, g) => { G.tools = [...brought[g]].filter((d) => behind[d] > 1).sort((a, b) => behind[b] - behind[a] || a - b).slice(0, 6).map((d) => [rank[d], behind[d] - 1]); });
    chainOf = chain;
  }
  for (const r of ranks) log(`  ${r.group}, ${r.title}: ${r.total}`);
}
/* how many project theorems have a hypothesis the proof does not use, and how many are measured */
const withUnusedHyps = proj.filter((i) => N[i].unusedHyps > 0).length, measured = proj.filter((i) => N[i].unusedHyps !== undefined).length;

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
put("lines.bin.gz", pairs);
put("chain.bin.gz", Buffer.from(Uint16Array.from(order, (i) => (chainOf ? chainOf[i] : 0)).buffer));
put("ranks.bin.gz", Buffer.concat(rankColumns.map((c) => Buffer.from(c.buffer))));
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
const SKIP = new Set(["id", "module", "deps", "kind", "statement"]);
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
  format: 7,
  source: { sha256, declarations: all.length, edges: allEdges, stars: n, starEdges: E, lines: lines.length, current: current.length, projectEdges: innerEdges },
  counts: { project: counts[PROJECT], river: down.length, aside: proj.length - down.length, direct: counts[DIRECT], indirect: counts[INDIRECT], unused: all.length - n },
  world: { x0, y0, span, w: x1 - x0, h: y1 - y0, k: k0 },
  main: finals[0], finals, unproved, unused, links, scale,
  river: line.map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)]),
  docs: titles["#docs"] || "", ring: around, centre, ranks, withUnusedHyps, measured,
  parts: parts.map((p) => ({ galaxies: p, count: down.filter((k) => p.includes(galaxy[proj[k]])).length })),
  /* `about` lists the titles of a galaxy's modules, and `brightest` its results that gather most */
  galaxies: galaxies.map((G) => ({
    module: modRank[G.area] ?? -1, name: G.name, title: titles[G.name] || "", package: G.package, project: G.project, part: G.part, place: G.place,
    count: G.stars.length, x: +G.x.toFixed(2), y: +G.y.toFixed(2), r: +G.r.toFixed(2),
    about: G.project ? G.mods.map((m) => (M[m].desc || "").match(/^#\s+(.+)/)?.[1]).filter(Boolean) : [],
    tools: G.tools || [],
    brightest: [...G.stars].sort((a, b) => (G.project ? gathers[at[b]] - gathers[at[a]] : 0) || radius[b] - radius[a] || a - b).slice(0, 8).map((i) => rank[i]),
  })),
  shards: { step, count: shardCount, info: infoShards },
  packages: P.map((p, i) => ({
    name: p.name, project: !!p.project, toolchain: !!p.toolchain,
    count: pkgCount[i], region: region[i],
  })),
  /* columns, in depth-first order; parent is an index into these columns or -1 */
  modules: {
    name: moduleOrder.map((m) => M[m].name),
    package: moduleOrder.map((m) => M[m].package),
    parent: moduleOrder.map((m) => (Number.isInteger(M[m].parent) && modRank[M[m].parent] >= 0
      && M[M[m].parent].package === M[m].package ? modRank[M[m].parent] : -1)),
    area: moduleOrder.map((m) => modRank[areaOf[m]] ?? -1),
    galaxy: moduleOrder.map((m) => moduleGalaxy[m]),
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
  const x = x0 + back.readUInt16LE(8 * n + 4 * r) / Q, y = y0 + back.readUInt16LE(8 * n + 4 * r + 2) / Q;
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
log(`sizes (MiB): first view ${MiB(sizes["meta.json"] + sizes["points.bin.gz"] + sizes["lines.bin.gz"])}, names ${MiB(sizes["names.json.gz"])}, `
  + `uses ${MiB(sum(/^out\//))}, used by ${MiB(sum(/^in\//))}, details ${MiB(sum(/^info\//))}`);
