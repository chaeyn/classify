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
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !context.parentURL ||
      path.extname(specifier) ||
      !(specifier.startsWith("./") || specifier.startsWith("../"))
    ) {
      return nextResolve(specifier, context);
    }
    const candidate = path.resolve(
      path.dirname(fileURLToPath(context.parentURL)),
      `${specifier}.ts`,
    );
    if (!existsSync(candidate)) return nextResolve(specifier, context);
    return nextResolve(`${specifier}.ts`, context);
  },
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.join(root, "apps", "desktop");
const rendererDir = path.join(appDir, "out", "renderer");
const fakeServerModule = path.join(
  appDir,
  "src",
  "main",
  "server",
  "fake-server.ts",
);
const fakeTextModule = path.join(
  appDir,
  "src",
  "renderer",
  "assistant",
  "fakeText.ts",
);

export const SERVER_BOTS = [
  { id: "bench-long", name: "Long Thread" },
  { id: "bench-empty", name: "Empty Chat" },
];
const STARTUP_MESSAGES = 8;
const LONG_REPLY_CHARS = 20_000;
const LONG_REPLY_WORD_MS = 15;

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = {
    runs: 5,
    messages: 600,
    json: null,
    skipBuild: false,
    startupOnly: false,
    only: null,
    blank: false,
  };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--startup-only") options.startupOnly = true;
    else if (arg === "--blank") options.blank = true;
    else if (arg === "--server-only")
      options.only = pickOnly(options, "server");
    else if (arg === "--gateway-only")
      options.only = pickOnly(options, "gateway");
    else if (arg === "--runs") options.runs = positive(argv[++at], "--runs");
    else if (arg === "--messages")
      options.messages = positive(argv[++at], "--messages");
    else if (arg === "--json") options.json = argv[++at] ?? null;
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

function pickOnly(options, backend) {
  if (options.only !== null && options.only !== backend)
    throw new Error("--server-only and --gateway-only exclude each other");
  return backend;
}

function positive(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1)
    throw new Error(`${name} needs a positive whole number`);
  return number;
}

/** @param {number[]} values */
export function median(values) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** @param {number[]} values @param {number} fraction */
export function percentile(values, fraction) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))
  ];
}

