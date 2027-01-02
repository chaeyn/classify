import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CLIENT_ERROR_MARKER,
  TRANSFER_MARKER,
  clientErrorMarker,
  normalizeRelay,
  parseArgs,
  postClientErrorMarker,
  quantile,
  round,
  summarize,
  waitForClientMarker,
  DelayLine,
  ProtocolClient,
  fileAskHandler,
  createKeyClient,
  measureAppVersionRpc,
  measureNetworkChange,
  measureNetworkWatch,
  measureRpc,
  watchRelayPath,
} from "./connect-bench.mjs";
import { labArgs } from "./connect-bench-lab.mjs";
import * as protocol from "../packages/protocol/dist/index.js";
import * as connect from "../packages/protocol/dist/connect/index.js";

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

test("parseArgs takes network-change runs on the direct path", () => {
  const options = parseArgs(["--path", "direct", "--network-runs", "5"]);
  assert.equal(options.networkRuns, 5);
  assert.throws(() => parseArgs(["--path", "relay", "--network-runs", "1"]), /--network-runs needs --path direct/);
});

test("parseArgs takes network watch, defaults its runs, and keeps the timeout", () => {
  const watched = parseArgs(["--path", "direct", "--network-watch"]);
  assert.equal(watched.networkWatch, true);
  assert.equal(watched.networkRuns, 5);
  const timed = parseArgs([
    "--path",
    "direct",
    "--network-watch",
    "--runs",
    "3",
    "--network-timeout-ms",
    "1500",
    "--network-direct-timeout-ms",
    "1200",
  ]);
  assert.equal(timed.networkRuns, 3);
  assert.equal(timed.networkTimeoutMs, 1500);
  assert.equal(timed.networkDirectTimeoutMs, 1200);
  assert.equal(watched.networkDirectTimeoutMs, 5000);
  const client = parseArgs(["--client-session", "client.json", "--network-watch"]);
  assert.equal(client.networkWatch, true);
  assert.equal(client.networkRuns, 0);
  assert.throws(() => parseArgs(["--path", "relay", "--network-watch"]), /--network-watch needs --path direct/);
  assert.throws(() => parseArgs(["--path", "direct", "--network-timeout-ms", "0"]), /--network-timeout-ms needs a positive whole number/);
});

test("parseArgs takes the network-watch simulation on the direct path only", () => {
  const options = parseArgs(["--path", "direct", "--network-watch-simulate", "--runs", "3"]);
  assert.equal(options.networkWatch, true);
  assert.equal(options.networkWatchSimulate, true);
  assert.equal(options.networkWatchFlap, 0);
  assert.equal(options.networkRuns, 3);
  assert.throws(
    () => parseArgs(["--path", "relay", "--network-watch-simulate"]),
    /--network-watch-simulate needs --path direct/,
  );
  assert.throws(
    () => parseArgs(["--client-session", "client.json", "--network-watch-simulate"]),
    /--network-watch-simulate needs --path direct/,
  );
});

