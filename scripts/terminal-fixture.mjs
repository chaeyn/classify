#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = path.join(root, "packages", "protocol", "fixtures", "terminal-state");

const ESC = "\x1b";
const csi = (body) => `${ESC}[${body}`;

function line(text, cols) {
  return text.length >= cols ? text.slice(0, cols - 1) : text;
}

function redrawRecording() {
  const cols = 120;
  const rows = 36;
  const bodyRows = rows - 4;
  const chunks = [];
  for (let frame = 0; frame < 48; frame++) {
    let out = "";
    if (frame === 0) out += csi("?25l") + csi("2J");
    const active = frame % bodyRows;
    const clock = `2026-12-15T00:${String(Math.floor(frame / 60) % 60).padStart(2, "0")}:${String(frame % 60).padStart(2, "0")}`;
    out += csi("1;1H") + csi("0m") + csi("48;2;18;22;32m") + csi("38;2;120;220;255m") + csi("1m");
    out += line(` MARU SYNTHETIC MONITOR  ${clock}  frame ${String(frame).padStart(3, "0")}`, cols);
    out += csi("0m");
    for (let row = 0; row < bodyRows; row++) {
      const screenRow = row + 2;
      const selected = row === active;
      const value = selected ? (frame * 11 + row * 7) % 100 : (row * 17 + 3) % 100;
      const filled = Math.floor(value / 5);
      const bar = "█".repeat(filled) + "·".repeat(20 - filled);
      const label = `worker-${String(row).padStart(2, "0")}`;
      const detail = selected ? `rebuild ${frame}` : `idle ${(row * 31) % 97}s`;
      out += csi(`${screenRow};1H`) + csi("0m") + csi("48;2;18;22;32m");
      out += csi("38;2;150;160;180m") + line(label.padEnd(12), cols);
      out += csi(selected ? "1;38;2;255;190;90m" : "38;2;110;200;140m");
      out += line(bar, cols);
      out += csi("38;2;200;205;215m") + line(` ${String(value).padStart(3)}%  ${detail}`, cols);
      out += csi("0m");
    }
    out += csi(`${rows - 1};1H`) + csi("0m") + csi("48;2;18;22;32m");
    out += csi("38;2;150;160;180m") + line("─".repeat(cols - 1), cols);
    out += csi(`${rows};1H`) + csi("7m") + csi("38;5;51m");
    out += line(` q quit  ↑↓ move  enter open   ${clock}  ${String(frame).padStart(3, "0")} events`, cols);
    out += csi("0m");
    chunks.push(Buffer.from(out, "utf8"));
  }
  return { name: "redraw", cols, rows, chunks };
}

function scrollRecording() {
  const cols = 100;
  const rows = 30;
  const chunks = [];
  const header = [];
  header.push(csi("?25l") + csi("2J") + csi("1;1H"));
  header.push(csi("1;38;5;51m") + line(" MARU LOG — synthetic scroll recording", cols) + csi("0m"));
  header.push(csi("2;1H") + csi("38;5;240m") + line("─".repeat(cols - 1), cols));
  header.push(csi(`3;${rows - 1}r`) + csi(`${rows - 2};1H`));
  chunks.push(Buffer.from(header.join(""), "utf8"));
  for (let index = 0; index < 160; index++) {
    const color = 28 + (index % 6) * 20;
    const text = `line ${String(index).padStart(4, "0")}  ${"abcdefghijklmnopqrstuvwxyz".slice(0, (index * 7) % 26)}  ${(index * 13) % 1000} ms`;
    const chunk = csi(`38;5;${color}m`) + line(text, cols) + csi("0m") + "\r\n";
    chunks.push(Buffer.from(chunk, "utf8"));
  }
  chunks.push(Buffer.from(csi("r") + csi(`${rows};1H`) + csi("0m"), "utf8"));
  return { name: "scroll", cols, rows, chunks };
}

export function buildRecordings() {
  return [redrawRecording(), scrollRecording()];
}

export function recordingJson(recording) {
  return `${JSON.stringify({
    name: recording.name,
    cols: recording.cols,
    rows: recording.rows,
    chunks: recording.chunks.map((chunk) => Buffer.from(chunk).toString("base64")),
  })}\n`;
}

function main(argv) {
  let out = DEFAULT_OUT;
  for (let at = 0; at < argv.length; at++) {
    if (argv[at] === "--out") {
      const value = argv[++at];
      if (!value) throw new Error("--out needs a directory");
      out = path.resolve(value);
    } else {
      throw new Error(`unknown option ${argv[at]}`);
    }
  }
  mkdirSync(out, { recursive: true });
  for (const recording of buildRecordings()) {
    const file = path.join(out, `${recording.name}.json`);
    writeFileSync(file, recordingJson(recording));
    const bytes = recording.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    console.log(`${recording.name}: ${recording.chunks.length} chunks, ${bytes} raw bytes -> ${file}`);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2));
}