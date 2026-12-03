/* The atlas data: what scripts/build-atlas.mjs wrote, read the way the page needs it.

   open() reads only meta.json, points.bin.gz and lines.bin.gz, which is all the first
   frame draws.
   Everything else is fetched once, when first asked for, and kept:
     names()            every declaration id, for search, labels and the address bar
     neighbours(r)      what r uses and what uses r: one "uses" and one "used by" file
     info(r)            the export's other fields for r (plan state, metrics, doc comment)
     ranks()            the lists of meta.ranks, each with the light and the place of every star
     statement(r)       Lean's statement of r, and links to it, from its doc-gen4 page

   Declarations are numbered in layout order, so a module's own declarations are one run
   of indexes and its whole subtree is another. */

import { typeset } from "../../lib/math.js";
import { starRadius } from "./size.js";

const gunzip = async (res) => {
  if (!res.ok) throw new Error(`${res.url}: ${res.status} ${res.statusText}`);
  return new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
};

export async function open(base) {
  const root = base.endsWith("/") ? base : base + "/";
  const url = (p) => new URL(p, new URL(root, location.href)).href;
  const [meta, pointBytes, lineBytes, chainBytes] = await Promise.all([
    fetch(url("meta.json")).then((r) => {
      if (!r.ok) throw new Error(`${r.url}: ${r.status} ${r.statusText}`);
      return r.json();
    }),
    fetch(url("points.bin.gz")).then(gunzip).then((r) => r.arrayBuffer()),
    fetch(url("lines.bin.gz")).then(gunzip).then((r) => r.arrayBuffer()),
    fetch(url("chain.bin.gz")).then(gunzip).then((r) => r.arrayBuffer()),
  ]);
  if (meta.format !== 7) throw new Error(`unknown atlas format ${meta.format}`);
  const n = meta.source.stars;
  const size = new Uint32Array(pointBytes, 0, n);       /* the three metrics: term size, */
  const pull = new Uint32Array(pointBytes, 4 * n, n);   /* what it gathers, or for a definition or a library star what uses it, in the river */
  const xy = new Uint16Array(pointBytes, 8 * n, 2 * n);
  const chars = new Uint16Array(pointBytes, 12 * n, n); /* characters of source */
  const loc = new Uint16Array(pointBytes, 14 * n, n);   /* and lines of source */
  const galaxy = new Uint16Array(pointBytes, 16 * n, n);
  const kind = new Uint8Array(pointBytes, 18 * n, n);   /* 0 definition, 1 theorem, 2 axiom */
  const weight = new Uint8Array(pointBytes, 19 * n, n); /* 8·log2(1 + in-degree) */
  const cls = new Uint8Array(pointBytes, 20 * n, n);    /* 0 project, 1 direct, 2 indirect, 3 project outside the river */
  const radius = Float32Array.from(size, (v, r) => starRadius(v, chars[r], loc[r]));
  /* how far it is to the nearest brighter star, in world units */
  const spare = Float32Array.from(new Uint8Array(pointBytes, 21 * n, n), (v) => 2 ** (v / 16) - 1);
  const all = new Uint32Array(lineBytes);
  const lines = all.subarray(0, 2 * meta.source.lines);   /* pairs of star indexes */
  const current = all.subarray(2 * meta.source.lines);    /* who gathers, what, and how much flows through it */
  /* the glow of a star, 0 to 1: the order of magnitude of its pull, against the most of its kind */
  const most = [0, 0, 0, 0];
  for (let r = 0; r < n; r++) if (cls[r] === 0 && r !== meta.main) most[kind[r]] = Math.max(most[kind[r]], pull[r]);
  const glow = Float32Array.from(pull, (v, r) => (r === meta.main ? 1 : cls[r] === 0 && v && Math.log1p(v) / Math.log1p(most[kind[r]])));

  /* The light of a library star is the cube root of its use, against the most of any. Seen by itself
     it has that light. As dust it has a share of the light of its galaxy, which is the cube root of
     the use of the whole galaxy, however many stars that has and however near they stand. */
  const G = meta.galaxies, lib = new Float32Array(2 * n), level = new Float64Array(G.length);
  {
    const used = (r) => (cls[r] === 1 || cls[r] === 2 ? pull[r] : 0), sum = new Float64Array(G.length);
    let top = 1;
    for (let r = 0; r < n; r++) top = Math.max(top, used(r));
    for (let r = 0; r < n; r++) { lib[2 * r] = Math.cbrt(used(r) / top); level[galaxy[r]] += used(r); sum[galaxy[r]] += lib[2 * r] + 0.01; }
    const topArea = Math.max(1, ...level);
    level.forEach((v, g) => { level[g] = Math.cbrt(v / topArea); });
    for (let r = 0; r < n; r++) { const g = galaxy[r]; lib[2 * r + 1] = Math.min(40, (level[g] * (lib[2 * r] + 0.01) * G[g].r ** 2) / sum[g] / 17); }
  }

  const M = meta.modules, mods = M.name.length;
  /* each declaration's module, from the runs */
  const moduleOf = new Uint16Array(n);
  for (let m = 0; m < mods; m++)
    if (M.own[m]) moduleOf.fill(m, M.start[m], M.start[m] + M.own[m]);
  /* the area of a module is the module its galaxy is named after */
  const areaOf = Int32Array.from(M.area), galaxyOf = Int32Array.from(M.galaxy);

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

  /* The light of a list: by place, so that each time the place doubles the light falls by as much.
     Stars with the same value share a place. All of a short list is bright. */
  let ranksP = null;
  const ranks = () => (ranksP ??= get("ranks.bin.gz", (r) => r.arrayBuffer()).then((bytes) => {
    const all = new Uint32Array(bytes);
    let at = 0;
    const column = (count) => all.subarray(at, (at += count));
    return meta.ranks.map((l) => {
      const rows = column(l.total), values = column(l.total), others = l.pairs ? column(l.total) : null, next = l.next ? column(n) : null;
      const light = new Float32Array(n), place = new Uint32Array(n), value = new Uint32Array(n);
      const set = (r, i, p) => { place[r] = p; value[r] = values[i]; light[r] = Math.max(0.001, 1 - Math.log(p) / Math.log(Math.max(1000, l.total))); };
      let p = 1;
      for (let i = 0; i < l.total; i++) {
        if (i && values[i] !== values[i - 1]) p = i + 1;
        if (l.modules) for (let r = (l.tree ? M.subStart : M.start)[rows[i]], k = (l.tree ? M.sub : M.own)[rows[i]]; k > 0; k--) set(r++, i, p);
        else { if (!place[rows[i]]) set(rows[i], i, p); if (others && !place[others[i]]) set(others[i], i, p); }
      }
      return { ...l, rows, values, others, next, light, place, value };
    });
  }));

  /* The lines a list is about, for one of its stars, as pairs of stars. "uses" and "usedBy": to what it
     uses, or from the river declarations that use it. "holds": from each star the main theorem needs only
     through this one, to the next on its way here; with `library`, only the stars of the largest library.
     `among` names the list whose stars alone count. "rests": the longest chain below it. */
  async function linesOf(l, r) {
    if (l.dir === "rests") { const out = []; for (let a = r; l.next[a] !== a; a = l.next[a]) out.push([a, l.next[a]]); return out; }
    if (l.dir === "holds") {
      const here = new Uint8Array(n), out = [];      /* 1: below r, 2: not */
      here[r] = 1;
      for (let s = 0; s < n; s++) {
        const way = [];
        let a = s;
        while (!here[a] && l.next[a] !== a) { way.push(a); a = l.next[a]; }
        for (const b of way) here[b] = here[a] || 2;
        if (!here[a]) here[a] = 2;
        for (const b of way) if (here[b] === 1 && (!l.library || M.package[moduleOf[b]] === meta.centre)) out.push([b, l.next[b]]);
      }
      return out;
    }
    const near = l.dir ? (await listOf(l.dir === "uses" ? "out" : "in", r)) : [];
    const among = l.among && (await ranks()).find((q) => q.group === l.among[0] && q.title === l.among[1]).place;
    return [...near].filter((v) => v !== r && (!among || among[v]) && (l.dir === "usedBy" ? cls[v] === 0 : M.package[moduleOf[v]] === meta.centre)).map((v) => [r, v]);
  }

  /* Lean's statement as doc-gen4 printed it: the page of the module holds it, and the links to the
     names in it. A constructor or a field is inside the declaration it belongs to. The words are the doc
     comment, which follows the header. Nothing is made up where there is none. */
  const docs = meta.docs && new URL(meta.docs, new URL(root, location.href)).href, pages = new Map();
  async function statement(r) {
    if (!docs) return null;
    const id = (await names())[r], page = docs + M.name[moduleOf[r]].split(".").map(encodeURIComponent).join("/") + ".html";
    if (!pages.has(page)) pages.set(page, fetch(page).then(async (res) => {
      if (!res.ok) throw new Error(`${page}: ${res.status}`);
      return new DOMParser().parseFromString(await res.text(), "text/html");
    }));
    const found = { page, docs: page, source: "", html: "", part: "", words: "" }, doc = await pages.get(page).catch(() => { pages.delete(page); found.failed = true; return null; });
    const decl = doc?.getElementById(id)?.closest(".decl");
    if (!decl) return found;
    found.docs = `${page}#${encodeURIComponent(id)}`;
    found.source = decl.querySelector(".gh_link a")?.href || "";
    if (decl.id !== id) found.part = decl.id;
    const words = doc.createElement("div"), own = decl.id === id ? null : doc.getElementById(id);
    if (own) words.innerHTML = own.querySelector(".structure_field_doc, .inductive_ctor_doc")?.innerHTML || "";
    else for (let e = decl.querySelector(".decl_header")?.nextElementSibling; e && !e.matches("details, .structure_fields, .constructors"); e = e.nextElementSibling) words.append(e.cloneNode(true));
    for (const a of words.querySelectorAll("a[href]")) a.setAttribute("href", new URL(a.getAttribute("href"), page).href);
    typeset(words);
    found.words = words.innerHTML;
    const parts = [...decl.querySelectorAll(".decl_header, .structure_fields, .constructors, .equations")].map((e) => e.cloneNode(true));
    for (const e of parts) for (const a of e.querySelectorAll("[href], [id]")) {
      a.removeAttribute("id");
      const href = a.getAttribute("href");
      if (href) a.setAttribute("href", new URL(href, page).href);
    }
    found.html = parts.map((e) => (e.matches(".equations") ? "<h5>Equations</h5>" : "") + e.outerHTML).join("");
    return found;
  }

  let namesP = null;
  const names = () => (namesP ??= get("names.json.gz", (r) => r.json()));
  const infoShards = new Set(meta.shards.info);

  return {
    chain: new Uint16Array(chainBytes), meta, n, xy, kind, weight, cls, size, pull, glow, lib, level, spare, chars, loc, radius, lines, current, moduleOf, areaOf, galaxy, galaxyOf, fetched,
    packageOf: (r) => M.package[moduleOf[r]],
    /* world coordinates of a point */
    x: (r) => meta.world.x0 + (xy[2 * r] / 65535) * meta.world.span,
    y: (r) => meta.world.y0 + (xy[2 * r + 1] / 65535) * meta.world.span,
    names, ranks, linesOf, statement,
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
  const rankPkg = (p) => (P[p].project ? 0 : P[p].count === Math.max(...P.filter((q) => !q.project).map((q) => q.count)) ? 1 : P[p].toolchain ? 2 : 3);
  const groups = [...by.values()];
  for (const g of groups) {
    g.items.sort((a, b) => weight[a] - weight[b] || a - b);
    for (const r of g.items) { g.cx += data.x(r); g.cy += data.y(r); }
    g.cx /= g.items.length; g.cy /= g.items.length;
    const pkg = P[g.package].name;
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
