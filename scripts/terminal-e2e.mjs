#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "./bench-desktop.mjs";
import { createServer as createNetServer } from "node:net";
import { pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.join(root, "apps", "desktop");
const classifyBin = path.join(root, "apps", "server", "dist", "cli", "bin.js");
const protocolState = path.join(
  root,
  "packages",
  "protocol",
  "dist",
  "terminal-state",
  "index.js",
);
const ENDED = "This terminal ended when Classify quit.";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SAME_ACTION_GUARD_MS = 50;

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = { skipBuild: false, app: null, listDelay: 6, mode: "all" };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--app") {
      const value = argv[++at];
      if (!value) throw new Error("--app needs a path");
      options.app = path.resolve(value);
    } else if (arg === "--list-delay") {
      const value = Number(argv[++at]);
      if (!Number.isFinite(value) || value < 0)
        throw new Error("--list-delay needs seconds");
      options.listDelay = value;
    } else if (arg === "--mode") {
      const value = argv[++at];
      if (value !== "raw" && value !== "state" && value !== "all")
        throw new Error("--mode needs raw, state, or all");
      options.mode = value;
    } else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

export function tmuxSupported(versionLine) {
  const match = /tmux (?:next-)?(\d+)\.(\d+)/.exec(versionLine);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 3 || (major === 3 && minor >= 2);
}

export function tmuxShim({ realTmux, flag, log, delaySeconds }) {
  const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;
  return `#!/bin/sh
case " $* " in *" list-"*) listing=1;; *) listing=0;; esac
if [ "$listing" = 1 ] && [ -f ${quote(flag)} ]; then sleep ${delaySeconds}; fi
${quote(realTmux)} "$@"
status=$?
if [ "$listing" = 1 ]; then echo list >> ${quote(log)}; fi
exit $status
`;
}

function setUp(listDelay) {
  const realTmux = spawnSync("sh", ["-c", "command -v tmux"], {
    encoding: "utf8",
  }).stdout.trim();
  if (!realTmux) throw new Error("tmux is not installed");
  const version = spawnSync(realTmux, ["-V"], { encoding: "utf8" }).stdout;
  if (!tmuxSupported(version))
    throw new Error(`needs tmux 3.2 or newer, found ${version.trim()}`);
  const home = mkdtempSync(path.join(tmpdir(), "classify-term-e2e-"));
  const socketDir = mkdtempSync("/tmp/classify-e2e-");
  const shimDir = path.join(home, "shim");
  mkdirSync(shimDir);
  const flag = path.join(home, "slow-listing");
  const log = path.join(home, "listings.log");
  writeFileSync(
    path.join(shimDir, "tmux"),
    tmuxShim({ realTmux, flag, log, delaySeconds: listDelay }),
  );
  chmodSync(path.join(shimDir, "tmux"), 0o755);
  const userData = path.join(home, "user-data");
  mkdirSync(userData, { recursive: true });
  writeFileSync(
    path.join(userData, "setup-check.json"),
    JSON.stringify({ dismissedAt: 1 }),
  );
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(MARU_|TMUX)/.test(name)) delete env[name];
  }
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    MARU_USER_DATA_DIR: userData,
    MARU_GATEWAY_URL: "ws://127.0.0.1:9",
    TMUX_TMPDIR: socketDir,
    PATH: `${shimDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    SHELL: "/bin/sh",
    ELECTRON_ENABLE_LOGGING: "1",
  });
  const tmux = (...args) =>
    spawnSync(realTmux, args, { encoding: "utf8", env });
  const listings = () => {
    try {
      return readFileSync(log, "utf8").split("\n").filter(Boolean).length;
    } catch {
      return 0;
    }
  };
  return {
    home,
    userData,
    env,
    tmux,
    listings,
    slow: (on) =>
      on ? writeFileSync(flag, "") : rmSync(flag, { force: true }),
    tearDown: () => {
      tmux("kill-server");
      rmSync(home, { recursive: true, force: true, maxRetries: 3 });
      rmSync(socketDir, { recursive: true, force: true });
    },
  };
}

async function launch(world, app) {
  const electron = createRequire(path.join(appDir, "package.json"))("electron");
  const args = ["--remote-debugging-port=0", "--use-mock-keychain"];
  if (process.platform === "linux") args.push("--no-sandbox");
  const child = spawn(app ?? electron, app ? args : [appDir, ...args], {
    env: world.env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  const browserUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no debugging port:\n${stderr}`)),
      30_000,
    );
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`app exited with ${code}:\n${stderr}`));
    });
  });
  const list = `http://${new URL(browserUrl).host}/json/list`;
  let target;
  for (let attempt = 0; attempt < 300 && !target; attempt += 1) {
    target = (await fetch(list).then((r) => r.json())).find(
      (entry) => entry.type === "page" && entry.url.includes("index.html"),
    );
    if (!target) await sleep(50);
  }
  if (!target) throw new Error("the main window never appeared");
  const cdp = await connect(target.webSocketDebuggerUrl);
  const errors = [];
  await cdp.send("Runtime.enable");
  const events = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) =>
    events.addEventListener("open", resolve, { once: true }),
  );
  events.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown")
      errors.push(
        message.params.exceptionDetails.exception?.description ??
          message.params.exceptionDetails.text,
      );
  });
  events.send(JSON.stringify({ id: 1, method: "Runtime.enable" }));
  const close = async () => {
    events.close();
    cdp.close();
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        sleep(5000).then(() => child.kill("SIGKILL")),
      ]);
    }
  };
  return { cdp, errors, close };
}

