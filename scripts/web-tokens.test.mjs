import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SOURCE, webTokenFiles, webTokenSheet } from "./web-tokens.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(path.join(root, SOURCE), "utf8");

test("committed web token files match tokens.css", () => {
  for (const file of webTokenFiles(source)) {
    assert.equal(readFileSync(path.join(root, file.path), "utf8"), file.text, `${file.path}: run node scripts/web-tokens.mjs`);
  }
});

test("the sheet takes light colours by default and dark ones from prefers-color-scheme", () => {
  const sheet = webTokenSheet(source);
  const [light, dark] = sheet.split("@media (prefers-color-scheme: dark)");
  assert.match(light, /--bg-pane: #ffffff;/);
  assert.match(light, /--text-primary: #1c1c1c;/);
  assert.match(dark, /--bg-pane: #161616;/);
  assert.match(dark, /--text-primary: #f5f5f5;/);
  assert.match(light, /--font-sans: 'Geist', -apple-system/);
  assert.match(light, /--size-button: 34px;/);
  assert.doesNotMatch(sheet, /var\(|url\(|@import|@font-face/);
});

test("a token that tokens.css no longer defines fails the build", () => {
  assert.throws(() => webTokenSheet(source.replace(/--bg-elevated-hover:/g, "--bg-elevated-gone:")), /--bg-elevated-hover/);
});
