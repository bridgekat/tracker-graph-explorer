<!-- The atlas window: the map under everything, a search box over it, and a pane on the
     right for the selected declaration and its neighbours. -->
<script>
  import { onMount } from "svelte";
  import { fly, fade } from "svelte/transition";
  import { cubicInOut, cubicOut, linear, quadOut, sineInOut } from "svelte/easing";
  import Prose from "../Prose.svelte";
  import { open, groupNeighbours, searchIndex } from "./lib/data.js";
  import { createMap, listRadius } from "./lib/map.js";
  import { cssColor, hex, hueOf, oklch, toHex } from "./lib/colour.js";
  import { SHAPES, CENTRES, about } from "./lib/shapes.js";
  import { LOOK, HUES, ACCENTS, setLook, rampOf, accentOf } from "./lib/look.js";

  let { base } = $props();

  let map = null;

  /* ---------- the appearance: all in one panel, and remembered ---------- */
  const THEMES = { system: "System", light: "Light", dark: "Dark" }, COLOURS = { many: "Spectrum", one: "One colour" }, VIEWS = { "2d": "2D", "3d": "3D" }, TURNS = { fixed: "Fixed", free: "Manual", auto: "Manual + drift" };
  const USUAL = { view: "2d", shape: "river", centre: "goal", turn: "free", theme: "system", colours: "many", hue: 20, strength: 1, accent: 272, accentStrength: 1 };
  const CHOICES = { view: VIEWS, shape: SHAPES, centre: CENTRES, turn: TURNS, theme: THEMES, colours: COLOURS };
  /* the numbers of the look: a hue, 0 to 360, and how much colour, 0 (grey) to 1 */
  const NUMBERS = { hue: 360, strength: 1, accent: 360, accentStrength: 1 };
  /* the motion of the page: none for a reader who asks for less */
  const calmly = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1;
  const system = matchMedia("(prefers-color-scheme: dark)");
  let look = $state({ ...USUAL }), looks = $state(0), panel = $state(false);      /* looks counts the changes, for the colours the pane shows */
  {
    let saved = {};
    try { saved = JSON.parse(localStorage.appearance || "{}"); } catch { /* no storage: the usual look */ }
    /* an address such as ?view=3d&shape=sea opens with that look */
    for (const [k, v] of [...Object.entries(saved), ...new URLSearchParams(location.search)]) {
      if (CHOICES[k] && v in CHOICES[k]) look[k] = v;
      /* a hue may be named, as it was before any hue could be chosen */
      const x = NUMBERS[k] && (typeof v === "string" && v in HUES ? HUES[v] : +v);
      if (NUMBERS[k] && Number.isFinite(x)) look[k] = Math.max(0, Math.min(NUMBERS[k], x));
    }
  }
  const deep = $derived(look.view === "3d");
  /* A new theme comes in by a short cross-fade of the whole window, where the browser can do it; new colours by a blend
     of every colour of the map. soft: not at once */
  function relook(soft = false, coloursOnly = false) {
    const go = (ms = 0) => { setLook(look.theme === "system" ? system.matches : look.theme === "dark", look.colours === "one" ? [look.hue, look.strength] : null, [look.accent, look.accentStrength]); map?.relook(ms); looks++; };
    if (soft && coloursOnly) { go(calmly * 700); return; }
    if (!soft || !calmly || !document.startViewTransition) { go(); return; }
    /* a second change before the first has faded in only skips the first fade */
    const t = document.startViewTransition(() => { go(); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
    for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => {});
  }
  function choose1(change, soft = true) {
    const old = { ...look };
    Object.assign(look, change);
    try { localStorage.appearance = JSON.stringify(look); } catch { /* it holds for this visit */ }
    if (["theme", "colours", "hue", "strength", "accent", "accentStrength"].some((k) => look[k] !== old[k])) relook(soft, look.theme === old.theme);
    if (look.shape !== old.shape || look.centre !== old.centre) { stopSea(); map?.setShape(look.shape, look.centre, 1900); }
    if (look.turn !== old.turn) { map?.setTurning(look.turn !== "fixed"); map?.setDrift(look.turn === "auto"); }
    if (look.view !== old.view) { stopSea(); map?.setDeep(look.view === "3d"); }
  }
  relook();
  system.addEventListener("change", () => relook(true));
  /* The two colours one may choose, each a hue and how much colour it has, 0 (grey) to 1: the one colour of the project,
     and the accent of the buttons, links and chosen controls. Each has a few at hand, a slider over every hue, and the
     system's picker for any colour; most: the chroma of a full colour, for that picker. */
  const PICKS = [
    { label: "Colour", hue: "hue", strength: "strength", slider: "Hue", most: 0.17,
      presets: Object.fromEntries(Object.entries(HUES).map(([k, h]) => [k, [h, 1]])),
      colour: (h, c) => rampOf(h, LOOK.day, c)[1],
      /* its pale end and its deep end */
      swatch: (h, c) => { const [pale, deep] = rampOf(h, LOOK.day, c).map((x) => cssColor(oklch(...x))); return `linear-gradient(135deg, ${pale} 45%, ${deep} 55%)`; },
      slide: (h) => ({ hue: h }),
      caption: (name) => name ?? (look.strength < 0.15 ? "Grey" : `Hue ${Math.round(look.hue)}°`) },
    { label: "Accent", hue: "accent", strength: "accentStrength", slider: "Accent hue", most: 0.12, round: true,
      presets: ACCENTS,
      colour: (h, c) => accentOf(h, c, LOOK.day).text,
      swatch: (h, c) => cssColor(oklch(...accentOf(h, c, LOOK.day).text)),
      slide: (h) => ({ accent: h, accentStrength: Math.max(0.6, look.accentStrength) }),
      caption: (name) => `${name ?? `Hue ${Math.round(look.accent)}°`} · buttons, links and chosen controls` },
  ];
  const presetNow = (p) => Object.entries(p.presets).find(([, [h, c]]) => look[p.hue] === h && look[p.strength] === c)?.[0];
  const trackOf = (p) => `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, i) => cssColor(oklch(...p.colour(30 * i, look[p.strength])))).join(", ")})`;
  function pick(p, value) {
    const [h, c] = hueOf(hex(value));
    choose1({ [p.hue]: Math.round(h), [p.strength]: Math.round(100 * Math.min(1, c / p.most)) / 100 }, false);
  }
  const paint = (g) => (looks, map.galaxyColor(g)), silver = () => (looks, hex(LOOK.lib));

  /* ---------- now and then a star of the map twinkles. It is chosen at random among those seen one by one: a third of
     the time from the project, a third from Mathlib, and a third from the other libraries. ---------- */
  let twinkles = $state([]), twinkleId = 0;
  function twinkle() {
    if (!map || !data || sel >= 0 || list || document.hidden || twinkles.length >= 6) return;
    const want = Math.floor(3 * Math.random()), groupOf = (r) => { const p = data.packageOf(r); return data.meta.packages[p].project ? 0 : p === data.meta.centre ? 1 : 2; };
    for (let k = 0; k < 4000; k++) {
      const r = Math.floor(Math.random() * data.n);
      if (groupOf(r) !== want) continue;
      const at = map.shown(r);
      if (!at) continue;
      const t = { id: ++twinkleId, r, x: at[0], y: at[1], w: Math.max(16, 8 * at[2]), d: 1.8 + 1.4 * Math.random(), c: glow(paint(data.galaxy[r])) };
      twinkles = [...twinkles, t];
      setTimeout(() => { twinkles = twinkles.filter((u) => u !== t && u.id !== t.id); }, 1000 * t.d);
      return;
    }
  }
  /* the twinkle stays on its star while the view moves */
  function followTwinkles() {
    if (!twinkles.length) return;
    const next = twinkles.flatMap((t) => { const at = map.shown(t.r); return at ? [{ ...t, x: at[0], y: at[1] }] : []; });
    if (next.some((t, k) => t.x !== twinkles[k]?.x || t.y !== twinkles[k]?.y) || next.length !== twinkles.length) twinkles = next;
  }
  $effect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(twinkle, 1100);
    return () => clearInterval(t);
  });

  const PANE = 400;
  const TRAIL = 12;
  const FIRST = 8;                /* rows a group shows before it is opened further */

  let underEl, glEl, overlayEl;
  let data = $state.raw(null);
  let names = $state.raw(null), index = null;
  let status = $state("Loading the map…"), error = $state("");
  let paneOpen = $state(true);

  let sel = $state(-1), info = $state.raw(null), nb = $state.raw(null);
  let groups = $state.raw({ uses: [], usedBy: [] });
  let shown = $state({});         /* group key -> rows shown */
  let trail = $state([]);
  let hover = $state({ r: -1, x: 0, y: 0 });

  let query = $state(""), results = $state.raw([]), active = $state(0), searchEl;

  const fmt = (v) => (v || 0).toLocaleString("en-US");
  const plural = (v, one, many) => `${fmt(v)} ${v === 1 ? one : many || one + "s"}`;
  const where = (r) => {
    const m = data.moduleOf[r];
    return `${data.meta.packages[data.meta.modules.package[m]].name} · ${data.meta.modules.name[m]}`;
  };
  const KIND = ["definition", "theorem", "axiom", "declaration"];

  onMount(() => {
    open(base).then((d) => {
      map = createMap({
        under: underEl, gl: glEl, overlay: overlayEl, data: d,
        on: {
          /* a clicked star is in view already: stay, so its lines to the libraries are seen */
          select: (r) => (r < 0 ? (remember(), clear()) : select(r, { push: true, fly: false })),
          galaxy: (g) => showGalaxy(g),
          hover: (r, x, y) => { hover = { r, x, y }; },
          /* when the map was first drawn, so a test can tell what came before it */
          camera: () => { if (window.atlas && !window.atlas.firstFrame) window.atlas.firstFrame = Date.now(); followTwinkles(); },
        },
      });
      data = d;
      map.setInset(paneOpen ? PANE : 0);
      if (look.turn === "fixed") map.setTurning(false);
      if (look.turn === "auto") map.setDrift(true);
      if (look.shape !== "river") map.setShape(look.shape, look.centre);
      if (deep) map.setDeep(true, 0); else map.fit(0);
      status = "";
      window.atlas = { data, map, select, clear, showGalaxy, openList, choose: choose1, get index() { return index; } };
      /* the names wait for the first frame: the map is worth seeing before search is */
      requestAnimationFrame(() => requestAnimationFrame(loadNames));
    }).catch((e) => { error = `Could not open the atlas at ${base}. ${e.message || e}`; });
    addEventListener("popstate", fromAddress);
    addEventListener("keydown", onKey);
    return () => { removeEventListener("popstate", fromAddress); removeEventListener("keydown", onKey); };
  });

  function loadNames() {
    status = "Loading names…";
    data.names().then((list) => {
      names = list;
      index = searchIndex(list);
      map.setNames(list);
      status = "";
      data.ranks().then((l) => { lists = l; }).catch((e) => { error = `Could not load the rankings. ${e.message || e}`; });
      fromAddress();
    }).catch((e) => { error = `Could not load the declaration names. ${e.message || e}`; });
  }

  /* ---------- the address bar: #<declaration id> ---------- */
  function fromAddress() {
    if (!index) return;
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id) { if (sel >= 0) clear(false); return; }
    const r = index.exact(id);
    if (r >= 0 && r !== sel) { going = true; try { select(r, { push: false }); } finally { going = false; } }
  }
  function writeAddress(r, push) {
    if (!names) return;
    const hash = r >= 0 ? "#" + encodeURIComponent(names[r]) : "";
    if (hash === location.hash) return;
    const url = hash || location.pathname + location.search;
    if (push) history.pushState(null, "", url); else history.replaceState(null, "", url);
  }

  /* ---------- where one has been: each view of the pane, so that one can go back ---------- */
  let been = $state.raw([]), going = false, recentOpen = $state(false);
  const here = () => (sel >= 0 ? { star: sel, list } : galaxy >= 0 ? { galaxy } : list ? { list } : { sky: true });
  const same = (a, b) => a && b && a.star === b.star && a.galaxy === b.galaxy && a.list === b.list && a.sky === b.sky;
  function remember() {
    if (going || !data) return;
    const h = here();
    if (!same(h, been.at(-1))) been = [...been, h].slice(-40);
  }
  /* back: to the view before, or else to the one above: the list a star was opened from, or the whole sky */
  const backTo = $derived(been.length ? been.at(-1) : sel >= 0 && list ? { list } : { sky: true });
  const viewName = (v) => (v.sky ? "The whole sky" : v.galaxy !== undefined ? titleOf(data.meta.galaxies[v.galaxy]) : v.star !== undefined ? shortName(v.star) : v.list.title);
  function visit(v) {
    going = true;
    try {
      if (v.star !== undefined) { if (v.list !== list) openList(v.list ?? null); select(v.star, { push: true }); }
      else if (v.galaxy !== undefined) showGalaxy(v.galaxy);
      else if (v.list) openList(v.list);
      else toSky(false);
    } finally { going = false; }
  }
  function goBack() { const v = backTo; if (been.length) been = been.slice(0, -1); recentOpen = false; visit(v); }
  function toSky(keep = true) { if (keep) remember(); recentOpen = false; openList(null); clear(); map.fit(); }

  /* ---------- selection ---------- */
  let ticket = 0;
  let galaxy = $state(-1);
  function showGalaxy(g) {
    if (g !== galaxy) remember();
    openList(null);
    galaxy = g;
    map.setFocus(g);
    map.flyToGalaxy(g);
  }
  /* ---------- rankings ---------- */
  let lists = $state.raw([]), list = $state.raw(null), rows = $state(10);
  const groupsOfLists = $derived([...new Set(lists.map((l) => l.group))].map((g) => [g, lists.filter((l) => l.group === g)]));
  function openList(l) {
    if (l && l !== list) remember();
    clear();
    list = l; rows = 10;
    map.setRank(l);
    if (l) map.fit();
  }
  const shortName = (r) => (names ? names[r].slice(names[r].lastIndexOf(".") + 1) : `#${r}`);
  const rowName = (l, i) => (l.modules ? data.meta.modules.name[l.rows[i]] : l.others ? `${shortName(l.rows[i])} = ${shortName(l.others[i])}` : shortName(l.rows[i]));
  const rowColor = (l, i) => cssColor(paint(l.modules ? data.meta.modules.galaxy[l.rows[i]] : data.galaxy[l.rows[i]]));
  const openRow = (l, i) => (l.modules ? flyToModule(l.rows[i]) : select(l.rows[i], { push: true }));
  function flyToModule(m) {
    const M = data.meta.modules, half = Math.max(8, 1.5 * M.size[m]);
    map.flyToModule(m, Math.min(innerWidth - PANE, innerHeight) / (2 * half));
  }
  /* the row one points at, by pointer or keyboard: its star or module, and the lines the list is about */
  let pointing = -1;
  async function point(l, i) {
    const r = (pointing = i < 0 ? -1 : l.rows[i]), at = r < 0 ? null : l.modules ? { m: r } : { r };
    map.setPointed(at);
    if (!at || !l.dir) return;
    const lines = await data.linesOf(l, r);
    if (pointing === r && list === l && sel < 0) map.setPointed(at, lines, l.dir);
  }
  const ABOUT_LINES = { uses: "to what it uses", usedBy: "from all that use it", holds: "of all that is needed only through it", rests: "of the chain below it" };
  /* ---------- Lean's statement ---------- */
  let lean = $state.raw(null);
  /* a name in the statement is its star, if it has one, and otherwise its documentation */
  function followName(e) {
    const a = e.target.closest("a");
    if (!a) return;
    const r = index?.exact(decodeURIComponent(new URL(a.href).hash.slice(1))) ?? -1;
    e.preventDefault();
    if (r >= 0) select(r, { push: true }); else window.open(a.href, "_blank", "noopener");
  }
  const titleOf = (g) => g.title || g.name;
  const linksOf = (g, from, to) => data.meta.links.filter((l) => l[from] === g).map((l) => ({ i: l[to], count: l.count }));
  async function select(r, { push = true, fly = true } = {}) {
    if (r !== sel) remember();
    recentOpen = false;
    const mine = ++ticket;
    sel = r; galaxy = -1;
    map.setFocus(-1);
    info = null; nb = null; lean = null; shown = {};
    pointing = -1; map.setPointed(null);
    data.statement(r).then((s) => { if (mine === ticket) lean = s; });
    groups = { uses: [], usedBy: [] };
    trail = [r, ...trail.filter((t) => t !== r)].slice(0, TRAIL);
    map.setSelection(r, null);
    if (fly) map.flyToPoint(r);
    writeAddress(r, push);
    const [n2, i2] = await Promise.all([data.neighbours(r), data.info(r)]);
    if (mine !== ticket) return;
    nb = n2; info = i2;
    groups = { uses: groupNeighbours(data, n2.uses, "uses"), usedBy: groupNeighbours(data, n2.usedBy, "usedBy") };
    map.setSelection(r, n2, [...groups.uses, ...groups.usedBy]);
  }
  function clear(write = true) {
    ticket++;
    galaxy = -1;
    map?.setFocus(-1);
    sel = -1; nb = null; info = null;
    groups = { uses: [], usedBy: [] };
    map?.setSelection(-1, null);
    if (write) writeAddress(-1, true);
  }

  /* ---------- search ---------- */
  let searchTimer = 0;
  function onQuery() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      results = index ? index.find(query) : [];
      active = 0;
    }, 120);
  }
  function choose(r) {
    query = ""; results = [];
    searchEl?.blur();
    select(r, { push: true });
  }
  function onSearchKey(e) {
    if (e.key === "ArrowDown") { active = Math.min(results.length - 1, active + 1); e.preventDefault(); }
    else if (e.key === "ArrowUp") { active = Math.max(0, active - 1); e.preventDefault(); }
    else if (e.key === "Enter" && results.length) choose(results[active]);
    else if (e.key === "Escape") { query = ""; results = []; searchEl.blur(); }
  }
  function onKey(e) {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === "/") { searchEl?.focus(); e.preventDefault(); }
    else if (e.key === "Escape") { if (recentOpen) recentOpen = false; else if (panel) panel = false; else if (sel >= 0 || galaxy >= 0 || list) goBack(); }
    else if (e.key === "+" || e.key === "=") map?.zoomBy(1.6);
    else if (e.key === "-") map?.zoomBy(1 / 1.6);
    else if (e.key === "f") map?.fit();
    else if (e.key === "3") choose1({ view: deep ? "2d" : "3d" });
  }

  /* ---------- the sea rises from the libraries to the main theorem ---------- */
  /* tide: rest, rising, paused, risen or lowering. faded: how far the surface of the risen sea has faded */
  let sea = $state(1), tide = $state("rest"), faded = 0;
  /* the bar of the sea has the colours of the project: all of them, or the one from pale to deep */
  const shades = $derived((looks, data && map ? map.families.flatMap((f) => f.clouds.map(({ i }) => cssColor(paint(i)))) : ["gray", "gray"]));
  /* the words of the water: in River and Spiral it flows along the course, elsewhere it rises */
  const WATER = {
    sea: { go: "Let the sea rise", back: "Lower the sea", going: "The sea goes down…", done: "The sea has risen: the whole proof is under water." },
    river: { go: "Let the river flow", back: "Let the water go back", going: "The water goes back…", done: "The river has reached the main goal: the whole proof is under water." },
  };
  const words = $derived(WATER[look.shape === "river" || look.shape === "spiral" ? "river" : "sea"]);
  /* one motion of the water at a time: each frame step has the eased time, 0 to 1; then done */
  let motion = 0;
  function play(ms, ease, step, done) {
    cancelAnimationFrame(motion);
    const t0 = performance.now(), go = (now) => {
      const t = ms > 0 ? Math.min(1, (now - t0) / ms) : 1;
      step(ease(t));
      if (t < 1) motion = requestAnimationFrame(go); else { motion = 0; done?.(); }
    };
    motion = requestAnimationFrame(go);
  }
  const halt = () => { cancelAnimationFrame(motion); motion = 0; };
  function setSea(v) { sea = v; map?.setSea(v); }
  function surface(f) { faded = f; map?.setWater(1, 0, f); }
  function stopSea() { halt(); tide = "rest"; map?.setWater(null); setSea(1); }
  /* the sea rises through the proof at an even pace, 16 seconds for all of it, from the start or from where it was
     paused. In its last 2.4 seconds it glides to rest at the top: its speed falls as 1 - 3s² + 2s³, so the slowing
     itself starts and ends gently, and the water comes to a stop without a jolt */
  function rise() {
    const from = tide === "paused" ? sea : 0, even = 16000 * (1 - from), glide = Math.min(2400, even), ms = even + glide / 2, a = glide / ms;
    tide = "rising"; map?.setWater(null);
    const arrive = (t) => { const s = Math.max(0, (t - 1 + a) / a); return (Math.min(t, 1 - a) + a * (s - s ** 3 + s ** 4 / 2)) / (1 - a / 2); };
    play(ms, arrive, (e) => setSea(from + (1 - from) * e), risen);
  }
  function pause() { halt(); tide = "paused"; }
  /* risen, it stays up; its surface stays where it is, its waves settle, and it fades into the sky in about three
     seconds, slowly at the start and at the end */
  function risen() {
    tide = "risen"; setSea(1); surface(0);
    play(calmly * 3200, sineInOut, surface);
  }
  /* Lowered, a faded surface first comes back where it was. Then the water goes down to its rest in about three
     seconds, slowly at first and at the end, and what it had not reached yet lights up in the first part of that time. */
  function lower() {
    if (tide === "risen" && faded > 0) {
      const f = faded;
      tide = "lowering";
      play(calmly * 1400 * f, sineInOut, (e) => surface(f * (1 - e)), () => { tide = "risen"; lower(); });
      return;
    }
    const q = tide === "risen" ? 1 : sea;
    tide = "lowering";
    play(calmly * 3200, linear, (t) => { map.setWater(q, cubicInOut(t)); setSea(q + (1 - q) * quadOut(Math.min(1, t / 0.4))); }, stopSea);
  }
  /* the bar: to its end, the sea has risen; short of it, it waits there */
  function seaTo(v) {
    halt();
    if (v >= 1) { risen(); return; }
    tide = "paused"; map?.setWater(null); setSea(v);
  }
  function togglePane() {
    paneOpen = !paneOpen;
    map?.setInset(paneOpen ? PANE : 0);
  }
  const swatch = (a) => (looks, map ? cssColor(map.areaColor(a)) : "gray");
  /* what the proof says of a star: exact counts of Lean's dependencies */
  const placeOf = (r) => (data.cls[r] === 3 ? "Outside the proof: the main goal does not use it."
    : data.cls[r] !== 0 ? (data.pull[r] ? `${plural(data.pull[r], "declaration")} of the proof ${data.pull[r] === 1 ? "uses" : "use"} it directly.` : "Only other library declarations use it.") : r === data.meta.main ? `The main goal. It uses ${fmt(data.pull[r])} other project declarations.`
      : data.kind[r] === 0 ? `${plural(data.pull[r], "declaration")} of the proof ${data.pull[r] === 1 ? "uses" : "use"} it directly.`
        : `The main goal needs ${plural(data.pull[r], "other declaration")} only through it.`);
  /* the light of a star as the map draws it, for the keys: a core, its glow, no edge */
  const glow = ([r, g, b], a = 1) => `radial-gradient(circle closest-side, ${LOOK.day ? cssColor([r * 0.6, g * 0.6, b * 0.6], a) : `rgba(255,253,244,${a})`} 0 14%, `
    + `${cssColor(LOOK.day ? [r, g, b] : [(1 + r) / 2, (1 + g) / 2, (1 + b) / 2], 0.9 * a)} 21%, ${cssColor([r, g, b], 0.42 * a)} 34%, ${cssColor([r, g, b], 0.12 * a)} 62%, transparent)`;
  const libraries = $derived(data ? data.meta.packages
    .map((p, i) => ({ i, p }))
    .filter(({ p }) => p.count)
    .sort((a, b) => b.p.count - a.p.count) : []);
  const more = (key, total) => { shown[key] = Math.min(total, (shown[key] ?? FIRST) + 100); };
