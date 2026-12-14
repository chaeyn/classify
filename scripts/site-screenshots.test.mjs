import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs, SHOTS, SIZE } from "./site-screenshots.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("screenshots are 1440x900 at 2x", () => {
  assert.deepEqual(SIZE, { width: 1440, height: 900, scale: 2 });
});

test("every shot is committed, and every site image comes from a shot", () => {
  const html = readFileSync(path.join(root, "apps", "web", "index.html"), "utf8");
  const used = [...html.matchAll(/src="\.\/assets\/([a-z-]+)\.png"/g)].map((match) => match[1]);
  const sites = SHOTS.flatMap((shot) => (shot.site ? [shot.site] : []));
  assert.deepEqual([...new Set(used)].sort(), [...sites].sort());
  for (const shot of SHOTS)
    for (const theme of shot.themes)
      assert.ok(existsSync(path.join(root, "images", "screenshots", `${shot.name}-${theme}.png`)), shot.name);
});

test("the dataset has no fake-mode query and only invented addresses", () => {
  const seed = readFileSync(path.join(root, "scripts", "site-screenshots-seed.mjs"), "utf8");
  const script = readFileSync(path.join(root, "scripts", "site-screenshots.mjs"), "utf8");
  assert.doesNotMatch(script, /fake=|fake: "demo"/);
  for (const [address] of seed.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]+/g)) assert.match(address, /@example\.com$/);
});

test("--only rejects an unknown shot", () => {
  assert.deepEqual(parseArgs(["--only", "team", "--skip-build"]).only, ["team"]);
  assert.throws(() => parseArgs(["--only", "nope"]), /unknown shot/);
});
