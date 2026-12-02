/* Drive a built atlas (scripts/build-atlas.mjs, with the page copied in) in headless
   Chrome, and check what it loads and when as well as what it shows.

     node test/atlas.mjs path/to/site [screenshot-dir]

   The site is served by this script, which keeps a log of every file it was asked for:
   that log, not the page's own account, is what says the map opened without the edges.
   The walk checks are written against the GRH workspace: riemannHypothesis →
   RiemannHypothesis → riemannZeta, then into Init, then a step into Batteries. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";

const SITE = process.argv[2];
const SHOTS = process.argv[3];
if (!SITE || !existsSync(join(SITE, "index.html"))) {
  console.error("usage: node test/atlas.mjs path/to/site [screenshot-dir]  (the site needs index.html; see npm run atlas)");
  process.exit(2);
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const BROWSERS = [
  process.env.BROWSER, "/usr/bin/chromium", "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
const CHROME = BROWSERS.find((p) => existsSync(p));
if (!CHROME) { console.error("no Chromium found; set BROWSER=<path>"); process.exit(2); }
const W = 1500, H = 950;
const FIRST_VIEW_BUDGET = 6 * 1048576;     /* page + meta + points + lines */
const WAIT_FOR_CHROME = 60000;             /* ms; a busy CI runner can take a while */
const OPENING = ["index.html", "meta.json", "points.bin.gz", "lines.bin.gz"];

