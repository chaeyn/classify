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
  blankReady,
  checkDisplayFrameGate,
  launch,
  loadServerFakes,
  median,
  pageReady,
  pairServer,
  percentile,
  pressureDeltaMs,
  readPressure,
  seedServer,
  SERVER_BOTS,
  treeRssMb,
  waitForLowPressure,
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
    idleMs: 30_000,
    json: null,
    skipBuild: false,
    only: null,
    blank: false,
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
    else if (arg === "--blank") options.blank = true;
    else if (arg === "--runs") options.runs = whole(argv[++at], "--runs");
    else if (arg === "--messages")
      options.messages = whole(argv[++at], "--messages");
    else if (arg === "--transcript-rows")
      options.transcriptRows = whole(argv[++at], "--transcript-rows");
    else if (arg === "--worker-updates")
      options.workerUpdates = whole(argv[++at], "--worker-updates");
    else if (arg === "--update-delay")
      options.updateDelayMs = whole(argv[++at], "--update-delay");
    else if (arg === "--idle") options.idleMs = whole(argv[++at], "--idle");
    else if (arg === "--json") options.json = argv[++at] ?? null;
    else if (arg === "--only") {
      const value = argv[++at] ?? "";
      const names = value.split(",").filter(Boolean);
      if (
        names.length === 0 ||
        names.some(
          (name) => !["settings", "worker", "panes", "terminal"].includes(name),
        )
      )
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
    return {
      n: 0,
      median: null,
      min: null,
      max: null,
      spread: null,
      p95: null,
    };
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
  const fields = raw
    .slice(close + 2)
    .trim()
    .split(/\s+/);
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
    return parseProcStat(
      readFileSync(`/proc/${String(pid)}/stat`, "utf8"),
      pid,
    );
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
  for (let grew = true; grew;) {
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
    if (cmdline.includes("--type=zygote")) return "zygote";
    if (cmdline.includes("--type=utility")) {
      if (/network/i.test(cmdline)) return "network";
      return "utility";
    }
  } catch {}
  return "other";
}

export function parseSmapsRollup(raw) {
  const kb = (name) => {
    const match = new RegExp(`^${name}:\\s+(\\d+)\\s+kB$`, "m").exec(raw);
    return match ? Number(match[1]) : null;
  };
  const pss = kb("Pss");
  if (pss === null) return null;
  const parts = ["Private_Clean", "Private_Dirty", "Private_Hugetlb"]
    .map(kb)
    .filter((value) => value !== null);
  return {
    pssKb: pss,
    privateKb:
      parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) : null,
  };
}

function parseVmRssKb(raw) {
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(raw);
  return match ? Number(match[1]) : null;
}

function processMemory(pid, role) {
  let rssKb = null;
  try {
    rssKb = parseVmRssKb(readFileSync(`/proc/${String(pid)}/status`, "utf8"));
  } catch {}
  let rollup = null;
  try {
    rollup = parseSmapsRollup(
      readFileSync(`/proc/${String(pid)}/smaps_rollup`, "utf8"),
    );
  } catch {}
  return {
    pid,
    role,
    rssMb: rssKb === null ? null : round(rssKb / 1024),
    pssMb: rollup === null ? null : round(rollup.pssKb / 1024),
    privateMb:
      rollup === null || rollup.privateKb === null
        ? null
        : round(rollup.privateKb / 1024),
  };
}

function collectMemory(rootPid) {
  const rssMb = processRssMb(rootPid);
  if (process.platform !== "linux")
    return { rssMb, pssMb: null, processes: [] };
  const family = processFamily(rootPid);
  if (!family) return { rssMb, pssMb: null, processes: [] };
  const processes = family
    .map((row) => processMemory(row.pid, roleOf(row.pid, rootPid)))
    .sort((a, b) => a.pid - b.pid);
  const pss = processes
    .map((row) => row.pssMb)
    .filter((value) => value !== null);
  const priv = processes
    .map((row) => row.privateMb)
    .filter((value) => value !== null);
  return {
    rssMb,
    pssMb:
      pss.length === processes.length
        ? round(pss.reduce((sum, value) => sum + value, 0))
        : null,
    privateMb:
      priv.length === processes.length
        ? round(priv.reduce((sum, value) => sum + value, 0))
        : null,
    processes,
  };
}

