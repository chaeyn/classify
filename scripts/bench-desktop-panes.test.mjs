import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServerFakes } from "./bench-desktop.mjs";
import {
  combineRuns,
  countMethods,
  cpuMsFromTicks,
  groupProcesses,
  parseArgs,
  parseProcStat,
  parseSmapsRollup,
  renderReport,
  seedWorker,
  summarize,
  summarizeMemory,
} from "./bench-desktop-panes.mjs";

test("parseArgs reads the options and keeps the defaults", () => {
  assert.deepEqual(parseArgs([]), {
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
  });
  assert.deepEqual(
    parseArgs([
      "--runs",
      "3",
      "--messages",
      "50",
      "--transcript-rows",
      "20",
      "--worker-updates",
      "4",
      "--update-delay",
      "50",
      "--idle",
      "1000",
      "--only",
      "settings,terminal",
      "--json",
      "out.json",
      "--skip-build",
    ]),
    {
      runs: 3,
      messages: 50,
      transcriptRows: 20,
      workerUpdates: 4,
      updateDelayMs: 50,
      idleMs: 1000,
      json: "out.json",
      skipBuild: true,
      only: ["settings", "terminal"],
      blank: false,
    },
  );
  assert.equal(parseArgs(["--blank"]).blank, true);
});

test("parseArgs rejects bad input", () => {
  assert.throws(() => parseArgs(["--runs", "0"]), /positive whole number/);
  assert.throws(() => parseArgs(["--runs"]), /positive whole number/);
  assert.throws(() => parseArgs(["--only", "fly"]), /--only/);
  assert.throws(() => parseArgs(["--fast"]), /unknown option/);
});

test("summarize reports the median, spread, and p95", () => {
  assert.deepEqual(summarize([10, 4, 7, 2, 9]), {
    n: 5,
    median: 7,
    min: 2,
    max: 10,
    spread: 8,
    p95: 10,
  });
  assert.deepEqual(summarize([]), {
    n: 0,
    median: null,
    min: null,
    max: null,
    spread: null,
    p95: null,
  });
});

test("countMethods counts only the named methods", () => {
  const requests = [
    { method: "conversation.read" },
    { method: "conversation.read" },
    { method: "worker.list" },
    { method: "bot.list" },
  ];
  assert.deepEqual(countMethods(requests), {
    "conversation.read": 2,
    "conversation.queue.list": 0,
    "approval.list": 0,
    "worker.list": 1,
  });
});

test("parseProcStat reads ppid and utime plus stime after a comm with spaces", () => {
  const raw =
    "4242 (Electron Helper (renderer)) S 4241 4242 4242 0 -1 4194304 1 0 0 0 17 5 0 0 20 0 1 0 12345 100 200";
  assert.deepEqual(parseProcStat(raw, 4242), {
    pid: 4242,
    ppid: 4241,
    ticks: 22,
  });
  assert.equal(parseProcStat("garbage", 1), null);
  assert.equal(cpuMsFromTicks(150, 100), 1500);
});

test("parseSmapsRollup reads PSS and private pages", () => {
  const raw = [
    "00400000-7fff0000 ---p 00000000 00:00 0",
    "Rss:               24000 kB",
    "Pss:               12000 kB",
    "Pss_Anon:           5000 kB",
    "Private_Clean:      1500 kB",
    "Private_Dirty:      2500 kB",
    "Private_Hugetlb:       0 kB",
    "Shared_Clean:       3000 kB",
  ].join("\n");
  assert.deepEqual(parseSmapsRollup(raw), {
    pssKb: 12000,
    privateKb: 4000,
  });
  assert.equal(parseSmapsRollup("garbage"), null);
  const grouped = groupProcesses([
    { pid: 1, role: "main", rssMb: 100, pssMb: 60, privateMb: 40 },
    { pid: 2, role: "renderer", rssMb: 200, pssMb: 120, privateMb: 80 },
    { pid: 3, role: "renderer", rssMb: 50, pssMb: 30, privateMb: 20 },
  ]);
  assert.deepEqual(grouped.renderer, {
    count: 2,
    rssMb: 250,
    pssMb: 150,
    privateMb: 100,
  });
  const summary = summarizeMemory([
    {
      rssMb: 350,
      pssMb: 210,
      privateMb: 140,
      processes: [
        { pid: 1, role: "main", rssMb: 100, pssMb: 60, privateMb: 40 },
        { pid: 2, role: "renderer", rssMb: 250, pssMb: 150, privateMb: 100 },
      ],
    },
  ]);
  assert.equal(summary.pssMb.median, 210);
  assert.equal(summary.roles.renderer.pssMb.median, 150);
});

