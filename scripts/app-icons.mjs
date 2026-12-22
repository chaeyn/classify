#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "apps", "desktop", "build");

export const FRAME = {
  canvas: 1024,
  body: 824,
  radius: 180,
  outline: { width: 6, darkOnLight: 0.18, lightOnDark: 0.28 },
  shadow: { y: 12, sigma: 14, opacity: 0.3 },
};

export const ICONS = [
  { id: "color", art: "app-icons/art/color.png", out: "icon.png" },
  { id: "outline", art: "app-icons/art/outline.png", out: "app-icons/outline.png" },
  {
    id: "dark-outline",
    art: "app-icons/art/dark-outline.png",
    out: "app-icons/dark-outline.png",
    framed: false,
  },
];

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("not a PNG");
  let offset = 8;
  let header;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") header = body;
    if (type === "IDAT") data.push(body);
    offset += length + 12;
  }
  if (!header) throw new Error("PNG has no IHDR chunk");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const colorType = header[9];
  if (header[8] !== 8 || (colorType !== 2 && colorType !== 6) || header[12] !== 0)
    throw new Error("only 8-bit RGB or RGBA non-interlaced PNGs are supported");
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const pixels = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? current[x - bpp] : 0;
      const b = previous[x];
      const c = x >= bpp ? previous[x - bpp] : 0;
      current[x] = (line[x] + predict(filter, a, b, c)) & 255;
    }
    for (let x = 0; x < width; x++) {
      const source = x * bpp;
      const target = (y * width + x) * 4;
      pixels[target] = current[source];
      pixels[target + 1] = current[source + 1];
      pixels[target + 2] = current[source + 2];
      pixels[target + 3] = bpp === 4 ? current[source + 3] : 255;
    }
    previous = current;
  }
  return { width, height, colorType, pixels };
}

function predict(filter, a, b, c) {
  if (filter === 0) return 0;
  if (filter === 1) return a;
  if (filter === 2) return b;
  if (filter === 3) return (a + b) >> 1;
  if (filter === 4) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }
  throw new Error(`unknown PNG filter ${filter}`);
}

export function encodePng({ width, height, pixels }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const candidate = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    let best = Infinity;
    for (let filter = 0; filter <= 4; filter++) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const i = y * stride + x;
        const a = x >= 4 ? pixels[i - 4] : 0;
        const b = y > 0 ? pixels[i - stride] : 0;
        const c = x >= 4 && y > 0 ? pixels[i - stride - 4] : 0;
        const value = (pixels[i] - predict(filter, a, b, c)) & 255;
        candidate[x] = value;
        score += value < 128 ? value : 256 - value;
      }
      if (score < best) {
        best = score;
        raw[y * (stride + 1)] = filter;
        candidate.copy(raw, y * (stride + 1) + 1);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

function cornerOutline(left, top, size, radius) {
  const r = radius;
  const right = left + size;
  const bottom = top + size;
  const segments = [
    [[1.52866483, 0], [1.08849299, 0], [0.86840701, 0], [0.66993427, 0.065496]],
    [[0.63149399, 0.074911], [0.37282392, 0.16905899], [0.16906013, 0.37282401], [0.074911, 0.63149399]],
    [[0.065496, 0.66993427], [0, 0.86840701], [0, 1.08849299], [0, 1.52866483]],
  ];
  const corners = [
    (u, v) => [right - u * r, top + v * r],
    (u, v) => [right - v * r, bottom - u * r],
    (u, v) => [left + u * r, bottom - v * r],
    (u, v) => [left + v * r, top + u * r],
  ];
  const points = [];
  for (const place of corners) {
    for (const [p0, p1, p2, p3] of segments) {
      for (let step = 0; step <= 32; step++) {
        const t = step / 32;
        const s = 1 - t;
        const w = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
        points.push(
          place(
            w[0] * p0[0] + w[1] * p1[0] + w[2] * p2[0] + w[3] * p3[0],
            w[0] * p0[1] + w[1] * p1[1] + w[2] * p2[1] + w[3] * p3[1],
          ),
        );
      }
    }
  }
  return points;
}

export function shapeCoverage(inset = 0, frame = FRAME) {
  const { canvas, body, radius } = frame;
  const margin = (canvas - body) / 2;
  const polygon = cornerOutline(
    margin + inset,
    margin + inset,
    body - 2 * inset,
    radius - inset,
  );
  const coverage = new Float32Array(canvas * canvas);
  const rows = 16;
  for (let y = 0; y < canvas; y++) {
    for (let sub = 0; sub < rows; sub++) {
      const sy = y + (sub + 0.5) / rows;
      let from = Infinity;
      let to = -Infinity;
      for (let i = 0; i < polygon.length; i++) {
        const [x0, y0] = polygon[i];
        const [x1, y1] = polygon[(i + 1) % polygon.length];
        if ((y0 <= sy) === (y1 <= sy)) continue;
        const x = x0 + ((sy - y0) / (y1 - y0)) * (x1 - x0);
        from = Math.min(from, x);
        to = Math.max(to, x);
      }
      if (from >= to) continue;
      for (let x = Math.floor(from); x < Math.ceil(to); x++) {
        const covered = Math.min(x + 1, to) - Math.max(x, from);
        coverage[y * canvas + x] += covered / rows;
      }
    }
  }
  return coverage;
}

function blur(values, size, sigma) {
  const reach = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: reach * 2 + 1 }, (_, i) =>
    Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)),
  );
  const total = kernel.reduce((sum, k) => sum + k, 0);
  const pass = (input, horizontal) => {
    const output = new Float32Array(input.length);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let sum = 0;
        for (let k = -reach; k <= reach; k++) {
          const sx = horizontal ? x + k : x;
          const sy = horizontal ? y : y + k;
          if (sx < 0 || sy < 0 || sx >= size || sy >= size) continue;
          sum += input[sy * size + sx] * kernel[k + reach];
        }
        output[y * size + x] = sum / total;
      }
    }
    return output;
  };
  return pass(pass(values, true), false);
}