export function groupProcesses(processes) {
  const groups = {};
  for (const row of processes ?? []) {
    const group = (groups[row.role] ??= {
      count: 0,
      rssMb: 0,
      pssMb: 0,
      privateMb: 0,
    });
    group.count += 1;
    group.rssMb += row.rssMb ?? 0;
    group.pssMb += row.pssMb ?? 0;
    group.privateMb += row.privateMb ?? 0;
  }
  for (const group of Object.values(groups)) {
    group.rssMb = round(group.rssMb);
    group.pssMb = round(group.pssMb);
    group.privateMb = round(group.privateMb);
  }
  return groups;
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
    totalCpuPct:
      totalCpuMs === null ? null : round((totalCpuMs / elapsed) * 100, 2),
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
  const server = await fakes.FakeClassifyServer.start();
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
      const rows = document.querySelectorAll(
        ".thread [data-message-id]",
      ).length;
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
      const chatMemory = collectMemory(app.pid);

      const settings = {
        coldMs: [],
        warmMs: [],
        coldTaskMs: [],
        warmTaskMs: [],
        tabs: [],
      };
      const settingsBefore = await cdp.metrics();
      const cold = await cdp.evaluate(openSettingsPage, mac);
      const settingsAfter = await cdp.metrics();
      settings.coldMs.push(cold.ms);
      settings.coldTaskMs.push(
        round(
          (settingsAfter.TaskDuration - settingsBefore.TaskDuration) * 1000,
        ),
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
        terminal2: null,
      };
      await sleep(1500);
      const terminalOneIdle = await measureIdleWindow(
        cdp,
        app.pid,
        options.idleMs,
        hertz,
      );
      panesOpen.terminal2 = await cdp.evaluate(splitTerminalPage, mac, 2);
      await sleep(1500);
      const terminalTwoIdle = await measureIdleWindow(
        cdp,
        app.pid,
        options.idleMs,
        hertz,
      );
      const panesHeap = await heapSnapshot(cdp);
      const panesMemory = collectMemory(app.pid);
      const panes = {
        ...panesOpen,
        terminalOneIdle,
        terminalTwoIdle,
        ...panesMemory,
        heapMb: panesHeap.heapMb,
        jsHeapNodes: panesHeap.nodes,
        listeners: panesHeap.listeners,
        ...(await cdp.evaluate(paneCountsPage)),
      };

      return {
        thread,
        chatOnly: { ...chatMemory, ...chatHeap },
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

async function measureBlankRun() {
  const app = await launch({ blank: true });
  try {
    await app.cdp.evaluate(blankReady);
    const memory = collectMemory(app.pid);
    const heap = await heapSnapshot(app.cdp);
    return { ...memory, ...heap };
  } finally {
    await app.close();
  }
}

async function measureTerminalDiffs(runs) {
  const terminalState = await import("@chaeyn/classify-protocol/terminal-state");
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
    if (!summary || summary.median === null) return "n/a";
    const suffix = unit ? ` ${unit}` : "";
    return `${summary.median}${suffix} (n=${summary.n}, spread ${summary.spread}${suffix})`;
  };
  const memoryLine = (label, memory) => {
    if (!memory?.pssMb || memory.pssMb.median === null) return;
    const roles = Object.entries(memory.roles ?? {}).map(
      ([role, group]) => `${role} ${stat(group.pssMb, "MB")}`,
    );
    lines.push(`  ${label} PSS by process: ${roles.join(", ") || "n/a"}`);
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
      `  idle ${stat(result.worker.idle.windowMs)}: task ${stat(result.worker.idle.taskMs)} (${stat(result.worker.idle.taskPct, "%")}), renderer CPU ${stat(result.worker.idle.rendererCpuMs)} (${stat(result.worker.idle.rendererCpuPct, "%")}), main CPU ${stat(result.worker.idle.mainCpuMs)}, all-process CPU ${stat(result.worker.idle.totalCpuMs)} (${stat(result.worker.idle.totalCpuPct, "%")})`,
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
      `  chat only RSS ${stat(result.chatOnly.rssMb, "MB")}; PSS ${stat(result.chatOnly.pssMb, "MB")}; all panes RSS ${stat(result.panes.rssMb, "MB")}; PSS ${stat(result.panes.pssMb, "MB")}`,
    );
    memoryLine("chat only", result.chatOnly);
    memoryLine("all panes", result.panes);
    lines.push(
      `  heap ${stat(result.panes.heapMb, "MB")}, DOM nodes ${stat(result.panes.domNodes, "")}, panes ${result.panes.panes.median}, worker rows ${result.panes.workerRows.median}, documents ${result.panes.documents.median}, terminals ${result.panes.terminals.median} (mounted ${result.panes.terminalMounted.median})`,
    );
    const idleLine = (label, idle) => {
      if (!idle) return;
      lines.push(
        `  idle with ${label} ${stat(idle.windowMs)}: renderer CPU ${stat(idle.rendererCpuMs)} (${stat(idle.rendererCpuPct, "%")}), all-process CPU ${stat(idle.totalCpuMs)} (${stat(idle.totalCpuPct, "%")}), main CPU ${stat(idle.mainCpuMs)}`,
      );
    };
    idleLine("one terminal", result.panes.terminalOneIdle);
    idleLine("two terminals", result.panes.terminalTwoIdle);
    lines.push("");
  }
  if (result.blank) {
    lines.push("Blank Electron window");
    lines.push(
      `  RSS ${stat(result.blank.rssMb, "MB")}; PSS ${stat(result.blank.pssMb, "MB")}; private ${stat(result.blank.privateMb, "MB")}`,
    );
    memoryLine("blank", result.blank);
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

function summarizeIdle(entries) {
  const pick = (key, digits = 1) =>
    summarize(
      entries.map((entry) => entry?.[key]),
      digits,
    );
  return {
    windowMs: pick("windowMs", 0),
    taskMs: pick("taskMs"),
    taskPct: pick("taskPct", 2),
    rendererCpuMs: pick("rendererCpuMs"),
    rendererCpuPct: pick("rendererCpuPct", 2),
    mainCpuMs: pick("mainCpuMs"),
    totalCpuMs: pick("totalCpuMs"),
    totalCpuPct: pick("totalCpuPct", 2),
  };
}

export function summarizeMemory(snapshots) {
  const list = snapshots.map((snapshot) => snapshot ?? {});
  const roleNames = new Set();
  for (const snapshot of list)
    for (const role of Object.keys(groupProcesses(snapshot.processes)))
      roleNames.add(role);
  const roles = {};
  for (const role of [...roleNames].sort()) {
    const groups = list
      .map((snapshot) => groupProcesses(snapshot.processes)[role])
      .filter(Boolean);
    roles[role] = {
      count: summarize(
        groups.map((group) => group.count),
        0,
      ),
      rssMb: summarize(groups.map((group) => group.rssMb)),
      pssMb: summarize(groups.map((group) => group.pssMb)),
      privateMb: summarize(groups.map((group) => group.privateMb)),
    };
  }
  return {
    rssMb: summarize(list.map((snapshot) => snapshot.rssMb)),
    pssMb: summarize(list.map((snapshot) => snapshot.pssMb)),
    privateMb: summarize(list.map((snapshot) => snapshot.privateMb)),
    roles,
  };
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
      openReads: sum(
        runs.flatMap((run) => [run.worker.openRequests["conversation.read"]]),
      ),
      rows: sum(
        runs.flatMap((run) => [run.worker.rows]),
        0,
      ),
      idle: {
        taskMs: worker((entry) => [entry.idle.taskMs]),
        taskPct: worker((entry) => [entry.idle.taskPct]),
        rendererCpuMs: worker((entry) => [entry.idle.rendererCpuMs]),
        rendererCpuPct: worker((entry) => [entry.idle.rendererCpuPct]),
        mainCpuMs: worker((entry) => [entry.idle.mainCpuMs]),
        totalCpuMs: worker((entry) => [entry.idle.totalCpuMs]),
        totalCpuPct: worker((entry) => [entry.idle.totalCpuPct]),
        windowMs: worker((entry) => [entry.idle.windowMs]),
      },
      updates: {
        taskMs: worker((entry) => [entry.updates.taskMs]),
        rendererCpuMs: worker((entry) => [entry.updates.rendererCpuMs]),
        mainCpuMs: worker((entry) => [entry.updates.mainCpuMs]),
        readsPerUpdate: worker((entry) => [entry.updates.readsPerUpdate]),
        conversationReads: worker(
          (entry) => [entry.updates.requests["conversation.read"]],
          0,
        ),
        approvalLists: worker(
          (entry) => [entry.updates.requests["approval.list"]],
          0,
        ),
        queueLists: worker(
          (entry) => [entry.updates.requests["conversation.queue.list"]],
          0,
        ),
      },
    };
  }
  if (runs[0]?.chatOnly) {
    result.chatOnly = summarizeMemory(runs.map((run) => run.chatOnly));
    const panes = runs.map((run) => run.panes);
    result.panes = {
      ...summarizeMemory(panes),
      heapMb: sum(panes.map((entry) => entry.heapMb)),
      domNodes: sum(
        panes.map((entry) => entry.domNodes),
        0,
      ),
      workerRows: sum(
        panes.map((entry) => entry.workerRows),
        0,
      ),
      documents: sum(
        panes.map((entry) => entry.documents),
        0,
      ),
      terminals: sum(
        panes.map((entry) => entry.terminals),
        0,
      ),
      terminalMounted: sum(
        panes.map((entry) => entry.terminalMounted),
        0,
      ),
      panes: sum(
        panes.map((entry) => entry.panes),
        0,
      ),
      terminalOneIdle: summarizeIdle(
        panes.map((entry) => entry.terminalOneIdle),
      ),
      terminalTwoIdle: summarizeIdle(
        panes.map((entry) => entry.terminalTwoIdle),
      ),
    };
  }
  if (runs.some((run) => run.pressure)) {
    result.pressure = {
      waitMs: sum(runs.map((run) => run.pressure?.wait?.waitedMs)),
      duringMs: sum(runs.map((run) => run.pressure?.duringMs)),
    };
  }
  return result;
}

