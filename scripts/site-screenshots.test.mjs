import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { labels, parseArgs, SHOTS, SIZE } from "./site-screenshots.mjs";
import { TEXT } from "./site-screenshots-text.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("screenshots are 1440x900 at 2x", () => {
  assert.deepEqual(SIZE, { width: 1440, height: 900, scale: 2 });
});

test("every shot is committed, and each page uses exactly the site shots in its own language", () => {
  const web = path.join(root, "apps", "web");
  const wanted = SHOTS.flatMap((shot) => (shot.site ? [shot.name, `${shot.name}-dark`] : [])).sort();
  for (const [page, folder] of [
    ["index.html", "assets"],
    ["ko.html", "assets/ko"],
  ]) {
    const html = readFileSync(path.join(web, page), "utf8");
    const used = [...html.matchAll(/(?:src|srcset)="\.\/(assets(?:\/ko)?)\/([a-z-]+)\.png"/g)];
    assert.deepEqual([...new Set(used.map((match) => match[1]))], [folder], page);
    assert.deepEqual([...new Set(used.map((match) => match[2]))].sort(), wanted, page);
    for (const file of [...wanted.map((name) => `${name}.png`), "share-card.png", ...["demo", "demo-dark"].flatMap((clip) => [`${clip}.mp4`, `${clip}-poster.webp`])])
      assert.ok(existsSync(path.join(web, folder, file)), `${folder}/${file}`);
  }
  for (const shot of SHOTS)
    for (const theme of shot.film ? [] : shot.themes)
      assert.ok(existsSync(path.join(root, "images", "screenshots", `${shot.name}-${theme}.png`)), shot.name);
});

test("both languages have the same dataset, with only invented addresses and no old product name", () => {
  const shape = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "notes" ? "" : shape(item)]))
      : typeof value;
  assert.deepEqual(shape(TEXT.ko), shape(TEXT.en));
  const sources = ["site-screenshots-seed.mjs", "site-screenshots-text.mjs"].map((name) =>
    readFileSync(path.join(root, "scripts", name), "utf8"),
  );
  for (const [address] of sources.join("\n").matchAll(/[\w.+-]+@[\w.-]+\.[a-z]+/g)) assert.match(address, /@example\.com$/);
  assert.doesNotMatch(JSON.stringify(TEXT), /maru|TODO|lorem/i);
});

test("the capture script finds the app's own words in both languages", () => {
  assert.equal(labels("en").answer, "Let another bot answer");
  assert.equal(labels("ko").answer, "다른 봇에게 답변 맡기기");
});

test("--only rejects an unknown shot", () => {
  assert.deepEqual(parseArgs(["--only", "team", "--skip-build"]).only, ["team"]);
  assert.throws(() => parseArgs(["--only", "nope"]), /unknown shot/);
});
