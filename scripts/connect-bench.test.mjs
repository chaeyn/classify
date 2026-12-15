import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeRelay, parseArgs, quantile, round, summarize, DelayLine } from "./connect-bench.mjs";
import { labArgs } from "./connect-bench-lab.mjs";

test("parseArgs takes the path, run counts, transfer size, and ice mode", () => {
  const options = parseArgs([
    "--path",
    "direct",
    "--ice",
    "host",
    "--runs",
    "20",
    "--rpc-calls",
    "40",
    "--transfer-runs",
    "3",
    "--transfer-bytes",
    "1048576",
    "--json",
    "out.json",
    "--local-relay",
    "--skip-transfer",
    "--skip-token",
    "--skip-chat",
  ]);
  assert.equal(options.path, "direct");
  assert.equal(options.ice, "host");
  assert.equal(options.runs, 20);
  assert.equal(options.rpcCalls, 40);
  assert.equal(options.transferRuns, 3);
  assert.equal(options.transferBytes, 1048576);
  assert.equal(options.json, "out.json");
  assert.equal(options.localRelay, true);
  assert.equal(options.skipTransfer, true);
  assert.equal(options.skipToken, true);
  assert.equal(options.skipChat, true);
});

test("parseArgs takes lab netem, relay window, and hole punch flags", () => {
  const options = parseArgs([
    "--delay-ms",
    "150",
    "--loss-pct",
    "5",
    "--retransmit-ms",
    "250",
    "--relay-seconds",
    "60",
    "--hole-punch-only",
  ]);
  assert.equal(options.delayMs, 150);
  assert.equal(options.lossPct, 5);
  assert.equal(options.retransmitMs, 250);
  assert.equal(options.relaySeconds, 60);
  assert.equal(options.holePunchOnly, true);
});

test("parseArgs takes the split server and client session flags", () => {
  const options = parseArgs([
    "--serve-session",
    "session.json",
    "--server-out",
    "server.json",
    "--client-session",
    "client.json",
  ]);
  assert.equal(options.serveSession, "session.json");
  assert.equal(options.serverOut, "server.json");
  assert.equal(options.clientSession, "client.json");
});

test("parseArgs refuses bad paths, ice modes, counts, and percentages", () => {
  assert.throws(() => parseArgs(["--path", "webrtc"]), /--path takes address, relay, or direct/);
  assert.throws(() => parseArgs(["--ice", "relay"]), /--ice takes host or stun/);
  assert.throws(() => parseArgs(["--runs", "0"]), /--runs needs a positive whole number/);
  assert.throws(() => parseArgs(["--loss-pct", "101"]), /--loss-pct needs a number from 0 to 100/);
  assert.throws(() => parseArgs(["--delay-ms", "-1"]), /--delay-ms needs a number of 0 or more/);
  assert.throws(() => parseArgs(["--nope"]), /unknown option --nope/);
});

test("normalizeRelay stores http(s) and dials ws(s)", () => {
  assert.deepEqual(normalizeRelay("https://relay.example.com/"), {
    stored: "https://relay.example.com",
    socket: "wss://relay.example.com",
  });
  assert.deepEqual(normalizeRelay("http://127.0.0.1:8787"), {
    stored: "http://127.0.0.1:8787",
    socket: "ws://127.0.0.1:8787",
  });
});

test("summarize keeps run count, quantiles, and spread", () => {
  assert.deepEqual(summarize([4, 1, 3, 2]), {
    runs: 4,
    samples: 4,
    p50: 2.5,
    p95: 3.85,
    min: 1,
    max: 4,
    spread: 3,
  });
  assert.equal(quantile([10], 0.95), 10);
  assert.equal(quantile([], 0.5), null);
  assert.equal(round(1.2345, 2), 1.23);
  assert.equal(round(Number.NaN), null);
  assert.deepEqual(summarize([]), { runs: 0, samples: 0, p50: null, p95: null, min: null, max: null, spread: null });
});

test("labArgs adds the 150 ms / 5% defaults once and keeps overrides", () => {
  assert.deepEqual(labArgs(["--path", "relay"]), ["--path", "relay", "--delay-ms", "150", "--loss-pct", "5"]);
  assert.deepEqual(labArgs(["--path", "relay", "--delay-ms", "40", "--loss-pct=1"]), [
    "--path",
    "relay",
    "--delay-ms",
    "40",
    "--loss-pct=1",
  ]);
});

test("DelayLine delivers frames in the order it received them", async () => {
  const delivered = [];
  const line = new DelayLine(
    (item) => delivered.push(item),
    { delayMs: 2, lossPct: 0, retransmitMs: 0 },
  );
  line.push(1);
  line.push(2);
  line.push(3);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(delivered, [1, 2, 3]);
  line.push(4);
  line.close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(delivered, [1, 2, 3]);
});
