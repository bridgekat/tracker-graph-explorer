/* The atlas data: what scripts/build-atlas.mjs wrote, read the way the page needs it.

   open() reads only meta.json and points.bin.gz, which is all the first frame draws.
   Everything else is fetched once, when first asked for, and kept:
     names()            every declaration id, for search, labels and the address bar
     neighbours(r)      what r uses and what uses r: one "uses" and one "used by" file
     info(r)            the export's other fields for r (plan state, metrics, doc comment)

   Declarations are numbered in layout order, so a module's own declarations are one run
   of indexes and its whole subtree is another. */

const gunzip = async (res) => {
  if (!res.ok) throw new Error(`${res.url}: ${res.status} ${res.statusText}`);
  return new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
};

export async function open(base) {
  const root = base.endsWith("/") ? base : base + "/";
  const url = (p) => new URL(p, new URL(root, location.href)).href;
  const [meta, pointBytes] = await Promise.all([
    fetch(url("meta.json")).then((r) => {
      if (!r.ok) throw new Error(`${r.url}: ${r.status} ${r.statusText}`);
      return r.json();
    }),
    fetch(url("points.bin.gz")).then(gunzip).then((r) => r.arrayBuffer()),
  ]);
  if (meta.format !== 1) throw new Error(`unknown atlas format ${meta.format}`);
  const n = meta.source.declarations;
  const xy = new Uint16Array(pointBytes, 0, 2 * n);
  const kind = new Uint8Array(pointBytes, 4 * n, n);
  const weight = new Uint8Array(pointBytes, 5 * n, n);  /* 8·log2(1 + in-degree) */

  const M = meta.modules, mods = M.name.length;
  /* each declaration's module, from the runs */
  const moduleOf = new Uint16Array(n);
  for (let m = 0; m < mods; m++)
    if (M.own[m]) moduleOf.fill(m, M.start[m], M.start[m] + M.own[m]);
  /* the area of a module: the ancestor that colour and grouping speak of. A package
     whose one top module holds nearly all of it (Mathlib) is divided one level down. */
  const depth = new Uint8Array(mods), top = new Int32Array(mods);
  for (let m = 0; m < mods; m++) {
    const p = M.parent[m];
    depth[m] = p < 0 ? 0 : depth[p] + 1;
    top[m] = p < 0 ? m : top[p];
  }
  const level = meta.packages.map(() => 0);
  for (let m = 0; m < mods; m++)
    if (M.parent[m] < 0 && M.sub[m] > 0.9 * meta.packages[M.package[m]].count) level[M.package[m]] = 1;
  const areaOf = new Int32Array(mods);
  /* an area is a module at its package's area level; a module above that level (the
     `Mathlib` root itself) is its own group but not an area to colour or name */
  const isArea = new Uint8Array(mods);
  for (let m = 0; m < mods; m++) {
    let a = m;
    while (depth[a] > level[M.package[a]]) a = M.parent[a];
    areaOf[m] = a;
    isArea[m] = depth[m] === level[M.package[m]] && M.sub[m] > 0 ? 1 : 0;
  }

  const files = new Map();      /* path -> promise, so a file is fetched once */
  const fetched = [];           /* every on-demand path, in order: the tests read this */
  const get = (path, parse) => {
    if (!files.has(path)) {
      fetched.push(path);
      files.set(path, fetch(url(path)).then(gunzip).then(parse));
    }
    return files.get(path);
  };

  const step = meta.shards.step;
  const shardPath = (dir, s) => `${dir}/${String(s).padStart(3, "0")}.bin.gz`;
  /* a file of lists: offsets[i]..offsets[i+1] in targets are the list of the i-th
     declaration in the file */
  const lists = (s) => async (res) => {
    const buf = new Uint8Array(await res.arrayBuffer());
    const count = Math.min(step, n - s * step);
    const offsets = new Uint32Array(count + 1);
    let p = 0, total = 0;
    const varint = () => {
      let v = 0, mul = 1, c;
      do { c = buf[p++]; v += (c & 0x7f) * mul; mul *= 128; } while (c & 0x80);
      return v;
    };
    /* two passes: count, then fill, so the targets are one typed array */
    for (let i = 0; i < count; i++) {
      const k = varint();
      offsets[i + 1] = offsets[i] + k;
      for (let j = 0; j < k; j++) varint();
      total += k;
    }
    const targets = new Uint32Array(total);
    p = 0;
    for (let i = 0, t = 0; i < count; i++) {
      const k = varint();
      let prev = 0;
      for (let j = 0; j < k; j++) { prev += varint(); targets[t++] = prev; }
    }
    return { offsets, targets };
  };
  const listOf = async (dir, r) => {
    const s = Math.floor(r / step), i = r - s * step;
    const f = await get(shardPath(dir, s), lists(s));
    return f.targets.subarray(f.offsets[i], f.offsets[i + 1]);
  };

  let namesP = null;
  const names = () => (namesP ??= get("names.json.gz", (r) => r.json()));
  const infoShards = new Set(meta.shards.info);

  return {
    meta, n, xy, kind, weight, moduleOf, areaOf, isArea, fetched,
    packageOf: (r) => M.package[moduleOf[r]],
    /* world coordinates of a point */
    x: (r) => meta.world.x0 + (xy[2 * r] / 65535) * meta.world.span,
    y: (r) => meta.world.y0 + (xy[2 * r + 1] / 65535) * meta.world.span,
    names,
    neighbours: async (r) => {
      const [uses, usedBy] = await Promise.all([listOf("out", r), listOf("in", r)]);
      return { uses, usedBy };
    },
    info: async (r) => {
      const s = Math.floor(r / step);
      if (!infoShards.has(s)) return null;
      const all = await get(`info/${String(s).padStart(3, "0")}.json.gz`, (res) => res.json());
      return all[r - s * step] || null;
    },
  };
}