function terminalPanes() {
  return [...document.querySelectorAll("[data-pane-id]")]
    .filter((pane) => !pane.querySelector("[data-pane-id]"))
    .map((pane) => ({
      id: pane.getAttribute("data-pane-id"),
      text: (pane.closest(".workspace-tabs") ?? pane).innerText,
      canvas: Boolean(pane.querySelector("canvas")),
    }));
}

async function waitFor(cdp, what, test, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await cdp.evaluate(terminalPanes);
    if (test(last)) return last;
    await sleep(100);
  }
  throw new Error(`${what}: timed out; panes: ${JSON.stringify(last)}`);
}

async function waitForListings(world, count, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (world.listings() < count) {
    if (Date.now() > deadline) throw new Error("the runs listing never came");
    await sleep(50);
  }
  await sleep(300);
}

function slowListings(world) {
  const log = path.join(world.userData, "logs", "main.log");
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.includes("listing took")).length;
}

async function waitForSlowListing(world, count, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (slowListings(world) <= count) {
    if (Date.now() > deadline) throw new Error("the stalled listing never came back");
    await sleep(100);
  }
}

async function press(cdp, key, mac, shift = false) {
  const modifiers = (mac ? 4 : 2) | (shift ? 8 : 0);
  const digit = /^[0-9]$/.test(key);
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key: shift ? key.toUpperCase() : key,
      code: digit ? `Digit${key}` : `Key${key.toUpperCase()}`,
      windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
      modifiers,
    });
}

async function pressNamedKey(cdp, key, windowsVirtualKeyCode, text) {
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key,
      code: key,
      windowsVirtualKeyCode,
      ...(type === "keyDown" && text ? { text } : {}),
    });
}

function closeDialogState() {
  const dialog = document.querySelector("[role='dialog']");
  if (!dialog) return null;
  const active = document.activeElement;
  return {
    title: dialog.querySelector(".runs-dialog-title")?.textContent?.trim() ?? "",
    activeTag: active?.tagName ?? "",
    activeText: active?.textContent?.trim() ?? "",
  };
}

async function waitForDialog(cdp, expectedOpen, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await cdp.evaluate(closeDialogState);
    if (Boolean(last) === expectedOpen) return last;
    await sleep(50);
  }
  throw new Error(
    `dialog ${expectedOpen ? "open" : "closed"} timed out; last: ${JSON.stringify(last)}`,
  );
}

function clickButton(label, selector) {
  const button = [...document.querySelectorAll(selector)].find((element) =>
    element.textContent.trim().startsWith(label),
  );
  button?.click();
  return Boolean(button);
}

const live = (pane) => pane.canvas && /\bLive\b/.test(pane.text);

function terminalCentre() {
  const canvas = document.querySelector("[data-pane-id] canvas");
  if (!canvas) return null;
  const box = canvas.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

async function typeAndSee(world, cdp, marker) {
  const centre = await cdp.evaluate(terminalCentre);
  if (!centre) throw new Error("no terminal canvas to type into");
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp.send("Input.dispatchMouseEvent", {
      type,
      ...centre,
      button: "left",
      clickCount: 1,
    });
  for (const char of `echo ${marker}-$((6*7))`) {
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: char,
      text: char,
    });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: char });
  }
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      ...(type === "keyDown" ? { text: "\r" } : {}),
    });
  const deadline = Date.now() + 10_000;
  let screen = "";
  while (Date.now() < deadline) {
    screen = world.tmux("capture-pane", "-p", "-t", "maru-term:").stdout ?? "";
    if (screen.includes(`${marker}-42`)) return;
    await sleep(100);
  }
  throw new Error(
    `typed "${marker}" but the shell never printed it; tmux shows:\n${screen.trim()}`,
  );
}

