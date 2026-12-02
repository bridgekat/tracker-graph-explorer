<!-- The atlas window: the map under everything, a search box over it, and a pane on the
     right for the selected declaration and its neighbours. -->
<script>
  import { onMount } from "svelte";
  import Prose from "../Prose.svelte";
  import { open, groupNeighbours, searchIndex } from "./lib/data.js";
  import { PARTS, oklch, createMap, cssColor } from "./lib/map.js";

  let { base } = $props();

  const PANE = 400;
  const TRAIL = 12;
  const FIRST = 8;                /* rows a group shows before it is opened further */

  let underEl, glEl, overlayEl;
  let data = $state.raw(null), map = null;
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
      data = d;
      map = createMap({
        under: underEl, gl: glEl, overlay: overlayEl, data,
        on: {
          /* a clicked star is in view already: stay, so its lines to the libraries are seen */
          select: (r) => (r < 0 ? clear() : select(r, { push: true, fly: false })),
          galaxy: (g) => showGalaxy(g),
          hover: (r, x, y) => { hover = { r, x, y }; },
          /* when the map was first drawn, so a test can tell what came before it */
          camera: () => { if (window.atlas && !window.atlas.firstFrame) window.atlas.firstFrame = Date.now(); },
        },
      });
      map.setInset(paneOpen ? PANE : 0);
      map.fit(0);
      status = "";
      window.atlas = { data, map, select, clear, showGalaxy };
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
    clear();
    galaxy = g;
    map.setFocus(g);
    map.flyToGalaxy(g);
  }
  const titleOf = (g) => g.title || g.name;
  /* the project's galaxies along the river, from the springs to the mouth */
  const river = $derived(data ? data.meta.parts.map((p) => ({ ...p, galaxies: p.galaxies.map((i) => ({ i, g: data.meta.galaxies[i] })) })) : []);
  const linksOf = (g, from, to) => data.meta.links.filter((l) => l[from] === g).map((l) => ({ i: l[to], count: l.count }));
  async function select(r, { push = true, fly = true } = {}) {
    const mine = ++ticket;
    sel = r; galaxy = -1;
    map.setFocus(-1);
    info = null; nb = null; shown = {};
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
    else if (e.key === "Escape") clear();
    else if (e.key === "+" || e.key === "=") map?.zoomBy(1.6);
    else if (e.key === "-") map?.zoomBy(1 / 1.6);
    else if (e.key === "f") map?.fit();
  }

  function togglePane() {
    paneOpen = !paneOpen;
    map?.setInset(paneOpen ? PANE : 0);
  }
  const swatch = (a) => (map ? cssColor(map.areaColor(a)) : "gray");
  const WHITE = oklch(0.8, 0.02, 260);
  /* what the river says of a star: exact counts of Lean's dependencies */
  const placeOf = (r) => (data.cls[r] === 3 ? "Outside the river: the main theorem does not use it."
    : data.cls[r] !== 0 ? "" : r === data.meta.main ? `The main theorem. It uses ${fmt(data.pull[r])} other project declarations.`
      : data.kind[r] === 0 ? `${plural(data.pull[r], "declaration")} of the river ${data.pull[r] === 1 ? "uses" : "use"} it directly.`
        : `The main theorem needs ${plural(data.pull[r], "other declaration")} only through it.`);
  /* the light of a star as the map draws it, for the keys: a core, its glow, no edge */
  const glow = ([r, g, b], a = 1) => `radial-gradient(circle closest-side, rgba(255,253,244,${a}) 0 14%, `
    + `${cssColor([(1 + r) / 2, (1 + g) / 2, (1 + b) / 2], 0.9 * a)} 21%, ${cssColor([r, g, b], 0.42 * a)} 34%, ${cssColor([r, g, b], 0.12 * a)} 62%, transparent)`;
  const libraries = $derived(data ? data.meta.packages
    .map((p, i) => ({ i, p }))
    .filter(({ p }) => p.count)
    .sort((a, b) => b.p.count - a.p.count) : []);
  const more = (key, total) => { shown[key] = Math.min(total, (shown[key] ?? FIRST) + 100); };
</script>

