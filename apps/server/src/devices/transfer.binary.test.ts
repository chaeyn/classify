import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEVICE_CHUNK_BYTES, DEVICE_FILES_FEATURE } from "@chaeyn/classify-protocol";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { pairDevice } from "./devices.js";
import { deviceAsks } from "../join/ask.js";
import { createDeviceRequests } from "../join/requests.js";
import { deviceWorkHandlers } from "../join/work-requests.js";
import {
  decodeFileFrame,
  FILES_FRAME_END,
  FILES_FRAME_PULL,
  FILES_FRAME_PUSH,
  FILES_PIECE_BYTES,
} from "@chaeyn/classify-protocol/connect";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

interface Connected {
  readonly device: string;
  readonly home: string;
  readonly asks: ReturnType<typeof deviceAsks>;
  readonly joinedBinary: Uint8Array[];
  readonly primaryBinary: Uint8Array[];
  readonly asksSeen: { readonly name: string; readonly params: Record<string, unknown> }[];
}

async function connected(advertised: readonly string[]): Promise<Connected> {
  const { home: primaryHome, dataDir } = tempHome();
  let services: Services | undefined;
  const daemon = await startDaemon({
    dataDir,
    home: primaryHome,
    port: 0,
    platform: "linux",
    env: {},
    stderr: () => undefined,
    ready: (live) => {
      services = live;
    },
  });
  running.push(daemon);
  if (services === undefined) throw new Error("services were not ready");
  const pending = services.pairing.issue("test-box", "joined", "test-key");
  const { publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("no public key");
  const device = pairDevice(services.db, pending, jwk.x, services.now().toISOString());
  const home = join(primaryHome, "device-home");
  mkdirSync(home, { recursive: true });
  const asks = deviceAsks(services.db);
  const requests = createDeviceRequests(deviceWorkHandlers({ env: { HOME: home }, home }));
  const joinedBinary: Uint8Array[] = [];
  const primaryBinary: Uint8Array[] = [];
  const asksSeen: { readonly name: string; readonly params: Record<string, unknown> }[] = [];
  const connection = {
    device,
    send(text: string): void {
      const frame = JSON.parse(text) as { ask: number; name: string; params: Record<string, unknown> };
      asksSeen.push({ name: frame.name, params: frame.params });
      requests.receive(
        frame,
        (reply) => {
          asks.receive(connection, reply);
        },
        (data) => {
          joinedBinary.push(data);
          asks.receiveFile(connection, data);
        },
      );
    },
    sendFile(data: Uint8Array): void {
      primaryBinary.push(data);
      requests.receiveBinary(data);
    },
  };
  asks.attach(connection);
  asks.advertise(device, advertised);
  return { device, home, asks, joinedBinary, primaryBinary, asksSeen };
}

describe("binary file pieces over Connect", () => {
  it("pulls a file in 64 KiB pieces on the binary channel", async () => {
    const world = await connected(["device.pull", DEVICE_FILES_FEATURE]);
    const content = Buffer.alloc(DEVICE_CHUNK_BYTES + 123);
    for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
    writeFileSync(join(world.home, "source.bin"), content);

    const first = await world.asks.ask(world.device, "device.pull", { path: "~/source.bin", offset: 0 });
    expect(Buffer.from(first.data, "base64")).toEqual(content.subarray(0, DEVICE_CHUNK_BYTES));
    expect(first.size).toBe(content.length);
    const pullAsk = world.asksSeen.find((entry) => entry.name === "device.pull");
    expect(pullAsk?.params.binary).toBe(true);
    expect(pullAsk?.params.data).toBeUndefined();
    expect(world.primaryBinary).toEqual([]);
    expect(world.joinedBinary).toHaveLength(Math.ceil(DEVICE_CHUNK_BYTES / FILES_PIECE_BYTES) + 1);
    for (const raw of world.joinedBinary.slice(0, -1)) {
      const frame = decodeFileFrame(raw);
      expect(frame?.kind).toBe(FILES_FRAME_PULL);
      expect(frame?.payload.length).toBe(FILES_PIECE_BYTES);
    }
    expect(decodeFileFrame(world.joinedBinary.at(-1) ?? new Uint8Array())?.kind).toBe(FILES_FRAME_END);

    world.joinedBinary.length = 0;
    const second = await world.asks.ask(world.device, "device.pull", {
      path: "~/source.bin",
      offset: DEVICE_CHUNK_BYTES,
    });
    expect(Buffer.from(second.data, "base64")).toEqual(content.subarray(DEVICE_CHUNK_BYTES));
    expect(second.size).toBe(content.length);
    expect(world.joinedBinary).toHaveLength(2);
    expect(decodeFileFrame(world.joinedBinary[0] ?? new Uint8Array())?.payload.length).toBe(123);
    expect(decodeFileFrame(world.joinedBinary[1] ?? new Uint8Array())?.kind).toBe(FILES_FRAME_END);
  });

  it("pushes a file in 64 KiB pieces on the binary channel", async () => {
    const world = await connected(["device.push", DEVICE_FILES_FEATURE]);
    const content = Buffer.alloc(DEVICE_CHUNK_BYTES + 200, 7);
    const first = await world.asks.ask(world.device, "device.push", {
      transfer: "t-1",
      path: "~/dest.bin",
      offset: 0,
      data: content.subarray(0, DEVICE_CHUNK_BYTES).toString("base64"),
      end: "more",
    });
    expect(first.bytes).toBe(DEVICE_CHUNK_BYTES);
    const second = await world.asks.ask(world.device, "device.push", {
      transfer: "t-1",
      path: "~/dest.bin",
      offset: DEVICE_CHUNK_BYTES,
      data: content.subarray(DEVICE_CHUNK_BYTES).toString("base64"),
      end: "last",
    });
    expect(second.bytes).toBe(content.length);
    expect(readFileSync(join(world.home, "dest.bin"))).toEqual(content);
    const pushAsks = world.asksSeen.filter((entry) => entry.name === "device.push");
    expect(pushAsks).toHaveLength(2);
    expect(pushAsks.every((entry) => entry.params.binary === true && entry.params.data === "")).toBe(true);
    const frames = world.primaryBinary.map((raw) => decodeFileFrame(raw));
    expect(frames.filter((frame) => frame?.kind === FILES_FRAME_PUSH)).toHaveLength(
      Math.ceil(DEVICE_CHUNK_BYTES / FILES_PIECE_BYTES) + 1,
    );
    expect(frames.filter((frame) => frame?.kind === FILES_FRAME_END)).toHaveLength(2);
    expect(new Set(frames.map((frame) => frame?.ask)).size).toBe(2);
  });

  it("keeps base64 JSON on the control channel when the device does not advertise binary files", async () => {
    const world = await connected(["device.pull"]);
    const content = Buffer.from("legacy bytes do not use channel three");
    writeFileSync(join(world.home, "legacy.bin"), content);
    const result = await world.asks.ask(world.device, "device.pull", { path: "~/legacy.bin", offset: 0 });
    expect(Buffer.from(result.data, "base64")).toEqual(content);
    expect(world.asksSeen.find((entry) => entry.name === "device.pull")?.params.binary).toBeUndefined();
    expect(world.joinedBinary).toEqual([]);
    expect(world.primaryBinary).toEqual([]);
  });
});

describe("binary file pieces errors", () => {
  it("rejects a pull error without waiting for file bytes", async () => {
    const world = await connected(["device.pull", DEVICE_FILES_FEATURE]);
    await expect(world.asks.ask(world.device, "device.pull", { path: "~/missing.bin", offset: 0 })).rejects.toThrow(
      "no file ~/missing.bin",
    );
  });

  it("aborts a binary push without waiting for pieces", async () => {
    const world = await connected(["device.push", DEVICE_FILES_FEATURE]);
    const result = await world.asks.ask(world.device, "device.push", {
      transfer: "t-abort",
      path: "~/dest.bin",
      offset: 0,
      data: "",
      end: "abort",
    });
    expect(result.bytes).toBe(0);
    expect(world.primaryBinary).toEqual([]);
  });
});
