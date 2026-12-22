#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIF = { width: 960, fps: 10, colors: 128 };
const VIDEO = { fps: 30, crf: 20, posterQuality: 86 };

function run(args) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${args.join(" ")}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function frameList(frames, end) {
  const lines = [];
  for (const [index, frame] of frames.entries()) {
    const next = frames[index + 1]?.at ?? end;
    const seconds = Math.max(0.001, next - frame.at);
    lines.push(`file '${frame.file}'`, `duration ${seconds.toFixed(3)}`);
  }
  if (frames.length > 0) lines.push(`file '${frames.at(-1).file}'`);
  return `${lines.join("\n")}\n`;
}

export async function typeText(cdp, text, delay = 45) {
  for (const char of text) {
    await cdp.send("Input.insertText", { text: char });
    await sleep(delay);
  }
}

export async function pressEnter(cdp) {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...key,
    text: "\r",
  });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

export function collapseDock() {
  const toggle = document.querySelector(
    ".worker-dock .worker-dock-toggle[aria-expanded='true']",
  );
  toggle?.click();
  return true;
}

export async function recordSharp(cdp, framesDir, play) {
  const frames = [];
  let playing = true;
  const shoot = async () => {
    while (playing) {
      const at = Date.now() / 1000;
      const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 95, optimizeForSpeed: true });
      const file = path.join(framesDir, `${String(frames.length).padStart(5, "0")}.jpg`);
      writeFileSync(file, Buffer.from(data, "base64"));
      frames.push({ file, at });
    }
  };
  const shooting = shoot();
  try {
    await play();
  } finally {
    playing = false;
    await shooting;
  }
  return { frames, end: Date.now() / 1000 };
}

export function encode(frames, end, out, work) {
  const list = path.join(work, "frames.txt");
  writeFileSync(list, frameList(frames, end));
  const input = ["-f", "concat", "-safe", "0", "-i", list];
  run([
    ...input,
    ...["-vf", `fps=${VIDEO.fps},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`],
    ...["-c:v", "libx264", "-preset", "veryslow", "-tune", "animation", "-crf", String(VIDEO.crf)],
    ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"],
    ...["-an", "-movflags", "+faststart", out],
  ]);
  const poster = out.replace(/\.mp4$/, "-poster.webp");
  run(["-sseof", "-0.5", "-i", out, "-frames:v", "1", "-c:v", "libwebp", "-quality", String(VIDEO.posterQuality), poster]);
}

// The README shows the site's demo clip. GitHub plays a GIF in a README, not a committed MP4.
function main() {
  const clip = path.join(root, "apps", "web", "assets", "demo.mp4");
  const out = path.resolve(process.argv[2] ?? path.join(root, "docs", "assets", "demo.gif"));
  const filters = [
    `fps=${GIF.fps},scale=${GIF.width}:-1:flags=lanczos,split[a][b]`,
    `[a]palettegen=max_colors=${GIF.colors}:stats_mode=diff[p]`,
    "[b][p]paletteuse=dither=none:diff_mode=rectangle",
  ];
  run(["-i", clip, "-filter_complex", filters.join(";"), "-loop", "0", out]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