test("parseArgs takes network-watch flap for the simulation only", () => {
  const options = parseArgs([
    "--path",
    "direct",
    "--network-watch-simulate",
    "--network-watch-flap",
    "6",
    "--runs",
    "20",
  ]);
  assert.equal(options.networkWatchFlap, 6);
  assert.equal(options.networkRuns, 20);
  assert.throws(
    () => parseArgs(["--path", "direct", "--network-watch-flap", "6"]),
    /--network-watch-flap needs --network-watch-simulate/,
  );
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

function benchClient(onAsk, binary, privateKey = generateKeyPairSync("ed25519").privateKey) {
  const sentText = [];
  const sentBinary = [];
  let binaryListener = null;
  let onMessage = null;
  const transport = {
    sent: 0,
    received: 0,
    send(data) {
      sentText.push(new TextDecoder().decode(data));
    },
    sendText(text) {
      sentText.push(text);
    },
    close() {},
    setOnMessage(listener) {
      onMessage = listener;
    },
    setOnClose() {},
  };
  const channel =
    binary === undefined
      ? undefined
      : {
          send: (data) => sentBinary.push(new Uint8Array(data)),
          subscribe: (listener) => {
            binaryListener = listener;
            return () => {};
          },
        };
  const client = new ProtocolClient(
    transport,
    { device: "test-box", privateKey, onAsk, binary: channel },
    protocol,
    connect,
  );
  return {
    client,
    sentText,
    sentBinary,
    deliver(frame) {
      onMessage(new TextEncoder().encode(JSON.stringify(frame)));
    },
    deliverBinary(data) {
      binaryListener(new Uint8Array(data));
    },
  };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("the bench client pulls a file in 64 KiB channel 3 pieces", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bench-client-"));
  const content = Buffer.alloc(connect.FILES_PIECE_BYTES + 123);
  for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
  const file = path.join(dir, "source.bin");
  writeFileSync(file, content);
  const handle = await openFile(file, "r");
  try {
    const harness = benchClient(
      fileAskHandler({ transferBytes: content.length, fileHandle: handle }, connect),
      true,
    );
    harness.deliver({
      ask: 9,
      name: "device.pull",
      params: { path: "~/source.bin", offset: 0, binary: true },
    });
    await waitFor(() => harness.sentText.length === 1);
    assert.deepEqual(JSON.parse(harness.sentText[0]), {
      answer: 9,
      ok: true,
      result: { data: "", size: content.length },
    });
    const frames = harness.sentBinary.map((raw) => connect.decodeFileFrame(raw));
    assert.deepEqual(frames.map((frame) => frame?.kind), [
      connect.FILES_FRAME_PULL,
      connect.FILES_FRAME_PULL,
      connect.FILES_FRAME_END,
    ]);
    const pieces = frames.slice(0, -1).map((frame) => Buffer.from(frame.payload));
    assert.equal(pieces[0].length, connect.FILES_PIECE_BYTES);
    assert.deepEqual(Buffer.concat(pieces), content);
    assert.ok(frames.every((frame) => frame?.ask === 9));
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bench client keeps base64 JSON pulls on the legacy channel", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bench-client-"));
  const content = Buffer.from("legacy bench pull");
  const file = path.join(dir, "source.bin");
  writeFileSync(file, content);
  const handle = await openFile(file, "r");
  try {
    const harness = benchClient(
      fileAskHandler({ transferBytes: content.length, fileHandle: handle }, connect),
      undefined,
    );
    harness.deliver({ ask: 4, name: "device.pull", params: { path: "~/source.bin", offset: 0 } });
    await waitFor(() => harness.sentText.length === 1);
    assert.deepEqual(JSON.parse(harness.sentText[0]), {
      answer: 4,
      ok: true,
      result: { data: content.toString("base64"), size: content.length },
    });
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bench client reads binary push pieces before and after the ask", async () => {
  const handle = {
    read: async () => ({ bytesRead: 0 }),
  };
  const harness = benchClient(fileAskHandler({ transferBytes: 0, fileHandle: handle }, connect), true);
  const piece = new Uint8Array([1, 2, 3]);
  const second = new Uint8Array([4, 5]);
  harness.deliverBinary(connect.encodeFileFrame(connect.FILES_FRAME_PUSH, 12, piece));
  harness.deliverBinary(connect.encodeFileFrame(connect.FILES_FRAME_PUSH, 12, second));
  harness.deliverBinary(connect.encodeFileFrame(connect.FILES_FRAME_END, 12));
  harness.deliver({
    ask: 12,
    name: "device.push",
    params: { transfer: "t", path: "~/dest.bin", offset: 100, data: "", end: "last", binary: true },
  });
  await waitFor(() => harness.sentText.length === 1);
  assert.deepEqual(JSON.parse(harness.sentText[0]), { answer: 12, ok: true, result: { bytes: 105 } });
  assert.deepEqual(harness.sentBinary, []);
});

test("measureRpc probes with features.report and keeps app.version separate", async () => {
  const calls = [];
  const client = {
    call: async (method, params) => {
      calls.push([method, params]);
      return {};
    },
  };
  const rtt = await measureRpc({ rpcCalls: 3 }, client);
  const version = await measureAppVersionRpc({ rpcCalls: 4 }, client);
  assert.equal(rtt.runs, 3);
  assert.equal(version.runs, 4);
  assert.deepEqual(calls.slice(0, 3), Array.from({ length: 3 }, () => ["features.report", {}]));
  assert.equal(
    calls.slice(3, 7).every(
      ([method, params]) => method === "app.version" && params.version === "0.1.0-beta.1" && params.minServer === "0.1.0-beta.1",
    ),
    true,
  );
});

test("measureNetworkChange drops the direct path, restarts ICE, and probes traffic", async () => {
  let path = { id: 1, kind: "direct" };
  let nextId = 2;
  const calls = [];
  const connection = {
    path: () => path,
    dropPath: (id) => {
      calls.push(["drop", id]);
      path = { id: 0, kind: "relay" };
    },
    restartDirect: async () => {
      calls.push(["restart"]);
      path = { id: nextId, kind: "direct" };
      nextId += 1;
    },
    client: {
      call: async (method, params) => {
        calls.push(["call", method, params.version]);
        return {};
      },
    },
  };
  const result = await measureNetworkChange({ networkRuns: 3 }, connection);
  assert.equal(result.runs, 3);
  assert.deepEqual(calls, [
    ["drop", 1],
    ["restart"],
    ["call", "app.version", "0.1.0-beta.1"],
    ["drop", 2],
    ["restart"],
    ["call", "app.version", "0.1.0-beta.1"],
    ["drop", 3],
    ["restart"],
    ["call", "app.version", "0.1.0-beta.1"],
  ]);
  assert.equal(result.detail.length, 3);
  assert.deepEqual(
    result.detail.map((entry) => [entry.pathIdBefore, entry.pathIdAfter]),
    [[1, 2], [2, 3], [3, 4]],
  );
  assert.ok(result.reattachMs.p50 !== null);
  assert.ok(result.recoveryMs.p50 >= result.reattachMs.p50);
});

test("measureNetworkChange fails when the direct path does not come back", async () => {
  let path = { id: 1, kind: "direct" };
  const connection = {
    path: () => path,
    dropPath: () => {
      path = { id: 0, kind: "relay" };
    },
    restartDirect: async () => {},
    client: { call: async () => ({}) },
  };
  await assert.rejects(
    measureNetworkChange({ networkRuns: 1, networkTimeoutMs: 25 }, connection),
    /the direct path did not return/,
  );
});

test("networkSignature and watchNetwork detect an interface change", async () => {
  const before = connect.networkSignature({
    en0: [{ family: "IPv4", address: "192.0.2.10", internal: false }],
    lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  });
  const after = connect.networkSignature({
    en0: [{ family: "IPv4", address: "198.51.100.20", internal: false }],
  });
  assert.notEqual(before, after);
  let reads = 0;
  const snapshots = [before, before, after, before];
  const changes = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("watchNetwork did not call onChange")), 500);
    let stop = () => {};
    stop = connect.watchNetwork(
      (next, previous) => {
        changes.push([previous, next]);
        clearTimeout(timer);
        stop();
        resolve();
      },
      {
        intervalMs: 5,
        debounceMs: 0,
        read: () => snapshots[Math.min(reads++, snapshots.length - 1)],
      },
    );
  });
  assert.deepEqual(changes, [[before, after]]);
});

