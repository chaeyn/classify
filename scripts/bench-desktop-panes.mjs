#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  launch,
  loadServerFakes,
  median,
  pageReady,
  pairServer,
  percentile,
  seedServer,
  SERVER_BOTS,
  treeRssMb,
} from "./bench-desktop.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !context.parentURL ||
      !(specifier.startsWith("./") || specifier.startsWith("../"))
    ) {
      return nextResolve(specifier, context);
    }
    const base = path.resolve(
      path.dirname(fileURLToPath(context.parentURL)),
      specifier,
    );
    const candidates = specifier.endsWith(".js")
      ? [`${base.slice(0, -3)}.ts`, base]
      : [`${base}.ts`, base];
    for (const candidate of candidates) {
      if (existsSync(candidate))
        return nextResolve(pathToFileURL(candidate).href, context);
    }
    return nextResolve(specifier, context);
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
const WORKER_ID = "bench-worker";
const WORKER_CONVERSATION = "bench-worker-transcript";
const WORKER_METHODS = [
  "conversation.read",
  "conversation.queue.list",
  "approval.list",
  "worker.list",
];
const APP_SECTIONS = ["settings", "worker", "panes"];

export function parseArgs(argv) {
  const options = {
    runs: 5,
    messages: 600,
    transcriptRows: 50,
    workerUpdates: 10,
    updateDelayMs: 150,
    idleMs: 10_000,
    json: null,
    skipBuild: false,
    only: null,
  };
  const whole = (value, name) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1)
      throw new Error(`${name} needs a positive whole number`);
    return number;
  };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--runs") options.runs = whole(argv[++at], "--runs");
    else if (arg === "--messages")
      options.messages = whole(argv[++at], "--messages");
    else if (arg === "--transcript-rows")
      options.transcriptRows = whole(argv[++at], "--transcript-rows");
    else if (arg === "--worker-updates")
      options.workerUpdates = whole(argv[++at], "--worker-updates");
    else if (arg === "--update-delay")
      options.updateDelayMs = whole(argv[++at], "--update-delay");
    else if (arg === "--idle")
      options.idleMs = whole(argv[++at], "--idle");
    else if (arg === "--json") options.json = argv[++at] ?? null;
    else if (arg === "--only") {
      const value = argv[++at] ?? "";
      const names = value.split(",").filter(Boolean);
      if (names.length === 0 || names.some((name) => !["settings", "worker", "panes", "terminal"].includes(name)))
        throw new Error("--only is settings, worker, panes, or terminal");
      options.only = names;
    } else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

const round = (value, digits = 1) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : value;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function summarize(values, digits = 1) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0)
    return { n: 0, median: null, min: null, max: null, spread: null, p95: null };
  return {
    n: sorted.length,
    median: round(median(sorted), digits),
    min: round(sorted[0], digits),
    max: round(sorted.at(-1), digits),
    spread: round(sorted.at(-1) - sorted[0], digits),
    p95: round(percentile(sorted, 0.95), digits),
  };
}

export function countMethods(requests, names = WORKER_METHODS) {
  const counts = Object.fromEntries(names.map((name) => [name, 0]));
  for (const request of requests)
    if (Object.hasOwn(counts, request.method)) counts[request.method] += 1;
  return counts;
}

export function parseProcStat(raw, pid) {
  const close = raw.lastIndexOf(")");
  if (close < 0) return null;
  const fields = raw.slice(close + 2).trim().split(/\s+/);
  const ppid = Number(fields[1]);
  const ticks = Number(fields[11]) + Number(fields[12]);
  return Number.isFinite(ppid) && Number.isFinite(ticks)
    ? { pid, ppid, ticks }
    : null;
}

export function cpuMsFromTicks(ticks, hertz) {
  return (ticks / hertz) * 1000;
}

function readProcStat(pid) {
  try {
    return parseProcStat(readFileSync(`/proc/${String(pid)}/stat`, "utf8"), pid);
  } catch {
    return null;
  }
}

function processFamily(rootPid) {
  if (process.platform !== "linux") return null;
  const rows = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const row = readProcStat(Number(entry));
    if (row) rows.push(row);
  }
  const family = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (family.has(row.ppid) && !family.has(row.pid)) {
        family.add(row.pid);
        grew = true;
      }
    }
  }
  return rows.filter((row) => family.has(row.pid));
}

