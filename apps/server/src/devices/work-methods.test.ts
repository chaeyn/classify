import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { DeviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { systemPath } from "../test/system-path.test-util.js";
import { deviceOffline, untilOnline } from "./work-methods.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

async function serve(): Promise<RunningDaemon & { readonly home: string; readonly primary: string }> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: { HOME: home, PATH: systemPath() },
    stderr: () => undefined,
  });
  running.push(daemon);
  const { devices } = await callMethod(daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary")?.id;
  if (primary === undefined) throw new Error("no primary device");
  return { ...daemon, home, primary };
}

function fakeAsks(): DeviceAsks & { connect(device: string): void; listeners(): number } {
  const live = new Set<string>();
  const heard = new Set<(device: string) => void>();
  const unused = (): never => {
    throw new Error("not used");
  };
  return {
    ask: unused,
    attach: unused,
    advertise: unused,
    detach: unused,
    receive: unused,
    receiveFile: unused,
    online: (device) => live.has(device),
    appOnline: () => false,
    supports: () => false,
    onDisconnect: unused,
    onConnect: (listener) => {
      heard.add(listener);
      return () => {
        heard.delete(listener);
      };
    },
    connect: (device) => {
      live.add(device);
      for (const listener of heard) listener(device);
    },
    listeners: () => heard.size,
  };
}

describe("device work on the primary", () => {
  it("runs, finds, and reads on the primary itself", async () => {
    const daemon = await serve();
    const ran = await callMethod(daemon.socketPath, "device.exec", {
      device: daemon.primary,
      command: ["sh", "-c", "echo hello > note.txt; echo done"],
      cwd: daemon.home,
    });
    expect(ran).toEqual({ exitCode: 0, stdout: "done\n", stderr: "" });
    expect(await callMethod(daemon.socketPath, "device.find", { device: daemon.primary, glob: "*.txt" })).toEqual({
      paths: [join(daemon.home, "note.txt")],
      truncated: false,
    });
    expect(await callMethod(daemon.socketPath, "device.read", { device: daemon.primary, path: "note.txt" })).toEqual({
      text: "hello\n",
      bytes: 6,
      truncated: false,
    });
  });

  it("pipes a file on the primary and leaves the secret out of the result", async () => {
    const daemon = await serve();
    const secret = "piped-secret-value-9f3a";
    writeFileSync(join(daemon.home, "secret.txt"), `${secret}\n`);
    const ran = await callMethod(daemon.socketPath, "device.exec", {
      device: daemon.primary,
      command: ["cat"],
      stdinFrom: "~/secret.txt",
    });
    expect(ran.exitCode).toBe(0);
    expect(JSON.stringify(ran)).not.toContain(secret);
  });

  it("refuses an unknown device, a revoked device, and a device that runs no Classify Server", async () => {
    const daemon = await serve();
    await expect(
      callMethod(daemon.socketPath, "device.exec", { device: "dev-none", command: ["echo", "ok"] }),
    ).rejects.toMatchObject({ code: "not_found", message: "no device dev-none" });
    const issued = await callMethod(daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
    if (issued.kind === "ssh") throw new Error("expected a pairing code");
    const paired = await fetch(`http://127.0.0.1:${String(daemon.port)}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: issued.code, publicKey: "A".repeat(43), name: "test-box" }),
    });
    const { device } = (await paired.json()) as { device: string };
    await expect(callMethod(daemon.socketPath, "device.read", { device, path: "~/x" })).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("device test-box is offline") as string,
    });
    await callMethod(daemon.socketPath, "device.revoke", { id: device, key: randomUUID() });
    await expect(callMethod(daemon.socketPath, "device.find", { device, glob: "*" })).rejects.toMatchObject({
      code: "conflict",
      message: "the device test-box is revoked",
    });
  });
});

describe("untilOnline", () => {
  const device = { id: "dev-1", name: "test-mac" };

  it("returns at once for a connected device", async () => {
    const asks = fakeAsks();
    asks.connect("dev-1");
    await untilOnline(asks, device, undefined);
    expect(asks.listeners()).toBe(0);
  });

  it("refuses an offline device with the same error the desktop path uses", async () => {
    const refused = await untilOnline(fakeAsks(), device, undefined).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(MethodError);
    expect((refused as MethodError).message).toBe(deviceOffline(device).message);
  });

  it("returns when the device connects during the wait, and ignores another device", async () => {
    const asks = fakeAsks();
    const waiting = untilOnline(asks, device, 30);
    asks.connect("dev-2");
    asks.connect("dev-1");
    await waiting;
    expect(asks.listeners()).toBe(0);
  });
});