test("measureNetworkWatch prompts, detects an interface change, restarts ICE, reconnects a dropped relay, and records recovery per run", async () => {
  const prompts = [];
  const detectedAt = [];
  const answeredAt = [];
  let signature = "en0|IPv4|192.0.2.10|0";
  let relayUp = true;
  let ready = true;
  let stateId = 1;
  let iceRestarts = 0;
  let relayReconnects = 0;
  const connection = {
    path: () => ({ id: stateId, kind: relayUp ? "direct" : "relay" }),
    restartDirect: async () => {
      iceRestarts += 1;
      ready = true;
    },
    relayReady: () => relayUp,
    ensureRelay: async () => {
      relayReconnects += 1;
      relayUp = true;
      ready = false;
      stateId += 1;
      return true;
    },
    stateId: () => stateId,
    client: {
      call: async () => {
        if (!relayUp || !ready) throw new Error("connect: the session has no path");
        await new Promise((resolve) => setTimeout(resolve, 10));
        answeredAt.push(performance.now());
        return {};
      },
    },
  };
  const result = await measureNetworkWatch(
    { networkRuns: 2, networkTimeoutMs: 500 },
    connection,
    {
      readNetworkSignature: () => signature,
      pollMs: 5,
      retryMs: 5,
      prompt: (line) => {
        prompts.push(line);
        const match = /run (\d+) of/.exec(line);
        if (!match) return;
        const run = Number(match[1]);
        setTimeout(() => {
          relayUp = false;
          ready = false;
          signature = run === 1 ? "en0|IPv4|198.51.100.20|0" : "en0|IPv4|192.0.2.10|0";
          detectedAt.push(performance.now());
        }, 5);
      },
    },
  );
  assert.equal(prompts.filter((line) => line.includes("switch network now")).length, 2);
  assert.equal(iceRestarts, 2);
  assert.equal(relayReconnects, 2);
  assert.equal(result.attempts, 2);
  assert.equal(result.runs, 2);
  assert.equal(result.recoveryMs.samples, 2);
  assert.equal(result.detail.length, 2);
  for (const [index, entry] of result.detail.entries()) {
    assert.equal(entry.run, index + 1);
    assert.equal(entry.relayReconnects, 1);
    assert.equal(entry.iceRestarts, 1);
    assert.equal(entry.pathAfter, "direct");
    assert.ok(entry.recoveryMs >= 5, `recovery ${entry.recoveryMs} should include the RPC wait`);
    assert.ok(entry.changeWaitMs >= 0);
    const wall = answeredAt[index] - detectedAt[index];
    assert.ok(entry.recoveryMs <= wall + 5, `recovery ${entry.recoveryMs} should run from the detected change, wall ${wall}`);
  }
});