function roleOf(pid, rootPid) {
  if (pid === rootPid) return "main";
  try {
    const cmdline = readFileSync(`/proc/${String(pid)}/cmdline`, "utf8");
    if (cmdline.includes("--type=renderer")) return "renderer";
    if (cmdline.includes("--type=gpu-process")) return "gpu";
    if (cmdline.includes("--type=utility")) return "utility";
  } catch {}
  return "other";
}

function clockTicks() {
  const result = spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" });
  const value = Number(result.stdout?.trim());
  return Number.isFinite(value) && value > 0 ? value : 100;
}

function cpuSnapshot(rootPid) {
  const family = processFamily(rootPid);
  if (!family) return null;
  const snapshot = {
    mainTicks: 0,
    rendererTicks: 0,
    otherTicks: 0,
    totalTicks: 0,
    processes: 0,
    renderers: 0,
  };
  for (const row of family) {
    const role = roleOf(row.pid, rootPid);
    snapshot.totalTicks += row.ticks;
    snapshot.processes += 1;
    if (role === "main") snapshot.mainTicks += row.ticks;
    else if (role === "renderer") {
      snapshot.rendererTicks += row.ticks;
      snapshot.renderers += 1;
    } else snapshot.otherTicks += row.ticks;
  }
  return snapshot;
}

function cpuDeltaMs(before, after, key, hertz) {
  if (!before || !after) return null;
  return round(cpuMsFromTicks(after[key] - before[key], hertz));
}

function processRssMb(rootPid) {
  if (process.platform === "win32") return null;
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss="], {
    encoding: "utf8",
  });
  return ps.status === 0 ? treeRssMb(ps.stdout, rootPid) : null;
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

async function heapSnapshot(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  const metrics = await cdp.metrics();
  return {
    heapMb: round(metrics.JSHeapUsedSize / 1024 / 1024),
    nodes: metrics.Nodes,
    listeners: metrics.JSEventListeners,
  };
}

async function measureIdleWindow(cdp, rootPid, windowMs, hertz) {
  const beforeMetrics = await cdp.metrics();
  const beforeCpu = cpuSnapshot(rootPid);
  const started = performance.now();
  await sleep(windowMs);
  const elapsed = performance.now() - started;
  const afterCpu = cpuSnapshot(rootPid);
  const afterMetrics = await cdp.metrics();
  const busyMs = busy(beforeMetrics, afterMetrics);
  const rendererCpuMs = cpuDeltaMs(beforeCpu, afterCpu, "rendererTicks", hertz);
  const mainCpuMs = cpuDeltaMs(beforeCpu, afterCpu, "mainTicks", hertz);
  const totalCpuMs = cpuDeltaMs(beforeCpu, afterCpu, "totalTicks", hertz);
  return {
    windowMs: round(elapsed, 0),
    ...busyMs,
    taskPct: round((busyMs.taskMs / elapsed) * 100, 2),
    rendererCpuMs,
    rendererCpuPct:
      rendererCpuMs === null ? null : round((rendererCpuMs / elapsed) * 100, 2),
    mainCpuMs,
    totalCpuMs,
    renderers: afterCpu?.renderers ?? null,
  };
}

export async function seedWorker(server, text, rows = 50) {
  const { testWorker } = await import(pathToFileURL(fakeServerModule).href);
  server.createWorkerConversation(
    WORKER_CONVERSATION,
    SERVER_BOTS[0].id,
    "Benchmark worker",
  );
  for (let index = 0; index < rows; index += 1) {
    if (index % 2 === 0) {
      server.addRow({
        kind: "user",
        id: `bench-worker-user-${String(index)}`,
        conversation: WORKER_CONVERSATION,
        turn: null,
        text: `${text.LONG_THREAD_QUESTIONS[(index / 2) % text.LONG_THREAD_QUESTIONS.length]} (#${String(index + 1)})`,
        attachments: [],
      });
    } else {
      server.addRow({
        kind: "assistant",
        id: `bench-worker-reply-${String(index)}`,
        conversation: WORKER_CONVERSATION,
        turn: null,
        text: text.LONG_REPLY,
        post: "reply",
        attachments: [],
        model: null,
      });
    }
  }
  server.setWorker(
    testWorker(WORKER_ID, SERVER_BOTS[0].id, {
      title: "Benchmark worker",
      prompt: "Summarize the benchmark thread",
      progress: "Reading the benchmark thread",
      activity: "Reading the benchmark thread",
      transcript: WORKER_CONVERSATION,
      capabilities: ["steer", "stop", "rerun"],
    }),
  );
  return { workerId: WORKER_ID, conversationId: WORKER_CONVERSATION };
}

