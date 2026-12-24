import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  assertFrameRate,
  bundleSizes,
  clearCompileCache,
  evaluateFrameGate,
  frameRate,
  HARD_MIN_FRAMES_PER_SECOND,
  loadServerFakes,
  median,
  parseArgs,
  parsePressure,
  percentile,
  pressureDeltaMs,
  replyOfLength,
  reportLines,
  seedServer,
  SERVER_BOTS,
  streamReply,
  summarizeStartups,
  treeRssMb,
  waitForLowPressure,
  waitForStreamEnd,
} from "./bench-desktop.mjs";

test("parseArgs reads the options and keeps the defaults", () => {
  assert.deepEqual(parseArgs([]), {
    runs: 5,
    messages: 600,
    json: null,
    skipBuild: false,
    startupOnly: false,
    only: null,
    blank: false,
  });
  assert.deepEqual(
    parseArgs([
      "--runs",
      "3",
      "--messages",
      "50",
      "--json",
      "out.json",
      "--skip-build",
    ]),
    {
      runs: 3,
      messages: 50,
      json: "out.json",
      skipBuild: true,
      startupOnly: false,
      only: null,
      blank: false,
    },
  );
  assert.equal(parseArgs(["--server-only"]).only, "server");
  assert.equal(parseArgs(["--gateway-only"]).only, "gateway");
  assert.equal(parseArgs(["--server-only", "--server-only"]).only, "server");
  assert.equal(parseArgs(["--blank"]).blank, true);
});

test("parseArgs rejects bad input", () => {
  assert.throws(() => parseArgs(["--runs", "0"]), /positive whole number/);
  assert.throws(() => parseArgs(["--runs"]), /positive whole number/);
  assert.throws(() => parseArgs(["--fast"]), /unknown option/);
  assert.throws(
    () => parseArgs(["--server-only", "--gateway-only"]),
    /exclude each other/,
  );
});

test("median and percentile", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.ok(Number.isNaN(median([])));
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(percentile([10, 20], 0.5), 20);
});