test("measureNetworkWatch restarts ICE again when another interface change arrives", { timeout: 10_000 }, async () => {
  let clock = 0;
  let signature = "en0|IPv4|192.0.2.10|0";
  let restarts = 0;
  const connection = {
    path: () => ({ id: 1, kind: "direct" }),
    restartDirect: async () => {
      restarts += 1;
    },
    relayReady: () => true,
    ensureRelay: async () => false,
    stateId: () => 1,
    client: {
      call: async () => {
        if (restarts < 2) {
          clock = 140;
          signature = "en0|IPv4|203.0.113.30|0";
          throw new Error("not yet");
        }
        clock = 190;
        return {};
      },
    },
  };
  const result = await measureNetworkWatch(
    { networkRuns: 1, networkTimeoutMs: 500 },
    connection,
    {
      now: () => clock,
      readNetworkSignature: () => signature,
      pollMs: 5,
      retryMs: 5,
      debounceMs: 0,
      prompt: (line) => {
        if (!line.includes("switch network now")) return;
        clock = 100;
        signature = "en0|IPv4|198.51.100.20|0";
      },
    },
  );
  assert.equal(restarts, 2);
  assert.equal(result.detail[0].iceRestarts, 2);
  assert.equal(result.detail[0].interfaceChanges, 2);
  assert.equal(result.detail[0].changeWaitMs, 100);
  assert.equal(result.detail[0].recoveryMs, 90);
});

test("measureNetworkWatch simulation drops the direct peer and flips the signature per run", async () => {
  const prompts = [];
  let lossCalls = 0;
  let relayLossCalls = 0;
  let restarts = 0;
  const connection = {
    path: () => ({ id: 1, kind: "direct" }),
    simulateDirectLoss: () => {
      lossCalls += 1;
    },
    simulateRelayLoss: () => {
      relayLossCalls += 1;
    },
    restartDirect: async () => {
      restarts += 1;
    },
    relayReady: () => true,
    ensureRelay: async () => false,
    stateId: () => 1,
    client: { call: async () => ({}) },
  };
  const result = await measureNetworkWatch(
    { networkRuns: 2, networkTimeoutMs: 500, networkWatchSimulate: true },
    connection,
    { pollMs: 5, retryMs: 5, prompt: (line) => prompts.push(line) },
  );
  assert.equal(lossCalls, 2);
  assert.equal(relayLossCalls, 2);
  assert.equal(restarts, 2);
  assert.equal(result.runs, 2);
  assert.equal(result.detail.length, 2);
  assert.equal(result.detail[0].recoveryMs >= 0, true);
  assert.equal(prompts.filter((line) => line.includes("switch network now")).length, 2);
});

test("measureNetworkWatch redials the relay on an interface change and waits for direct to return", async () => {
  const prompts = [];
  let signature = "en0|IPv4|192.0.2.10|0";
  let path = { id: 1, kind: "direct" };
  const events = [];
  const connection = {
    path: () => path,
    restartDirect: async () => {
      events.push("restart");
    },
    networkChanged: async () => {
      events.push("redial");
      return true;
    },
    relayReady: () => true,
    ensureRelay: async () => false,
    stateId: () => 1,
    client: {
      call: async () => {
        if (path.kind === "relay") {
          setTimeout(() => {
            path = { id: 2, kind: "direct" };
          }, 30);
        }
        return {};
      },
    },
  };
  const result = await measureNetworkWatch(
    { networkRuns: 2, networkTimeoutMs: 500, networkDirectTimeoutMs: 400 },
    connection,
    {
      readNetworkSignature: () => signature,
      pollMs: 5,
      retryMs: 5,
      prompt: (line) => {
        prompts.push(line);
        const match = /run (\d+) of/.exec(line);
        if (!match) return;
        const run = Number(match[1]);
        setTimeout(() => {
          path = { id: 10 + run, kind: "relay" };
          signature = run === 1 ? "en0|IPv4|198.51.100.20|0" : "en0|IPv4|192.0.2.10|0";
        }, 5);
      },
    },
  );
  assert.equal(events.filter((entry) => entry === "redial").length, 2);
  assert.equal(events.filter((entry) => entry === "restart").length, 2);
  assert.equal(result.runs, 2);
  assert.equal(result.detail[0].pathAfter, "relay");
  assert.equal(result.detail[0].pathAfterDirect, "direct");
  assert.ok(result.detail[0].directReattachMs >= 20, `direct reattach ${result.detail[0].directReattachMs}`);
  assert.equal(result.detail[1].pathBefore, "direct");
  assert.equal(result.directReattachMs.samples, 2);
});

