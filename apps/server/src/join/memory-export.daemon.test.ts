import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { writeMemorySyncSetting } from "../settings/memory.js";
import { deviceAsks, type DeviceAsks } from "./ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "./daemon.js";

const quiet = () => undefined;
const running: { close(): Promise<void> }[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

async function startPrimary(): Promise<{
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly asks: DeviceAsks;
  readonly url: string;
}> {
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
  writeMemorySyncSetting(held.services.db, { asideSync: true });
  return { daemon, services: held.services, asks: deviceAsks(held.services.db), url: `http://127.0.0.1:${String(daemon.port)}` };
}

function installFakeAside(home: string): void {
  const dir = join(home, "Applications", "Aside.app", "Contents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Info.plist"), "<plist><dict><key>CFBundleShortVersionString</key><string>261218</string></dict></plist>\n");
}

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

describe("read-only memory export over a joined device", () => {
  it("advertises export requests, writes read-only files, updates after memory saves, and stays offline safely", async () => {
    const primary = await startPrimary();
    const deviceHome = tempHome();
    installFakeAside(deviceHome.home);
    const issued = await callMethod(primary.daemon.socketPath, "device.add", {
      name: "test-box",
      kind: "joined",
      key: randomUUID(),
    });
    if (issued.kind === "ssh") throw new Error("expected a pairing code");
    const joined: JoinedDaemon = await startJoinedDaemon({
      dataDir: deviceHome.dataDir,
      home: deviceHome.home,
      port: 0,
      platform: "darwin",
      join: primary.url,
      code: issued.code,
      retryMs: 20,
      stderr: quiet,
    });
    running.push(joined);
    const device = joined.status().join?.device;
    if (device === undefined) throw new Error("no device id");
    await until(
      () =>
        primary.asks.online(device) &&
        primary.asks.supports(device, "memory.aside.status") &&
        primary.asks.supports(device, "memory.export.put") &&
        primary.asks.supports(device, "memory.export.finish"),
      "the joined device to advertise memory export support",
    );

    await callMethod(primary.daemon.socketPath, "memory.save", { summary: "Staging host is heron-box." });
    const added = await callMethod(
      primary.daemon.socketPath,
      "memory.export.add",
      { device, path: "~/Aside/Export" },
      10_000,
    );
    expect(added.target.id).toMatch(/^ext_[0-9a-f]{16}$/);
    expect(added.target.status).toBe("idle");
    expect(added.target.deviceOnline).toBe(true);
    expect(added.target.lastExportAt).not.toBeNull();
    const exportRoot = join(deviceHome.home, "Aside", "Export");
    const targetFile = join(exportRoot, "global", "default.md");
    expect(readFileSync(targetFile, "utf8")).toContain("Staging host is heron-box.");
    expect(readFileSync(targetFile, "utf8")).toContain("The source of truth is Classify.");
    expect(readFileSync(join(exportRoot, ".classify-export.json"), "utf8")).toContain('"classify-memory-export"');
    expect(modeOf(targetFile)).toBe(0o444);
    expect(modeOf(join(exportRoot, "global"))).toBe(0o555);
    expect(modeOf(exportRoot)).toBe(0o555);

    await callMethod(primary.daemon.socketPath, "memory.save", { summary: "Release train is on Thursday." });
    await until(
      async () => {
        const current = await callMethod(primary.daemon.socketPath, "memory.export.list", {});
        const target = current.targets[0];
        return target !== undefined && target.status === "idle" && target.manifestHash !== added.target.manifestHash;
      },
      "a memory write to finish exporting to the joined device",
    );
    expect(readFileSync(targetFile, "utf8")).toContain("Release train is on Thursday.");
    expect(modeOf(targetFile)).toBe(0o444);
    expect(modeOf(join(exportRoot, "global"))).toBe(0o555);
    expect(modeOf(exportRoot)).toBe(0o555);
    const listed = await callMethod(primary.daemon.socketPath, "memory.export.list", {});
    const lastExportAt = listed.targets[0]?.lastExportAt;
    expect(lastExportAt).not.toBeNull();

    running.splice(running.indexOf(joined), 1);
    await joined.close();
    await until(() => !primary.asks.online(device), "the primary to see the device drop");
    const offline = await callMethod(
      primary.daemon.socketPath,
      "memory.export.run",
      { id: added.target.id },
      10_000,
    );
    expect(offline.targets[0]?.deviceOnline).toBe(false);
    expect(offline.targets[0]?.lastExportAt).toBe(lastExportAt);
    expect(offline.targets[0]?.status).toBe("idle");
    expect(readFileSync(targetFile, "utf8")).toContain("Release train is on Thursday.");
  });
});
