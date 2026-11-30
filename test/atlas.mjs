/* Drive a built atlas (scripts/build-atlas.mjs, with the page copied in) in headless
   Chrome, and check what it loads and when as well as what it shows.

     node test/atlas.mjs path/to/site [screenshot-dir]

   The site is served by this script, which keeps a log of every file it was asked for:
   that log, not the page's own account, is what says the map opened without the edges.
   The walk checks are written against the GRH workspace: riemannHypothesis →
   RiemannHypothesis → riemannZeta, then into Lean core, then a step into Batteries. */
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
const FIRST_VIEW_BUDGET = 6 * 1048576;     /* page + meta + points */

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
], { stdio: "ignore" });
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
  for (let i = 0; i < 60 && !url; i++) {
    try {
      /* Chrome writes the port it chose, and its browser target, into the profile */
      const [port] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n");
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      url = list.find((t) => t.type === "page")?.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    if (!url) await sleep(250);
  }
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
  check("the first frame needs only the page, meta.json and points.bin.gz",
    atOpen.every((p) => ["index.html", "meta.json", "points.bin.gz"].includes(p)), atOpen.join(", "));
  const firstBytes = log.filter(([p]) => ["index.html", "meta.json", "points.bin.gz"].includes(p)).reduce((a, [, b]) => a + b, 0);
  check("and stays inside its budget", firstBytes <= FIRST_VIEW_BUDGET, `${MiB(firstBytes)} of ${MiB(FIRST_VIEW_BUDGET)}`);
  await until("!document.querySelector('.at-status')", 20000);
  const idle = fetchedSince(t0);
  check("with the map idle, nothing but the names follows",
    idle.filter((p) => !["index.html", "meta.json", "points.bin.gz", "names.json.gz"].includes(p)).length === 0
    && idle.includes("names.json.gz"), idle.join(", "));
  const points = await evaluate("return window.atlas.data.n");
  check("one point per declaration", points === JSON.parse(readFileSync(join(SITE, "meta.json"))).source.declarations, `${points} points`);
  await shot("01-overview");

  /* ---- going into Mathlib by clicking it ---- */
  const k0 = await evaluate("return window.atlas.map.cam.k");
  const disk = await evaluate(`const R = window.atlas.data.meta.packages.find(p => p.name === 'mathlib').region;
    return window.atlas.map.toScreen(R.cx + R.r2 * 0.35, R.cy + R.r2 * 0.1);`);
  /* a click between points: move it off any point the overview happens to hit */
  await evaluate("window.atlas.clear()");
  await clickAt(disk[0], disk[1]);
  await sleep(900);
  const k1 = await evaluate("return window.atlas.map.cam.k");
  const sel1 = await evaluate("return document.querySelector('#atPane .at-name') ? 1 : 0");
  check("clicking the Mathlib disk from far away goes into it, or picks the point under the pointer",
    k1 > k0 * 1.5 || sel1 === 1, `zoom ${k0.toFixed(2)} → ${k1.toFixed(2)}`);
  await evaluate("window.atlas.clear(); window.atlas.map.zoomBy(14)");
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
  check("RiemannHypothesis's uses are grouped by package area, Mathlib before Lean core",
    rhGroups.some((g) => g.startsWith("mathlib")) && rhGroups.some((g) => g.startsWith("Lean core"))
    && rhGroups.findIndex((g) => g.startsWith("mathlib")) < rhGroups.findIndex((g) => g.startsWith("Lean core")), rhGroups.join(" | "));
  const firstRow = await evaluate("return document.querySelector('#atPane h4.uses ~ .at-group .at-row')?.textContent.trim()");
  check("and the rarest come first: riemannZeta heads Mathlib", firstRow === "riemannZeta", firstRow);
  check("RiemannHypothesis uses riemannZeta, and the row follows it",
    (await clickRow("riemannZeta")) && (await settled()) && (await selected()) === "riemannZeta");
  await sleep(800);
  await shot("04-riemannZeta");
  const leanRow = await evaluate(`
    const g = [...document.querySelectorAll('#atPane .at-group')].find(e => e.querySelector('.at-ghead').textContent.includes('Lean core'));
    return g?.querySelector('.at-row')?.textContent.trim();`);
  check("riemannZeta has neighbours in Lean core", !!leanRow, leanRow);
  check("and the walk continues into Lean core", (await clickRow(leanRow)) && (await settled()) && (await selected()) === leanRow);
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
  check("Eq, used by 341,944 declarations, opens in a few seconds and bundles its neighbours",
    hub.name === "Eq" && hubMs < 6000 && hub.rows < 3000, `${hubMs} ms; ${hub.title}; ${hub.heads} groups, ${hub.rows} rows drawn`);
  const frame = await evaluate(`const m = window.atlas.map; const t = [];
    for (let i = 0; i < 10; i++) { m.zoomBy(i % 2 ? 1.3 : 1 / 1.3); const a = performance.now();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); t.push(performance.now() - a); }
    t.sort((a, b) => a - b); return t[5];`);
  check("with Eq selected, a frame still draws in reasonable time", frame < 250, `median ${frame.toFixed(0)} ms per two frames (software WebGL)`);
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