async function withBenchServer(fakes, options, work) {
  const server = await fakes.FakeMaruServer.start();
  let home = null;
  try {
    seedServer(server, options.messages, fakes.text);
    await seedWorker(server, fakes.text, options.transcriptRows);
    home = await pairServer(server);
    return await work({ fake: false, home, server });
  } finally {
    await server.close();
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

function waitForThreadPage() {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const check = () => {
      const rows = document.querySelectorAll(".thread [data-message-id]").length;
      if (rows > 0) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({ rows, elapsedMs: performance.now() - start }),
          ),
        );
        return;
      }
      if (performance.now() - start > 30_000)
        reject(new Error("the chat thread never appeared"));
      else setTimeout(check, 10);
    };
    check();
  });
}

function ensureWorkerDock(mac) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    let switched = false;
    const check = () => {
      if (document.querySelector(".worker-dock .worker-row")) {
        resolve({ switched });
        return;
      }
      if (!switched && performance.now() - start > 1500) {
        switched = true;
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "1",
            code: "Digit1",
            altKey: true,
            ctrlKey: !mac,
            metaKey: mac,
            bubbles: true,
          }),
        );
      }
      if (performance.now() - start > 15_000) {
        reject(new Error("the worker dock never showed a Worker"));
        return;
      }
      setTimeout(check, 50);
    };
    check();
  });
}

function openSettingsPage(mac) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: ",",
        code: "Comma",
        ctrlKey: !mac,
        metaKey: mac,
        bubbles: true,
      }),
    );
    const check = () => {
      const modal = document.querySelector(".modal");
      if (modal) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({
              ms: performance.now() - start,
              tabs: modal.querySelectorAll('[role="tab"]').length,
            }),
          ),
        );
        return;
      }
      if (performance.now() - start > 15_000)
        reject(new Error("Settings did not open"));
      else setTimeout(check, 1);
    };
    check();
  });
}

function closeSettingsPage() {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const button = document.querySelector(".modal-close");
    if (!button) {
      reject(new Error("the Settings close button was not found"));
      return;
    }
    button.click();
    const check = () => {
      if (!document.querySelector(".modal")) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({ ms: performance.now() - start }),
          ),
        );
        return;
      }
      if (performance.now() - start > 10_000)
        reject(new Error("Settings did not close"));
      else setTimeout(check, 1);
    };
    check();
  });
}

function openWorkerPanePage() {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const row = document.querySelector(".worker-dock .worker-row");
    if (!row) {
      reject(new Error("no Worker row to open"));
      return;
    }
    const clickAt = performance.now();
    row.click();
    const check = () => {
      const pane = document.querySelector(".worker-pane-scroll");
      const rows = document.querySelectorAll(
        ".worker-pane-scroll .thread [data-message-id]",
      ).length;
      if (pane && rows > 0) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({
              ms: performance.now() - clickAt,
              rows,
              totalMs: performance.now() - started,
            }),
          ),
        );
        return;
      }
      if (performance.now() - clickAt > 20_000) {
        reject(new Error("the Worker transcript never loaded"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function openDocumentPage(mac) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "n",
        code: "KeyN",
        ctrlKey: !mac,
        metaKey: mac,
        shiftKey: true,
        bubbles: true,
      }),
    );
    const check = () => {
      const page = document.querySelector(".documents-page");
      if (page) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve({
              ms: performance.now() - start,
              documents: document.querySelectorAll(".documents-page").length,
            }),
          ),
        );
        return;
      }
      if (performance.now() - start > 20_000)
        reject(new Error("the new document pane did not appear"));
      else setTimeout(check, 20);
    };
    check();
  });
}