/* ---------- neighbours, grouped ----------
   A list of neighbours is read by where they are: one group per package area, the root
   project's first, then the centre's, then the rest. Inside a group the rarest come
   first. A declaration nearly everything uses
   (Eq, OfNat.ofNat) says little about this one, and one only a few use says a lot. */
export function groupNeighbours(data, list, dir) {
  const { meta, moduleOf, areaOf, weight } = data, M = meta.modules, P = meta.packages;
  const by = new Map();
  for (const r of list) {
    const a = areaOf[moduleOf[r]];
    let g = by.get(a);
    if (!g) by.set(a, (g = { area: a, package: M.package[a], items: [], cx: 0, cy: 0, dir }));
    g.items.push(r);
  }
  const rankPkg = (p) => (P[p].project ? 0 : P[p].region?.type === "disk" && P[p].region.cx === 0 && P[p].region.cy === 0 ? 1 : P[p].toolchain ? 2 : 3);
  const groups = [...by.values()];
  for (const g of groups) {
    g.items.sort((a, b) => weight[a] - weight[b] || a - b);
    for (const r of g.items) { g.cx += data.x(r); g.cy += data.y(r); }
    g.cx /= g.items.length; g.cy /= g.items.length;
    const pkg = P[g.package].toolchain ? "Lean core" : P[g.package].name;
    g.label = M.name[g.area] === pkg || M.name[g.area].toLowerCase() === pkg.toLowerCase() ? pkg : `${pkg} · ${M.name[g.area]}`;
  }
  /* within a package, the group whose rarest member is rarest comes first: that is where
     the telling edges are, as riemannZeta is among the instances RiemannHypothesis uses */
  groups.sort((a, b) => rankPkg(a.package) - rankPkg(b.package) || a.package - b.package
    || weight[a.items[0]] - weight[b.items[0]] || b.items.length - a.items.length);
  return groups;
}

/* ---------- search ----------
   An index over the names, sorted, so that a whole name is found by bisection and a
   prefix is a run. A query matches a name that starts with it, or whose last component
   does, or that contains it; in that order, shorter names first. */
export function searchIndex(names) {
  const sorted = Uint32Array.from(names.keys()).sort((a, b) => (names[a] < names[b] ? -1 : names[a] > names[b] ? 1 : 0));
  const lower = names.map((s) => s.toLowerCase());
  const lowerBound = (q) => {
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (names[sorted[mid]] < q) lo = mid + 1; else hi = mid; }
    return lo;
  };
  return {
    exact(id) {
      const k = lowerBound(id);
      return k < sorted.length && names[sorted[k]] === id ? sorted[k] : -1;
    },
    find(query, limit = 60) {
      const typed = query.trim(), q = typed.toLowerCase();
      if (!q) return [];
      const score = new Map();
      for (let r = 0; r < lower.length; r++) {
        const s = lower[r];
        const at = s.indexOf(q);
        if (at < 0) continue;
        const last = s.lastIndexOf(".") + 1;
        /* the name exactly as typed, then as typed in any case: riemannHypothesis and
           RiemannHypothesis are different declarations */
        const rank = names[r] === typed ? 0 : s === q ? 1 : at === 0 ? 2 : at === last ? 3 : 4;
        score.set(r, rank * 1e4 + Math.min(9999, s.length));
      }
      return [...score.entries()].sort((a, b) => a[1] - b[1]).slice(0, limit).map(([r]) => r);
    },
  };
}