export function bundleSizes(dir = rendererDir) {
  const html = readFileSync(path.join(dir, "index.html"), "utf8");
  const assets = path.join(dir, "assets");
  const size = (name) => statSync(path.join(assets, name)).size;
  const referenced = [...html.matchAll(/assets\/([^"']+\.(?:js|css))/g)].map(
    (match) => match[1],
  );
  const all = readdirSync(assets);
  const sum = (names) => names.reduce((total, name) => total + size(name), 0);
  return {
    startupJsKb: kb(sum(referenced.filter((name) => name.endsWith(".js")))),
    startupCssKb: kb(sum(referenced.filter((name) => name.endsWith(".css")))),
    totalJsKb: kb(sum(all.filter((name) => name.endsWith(".js")))),
  };
}

const kb = (bytes) => Math.round(bytes / 102.4) / 10;
const round = (value, digits = 1) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clearCompileCache(home) {
  if (!home) return;
  rmSync(path.join(home, "user-data", "compile-cache"), {
    recursive: true,
    force: true,
  });
}

export function summarizeStartups(cold, startups) {
  const pick = (entries, name) => {
    const values = entries
      .map((entry) => entry[name])
      .filter((value) => value !== null);
    return values.length === 0 ? null : round(median(values), 0);
  };
  const summary = (entries) => ({
    windowShownMs: pick(entries, "windowShown"),
    rendererStartMs: pick(entries, "rendererStart"),
    firstPaintMs: pick(entries, "firstPaint"),
    chatReadyMs: pick(entries, "chatReady"),
  });
  return {
    startups,
    startup: summary(startups),
    coldStartup: summary([cold]),
    coldStartups: [cold],
  };
}

const PRESSURE_PATH = "/proc/pressure/cpu";
export const MIN_FRAMES_PER_SECOND = 50;
export const HARD_MIN_FRAMES_PER_SECOND = 30;
const PRESSURE_LIMIT_MS = 40;
const PRESSURE_WINDOW_MS = 2000;

/** @param {string} raw */
export function parsePressure(raw) {
  const parse = (name) => {
    const match = new RegExp(`^${name}\\s+(.+)$`, "m").exec(raw);
    if (!match) return null;
    const fields = {};
    for (const part of match[1].trim().split(/\s+/)) {
      const [key, value] = part.split("=");
      const number = Number(value);
      if (key && Number.isFinite(number)) fields[key] = number;
    }
    if (fields.total === undefined) return null;
    return {
      avg10: fields.avg10 ?? null,
      avg60: fields.avg60 ?? null,
      avg300: fields.avg300 ?? null,
      totalUs: fields.total,
    };
  };
  const some = parse("some");
  const full = parse("full");
  return some || full ? { some, full } : null;
}

/** @param {{ some?: { totalUs?: number | null } | null } | null} before @param {{ some?: { totalUs?: number | null } | null } | null} after */
export function pressureDeltaMs(before, after) {
  const start = before?.some?.totalUs;
  const end = after?.some?.totalUs;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return round((end - start) / 1000);
}

export function readPressure(file = PRESSURE_PATH) {
  try {
    return parsePressure(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export async function waitForLowPressure({
  limitMs = PRESSURE_LIMIT_MS,
  windowMs = PRESSURE_WINDOW_MS,
  file = PRESSURE_PATH,
  maxWaitMs = 10 * 60 * 1000,
  sleepFn = sleep,
  now = () => performance.now(),
} = {}) {
  const started = now();
  let tries = 0;
  let pressureMs = null;
  for (;;) {
    const before = readPressure(file);
    if (!before) return null;
    await sleepFn(windowMs);
    const after = readPressure(file);
    if (!after) return null;
    tries += 1;
    pressureMs = pressureDeltaMs(before, after);
    if (pressureMs === null) return null;
    if (pressureMs < limitMs) {
      return {
        limitMs,
        windowMs,
        tries,
        waitedMs: round(now() - started, 0),
        pressureMs,
      };
    }
    if (now() - started >= maxWaitMs)
      throw new Error(
        `CPU pressure stayed above ${limitMs} ms in ${windowMs} ms for ${Math.round(now() - started)} ms`,
      );
  }
}

function countFrames(ms) {
  return new Promise((resolve) => {
    const start = performance.now();
    let frames = 0;
    const tick = () => {
      frames += 1;
      const elapsed = performance.now() - start;
      if (elapsed >= ms) resolve({ frames, ms: elapsed });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** @param {{ frames: number, ms: number }} sample @param {number} minimum */
export function frameRate(sample, minimum = MIN_FRAMES_PER_SECOND) {
  const fps = sample.ms > 0 ? (sample.frames / sample.ms) * 1000 : 0;
  return {
    frames: sample.frames,
    ms: round(sample.ms, 0),
    fps: round(fps),
    minimum,
    passed: fps >= minimum,
  };
}

function throttledError(result, minimum) {
  return new Error(
    `display is throttled: ${result.frames} frames in ${result.ms} ms (${result.fps} per second, needs at least ${minimum})`,
  );
}

/** @param {{ frames: number, ms: number }} sample @param {number} minimum */
export function assertFrameRate(sample, minimum = MIN_FRAMES_PER_SECOND) {
  const result = frameRate(sample, minimum);
  if (!result.passed) throw throttledError(result, minimum);
  return result;
}

/** @param {(ms: number) => Promise<{ frames: number, ms: number }>} measure @param {{ ms?: number, minimum?: number, hardMinimum?: number }} options */
export async function evaluateFrameGate(
  measure,
  {
    ms = 3000,
    minimum = MIN_FRAMES_PER_SECOND,
    hardMinimum = HARD_MIN_FRAMES_PER_SECOND,
  } = {},
) {
  let result;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    result = frameRate(await measure(ms), minimum);
    if (result.passed || attempts === 2) break;
  }
  if (result.fps < hardMinimum) throw throttledError(result, minimum);
  return {
    ...result,
    hardMinimum,
    passed: true,
    attempts,
    retried: attempts > 1,
    warning: result.passed
      ? null
      : `display ran below ${minimum} fps: ${result.frames} frames in ${result.ms} ms (${result.fps} per second); continuing above the ${hardMinimum} fps hard floor`,
  };
}

export async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener(
      "error",
      () => reject(new Error(`cannot open ${url}`)),
      {
        once: true,
      },
    );
  });
  let nextId = 0;
  const pending = new Map();
  const handlers = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method) handlers.get(message.method)?.(message.params);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (fn, ...args) => {
    const result = await send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    return result.result.value;
  };
  const metrics = async () => {
    const { metrics: list } = await send("Performance.getMetrics");
    return Object.fromEntries(
      list.map((metric) => [metric.name, metric.value]),
    );
  };
  const on = (method, handler) => handlers.set(method, handler);
  return { send, evaluate, metrics, on, close: () => socket.close() };
}

const BLANK_MAIN = [
  "const { app, BrowserWindow } = require('electron')",
  "const { appendFileSync, mkdirSync } = require('node:fs')",
  "const { join } = require('node:path')",
  "if (process.env.MARU_USER_DATA_DIR) app.setPath('userData', process.env.MARU_USER_DATA_DIR)",
  "app.setName('Classify Bench')",
  "app.whenReady().then(() => {",
  "  const window = new BrowserWindow({ width: 1200, height: 800, show: false })",
  "  window.once('ready-to-show', () => {",
  "    window.show()",
  "    const dir = join(app.getPath('userData'), 'logs')",
  "    mkdirSync(dir, { recursive: true })",
  "    appendFileSync(join(dir, 'blank.log'), `window shown ${Math.round(process.uptime() * 1000)} ms after launch\\n`)",
  "  })",
  "  window.loadURL('about:blank')",
  "})",
  "",
].join("\n");

/** @param {{ messages?: number, query?: Record<string, string>, fake?: boolean, home?: string | null, blank?: boolean }} options */
export async function launch({
  messages = 0,
  query = {},
  fake = true,
  home: profile = null,
  blank = false,
}) {
  const home = profile ?? mkdtempSync(path.join(tmpdir(), "classify-bench-"));
  const userData = path.join(home, "user-data");
  mkdirSync(userData, { recursive: true });
  rmSync(path.join(userData, "logs"), { recursive: true, force: true });
  if (!blank && !existsSync(path.join(userData, "setup-check.json")))
    writeFileSync(
      path.join(userData, "setup-check.json"),
      JSON.stringify({ dismissedAt: 1 }),
    );
  const electron = createRequire(path.join(appDir, "package.json"))("electron");
  const page = pathToFileURL(path.join(rendererDir, "index.html"));
  const search = new URLSearchParams(fake ? { fake: "1", ...query } : query);
  if (fake && messages) search.set("fakeLong", String(messages));
  page.search = search.size > 0 ? `?${search}` : "";
  const tmuxDir = mkdtempSync(path.join(tmpdir(), "classify-bench-tmux-"));
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(MARU_|TMUX)/.test(name)) delete env[name];
  }
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    MARU_USER_DATA_DIR: userData,
    MARU_GATEWAY_URL: "ws://127.0.0.1:9",
    TMUX_TMPDIR: tmuxDir,
    ELECTRON_ENABLE_LOGGING: "1",
  });
  let mainPath = appDir;
  let targetMatch = (entry) =>
    entry.type === "page" && entry.url.includes("index.html");
  if (blank) {
    mainPath = path.join(home, "blank-main.cjs");
    writeFileSync(mainPath, BLANK_MAIN);
    targetMatch = (entry) =>
      entry.type === "page" && entry.url.startsWith("about:blank");
  } else {
    env.ELECTRON_RENDERER_URL = page.href;
  }
  const args = [mainPath, "--remote-debugging-port=0", "--use-mock-keychain"];
  if (process.platform === "linux") {
    args.push("--no-sandbox");
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      args.push("--ozone-platform=headless", "--disable-gpu");
    }
  }
  const startedAt = Date.now();
  const child = spawn(electron, args, {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const close = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        sleep(3000).then(() => child.kill("SIGKILL")),
      ]);
    }
    spawnSync("tmux", ["kill-server"], { env, stdio: "ignore" });
    spawnSync("tmux", ["-L", "maru-term", "kill-server"], { env, stdio: "ignore" });
    rmSync(tmuxDir, { recursive: true, force: true, maxRetries: 3 });
    if (!profile) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(
        () =>
          reject(
            new Error(`Electron did not open a debugging port:\n${stderr}`),
          ),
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
        reject(new Error(`Electron exited with ${code}:\n${stderr}`));
      });
    });
    const http = `http://${new URL(browserUrl).host}/json/list`;
    let target;
    for (let attempt = 0; attempt < 600 && !target; attempt += 1) {
      const list = await fetch(http).then((response) => response.json());
      target = list.find(targetMatch);
      if (!target) await sleep(10);
    }
    if (!target) throw new Error("the main window never appeared");
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send("Performance.enable");
    const targetsUrl = `http://${new URL(browserUrl).host}/json/list`;
    return { cdp, startedAt, userData, close, targetsUrl, pid: child.pid };
  } catch (error) {
    await close();
    throw error;
  }
}

