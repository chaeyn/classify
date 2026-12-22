#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "./bench-desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererDir = path.join(root, "apps", "desktop", "out", "renderer");

export const WINDOW = { width: 1280, height: 800 };
const GIF = { width: 960, fps: 12, colors: 128 };
const VIDEO = { fps: 30, crf: 20, posterQuality: 86 };
const MAC_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

function findChrome(env = process.env, home = homedir()) {
  if (env.MARU_DEMO_CHROME) return env.MARU_DEMO_CHROME;
  const cache = path.join(home, ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  for (const dir of readdirSync(cache).sort().reverse()) {
    if (!dir.startsWith("chromium_headless_shell-")) continue;
    for (const sub of readdirSync(path.join(cache, dir))) {
      const bin = path.join(cache, dir, sub, "chrome-headless-shell");
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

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

function serve(dir) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const file = path.join(dir, decodeURIComponent(url.pathname));
    if (
      !file.startsWith(dir) ||
      !existsSync(file) ||
      statSync(file).isDirectory()
    ) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
    });
    response.end(readFileSync(file));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server)),
  );
}

async function openChrome(chrome, profile) {
  const child = spawn(
    chrome,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${WINDOW.width},${WINDOW.height}`,
      "--hide-scrollbars",
      "--no-first-run",
      "--force-color-profile=srgb",
      "--lang=en-US",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const browserUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(
      () =>
        reject(new Error(`Chromium did not open a debugging port:\n${stderr}`)),
      30_000,
    );
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[1]);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited with ${code}:\n${stderr}`));
    });
  });
  const list = await fetch(`http://${new URL(browserUrl).host}/json/list`).then(
    (response) => response.json(),
  );
  const target = list.find((entry) => entry.type === "page");
  const cdp = await connect(target.webSocketDebuggerUrl);
  return { child, cdp };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function waitFor(selectorOrText) {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 15_000;
    const check = () => {
      const found = selectorOrText.startsWith("text=")
        ? document.body.innerText.includes(selectorOrText.slice(5))
        : document.querySelector(selectorOrText);
      if (found) resolve(true);
      else if (performance.now() > deadline)
        reject(new Error(`never appeared: ${selectorOrText}`));
      else setTimeout(check, 20);
    };
    check();
  });
}

function clickBot(name) {
  const button = [...document.querySelectorAll(".sidebar button")].find((el) =>
    (el.getAttribute("aria-label") || "").startsWith(name),
  );
  if (!button) throw new Error(`no bot ${name}`);
  button.click();
  return true;
}