async function run(options) {
  const mac = process.platform === "darwin";
  const world = setUp(options.listDelay);
  const steps = [];
  const step = async (name, fn) => {
    try {
      await fn();
      steps.push({ name, ok: true });
      console.log(`  ok    ${name}`);
    } catch (error) {
      steps.push({ name, ok: false });
      console.log(
        `  FAIL  ${name}\n        ${String(error.message ?? error)
          .split("\n")
          .join("\n        ")}`,
      );
    }
  };
  const soon = Math.max(1000, options.listDelay * 1000 - 1000);
  try {
    let app = await launch(world, options.app);
    await waitForListings(world, 1, 30_000);
    await step(
      "New terminal from Cmd/Ctrl+T goes live with a slow listing",
      async () => {
        world.slow(true);
        await press(app.cdp, "t", mac);
        await waitFor(
          app.cdp,
          "New pane picker",
          (panes) => panes.some((pane) => pane.text.includes("Open a shell")),
          5000,
        );
        if (
          !(await app.cdp.evaluate(
            clickButton,
            "New terminal",
            ".pane-new-option",
          ))
        )
          throw new Error("no New terminal option");
        await waitFor(
          app.cdp,
          "a live terminal pane",
          (panes) => panes.some(live),
          soon,
        );
        const panes = await app.cdp.evaluate(terminalPanes);
        if (panes.some((pane) => pane.text.includes(ENDED)))
          throw new Error(`a pane says "${ENDED}"`);
      },
    );
    await step("typing runs in that shell (node-pty loaded)", () =>
      typeAndSee(world, app.cdp, "classify-e2e-first"),
    );
    world.slow(false);
    await app.close();
    if (app.errors.length)
      console.log(`  page errors: ${app.errors.join("\n")}`);

    world.tmux("kill-server");
    const before = world.listings();
    app = await launch(world, options.app);
    let stalled = 0;
    await step(
      "after a relaunch the pane starts collapsed and shows the ended terminal when opened",
      async () => {
        await waitForListings(world, before + 1, 30_000);
        const deadline = Date.now() + 10_000;
        let collapsed = false;
        while (Date.now() < deadline) {
          collapsed = await app.cdp.evaluate(() =>
            Boolean(document.querySelector(".workspace[data-side-collapsed='true']")),
          );
          if (collapsed) break;
          await sleep(100);
        }
        if (!collapsed) throw new Error("expected restored tab pane to start collapsed");
        await press(app.cdp, "1", mac);
        await waitFor(
          app.cdp,
          "the ended pane",
          (panes) => panes.some((pane) => pane.text.includes(ENDED)),
          10_000,
        );
      },
    );
    await step(
      "its New terminal button opens a live terminal with a slow listing",
      async () => {
        stalled = slowListings(world);
        world.slow(true);
        if (
          !(await app.cdp.evaluate(
            clickButton,
            "New terminal",
            ".pane-unavailable button",
          ))
        )
          throw new Error("no New terminal button in the ended pane");
        await waitFor(
          app.cdp,
          "a live terminal pane",
          (panes) =>
            panes.some(live) &&
            !panes.some((pane) => pane.text.includes(ENDED)),
          soon,
        );
      },
    );
    await step("typing runs in the new shell", () =>
      typeAndSee(world, app.cdp, "classify-e2e-second"),
    );
    await step(
      "Cmd/Ctrl+Shift+W close dialog focuses Close terminal, Escape cancels, Enter closes",
      async () => {
        world.slow(false);
        await waitForSlowListing(world, stalled, 20_000);
        const afterListing = await app.cdp.evaluate(terminalPanes);
        if (!afterListing.some(live) || afterListing.some((pane) => pane.text.includes(ENDED)))
          throw new Error(
            `a listing that timed out ended the live terminal: ${JSON.stringify(afterListing)}`,
          );
        const firstAt = Date.now();
        await press(app.cdp, "w", mac, !mac);
        const first = await waitForDialog(app.cdp, true, 5000);
        if (first.activeTag !== "BUTTON" || first.activeText !== "Close terminal")
          throw new Error(`expected Close terminal focused, got ${JSON.stringify(first)}`);
        await pressNamedKey(app.cdp, "Escape", 27);
        await waitForDialog(app.cdp, false, 5000);
        const afterEsc = await app.cdp.evaluate(terminalPanes);
        if (!afterEsc.some(live))
          throw new Error("Escape closed the terminal instead of cancelling");

        await sleep(Math.max(0, firstAt + SAME_ACTION_GUARD_MS * 2 - Date.now()));
        await press(app.cdp, "w", mac, !mac);
        const second = await waitForDialog(app.cdp, true, 5000);
        if (second.activeTag !== "BUTTON" || second.activeText !== "Close terminal")
          throw new Error(`expected Close terminal focused, got ${JSON.stringify(second)}`);
        await pressNamedKey(app.cdp, "Enter", 13, "\r");
        await waitForDialog(app.cdp, false, 5000);
        await waitFor(
          app.cdp,
          "terminal pane closed after Enter",
          (panes) => !panes.some(live),
          5000,
        );
      },
    );
    await app.close();
    if (app.errors.length) {
      steps.push({ name: "no page errors", ok: false });
      console.log(`  FAIL  page errors:\n${app.errors.join("\n")}`);
    }
  } finally {
    const log = path.join(world.userData, "logs", "main.log");
    if (steps.some((s) => !s.ok) && existsSync(log))
      console.log(`\nmain.log:\n${readFileSync(log, "utf8")}`);
    world.tearDown();
  }
  return steps.every((s) => s.ok);
}