test("measureNetworkWatch fails on a per-run timeout with partial JSON details", async () => {
  const prompts = [];
  let restartCalls = 0;
  const connection = {
    path: () => ({ id: 1, kind: "direct" }),
    restartDirect: async () => {
      restartCalls += 1;
    },
    relayReady: () => true,
    ensureRelay: async () => false,
    stateId: () => 1,
    client: { call: async () => ({}) },
  };
  const started = performance.now();
  await assert.rejects(
    measureNetworkWatch(
      { networkRuns: 2, networkTimeoutMs: 60 },
      connection,
      { readNetworkSignature: () => "same", prompt: (line) => prompts.push(line), pollMs: 5, retryMs: 5 },
    ),
    (error) => {
      assert.match(error.message, /network watch run 1.*interface change/i);
      assert.match(error.message, /within 60 ms/);
      assert.equal(error.networkWatch.attempts, 2);
      assert.equal(error.networkWatch.runs, 0);
      assert.equal(error.networkWatch.detail.length, 1);
      assert.match(error.networkWatch.detail[0].error, /interface change/i);
      return true;
    },
  );
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 400, `timed out in ${elapsed} ms`);
  assert.equal(restartCalls, 0);
  assert.equal(prompts.filter((line) => line.includes("switch network now")).length, 1);
});

test("measureNetworkWatch records flap changes, recovery detail, and a kept server session", async () => {
  let stallMs = null;
  let openHangs = 0;
  let restarts = 0;
  let redials = 0;
  let statsReads = 0;
  const connection = {
    path: () => ({ id: 1, kind: "relay" }),
    simulateDirectLoss: () => undefined,
    simulateRelayStall: (ms) => {
      stallMs = ms;
    },
    simulateRelayOpenHang: () => {
      openHangs += 1;
    },
    restartDirect: async () => {
      restarts += 1;
    },
    networkChanged: async () => {
      redials += 1;
      return true;
    },
    relayReady: () => true,
    ensureRelay: async () => false,
    stateId: () => 1,
    stats: () => ({
      relayOpenMs: 12.345,
      attachCode: 4404,
      sessionRecreated: false,
      fullRedials: 0,
      lastStage: "relay-attached",
    }),
    resetStats: () => {
      statsReads += 1;
    },
    client: { call: async () => ({}) },
  };
  const result = await measureNetworkWatch(
    { networkRuns: 1, networkTimeoutMs: 2_000, networkWatchSimulate: true, networkWatchFlap: 2 },
    connection,
    { pollMs: 5, retryMs: 5, debounceMs: 0, eventCount: () => 0, prompt: () => {} },
  );
  assert.equal(stallMs, 3_000);
  assert.equal(openHangs, 1);
  assert.equal(statsReads, 1);
  assert.ok(redials >= 1);
  assert.ok(restarts >= 1);
  assert.equal(result.runs, 1);
  assert.equal(result.failures, 0);
  assert.equal(result.newConnectPeers, 0);
  assert.equal(result.sessionKept, true);
  assert.equal(result.passed, true);
  const entry = result.detail[0];
  assert.equal(entry.interfaceChanges, 2);
  assert.equal(entry.relayOpenMs, 12.35);
  assert.equal(entry.attachCode, 4404);
  assert.equal(entry.sessionRecreated, false);
  assert.equal(entry.fullRedials, 0);
  assert.equal(entry.lastStage, "relay-attached");
  assert.equal(entry.newConnectPeers, 0);
});

test("createKeyClient retries a failed full redial, keeps the old state until the retry, and answers an RPC", async () => {
  const clients = [];
  const sessions = [];
  let dialCalls = 0;
  let attachCalls = 0;
  const fakeSession = (id) => {
    let closed = false;
    const closeListeners = new Set();
    const session = {
      id,
      get closed() {
        return closed;
      },
      get path() {
        return { id, rank: 2, kind: "relay", rtt: 1 };
      },
      get paths() {
        return [{ id, rank: 2, kind: "relay", rtt: 1 }];
      },
      pathIdFor: (kind) => (kind === "relay" ? id : null),
      subscribe: () => () => undefined,
      addPathListener: () => () => undefined,
      addSendableListener: () => () => undefined,
      addCloseListener: (listener) => {
        closeListeners.add(listener);
        return () => closeListeners.delete(listener);
      },
      send: () => undefined,
      dropPath: () => undefined,
      close: (code = 1000, reason = "") => {
        if (closed) return;
        closed = true;
        for (const listener of closeListeners) listener(code, reason);
      },
    };
    sessions.push(session);
    return session;
  };
  const dialKeySession = async (_reach, _identity, _options, _connect, tunnel) => {
    dialCalls += 1;
    if (dialCalls === 2) throw new Error("the relay handshake failed");
    const session = fakeSession(dialCalls);
    const stream = { stallUntil: 0, send: () => undefined, close: () => undefined };
    const ws = { terminate: () => undefined, close: () => undefined };
    const counter = { sent: 0, received: 0 };
    tunnel.websocket = ws;
    tunnel.stream = stream;
    tunnel.counters = counter;
    return { session, ws, stream, counter, relay: "http://relay.example.com" };
  };
  const attachRelayPath = async () => {
    attachCalls += 1;
    const error = new Error("connect: no session");
    error.stage = "attach";
    error.code = 4404;
    throw error;
  };
  const createProtocolClient = () => {
    const client = {
      calls: [],
      closed: false,
      async start() {
        return { device: "test-box" };
      },
      async call(method, params) {
        this.calls.push([method, params]);
        return { version: "test" };
      },
      close() {
        this.closed = true;
      },
      async waitClosed() {},
    };
    clients.push(client);
    return client;
  };
  const connect = {
    PATH_RANK: { direct: 1, relay: 2 },
    ConnectMux: class {
      constructor(session) {
        this.session = session;
      }
      send(channel, data) {
        this.session.send(channel, data);
      }
    },
    FILES_PIECE_BYTES: 65_536,
    FILES_FRAME_PULL: 1,
    FILES_FRAME_PUSH: 2,
    FILES_FRAME_END: 3,
    encodeFileFrame: () => new Uint8Array(),
    decodeFileFrame: () => null,
  };
  const connection = await createKeyClient(
    { server: "test-server", publicKey: "test-key", relays: ["http://relay.example.com"] },
    { privateKey: null, ed25519PublicKey: new Uint8Array(), noise: null },
    "test-box",
    { path: "relay", networkWatch: true, networkRuns: 1, netem: null },
    undefined,
    {},
    connect,
    { dialKeySession, attachRelayPath, createProtocolClient },
  );
  try {
    const initialClient = connection.client;
    assert.ok(initialClient);
    const redial = connection.networkChanged();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(connection.client, initialClient);
    assert.equal(dialCalls, 2);
    assert.equal(connection.stats().fullRedials, 1);
    await redial;
    assert.equal(dialCalls, 3);
    assert.equal(attachCalls, 1);
    assert.notEqual(connection.client, initialClient);
    assert.equal(initialClient.closed, true);
    const stats = connection.stats();
    assert.equal(stats.attachCode, 4404);
    assert.equal(stats.sessionRecreated, true);
    assert.equal(stats.fullRedials, 2);
    const answer = await connection.client.call("app.version", {});
    assert.deepEqual(answer, { version: "test" });
    assert.equal(connection.stateId(), 2);
  } finally {
    connection.close();
  }
});

