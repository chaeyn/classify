import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import { deviceAsks, type DeviceAsks } from "./ask.js";
import { startJoinedDaemon, type JoinedDaemon, type JoinOptions } from "./daemon.js";
import type { SelfUpdate } from "../release/update.js";
import type { DeviceRequestHandler, DeviceRequestHandlers } from "./requests.js";

const quiet = () => undefined;
const running: { close(): Promise<void> }[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

interface Primary {
  readonly daemon: RunningDaemon;
  readonly asks: DeviceAsks;
  readonly url: string;
}

async function startPrimary(): Promise<Primary> {
  const { home, dataDir } = tempHome();
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: quiet,
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the primary did not start");
  return { daemon, asks: deviceAsks(held.services.db), url: `http://127.0.0.1:${String(daemon.port)}` };
}

async function pairingCode(primary: Primary, kind: "joined" | "client"): Promise<string> {
  const issued = await callMethod(primary.daemon.socketPath, "device.add", { name: "test-box", kind, key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  return issued.code;
}

async function startJoined(
  primary: Primary,
  deviceRequests: DeviceRequestHandlers = {},
  extra: Partial<JoinOptions> = {},
): Promise<JoinedDaemon & { device: string }> {
  const { home, dataDir } = tempHome();
  const code = await pairingCode(primary, "joined");
  const daemon = await startJoinedDaemon({ dataDir, home, port: 0, join: primary.url, code, retryMs: 20, stderr: quiet, deviceRequests, ...extra });
  running.push(daemon);
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  await until(() => primary.asks.online(device), "the joined device to connect");
  return { ...daemon, device };
}

async function stop(daemon: { close(): Promise<void> }): Promise<void> {
  running.splice(running.indexOf(daemon), 1);
  await daemon.close();
}

async function until(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface Hanging {
  readonly handler: DeviceRequestHandler<"device.ping">;
  readonly signals: AbortSignal[];
}

function hanging(): Hanging {
  const signals: AbortSignal[] = [];
  return {
    signals,
    handler: (_params, context) => {
      signals.push(context.signal);
      return new Promise(() => undefined);
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  const error: unknown = await promise.then(
    () => new Error("the ask was answered"),
    (reason: unknown) => reason,
  );
  if (!(error instanceof MethodError)) throw error;
  return { code: error.code, message: error.message };
}

describe("asking a joined device", () => {
  it("answers device.ping with the device id and its time, and streams parts before the answer", async () => {
    const primary = await startPrimary();
    const connected: string[] = [];
    primary.asks.onConnect((device) => connected.push(device));
    const joined = await startJoined(primary);
    expect(connected).toEqual([joined.device]);

    const before = Date.now();
    const pong = await primary.asks.ask(joined.device, "device.ping", {});
    expect(pong.device).toBe(joined.device);
    expect(Date.parse(pong.time)).toBeGreaterThanOrEqual(before - 1_000);

    const parts: number[] = [];
    const streamed = await primary.asks.ask(joined.device, "device.ping", { count: 3 }, { onPart: (part) => parts.push(part.index) });
    expect(streamed.device).toBe(joined.device);
    expect(parts).toEqual([0, 1, 2]);
  });

  it("returns the device's own refusal and keeps the connection for the next ask", async () => {
    const primary = await startPrimary();
    let calls = 0;
    const joined = await startJoined(primary, {
      "device.ping": () => {
        calls += 1;
        if (calls === 1) throw new MethodError("conflict", "busy");
        if (calls === 2) throw new Error("secret detail");
        return { device: "dev-test", time: "2026-01-02T03:04:05.000Z" };
      },
    });
    expect(await refusal(primary.asks.ask(joined.device, "device.ping", {}))).toEqual({ code: "conflict", message: "busy" });
    expect(await refusal(primary.asks.ask(joined.device, "device.ping", {}))).toEqual({ code: "internal", message: "internal error" });
    expect(await primary.asks.ask(joined.device, "device.ping", {})).toEqual({ device: "dev-test", time: "2026-01-02T03:04:05.000Z" });
  });

  it("refuses with unavailable while the device is offline and works again after it reconnects", async () => {
    const primary = await startPrimary();
    const { home, dataDir } = tempHome();
    const code = await pairingCode(primary, "joined");
    const options = { dataDir, home, port: 0, join: primary.url, retryMs: 20, stderr: quiet };
    const first = await startJoinedDaemon({ ...options, code });
    running.push(first);
    const device = first.status().join?.device ?? "";
    await until(() => primary.asks.online(device), "the joined device to connect");
    await stop(first);
    await until(() => !primary.asks.online(device), "the primary to see the drop");

    expect(await refusal(primary.asks.ask(device, "device.ping", {}))).toEqual({
      code: "unavailable",
      message: `device ${device} is offline`,
    });

    const second = await startJoinedDaemon(options);
    running.push(second);
    await until(() => primary.asks.online(device), "the joined device to reconnect");
    expect((await primary.asks.ask(device, "device.ping", {})).device).toBe(device);
  });

  it("rejects an open ask with unavailable when the connection drops, and the device stops the request", async () => {
    const primary = await startPrimary();
    const slow = hanging();
    const joined = await startJoined(primary, { "device.ping": slow.handler });
    const asked = refusal(primary.asks.ask(joined.device, "device.ping", {}));
    await until(() => slow.signals.length === 1, "the device to start the request");

    await stop(joined);
    expect(await asked).toEqual({ code: "unavailable", message: `device ${joined.device} disconnected` });
    expect(slow.signals[0]?.aborted).toBe(true);
  });

  it("gives up after the timeout or a cancel, tells the device, and ignores a late answer", async () => {
    const primary = await startPrimary();
    const signals: AbortSignal[] = [];
    let release: () => void = () => undefined;
    const joined = await startJoined(primary, {
      "device.ping": async (_params, context) => {
        signals.push(context.signal);
        if (signals.length > 2) return { device: "dev-test", time: "2026-01-02T03:04:05.000Z" };
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { device: "dev-late", time: "2026-01-02T03:04:05.000Z" };
      },
    });

    expect(await refusal(primary.asks.ask(joined.device, "device.ping", {}, { timeoutMs: 50 }))).toEqual({
      code: "unavailable",
      message: `device ${joined.device} did not answer in time`,
    });
    await until(() => signals[0]?.aborted === true, "the device to see the cancel");
    release();

    const controller = new AbortController();
    const asked = refusal(primary.asks.ask(joined.device, "device.ping", {}, { signal: controller.signal, timeoutMs: null }));
    await until(() => signals.length === 2, "the device to start the second request");
    controller.abort();
    expect(await asked).toEqual({ code: "unavailable", message: "the ask was cancelled" });
    await until(() => signals[1]?.aborted === true, "the device to see the second cancel");
    release();

    expect((await primary.asks.ask(joined.device, "device.ping", {})).device).toBe("dev-test");
  });

  it("asks a client app only for its advertised app requests", async () => {
    const primary = await startPrimary();
    const key = newKey();
    const paired = await pairOver(primary.daemon.port, await pairingCode(primary, "client"), key);
    const { device } = (await paired.json()) as { device: string };
    const client = await TestClient.connect(primary.daemon.port, (ask) =>
      ask.name === "terminal.new" ? { ok: true, result: {} } : { ok: false, error: { code: "unknown_method", message: "no" } },
    );
    clients.push(client);
    expect((await client.hello(device, key, null)).ok).toBe(true);
    await until(() => primary.asks.appOnline(device), "the app to connect");

    expect(primary.asks.online(device)).toBe(false);
    expect(await refusal(primary.asks.ask(device, "device.ping", {}))).toEqual({
      code: "forbidden",
      message: `device ${device} is not a joined device`,
    });
    expect(await refusal(primary.asks.ask(device, "terminal.new", { folder: "~", command: ["echo", "ok"] }))).toEqual({
      code: "unavailable",
      message: "This needs a newer Classify on test-box. Update Classify there.",
    });
    expect(client.asks).toEqual([]);

    expect((await client.call("features.report", { deviceRequests: ["terminal.new"] })).ok).toBe(true);
    await until(() => primary.asks.supports(device, "terminal.new"), "the app to advertise terminal.new");
    expect(await primary.asks.ask(device, "terminal.new", { folder: "~/work", command: ["echo", "ok"] })).toEqual({});
    expect(client.asks).toEqual([
      { ask: expect.any(Number) as number, name: "terminal.new", params: { folder: "~/work", command: ["echo", "ok"] } },
    ]);

    const listed = await callMethod(primary.daemon.socketPath, "device.list", {});
    const own = listed.devices.find((entry) => entry.kind === "primary");
    expect(await refusal(primary.asks.ask(own?.id ?? "", "device.ping", {}))).toMatchObject({ code: "forbidden" });
    expect(await refusal(primary.asks.ask("dev-missing", "device.ping", {}))).toEqual({ code: "not_found", message: "no device dev-missing" });
    expect((await client.call("device.list", {})).ok).toBe(true);
  });

  it("refuses a revoked device at once and rejects the ask that was open", async () => {
    const primary = await startPrimary();
    const slow = hanging();
    const joined = await startJoined(primary, { "device.ping": slow.handler });
    const asked = refusal(primary.asks.ask(joined.device, "device.ping", {}));
    await until(() => slow.signals.length === 1, "the device to start the request");

    await callMethod(primary.daemon.socketPath, "device.revoke", { id: joined.device, key: randomUUID() });
    expect(await refusal(primary.asks.ask(joined.device, "device.ping", {}))).toEqual({
      code: "conflict",
      message: `device ${joined.device} is revoked`,
    });
    expect(await asked).toEqual({ code: "unavailable", message: `device ${joined.device} disconnected` });
    await until(() => !primary.asks.online(joined.device), "the revoked connection to close");
    await until(() => joined.status().join?.state === "revoked", "the device to learn it was revoked");
    expect(slow.signals[0]?.aborted).toBe(true);
  });
  it("hears the device's request list on connect and refuses an unlisted request by device name without sending it", async () => {
    const primary = await startPrimary();
    const heard: string[][] = [];
    const asks = primary.asks;
    const advertise = asks.advertise.bind(asks);
    asks.advertise = (device, names) => {
      heard.push([...names]);
      advertise(device, names);
    };
    let pings = 0;
    const joined = await startJoined(primary, {
      "device.ping": () => {
        pings += 1;
        return { device: "dev-test", time: "2026-01-02T03:04:05.000Z" };
      },
    });
    await until(() => heard.length === 1, "the device to report what it answers");
    expect(heard[0]).toContain("device.ping");
    expect(heard[0]).toContain("import.files");

    primary.asks.advertise(joined.device, ["import.files"]);
    expect(await refusal(primary.asks.ask(joined.device, "device.ping", {}))).toEqual({
      code: "unavailable",
      message: "This needs a newer Classify on test-box. Update Classify there.",
    });
    expect(pings).toBe(0);
    primary.asks.advertise(joined.device, ["device.ping"]);
    expect((await primary.asks.ask(joined.device, "device.ping", {})).device).toBe("dev-test");
    expect(pings).toBe(1);
  });

  it("refuses worker.resume on an old device that does not list it", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary);
    primary.asks.advertise(joined.device, ["worker.start"]);
    expect(
      await refusal(
        primary.asks.ask(joined.device, "worker.resume", {
          worker: "wrk-1",
          previous: "maru-w-wrk-1:20260102-0304-say-hello",
          engine: "claude-code",
          folder: "/work/test-box",
          prompt: "say hello",
          env: {},
        }),
      ),
    ).toEqual({
      code: "unavailable",
      message: "This needs a newer Classify on test-box. Update Classify there.",
    });
  });

  it("turns unknown_method from a device that lists nothing into the same sentence", async () => {
    const primary = await startPrimary();
    const joined = await startJoined(primary, {
      "device.ping": () => {
        throw new MethodError("unknown_method", "this device does not answer device.ping");
      },
    });
    expect(await refusal(primary.asks.ask(joined.device, "device.ping", {}))).toEqual({
      code: "unavailable",
      message: "This needs a newer Classify on test-box. Update Classify there.",
    });
  });

  it("runs device.update on the device with the version the primary sends and returns its answer", async () => {
    const primary = await startPrimary();
    const asked: string[] = [];
    const selfUpdate: SelfUpdate = (version) => {
      asked.push(version);
      return Promise.resolve({ from: "0.2.3-beta.2", to: version });
    };
    const joined = await startJoined(primary, {}, { selfUpdate });
    expect(await primary.asks.ask(joined.device, "device.update", { version: "0.2.5-beta.1" })).toEqual({
      from: "0.2.3-beta.2",
      to: "0.2.5-beta.1",
    });
    expect(asked).toEqual(["0.2.5-beta.1"]);
  });

  it("passes the device's refusal through: busy with Workers, and no install", async () => {
    const primary = await startPrimary();
    const answers = [
      new MethodError("conflict", "busy: 2 Workers are running here. Update after they finish."),
      new MethodError("unavailable", "This server was not installed with install.sh, so it cannot update itself. Update it by hand."),
    ];
    const selfUpdate: SelfUpdate = () => Promise.reject(answers.shift() ?? new Error("no answer left"));
    const joined = await startJoined(primary, {}, { selfUpdate });
    expect(await refusal(primary.asks.ask(joined.device, "device.update", { version: "0.2.5" }))).toEqual({
      code: "conflict",
      message: "busy: 2 Workers are running here. Update after they finish.",
    });
    expect((await refusal(primary.asks.ask(joined.device, "device.update", { version: "0.2.5" }))).code).toBe("unavailable");
  });

  it("lists device.update and never sends it to a device that does not list it", async () => {
    const primary = await startPrimary();
    const heard: string[][] = [];
    const advertise = primary.asks.advertise.bind(primary.asks);
    primary.asks.advertise = (device, names) => {
      heard.push([...names]);
      advertise(device, names);
    };
    let updates = 0;
    const selfUpdate: SelfUpdate = () => {
      updates += 1;
      return Promise.resolve({ from: "0.2.3", to: "0.2.5" });
    };
    const joined = await startJoined(primary, {}, { selfUpdate });
    await until(() => heard.length === 1, "the device to report what it answers");
    expect(heard[0]).toContain("device.update");

    primary.asks.advertise(joined.device, ["device.ping"]);
    expect(await refusal(primary.asks.ask(joined.device, "device.update", { version: "0.2.5" }))).toEqual({
      code: "unavailable",
      message: "This needs a newer Classify on test-box. Update Classify there.",
    });
    expect(updates).toBe(0);
  });
});