export function bleed({ width, height, pixels }) {
  const out = Uint8Array.from(pixels);
  let frontier = [];
  for (let i = 0; i < width * height; i++) if (out[i * 4 + 3] < 255) frontier.push(i);
  while (frontier.length) {
    const filled = [];
    for (const i of frontier) {
      const x = i % width;
      const y = Math.floor(i / width);
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = (ny * width + nx) * 4;
          if (out[j + 3] < 255) continue;
          r += out[j];
          g += out[j + 1];
          b += out[j + 2];
          n++;
        }
      }
      if (n) filled.push([i, Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
    }
    if (!filled.length) throw new Error("artwork has no opaque pixels");
    for (const [i, r, g, b] of filled) out.set([r, g, b, 255], i * 4);
    frontier = frontier.filter((i) => out[i * 4 + 3] < 255);
  }
  return { width, height, pixels: out };
}

export function frameIcon(source, frame = FRAME) {
  const { canvas, body, outline, shadow } = frame;
  if (source.width !== body || source.height !== body)
    throw new Error(`artwork must be ${body} × ${body}, got ${source.width} × ${source.height}`);
  const art = bleed(source);
  const margin = (canvas - body) / 2;
  const shape = shapeCoverage(0, frame);
  const inner = shapeCoverage(outline.width, frame);
  const glow = blur(shape, canvas, shadow.sigma);

  let edgeLight = 0;
  let edgeWeight = 0;
  for (let i = 0; i < shape.length; i++) {
    const band = shape[i] - inner[i];
    if (band <= 0) continue;
    const x = (i % canvas) - margin;
    const y = Math.floor(i / canvas) - margin;
    if (x < 0 || y < 0 || x >= body || y >= body) continue;
    const a = (y * body + x) * 4;
    const alpha = art.pixels[a + 3] / 255;
    edgeLight +=
      band *
      alpha *
      (0.2126 * art.pixels[a] + 0.7152 * art.pixels[a + 1] + 0.0722 * art.pixels[a + 2]);
    edgeWeight += band * alpha;
  }
  const lightBody = edgeLight / edgeWeight > 127.5;
  const stroke = lightBody
    ? { value: 0, alpha: outline.darkOnLight }
    : { value: 255, alpha: outline.lightOnDark };

  const pixels = new Uint8Array(canvas * canvas * 4);
  for (let y = 0; y < canvas; y++) {
    for (let x = 0; x < canvas; x++) {
      const i = y * canvas + x;
      const ax = x - margin;
      const ay = y - margin;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      if (shape[i] > 0 && ax >= 0 && ay >= 0 && ax < body && ay < body) {
        const p = (ay * body + ax) * 4;
        a = (art.pixels[p + 3] / 255) * shape[i];
        r = art.pixels[p] * a;
        g = art.pixels[p + 1] * a;
        b = art.pixels[p + 2] * a;
      }
      const band = Math.max(0, shape[i] - inner[i]) * stroke.alpha;
      r = stroke.value * band + r * (1 - band);
      g = stroke.value * band + g * (1 - band);
      b = stroke.value * band + b * (1 - band);
      a = band + a * (1 - band);
      const sy = y - shadow.y;
      const under = sy >= 0 ? glow[sy * canvas + x] * shadow.opacity : 0;
      a = a + under * (1 - a);
      const o = i * 4;
      if (a <= 0) continue;
      pixels[o] = Math.round(r / a);
      pixels[o + 1] = Math.round(g / a);
      pixels[o + 2] = Math.round(b / a);
      pixels[o + 3] = Math.round(a * 255);
    }
  }
  return { width: canvas, height: canvas, pixels };
}

export function renderIcons() {
  return ICONS.map((icon) => {
    const source = decodePng(readFileSync(path.join(build, icon.art)));
    if (icon.framed === false) {
      if (source.width !== FRAME.canvas || source.height !== FRAME.canvas)
        throw new Error(`${icon.id}: expected a ${FRAME.canvas} px icon`);
      return { ...icon, image: source };
    }
    return { ...icon, image: frameIcon(source) };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const icon of renderIcons()) {
    writeFileSync(path.join(build, icon.out), encodePng(icon.image));
    console.log(`wrote apps/desktop/build/${icon.out}`);
  }
}