test("watchRelayPath reports relay loss once and ignores other path changes", () => {
  let relay = true;
  const pathListeners = new Set();
  const closeListeners = new Set();
  const session = {
    pathIdFor: (kind) => (kind === "relay" && relay ? 1 : null),
    addPathListener: (listener) => {
      pathListeners.add(listener);
      return () => pathListeners.delete(listener);
    },
    addCloseListener: (listener) => {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
  };
  const losses = [];
  const stop = watchRelayPath(session, () => losses.push(performance.now()));
  for (const listener of pathListeners) listener({ id: 2, kind: "direct" });
  assert.equal(losses.length, 0);
  relay = false;
  for (const listener of pathListeners) listener(null);
  assert.equal(losses.length, 1);
  for (const listener of pathListeners) listener(null);
  for (const listener of closeListeners) listener(1006, "closed");
  assert.equal(losses.length, 1);
  stop();
});

test("the network watch client exits, writes JSON, and reports a timeout", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bench-watch-timeout-"));
  const markerFile = path.join(dir, "marker.txt");
  const clientJson = path.join(dir, "client.json");
  const sessionFile = path.join(dir, "session.json");
  const harnessFile = path.join(dir, "watch-harness.mjs");
  let childPid = null;
  try {
    const { privateKey } = generateKeyPairSync("ed25519");
    const noise = connect.generateNoiseKeypair();
    const noiseJwk = noise.privateKey.export({ format: "jwk" });
    writeFileSync(
      sessionFile,
      JSON.stringify({
        version: 1,
        path: "direct",
        ice: "stun",
        keyReach: { server: "test-server", publicKey: "test-key", relays: ["http://relay.example.com"] },
        addressUrl: null,
        device: "test-box",
        devicePrivateKey: privateKey.export({ format: "pem", type: "pkcs8" }),
        noisePrivateKey: noiseJwk.d,
        conversations: [{ id: "bench-token-0", conversation: "conv-0" }],
        baselineConversation: "conv-base",
        transferConversation: "conv-transfer",
        transferBytes: 1024,
        runs: 1,
        rpcCalls: 1,
        tokenRuns: 1,
        networkRuns: 1,
        networkWatch: true,
        skipTransfer: true,
        skipToken: true,
        skipChat: true,
      }),
    );
    writeFileSync(
      harnessFile,
      `import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [benchUrl, protocolUrl, connectUrl, sessionFile, jsonFile, markerFile] = process.argv.slice(2);
const { parseArgs, runClientPeer } = await import(pathToFileURL(benchUrl).href);
const protocol = await import(pathToFileURL(protocolUrl).href);
const connect = await import(pathToFileURL(connectUrl).href);
const makeConnection = () => {
  const client = { call: async () => ({}), waitClosed: async () => {}, close() {} };
  return {
    client,
    transport: {},
    hello: {},
    connectMs: 1,
    directMs: 1,
    peer: null,
    tunnel: {},
    relayCounters: null,
    path: () => ({ id: 1, kind: "direct" }),
    dropPath: () => {},
    restartDirect: async () => {},
    relayReady: () => true,
    ensureRelay: async () => false,
    stateId: () => 1,
    close() {},
  };
};
const options = parseArgs([
  "--client-session", sessionFile,
  "--json", jsonFile,
  "--network-watch",
  "--network-runs", "1",
  "--network-timeout-ms", "40",
  "--skip-transfer", "--skip-token", "--skip-chat",
]);
try {
  await runClientPeer(options, {
    loadCore: async () => ({ protocol, connect }),
    openClient: async () => makeConnection(),
    readNetworkSignature: () => "same",
    prompt: () => {},
    pollMs: 5,
    retryMs: 5,
    postErrorMarker: async (text) => writeFileSync(markerFile, text),
    markerTimeoutMs: 100,
  });
  process.exitCode = 2;
} catch (error) {
  process.stderr.write(String(error?.message ?? error) + "\\n");
  process.exitCode = 1;
}
`,
    );
    const spawned = spawn(
      process.execPath,
      [
        harnessFile,
        path.resolve("scripts/connect-bench.mjs"),
        path.resolve("packages/protocol/dist/index.js"),
        path.resolve("packages/protocol/dist/connect/index.js"),
        sessionFile,
        clientJson,
        markerFile,
      ],
      { cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe"] },
    );
    childPid = spawned.pid ?? null;
    let stderr = "";
    spawned.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    const started = Date.now();
    const exited = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        spawned.kill("SIGKILL");
        resolve({ timedOut: true });
      }, 5000);
      spawned.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    const elapsed = Date.now() - started;
    assert.equal(exited.timedOut, undefined, `the client did not exit within 5 s: ${stderr}`);
    assert.notEqual(exited.code, 0);
    assert.ok(elapsed < 5000);
    const result = JSON.parse(readFileSync(clientJson, "utf8"));
    assert.match(result.error, /network watch run 1/i);
    assert.equal(result.results.networkWatch.attempts, 1);
    assert.equal(result.results.networkWatch.runs, 0);
    assert.equal(result.results.networkWatch.detail.length, 1);
    assert.match(result.results.networkWatch.detail[0].error, /interface change/i);
  } finally {
    if (childPid !== null) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bench client reports binary file support only on Connect links", async () => {
  for (const binary of [undefined, { send() {}, subscribe: () => () => {} }]) {
    const harness = benchClient(undefined, binary);
    const started = harness.client.start();
    harness.deliver({ event: "challenge", data: { nonce: "bench-nonce" } });
    await waitFor(() => harness.sentText.length === 1);
    harness.deliver({ id: 1, ok: true, result: { device: "test-box", eventSeq: 0 } });
    await started;
    await waitFor(() => harness.sentText.length === 2);
    const report = JSON.parse(harness.sentText[1]);
    assert.equal(report.method, "features.report");
    assert.equal(
      report.params.deviceRequests.includes(protocol.DEVICE_FILES_FEATURE),
      binary !== undefined,
    );
  }
});