function splitTerminalPage(mac, expected) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "D",
        code: "KeyD",
        ctrlKey: !mac,
        metaKey: mac,
        shiftKey: !mac,
        bubbles: true,
      }),
    );
    const pick = () => {
      const option = document.querySelector(".pane-new-option");
      if (!option) {
        if (performance.now() - start > 10_000) {
          reject(new Error("the new pane picker did not appear"));
          return;
        }
        setTimeout(pick, 20);
        return;
      }
      option.click();
      const check = () => {
        const screens = document.querySelectorAll(".runs-terminal-screen");
        if (screens.length >= expected) {
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve({
                ms: performance.now() - start,
                screens: screens.length,
              }),
            ),
          );
          return;
        }
        if (performance.now() - start > 30_000) {
          reject(new Error("the terminal pane did not open"));
          return;
        }
        setTimeout(check, 20);
      };
      check();
    };
    pick();
  });
}

function paneCountsPage() {
  const terminalScreens = Array.from(
    document.querySelectorAll(".runs-terminal-screen"),
  );
  return {
    workerRows: document.querySelectorAll(
      ".worker-pane-scroll .thread [data-message-id]",
    ).length,
    documents: document.querySelectorAll(".documents-page").length,
    terminals: document.querySelectorAll(".runs-terminal").length,
    terminalScreens: terminalScreens.length,
    terminalMounted: terminalScreens.filter(
      (screen) => screen.childElementCount > 0,
    ).length,
    panes: document.querySelectorAll("[data-pane-id]").length,
    domNodes: document.querySelectorAll("*").length,
  };
}

async function measureAppRun(fakes, options) {
  return withBenchServer(fakes, options, async ({ home, server }) => {
    const app = await launch({ fake: false, home });
    const { cdp } = app;
    const mac = process.platform === "darwin";
    const hertz = clockTicks();
    try {
      await cdp.evaluate(pageReady);
      const thread = await cdp.evaluate(waitForThreadPage);
      const chatHeap = await heapSnapshot(cdp);
      const chatRssMb = processRssMb(app.pid);

      const settings = { coldMs: [], warmMs: [], coldTaskMs: [], warmTaskMs: [], tabs: [] };
      const settingsBefore = await cdp.metrics();
      const cold = await cdp.evaluate(openSettingsPage, mac);
      const settingsAfter = await cdp.metrics();
      settings.coldMs.push(cold.ms);
      settings.coldTaskMs.push(
        round((settingsAfter.TaskDuration - settingsBefore.TaskDuration) * 1000),
      );
      settings.tabs.push(cold.tabs);
      await cdp.evaluate(closeSettingsPage);
      for (let index = 0; index < 4; index += 1) {
        const before = await cdp.metrics();
        const warm = await cdp.evaluate(openSettingsPage, mac);
        const after = await cdp.metrics();
        settings.warmMs.push(warm.ms);
        settings.warmTaskMs.push(
          round((after.TaskDuration - before.TaskDuration) * 1000),
        );
        settings.tabs.push(warm.tabs);
        await cdp.evaluate(closeSettingsPage);
      }

      await cdp.evaluate(ensureWorkerDock, mac);
      const openRequestsStart = server.requests.length;
      const openMetricsBefore = await cdp.metrics();
      const workerOpen = await cdp.evaluate(openWorkerPanePage);
      const openMetricsAfter = await cdp.metrics();
      const openRequests = countMethods(
        server.requests.slice(openRequestsStart),
      );
      const openTaskMs = round(
        (openMetricsAfter.TaskDuration - openMetricsBefore.TaskDuration) * 1000,
      );
      await sleep(200);

      const idleRequestsStart = server.requests.length;
      const workerIdle = await measureIdleWindow(
        cdp,
        app.pid,
        options.idleMs,
        hertz,
      );
      const idleRequests = countMethods(
        server.requests.slice(idleRequestsStart),
      );

      const updatesRequestsStart = server.requests.length;
      const updatesBefore = await cdp.metrics();
      const updatesCpuBefore = cpuSnapshot(app.pid);
      const updatesStarted = performance.now();
      for (let index = 0; index < options.workerUpdates; index += 1) {
        server.updateWorker(WORKER_ID, {
          progress: `Step ${String(index + 1)}`,
          activity: `Step ${String(index + 1)}`,
        });
        await sleep(options.updateDelayMs);
      }
      await sleep(400);
      const updatesElapsed = performance.now() - updatesStarted;
      const updatesAfter = await cdp.metrics();
      const updatesCpuAfter = cpuSnapshot(app.pid);
      const updateRequests = countMethods(
        server.requests.slice(updatesRequestsStart),
      );
      const updates = {
        windowMs: round(updatesElapsed),
        count: options.workerUpdates,
        delayMs: options.updateDelayMs,
        requests: updateRequests,
        readsPerUpdate: round(
          updateRequests["conversation.read"] / options.workerUpdates,
          2,
        ),
        ...busy(updatesBefore, updatesAfter),
        rendererCpuMs: cpuDeltaMs(
          updatesCpuBefore,
          updatesCpuAfter,
          "rendererTicks",
          hertz,
        ),
        mainCpuMs: cpuDeltaMs(
          updatesCpuBefore,
          updatesCpuAfter,
          "mainTicks",
          hertz,
        ),
      };

      const panesOpen = {
        document: await cdp.evaluate(openDocumentPage, mac),
        terminal1: await cdp.evaluate(splitTerminalPage, mac, 1),
        terminal2: await cdp.evaluate(splitTerminalPage, mac, 2),
      };
      await sleep(1500);
      const panesHeap = await heapSnapshot(cdp);
      const panes = {
        ...panesOpen,
        rssMb: processRssMb(app.pid),
        heapMb: panesHeap.heapMb,
        jsHeapNodes: panesHeap.nodes,
        listeners: panesHeap.listeners,
        ...(await cdp.evaluate(paneCountsPage)),
      };

      return {
        thread,
        chatOnly: { rssMb: chatRssMb, ...chatHeap },
        settings,
        worker: {
          openMs: round(workerOpen.ms),
          rows: workerOpen.rows,
          openRequests,
          openTaskMs,
          idle: { ...workerIdle, requests: idleRequests },
          updates,
        },
        panes,
      };
    } finally {
      await app.close();
    }
  });
}

