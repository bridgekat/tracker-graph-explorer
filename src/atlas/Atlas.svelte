<!-- The atlas window: the map under everything, a search box over it, and a pane on the
     right for the selected declaration and its neighbours. -->
<script>
  import { onMount } from "svelte";
  import Prose from "../Prose.svelte";
  import { open, groupNeighbours, searchIndex } from "./lib/data.js";
  import { createMap, cssColor } from "./lib/map.js";

  let { base } = $props();

  const PANE = 400;
  const TRAIL = 12;
  const FIRST = 8;                /* rows a group shows before it is opened further */

  let glEl, overlayEl;
  let data = $state.raw(null), map = null;
  let names = $state.raw(null), index = null;
  let status = $state("Loading the map…"), error = $state("");
  let paneOpen = $state(true);
  let dark = $state(document.documentElement.classList.contains("dark"));

  let sel = $state(-1), info = $state.raw(null), nb = $state.raw(null);
  let groups = $state.raw({ uses: [], usedBy: [] });
  let shown = $state({});         /* group key -> rows shown */
  let trail = $state([]);
  let hover = $state({ r: -1, x: 0, y: 0 });

  let query = $state(""), results = $state.raw([]), active = $state(0), searchEl;

  const fmt = (v) => (v || 0).toLocaleString("en-US");
  const plural = (v, one, many) => `${fmt(v)} ${v === 1 ? one : many || one + "s"}`;
  const pkgLabel = (p) => (data.meta.packages[p].toolchain ? "Lean core" : data.meta.packages[p].name);
  const where = (r) => {
    const m = data.moduleOf[r];
    return `${pkgLabel(data.meta.modules.package[m])} · ${data.meta.modules.name[m]}`;
  };
  const KIND = ["definition", "theorem", "axiom", "declaration"];

  onMount(() => {
    open(base).then((d) => {
      data = d;
      map = createMap({
        gl: glEl, overlay: overlayEl, data,
        on: {
          select: (r) => (r < 0 ? clear() : select(r, { push: true })),
          hover: (r, x, y) => { hover = { r, x, y }; },
          /* when the map was first drawn, so a test can tell what came before it */
          camera: () => { if (window.atlas && !window.atlas.firstFrame) window.atlas.firstFrame = Date.now(); },
        },
      });
      map.setTheme(dark);
      map.setInset(paneOpen ? PANE : 0);
      status = "";
      window.atlas = { data, map, select, clear };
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
  async function select(r, { push = true, fly = true } = {}) {
    const mine = ++ticket;
    sel = r;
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
  function toggleTheme() {
    dark = !dark;
    document.documentElement.classList.toggle("dark", dark);
    map?.setTheme(dark);
  }
  /* `dark` is read so that a change of theme repaints the swatches */
  const swatch = (a) => (dark, map ? cssColor(map.areaColor(a)) : "gray");
  const legend = $derived(data ? data.meta.packages
    .map((p, i) => ({ i, p }))
    .filter(({ p }) => p.count)
    .sort((a, b) => b.p.count - a.p.count) : []);
  const pkgSwatch = (i) => {
    const M = data.meta.modules;
    let best = -1;
    for (let m = 0; m < M.name.length; m++)
      if (M.package[m] === i && data.isArea[m] && (best < 0 || M.sub[m] > M.sub[best])) best = m;
    return best < 0 ? "gray" : swatch(best);
  };
  const more = (key, total) => { shown[key] = Math.min(total, (shown[key] ?? FIRST) + 100); };
</script>

<div class="at-shell" class:dark style="--pane:{paneOpen ? PANE : 0}px">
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
      <button onclick={toggleTheme} title="Light or dark">{dark ? "Light" : "Dark"}</button>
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
    </div>
  {/if}

  {#if paneOpen}
    <aside class="at-pane" id="atPane">
      {#if !data}
        <p class="at-muted">Loading…</p>
      {:else if sel < 0}
        <h2>{data.meta.packages.find((p) => p.project)?.name ?? "Workspace"} atlas</h2>
        <p class="at-muted">
          {plural(data.n, "declaration")} and {plural(data.meta.source.edges, "dependency edge")}.
          Every point is one declaration. Zoom into a region, or click it, to see its points; click a
          point to see what it uses and what uses it.
        </p>
        <h4>Packages</h4>
        <ul class="at-legend">
          {#each legend as { i, p }}
            <li>
              <button onclick={() => map.flyToRegion(i)}>
                <span class="at-dot" style="background:{pkgSwatch(i)}"></span>
                <span>{p.toolchain ? "Lean core" : p.name}{p.project ? " (this project)" : ""}</span>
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
        {#if info}
          <p class="at-muted">
            {#if info.state}{info.state}{/if}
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