function buildIfNeeded(options) {
  if (!options.skipBuild || !existsSync(path.join(rendererDir, "index.html"))) {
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
}

async function measuredRun(measure) {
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

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const selected = options.only ?? ["settings", "worker", "panes", "terminal"];
  const needApp =
    !options.blank && selected.some((name) => APP_SECTIONS.includes(name));
  const frameGate = needApp || options.blank ? await checkDisplayFrameGate() : null;
  if (options.blank) {
    const samples = [];
    for (let index = 0; index < options.runs; index += 1) {
      process.stdout.write(`run ${String(index + 1)}/${String(options.runs)} `);
      samples.push(await measuredRun(measureBlankRun));
      process.stdout.write("\n");
    }
    const blank = summarizeMemory(samples);
    const result = {
      runs: options.runs,
      options: {
        messages: options.messages,
        transcriptRows: options.transcriptRows,
        workerUpdates: options.workerUpdates,
        updateDelayMs: options.updateDelayMs,
        idleMs: options.idleMs,
      },
      frameGate,
      blank,
      samples,
    };
    console.log("");
    for (const line of renderReport(result)) console.log(line);
    if (options.json) {
      writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
      console.log(`\nwrote ${options.json}`);
    }
    return;
  }
  if (needApp) buildIfNeeded(options);
  const fakes = needApp ? await loadServerFakes() : null;
  const runs = [];
  if (needApp) {
    for (let index = 0; index < options.runs; index += 1) {
      process.stdout.write(`run ${String(index + 1)}/${String(options.runs)} `);
      const run = await measuredRun(() => measureAppRun(fakes, options));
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
    pressure: combined.pressure ?? null,
    frameGate,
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