async function measureTerminalDiffs(runs) {
  const terminalState = await import("@chaeyn/maru-protocol/terminal-state");
  const { TerminalStateClient } = await import(
    pathToFileURL(
      path.join(appDir, "src", "main", "server", "terminal-state.ts"),
    ).href
  );
  const { ScreenEmulator } = await import(
    pathToFileURL(
      path.join(appDir, "..", "server", "src", "terminal", "screen.ts"),
    ).href
  );
  const recording = JSON.parse(
    readFileSync(
      path.join(
        root,
        "packages",
        "protocol",
        "fixtures",
        "terminal-state",
        "redraw.json",
      ),
      "utf8",
    ),
  );
  const reference = new ScreenEmulator(recording.cols, recording.rows);
  const frames = [];
  let rawBytes = 0;
  let previous = null;
  try {
    for (const [index, encoded] of recording.chunks.entries()) {
      const chunk = Buffer.from(encoded, "base64");
      await reference.write(chunk);
      const next = reference.state();
      const ops = terminalState.diffScreens(previous, next);
      frames.push(
        terminalState.encodeFrame({
          kind: "screen",
          stream: 1,
          state: index + 1,
          base: previous === null ? 0 : index,
          echoAck: 0,
          ops,
        }),
      );
      rawBytes += chunk.length;
      previous = next;
    }
  } finally {
    reference.dispose();
  }
  const samples = [];
  const runTotals = [];
  let vtChars = 0;
  let frameBytes = 0;
  for (let run = 0; run < runs; run += 1) {
    let written = 0;
    const client = new TerminalStateClient(
      {
        send: () => {},
        write: (vt) => {
          written += vt.length;
        },
      },
      recording.cols,
      recording.rows,
    );
    const started = performance.now();
    for (const bytes of frames) {
      const at = performance.now();
      client.receive(bytes);
      samples.push(performance.now() - at);
    }
    runTotals.push(performance.now() - started);
    vtChars += written;
    frameBytes += frames.reduce((total, frame) => total + frame.length, 0);
  }
  return {
    fixture: "redraw",
    states: frames.length,
    runs,
    bytesPerFrame: round(frameBytes / (runs * frames.length)),
    rawBytes,
    vtCharsPerRun: round(vtChars / runs),
    perFrameMs: summarize(samples, 3),
    perRunMs: summarize(runTotals),
  };
}

