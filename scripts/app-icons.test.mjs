import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FRAME, decodePng, renderIcons, shapeCoverage } from "./app-icons.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function read(rel) {
  const buffer = readFileSync(path.join(root, rel));
  return { buffer, image: decodePng(buffer) };
}

function rgba(image, x, y) {
  const i = (y * image.width + x) * 4;
  return image.pixels.subarray(i, i + 4);
}

function alpha(image, x, y) {
  return rgba(image, x, y)[3];
}

test("committed app icons match the shared frame", () => {
  for (const icon of renderIcons()) {
    const committed = decodePng(readFileSync(path.join(root, "apps/desktop/build", icon.out)));
    assert.equal(committed.width, FRAME.canvas, icon.id);
    assert.deepEqual(committed.pixels, icon.image.pixels, `${icon.id}: run node scripts/app-icons.mjs`);
  }
});

test("each Dock icon has an opaque body, clear corners, and a shadow below", () => {
  const icons = renderIcons();
  const body = { color: [100, 923], outline: [100, 923], "dark-outline": [102, 921] };
  const alpha = ({ pixels }, x, y) => pixels[(y * FRAME.canvas + x) * 4 + 3];
  for (const { id, image } of icons) {
    const row = Array.from({ length: FRAME.canvas }, (_, x) => alpha(image, x, 512));
    assert.equal(row.indexOf(255), body[id][0], id);
    assert.equal(row.lastIndexOf(255), body[id][1], id);
    assert.equal(alpha(image, 4, 4), 0, id);
    assert.ok(alpha(image, 512, 930) > 0, id);
    assert.ok(alpha(image, 512, 930) < 255 * FRAME.shadow.opacity, id);
  }
});

test("the body is opaque everywhere inside each generated frame", () => {
  const shape = shapeCoverage();
  for (const { id, image, framed } of renderIcons()) {
    if (framed === false) continue;
    let gaps = 0;
    for (let i = 0; i < shape.length; i++) if (shape[i] >= 1 && image.pixels[i * 4 + 3] < 255) gaps++;
    assert.equal(gaps, 0, id);
  }
});

test("desktop icon is a 1024 RGBA macOS icon with transparent corners, an opaque body, and a shadow below", () => {
  const { image } = read("apps/desktop/build/icon.png");
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.colorType, 6);
  assert.equal(alpha(image, 4, 4), 0);
  assert.equal(alpha(image, 1019, 4), 0);
  assert.equal(alpha(image, 4, 1019), 0);
  assert.equal(alpha(image, 1019, 1019), 0);
  assert.equal(alpha(image, 512, 512), 255);
  assert.equal(alpha(image, 512, 921), 255);
  assert.ok(alpha(image, 512, 930) > 0);
  assert.ok(alpha(image, 512, 930) < 255 * 0.3);
});

test("server icon matches the desktop icon", () => {
  const desktop = read("apps/desktop/build/icon.png").buffer;
  const server = read("apps/server/assets/icon.png").buffer;
  assert.deepEqual(server, desktop);
});

test("mobile icon is a 1024 RGB full-bleed icon", () => {
  const { image } = read("apps/mobile/assets/icon.png");
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.colorType, 2);
  assert.equal(alpha(image, 0, 0), 255);
  assert.equal(alpha(image, 1023, 1023), 255);
  assert.equal(alpha(image, 512, 512), 255);
});

test("mobile splash icon is a 1024 RGBA icon with transparent corners and an opaque center", () => {
  const { image } = read("apps/mobile/assets/splash-icon.png");
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.colorType, 6);
  assert.equal(alpha(image, 4, 4), 0);
  assert.equal(alpha(image, 1019, 1019), 0);
  assert.equal(alpha(image, 512, 512), 255);
});

test("Android background layer is solid #FFFFFF", () => {
  const { image } = read("apps/mobile/assets/android-icon-background.png");
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.colorType, 6);
  for (let i = 0; i < image.pixels.length; i += 4) {
    assert.deepEqual(image.pixels.subarray(i, i + 4), Uint8Array.from([255, 255, 255, 255]));
  }
});

test("Android foreground layer centers the artwork on #FFFFFF", () => {
  const { image } = read("apps/mobile/assets/android-icon-foreground.png");
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.colorType, 6);
  const background = Uint8Array.from([255, 255, 255, 255]);
  assert.deepEqual(rgba(image, 0, 0), background);
  assert.deepEqual(rgba(image, 1023, 1023), background);
  assert.notDeepEqual(rgba(image, 512, 512), background);
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const pixel = rgba(image, x, y);
      if (pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  assert.deepEqual([minX, minY, maxX, maxY], [195, 195, 828, 828]);
});

test("Android monochrome layer is black with transparent corners and opaque artwork", () => {
  const { image } = read("apps/mobile/assets/android-icon-monochrome.png");
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  assert.equal(image.colorType, 6);
  assert.equal(alpha(image, 4, 4), 0);
  assert.equal(alpha(image, 1019, 1019), 0);
  let opaque = 0;
  for (let i = 0; i < image.pixels.length; i += 4) {
    if (image.pixels[i + 3] === 0) continue;
    assert.equal(image.pixels[i], 0);
    assert.equal(image.pixels[i + 1], 0);
    assert.equal(image.pixels[i + 2], 0);
    if (image.pixels[i + 3] === 255) opaque++;
  }
  assert.ok(opaque > 0);
});

test("mobile favicon is a 48 RGB icon", () => {
  const { image } = read("apps/mobile/assets/favicon.png");
  assert.equal(image.width, 48);
  assert.equal(image.height, 48);
  assert.equal(image.colorType, 2);
});