export function pageReady() {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 30_000;
    const check = () => {
      const thread = performance.getEntriesByName("classify:thread-ready")[0];
      const render = performance.getEntriesByName("classify:app-render")[0];
      const composer = document.querySelector(".composer-input");
      if (thread && render && composer) {
        const paint = performance
          .getEntriesByType("paint")
          .find((entry) => entry.name === "first-contentful-paint");
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({
              timeOrigin: performance.timeOrigin,
              appRender: render.startTime,
              firstPaint: paint?.startTime ?? null,
              threadReady: thread.startTime,
              framed: performance.now(),
              bubbles: document.querySelectorAll(".thread [data-message-id]")
                .length,
            }),
          ),
        );
        return;
      }
      if (performance.now() > deadline)
        reject(new Error("chat never became ready"));
      else setTimeout(check, 4);
    };
    check();
  });
}

export function blankReady() {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 30_000;
    const check = () => {
      if (document.readyState === "complete") {
        const paint = performance
          .getEntriesByType("paint")
          .find((entry) => entry.name === "first-contentful-paint");
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({
              timeOrigin: performance.timeOrigin,
              firstPaint: paint?.startTime ?? null,
              framed: performance.now(),
            }),
          ),
        );
        return;
      }
      if (performance.now() > deadline)
        reject(new Error("the blank window never loaded"));
      else setTimeout(check, 4);
    };
    check();
  });
}

function windowShownMs(userData) {
  try {
    const dir = path.join(userData, "logs");
    for (const name of readdirSync(dir)) {
      const match = /window shown (\d+) ms after launch/.exec(
        readFileSync(path.join(dir, name), "utf8"),
      );
      if (match) return Number(match[1]);
    }
  } catch {}
  return null;
}

export async function checkFrameGate(cdp, ms = 3000) {
  return evaluateFrameGate((sampleMs) => cdp.evaluate(countFrames, sampleMs), {
    ms,
  });
}

export async function checkDisplayFrameGate(ms = 3000) {
  const app = await launch({ blank: true });
  try {
    await app.cdp.evaluate(blankReady);
    const gate = await checkFrameGate(app.cdp, ms);
    if (gate.warning) console.warn(gate.warning);
    return gate;
  } finally {
    await app.close();
  }
}