function needsXvfb() {
  return (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  );
}

function stateScreenText(screen) {
  const lines = [];
  for (let row = 0; row < screen.rows; row++) {
    let line = "";
    for (let x = 0; x < screen.cols; x++) {
      line += screen.cells[row * screen.cols + x]?.char ?? " ";
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function stateEnv(home, dataDir, credentials, bin, tmuxDir) {
  return {
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    HOME: home,
    MARU_HOME: dataDir,
    CREDENTIALS_DIRECTORY: credentials,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: "en_US.UTF-8",
    TMUX_TMPDIR: tmuxDir,
  };
}

function classify(env, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [classifyBin, ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`classify ${args.join(" ")} timed out:\n${stderr}${stdout}`));
    }, 30_000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else
        reject(
          new Error(
            `classify ${args.join(" ")} exited ${String(code)}:\n${`${stderr}${stdout}`.trim()}`,
          ),
        );
    });
  });
}

async function waitForState(test, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await test()) return;
    await sleep(50);
  }
  throw new Error(`${what}: timed out`);
}

function openRawTerminal(port, pathname) {
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${pathname}`);
  socket.binaryType = "arraybuffer";
  let text = "";
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") return;
    text += Buffer.from(event.data).toString("utf8");
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(undefined), { once: true });
    socket.addEventListener("error", () => reject(new Error("raw terminal socket failed")), {
      once: true,
    });
  });
  return {
    opened,
    text: () => text,
    send: (data) => socket.send(Buffer.from(data, "utf8")),
    close: () => socket.close(),
  };
}

function openStateTerminal(port, pathname, protocol) {
  const { applyFrame, createScreen, decodeFrame, encodeFrame } = protocol;
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${pathname}`);
  socket.binaryType = "arraybuffer";
  let screen = createScreen(80, 24);
  let stateNo = 0;
  const encoder = new TextEncoder();
  socket.addEventListener("open", () => {
    socket.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
  });
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") return;
    let frame;
    try {
      frame = decodeFrame(new Uint8Array(event.data));
    } catch {
      return;
    }
    if (frame.kind !== "screen") return;
    screen = applyFrame(screen, frame);
    stateNo = frame.state;
    socket.send(
      Buffer.from(encodeFrame({ kind: "ack", stream: 0, state: frame.state })),
    );
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(undefined), { once: true });
    socket.addEventListener("error", () => reject(new Error("state terminal socket failed")), {
      once: true,
    });
  });
  return {
    opened,
    screen: () => screen,
    state: () => stateNo,
    scroll: (lines) => socket.send(JSON.stringify({ type: "scroll", lines })),
    input: (text, seq) =>
      socket.send(
        Buffer.from(
          encodeFrame({
            kind: "input",
            stream: 0,
            seq,
            bytes: encoder.encode(text),
          }),
        ),
      ),
    close: () => socket.close(),
  };
}

