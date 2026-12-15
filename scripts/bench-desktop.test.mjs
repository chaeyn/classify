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
  bundleSizes,
  clearCompileCache,
  loadServerFakes,
  median,
  parseArgs,
  percentile,
  replyOfLength,
  reportLines,
  seedServer,
  SERVER_BOTS,
  streamReply,
  summarizeStartups,
  treeRssMb,
} from "./bench-desktop.mjs";

test("parseArgs reads the options and keeps the defaults", () => {
  assert.deepEqual(parseArgs([]), {
    runs: 5,
    messages: 600,
    json: null,
    skipBuild: false,
    startupOnly: false,
    only: null,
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
    },
  );
  assert.equal(parseArgs(["--server-only"]).only, "server");
  assert.equal(parseArgs(["--gateway-only"]).only, "gateway");
  assert.equal(parseArgs(["--server-only", "--server-only"]).only, "server");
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
  const dir = mkdtempSync(path.join(tmpdir(), "maru-bench-test-"));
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
  firstOpenMs: 120,
  reopenMs: 40,
  reopenCompleteMs: 60,
  stream: {
    domUpdates: 5,
    taskMs: 800,
    scriptMs: 500,
    layoutMs: 100,
    styleMs: 50,
    frames: 300,
    p95FrameMs: 16.7,
    maxFrameMs: 40,
    slowFrames: 1,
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
  idle5s: { taskMs: 30, scriptMs: 5, layoutMs: 0, styleMs: 0 },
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
  const server = await fakes.FakeMaruServer.start();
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
  const server = await fakes.FakeMaruServer.start();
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
  const home = mkdtempSync(path.join(tmpdir(), "maru-bench-cache-"));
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
