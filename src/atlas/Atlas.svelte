<!-- The atlas window: the map under everything, a search box over it, and a pane on the
     right for the selected declaration and its neighbours. -->
<script>
  import { onMount } from "svelte";
  import Prose from "../Prose.svelte";
  import { open, groupNeighbours, searchIndex } from "./lib/data.js";
  import { createMap, cssColor, listRadius, oklch } from "./lib/map.js";
  import { SHAPES, CENTRES, about } from "./lib/shapes.js";
  import { LOOK, HUES, setLook, hex, rampOf } from "./lib/look.js";

  let { base } = $props();

  let map = null;

  /* ---------- the appearance: all in one panel, and remembered ---------- */
  const THEMES = { system: "System", light: "Light", dark: "Dark" }, COLOURS = { many: "Spectrum", one: "One colour" }, VIEWS = { "2d": "2D", "3d": "3D" }, TURNS = { fixed: "Fixed", free: "Manual", auto: "Manual + drift" };
  const USUAL = { view: "2d", shape: "river", centre: "goal", turn: "free", theme: "system", colours: "many", hue: "Red" };
  const CHOICES = { view: VIEWS, shape: SHAPES, centre: CENTRES, turn: TURNS, theme: THEMES, colours: COLOURS, hue: HUES };
  const system = matchMedia("(prefers-color-scheme: dark)");
  let look = $state({ ...USUAL }), looks = $state(0), panel = $state(false);      /* looks counts the changes, for the colours the pane shows */
  {
    let saved = {};
    try { saved = JSON.parse(localStorage.appearance || "{}"); } catch { /* no storage: the usual look */ }
    /* an address such as ?view=3d&shape=sea opens with that look */
    for (const [k, v] of [...Object.entries(saved), ...new URLSearchParams(location.search)]) if (CHOICES[k] && v in CHOICES[k]) look[k] = v;
  }
  const deep = $derived(look.view === "3d");
  function relook() { setLook(look.theme === "system" ? system.matches : look.theme === "dark", look.colours === "one" ? look.hue : null); map?.relook(); looks++; }
  function choose1(change) {
    const old = { ...look };
    Object.assign(look, change);
    try { localStorage.appearance = JSON.stringify(look); } catch { /* it holds for this visit */ }
    if (["theme", "colours", "hue"].some((k) => look[k] !== old[k])) relook();
    if (look.shape !== old.shape || look.centre !== old.centre) { stopSea(); map?.setShape(look.shape, look.centre, 1900); }
    if (look.turn !== old.turn) { map?.setTurning(look.turn !== "fixed"); map?.setDrift(look.turn === "auto"); }
    if (look.view !== old.view) { stopSea(); map?.setDeep(look.view === "3d"); }
  }
  relook();
  system.addEventListener("change", relook);
  /* each single colour as the chosen theme shows it: its pale end and its deep end */
  const swatches = $derived((looks, Object.fromEntries(Object.keys(HUES).map((k) => [k, rampOf(k, LOOK.day).map((c) => cssColor(oklch(...c)))]))));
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
          select: (r) => (r < 0 ? clear() : select(r, { push: true, fly: false })),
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
      window.atlas = { data, map, select, clear, showGalaxy, openList };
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
    if (r >= 0 && r !== sel) select(r, { push: false });
  }
  function writeAddress(r, push) {
    if (!names) return;
    const hash = r >= 0 ? "#" + encodeURIComponent(names[r]) : "";
    if (hash === location.hash) return;
    const url = hash || location.pathname + location.search;
    if (push) history.pushState(null, "", url); else history.replaceState(null, "", url);
  }

  /* ---------- selection ---------- */
  let ticket = 0;
  let galaxy = $state(-1);
  function showGalaxy(g) {
    openList(null);
    galaxy = g;
    map.setFocus(g);
    map.flyToGalaxy(g);
  }
  /* ---------- rankings ---------- */
  let lists = $state.raw([]), list = $state.raw(null), rows = $state(10);
  const groupsOfLists = $derived([...new Set(lists.map((l) => l.group))].map((g) => [g, lists.filter((l) => l.group === g)]));
  function openList(l) {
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
    else if (e.key === "Escape") { if (panel) panel = false; else if (sel < 0 && list) openList(null); else clear(); }
    else if (e.key === "+" || e.key === "=") map?.zoomBy(1.6);
    else if (e.key === "-") map?.zoomBy(1 / 1.6);
    else if (e.key === "f") map?.fit();
    else if (e.key === "3") choose1({ view: deep ? "2d" : "3d" });
  }

  /* ---------- the sea rises from the libraries to the main theorem ---------- */
  let sea = $state(1), rising = $state(0);
  /* the bar of the sea has the colours of the project: all of them, or the one from pale to deep */
  const shades = $derived((looks, data && map ? map.families.flatMap((f) => f.clouds.map(({ i }) => cssColor(paint(i)))) : ["gray", "gray"]));
  function setSea(v) { sea = v; map?.setSea(v); }
  function stopSea() { cancelAnimationFrame(rising); rising = 0; setSea(1); }
  function rise() {
    if (rising) { stopSea(); return; }
    const t0 = performance.now();
    const go = (now) => {
      const q = Math.min(1, (now - t0) / 16000);
      setSea(q); rising = q < 1 ? requestAnimationFrame(go) : 0;
    };
    rising = requestAnimationFrame(go);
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
    <section class="at-look" id="atLook" aria-label="Appearance">
      {@render row("View", "view", VIEWS)}
      {@render row("Shape", "shape", SHAPES)}
      {#if look.shape === "nut"}{@render row("In the centre", "centre", CENTRES)}{/if}
      <!-- the flat map has nothing to turn, so there "Fixed" and "Manual" are one -->
      {@render row("Movement", "turn", deep ? TURNS : { free: TURNS.free, auto: TURNS.auto }, deep || look.turn === "auto" ? look.turn : "free")}
      {@render row("Theme", "theme", THEMES)}
      {@render row("Colours", "colours", COLOURS)}
      {#if look.colours === "one"}
        <div class="at-choice"><span>Colour</span><div class="at-hues" role="group" aria-label="Colour">{#each Object.keys(HUES) as name}<button title={name} aria-label={name} aria-pressed={look.hue === name} class:on={look.hue === name} style="background:linear-gradient(135deg, {swatches[name][0]} 45%, {swatches[name][1]} 55%)" onclick={() => choose1({ hue: name })}></button>{/each}<em>{look.hue}</em></div></div>
      {/if}
      <div class="at-choice"><button class="at-reset" onclick={() => choose1(USUAL)}>Reset</button><small>Remembered in this browser. The key 3 switches 2D and 3D.</small></div>
    </section>
  {/if}
  <div class="at-hint">
    <div class="at-row2">
      <button class="at-rise" onclick={rise} title="Step through the proof in dependency order">{rising ? "Stop the sea" : "Let the sea rise"}</button>
      <input type="range" min="0" max="1" step="0.002" value={sea} aria-label="Sea level (position in the dependency order)" title="Sea level (position in the dependency order)" style="--at:{100 * sea}%; --shades:{shades.join(",")}; --here:{shades[Math.round(sea * (shades.length - 1))]}" oninput={(e) => { cancelAnimationFrame(rising); rising = 0; setSea(+e.target.value); }} />
    </div>
    <p>{about(look.shape, look.centre, deep)} Let the sea rise to step through the proof in dependency order.{!deep ? "" : look.turn === "fixed" ? " Drag to move." : " Drag to turn, Shift and drag to move."}</p>
  </div>
  {#if status || error}
    <div class="at-status" class:error>{error || status}</div>
  {/if}

  {#if hover.r >= 0 && names && hover.r !== sel}
    <div class="at-tip" style="left:{hover.x + 14}px; top:{hover.y + 12}px">
      <div class="at-mono">{names[hover.r]}</div>
      <div class="at-muted">{where(hover.r)}</div>
      {#if list?.place[hover.r]}<div>{list.title}: {fmt(list.value[hover.r])} {list.unit} · place {fmt(list.place[hover.r])}</div>{/if}
      <div>term size {fmt(data.size[hover.r])} · {plural(data.chars[hover.r], "character")} · {plural(data.loc[hover.r], "line")}</div>
    </div>
  {/if}

  {#if paneOpen}
    <aside class="at-pane" id="atPane">
      {#if !data}
        <p class="at-muted">Loading…</p>
      {:else if galaxy >= 0}
        {@const g = data.meta.galaxies[galaxy]}
        <button class="at-more at-back" onclick={() => { clear(); map.fit(); }}>← The whole sky</button>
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
        <button class="at-more at-back" onclick={() => { openList(null); }}>← All rankings</button>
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
        {#if trail.length > 1}
          <div class="at-trail" aria-label="Recently visited">
            {#each trail.slice(1) as t}
              <button class="at-chip at-mono" onclick={() => select(t, { push: true })} title={names?.[t]}>
                {names ? names[t].slice(names[t].lastIndexOf(".") + 1) : t}
              </button>
            {/each}
          </div>
        {/if}
        {#if list}<button class="at-more at-back" onclick={() => clear()}>← {list.title}</button>{/if}
        <h3 class="at-mono at-name">{names ? names[sel] : `#${sel}`}</h3>
        <p class="at-muted">{KIND[data.kind[sel]]} in {where(sel)}</p>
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
    </aside>
  {/if}
</div>