</script>

<div class="at-shell" style="--pane:{paneOpen ? PANE : 0}px">
  <canvas class="at-gl" bind:this={underEl}></canvas>
  <canvas class="at-gl" bind:this={glEl}></canvas>
  <div class="at-twinkles" class:day={(looks, LOOK.day)} aria-hidden="true">{#each twinkles as t (t.id)}<i data-r={t.r} style="left:{t.x}px;top:{t.y}px;--w:{t.w}px;--d:{t.d}s;background:{t.c}"></i>{/each}</div>
  <canvas class="at-overlay" bind:this={overlayEl}></canvas>

  <div class="at-top">
    <div class="at-search">
      <input bind:this={searchEl} bind:value={query} oninput={onQuery} onkeydown={onSearchKey}
        placeholder={names ? `Search ${fmt(data?.n)} declarations  ( / )` : "Search loads with the names…"}
        disabled={!names} aria-label="Search declarations" />
      {#if results.length}
        <ul class="at-results" role="listbox">
          {#each results as r, k}
            <li role="option" aria-selected={k === active}>
              <button class:active={k === active} onclick={() => choose(r)}>
                <span class="at-mono">{names[r]}</span>
                <span class="at-muted">{where(r)}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <div class="at-tools">
      <button onclick={() => map?.zoomBy(1.6)} title="Zoom in (+)">+</button>
      <button onclick={() => map?.zoomBy(1 / 1.6)} title="Zoom out (−)">−</button>
      <button onclick={() => map?.fit()} title="Fit the whole map (f)">Fit</button>
      <button class:on={panel} aria-expanded={panel} aria-controls="atLook" onclick={() => { panel = !panel; }}>Appearance</button>
      <button onclick={togglePane} title="Show or hide the pane">{paneOpen ? "Hide pane" : "Show pane"}</button>
    </div>
  </div>

  {#if panel}
    {#snippet row(label, key, names, now = look[key])}
      <div class="at-choice"><span>{label}</span><div class="at-forms" role="group" aria-label={label}>{#each Object.entries(names) as [k, name]}<button aria-pressed={now === k} class:on={now === k} onclick={() => choose1({ [key]: k })}>{name}</button>{/each}</div></div>
    {/snippet}
    {#snippet picker(p)}
      <div class="at-choice at-tall"><span>{p.label}</span><div class="at-pick">
        <div class="at-hues" role="group" aria-label={p.label}>{#each Object.entries(p.presets) as [name, [h, c]]}{@const on = presetNow(p) === name}<button class:at-acc={p.round} title={name} aria-label={name} aria-pressed={on} class:on style="background:{(looks, p.swatch(h, c))}" onclick={() => choose1({ [p.hue]: h, [p.strength]: c })}></button>{/each}</div>
        <div class="at-slide"><input type="range" min="0" max="360" step="1" value={look[p.hue]} aria-label={p.slider} style="--track:{(looks, trackOf(p))}" oninput={(e) => choose1(p.slide(+e.target.value), false)} />
          <label class="at-any" title="Any colour"><input type="color" value={(looks, toHex(oklch(...p.colour(look[p.hue], look[p.strength]))))} oninput={(e) => pick(p, e.target.value)} />Any colour</label></div>
        <em>{p.caption(presetNow(p))}</em>
      </div></div>
    {/snippet}
    <section class="at-look" id="atLook" aria-label="Appearance" transition:fly={{ y: -6, duration: 180 * calmly, easing: cubicOut }}>
      {@render row("View", "view", VIEWS)}
      {@render row("Shape", "shape", SHAPES)}
      {#if look.shape === "nut"}{@render row("In the centre", "centre", CENTRES)}{/if}
      <!-- the flat map has nothing to turn, so there "Fixed" and "Manual" are one -->
      {@render row("Movement", "turn", deep ? TURNS : { free: TURNS.free, auto: TURNS.auto }, deep || look.turn === "auto" ? look.turn : "free")}
      {@render row("Theme", "theme", THEMES)}
      {@render row("Colours", "colours", COLOURS)}
      {#each PICKS as p (p.label)}{#if p.hue !== "hue" || look.colours === "one"}{@render picker(p)}{/if}{/each}
      <div class="at-choice"><button class="at-reset" onclick={() => choose1(USUAL)}>Reset</button><small>Remembered in this browser. The key 3 switches 2D and 3D.</small></div>
    </section>
  {/if}
  <div class="at-hint">
    <div class="at-row2">
      {#if tide === "rising"}<button class="at-rise" onclick={pause}>Pause</button>
      {:else if tide === "lowering"}<button class="at-rise" disabled>{words.going}</button>
      {:else}
        {#if tide !== "risen"}<button class="at-rise" onclick={rise} title="Step through the proof in dependency order">{tide === "paused" ? "Continue" : words.go}</button>{/if}
        {#if tide !== "rest"}<button class="at-rise" onclick={lower}>{words.back}</button>{/if}
      {/if}
      <input type="range" min="0" max="1" step="0.002" value={sea} aria-label="Sea level (position in the dependency order)" title="Sea level (position in the dependency order)" style="--at:{100 * sea}%; --shades:{shades.join(",")}; --here:{shades[Math.round(sea * (shades.length - 1))]}" oninput={(e) => seaTo(+e.target.value)} />
    </div>
    <p>{about(look.shape, look.centre, deep)} {#if tide === "risen"}<b>{words.done}</b>{:else}{words.go} to step through the proof in dependency order.{/if}{!deep ? "" : look.turn === "fixed" ? " Drag to move." : " Drag to turn, Shift and drag to move."}</p>
  </div>
  {#if status || error}
    <div class="at-status" class:error>{error || status}</div>
  {/if}

  {#if hover.r >= 0 && names && hover.r !== sel}
    <div class="at-tip" style="left:{hover.x + 14}px; top:{hover.y + 12}px" in:fade={{ duration: 120 * calmly }}>
      <div class="at-mono">{names[hover.r]}</div>
      <div class="at-muted">{where(hover.r)}</div>
      {#if list?.place[hover.r]}<div>{list.title}: {fmt(list.value[hover.r])} {list.unit} · place {fmt(list.place[hover.r])}</div>{/if}
      <div>term size {fmt(data.size[hover.r])} · {plural(data.chars[hover.r], "character")} · {plural(data.loc[hover.r], "line")}</div>
    </div>
  {/if}

  {#snippet navigation()}
    <nav class="at-nav" aria-label="Back">
      <button class="at-navback" onclick={goBack} title="Back (Esc)"><span aria-hidden="true">‹</span> {viewName(backTo)}</button>
      {#if sel >= 0 && trail.length > 1}<button class="at-navbtn" aria-expanded={recentOpen} onclick={() => { recentOpen = !recentOpen; }}>Recent</button>{/if}
      {#if !backTo.sky}<button class="at-navbtn" onclick={() => toSky()} title="Back to the whole sky">Whole sky</button>{/if}
      {#if recentOpen}
        <ul class="at-recent" aria-label="Recently visited" transition:fly={{ y: -4, duration: 160 * calmly, easing: cubicOut }}>
          {#each trail.slice(1) as t}
            <li><button onclick={() => select(t, { push: true })} title={names?.[t]}><span class="at-dot" style="background:{cssColor(paint(data.galaxy[t]))}"></span><span class="at-mono">{shortName(t)}</span><span class="at-muted">{titleOf(data.meta.galaxies[data.galaxy[t]])}</span></button></li>
          {/each}
        </ul>
      {/if}
    </nav>
  {/snippet}
  {#if paneOpen}
    <aside class="at-pane" id="atPane" transition:fly={{ x: 48, duration: 280 * calmly, easing: cubicOut }}>
      {#key `${sel}|${galaxy}|${list?.title}`}<div class="at-view" in:fly={{ y: 8, duration: 240 * calmly, easing: cubicOut }}>
      {#if !data}
        <p class="at-muted">Loading…</p>
      {:else if galaxy >= 0}
        {@const g = data.meta.galaxies[galaxy]}
        {@render navigation()}
        <h2><span class="at-dot" style="background:{cssColor(paint(galaxy))}"></span> {titleOf(g)}</h2>
        <p class="at-muted">Galaxy <span class="at-mono">{g.name}</span> · {plural(g.count, "declaration")}</p>
        <h4>{g.project ? "Most important declarations" : "Largest stars"}</h4>
        <ul class="at-legend">
          {#each g.brightest as r}
            <li><button onclick={() => select(r, { push: true })}>
              <span class="at-mono at-clip">{names ? names[r] : r}</span>
              <span class="at-count">{g.project ? fmt(data.pull[r]) : `term size ${fmt(data.size[r])}`}</span>
            </button></li>
          {/each}
        </ul>
        {#if g.tools?.length}
          <h4>Main theorems used from {data.meta.packages[data.meta.centre].name}</h4>
          <ul class="at-legend">
            {#each g.tools as [r, v]}
              <li><button onclick={() => select(r, { push: true })}><span class="at-mono at-clip">{names ? shortName(r) : r}</span><span class="at-count">{fmt(v)}</span></button></li>
            {/each}
          </ul>
          <p class="at-muted">Theorems it uses directly. The number is how many more declarations of the library the main goal needs only through that one.</p>
        {/if}
        {#each [["uses", "Depends on", linksOf(galaxy, "a", "b")], ["usedBy", "Is used by", linksOf(galaxy, "b", "a")]] as [dir, label, list]}
          {#if list.length}
            <h4 class={dir}>{label}</h4>
            <ul class="at-legend">
              {#each list.slice(0, 10) as l}
                <li><button onclick={() => showGalaxy(l.i)}>
                  <span class="at-dot" style="background:{cssColor(paint(l.i))}"></span>
                  <span>{titleOf(data.meta.galaxies[l.i])}</span>
                  <span class="at-count">{plural(l.count, "line")}</span>
                </button></li>
              {/each}
            </ul>
          {/if}
        {/each}
        {#if g.about.length}
          <h4>What its modules are about</h4>
          <ul class="at-about">{#each g.about as t}<li><Prose text={t} /></li>{/each}</ul>
        {/if}
      {:else if sel < 0 && list}
        {@render navigation()}
        <h2>{list.title}</h2>
        <p class="at-muted">{list.about}</p>
        <p class="at-muted">On the map, <b>light</b> is the place in this list. <b>Size</b> is the number{list.modules ? " of the module" : ""}. The first ten carry their place. {list.others ? "A line joins the two of a pair." : list.dir ? `Point at a row to see the lines ${ABOUT_LINES[list.dir]}.` : `Point at a row to see where its ${list.modules ? "module" : "star"} is.`}</p>
        <div class="at-sizes">
          {#each [1, 0.3, 0.05] as part}
            {@const v = Math.max(1, Math.round(list.values[0] * part))}
            {@const px = 2 * listRadius(v, list.values[0])}
            <span><i style="width:{px}px;height:{px}px"></i>{fmt(v)}</span>
          {/each}
          <span class="at-muted">{list.unit}</span>
        </div>
        <ol class="at-rank">
          {#each { length: Math.min(rows, list.total) } as _, i}
            <li><button onclick={() => openRow(list, i)} onpointerenter={() => point(list, i)} onpointerleave={() => point(list, -1)} onfocus={() => point(list, i)} onblur={() => point(list, -1)} title={list.modules ? "" : names[list.rows[i]]}>
              <span class="n">{list.modules ? i + 1 : list.place[list.rows[i]]}</span>
              <span class="at-mono at-clip">{rowName(list, i)}</span>
              <span class="at-count">{fmt(list.values[i])}</span>
              <i style="width:{100 * list.values[i] / list.values[0]}%; background:{rowColor(list, i)}"></i>
            </button></li>
          {/each}
        </ol>
        {#if list.total > 10}
          <button class="at-more at-back" onclick={() => { rows = rows === 10 ? 50 : 10; }}>{rows === 10 ? `Show ${Math.min(50, list.total) - 10} more` : "Show the first ten"}</button>
        {/if}
        <p class="at-muted">{fmt(list.total)} {list.modules ? "modules" : list.others ? "pairs" : "declarations"} in all. Use these lists as hints. A long or large proof can still be a good proof.</p>
      {:else if sel < 0}
        <h2>{data.meta.packages.find((p) => p.project)?.name ?? "Workspace"} atlas</h2>
        <p class="at-muted">
          Every star (declaration) belongs to a galaxy (module group). The proof is everything in the project
          that the main goal uses. Lean's own dependencies decide its order, colours and light (importance)
          in every shape. Now and then a star, chosen at random, twinkles. Click a galaxy to see what
          it holds, or a star to see what it uses and what uses it.
        </p>
        <h4>Colours of the project</h4>
        {#each (looks, map.families) as f}
          <details class="at-family" onpointerenter={() => map.setDim(new Set(f.clouds.map((c) => c.i)))} onpointerleave={() => map.setDim(null)}>
            <summary><span>{f.name}</span><span class="at-ramp" aria-hidden="true">{#each f.clouds as { i }}<i style="background:{cssColor(paint(i))}"></i>{/each}</span><span class="at-count">{plural(f.clouds.length, "galaxy", "galaxies")}</span></summary>
            <ul class="at-legend">
              {#each f.clouds as { i }}
                <li><button onclick={() => showGalaxy(i)}>
                  <span class="at-dot" style="background:{cssColor(paint(i))}"></span>
                  <span>{titleOf(data.meta.galaxies[i])}</span>
                  <span class="at-count">{fmt(data.meta.galaxies[i].count)}</span>
                </button></li>
              {/each}
            </ul>
          </details>
        {/each}
        <p class="at-muted">The top-level module in Lean gives the family of colours. Inside a family the shades follow the proof.</p>
        <h4>Main goal</h4>
        <ul class="at-legend">
          {#each data.meta.finals as r, k}
            <li><button onclick={() => select(r, { push: true })}>
              <span class="at-light" style="background:{glow(paint(data.galaxy[data.meta.main]), k ? 0.5 : 1)}"></span>
              <span class="at-mono at-clip">{names ? names[r] : r}</span>
            </button></li>
          {/each}
        </ul>
        <p class="at-muted" id="atProved">
          {#if data.meta.unproved.length}
            <span class="at-warn">▲</span> {plural(data.meta.unproved.length, "project declaration")} {data.meta.unproved.length === 1 ? "is" : "are"} not fully proved: they depend on <span class="at-mono">sorry</span> or on an axiom outside Lean's standard three. Each has a red triangle.
          {:else}
            All {fmt(data.meta.counts.project)} project declarations are fully proved. A red triangle would mark any exception.
          {/if}
        </p>
        {#if lists.length}<h3 class="at-rankings">Rankings</h3>{/if}
        {#each groupsOfLists as [group, of]}
          <details class="at-fold" open={group.startsWith("The proof: importance") || group.endsWith("most used")}>
            <summary><h4>{group}</h4><span class="at-count">{of.length}</span></summary>
            <ul class="at-legend at-lists">
              {#each of as l}
                <li><button onclick={() => openList(l)}><span>{l.title}</span><span class="at-count">{fmt(l.values[0])}</span></button></li>
              {/each}
            </ul>
          </details>
        {/each}
        {#if lists.length}
          <p class="at-muted">
            Each number is the highest of its list. Open a list, and the light of every star shows its place in it.
            {#if data.meta.measured}{data.meta.withUnusedHyps ? `${plural(data.meta.withUnusedHyps, "theorem")} of the project ${data.meta.withUnusedHyps === 1 ? "has" : "have"} a hypothesis that the proof does not use.` : "Every hypothesis in the project's theorems is used, except those whose names begin with an underscore, which marks them as unused."}{/if}
          </p>
        {/if}
        <h4>Kinds of star</h4>
        <ul class="at-key">
          <li><span class="at-light" style="background:{glow(paint(data.galaxy[data.meta.main]))}"></span><span>Theorem or lemma, in the colour of its galaxy</span></li>
          <li><span class="at-ring"></span><span>Definition, structure or class: {(looks, LOOK.day) ? "grey" : "white"}, with a thin circle from near by</span></li>
          <li><span class="at-light" style="background:{glow(paint(data.galaxy[data.meta.main]), 0.3)}"></span><span>Project declaration outside the proof</span><span class="at-count">{fmt(data.meta.counts.aside)}</span></li>
          <li><span class="at-light" style="background:{glow(silver(), 0.8)}"></span><span>Library declaration the project uses directly, {(looks, LOOK.day) ? "darker" : "brighter"} the more it does</span><span class="at-count">{fmt(data.meta.counts.direct)}</span></li>
          <li><span class="at-light" style="background:{glow(silver(), 0.3)}"></span><span>Library declaration used only by libraries</span><span class="at-count">{fmt(data.meta.counts.indirect)}</span></li>
          <li><span class="at-star"></span><span>Unused (hidden)</span><span class="at-count">{fmt(data.meta.counts.unused)}</span></li>
        </ul>
        <p class="at-muted">
          The brighter a star, the more depends on it. For a result this is how many declarations the main
          goal needs only through it. For a definition it is how many use it directly. The light of a
          library star is the cube root of how many declarations of the proof use it directly, and from afar
          the light of a library's area is the cube root of all uses of the area. The bright
          lines (the dominator tree) join each star to the next one that all its contribution flows through.
          From far away only the brightest have room to be seen one by one, and the rest form a faint haze in
          their galaxy.
        </p>
        <h4>Size of a star</h4>
        <div class="at-scale">
          {#each data.meta.scale as s}
            {@const px = 9 * s.radius}
            <div><span class="at-glow" style="width:{px}px;height:{px}px;margin:{-px / 4}px;background:{glow(silver())}"></span>
              <span class="at-muted">{fmt(s.size)}</span></div>
          {/each}
        </div>
        <p class="at-muted">
          The numbers are compiled term sizes. A star's area is proportional to
          size<sup>0.6</sup> × characters<sup>0.3</sup> × lines<sup>0.1</sup>, at every zoom. Term size is the
          length of the compiled proof term. Point at a star to read its three numbers.
        </p>
        <h4>Libraries used</h4>
        <ul class="at-legend">
          {#each libraries as { i, p }}
            <li>
              <button onclick={() => map.flyToRegion(i)}>
                <span>{p.name}{p.project ? " (this project)" : ""}</span>
                <span class="at-count">{fmt(p.count)}</span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        {@render navigation()}
        <h3 class="at-mono at-name">{names ? names[sel] : `#${sel}`}</h3>
        <p class="at-muted">{KIND[data.kind[sel]]} in {where(sel)}</p>
        <p class="at-in"><button class="at-galaxy" onclick={() => showGalaxy(data.galaxy[sel])} title="Show its galaxy"><span class="at-dot" style="background:{cssColor(paint(data.galaxy[sel]))}"></span>{titleOf(data.meta.galaxies[data.galaxy[sel]])}</button></p>
        {#if lean}
          <p class="at-links">
            <a href={lean.docs} target="_blank" rel="noopener">Documentation</a>
            {#if lean.source}<a href={lean.source} target="_blank" rel="noopener">GitHub</a>{/if}
          </p>
          {#if lean.html}
            {#if lean.part}<p class="at-muted">Part of <span class="at-mono">{lean.part}</span>:</p>{/if}
            <h4>Natural language</h4>
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="at-words" onclick={followName}>{#if lean.words}{@html lean.words}{:else}<span class="at-muted">The official documentation has no text for this declaration.</span>{/if}</div>
            <h4>Lean declaration</h4>
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="at-lean at-mono" onclick={followName}>{@html lean.html}</div>
          {:else}
            <p class="at-muted">{lean.failed ? "Its documentation page could not be read." : "Lean makes this declaration by itself, and its documentation page does not show it."}</p>
          {/if}
        {:else if data.meta.docs}
          <p class="at-links at-muted">Loading its statement…</p>
          <div class="at-lean"></div>
        {/if}
        {#if placeOf(sel)}<p class="at-muted">{placeOf(sel)}</p>{/if}
        {#if info}
          <p class="at-muted">
            {#if info.state && info.state !== "proved"}<span class="at-warn">▲</span>{/if}
            {[info.state, info.lines !== undefined && plural(info.lines, "line"), info.size !== undefined && `term size ${fmt(info.size)}`].filter(Boolean).join(" · ")}
          </p>
          <ul class="at-measures">
            {#each lists.filter((l) => l.place[sel]) as l}
              <li><button class:on={l === list} onclick={() => openList(l)} title={l.about}>
                <span>{l.title}</span>
                <span class="at-count">{fmt(l.value[sel])} · {fmt(l.place[sel])} of {fmt(l.total)}</span>
                <i style="width:{100 * l.value[sel] / l.values[0]}%; background:{cssColor(paint(data.galaxy[sel]))}"></i>
              </button></li>
            {/each}
          </ul>
        {/if}

        {#if !nb}
          <p class="at-muted">Loading its edges…</p>
        {:else}
          {#each [["uses", "Uses", nb.uses.length], ["usedBy", "Used by", nb.usedBy.length]] as [dir, title, total]}
            <h4 class="at-dir {dir}">{title} {plural(total, "declaration")}</h4>
            {#if !total}
              <p class="at-muted">None.</p>
            {/if}
            {#each groups[dir] as g (g.area)}
              {@const key = dir + g.area}
              {@const limit = shown[key] ?? (groups[dir].length <= 3 ? 40 : FIRST)}
              <div class="at-group">
                <div class="at-ghead">
                  <span class="at-dot" style="background:{swatch(g.area)}"></span>
                  <span>{g.label}</span>
                  <span class="at-count">{fmt(g.items.length)}</span>
                </div>
                <ul>
                  {#each g.items.slice(0, limit) as r}
                    <li><button class="at-row at-mono" onclick={() => select(r, { push: true })}>{names ? names[r] : r}</button></li>
                  {/each}
                </ul>
                {#if g.items.length > limit}
                  <button class="at-more" onclick={() => more(key, g.items.length)}>
                    Show {fmt(Math.min(100, g.items.length - limit))} more of {fmt(g.items.length - limit)}
                  </button>
                {/if}
              </div>
            {/each}
          {/each}
        {/if}
      {/if}
      </div>{/key}
    </aside>
  {/if}
</div>