test("the split client exits within 5 s, writes its error, and signals the server when direct never attaches", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bench-split-fail-"));
  const markerFile = path.join(dir, "marker.txt");
  const clientJson = path.join(dir, "client.json");
  const sessionFile = path.join(dir, "session.json");
  const harnessFile = path.join(dir, "client-harness.mjs");
  let childPid = null;
  try {
    const { privateKey } = generateKeyPairSync("ed25519");
    const noise = connect.generateNoiseKeypair();
    const noiseJwk = noise.privateKey.export({ format: "jwk" });
    writeFileSync(
      sessionFile,
      JSON.stringify({
        version: 1,
        path: "direct",
        ice: "stun",
        keyReach: { server: "test-server", publicKey: "test-key", relays: ["http://relay.example.com"] },
        addressUrl: null,
        device: "test-box",
        devicePrivateKey: privateKey.export({ format: "pem", type: "pkcs8" }),
        noisePrivateKey: noiseJwk.d,
        conversations: [{ id: "bench-token-0", conversation: "conv-0" }],
        baselineConversation: "conv-base",
        transferConversation: "conv-transfer",
        transferBytes: 1024,
        runs: 1,
        rpcCalls: 1,
        tokenRuns: 1,
        networkRuns: 0,
        skipTransfer: true,
        skipChat: true,
      }),
    );
    writeFileSync(
      harnessFile,
      `import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [benchUrl, protocolUrl, connectUrl, sessionFile, jsonFile, markerFile] = process.argv.slice(2);
const { parseArgs, runClientPeer } = await import(pathToFileURL(benchUrl).href);
const protocol = await import(pathToFileURL(protocolUrl).href);
const connect = await import(pathToFileURL(connectUrl).href);
const live = [];
const startLive = () => {
  const timer = setInterval(() => {}, 50);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
};
const dialKeySession = async () => {
  const stopSession = startLive();
  const stopSocket = startLive();
  const session = {
    path: { id: 1, kind: "relay", rank: 0, rtt: null },
    pathIdFor: () => null,
    addPathListener: () => () => {},
    addCloseListener: () => () => {},
    subscribe: () => () => {},
    send: () => {},
    sendOnPath: () => {},
    close: stopSession,
  };
  const ws = {
    close: stopSocket,
    terminate: stopSocket,
  };
  return { session, ws, stream: {}, counter: { sent: 0, received: 0 }, relay: "http://relay.example.com" };
};
const attachWebRtc = () => {
  const stopLink = startLive();
  return { async start() {}, async restart() {}, close: stopLink };
};
const options = parseArgs(["--client-session", sessionFile, "--json", jsonFile, "--runs", "1", "--skip-transfer", "--skip-token", "--skip-chat"]);
options.directTimeoutMs = 50;
try {
  await runClientPeer(options, {
    loadCore: async () => ({ protocol, connect }),
    dialKeySession,
    attachWebRtc,
    postErrorMarker: async (text) => writeFileSync(markerFile, text),
    markerTimeoutMs: 100,
  });
  process.exitCode = 2;
} catch (error) {
  process.stderr.write(String(error?.message ?? error) + "\\\\n");
  process.exitCode = 1;
}
`,
    );
    const serverMarker = waitForClientMarker(async () => {
      if (!existsSync(markerFile)) return { messages: [] };
      return { messages: [{ text: readFileSync(markerFile, "utf8") }] };
    }, 4000).catch((error) => ({ timeout: true, error: error.message }));
    const spawned = spawn(
      process.execPath,
      [
        harnessFile,
        path.resolve("scripts/connect-bench.mjs"),
        path.resolve("packages/protocol/dist/index.js"),
        path.resolve("packages/protocol/dist/connect/index.js"),
        sessionFile,
        clientJson,
        markerFile,
      ],
      { cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe"] },
    );
    childPid = spawned.pid ?? null;
    let stderr = "";
    spawned.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    const started = Date.now();
    const exited = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        spawned.kill("SIGKILL");
        resolve({ timedOut: true });
      }, 5000);
      spawned.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    const elapsed = Date.now() - started;
    assert.equal(exited.timedOut, undefined, `the client did not exit within 5 s: ${stderr}`);
    assert.notEqual(exited.code, 0);
    assert.ok(elapsed < 5000);
    const marker = await serverMarker;
    assert.equal(marker.kind, "error");
    assert.match(marker.error, /the direct path did not attach/);
    const result = JSON.parse(readFileSync(clientJson, "utf8"));
    assert.equal(result.results.direct.attempts, 1);
    assert.equal(result.results.direct.failed, 1);
    assert.match(result.error, /the direct path did not attach/);
  } finally {
    if (childPid !== null) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the split client posts the error marker over the relay and closes that connection", async () => {
  const calls = [];
  const opened = [];
  let closed = false;
  await postClientErrorMarker(
    clientErrorMarker("the direct path did not attach"),
    {
      options: { json: null, netem: null },
      session: {
        path: "direct",
        keyReach: { server: "test-server", publicKey: "test-key", relays: ["http://relay.example.com"] },
        addressUrl: null,
        device: "test-box",
        transferConversation: "conv-transfer",
      },
      identity: {},
      onAsk: undefined,
      protocol: {},
      connect: {},
      deps: {},
    },
    async (options) => {
      opened.push(options.path);
      return {
        client: {
          call: async (method, params) => {
            calls.push({ method, params });
            return {};
          },
          waitClosed: async () => {},
        },
        close: () => {
          closed = true;
        },
      };
    },
  );
  assert.deepEqual(opened, ["relay"]);
  assert.equal(closed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "conversation.send");
  assert.equal(calls[0].params.conversation, "conv-transfer");
  assert.equal(calls[0].params.text, clientErrorMarker("the direct path did not attach"));
});

test("the split server finishes on either the transfer marker or an error marker", async () => {
  let reads = 0;
  const pages = [[{ text: "hello" }], [{ text: TRANSFER_MARKER }]];
  const transfer = await waitForClientMarker(async () => {
    const messages = pages[Math.min(reads, pages.length - 1)];
    reads += 1;
    return { messages };
  }, 1000);
  assert.deepEqual(transfer, { kind: "transfer", error: null });
  let attempts = 0;
  const error = await waitForClientMarker(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("the daemon is not ready");
    return { messages: [{ text: clientErrorMarker("the direct path did not attach") }] };
  }, 1000);
  assert.deepEqual(error, { kind: "error", error: "the direct path did not attach" });
  assert.equal(CLIENT_ERROR_MARKER, "BENCH_TRANSFER_ERROR");
});