export function renderReport(result) {
  const lines = [];
  const stat = (summary, unit = "ms") => {
    if (summary.median === null) return "n/a";
    const suffix = unit ? ` ${unit}` : "";
    return `${summary.median}${suffix} (n=${summary.n}, spread ${summary.spread}${suffix})`;
  };
  if (result.settings) {
    lines.push("Settings open time");
    lines.push(`  cold open: ${stat(result.settings.coldMs)}`);
    lines.push(`  warm reopen: ${stat(result.settings.warmMs)}`);
    lines.push(`  cold task time: ${stat(result.settings.coldTaskMs)}`);
    lines.push(`  warm task time: ${stat(result.settings.warmTaskMs)}`);
    lines.push("");
  }
  if (result.worker) {
    lines.push("One running Worker in the app");
    lines.push(
      `  transcript open: ${stat(result.worker.openMs)}, rows ${result.worker.rows.median}, conversation.read ${stat(result.worker.openReads, "")}, task ${stat(result.worker.openTaskMs)}`,
    );
    lines.push(
      `  idle ${stat(result.worker.idle.windowMs)}: task ${stat(result.worker.idle.taskMs)} (${stat(result.worker.idle.taskPct, "%")}), renderer CPU ${stat(result.worker.idle.rendererCpuMs)} (${stat(result.worker.idle.rendererCpuPct, "%")}), main CPU ${stat(result.worker.idle.mainCpuMs)}`,
    );
    lines.push(
      `  updates: reads/update ${stat(result.worker.updates.readsPerUpdate, "")}, conversation.read ${stat(result.worker.updates.conversationReads, "")}, approval.list ${stat(result.worker.updates.approvalLists, "")}, queue.list ${stat(result.worker.updates.queueLists, "")}`,
    );
    lines.push(
      `  updates: task ${stat(result.worker.updates.taskMs)}, renderer CPU ${stat(result.worker.updates.rendererCpuMs)}, main CPU ${stat(result.worker.updates.mainCpuMs)}`,
    );
    lines.push("");
  }
  if (result.panes) {
    lines.push("App processes with panes open");
    lines.push(
      `  chat only RSS ${stat(result.chatOnly.rssMb, "MB")}; all panes RSS ${stat(result.panes.rssMb, "MB")}`,
    );
    lines.push(
      `  heap ${stat(result.panes.heapMb, "MB")}, DOM nodes ${stat(result.panes.domNodes, "")}, panes ${result.panes.panes.median}, worker rows ${result.panes.workerRows.median}, documents ${result.panes.documents.median}, terminals ${result.panes.terminals.median} (mounted ${result.panes.terminalMounted.median})`,
    );
    lines.push("");
  }
  if (result.terminalDiffs) {
    lines.push(
      `Terminal state diffs (${result.terminalDiffs.fixture}, ${result.terminalDiffs.states} states, ${result.terminalDiffs.runs} runs)`,
    );
    lines.push(
      `  per frame: ${stat(result.terminalDiffs.perFrameMs, "ms")}, p95 ${result.terminalDiffs.perFrameMs.p95} ms, max ${result.terminalDiffs.perFrameMs.max} ms`,
    );
    lines.push(
      `  per run: ${stat(result.terminalDiffs.perRunMs, "ms")}, ${result.terminalDiffs.bytesPerFrame} bytes/frame, ${result.terminalDiffs.vtCharsPerRun} VT chars/run`,
    );
    lines.push("");
  }
  return lines;
}