function closeRail() {
  if (document.querySelector(".assistant[data-rail='open']"))
    document
      .querySelector(".titlebar [aria-controls='bot-info-rail']")
      ?.click();
  return true;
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

function expandTrace() {
  const toggle = [...document.querySelectorAll(".thread-scroll button")]
    .filter((button) => (button.textContent || "").startsWith("Worked for"))
    .at(-1);
  if (!toggle) throw new Error("no work trace");
  toggle.click();
  toggle.scrollIntoView({ block: "start", behavior: "smooth" });
  return true;
}

export function collapseDock() {
  const toggle = document.querySelector(
    ".worker-dock .worker-dock-toggle[aria-expanded='true']",
  );
  toggle?.click();
  return true;
}

function expandSteps() {
  const toggle = [...document.querySelectorAll(".work-step-group-toggle")].at(
    -1,
  );
  toggle?.click();
  return true;
}

const STORY = [
  { wait: ".thread-scroll .draft-card", hold: 1800 },
  { eval: [clickBot, "Dev"], wait: ".composer-input", hold: 700 },
  { eval: [closeRail], hold: 200 },
  { focus: ".composer-input" },
  { type: "Why does checkout.spec.ts fail one run in ten?" },
  { hold: 300 },
  { enter: true, wait: "text=one-line fix" },
  { wait: "text=Worked for", hold: 900 },
  { eval: [collapseDock], hold: 400 },
  { eval: [expandTrace], wait: ".work-step-group-toggle", hold: 500 },
  { eval: [expandSteps], hold: 2600 },
  { eval: [clickBot, "Chief"], wait: ".thread-scroll .draft-card", hold: 2400 },
];

async function tell(cdp, story) {
  for (const step of story) {
    if (step.eval) await cdp.evaluate(...step.eval);
    if (step.focus)
      await cdp.evaluate((selector) => {
        document.querySelector(selector).focus();
        return true;
      }, step.focus);
    if (step.type) await typeText(cdp, step.type);
    if (step.enter) await pressEnter(cdp);
    if (step.wait) await cdp.evaluate(waitFor, step.wait);
    if (step.hold) await sleep(step.hold);
  }
}

export async function record(cdp, framesDir, play) {
  const frames = [];
  const onFrame = async ({ data, metadata, sessionId }) => {
    const file = path.join(
      framesDir,
      `${String(frames.length).padStart(5, "0")}.jpg`,
    );
    frames.push({ file, at: metadata.timestamp });
    writeFileSync(file, Buffer.from(data, "base64"));
    await cdp.send("Page.screencastFrameAck", { sessionId });
  };
  cdp.on("Page.screencastFrame", onFrame);
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: WINDOW.width,
    maxHeight: WINDOW.height,
    everyNthFrame: 1,
  });
  await play();
  await cdp.send("Page.stopScreencast");
  return { frames, end: Date.now() / 1000 };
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
  const run = (args) => {
    const result = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], {
      stdio: "inherit",
    });
    if (result.status !== 0)
      throw new Error(`ffmpeg failed: ${args.join(" ")}`);
  };
  if (path.extname(out) === ".mp4") {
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
    return;
  }
  const filters = `fps=${GIF.fps},scale=${GIF.width}:-1:flags=lanczos`;
  const palette = path.join(work, "palette.png");
  run([
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-vf",
    `${filters},palettegen=max_colors=${GIF.colors}:stats_mode=diff`,
    palette,
  ]);
  run([
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-i",
    palette,
    "-lavfi",
    `${filters}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
    "-loop",
    "0",
    out,
  ]);
}

async function main() {
  const out = path.resolve(
    process.argv[2] ?? path.join(root, "docs", "assets", "demo.gif"),
  );
  if (!existsSync(path.join(rendererDir, "index.html")))
    throw new Error(
      "Build the desktop app first: npm run build -w @chaeyn/maru-desktop",
    );
  const chrome = findChrome();
  if (!chrome)
    throw new Error(
      "No Chromium headless shell found. Set MARU_DEMO_CHROME to a Chromium binary.",
    );
  const work = mkdtempSync(path.join(tmpdir(), "maru-demo-gif-"));
  const framesDir = path.join(work, "frames");
  mkdirSync(framesDir);
  const server = await serve(rendererDir);
  const { child, cdp } = await openChrome(chrome, path.join(work, "profile"));
  try {
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setUserAgentOverride", {
      userAgent: MAC_AGENT,
      platform: "MacIntel",
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      ...WINDOW,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }],
    });
    const { port } = server.address();
    await cdp.send("Page.navigate", {
      url: `http://127.0.0.1:${port}/index.html?fake=demo`,
    });
    await cdp.evaluate(waitFor, ".composer-input");
    await cdp.evaluate(closeRail);
    await sleep(500);
    const { frames, end } = await record(cdp, framesDir, () => tell(cdp, STORY));
    mkdirSync(path.dirname(out), { recursive: true });
    encode(frames, end, out, work);
    console.log(
      `${out}: ${frames.length} frames, ${(statSync(out).size / 1024).toFixed(0)} KiB`,
    );
  } finally {
    child.kill("SIGKILL");
    server.close();
    if (!process.env.MARU_DEMO_KEEP)
      rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    else console.log(`frames kept in ${work}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