async function launchStateApp(home, port, code) {
  const appHome = path.join(home, "app-home");
  const userData = path.join(home, "app-data");
  const appTmux = path.join(home, "app-tmux");
  for (const dir of [appHome, userData, appTmux]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(userData, "setup-check.json"), JSON.stringify({ dismissedAt: 1 }));
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(MARU_|TMUX)/.test(name)) delete env[name];
  }
  Object.assign(env, {
    HOME: appHome,
    XDG_CONFIG_HOME: path.join(appHome, ".config"),
    MARU_USER_DATA_DIR: userData,
    MARU_GATEWAY_URL: "ws://127.0.0.1:9",
    TMUX_TMPDIR: appTmux,
    ELECTRON_ENABLE_LOGGING: "1",
  });
  const electron = createRequire(path.join(appDir, "package.json"))("electron");
  const args = [appDir, "--remote-debugging-port=0", "--use-mock-keychain"];
  if (process.platform === "linux") {
    args.push("--no-sandbox");
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      args.push("--ozone-platform=headless", "--disable-gpu");
    }
  }
  const child = spawn(electron, args, { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  const close = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        sleep(5000).then(() => child.kill("SIGKILL")),
      ]);
    }
  };
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no debugging port:\n${stderr}`)), 30_000);
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("exit", (exitCode) => {
        clearTimeout(timer);
        reject(new Error(`app exited ${String(exitCode)}:\n${stderr}`));
      });
    });
    const list = `http://${new URL(browserUrl).host}/json/list`;
    let target;
    for (let attempt = 0; attempt < 300 && !target; attempt += 1) {
      target = (await fetch(list).then((response) => response.json())).find(
        (entry) => entry.type === "page" && entry.url.includes("index.html"),
      );
      if (!target) await sleep(50);
    }
    if (!target) throw new Error("the main window never appeared");
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send("Runtime.enable");
    await sleep(1000);
    const paired = await cdp.evaluate(
      (url, pairCode) => window.classify.connection.classifyServer.pair({ url, code: pairCode }),
      `ws://127.0.0.1:${String(port)}`,
      code,
    );
    if (!paired.ok) throw new Error(`pair failed: ${paired.error}`);
    return {
      cdp,
      async close() {
        cdp.close();
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function runState() {
  if (!existsSync(classifyBin)) {
    throw new Error("apps/server is not built; run npm run build -w @chaeyn/classify-server");
  }
  if (!existsSync(protocolState)) {
    throw new Error("packages/protocol is not built; run npm run build -w @chaeyn/classify-protocol");
  }
  if (!existsSync(path.join(appDir, "out", "renderer", "index.html"))) {
    throw new Error("apps/desktop is not built; run npm run build -w @chaeyn/classify-desktop");
  }
  const protocol = await import(pathToFileURL(protocolState).href);
  const home = mkdtempSync(path.join(tmpdir(), "classify-state-e2e-"));
  const dataDir = path.join(home, "data");
  const credentials = path.join(home, "credentials");
  const work = path.join(home, "work");
  const bin = path.join(home, "bin");
  const tmuxDir = path.join(home, "tmux");
  for (const dir of [dataDir, credentials, work, bin, tmuxDir]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(
    path.join(bin, "claude"),
    "#!/bin/sh\ni=1\nwhile [ $i -le 60 ]; do printf 'WORKER-LINE-%02d\\r\\n' $i; i=$((i+1)); done\nprintf 'WORKER-SCREEN-READY\\r\\n'\nexec sh -i\n",
    { mode: 0o755 },
  );
  const env = stateEnv(home, dataDir, credentials, bin, tmuxDir);
  const port = await freePort();
  const child = spawn(process.execPath, [classifyBin, "serve", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += String(chunk)));
  child.stderr.on("data", (chunk) => (output += String(chunk)));
  const steps = [];
  const step = async (name, fn) => {
    try {
      await fn();
      steps.push({ name, ok: true });
      console.log(`  ok    ${name}`);
    } catch (error) {
      steps.push({ name, ok: false });
      console.log(
        `  FAIL  ${name}\n        ${String(error.message ?? error)
          .split("\n")
          .join("\n        ")}`,
      );
    }
  };
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        sleep(5000).then(() => child.kill("SIGKILL")),
      ]);
    }
    spawnSync("tmux", ["kill-server"], { env, timeout: 5_000, stdio: "ignore" });
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  };
  let stateClient = null;
  let rawClient = null;
  try {
    await waitForState(() => {
      if (child.exitCode !== null) throw new Error(`classify serve exited:\n${output}`);
      return output.includes('"event":"listening"');
    }, "classify serve to listen", 20_000);
    const started = await classify(env, [
      "run",
      "start",
      "--folder",
      work,
      "--engine",
      "claude-code",
      "--prompt",
      "state e2e",
    ]);
    const runId = /^started (\S+)$/m.exec(started.trim())?.[1];
    if (!runId) throw new Error(`no run id in: ${started.trim()}`);
    const listed = await classify(env, ["run", "ls"]);
    const deviceId = listed
      .split("\n")
      .map((line) => line.trim().split(/\s{2,}/))
      .find((parts) => parts[0] === runId)?.[3];
    if (!deviceId) throw new Error(`no device for ${runId} in: ${listed.trim()}`);

    await step("state mode: the server streams screen state and accepts input", async () => {
      const opened = await classify(env, [
        "terminal",
        "open",
        "--state",
        "--control",
        "--run",
        runId,
        "--device",
        deviceId,
      ]);
      const pathname = opened.split("\n")[0] ?? "";
      if (!pathname.startsWith("/terminal/")) throw new Error(`bad state path: ${opened}`);
      stateClient = openStateTerminal(port, pathname, protocol);
      await stateClient.opened;
      await waitForState(
        () => stateScreenText(stateClient.screen()).trim() !== "",
        "the shell prompt in the state screen",
      );
      stateClient.input(`echo classify-state-$((6*7))\r`, 1);
      try {
        await waitForState(
          () => stateScreenText(stateClient.screen()).includes("classify-state-42"),
          "the typed command in the state screen",
        );
      } catch (error) {
        throw new Error(
          `${String(error.message ?? error)}; screen:\n${stateScreenText(stateClient.screen())}`,
        );
      }
      if (stateClient.state() < 2) throw new Error("the state number never advanced");
    });

    await step("raw mode: an old client still receives the raw stream", async () => {
      const opened = await classify(env, [
        "terminal",
        "open",
        "--control",
        "--run",
        runId,
        "--device",
        deviceId,
      ]);
      const pathname = opened.split("\n")[0] ?? "";
      if (!pathname.startsWith("/terminal/")) throw new Error(`bad raw path: ${opened}`);
      rawClient = openRawTerminal(port, pathname);
      await rawClient.opened;
      await waitForState(() => rawClient.text().trim() !== "", "the raw shell prompt");
      rawClient.send(`echo classify-raw-$((6*7))\r`);
      try {
        await waitForState(
          () => rawClient.text().includes("classify-raw-42"),
          "the typed command in the raw stream",
        );
      } catch (error) {
        throw new Error(`${String(error.message ?? error)}; raw:\n${rawClient.text()}`);
      }
    });

    await step("state mode: opening a Worker's terminal from the Worker pane shows its screen", async () => {
      await classify(env, ["bot", "add", "chief", "Chief"]);
      await classify(env, [
        "worker",
        "start",
        "--id",
        "wrk-state",
        "--bot",
        "chief",
        "--title",
        "State Worker",
        "--kind",
        "local-agent",
        "--prompt",
        "state e2e",
        "--engine",
        "claude",
        "--folder",
        work,
      ]);
      const paired = await classify(env, ["device", "pair", "State App"]);
      const code = /^code: (\S+)$/m.exec(paired)?.[1];
      if (!code) throw new Error(`no pairing code in: ${paired.trim()}`);
      const app = await launchStateApp(home, port, code);
      try {
        await app.cdp.evaluate(
          () =>
            new Promise((resolve) => {
              let latest = null;
              const off = window.classify.workers.watch({ agentId: "chief" }, (snapshot) => {
                latest = snapshot;
                if (snapshot.workers.length > 0) {
                  off();
                  resolve(snapshot);
                }
              });
              setTimeout(() => resolve(latest), 5000);
            }),
        );
        await waitForState(
          async () =>
            app.cdp.evaluate(() =>
              [...document.querySelectorAll("button.worker-row")].some((button) =>
                (button.textContent ?? "").includes("State Worker"),
              ),
            ),
          "the Worker row",
        );
        const clickedWorker = await app.cdp.evaluate(() => {
          const button = [...document.querySelectorAll("button.worker-row")].find((entry) =>
            (entry.textContent ?? "").includes("State Worker"),
          );
          button?.click();
          return Boolean(button);
        });
        if (!clickedWorker) throw new Error("could not open the Worker pane");
        await waitForState(
          async () =>
            app.cdp.evaluate(() =>
              [...document.querySelectorAll("[role=radio]")].some((radio) =>
                /Terminal/i.test(radio.getAttribute("aria-label") || radio.textContent || ""),
              ),
            ),
          "the Terminal tab",
        );
        await app.cdp.evaluate(() => {
          const radio = [...document.querySelectorAll("[role=radio]")].find((entry) =>
            /Terminal/i.test(entry.getAttribute("aria-label") || entry.textContent || ""),
          );
          radio?.click();
        });
        await waitForState(
          async () =>
            app.cdp.evaluate(() => {
              const canvas = document.querySelector(".runs-terminal canvas");
              if (!(canvas instanceof HTMLCanvasElement)) return false;
              if (canvas.width === 0 || canvas.height === 0) return false;
              const context = canvas.getContext("2d");
              if (!context) return false;
              const image = context.getImageData(0, 0, canvas.width, canvas.height).data;
              const counts = new Map();
              for (let at = 0; at < image.length; at += 4 * 97) {
                const key = `${String(image[at])},${String(image[at + 1])},${String(image[at + 2])}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
              }
              const background = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
              const parts = background.split(",").map(Number);
              let changed = 0;
              for (let at = 0; at < image.length; at += 4) {
                const distance =
                  Math.abs(image[at] - (parts[0] ?? 0)) +
                  Math.abs(image[at + 1] - (parts[1] ?? 0)) +
                  Math.abs(image[at + 2] - (parts[2] ?? 0));
                if (distance > 30) changed += 1;
              }
              return changed > 100;
            }),
          "the Worker screen in the pane",
        );
      } finally {
        await app.close();
      }
    });

    await step("state mode: scrolling a Worker terminal shows output older than one screen", async () => {
      const opened = await classify(env, [
        "terminal",
        "open",
        "--state",
        "--control",
        "--worker",
        "wrk-state",
      ]);
      const pathname = opened.split("\n")[0] ?? "";
      if (!pathname.startsWith("/terminal/")) throw new Error(`bad state path: ${opened}`);
      const workerClient = openStateTerminal(port, pathname, protocol);
      try {
        await workerClient.opened;
        await waitForState(
          () => stateScreenText(workerClient.screen()).includes("WORKER-LINE-60"),
          "the live Worker screen",
        );
        if (stateScreenText(workerClient.screen()).includes("WORKER-LINE-25"))
          throw new Error("the earlier Worker output is already on screen");
        workerClient.scroll(-15);
        await waitForState(() => {
          const text = stateScreenText(workerClient.screen());
          return text.includes("WORKER-LINE-25") && !text.includes("ARROW:");
        }, "the earlier Worker output after scrolling up");
        workerClient.scroll(100);
        await waitForState(
          () => stateScreenText(workerClient.screen()).includes("WORKER-LINE-60"),
          "the live Worker screen after scrolling back to the bottom",
        );
      } finally {
        workerClient.close();
      }
    });
  } finally {
    stateClient?.close();
    rawClient?.close();
    await stop();
  }
  return steps.every((entry) => entry.ok);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const runRaw = options.mode === "raw" || options.mode === "all";
  const runStateMode = options.mode === "state" || options.mode === "all";
  if (runRaw && needsXvfb()) {
    const rerun = spawnSync(
      "xvfb-run",
      ["-a", process.execPath, ...process.argv.slice(1)],
      { stdio: "inherit" },
    );
    process.exit(rerun.status ?? 1);
  }
  if ((runRaw || runStateMode) && !options.app && !options.skipBuild) {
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
  let ok = true;
  if (runRaw) {
    console.log(
      `==> terminals in ${options.app ?? "apps/desktop/out"} (listing stalls ${options.listDelay} s)`,
    );
    ok = await run(options);
  }
  if (runStateMode) {
    console.log("=> state mode");
    ok = (await runState()) && ok;
  }
  console.log(ok ? "\nterminal e2e passed" : "\nterminal e2e FAILED");
  process.exit(ok ? 0 : 1);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
