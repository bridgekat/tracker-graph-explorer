/* The atlas build reads the one format of tracker's export that it knows, and refuses every other one. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/build-atlas.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "atlas-export-"));
const build = (graph) => {
  const file = join(dir, "graph.json");
  writeFileSync(file, JSON.stringify(graph));
  const { status, stderr } = spawnSync(process.execPath, [script, file, join(dir, "site")], { encoding: "utf8" });
  return { status, stderr };
};
const tables = { packages: [], modules: [], nodes: [] };
try {
  for (const [format, says] of [[undefined, /no format number/], [0, /format 0,/], [2, /format 2,/], ["1", /format "1",/]]) {
    const { status, stderr } = build({ format, ...tables });
    assert.notEqual(status, 0);
    assert.match(stderr, says);
    assert.match(stderr, /this atlas reads format 1/);
  }
  /* the known format passes this check: the build goes on, and stops at the empty tables */
  const known = build({ format: 1, ...tables });
  assert.match(known.stderr, /the export has no project package/);
  assert.deepEqual(readdirSync(dir), ["graph.json"], "a refused export writes nothing");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("export format: all checks passed");