async function measureStartup(profile) {
  const app = await launch({ messages: 0, ...profile });
  try {
    const ready = await app.cdp.evaluate(pageReady);
    const navigation = ready.timeOrigin - app.startedAt;
    return {
      windowShown: windowShownMs(app.userData),
      rendererStart: navigation,
      firstPaint:
        ready.firstPaint === null ? null : navigation + ready.firstPaint,
      chatReady: navigation + ready.framed,
    };
  } finally {
    await app.close();
  }
}

export function switchBot(slot, mac, expectThread) {
  return new Promise((resolve, reject) => {
    const count = (name) => performance.getEntriesByName(name).length;
    const before = {
      ready: count("classify:thread-ready"),
      complete: count("classify:thread-complete"),
    };
    const start = performance.now();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: String(slot),
        code: `Digit${slot}`,
        bubbles: true,
        ctrlKey: !mac,
        metaKey: mac,
        altKey: true,
      }),
    );
    const frames = (done) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => done(performance.now() - start)),
      );
    if (!expectThread) {
      frames((ready) => resolve({ ready, complete: ready }));
      return;
    }
    let ready = null;
    const check = () => {
      if (ready === null && count("classify:thread-ready") > before.ready) {
        ready = -1;
        frames((elapsed) => {
          ready = elapsed;
        });
      }
      if (ready > 0 && count("classify:thread-complete") > before.complete) {
        frames((complete) => resolve({ ready, complete }));
      } else if (performance.now() - start > 30_000) {
        reject(new Error(`bot ${slot} never opened`));
      } else setTimeout(check, 2);
    };
    check();
  });
}

function startFrames() {
  const gaps = [];
  let last = performance.now();
  let live = true;
  const tick = (now) => {
    gaps.push(now - last);
    last = now;
    if (live) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__benchStop = () => {
    live = false;
    return gaps.slice(1);
  };
}

export function waitForStreamEnd() {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    let seen = false;
    let updates = 0;
    let thread = null;
    const observer = new MutationObserver(() => {
      updates += 1;
    });
    let tracked = [];
    const track = (rows) => {
      if (
        rows.length === tracked.length &&
        rows.every((row, index) => row === tracked[index])
      )
        return;
      observer.disconnect();
      for (const row of rows)
        observer.observe(row, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      tracked = rows;
    };
    const check = () => {
      if (!thread || thread.isConnected === false)
        thread = document.querySelector(".thread");
      const rows = [];
      if (thread) {
        const children = thread.children;
        for (
          let index = Math.max(0, children.length - 4);
          index < children.length;
          index += 1
        )
          rows.push(children[index]);
      }
      track(rows);
      let draft = null;
      let progress = null;
      for (const row of rows) {
        if (draft && progress) break;
        const marker = row.querySelector(
          '[data-streaming="true"], .run-progress',
        );
        if (!marker) continue;
        if (marker.getAttribute("data-streaming") === "true") draft = marker;
        else progress = marker;
      }
      if (draft) seen = true;
      if (seen && !draft && !progress) {
        observer.disconnect();
        requestAnimationFrame(() =>
          resolve({ updates, elapsedMs: performance.now() - start }),
        );
      } else if (performance.now() - start > 120_000) {
        observer.disconnect();
        reject(new Error("the fake reply never finished"));
      } else setTimeout(check, 200);
    };
    check();
  });
}

function harnessFloor(durationMs) {
  return new Promise((resolve) => {
    const start = performance.now();
    let updates = 0;
    let checks = 0;
    let thread = null;
    const observer = new MutationObserver(() => {
      updates += 1;
    });
    let tracked = [];
    const track = (rows) => {
      if (
        rows.length === tracked.length &&
        rows.every((row, index) => row === tracked[index])
      )
        return;
      observer.disconnect();
      for (const row of rows)
        observer.observe(row, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      tracked = rows;
    };
    const check = () => {
      if (!thread || thread.isConnected === false)
        thread = document.querySelector(".thread");
      const rows = [];
      if (thread) {
        const children = thread.children;
        for (
          let index = Math.max(0, children.length - 4);
          index < children.length;
          index += 1
        )
          rows.push(children[index]);
      }
      track(rows);
      for (const row of rows)
        row.querySelector('[data-streaming="true"], .run-progress');
      checks += 1;
      const elapsedMs = performance.now() - start;
      if (elapsedMs >= durationMs) {
        observer.disconnect();
        resolve({ updates, checks, elapsedMs });
      } else setTimeout(check, 200);
    };
    check();
  });
}

export function scrollThread(steps) {
  return new Promise((resolve) => {
    const element = document.querySelector(".thread-scroll");
    if (!element) return resolve({ distance: 0 });
    const bottom = element.scrollHeight - element.clientHeight;
    let step = 0;
    const tick = () => {
      step += 1;
      const phase = step <= steps ? 1 - step / steps : (step - steps) / steps;
      element.scrollTop = bottom * phase;
      if (step < steps * 2) requestAnimationFrame(tick);
      else requestAnimationFrame(() => resolve({ distance: bottom * 2 }));
    };
    requestAnimationFrame(tick);
  });
}

function frameStats(gaps) {
  return {
    frames: gaps.length,
    p95FrameMs: round(percentile(gaps, 0.95)),
    maxFrameMs: round(Math.max(0, ...gaps)),
    slowFrames: gaps.filter((gap) => gap > 34).length,
    framesOver50: gaps.filter((gap) => gap > 50).length,
  };
}

function busy(before, after) {
  const ms = (name) => round((after[name] - before[name]) * 1000);
  return {
    taskMs: ms("TaskDuration"),
    scriptMs: ms("ScriptDuration"),
    layoutMs: ms("LayoutDuration"),
    styleMs: ms("RecalcStyleDuration"),
  };
}

/** @param {string} table @param {number} rootPid */
export function treeRssMb(table, rootPid) {
  const rows = table
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number))
    .filter((row) => row.length === 3 && row.every(Number.isFinite));
  const family = new Set([rootPid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, parent] of rows) {
      if (family.has(parent) && !family.has(pid)) {
        family.add(pid);
        grew = true;
      }
    }
  }
  const kb = rows
    .filter(([pid]) => family.has(pid))
    .reduce((total, row) => total + row[2], 0);
  return round(kb / 1024);
}

