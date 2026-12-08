/* Drive a built atlas (scripts/build-atlas.mjs, with the page copied in) in headless
   Chrome, and check what it loads and when as well as what it shows.

     node test/atlas.mjs path/to/site [screenshot-dir]
     ATLAS_THROTTLE=4 node test/atlas.mjs path/to/site    (the page runs four times slower)

   The site is served by this script, with the directory beside it, where the doc-gen4 pages may be
   (`#docs` in titles.json). It keeps a log of every file it was asked for:
   that log, not the page's own account, is what says the map opened without the edges.
   The walk checks are written against the GRH workspace: riemannHypothesis →
   RiemannHypothesis → riemannZeta, then into Init, then a step into Batteries. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, extname, join, normalize, resolve } from "node:path";

const SITE = process.argv[2] && resolve(process.argv[2]);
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
const FIRST_VIEW_BUDGET = 6 * 1048576;     /* page + meta + points + lines + chains */
const WAIT_FOR_CHROME = 60000;             /* ms; a busy CI runner can take a while */
const OPENING = ["index.html", "meta.json", "points.bin.gz", "lines.bin.gz", "chain.bin.gz"];

/* ---------- the server, and its log ---------- */
const log = [];                    /* [path, bytes, time] */
const TYPES = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".gz": "application/octet-stream" };
const server = createServer((req, res) => {
  const p = decodeURIComponent(req.url.split("?")[0]);
  const path = normalize(p.endsWith("/") ? p + "index.html" : p), file = join(SITE, "..", path), here = `/${basename(SITE)}/`;
  const rel = path.startsWith(here) ? path.slice(here.length) : path;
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
const settled = () => until("document.querySelector('#atPane') && !/Loading its (edges|statement)/.test(document.querySelector('#atPane').textContent)", 30000);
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
  const system = (theme) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await system("dark");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });      /* a headless page has no focus */
  /* ATLAS_THROTTLE=4 runs the page four times slower, as on a slow CI runner, to find checks that only hold on a fast computer */
  if (+process.env.ATLAS_THROTTLE > 1) await send("Emulation.setCPUThrottlingRate", { rate: +process.env.ATLAS_THROTTLE });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__errs = []; addEventListener('error', e => __errs.push(String(e.message))); "
      + "addEventListener('unhandledrejection', e => __errs.push(String(e.reason)));",
  });

  /* ---- opening ---- */
  const t0 = Date.now();
  await send("Page.navigate", { url: `http://127.0.0.1:${SERVE}/${basename(SITE)}/index.html` });
  const opened = await until("window.atlas && window.atlas.firstFrame");
  const firstFrame = await evaluate("return window.atlas.firstFrame");
  const msOpen = firstFrame - t0;
  /* what the server had been asked for when the page drew its first frame */
  const atOpen = log.filter(([, , at]) => at >= t0 && at <= firstFrame).map(([p]) => p);
  check("the map opens", opened, `${msOpen} ms to the first frame`);
  check("the first frame needs only the page, meta.json, points, lines and chains",
    atOpen.every((p) => OPENING.includes(p)), atOpen.join(", "));
  const firstBytes = log.filter(([p]) => OPENING.includes(p)).reduce((a, [, b]) => a + b, 0);
  check("and stays inside its budget", firstBytes <= FIRST_VIEW_BUDGET, `${MiB(firstBytes)} of ${MiB(FIRST_VIEW_BUDGET)}`);
  await until("!document.querySelector('.at-status')", 20000);
  const idle = fetchedSince(t0);
  check("with the map idle, nothing but the names and the rankings follows",
    idle.filter((p) => ![...OPENING, "names.json.gz", "ranks.bin.gz"].includes(p)).length === 0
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
  check("the proof is exactly what the main theorem uses", river.same && river.count === meta.counts.river && river.parts === river.count, `${river.count} of ${river.of} project declarations, ${meta.parts.length} parts`);
  check("the proof ends with the main theorem", meta.parts.at(-1).galaxies.at(-1) === (await evaluate("const { data } = window.atlas; return data.galaxy[data.meta.main]")));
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

  /* ---- the sky: where the libraries are, and what their titles look like ---- */
  const G = meta.galaxies, mathlib = G.filter((g) => g.package === meta.centre), others = G.filter((g) => !g.project && g.package !== meta.centre);
  const ring = [...others, ...meta.unused], turns = ring.map((g) => Math.atan2((g.y - meta.ring.y) / meta.ring.b, (g.x - meta.ring.x) / meta.ring.a)).sort((a, b) => a - b);
  const widest = Math.max(...turns.map((t, i) => (i ? t - turns[i - 1] : t + 2 * Math.PI - turns.at(-1))));
  check("every galaxy of Mathlib is inside the ring of the other libraries", mathlib.length > 15 && mathlib.every((g) => Math.hypot((g.x - meta.ring.x) / meta.ring.a, (g.y - meta.ring.y) / meta.ring.b) < 1 - g.r / meta.ring.b));
  check("and the ring is closed", widest < Math.PI / 5, `${ring.length} on it, the widest gap is ${(widest * 180 / Math.PI).toFixed(0)}°`);
  const dark = await evaluate(`const { data, map } = window.atlas, G = data.meta.galaxies; await new Promise((r) => setTimeout(r, 900));
    return (Math.min(...G.filter((g) => g.project).map((g) => g.x - g.r)) - Math.max(...G.filter((g) => !g.project).map((g) => g.x + g.r))) * map.cam.k`);
  check("dark sky of about 90 pixels parts the libraries from the proof", dark > 70 && dark < 110, `${dark.toFixed(0)} px`);
  /* every title the map writes, with its font and colour */
  const titles = await evaluate(`const P = CanvasRenderingContext2D.prototype, write = P.fillText, out = {}, { map, data } = window.atlas;
    await document.fonts.ready;
    P.fillText = function (s, ...at) { out[s] ??= [this.font, this.fillStyle]; return write.call(this, s, ...at); };
    const wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))));
    map.dirty(); await wait();
    const M = data.meta.modules, at = async (name) => { const m = M.name.indexOf(name); map.flyTo(M.x[m], M.y[m], 4, 0); await wait(); };
    await at("Lib.Weil"); await at("Mathlib.NumberTheory.LSeries"); P.fillText = write; map.fit(0);
    const loaded = ["600 20px Geist", "500 14px Geist", "400 12px Geist"].filter((f) => !document.fonts.check(f));
    return { out, loaded, weil: data.meta.galaxies.find((g) => g.name === "Lib.Weil").title };`);
  const look = (s) => titles.out[s] || ["", ""], rgb = (s) => (look(s)[1].match(/[0-9.]+/g) || []).map(Number);
  check("the face of the titles is loaded", !titles.loaded.length, titles.loaded.join(", "));
  check("every title is in Geist, and a library is heavier than a galaxy, which is heavier than a module",
    /^600.*Geist/.test(look("GRH")[0]) && /^600.*Geist/.test(look("Mathlib")[0]) && /^500.*Geist/.test(look("Algebra")[0]) && /^500.*Geist/.test(Object.entries(titles.out).find(([s]) => titles.weil.startsWith(s))?.[1][0])
    && Object.values(titles.out).some(([f]) => /^(400 |normal )?11.5px Geist/.test(f)) && Object.values(titles.out).every(([f]) => /Geist|Plex Mono|Plex Sans"/.test(f)), `${look("GRH")[0]}; ${look("Algebra")[0]}`);
  check("the proof is white and Mathlib a quieter grey", Math.min(...rgb("GRH").slice(0, 3)) > 250 && Math.max(...rgb("Mathlib").slice(0, 3)) < 225, `${look("GRH")[1]}; ${look("Mathlib")[1]}`);

  /* ---- the colours of the clouds, from the module names alone ---- */
  const fam = await evaluate(`const { map, data } = window.atlas; return map.families.map((f) => ({ name: f.name, count: f.count, clouds: f.clouds.map((c) => ({ i: c.i, hue: c.lch[2], rgb: map.galaxyColor(c.i) })) }))`);
  const flow = meta.parts.flatMap((p) => p.galaxies);
  check("every cloud of the proof is in the family of its top module, the larger family first",
    fam.map((f) => f.name).join() === "Lib,New" && fam[0].count > fam[1].count && fam.flatMap((f) => f.clouds).length === flow.length
    && fam.every((f) => f.clouds.every((c) => meta.galaxies[c.i].module < 0 || meta.galaxies[c.i].name.split(".")[0] === f.name)), fam.map((f) => `${f.name} ${f.clouds.length} clouds, ${f.count}`).join("; "));
  check("inside a family the hues follow the proof, and no two families share one",
    fam.every((f) => f.clouds.every((c, k) => !k || (c.hue > f.clouds[k - 1].hue && flow.indexOf(c.i) > flow.indexOf(f.clouds[k - 1].i)))) && fam[0].clouds.at(-1).hue < fam[1].clouds[0].hue);
  const hueOf = ([r, g, b]) => (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180 / Math.PI + 360) % 360, shown = fam.flatMap((f) => f.clouds.map((c) => hueOf(c.rgb))), part = (a, b) => shown.some((h) => (a < b ? h >= a && h < b : h >= a || h < b));
  check("together they run through the seven colours of the visible spectrum", [[345, 15], [15, 40], [40, 65], [80, 170], [180, 212], [212, 245], [250, 300]].every(([a, b]) => part(a, b)), shown.map((h) => h.toFixed(0)).join(" "));

  /* ---- light and dark ---- */
  const theme = () => evaluate(`const s = getComputedStyle(document.body), lum = (c) => c.match(/[0-9.]+/g).slice(0, 3).reduce((a, v) => a + +v, 0) / 3;
    return { page: lum(s.backgroundColor), text: lum(s.color), on: document.querySelector("[aria-label=Theme] .on").textContent, strip: getComputedStyle(document.querySelector(".at-ramp i")).backgroundColor }`);
  const press = (t) => evaluate(`[...document.querySelectorAll("#atLook button")].find((b) => b.textContent === "${t}").click(); await new Promise((r) => setTimeout(r, 300))`);
  const panel = (on) => evaluate(`if (!!document.querySelector("#atLook") !== ${on}) [...document.querySelectorAll(".at-tools button")].find((b) => b.textContent === "Appearance").click(); await new Promise((r) => setTimeout(r, 100))`);
  await panel(true);
  const atDark = await theme();
  await system("light"); await sleep(300);
  const atLight = await theme();
  check("the page is light or dark as the system is, and follows it", atDark.page < 30 && atDark.text > 225 && atLight.page > 240 && atLight.text < 40 && atDark.on === "System" && atLight.strip !== atDark.strip, `${atDark.page.toFixed(0)} → ${atLight.page.toFixed(0)}`);
  await shot("09-light");
  await press("Dark");
  const chosen = await theme();
  await send("Page.reload"); await until("window.atlas && window.atlas.firstFrame"); await until("!document.querySelector('.at-status')", 20000);
  await panel(true);
  const kept = await theme();
  check("the panel chooses one against the system, and a reload keeps it", chosen.page < 30 && kept.page < 30 && kept.on === "Dark", `${chosen.page.toFixed(0)}, ${kept.page.toFixed(0)}`);
  await system("dark"); await press("System");
  await press("One colour"); await press("Dark");
  const single = await evaluate(`const { map } = window.atlas; document.querySelector("[aria-label=Violet]").click(); return map.families.flatMap((f) => f.clouds.map((c) => c.lch))`);
  check("in one colour all clouds have its hue, from pale to deep", new Set(single.map((c) => c[2])).size === 1 && single.every((c, k) => !k || c[0] < single[k - 1][0]));
  const seven = async () => evaluate(`const out = {}; for (const b of document.querySelectorAll("[aria-label=Colour] button")) { b.click(); out[b.title] = window.atlas.map.families.flatMap((f) => f.clouds.map((c) => window.atlas.map.galaxyColor(c.i))).at(-1); } return out`);
  const byNight = await seven(); await press("Light"); const byDay = await seven(); await press("Dark");
  check("the single colours are the seven of the rainbow, each with a dark and a light look", Object.keys(byNight).join() === "Red,Orange,Yellow,Green,Blue,Indigo,Violet" && Object.keys(byNight).every((k) => byDay[k].reduce((x, v) => x + v, 0) < byNight[k].reduce((x, v) => x + v, 0) - 0.1)
    && [[335, 360], [15, 35], [35, 55], [145, 175], [200, 215], [225, 245], [255, 285]].every(([lo, hi], i) => [byNight, byDay].every((s) => { const h = hueOf(Object.values(s)[i]); return h >= lo && h <= hi; })), Object.entries(byNight).map(([k, c]) => `${k} ${hueOf(c).toFixed(0)}/${hueOf(byDay[k]).toFixed(0)}`).join(", "));
  /* a change of colours blends from the old to the new, in OKLab, over most of a second */
  const blend = await evaluate(`const { map } = window.atlas, at = (q) => map.families.flatMap((f) => f.clouds.map((c) => map.galaxyColor(c.i)))[0];
    [...document.querySelectorAll("#atLook button")].find((b) => b.textContent === "Spectrum").click(); const t0 = performance.now(); await new Promise((r) => setTimeout(r, 50)); const during = map.recolouring;
    while (map.recolouring < 1 && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    return { during, after: map.recolouring, ms: Math.round(performance.now() - t0) }`);
  check("from one colour to the spectrum the colours blend, and then rest", blend.during > 0 && blend.during < 1 && blend.after === 1, JSON.stringify(blend));
  await press("One colour");
  /* any hue, from the slider */
  const hue = await evaluate(`const r = document.querySelector("[aria-label=Hue]"); r.value = 180; r.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((q) => setTimeout(q, 900));
    return [document.querySelector("[aria-label=Colour]").closest(".at-pick").querySelector("em").textContent, new Set(window.atlas.map.families.flatMap((f) => f.clouds.map((c) => Math.round(c.lch[2])))).size === 1 && window.atlas.map.families[0].clouds[0].lch[2]]`);
  check("the slider gives any hue", hue[0] === "Hue 180°" && hue[1] === 180, JSON.stringify(hue));
  /* the accent of the controls, apart from the colours of the map */
  const accent = await evaluate(`const css = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(), a = css();
    document.querySelector("[aria-label=Accent] [aria-label=Ember]").click(); await new Promise((q) => setTimeout(q, 300)); return [a, css(), document.querySelector("[aria-label=Accent]").closest(".at-pick").querySelector("em").textContent]`);
  check("the accent of the controls has its own colours", accent[0] !== accent[1] && / 48\)$/.test(accent[1]) && accent[2].startsWith("Ember"), accent.join(" | "));
  await press("Reset");
  check("and the reset brings the spectrum back", (await theme()).strip === atDark.strip);
  await panel(false);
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
  await until("document.querySelector('.at-lean')?.textContent");
  const lean = () => evaluate(`const e = document.querySelector('.at-lean'); return { text: e?.textContent.replace(/\\s+/g, ' ').trim(), links: [...document.querySelectorAll('.at-links a')].map((a) => a.href) }`);
  const said = await lean();
  check("the pane shows its Lean statement", /^theorem riemannHypothesis : ?RiemannHypothesis$/.test(said.text), said.text);
  check("and links to its documentation and its lines on GitHub", said.links.length === 2 && /#riemannHypothesis$/.test(said.links[0]) && /github\.com.*#L\d+-L\d+$/.test(said.links[1]), said.links.join(" "));
  const words = () => evaluate("return document.querySelector('.at-words')?.textContent.trim()");
  check("beside it, in words, stands the official doc comment", /^The Riemann Hypothesis, as stated in Mathlib/.test(await words()), await words());
  const docs = await evaluate(`const { data } = window.atlas, names = await data.names(), of = async (n) => (await data.statement(names.indexOf(n))).words; return [await of("bernoulli'"), await of("Filter.sets")]`);
  check("formulas in it are typeset, and a field has its own words", /class="katex/.test(docs[0]) && !/\$/.test(docs[0].replace(/<annotation.*?<\/annotation>/g, "")) && /set of sets that belong to the filter/.test(docs[1]), docs[1]);
  const silent = await evaluate(`const { data, select } = window.atlas, l = (await data.ranks()).find((l) => /without a doc comment/.test(l.title)); await select(l.rows[0], { fly: false }); return l.rows[0]`);
  await settled(); await until("document.querySelector('.at-words')");
  check("where there is none, the pane says so", /has no text/.test(await words()), await words());
  await evaluate("history.back()"); await until("document.querySelector('#atPane .at-name')?.textContent.trim() === 'riemannHypothesis'"); await settled();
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
  await until("/^noncomputable def riemannZeta/.test(document.querySelector('.at-lean')?.textContent)");
  const zeta = await lean();
  check("a definition of Mathlib shows its equations too", /^noncomputable def riemannZeta .*Equations ?riemannZeta = /.test(zeta.text), zeta.text);
  await evaluate("[...document.querySelectorAll('.at-lean a')].find((a) => a.textContent === 'HurwitzZeta.hurwitzZetaEven').click()");
  await settled();
  check("a name in a statement is a way to its star", (await selected()) === "HurwitzZeta.hurwitzZetaEven");
  await evaluate("history.back()");
  await until("document.querySelector('#atPane .at-name')?.textContent.trim() === 'riemannZeta' && document.querySelector('#atPane .at-group')");
  const leanRow = await evaluate(`
    const g = [...document.querySelectorAll('#atPane .at-group')].find(e => e.querySelector('.at-ghead span:nth-child(2)').textContent.trim().startsWith('Init'));
    return g?.querySelector('.at-row')?.textContent.trim();`);
  check("riemannZeta has neighbours in Init", !!leanRow, leanRow);
  check("and the walk continues into Init", (await clickRow(leanRow)) && (await settled()) && (await selected()) === leanRow);
  await evaluate("history.back()");
  await until(`document.querySelector('#atPane .at-name')?.textContent.trim() === 'riemannZeta'`, 5000);
  check("the back button returns along the walk", (await selected()) === "riemannZeta");
  const trail = await evaluate(`[...document.querySelectorAll('.at-navbtn')].find((b) => b.textContent === 'Recent').click(); await new Promise((r) => setTimeout(r, 250));
    const out = [...document.querySelectorAll('.at-recent button')].map((e) => e.title); document.querySelector('.at-navbtn[aria-expanded=true]').click(); return out`);
  check("the recent menu remembers where the walk has been", trail.includes("RiemannHypothesis") && trail.includes("riemannHypothesis"), trail.join(", "));
  const back = await evaluate(`const was = document.querySelector('.at-navback').textContent.trim(); document.querySelector('.at-navback').click(); await new Promise((r) => setTimeout(r, 400));
    return [was, document.querySelector('#atPane .at-name')?.textContent.trim()]`);
  check("the back button at the head of the pane goes to the view before", back[0].endsWith(back[1]) && !!back[1], back.join(" → "));
  await evaluate(`window.atlas.select(window.atlas.index.exact("riemannZeta"))`); await settled();

  /* ---- a hub ---- */
  const tHub = Date.now();
  await evaluate(`const a = window.atlas; a.select(a.data.names && (await a.data.names()).indexOf('Eq'))`);
  await settled();
  const hubMs = Date.now() - tHub;
  const hub = await evaluate(`return { name: document.querySelector('#atPane .at-name').textContent.trim(),
    heads: document.querySelectorAll('#atPane .at-group').length, rows: document.querySelectorAll('#atPane .at-row').length,
    title: [...document.querySelectorAll('#atPane h4.usedBy')].map(e => e.textContent).join() }`);
  await until("/^inductive Eq/.test(document.querySelector('.at-lean')?.textContent)");
  check("and a declaration of Init has its statement", /^inductive Eq /.test((await lean()).text), (await lean()).text?.slice(0, 80));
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

  /* ---- the rankings ---- */
  const tops = await evaluate(`const { data } = window.atlas, names = await data.names(), M = data.meta.modules;
    return (await data.ranks()).map((l) => ({ list: l.group + ": " + l.title, total: l.total, first: l.modules ? M.name[l.rows[0]] : names[l.rows[0]], value: l.values[0],
      sorted: l.values.every((v, i) => !i || v <= l.values[i - 1]), ten: l.modules ? [] : [...l.rows.slice(0, 10)] }));`);
  const top = (t) => tops.find((l) => l.list.endsWith(t)) || {};
  check("the rankings are in order", tops.length >= 15 && tops.every((l) => l.sorted), tops.map((l) => `${l.list} ${l.value}`).join("; "));
  check("each begins as the proof is known to", [["Key theorems", /integral_forms_long$/], ["Most used definitions", /CMType$/], ["areas of Mathlib", /exists_torusModel$/], ["size: Largest proof terms", /oddClassBound$/],
    ["Mathlib for this proof: most used: Theorems and lemmas", /^pow_zero$/], ["Mathlib for this proof: most used: Definitions", /^DFunLike\.coe$/], ["most used: Areas", /^Mathlib\.Algebra$/], ["Modules", /Algebra\.Ring\.Defs$/]].every(([t, re]) => re.test(top(t).first)));
  const agree = await evaluate(`const { data } = window.atlas, L = await data.ranks(), by = (t) => L.find((l) => l.title === t);
    const is = (l, f) => l.rows.every((r, i) => l.values[i] === f(r));
    return is(by("Key theorems"), (r) => data.pull[r]) && is(by("Largest proof terms"), (r) => data.size[r]) && is(by("Longest written proofs"), (r) => data.loc[r])
      && L.filter((l) => l.group.endsWith(": most used") && !l.modules).every((l) => is(l, (r) => data.pull[r]));`);
  check("and their numbers are those of the stars", agree);
  /* the lines of a list are the number it counts */
  const counted = await evaluate(`const { data } = window.atlas, out = [];
    for (const l of (await data.ranks()).filter((l) => l.dir)) for (const i of [0, 1, 9, 40]) {
      const lines = await data.linesOf(l, l.rows[i]), v = l.values[i];
      const n = /galaxies$/.test(l.title) ? new Set(lines.map(([, b]) => data.galaxy[b])).size : /areas of/.test(l.title) ? new Set(lines.map(([, b]) => data.galaxy[b])).size : lines.length;
      if (n !== v) out.push(l.title + " " + i + ": " + n + " for " + v);
    } return [(await data.ranks()).filter((l) => l.dir).length, out];`);
  check("in every list that counts dependencies, the lines of a row are its number", counted[0] === 18 && !counted[1].length, `${counted[0]} lists; ${counted[1].join(", ")}`);
  const kinds = await evaluate(`const { data } = window.atlas, names = await data.names(), out = [];
    for (const l of (await data.ranks()).filter((l) => l.title.startsWith("Most used") && !l.modules)) for (const r of l.rows.slice(0, 10)) {
      const s = await data.statement(r), kind = new DOMParser().parseFromString(s.html, "text/html").querySelector(".decl_kind")?.textContent;
      if (!kind || /instance/.test(kind) || /\.to[A-Z][^.]*$/.test(names[r])) out.push(names[r] + " " + kind);
    } return out;`);
  check("no list of the most used begins with instances or links between structures", !kinds.length, kinds.join(", "));
  await evaluate("const a = window.atlas; a.map.fit(0); a.openList((await a.data.ranks()).find((l) => l.dir === 'usedBy'))");
  await until("document.querySelectorAll('.at-rank button').length === 10");
  await sleep(900);
  await shot("06-ranking");
  const inkOf = () => evaluate(`const c = document.querySelector('.at-overlay'), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 3; i < px.length; i += 4) s += px[i]; return s`);
  const quiet = await inkOf();
  await evaluate("document.querySelector('.at-rank button').focus()"); await sleep(1200);
  const spoken = await inkOf();
  await shot("06-ranking-lines");
  await evaluate("document.activeElement.blur()"); await sleep(300);
  check("a row reached by keyboard shows its star and lines, and leaving it takes them away", spoken > quiet * 1.02 && Math.abs((await inkOf()) / quiet - 1) < 0.005, `${quiet} → ${spoken}`);
  check("the list says what light, size and lines mean, with a scale of sizes", await evaluate("return /light is the place.*Size is the number.*Point at a row/s.test(document.querySelector('#atPane').textContent) && document.querySelectorAll('.at-sizes i').length === 3"));
  await evaluate("document.querySelector('.at-rank + .at-more').click()");
  check("a list opens with ten rows, and fifty on request", await until("document.querySelectorAll('.at-rank button').length === 50", 3000));
  await evaluate("document.querySelector('.at-rank button').click()");
  await settled();
  const measures = await evaluate("return [...document.querySelectorAll('.at-measures button')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())");
  const bars = await evaluate("const L = await window.atlas.data.ranks(), r = L.find((l) => l.dir === 'usedBy').rows[0], of = L.filter((l) => l.place[r]); return [...document.querySelectorAll('.at-measures i')].every((e, k) => Math.abs(parseFloat(e.style.width) - 100 * of[k].value[r] / of[k].values[0]) < 0.01)");
  check("and each bar is the number against the first of its list", bars);
  check("a star says its places in the lists", measures.some((m) => / · 1 of [0-9,]+$/.test(m)), measures.join("; "));
  await evaluate("window.atlas.openList(null)");

  /* ---- the look of a star, and of many: the light alone, without titles and links ---- */
  await evaluate(`window.atlas.clear(); for (const c of document.querySelectorAll('canvas')) if (!c.getContext('webgl2')) c.style.visibility = 'hidden'`);
  /* the light of the map itself: a star that twinkles at random would add to whichever galaxy it is in */
  const light = async (name, js) => {
    await sleep(400);
    await evaluate("document.querySelector('.at-twinkles').style.visibility = 'hidden'; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    await shot(name);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await evaluate("document.querySelector('.at-twinkles').style.visibility = ''");
    return evaluate(`const img = new Image(); img.src = 'data:image/png;base64,${data}'; await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0);
      const px = c.getImageData(0, 0, img.width, img.height).data, at = (x, y) => { const i = 4 * (Math.round(y) * img.width + Math.round(x)); return [px[i], px[i + 1], px[i + 2]]; };
      const { data, map } = window.atlas; ${js}`);
  };
  /* the mean light of each library area on the screen, against how much the proof uses the area */
  await evaluate("window.atlas.map.fit(0)");
  const areas = await light("06-areas", `const lin = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return data.meta.galaxies.map((g, i) => { if (g.project || g.count < 100 || g.r * map.cam.k < 3) return null; const [x, y] = map.toScreen(g.x, g.y), R = g.r * map.cam.k; let s = 0, n = 0;
      for (let a = -R; a <= R; a++) for (let b = -R; b <= R; b++) if (a * a + b * b <= R * R) { const p = at(x + a, y + b); s += 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]); n++; } return [data.level[i], s / n, g.name]; }).filter(Boolean)`);
  const order = (k) => { const v = areas.map((a) => a[k]); return v.map((x) => v.filter((y) => y < x).length); };
  const [o1, o2] = [order(0), order(1)], mid = (areas.length - 1) / 2, agreement = o1.reduce((a, v, i) => a + (v - mid) * (o2[i] - mid), 0) / o1.reduce((a, v) => a + (v - mid) ** 2, 0);
  check("from afar, the more the proof uses a library area, the brighter it is", areas.length > 12 && agreement > 0.85, `rank agreement ${agreement.toFixed(2)} of ${areas.length} areas`);
  const one = await evaluate("const { data, map, openList } = window.atlas, l = (await data.ranks())[0]; openList(l); map.fit(0); return l.rows[0]");
  const listed = await light("06-list-light", `const l = ${one}, [x, y] = map.toScreen(data.x(l), data.y(l)), g = data.meta.galaxies.find((g) => g.name === 'Mathlib.Algebra'), [u, v] = map.toScreen(g.x, g.y), R = g.r * map.cam.k;
    let s = 0, n = 0; for (let a = -R; a <= R; a += 2) for (let b = -R; b <= R; b += 2) if (a * a + b * b <= R * R) { s += at(u + a, v + b)[1]; n++; } return [Math.max(...at(x, y)), s / n]`);
  check("an open list lights the first of its stars, and the rest steps back", listed[0] > 200 && listed[1] < 40, listed.map((v) => v.toFixed(0)).join(" "));
  await evaluate("window.atlas.openList(null); window.atlas.map.fit(0)");
  const restored = await light("06-restored", "const g = data.meta.galaxies.find((g) => g.name === 'Mathlib.Algebra'), [u, v] = map.toScreen(g.x, g.y), R = g.r * map.cam.k; let s = 0, n = 0; for (let a = -R; a <= R; a += 2) for (let b = -R; b <= R; b += 2) if (a * a + b * b <= R * R) { s += at(u + a, v + b)[1]; n++; } return s / n");
  check("and closing it restores the sky", restored > 2 * listed[1], `${listed[1].toFixed(0)} → ${restored.toFixed(0)}`);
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
      const sky = [11, 12, 16], hue = ([r, g, b]) => Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180 / Math.PI, d = 0.5 * R;
      const off = Math.abs(hue(at(x + d, y + d).map((v, i) => v - sky[i])) - hue(map.galaxyColor(data.galaxy[r])));
      return [Math.min(...at(x, y)), Math.min(off, 360 - off)]`));
  }
  check("the brightest result of every stretch of the proof has a white centre", tones.every(([w]) => w >= 225), tones.map(([w]) => w).join(" "));
  check("and a glow in the hue of its cloud", tones.every(([, h]) => h < 15), tones.map(([, h]) => `${h.toFixed(0)}°`).join(" "));
  /* the same sky on a light page, where light is ink */
  await evaluate("window.atlas.map.fit(0)"); await system("light");
  const day = await light("09-light-areas", `return data.meta.galaxies.map((g, i) => { if (g.r * map.cam.k < 3 || g.count < 100) return null; const [x, y] = map.toScreen(g.x, g.y), R = g.r * map.cam.k; let s = 0, n = 0, c = 0;
    for (let a = -R; a <= R; a++) for (let b = -R; b <= R; b++) if (a * a + b * b <= R * R) { const p = at(x + a, y + b).map((v, k) => [251, 252, 253][k] - v); s += (p[0] + p[1] + p[2]) / 3; c += Math.max(...p) - Math.min(...p); n++; } return [data.level[i], s / n, g.project, c / n]; }).filter(Boolean)`);
  const libs = day.filter((d) => !d[2]), own = day.filter((d) => d[2]), by = (k) => libs.map((x) => libs.filter((y) => y[k] < x[k]).length), [d1, d2] = [by(0), by(1)], m0 = (libs.length - 1) / 2;
  const dayAgree = d1.reduce((a, v, i) => a + (v - m0) * (d2[i] - m0), 0) / d1.reduce((a, v) => a + (v - m0) ** 2, 0);
  check("on a light page, the more the proof uses a library area, the more ink it has", dayAgree > 0.85, `rank agreement ${dayAgree.toFixed(2)}`);
  check("where the clouds of the proof are light, and only they have colour", own.every((d) => d[1] < 90) && Math.min(...own.map((d) => d[3] / d[1])) > 1.5 * Math.max(...libs.map((d) => d[3] / d[1])), `ink ${Math.max(...own.map((d) => d[1])).toFixed(0)} of 255 at most, colour for ink ${Math.min(...own.map((d) => d[3] / d[1])).toFixed(2)} at least, of libraries ${Math.max(...libs.map((d) => d[3] / d[1])).toFixed(2)} at most`);
  await system("dark");
  await evaluate("for (const c of document.querySelectorAll('canvas')) c.style.visibility = ''; window.atlas.map.fit(0)");

  /* ---- the counts, again: last, as it needs every edge file. The lines will not do: they leave
     out the shortcuts by which the proof may avoid a star ---- */
  const again = await evaluate(`const { data } = window.atlas, main = data.meta.main, uses = new Map(), C = data.current;
    const river = [], use = new Uint32Array(data.n); for (let r = 0; r < data.n; r++) if (data.cls[r] === 0) river.push(r);
    for (const r of river) { const all = (await data.neighbours(r)).uses; for (const d of all) if (d !== r) use[d]++; uses.set(r, all.filter((d) => data.cls[d] === 0)); }
    const reach = (without) => { const seen = new Uint8Array(data.n), todo = [main]; seen[main] = 1; let c = 1;
      while (todo.length) for (const d of uses.get(todo.pop())) if (d !== without && !seen[d]) { seen[d] = 1; c++; todo.push(d); } return [c, seen]; };
    let exact = 0, tried = 0; const every = Math.max(1, Math.floor(C.length / 3 / 100));
    for (let j = 0; j < C.length / 3; j += every) {
      const [a, b, c] = C.subarray(3 * j, 3 * j + 3);
      tried++;
      if (river.length - reach(b)[0] === c && (a === main || !reach(a)[1][b]) && (data.kind[b] === 0 || data.pull[b] === c - 1)) exact++;
    }
    const users = new Map(); for (const ds of uses.values()) for (const d of ds) users.set(d, (users.get(d) || 0) + 1);
    return { exact, tried, libs: data.pull.every((v, r) => data.cls[r] === 0 || data.cls[r] === 3 || v === use[r]), defs: river.every((r) => data.kind[r] !== 0 || data.pull[r] === (users.get(r) || 0)) };`);
  check("what a star gathers is what the main theorem cannot reach without it: counted again for a sample", again.exact === again.tried, `${again.exact} of ${again.tried}`);
  check("the light of every library star counts its uses: counted again", again.libs);
  check("and the pull of every definition is how many stars of the proof use it", again.defs);

  /* ---- the shapes, flat and in 3D ---- */
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await evaluate("window.atlas.clear(); window.atlas.map.fit(0)");
  const shapes = [["river", "goal"], ["sea", "goal"], ["spiral", "goal"], ["nut", "goal"], ["nut", "library"]];
  const tour = await evaluate(`const { data, map } = window.atlas, G = data.meta.galaxies, L = data.lines, flow = data.meta.parts.flatMap((p) => p.galaxies), out = [], wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const c = document.querySelector('.at-overlay').getContext('2d'), fill = c.fillText, wipe = c.clearRect; let boxes = [];
    c.clearRect = function (...a) { boxes = []; wipe.apply(c, a); };
    c.fillText = function (s, x, y) { const w = c.measureText(s).width, h = 0.36 * parseFloat(c.font.match(/([0-9.]+)px/)[1]), a = c.textAlign === 'center' ? x - w / 2 : x; boxes.push([a, y - h, a + w, y + h]); fill.call(c, s, x, y); };
    for (const deep of [false, true]) { map.setDeep(deep, 0); for (const [s, q] of ${JSON.stringify(shapes)}) {
      map.setShape(s, q); await wait(); await wait();
      const f = deep ? map.form : map.flat, when = (g) => f.when(f.C[g], g); let up = 0, all = 0, near = 0;
      for (let e = 0; e < L.length; e += 2) { const a = data.galaxy[L[e]], b = data.galaxy[L[e + 1]]; if (a !== b) { all++; if (when(a) > when(b)) up++; } }
      for (let turn = 0; turn < (deep ? 12 : 0); turn++) { Object.assign(map.cam, map.whole({ yaw: turn * Math.PI / 6, tilt: map.form.view.tilt })); map.dirty(); await wait();
        for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++) { const [p, q] = [boxes[i], boxes[j]]; if (p[0] < q[2] + 1 && q[0] < p[2] + 1 && p[1] < q[3] + 1 && q[1] < p[3] + 1) near++; } }
      out.push({ name: (deep ? "3D " : "2D ") + s + (s === "nut" ? " " + q : ""), up: up / all, libs: G.every((g, i) => g.project || g.count <= 30 || flow.every((o) => when(i) < when(o))), near });
    } }
    delete c.fillText; delete c.clearRect; return out;`);
  check("in every shape more than nine in ten lines go forward", tour.every((t) => t.up > 0.9), tour.map((t) => `${t.name} ${(100 * t.up).toFixed(1)}%`).join("; "));
  check("and the libraries come before the whole proof", tour.every((t) => t.libs));
  check("in 3D no two names touch, from twelve sides", tour.every((t) => !t.near), tour.filter((t) => t.near).map((t) => `${t.name} ${t.near}`).join("; "));
  /* the work of a change is done before it, so it moves without a stop: the longest task of the page says so on any machine */
  const moved = await evaluate(`const { map } = window.atlas, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = []; let from = 0;
    for (const deep of [false, true]) { map.setDeep(deep, 0); await sleep(300); for (const [s, q] of ${JSON.stringify(shapes)}) {
      const a = map.form; let on = true, longest = 0; const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = (f) => raf((t) => { const t0 = performance.now(); f(t); longest = Math.max(longest, performance.now() - t0); });
      map.setShape(s, q, 1200); await sleep(1900); window.requestAnimationFrame = raf; out.push([s, longest, map.form.name === s]);
    } } return out;`);
  check("a change of shape has no long pause", moved.every((m) => m[2] && m[1] < (process.env.CI ? 400 : 60)), `longest step ${Math.max(...moved.map((m) => m[1])).toFixed(0)} ms`);
  /* the sea: in each shape, flat and in 3D, it lights the clouds in order and ends with all of them */
  const rose = await evaluate(`const { map } = window.atlas, b = document.querySelector('.at-rise'), wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const range = document.querySelector('.at-hint input'), set = async (v) => { range.value = v; range.dispatchEvent(new Event('input', { bubbles: true })); await wait(); };
    for (const deep of [false, true]) { map.setDeep(deep, 0); for (const [s, q] of ${JSON.stringify(shapes)}) { map.setShape(s, q); for (const v of [0, 0.3, 0.6, 0.9, 1]) await set(v); } }
    const button = () => document.querySelector('.at-rise'), words = () => [...document.querySelectorAll('.at-rise')].map((e) => e.textContent).join(" / "), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    map.setDeep(false, 0); window.atlas.choose({ shape: 'sea' }); await sleep(300);
    const out = [words()]; button().click(); await sleep(800); out.push(+range.value, words());
    button().click(); await wait(); out.push(words()); const paused = +range.value; await sleep(300); out.push(+range.value === paused);
    await set(1); await sleep(200); out.push(words(), map.water.seen); await sleep(600); out.push(map.water.seen); await sleep(2200); out.push(map.water.seen, map.water.at);
    [...document.querySelectorAll('.at-rise')].find((e) => e.textContent === 'Lower the sea').click(); await sleep(5000); out.push(words(), +range.value);
    window.atlas.choose({ shape: 'river' }); await sleep(300); out.push(words()); return out;`);
  check("the sea rises by its button, pauses, and goes on", rose[0] === "Let the sea rise" && rose[1] > 0 && rose[1] < 0.3 && rose[2] === "Pause" && rose[3] === "Continue / Lower the sea" && rose[4], JSON.stringify(rose.slice(0, 5)));
  /* the surface fades over 2.6 s: two looks during the fade see it going, and the last sees it gone, at the top. A slow
     computer looks later, so the check asks only that it fades gradually, not how far it is at a given time */
  check("risen, it stays, and its surface fades where it is", rose[5] === "Lower the sea" && rose[6] <= 1 && rose[6] > rose[7] && rose[7] > 0 && rose[8] === 0 && rose[9] === 1, JSON.stringify(rose.slice(5, 10)));
  check("lowered, it goes back to its rest", rose[10] === "Let the sea rise" && rose[11] === 1, JSON.stringify(rose.slice(10, 12)));
  check("in the river the water flows", rose[12] === "Let the river flow", rose[12]);

  /* ---- fingers ---- */
  await evaluate("window.atlas.map.setDeep(true, 0); window.atlas.map.setShape('sea')");
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const touch = (type, pts) => send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (a, b) => { await touch("touchStart", a); for (let i = 1; i <= 8; i++) { await touch("touchMove", a.map((p, j) => p.map((v, k) => v + (b[j][k] - v) * i / 8))); await sleep(20); } await touch("touchEnd", []); await sleep(150); return evaluate("return { ...window.atlas.map.cam }"); };
  const c0 = await evaluate("await new Promise((r) => setTimeout(r, 300)); return { ...window.atlas.map.cam }"), c1 = await swipe([[500, 500]], [[620, 500]]);
  check("one finger turns the 3D view", Math.abs(c1.yaw - c0.yaw) > 0.4 && c1.cx === c0.cx, `${(c1.yaw - c0.yaw).toFixed(2)}`);
  const c2 = await swipe([[450, 500], [600, 500]], [[350, 500], [700, 500]]);
  check("two fingers zoom", c2.k > 1.8 * c1.k && Math.abs(c2.yaw - c1.yaw) < 1e-9, `×${(c2.k / c1.k).toFixed(2)}`);
  await evaluate("window.atlas.map.setTurning(false); await new Promise((r) => setTimeout(r, 900))");
  const c3 = await evaluate("return { ...window.atlas.map.cam }"), c4 = await swipe([[500, 500]], [[620, 500]]);
  check("with the rotation fixed, a finger moves the view and does not turn it", c4.yaw === c3.yaw && Math.hypot(c4.cx - c3.cx, c4.cy - c3.cy) * c3.k > 60);
  /* a few stars of the map twinkle, chosen at random from the project and the libraries */
  /* a new twinkle starts at most once in 1.1 s, and a slow computer takes longer for the 60 looks, so the limit
     follows the time the looks took */
  const twinkled = await evaluate(`const { map, data } = window.atlas, seen = new Map(), groups = new Set(), t0 = performance.now(); let most = 0; map.fit(0);
    for (let t = 0; t < 60; t++) { const now = document.querySelectorAll(".at-twinkles i"); most = Math.max(most, now.length); for (const e of now) { const r = +e.dataset.r, s = map.shown(r); seen.set(r, s && Math.hypot(s[0] - parseFloat(e.style.left), s[1] - parseFloat(e.style.top)) < 2); const p = data.packageOf(r); groups.add(data.meta.packages[p].project ? "project" : p === data.meta.centre ? "Mathlib" : "other"); } await new Promise((r) => setTimeout(r, 200)); }
    return { stars: seen.size, ms: Math.round(performance.now() - t0), most, onTheirStars: [...seen.values()].every(Boolean), groups: [...groups], extra: document.querySelectorAll(".at-night, .at-night i").length, inert: getComputedStyle(document.querySelector(".at-twinkles")).pointerEvents }`);
  check("a few stars of the map twinkle, chosen at random, each on its own star", twinkled.stars >= 5 && twinkled.stars <= 6 + Math.ceil(twinkled.ms / 1100) && twinkled.most <= 6 && twinkled.onTheirStars && twinkled.groups.length >= 2 && !twinkled.extra && twinkled.inert === "none", JSON.stringify(twinkled));
  /* the view that moves by itself */
  const moves = await evaluate(`const { map } = window.atlas, out = [], sleep = (ms) => new Promise((r) => setTimeout(r, ms)); map.setTurning(true); map.setSelection?.(-1);
    for (const deep of [false, true]) { map.setDeep(deep, 0); map.setDrift(false); await sleep(1700); const a = { ...map.cam }; await sleep(500); const b = { ...map.cam }; map.setDrift(true); await sleep(4000); const c = { ...map.cam }; map.setDrift(false);
      out.push({ still: JSON.stringify(a) === JSON.stringify(b), px: Math.hypot(c.cx - b.cx, c.cy - b.cy) * c.k, yaw: c.yaw - b.yaw }); } return out`);
  check("the view moves by itself only when asked, slowly, and turns only in 3D", moves.every((m) => m.still && m.px > 1 && m.px < 90) && moves[0].yaw === 0 && moves[1].yaw > 0.02 && moves[1].yaw < 0.3, moves.map((m) => `${m.px.toFixed(1)} px, ${m.yaw.toFixed(3)}`).join("; "));
  const along = await evaluate(`const { map } = window.atlas, sleep = (ms) => new Promise((r) => setTimeout(r, ms)); map.setDeep(true, 0); map.setShape('river'); await sleep(2200);
    map.setDrift(true); await sleep(1500); const b = { ...map.cam }; await sleep(4000); const c = { ...map.cam }; map.setDrift(false); return { px: Math.hypot(c.cx - b.cx, c.cy - b.cy) * c.k, yaw: c.yaw - b.yaw }`);
  check("along a river the 3D view drifts with the course and does not turn", along.px > 1 && along.px < 90 && along.yaw === 0, `${along.px.toFixed(1)} px, ${along.yaw.toFixed(3)}`);
  const spot = await evaluate("const { map, data } = window.atlas; map.setTurning(true); map.setDeep(false, 0); map.setShape('river'); map.flyTo(data.x(data.meta.main), data.y(data.meta.main), 4, 0); await new Promise((r) => setTimeout(r, 300)); return map.star(data.meta.main).slice(0, 2)");
  await touch("touchStart", [spot]); await touch("touchEnd", []);
  check("and a tap selects a star", await until("document.querySelector('#atPane .at-name')?.textContent.trim() === 'riemannHypothesis'", 5000));
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });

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