export function combineRuns(runs) {
  const sum = (values, digits = 1) => summarize(values, digits);
  const result = {};
  if (runs[0]?.settings) {
    result.settings = {
      coldMs: sum(runs.flatMap((run) => run.settings.coldMs)),
      warmMs: sum(runs.flatMap((run) => run.settings.warmMs)),
      coldTaskMs: sum(runs.flatMap((run) => run.settings.coldTaskMs)),
      warmTaskMs: sum(runs.flatMap((run) => run.settings.warmTaskMs)),
    };
  }
  if (runs[0]?.worker) {
    const worker = (pick) => sum(runs.flatMap((run) => pick(run.worker)));
    result.worker = {
      openMs: worker((entry) => [entry.openMs]),
      openTaskMs: worker((entry) => [entry.openTaskMs]),
      openReads: sum(runs.flatMap((run) => [run.worker.openRequests["conversation.read"]])),
      rows: sum(runs.flatMap((run) => [run.worker.rows]), 0),
      idle: {
        taskMs: worker((entry) => [entry.idle.taskMs]),
        taskPct: worker((entry) => [entry.idle.taskPct]),
        rendererCpuMs: worker((entry) => [entry.idle.rendererCpuMs]),
        rendererCpuPct: worker((entry) => [entry.idle.rendererCpuPct]),
        mainCpuMs: worker((entry) => [entry.idle.mainCpuMs]),
        windowMs: worker((entry) => [entry.idle.windowMs]),
      },
      updates: {
        taskMs: worker((entry) => [entry.updates.taskMs]),
        rendererCpuMs: worker((entry) => [entry.updates.rendererCpuMs]),
        mainCpuMs: worker((entry) => [entry.updates.mainCpuMs]),
        readsPerUpdate: worker((entry) => [entry.updates.readsPerUpdate]),
        conversationReads: worker((entry) => [entry.updates.requests["conversation.read"]], 0),
        approvalLists: worker((entry) => [entry.updates.requests["approval.list"]], 0),
        queueLists: worker((entry) => [entry.updates.requests["conversation.queue.list"]], 0),
      },
    };
  }
  if (runs[0]?.chatOnly) {
    result.chatOnly = { rssMb: sum(runs.flatMap((run) => [run.chatOnly.rssMb])) };
    result.panes = {
      rssMb: sum(runs.flatMap((run) => [run.panes.rssMb])),
      heapMb: sum(runs.flatMap((run) => [run.panes.heapMb])),
      domNodes: sum(runs.flatMap((run) => [run.panes.domNodes]), 0),
      workerRows: sum(runs.flatMap((run) => [run.panes.workerRows]), 0),
      documents: sum(runs.flatMap((run) => [run.panes.documents]), 0),
      terminals: sum(runs.flatMap((run) => [run.panes.terminals]), 0),
      terminalMounted: sum(runs.flatMap((run) => [run.panes.terminalMounted]), 0),
      panes: sum(runs.flatMap((run) => [run.panes.panes]), 0),
    };
  }
  return result;
}

function buildIfNeeded(options) {
  if (!options.skipBuild || !existsSync(path.join(rendererDir, "index.html"))) {
    console.log("==> building apps/desktop");
    const build = spawnSync("npm", ["run", "build", "-w", "@chaeyn/maru-desktop"], {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit"],
    });
    if (build.status) process.exit(build.status);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const selected = options.only ?? ["settings", "worker", "panes", "terminal"];
  const needApp = selected.some((name) => APP_SECTIONS.includes(name));
  if (needApp) buildIfNeeded(options);
  const fakes = needApp ? await loadServerFakes() : null;
  const runs = [];
  if (needApp) {
    for (let index = 0; index < options.runs; index += 1) {
      process.stdout.write(`run ${String(index + 1)}/${String(options.runs)} `);
      const run = await measureAppRun(fakes, options);
      runs.push(run);
      process.stdout.write("\n");
    }
  }
  const terminalDiffs = selected.includes("terminal")
    ? await measureTerminalDiffs(options.runs)
    : null;
  const combined = needApp ? combineRuns(runs) : {};
  const result = {
    runs: options.runs,
    options: {
      messages: options.messages,
      transcriptRows: options.transcriptRows,
      workerUpdates: options.workerUpdates,
      updateDelayMs: options.updateDelayMs,
      idleMs: options.idleMs,
    },
    settings: combined.settings ?? null,
    worker: combined.worker ?? null,
    chatOnly: combined.chatOnly ?? null,
    panes: combined.panes ?? null,
    terminalDiffs,
    samples: runs,
  };
  console.log("");
  for (const line of renderReport(result)) console.log(line);
  if (options.json) {
    writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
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