function processRssMb(pid) {
  if (process.platform === "win32") return null;
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss="], {
    encoding: "utf8",
  });
  return ps.status === 0 ? treeRssMb(ps.stdout, pid) : null;
}

async function heap(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const metrics = await cdp.metrics();
  return {
    heapMb: round(metrics.JSHeapUsedSize / 1024 / 1024),
    nodes: metrics.Nodes,
    listeners: metrics.JSEventListeners,
  };
}

export async function sendFromComposer(cdp) {
  const type = async () => {
    await cdp.evaluate(() =>
      document.querySelector(".composer-input")?.focus(),
    );
    await cdp.send("Input.insertText", { text: "benchmark" });
  };
  const key = {
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  };
  await type();
  let prepared = true;
  return async () => {
    if (!prepared) await type();
    prepared = false;
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  };
}

export function sendThroughBridge(sessionKey) {
  return async (cdp) => async () => {
    const result = await cdp.evaluate(
      (key) =>
        window.classify.assistant.send({
          sessionKey: key,
          text: "benchmark",
          attachments: [],
        }),
      sessionKey,
    );
    if (!result.ok) throw new Error(`send failed: ${result.error}`);
  };
}

async function measureStreamCpu(cdp, send) {
  const before = await cdp.metrics();
  await send();
  const stream = await cdp.evaluate(waitForStreamEnd);
  const after = await cdp.metrics();
  return {
    domUpdates: stream.updates,
    elapsedMs: round(stream.elapsedMs, 0),
    ...busy(before, after),
  };
}

async function measureStreamFrames(cdp, send) {
  await cdp.evaluate(startFrames);
  await send();
  await cdp.evaluate(waitForStreamEnd);
  const frames = await cdp.evaluate(() => window.__benchStop());
  return frameStats(frames);
}

async function measureFloor(cdp, durationMs) {
  const before = await cdp.metrics();
  const result = await cdp.evaluate(harnessFloor, durationMs);
  const after = await cdp.metrics();
  return {
    durationMs: round(result.elapsedMs, 0),
    checks: result.checks,
    domUpdates: result.updates,
    ...busy(before, after),
  };
}

async function measureLongThread(
  messages,
  profile,
  prepareSend,
  longReply = false,
) {
  const app = await launch({ messages, ...profile });
  const mac = process.platform === "darwin";
  const { cdp } = app;
  try {
    const ready = await cdp.evaluate(pageReady);
    const firstOpen = ready.framed - ready.appRender;

    const opens = [];
    for (let round_ = 0; round_ < 5; round_ += 1) {
      await cdp.evaluate(switchBot, 2, mac, false);
      opens.push(await cdp.evaluate(switchBot, 1, mac, true));
    }
    const bubbles = await cdp.evaluate(
      () => document.querySelectorAll(".thread [data-message-id]").length,
    );
    const domNodes = (await heap(cdp)).nodes;

    const send = await prepareSend(cdp);
    const stream = {
      cpu: await measureStreamCpu(cdp, send),
      frames: await measureStreamFrames(cdp, send),
    };
    const longStream = longReply
      ? {
          cpu: await measureStreamCpu(cdp, send),
          frames: await measureStreamFrames(cdp, send),
        }
      : null;

    await cdp.evaluate(startFrames);
    const beforeScroll = await cdp.metrics();
    await cdp.evaluate(scrollThread, 60);
    const scrollFrames = await cdp.evaluate(() => window.__benchStop());
    const afterScroll = await cdp.metrics();

    await sleep(8000);
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    const beforeIdle = await cdp.metrics();
    await sleep(5000);
    const afterIdle = await cdp.metrics();
    const floor = await measureFloor(cdp, stream.cpu.elapsedMs);

    const heapBefore = await heap(cdp);
    const rssMb = processRssMb(app.pid);
    for (let round_ = 0; round_ < 20; round_ += 1) {
      await cdp.evaluate(switchBot, 2, mac, false);
      await cdp.evaluate(switchBot, 1, mac, true);
    }
    const heapAfter = await heap(cdp);

    return {
      messages,
      bubblesInDom: bubbles,
      domNodes,
      firstOpenMs: round(firstOpen),
      reopenMs: round(median(opens.map((open) => open.ready))),
      reopenCompleteMs: round(median(opens.map((open) => open.complete))),
      stream,
      longStream,
      floor,
      scroll: {
        ...busy(beforeScroll, afterScroll),
        ...frameStats(scrollFrames),
      },
      settledIdle: {
        settleMs: 8000,
        windowMs: 5000,
        ...busy(beforeIdle, afterIdle),
      },
      memory: {
        rssMb,
        before: heapBefore,
        after20Switches: heapAfter,
        heapGrowthMb: round(heapAfter.heapMb - heapBefore.heapMb),
        nodeGrowth: heapAfter.nodes - heapBefore.nodes,
        listenerGrowth: heapAfter.listeners - heapBefore.listeners,
      },
    };
  } finally {
    await app.close();
  }
}