test("bundleSizes counts what index.html loads and every chunk", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "classify-bench-test-"));
  try {
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(
      path.join(dir, "index.html"),
      '<script type="module" src="./assets/index-a.js"></script><link rel="stylesheet" href="./assets/index-b.css">',
    );
    writeFileSync(path.join(dir, "assets", "index-a.js"), "x".repeat(2048));
    writeFileSync(path.join(dir, "assets", "index-b.css"), "y".repeat(1024));
    writeFileSync(path.join(dir, "assets", "lazy-c.js"), "z".repeat(1024));
    assert.deepEqual(bundleSizes(dir), {
      startupJsKb: 2,
      startupCssKb: 1,
      totalJsKb: 3,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const bundle = { startupJsKb: 700, startupCssKb: 150, totalJsKb: 1800 };
const startup = (chatReadyMs) => ({
  windowShownMs: 300,
  rendererStartMs: 250,
  firstPaintMs: null,
  chatReadyMs,
});
const thread = (heapMb) => ({
  messages: 10,
  bubblesInDom: 10,
  domNodes: 900,
  frameGate: { frames: 180, ms: 3000, fps: 60, minimum: 50, passed: true },
  firstOpenMs: 120,
  reopenMs: 40,
  reopenCompleteMs: 60,
  stream: {
    cpu: {
      domUpdates: 5,
      elapsedMs: 1000,
      taskMs: 800,
      scriptMs: 500,
      layoutMs: 100,
      styleMs: 50,
    },
    frames: {
      frames: 300,
      p95FrameMs: 16.7,
      maxFrameMs: 40,
      slowFrames: 1,
      framesOver50: 0,
    },
  },
  longStream: {
    cpu: {
      domUpdates: 5,
      elapsedMs: 1000,
      taskMs: 900,
      scriptMs: 600,
      layoutMs: 80,
      styleMs: 40,
    },
    frames: {
      frames: 300,
      p95FrameMs: 16.7,
      maxFrameMs: 33,
      slowFrames: 0,
      framesOver50: 0,
    },
  },
  floor: {
    durationMs: 1000,
    checks: 50,
    domUpdates: 0,
    taskMs: 12,
    scriptMs: 2,
    layoutMs: 0,
    styleMs: 0,
  },
  scroll: {
    taskMs: 200,
    scriptMs: 20,
    layoutMs: 90,
    styleMs: 30,
    frames: 120,
    p95FrameMs: 16.7,
    maxFrameMs: 20,
    slowFrames: 0,
  },
  settledIdle: {
    settleMs: 8000,
    windowMs: 5000,
    taskMs: 30,
    scriptMs: 5,
    layoutMs: 0,
    styleMs: 0,
  },
  memory: {
    rssMb: heapMb * 20,
    before: { heapMb, nodes: 900, listeners: 80 },
    heapGrowthMb: 0.5,
    nodeGrowth: 4,
    listenerGrowth: 0,
  },
});

test("reportLines prints the Gateway and server values on the same rows", () => {
  const lines = reportLines({
    bundle,
    messages: 10,
    columns: [
      {
        label: "Gateway bot",
        startup: startup(500),
        coldStartup: startup(540),
        thread: thread(20),
      },
      {
        label: "Server bot",
        startup: startup(650),
        coldStartup: startup(710),
        thread: thread(24),
      },
    ],
  });
  const find = (label) =>
    lines.find((text) => text.trimStart().startsWith(label));
  const findAfter = (heading, label) =>
    lines
      .slice(lines.findIndex((text) => text.startsWith(heading)))
      .find((text) => text.trimStart().startsWith(label));
  assert.ok(
    lines.includes("Startup, warm launch (median; from process launch)"),
  );
  assert.ok(
    lines.includes("Startup, cold launch (first launch; from process launch)"),
  );
  assert.match(find("Gateway bot"), /Gateway bot\s+Server bot$/);
  assert.match(
    findAfter("Startup, warm launch", "chat interactive (thread + composer)"),
    /500 ms\s+650 ms$/,
  );
  assert.match(
    findAfter("Startup, cold launch", "chat interactive (thread + composer)"),
    /540 ms\s+710 ms$/,
  );
  assert.match(find("first contentful paint"), /n\/a\s+n\/a$/);
  assert.match(find("JS heap"), /20 MB\s+24 MB$/);
  assert.match(find("memory of all app processes (RSS)"), /400 MB\s+480 MB$/);
  assert.match(find("startup JS"), /700 kB$/);
  assert.match(find("harness floor, no reply"), /12 ms\s+12 ms$/);
  assert.match(find("renderer busy during settled 5 s idle"), /30 ms\s+30 ms$/);
  assert.ok(lines.includes("Long thread (10 messages)"));
  const header = find("Gateway bot");
  const row = findAfter(
    "Startup, warm launch",
    "chat interactive (thread + composer)",
  );
  assert.equal(row.indexOf("650 ms"), header.indexOf("Server bot"));
});

test("reportLines leaves out the thread rows on a startup-only run", () => {
  const lines = reportLines({
    bundle,
    messages: 10,
    columns: [{ label: "Server bot", startup: startup(650), thread: null }],
  });
  assert.ok(lines.some((text) => /Server bot$/.test(text)));
  assert.ok(!lines.some((text) => text.startsWith("Long thread")));
  assert.ok(!lines.some((text) => text.includes("Gateway bot")));
});

test("seedServer adds the bench bots and a long thread on the first", async () => {
  const fakes = await loadServerFakes();
  const server = await fakes.FakeClassifyServer.start();
  try {
    const conversation = seedServer(server, 5, fakes.text);
    assert.deepEqual(
      server.bots().map((bot) => [bot.id, bot.name]),
      SERVER_BOTS.map((bot) => [bot.id, bot.name]),
    );
    const rows = server.messages(conversation);
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["user", "assistant", "user", "assistant", "user"],
    );
    assert.deepEqual(
      rows.map((row) => row.seq),
      [1, 2, 3, 4, 5],
    );
    assert.equal(rows[0].text, `${fakes.text.LONG_THREAD_QUESTIONS[0]} (#1)`);
    assert.equal(rows[3].text, fakes.text.LONG_THREAD_REPLIES[1]);
    assert.equal(rows[4].text, `${fakes.text.LONG_THREAD_QUESTIONS[2]} (#3)`);
    assert.deepEqual(server.messages(`${SERVER_BOTS[1].id}-main`), []);
  } finally {
    await server.close();
  }
});

test("streamReply streams the reply word by word and ends the turn", async () => {
  const fakes = await loadServerFakes();
  const server = await fakes.FakeClassifyServer.start();
  try {
    const conversation = seedServer(server, 0, fakes.text);
    const turn = server.userMessage(conversation, "bench-send", "benchmark");
    const deltas = [];
    const delta = server.delta.bind(server);
    server.delta = (turnId, message, text) => {
      deltas.push(text);
      delta(turnId, message, text);
    };
    await streamReply(server, turn.id, "one two three", {
      startMs: 0,
      wordMs: 0,
    });
    assert.deepEqual(deltas, ["one", " two", " three"]);
    assert.equal(server.turn(turn.id).state, "done");
    const reply = server.messages(conversation).at(-1);
    assert.equal(reply.kind, "assistant");
    assert.equal(reply.text, "one two three");
  } finally {
    await server.close();
  }
});

test("frameRate accepts 50 frames a second and rejects a throttled display", () => {
  assert.deepEqual(frameRate({ frames: 180, ms: 3000 }), {
    frames: 180,
    ms: 3000,
    fps: 60,
    minimum: 50,
    passed: true,
  });
  assert.equal(frameRate({ frames: 149, ms: 3000 }).passed, false);
  assert.equal(assertFrameRate({ frames: 150, ms: 3000 }).passed, true);
  assert.throws(
    () => assertFrameRate({ frames: 116, ms: 3000 }),
    /display is throttled/,
  );
  assert.equal(HARD_MIN_FRAMES_PER_SECOND, 30);
});

test("evaluateFrameGate retries a slightly low sample once and passes", async () => {
  const samples = [
    { frames: 149, ms: 3000 },
    { frames: 170, ms: 3000 },
  ];
  const lengths = [];
  const result = await evaluateFrameGate((ms) => {
    lengths.push(ms);
    return samples.shift();
  });
  assert.deepEqual(lengths, [3000, 3000]);
  assert.equal(samples.length, 0);
  assert.equal(result.passed, true);
  assert.equal(result.retried, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.frames, 170);
  assert.equal(result.ms, 3000);
  assert.equal(result.fps, 56.7);
  assert.equal(result.minimum, 50);
  assert.equal(result.hardMinimum, 30);
  assert.equal(result.warning, null);
});

test("evaluateFrameGate tolerates a hosted-runner rate with a warning", async () => {
  const samples = [
    { frames: 126, ms: 3015 },
    { frames: 126, ms: 3015 },
  ];
  const result = await evaluateFrameGate(() => samples.shift());
  assert.equal(result.passed, true);
  assert.equal(result.retried, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.frames, 126);
  assert.equal(result.ms, 3015);
  assert.equal(result.fps, 41.8);
  assert.equal(result.minimum, 50);
  assert.equal(result.hardMinimum, 30);
  assert.match(result.warning, /126 frames in 3015 ms/);
  assert.match(result.warning, /41\.8 per second/);
  assert.match(result.warning, /30 fps hard floor/);
});

test("evaluateFrameGate accepts a 50 fps display without a retry", async () => {
  let calls = 0;
  const result = await evaluateFrameGate(() => {
    calls += 1;
    return { frames: 150, ms: 3000 };
  });
  assert.equal(calls, 1);
  assert.equal(result.passed, true);
  assert.equal(result.retried, false);
  assert.equal(result.attempts, 1);
  assert.equal(result.fps, 50);
  assert.equal(result.warning, null);
});

test("evaluateFrameGate fails a clearly broken frame rate", async () => {
  let calls = 0;
  await assert.rejects(
    evaluateFrameGate(() => {
      calls += 1;
      return { frames: 60, ms: 3000 };
    }),
    /display is throttled: 60 frames in 3000 ms \(20 per second, needs at least 50\)/,
  );
  assert.equal(calls, 2);
});

test("parsePressure reads the some and full totals", () => {
  const raw = [
    "some avg10=1.25 avg60=0.50 avg300=0.04 total=5106451970",
    "full avg10=2.00 avg60=0.00 avg300=0.00 total=12",
  ].join("\n");
  assert.deepEqual(parsePressure(raw), {
    some: { avg10: 1.25, avg60: 0.5, avg300: 0.04, totalUs: 5106451970 },
    full: { avg10: 2, avg60: 0, avg300: 0, totalUs: 12 },
  });
  assert.equal(parsePressure("garbage"), null);
  assert.equal(parsePressure("some avg10=0.00 avg60=0.00 avg300=0.00"), null);
  assert.equal(
    pressureDeltaMs(
      { some: { totalUs: 1_000_000 } },
      { some: { totalUs: 1_040_000 } },
    ),
    40,
  );
  assert.equal(pressureDeltaMs(null, null), null);
});

test("waitForLowPressure returns once a window is under the limit", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "classify-pressure-"));
  try {
    const file = path.join(dir, "cpu");
    writeFileSync(
      file,
      "some avg10=0.00 avg60=0.00 avg300=0.00 total=5000\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
    );
    const result = await waitForLowPressure({ file, windowMs: 1 });
    assert.equal(result.pressureMs, 0);
    assert.equal(result.tries, 1);
    assert.equal(result.limitMs, 40);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("waitForStreamEnd checks only the last four rows and ends when the draft leaves", async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const makeRow = () => {
    const state = { draft: false, progress: false, queries: [] };
    return {
      state,
      querySelector(selector) {
        state.queries.push(selector);
        assert.equal(selector, '[data-streaming="true"], .run-progress');
        if (state.draft)
          return {
            getAttribute: (name) => (name === "data-streaming" ? "true" : null),
          };
        if (state.progress) return { getAttribute: () => null };
        return null;
      },
    };
  };
  const rows = Array.from({ length: 6 }, makeRow);
  rows[0].state.draft = true;
  rows[5].state.progress = true;
  const thread = { children: rows };
  const observed = [];
  const previous = {
    document: globalThis.document,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };
  globalThis.document = {
    querySelector(selector) {
      assert.equal(selector, ".thread");
      return thread;
    },
  };
  globalThis.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target, options) {
      observed.push({ target, options });
    }
    disconnect() {}
  };
  globalThis.requestAnimationFrame = (callback) =>
    setTimeout(() => callback(performance.now()), 0);
  try {
    let resolved = false;
    const promise = waitForStreamEnd().then((result) => {
      resolved = true;
      return result;
    });
    await sleep(30);
    assert.equal(resolved, false);
    rows[5].state.draft = true;
    rows[5].state.progress = false;
    await sleep(260);
    assert.equal(resolved, false);
    rows[5].state.draft = false;
    const result = await promise;
    assert.equal(typeof result.elapsedMs, "number");
    assert.equal(rows[0].state.queries.length, 0);
    assert.equal(rows[1].state.queries.length, 0);
    for (const row of rows.slice(2)) assert.ok(row.state.queries.length > 0);
    assert.ok(observed.length > 0);
    assert.ok(observed.every(({ target }) => rows.slice(2).includes(target)));
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
});

