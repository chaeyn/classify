import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "./app-icons.mjs";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "web");

const page = () => readFileSync(path.join(web, "index.html"), "utf8");

test("the site has no spec banner", () => {
  const html = page();
  assert.doesNotMatch(html, /spec-banner/);
  assert.doesNotMatch(html, /Every feature starts with a spec/);
  assert.doesNotMatch(html, /docs\/specs\/(0028|0006|0029)-/);
  assert.doesNotMatch(html, /tree\/main\/docs\/(specs|adr)/);
});

test("the head links the current app icon", () => {
  const html = page();
  assert.match(html, /<link rel="icon" type="image\/png" sizes="32x32" href="\.\/favicon-32\.png" \/>/);
  assert.match(html, /<link rel="icon" type="image\/png" sizes="192x192" href="\.\/favicon-192\.png" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\.\/apple-touch-icon\.png" \/>/);
  assert.doesNotMatch(html, /favicon\.svg/);
  assert.equal(existsSync(path.join(web, "favicon.svg")), false);
});

test("the header mark is the app icon and the page has no spec-first text", () => {
  const html = page();
  assert.match(html, /<img\s+class="brand-mark"\s+src="\.\/brand-mark\.png"/);
  assert.doesNotMatch(html, /class="brand-mark"[^>]*viewBox/);
  assert.doesNotMatch(html, /docs\/specs|spec-first|terminal-spec/);
});

test("the generated site icons are square PNGs at the linked sizes", () => {
  const icons = {
    "favicon-32.png": 32,
    "favicon-192.png": 192,
    "apple-touch-icon.png": 180,
    "brand-mark.png": 96,
  };
  for (const [name, size] of Object.entries(icons)) {
    const image = decodePng(readFileSync(path.join(web, name)));
    assert.equal(image.width, size, name);
    assert.equal(image.height, size, name);
    assert.equal(image.colorType, 6, name);
  }
});