export async function loadServerFakes() {
  const [{ FakeClassifyServer }, text] = await Promise.all([
    import(pathToFileURL(fakeServerModule).href),
    import(pathToFileURL(fakeTextModule).href),
  ]);
  return { FakeClassifyServer, text };
}

export function seedServer(server, messages, text) {
  for (const bot of SERVER_BOTS) server.createBot(bot.id, bot.name);
  const conversation = `${SERVER_BOTS[0].id}-main`;
  const questions = text.LONG_THREAD_QUESTIONS;
  const replies = text.LONG_THREAD_REPLIES;
  for (let index = 0; index < messages; index += 1) {
    const pair = Math.floor(index / 2);
    const id = `seed-${index + 1}`;
    if (index % 2 === 0)
      server.addRow({
        kind: "user",
        id,
        conversation,
        turn: null,
        text: `${questions[pair % questions.length]} (#${pair + 1})`,
        attachments: [],
      });
    else
      server.addRow({
        kind: "assistant",
        id,
        conversation,
        turn: null,
        text: replies[pair % replies.length],
        post: "reply",
        attachments: [],
        model: null,
      });
  }
  return conversation;
}

export function replyOfLength(text, chars) {
  const parts = [];
  let length = 0;
  for (let part = 1; length < chars; part += 1) {
    parts.push(`## Part ${part}\n\n${text.LONG_REPLY}`);
    length += parts.at(-1).length + 2;
  }
  return parts.join("\n\n");
}

export function streamReply(
  server,
  turnId,
  reply,
  { startMs = 1600, wordMs = 45 } = {},
) {
  const words = reply.split(" ");
  const message = `reply-${turnId}`;
  return new Promise((resolve) => {
    words.forEach((word, index) =>
      setTimeout(
        () => server.delta(turnId, message, index === 0 ? word : ` ${word}`),
        startMs + index * wordMs,
      ),
    );
    setTimeout(
      () => {
        server.reply(turnId);
        resolve();
      },
      startMs + 200 + words.length * wordMs,
    );
  });
}