/* ---------- the server, and its log ---------- */
const log = [];                    /* [path, bytes, time] */
const TYPES = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".gz": "application/octet-stream" };
const server = createServer((req, res) => {
  const p = decodeURIComponent(req.url.split("?")[0]);
  const rel = normalize(p === "/" ? "/index.html" : p).replace(/^\/+/, "");
  if (rel.startsWith("..")) { res.writeHead(403); res.end(); return; }
  const file = join(SITE, rel);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end("not here"); return; }
  const body = readFileSync(file);
  log.push([rel, body.length, Date.now()]);
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
  res.end(body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const SERVE = server.address().port;
const fetchedSince = (t) => log.filter(([, , at]) => at >= t).map(([p]) => p);

const profile = mkdtempSync(join(tmpdir(), "atlastest-"));
const child = spawn(CHROME, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  `--window-size=${W},${H}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions",
  "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let chromeSays = "";
child.stderr.on("data", (b) => { chromeSays = (chromeSays + b).slice(-4000); });
child.on("error", (e) => { chromeSays += String(e); });
child.on("exit", (code, signal) => { chromeSays += `\n(Chrome exited: code ${code}, signal ${signal})`; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws, seq = 0;
const waiting = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => waiting.set(id, { res, rej }));
}
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
  return r.result.value;
}
async function until(expr, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await evaluate(`return !!(${expr})`)) return true;
    await sleep(100);
  }
  return false;
}
async function shot(name) {
  if (!SHOTS) return;
  await sleep(300);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}
async function clickAt(x, y) {
  const base = { x, y, button: "left", clickCount: 1 };
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...base, buttons: 1 });
  await sleep(30);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, buttons: 0 });
  await sleep(100);
}
/* click the pane's row for a declaration, by its full name */
async function clickRow(id) {
  const at = await evaluate(`
    const b = [...document.querySelectorAll('#atPane .at-row')].find(e => e.textContent.trim() === ${JSON.stringify(id)});
    if (!b) return null;
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];`);
  if (!at) return false;
  await clickAt(at[0], at[1]);
  return true;
}
const selected = () => evaluate("const a = window.atlas; return a && document.querySelector('#atPane .at-name')?.textContent.trim()");
const settled = () => until("document.querySelector('#atPane') && !document.querySelector('#atPane').textContent.includes('Loading its edges')");
const groupLabels = (dir) => evaluate(`
  const h = [...document.querySelectorAll('#atPane h4.at-dir')].find(e => e.classList.contains(${JSON.stringify(dir)}));
  const out = [];
  for (let e = h?.nextElementSibling; e && !e.matches('h4'); e = e.nextElementSibling)
    if (e.matches('.at-group')) out.push(e.querySelector('.at-ghead span:nth-child(2)').textContent.trim());
  return out;`);

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};
const MiB = (b) => (b / 1048576).toFixed(2) + " MiB";

try {
  let url;
  for (let i = 0; i < WAIT_FOR_CHROME / 250 && !url; i++) {
    try {
      /* Chrome writes the port it chose, and its browser target, into the profile */
      const [port] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n");
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      url = list.find((t) => t.type === "page")?.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    if (!url) await sleep(250);
  }
  if (!url) throw new Error(`${CHROME} opened no page in ${WAIT_FOR_CHROME / 1000} s. It said:\n${chromeSays || "(nothing)"}`);
  ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const w = waiting.get(msg.id); waiting.delete(msg.id);
      msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result);
    }
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__errs = []; addEventListener('error', e => __errs.push(String(e.message))); "
      + "addEventListener('unhandledrejection', e => __errs.push(String(e.reason)));",
  });

  /* ---- opening ---- */
  const t0 = Date.now();
  await send("Page.navigate", { url: `http://127.0.0.1:${SERVE}/index.html` });
  const opened = await until("window.atlas && window.atlas.firstFrame");
  const firstFrame = await evaluate("return window.atlas.firstFrame");
  const msOpen = firstFrame - t0;
  /* what the server had been asked for when the page drew its first frame */
  const atOpen = log.filter(([, , at]) => at >= t0 && at <= firstFrame).map(([p]) => p);
  check("the map opens", opened, `${msOpen} ms to the first frame`);
  check("the first frame needs only the page, meta.json, points.bin.gz and lines.bin.gz",
    atOpen.every((p) => OPENING.includes(p)), atOpen.join(", "));
  const firstBytes = log.filter(([p]) => OPENING.includes(p)).reduce((a, [, b]) => a + b, 0);
  check("and stays inside its budget", firstBytes <= FIRST_VIEW_BUDGET, `${MiB(firstBytes)} of ${MiB(FIRST_VIEW_BUDGET)}`);
  await until("!document.querySelector('.at-status')", 20000);
  const idle = fetchedSince(t0);
  check("with the map idle, nothing but the names follows",
    idle.filter((p) => ![...OPENING, "names.json.gz"].includes(p)).length === 0
    && idle.includes("names.json.gz"), idle.join(", "));
  const points = await evaluate("return window.atlas.data.n");
  const meta = JSON.parse(readFileSync(join(SITE, "meta.json")));
  check("one star per declaration the project has or needs", points === meta.source.stars
    && points === meta.counts.project + meta.counts.direct + meta.counts.indirect, JSON.stringify(meta.counts));
  check("the project's lines are all drawn from the start",
    (await evaluate("return window.atlas.data.lines.length / 2")) === meta.source.lines, `${meta.source.lines} lines`);
  check("Lean and Lake, which GRH does not use, are names without stars",
    ["Lean", "Lake"].every((l) => meta.unused.some((u) => u.name === l) && !meta.packages.some((p) => p.name === l && p.count)),
    meta.unused.map((u) => u.name).join(", "));
  const finals = await evaluate("const d = window.atlas.data, names = await d.names(); return d.meta.finals.map((r) => names[r])");
  check("riemannHypothesis is the main theorem", finals[0] === "riemannHypothesis", finals.join(", "));
  await shot("01-overview");

  /* ---- galaxies ---- */
  check("every galaxy of the project is linked to another", meta.galaxies.every((g, i) => !g.project || g.count < 10
    || meta.links.some((l) => l.a === i || l.b === i)), `${meta.galaxies.length} galaxies, ${meta.links.length} links`);
  check("the links between galaxies count the lines that cross", await evaluate(`const { data } = window.atlas, L = data.lines, g = (r) => data.galaxy[r];
    let cross = 0; for (let i = 0; i < L.length; i += 2) if (g(L[i]) !== g(L[i + 1])) cross++;
    return cross === data.meta.links.reduce((a, l) => a + l.count, 0)`));
  const apart = meta.galaxies.every((a, i) => meta.galaxies.every((b, j) => j <= i || !(a.project && b.project)
    || Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r));
  check("dark sky lies between any two galaxies of the project", apart);
  /* ---- the river ---- */
  const river = await evaluate(`const { data } = window.atlas, main = data.meta.main, uses = new Map();
    for (let i = 0; i < data.lines.length; i += 2) { if (!uses.has(data.lines[i])) uses.set(data.lines[i], []); uses.get(data.lines[i]).push(data.lines[i + 1]); }
    /* the stars a chain of lines from the main theorem reaches */
    const reach = () => { const seen = new Set([main]), todo = [main]; while (todo.length) for (const d of uses.get(todo.pop()) || []) if (!seen.has(d)) { seen.add(d); todo.push(d); } return seen; };
    const all = reach(); let same = true, of = 0;
    for (let r = 0; r < data.n; r++) if (data.cls[r] === 0 || data.cls[r] === 3) { of++; if ((data.cls[r] === 0) !== all.has(r)) same = false; }
    return { same, count: all.size, of, parts: data.meta.parts.reduce((a, p) => a + p.count, 0) };`);
  check("the river is exactly what the main theorem uses", river.same && river.count === meta.counts.river && river.parts === river.count, `${river.count} of ${river.of} project declarations, ${meta.parts.length} parts`);
  check("the river flows to the main theorem", meta.parts.at(-1).galaxies.at(-1) === (await evaluate("const { data } = window.atlas; return data.galaxy[data.meta.main]")));
  const proved = await evaluate("return document.querySelector('#atProved').textContent.trim()");
  check("the pane says how many declarations are not fully proved", meta.unproved.length ? proved.includes("not fully proved") : proved.startsWith("All"), proved);
  const stars = await evaluate(`const { data } = window.atlas, names = await data.names(), p = [];
    for (let r = 0; r < data.n; r++) if (data.cls[r] === 0) p.push(r);
    p.sort((a, b) => data.radius[b] - data.radius[a]);
    const info = await data.info(p[0]);
    return { top: names[p[0]], size: info.size, agrees: info.size === data.size[p[0]] && info.chars === data.chars[p[0]] && info.lines === data.loc[p[0]],
      formula: p.every((r) => Math.abs(data.radius[r] - Math.sqrt((1 + data.size[r]) ** 0.6 * (1 + data.chars[r]) ** 0.3 * (1 + data.loc[r]) ** 0.1) / 16) < 1e-4),
      ratio: data.radius[p[0]] / data.radius[p[p.length >> 1]] };`);
  check("a star's radius is the formula of its three metrics", stars.formula && stars.agrees, `the largest is ${stars.top}, term size ${stars.size}`);
  check("and the largest is many times as wide as the middle one", stars.ratio > 6, stars.ratio.toFixed(1));
  const touching = await evaluate(`const { data } = window.atlas, C = 40, cells = new Map(); let bad = 0;
    for (let r = 0; r < data.n; r++) { const cx = Math.floor(data.x(r) / C), cy = Math.floor(data.y(r) / C);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of cells.get((cx + a) + " " + (cy + b)) || [])
        if (Math.hypot(data.x(r) - data.x(q), data.y(r) - data.y(q)) < data.radius[r] + data.radius[q]) bad++;
      const k = cx + " " + cy; if (cells.has(k)) cells.get(k).push(r); else cells.set(k, [r]); }
    return bad;`);
  check("every declaration is a star of its own: no two discs overlap", touching === 0, `${touching} overlaps`);
  const k0 = await evaluate("return window.atlas.map.cam.k");
  const at = await evaluate(`const a = window.atlas, g = a.data.meta.galaxies.find((g) => g.name === 'Mathlib.Topology'); return a.map.toScreen(g.x, g.y);`);
  await clickAt(at[0], at[1]);
  await until(`window.atlas.map.cam.k > ${k0 * 1.5} && document.querySelector('#atPane h2')`);
  const k1 = await evaluate("return window.atlas.map.cam.k"), head = await evaluate("return document.querySelector('#atPane h2')?.textContent.trim()");
  check("a click on a galaxy goes into it, and the pane tells about it", k1 > k0 * 1.5 && head === "Mathlib.Topology", `${head}, zoom ${k0.toFixed(2)} → ${k1.toFixed(2)}`);
  await sleep(900);
  await evaluate("window.atlas.clear(); window.atlas.map.zoomBy(3)");
  await sleep(800);
  await shot("02-inside-mathlib");
  await evaluate("window.atlas.map.fit(0)");

  /* ---- search, and the first selection ---- */
  const tSel = Date.now();
  await evaluate(`const i = document.querySelector('.at-search input'); i.focus(); i.value = 'riemannHypothesis';
    i.dispatchEvent(new Event('input', { bubbles: true }));`);
  await until("document.querySelector('.at-results button')");
  const first = await evaluate("return document.querySelector('.at-results button .at-mono').textContent");
  check("search finds riemannHypothesis first", first === "riemannHypothesis", first);
  await evaluate("document.querySelector('.at-search input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  await settled();
  check("Enter selects it", (await selected()) === "riemannHypothesis");
  const onSelect = fetchedSince(tSel);
  const outs = onSelect.filter((p) => p.startsWith("out/")).length, ins = onSelect.filter((p) => p.startsWith("in/")).length;
  check("a selection fetches one 'uses' file and one 'used by' file", outs === 1 && ins === 1, onSelect.join(", "));
  check("the address bar names it", (await evaluate("return location.hash")) === "#riemannHypothesis");
  await sleep(800);
  await shot("03-riemannHypothesis");

  /* ---- the walk ---- */
  check("riemannHypothesis uses RiemannHypothesis, and the row follows it",
    (await clickRow("RiemannHypothesis")) && (await settled()) && (await selected()) === "RiemannHypothesis");
  const rhGroups = await groupLabels("uses");
  check("RiemannHypothesis's uses are grouped by package area, Mathlib before Init",
    rhGroups.some((g) => g.startsWith("mathlib")) && rhGroups.some((g) => g.startsWith("Init"))
    && rhGroups.findIndex((g) => g.startsWith("mathlib")) < rhGroups.findIndex((g) => g.startsWith("Init")), rhGroups.join(" | "));
  const firstRow = await evaluate("return document.querySelector('#atPane h4.uses ~ .at-group .at-row')?.textContent.trim()");
  check("and the rarest come first: riemannZeta heads Mathlib", firstRow === "riemannZeta", firstRow);
  check("RiemannHypothesis uses riemannZeta, and the row follows it",
    (await clickRow("riemannZeta")) && (await settled()) && (await selected()) === "riemannZeta");
  await sleep(800);
  await shot("04-riemannZeta");
  const leanRow = await evaluate(`
    const g = [...document.querySelectorAll('#atPane .at-group')].find(e => e.querySelector('.at-ghead span:nth-child(2)').textContent.trim().startsWith('Init'));
    return g?.querySelector('.at-row')?.textContent.trim();`);
  check("riemannZeta has neighbours in Init", !!leanRow, leanRow);
  check("and the walk continues into Init", (await clickRow(leanRow)) && (await settled()) && (await selected()) === leanRow);
  await evaluate("history.back()");
  await until(`document.querySelector('#atPane .at-name')?.textContent.trim() === 'riemannZeta'`, 5000);
  check("the back button returns along the walk", (await selected()) === "riemannZeta");
  const trail = await evaluate("return [...document.querySelectorAll('.at-trail .at-chip')].map(e => e.title)");
  check("the trail remembers where the walk has been", trail.includes("RiemannHypothesis") && trail.includes("riemannHypothesis"), trail.join(", "));

  /* ---- a hub ---- */
  const tHub = Date.now();
  await evaluate(`const a = window.atlas; a.select(a.data.names && (await a.data.names()).indexOf('Eq'))`);
  await settled();
  const hubMs = Date.now() - tHub;
  const hub = await evaluate(`return { name: document.querySelector('#atPane .at-name').textContent.trim(),
    heads: document.querySelectorAll('#atPane .at-group').length, rows: document.querySelectorAll('#atPane .at-row').length,
    title: [...document.querySelectorAll('#atPane h4.usedBy')].map(e => e.textContent).join() }`);
  check("Eq, the most used declaration, opens in a few seconds and bundles its neighbours",
    hub.name === "Eq" && hubMs < 6000 && hub.rows < 3000, `${hubMs} ms; ${hub.title}; ${hub.heads} groups, ${hub.rows} rows drawn`);
  await sleep(900);                /* the flight to it has ended */
  const frame = await evaluate(`const m = window.atlas.map; const t = [];
    for (let i = 0; i < 10; i++) { m.zoomBy(i % 2 ? 1.3 : 1 / 1.3); const a = performance.now();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); t.push(performance.now() - a); }
    t.sort((a, b) => a - b); return t[5];`);
  check("with Eq selected, a frame still draws in reasonable time", frame < 1500, `median ${frame.toFixed(0)} ms per two frames (software WebGL)`);
  await sleep(500);
  await shot("05-Eq");

  /* ---- into Batteries, from the project ---- */
  const bat = await evaluate(`
    const { data } = window.atlas, M = data.meta.modules, P = data.meta.packages;
    const grh = P.findIndex(p => p.project), b = P.findIndex(p => p.name === 'batteries');
    const names = await data.names();
    for (let r = 0; r < data.n; r += 1) {
      if (data.packageOf(r) !== grh) continue;
      const { uses } = await data.neighbours(r);
      for (const v of uses) if (data.packageOf(v) === b) return [names[r], names[v]];
    }
    return null;`);
  check("some project declaration uses Batteries directly", !!bat, bat && bat.join(" → "));
  if (bat) {
    await evaluate(`const a = window.atlas; const names = await a.data.names(); a.select(names.indexOf(${JSON.stringify(bat[0])}))`);
    await settled();
    await evaluate(`[...document.querySelectorAll('#atPane .at-more')].forEach(b => { for (let i = 0; i < 5; i++) b.click(); })`);
    await sleep(200);
    check("and the walk steps into Batteries", (await clickRow(bat[1])) && (await settled()) && (await selected()) === bat[1]);
    const where = await evaluate("return document.querySelector('#atPane .at-name + .at-muted').textContent");
    check("which the pane says is in Batteries", /batteries/.test(where), where);
  }

  /* ---- the look of a star, and of many: the light alone, without titles and links ---- */
  await evaluate(`window.atlas.clear(); for (const c of document.querySelectorAll('canvas')) if (!c.getContext('webgl2')) c.style.visibility = 'hidden'`);
  const light = async (name, js) => {
    await sleep(400);
    await evaluate("await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    await shot(name);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    return evaluate(`const img = new Image(); img.src = 'data:image/png;base64,${data}'; await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0);
      const px = c.getImageData(0, 0, img.width, img.height).data, at = (x, y) => { const i = 4 * (Math.round(y) * img.width + Math.round(x)); return [px[i], px[i + 1], px[i + 2]]; };
      const { data, map } = window.atlas; ${js}`);
  };
  const crowd = await evaluate(`const { data, map } = window.atlas, out = [];
    map.fit(0); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const k0 = map.cam.k;
    for (const f of [0.5, 1, 4]) {
      const k = k0 * f, own = []; for (let r = 0; r < data.n; r++) if (data.spare[r] * k >= 6) own.push(r);
      const cells = new Map(); let least = Infinity;
      for (const r of own) { const X = data.x(r) * k, Y = data.y(r) * k, a = Math.floor(X / 12), b = Math.floor(Y / 12);
        for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const q of cells.get((a + i) + ',' + (b + j)) || []) least = Math.min(least, Math.hypot(data.x(q) * k - X, data.y(q) * k - Y));
        const key = a + ',' + b; cells.has(key) ? cells.get(key).push(r) : cells.set(key, [r]); }
      out.push([f, own.length, least]);
    }
    return out;`);
  check("stars shown by themselves are never closer than 6 pixels, at half, one and four times the opening size", crowd.every(([, c, d]) => c > 20 && d > 5.95), crowd.map(([f, c, d]) => `×${f}: ${c} stars, ${d.toFixed(2)} px`).join("; "));
  const mean = `return data.meta.galaxies.map((g) => { if (!g.project || g.count < 300) return 0; const [x, y] = map.toScreen(g.x, g.y), R = g.r * map.cam.k; let s = 0, n = 0;
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) if (i * i + j * j <= R * R) { const p = at(x + i, y + j); s += p[0] + p[1] + p[2]; n++; } return s / n; })`;
  const full = await light("06-light", mean);
  await evaluate("window.atlas.map.zoomBy(0.5)");
  const half = await light("07-light-half", mean);
  const ratio = full.map((v, i) => v && half[i] / v).filter(Boolean);
  check("no galaxy gets brighter when the map shrinks", ratio.length > 5 && Math.max(...ratio) < 1.1, `${ratio.length} galaxies, ${Math.min(...ratio).toFixed(2)} to ${Math.max(...ratio).toFixed(2)} of the light`);
  await evaluate("window.atlas.map.zoomBy(0.01)");
  const stop = await evaluate("const m = window.atlas.map, wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); await wait(); const k = m.cam.k; m.fit(0); await wait(); return k / m.cam.k");
  check("and it stops at half of the opening size", Math.abs(stop - 0.5) < 0.01, stop.toFixed(3));
  const tones = [];
  for (let p = 0; p < 5; p++) {
    await evaluate(`const { data, map } = window.atlas; let b = -1;
      for (let r = 0; r < data.n; r++) if (data.cls[r] === 0 && data.kind[r] !== 0 && data.glow[r] < 1.5 && data.meta.galaxies[data.galaxy[r]].part === ${p} && (b < 0 || data.glow[r] > data.glow[b])) b = r;
      window.__r = b; map.flyTo(data.x(b), data.y(b), 14 / data.radius[b], 0)`);
    tones.push(await light(`08-star-${p + 1}`, `const r = window.__r, [x, y] = map.toScreen(data.x(r), data.y(r)), R = data.radius[r] * map.cam.k;
      const sky = [3, 6, 14], hue = ([r, g, b]) => Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180 / Math.PI, d = 0.5 * R;
      const off = Math.abs(hue(at(x + d, y + d).map((v, i) => v - sky[i])) - hue(map.galaxyColor(data.galaxy[r])));
      return [Math.min(...at(x, y)), Math.min(off, 360 - off)]`));
  }
  check("the brightest result of every part has a white centre", tones.every(([w]) => w >= 225), tones.map(([w]) => w).join(" "));
  check("and a glow in the hue of its part", tones.every(([, h]) => h < 15), tones.map(([, h]) => `${h.toFixed(0)}°`).join(" "));
  await evaluate("for (const c of document.querySelectorAll('canvas')) c.style.visibility = ''; window.atlas.map.fit(0)");

  /* ---- the counts, again: last, as it needs every edge file. The lines will not do: they leave
     out the shortcuts by which the proof may avoid a star ---- */
  const again = await evaluate(`const { data } = window.atlas, main = data.meta.main, uses = new Map(), C = data.current;
    const river = []; for (let r = 0; r < data.n; r++) if (data.cls[r] === 0) river.push(r);
    for (const r of river) uses.set(r, (await data.neighbours(r)).uses.filter((d) => data.cls[d] === 0));
    const reach = (without) => { const seen = new Uint8Array(data.n), todo = [main]; seen[main] = 1; let c = 1;
      while (todo.length) for (const d of uses.get(todo.pop())) if (d !== without && !seen[d]) { seen[d] = 1; c++; todo.push(d); } return [c, seen]; };
    let exact = 0, tried = 0; const every = Math.max(1, Math.floor(C.length / 3 / 100));
    for (let j = 0; j < C.length / 3; j += every) {
      const [a, b, c] = C.subarray(3 * j, 3 * j + 3);
      tried++;
      if (river.length - reach(b)[0] === c && (a === main || !reach(a)[1][b]) && (data.kind[b] === 0 || data.pull[b] === c - 1)) exact++;
    }
    const users = new Map(); for (const ds of uses.values()) for (const d of ds) users.set(d, (users.get(d) || 0) + 1);
    return { exact, tried, defs: river.every((r) => data.kind[r] !== 0 || data.pull[r] === (users.get(r) || 0)) };`);
  check("what a star gathers is what the main theorem cannot reach without it: counted again for a sample", again.exact === again.tried, `${again.exact} of ${again.tried}`);
  check("and the pull of every definition is how many stars of the river use it", again.defs);

  const errs = await evaluate("return window.__errs");
  check("no page errors", !errs.length, errs.join(" | "));
} catch (e) {
  check("harness", false, e.stack || e.message);
} finally {
  try { ws && ws.close(); } catch { }
  server.close();
  child.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch { }
}
const bad = results.filter((r) => !r.ok).length;
console.log(bad ? `\n${bad} of ${results.length} checks failed` : `\nall ${results.length} checks passed`);
process.exit(bad ? 1 : 0);