test("seedWorker adds a worker transcript conversation and a running Worker", async () => {
  const fakes = await loadServerFakes();
  const server = await fakes.FakeClassifyServer.start();
  try {
    server.createBot("bench-long", "Long Thread");
    const seeded = await seedWorker(server, fakes.text, 5);
    assert.equal(seeded.workerId, "bench-worker");
    const conversation = server.conversation(seeded.conversationId);
    assert.equal(conversation.kind, "worker");
    assert.equal(conversation.bot, "bench-long");
    const rows = server.messages(seeded.conversationId);
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["user", "assistant", "user", "assistant", "user"],
    );
    assert.deepEqual(
      rows.map((row) => row.seq),
      [1, 2, 3, 4, 5],
    );
    const worker = server.workers().find((row) => row.id === "bench-worker");
    assert.match(String(worker?.transcript), /^bench-worker/);
    assert.equal(worker?.status, "running");
  } finally {
    await server.close();
  }
});

test("renderReport prints combined summaries", () => {
  const stat = (value) => ({
    n: 5,
    median: value,
    min: value,
    max: value,
    spread: 0,
    p95: value,
  });
  const result = {
    settings: {
      coldMs: stat(120),
      warmMs: stat(40),
      coldTaskMs: stat(30),
      warmTaskMs: stat(10),
    },
    worker: {
      openMs: stat(50),
      rows: stat(50),
      openReads: stat(1),
      openTaskMs: stat(5),
      idle: {
        windowMs: stat(10000),
        taskMs: stat(12),
        taskPct: stat(0.12),
        rendererCpuMs: stat(20),
        rendererCpuPct: stat(0.2),
        mainCpuMs: stat(8),
      },
      updates: {
        readsPerUpdate: stat(1),
        conversationReads: stat(10),
        approvalLists: stat(10),
        queueLists: stat(10),
        taskMs: stat(200),
        rendererCpuMs: stat(210),
        mainCpuMs: stat(40),
      },
    },
    chatOnly: { rssMb: stat(700) },
    panes: {
      rssMb: stat(900),
      heapMb: stat(120),
      domNodes: stat(30000),
      workerRows: stat(50),
      documents: stat(1),
      terminals: stat(2),
      terminalMounted: stat(2),
      panes: stat(4),
    },
    terminalDiffs: {
      fixture: "redraw",
      states: 48,
      runs: 5,
      bytesPerFrame: 100,
      rawBytes: 1000,
      vtCharsPerRun: 5000,
      perFrameMs: stat(1.5),
      perRunMs: stat(72),
    },
  };
  const lines = renderReport(result);
  assert.ok(lines.some((line) => line.includes("cold open: 120 ms")));
  assert.ok(lines.some((line) => line.includes("all panes RSS 900 MB")));
  assert.ok(lines.some((line) => line.includes("per frame: 1.5 ms")));
  assert.ok(
    lines.some((line) => line.includes("reads/update 1 (n=5, spread 0)")),
  );
});

test("combineRuns keeps the sample count across runs", () => {
  const run = {
    chatOnly: { rssMb: 700, heapMb: 20, nodes: 100, listeners: 10 },
    settings: {
      coldMs: [100],
      warmMs: [40, 41],
      coldTaskMs: [10],
      warmTaskMs: [5, 6],
    },
    worker: {
      openMs: 50,
      rows: 50,
      openRequests: { "conversation.read": 1 },
      openTaskMs: 5,
      idle: {
        windowMs: 100,
        taskMs: 10,
        taskPct: 1,
        rendererCpuMs: 20,
        rendererCpuPct: 2,
        mainCpuMs: 8,
      },
      updates: {
        taskMs: 200,
        rendererCpuMs: 210,
        mainCpuMs: 40,
        readsPerUpdate: 1,
        requests: {
          "conversation.read": 10,
          "approval.list": 10,
          "conversation.queue.list": 10,
        },
      },
    },
    panes: {
      rssMb: 900,
      heapMb: 120,
      domNodes: 30000,
      workerRows: 50,
      documents: 1,
      terminals: 2,
      terminalMounted: 2,
      panes: 4,
    },
  };
  const combined = combineRuns([run, run]);
  assert.equal(combined.settings.coldMs.n, 2);
  assert.equal(combined.settings.warmMs.n, 4);
  assert.equal(combined.settings.coldMs.median, 100);
  assert.equal(combined.worker.updates.conversationReads.median, 10);
  assert.equal(combined.panes.rssMb.median, 900);
});