export async function pairServer(server) {
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-"));
  try {
    const app = await launch({ fake: false, home });
    try {
      const result = await app.cdp.evaluate(
        (url, code) => window.classify.connection.classifyServer.pair({ url, code }),
        server.url,
        server.issueCode("bench-box"),
      );
      if (!result.ok) throw new Error(`pairing failed: ${result.error}`);
    } finally {
      await app.close();
    }
    return home;
  } catch (error) {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

export function benchReplies(text) {
  return {
    long: { text: text.LONG_REPLY, wordMs: 45 },
    longest: {
      text: replyOfLength(text, LONG_REPLY_CHARS),
      wordMs: LONG_REPLY_WORD_MS,
    },
  };
}

export async function withServer(fakes, messages, work, replies = null) {
  const server = await fakes.FakeClassifyServer.start();
  let home = null;
  try {
    seedServer(server, messages, fakes.text);
    const { long, longest } = benchReplies(fakes.text);
    const queue = replies ?? [long, longest];
    let sends = 0;
    server.onSend = (turn) => {
      const reply = queue[Math.min(sends, queue.length - 1)];
      sends += 1;
      void streamReply(server, turn.id, reply.text, { wordMs: reply.wordMs });
    };
    home = await pairServer(server);
    return await work({ fake: false, home });
  } finally {
    await server.close();
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function measureStartups(runs, profile, { clearCache = false } = {}) {
  if (clearCache) clearCompileCache(profile.home);
  const cold = await measureStartup(profile);
  process.stdout.write("c");
  const startups = [];
  for (let run = 0; run < runs; run += 1) {
    startups.push(await measureStartup(profile));
    process.stdout.write(".");
  }
  process.stdout.write("\n");
  return summarizeStartups(cold, startups);
}

async function withPressure(measure) {
  const wait = await waitForLowPressure();
  const before = readPressure();
  const result = await measure();
  const after = readPressure();
  return {
    ...result,
    pressure: {
      wait,
      before,
      after,
      duringMs: pressureDeltaMs(before, after),
    },
  };
}

async function measureGateway(options) {
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-"));
  try {
    return await withPressure(async () => {
      console.log(
        `\n==> Gateway bot: startup (${options.runs} launches, fake mode)`,
      );
      const { startup, startups, coldStartup, coldStartups } =
        await measureStartups(options.runs, { home });
      if (options.startupOnly)
        return { startup, startups, coldStartup, coldStartups, thread: null };
      console.log(
        `==> Gateway bot: long thread (${options.messages} messages)`,
      );
      return {
        startup,
        startups,
        coldStartup,
        coldStartups,
        thread: await measureLongThread(options.messages, {}, sendFromComposer),
      };
    });
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function measureServer(options) {
  const fakes = await loadServerFakes();
  return withPressure(async () => {
    console.log(
      `\n==> Server bot: startup (${options.runs} launches, fake Classify Server)`,
    );
    const { startup, startups, coldStartup, coldStartups } = await withServer(
      fakes,
      STARTUP_MESSAGES,
      (profile) => measureStartups(options.runs, profile, { clearCache: true }),
    );
    if (options.startupOnly)
      return { startup, startups, coldStartup, coldStartups, thread: null };
    console.log(`==> Server bot: long thread (${options.messages} messages)`);
    const { long, longest } = benchReplies(fakes.text);
    const thread = await withServer(
      fakes,
      options.messages,
      (profile) =>
        measureLongThread(
          options.messages,
          profile,
          sendThroughBridge(`agent:${SERVER_BOTS[0].id}:main`),
          true,
        ),
      [long, long, longest, longest],
    );
    return { startup, startups, coldStartup, coldStartups, thread };
  });
}

async function measureBlankStartup() {
  const app = await launch({ blank: true });
  try {
    const ready = await app.cdp.evaluate(blankReady);
    const navigation = ready.timeOrigin - app.startedAt;
    return {
      windowShown: windowShownMs(app.userData),
      rendererStart: navigation,
      firstPaint:
        ready.firstPaint === null ? null : navigation + ready.firstPaint,
      chatReady: navigation + ready.framed,
      rssMb: processRssMb(app.pid),
    };
  } finally {
    await app.close();
  }
}

async function measureBlank(options) {
  return withPressure(async () => {
    console.log(`\n==> Blank Electron window (${options.runs} launches)`);
    const startups = [];
    for (let run = 0; run < options.runs; run += 1) {
      startups.push(await measureBlankStartup());
      process.stdout.write(".");
    }
    process.stdout.write("\n");
    const pick = (name, digits = 0) =>
      round(
        median(
          startups
            .map((entry) => entry[name])
            .filter((value) => value !== null),
        ),
        digits,
      );
    return {
      startups,
      startup: {
        windowShownMs: pick("windowShown"),
        rendererStartMs: pick("rendererStart"),
        firstPaintMs: pick("firstPaint"),
        chatReadyMs: pick("chatReady"),
        rssMb: pick("rssMb", 1),
      },
    };
  });
}

function needsXvfb() {
  return (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  );
}

const ms = (value) => (Number.isFinite(value) ? `${value} ms` : "n/a");
const LABEL_WIDTH = 44;
const COLUMN_WIDTH = 26;

const STARTUP_ROWS = [
  ["renderer starts loading", (startup) => ms(startup.rendererStartMs)],
  ["first contentful paint", (startup) => ms(startup.firstPaintMs)],
  [
    "window shown (main-process uptime)",
    (startup) => ms(startup.windowShownMs),
  ],
  [
    "chat interactive (thread + composer)",
    (startup) => ms(startup.chatReadyMs),
  ],
];

const threadSections = (messages) => [
  [
    `Long thread (${messages} messages)`,
    [
      ["message rows in the DOM", (thread) => String(thread.bubblesInDom)],
      ["DOM nodes", (thread) => String(thread.domNodes)],
      ["first open after app render", (thread) => ms(thread.firstOpenMs)],
      ["reopen: latest messages on screen", (thread) => ms(thread.reopenMs)],
      ["reopen: whole thread mounted", (thread) => ms(thread.reopenCompleteMs)],
    ],
  ],
  [
    "Streaming a long reply into that thread",
    [
      ["main-thread busy", (thread) => ms(thread.stream.cpu.taskMs)],
      [
        "  script / layout / style",
        (thread) =>
          `${thread.stream.cpu.scriptMs} / ${thread.stream.cpu.layoutMs} / ${thread.stream.cpu.styleMs} ms`,
      ],
      [
        "frames slower than 34 ms",
        (thread) =>
          `${thread.stream.frames.slowFrames} of ${thread.stream.frames.frames}`,
      ],
      [
        "p95 / worst frame",
        (thread) =>
          `${thread.stream.frames.p95FrameMs} / ${thread.stream.frames.maxFrameMs} ms`,
      ],
      ["harness floor, no reply", (thread) => ms(thread.floor.taskMs)],
    ],
  ],
  [
    `Streaming a ${LONG_REPLY_CHARS / 1000}k-character reply into that thread`,
    [
      ["main-thread busy", (thread) => ms(thread.longStream?.cpu.taskMs)],
      [
        "frames slower than 50 ms",
        (thread) =>
          thread.longStream
            ? `${thread.longStream.frames.framesOver50} of ${thread.longStream.frames.frames}`
            : "n/a",
      ],
      [
        "p95 / worst frame",
        (thread) =>
          thread.longStream
            ? `${thread.longStream.frames.p95FrameMs} / ${thread.longStream.frames.maxFrameMs} ms`
            : "n/a",
      ],
    ],
  ],
  [
    "Scrolling the thread top to bottom",
    [
      ["main-thread busy", (thread) => ms(thread.scroll.taskMs)],
      [
        "  layout / style",
        (thread) => `${thread.scroll.layoutMs} / ${thread.scroll.styleMs} ms`,
      ],
      [
        "p95 / worst frame",
        (thread) =>
          `${thread.scroll.p95FrameMs} / ${thread.scroll.maxFrameMs} ms`,
      ],
    ],
  ],
  [
    "Idle and memory",
    [
      [
        "renderer busy during settled 5 s idle",
        (thread) => ms(thread.settledIdle.taskMs),
      ],
      ["JS heap", (thread) => `${thread.memory.before.heapMb} MB`],
      [
        "memory of all app processes (RSS)",
        (thread) =>
          thread.memory.rssMb === null ? "n/a" : `${thread.memory.rssMb} MB`,
      ],
      [
        "heap growth after 20 bot switches",
        (thread) => `${thread.memory.heapGrowthMb} MB`,
      ],
      [
        "DOM node / listener growth",
        (thread) =>
          `${thread.memory.nodeGrowth} / ${thread.memory.listenerGrowth}`,
      ],
    ],
  ],
];

function line(label, values) {
  return `  ${label.padEnd(LABEL_WIDTH)} ${values
    .map((value) => value.padEnd(COLUMN_WIDTH))
    .join(" ")}`.trimEnd();
}

export function reportLines({ bundle, columns, messages }) {
  const startupLines = (title, startupOf) => [
    title,
    ...STARTUP_ROWS.map(([label, value]) =>
      line(
        label,
        columns.map((column) => value(startupOf(column))),
      ),
    ),
  ];
  const lines = ["Classify desktop benchmark (median; lower is better)", ""];
  if (bundle) {
    lines.push(
      "Bundle",
      line("startup JS", [`${bundle.startupJsKb} kB`]),
      line("startup CSS", [`${bundle.startupCssKb} kB`]),
      line("all JS chunks", [`${bundle.totalJsKb} kB`]),
      "",
    );
  }
  lines.push(
    line(
      "",
      columns.map((column) => column.label),
    ),
    ...startupLines(
      "Startup, warm launch (median; from process launch)",
      (column) => column.startup,
    ),
    ...startupLines(
      "Startup, cold launch (first launch; from process launch)",
      (column) => column.coldStartup ?? {},
    ),
  );
  if (columns.every((column) => column.thread === null)) return lines;
  for (const [title, rows] of threadSections(messages)) {
    lines.push(title);
    for (const [label, value] of rows)
      lines.push(
        line(
          label,
          columns.map((column) =>
            column.thread === null ? "n/a" : value(column.thread),
          ),
        ),
      );
  }
  return lines;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (needsXvfb()) {
    const probe = spawnSync("sh", ["-c", "command -v xvfb-run"]);
    if (probe.status !== 0)
      throw new Error("no display: install xvfb (xvfb-run) or set DISPLAY");
    const result = spawnSync(
      "xvfb-run",
      [
        "-a",
        "-s",
        "-screen 0 1440x900x24",
        process.execPath,
        ...process.execArgv,
        ...process.argv.slice(1),
      ],
      { stdio: "inherit" },
    );
    process.exit(result.status ?? 1);
  }
  if (
    !options.blank &&
    (!options.skipBuild || !existsSync(path.join(rendererDir, "index.html")))
  ) {
    console.log("==> building apps/desktop");
    const build = spawnSync(
      "npm",
      ["run", "build", "-w", "@chaeyn/classify-desktop"],
      {
        cwd: root,
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    if (build.status) process.exit(build.status);
  }

  const bundle = options.blank ? null : bundleSizes();
  const frameGate = await checkDisplayFrameGate();
  if (options.blank) {
    const blank = await measureBlank(options);
    console.log("");
    console.log("Classify desktop benchmark (median; lower is better)");
    console.log("");
    console.log("Blank Electron window");
    console.log("Startup (from process launch)");
    console.log(
      line("renderer starts loading", [ms(blank.startup.rendererStartMs)]),
    );
    console.log(
      line("first contentful paint", [ms(blank.startup.firstPaintMs)]),
    );
    console.log(
      line("window shown (main-process uptime)", [
        ms(blank.startup.windowShownMs),
      ]),
    );
    console.log(
      line("interactive (two frames after load)", [
        ms(blank.startup.chatReadyMs),
      ]),
    );
    console.log(
      line("memory of all app processes (RSS)", [
        blank.startup.rssMb === null ? "n/a" : `${blank.startup.rssMb} MB`,
      ]),
    );
    if (options.json) {
      writeFileSync(
        options.json,
        `${JSON.stringify({ frameGate, blank }, null, 2)}\n`,
      );
      console.log(`\nwrote ${options.json}`);
    }
    return;
  }
  const gateway =
    options.only === "server" ? null : await measureGateway(options);
  const server =
    options.only === "gateway" ? null : await measureServer(options);
  const columns = [
    ...(gateway ? [{ label: "Gateway bot", ...gateway }] : []),
    ...(server ? [{ label: "Server bot", ...server }] : []),
  ];

  console.log("");
  for (const text of reportLines({
    bundle,
    columns,
    messages: options.messages,
  }))
    console.log(text);

  if (options.json) {
    writeFileSync(
      options.json,
      `${JSON.stringify(
        {
          bundle,
          startup: gateway?.startup ?? null,
          startups: gateway?.startups ?? null,
          coldStartup: gateway?.coldStartup ?? null,
          coldStartups: gateway?.coldStartups ?? null,
          frameGate,
          thread: gateway?.thread ?? null,
          pressure: gateway?.pressure ?? null,
          server,
        },
        null,
        2,
      )}\n`,
    );
    console.log(`\nwrote ${options.json}`);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