test("treeRssMb adds up a process and everything below it", () => {
  const table = [
    "  10   1  2048",
    "  11  10  1024",
    "  12  11  512",
    "  20   1  4096",
    "garbage",
  ].join("\n");
  assert.equal(treeRssMb(table, 10), 3.5);
  assert.equal(treeRssMb(table, 20), 4);
  assert.equal(treeRssMb(table, 99), 0);
});

test("replyOfLength repeats the long reply in numbered parts up to the length", async () => {
  const fakes = await loadServerFakes();
  const reply = replyOfLength(fakes.text, 20_000);
  assert.ok(reply.length >= 20_000);
  assert.ok(reply.length < 20_000 + fakes.text.LONG_REPLY.length + 20);
  assert.ok(reply.startsWith(`## Part 1\n\n${fakes.text.LONG_REPLY}`));
  const parts = reply.match(/^## Part \d+$/gm);
  assert.equal(parts.at(-1), `## Part ${parts.length}`);
});

test("summarizeStartups reports cold and warm launches separately", () => {
  const cold = {
    windowShown: 300.4,
    rendererStart: 200.2,
    firstPaint: null,
    chatReady: 410.6,
  };
  const warm = [
    {
      windowShown: 280,
      rendererStart: 180,
      firstPaint: null,
      chatReady: 350.2,
    },
    { windowShown: 290, rendererStart: 190, firstPaint: 100, chatReady: 368.4 },
  ];
  assert.deepEqual(summarizeStartups(cold, warm), {
    startups: warm,
    startup: {
      windowShownMs: 285,
      rendererStartMs: 185,
      firstPaintMs: 100,
      chatReadyMs: 359,
    },
    coldStartup: {
      windowShownMs: 300,
      rendererStartMs: 200,
      firstPaintMs: null,
      chatReadyMs: 411,
    },
    coldStartups: [cold],
  });
});

test("clearCompileCache removes only the compile cache from a profile", () => {
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-cache-"));
  try {
    const cache = path.join(home, "user-data", "compile-cache", "1.0.0");
    mkdirSync(cache, { recursive: true });
    writeFileSync(path.join(cache, "entry"), "x");
    writeFileSync(path.join(home, "user-data", "maru-server.json"), "{}");
    clearCompileCache(home);
    assert.equal(
      existsSync(path.join(home, "user-data", "compile-cache")),
      false,
    );
    assert.equal(
      existsSync(path.join(home, "user-data", "maru-server.json")),
      true,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  assert.doesNotThrow(() => clearCompileCache(null));
});