<div class="at-shell" style="--pane:{paneOpen ? PANE : 0}px">
  <canvas class="at-gl" bind:this={underEl}></canvas>
  <canvas class="at-gl" bind:this={glEl}></canvas>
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
      <button onclick={togglePane} title="Show or hide the pane">{paneOpen ? "Hide pane" : "Show pane"}</button>
    </div>
  </div>

  {#if status || error}
    <div class="at-status" class:error>{error || status}</div>
  {/if}

  {#if hover.r >= 0 && names && hover.r !== sel}
    <div class="at-tip" style="left:{hover.x + 14}px; top:{hover.y + 12}px">
      <div class="at-mono">{names[hover.r]}</div>
      <div class="at-muted">{where(hover.r)}</div>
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
        <h2><span class="at-dot" style="background:{cssColor(map.galaxyColor(galaxy))}"></span> {titleOf(g)}</h2>
        <p class="at-muted">Galaxy <span class="at-mono">{g.name}</span> · {plural(g.count, "declaration")}</p>
        <h4>{g.project ? "Stars that gather most" : "Largest stars"}</h4>
        <ul class="at-legend">
          {#each g.brightest as r}
            <li><button onclick={() => select(r, { push: true })}>
              <span class="at-mono at-clip">{names ? names[r] : r}</span>
              <span class="at-count">{g.project ? fmt(data.pull[r]) : `term size ${fmt(data.size[r])}`}</span>
            </button></li>
          {/each}
        </ul>
        {#each [["uses", "Rests on", linksOf(galaxy, "a", "b")], ["usedBy", "Is used by", linksOf(galaxy, "b", "a")]] as [dir, label, list]}
          {#if list.length}
            <h4 class={dir}>{label}</h4>
            <ul class="at-legend">
              {#each list.slice(0, 10) as l}
                <li><button onclick={() => showGalaxy(l.i)}>
                  <span class="at-dot" style="background:{cssColor(map.galaxyColor(l.i))}"></span>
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
      {:else if sel < 0}
        <h2>{data.meta.packages.find((p) => p.project)?.name ?? "Workspace"} atlas</h2>
        <p class="at-muted">
          Every star is one declaration. The river is everything in the project that the main theorem
          uses. It flows from the basic definitions, on the left, to the main theorem. Lean's own
          dependencies decide the river, its order, its colours and its light. Click a galaxy to see what
          it holds, or a star to see what it uses and what uses it.
        </p>
        <h4>Main theorem</h4>
        <ul class="at-legend">
          {#each data.meta.finals as r, k}
            <li><button onclick={() => select(r, { push: true })}>
              <span class="at-light" style="background:{glow(oklch(...PARTS[data.meta.parts.length - 1]), k ? 0.5 : 1)}"></span>
              <span class="at-mono at-clip">{names ? names[r] : r}</span>
            </button></li>
          {/each}
        </ul>
        <p class="at-muted" id="atProved">
          {#if data.meta.unproved.length}
            <span class="at-warn">▲</span> {plural(data.meta.unproved.length, "project declaration")} {data.meta.unproved.length === 1 ? "is" : "are"} not fully proved: they depend on <span class="at-mono">sorry</span> or on an axiom outside Lean's standard three. Each has a red triangle.
          {:else}
            All {fmt(data.meta.counts.project)} project declarations are fully proved. One that is not would have a red triangle.
          {/if}
        </p>
        <h4>Kinds of star</h4>
        <ul class="at-key">
          <li><span class="at-light" style="background:{glow(oklch(...PARTS[3]))}"></span><span>Theorem or lemma, in the colour of its part</span></li>
          <li><span class="at-ring"></span><span>Definition, structure or class: white, with a thin circle from near by</span></li>
          <li><span class="at-light" style="background:{glow(oklch(...PARTS[3]), 0.3)}"></span><span>Project declaration outside the river</span><span class="at-count">{fmt(data.meta.counts.aside)}</span></li>
          <li><span class="at-light" style="background:{glow(WHITE, 0.8)}"></span><span>Library declaration the project uses directly</span><span class="at-count">{fmt(data.meta.counts.direct)}</span></li>
          <li><span class="at-light" style="background:{glow(WHITE, 0.3)}"></span><span>Library declaration used only by libraries</span><span class="at-count">{fmt(data.meta.counts.indirect)}</span></li>
          <li><span class="at-star"></span><span>Not used, not drawn</span><span class="at-count">{fmt(data.meta.counts.unused)}</span></li>
        </ul>
        <p class="at-muted">
          The brighter a star, the more rests on it. For a result this is how many declarations the main
          theorem needs only through it. For a definition it is how many use it directly. The bright
          current joins each star to the next one that all its contribution flows through. From far away
          only the brightest have room to be seen one by one, and the rest are the dust of their galaxy.
        </p>
        <h4>The river, from the springs to the mouth</h4>
        {#each river as p, k}
          <p class="at-part"><span class="at-dot" style="background:{cssColor(oklch(...PARTS[k]))}"></span> Part {k + 1}<span class="at-count">{plural(p.count, "declaration")}</span></p>
          <ul class="at-legend">
            {#each p.galaxies as { g, i }}
              <li><button onclick={() => showGalaxy(i)}>
                <span class="at-dot" style="background:{cssColor(map.galaxyColor(i))}"></span>
                <span>{titleOf(g)}</span>
                <span class="at-count">{fmt(g.count)}</span>
              </button></li>
            {/each}
          </ul>
        {/each}
        <p class="at-muted">
          A part is a stretch of galaxies that depend on each other more than chance would give. A library
          area has the colour of the part that uses it unusually often. White belongs to the whole river.
        </p>
        <h4>Size of a star</h4>
        <div class="at-scale">
          {#each data.meta.scale as s}
            {@const px = 9 * s.radius}
            <div><span class="at-glow" style="width:{px}px;height:{px}px;margin:{-px / 4}px;background:{glow(WHITE)}"></span>
              <span class="at-muted">{fmt(s.size)}</span></div>
          {/each}
        </div>
        <p class="at-muted">
          The numbers are compiled term sizes. A star's area is proportional to
          size<sup>0.6</sup> × characters<sup>0.3</sup> × lines<sup>0.1</sup>, at every zoom. Term size is the
          length of the compiled proof term. Point at a star to read its three numbers.
        </p>
        <h4>Libraries with stars</h4>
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
        <h3 class="at-mono at-name">{names ? names[sel] : `#${sel}`}</h3>
        <p class="at-muted">{KIND[data.kind[sel]]} in {where(sel)}</p>
        {#if placeOf(sel)}<p class="at-muted">{placeOf(sel)}</p>{/if}
        {#if info}
          <p class="at-muted">
            {#if info.state}{#if info.state !== "proved"}<span class="at-warn">▲</span> {/if}{info.state}{/if}
            {#if info.lines !== undefined} · {plural(info.lines, "line")}{/if}
            {#if info.size !== undefined} · term size {fmt(info.size)}{/if}
          </p>
          {#if info.desc}<div class="at-desc"><Prose text={info.desc} /></div>{/if}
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
