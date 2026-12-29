import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { listExternalDocuments } from "../memory/external-store.js";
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

async function startPrimary(): Promise<{ readonly daemon: RunningDaemon; readonly services: Services; readonly asks: DeviceAsks; readonly url: string }> {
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

async function until(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("external memory source over a joined device", () => {
  it("scans and reads the device folder, updates on sync, and keeps the index while the device is offline", async () => {
    const primary = await startPrimary();
    const deviceHome = tempHome();
    installFakeAside(deviceHome.home);
    const root = join(deviceHome.home, "Aside");
    mkdirSync(join(root, "user"), { recursive: true });
    writeFileSync(join(root, "MEMORY.md"), "# Memory\n\nStaging host is heron-box.\n");
    writeFileSync(join(root, "user", "notes.md"), "# Notes\n\nRelease train is on Thursday.\n");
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
        primary.asks.supports(device, "memory.source.probe") &&
        primary.asks.supports(device, "memory.source.scan"),
      "the joined device to advertise memory source support",
    );
    const providers = await callMethod(primary.daemon.socketPath, "memory.source.providers", { device }, 10_000);
    expect(providers.kinds).toEqual([
      { kind: "aside", available: true, version: "261218", reason: null },
      { kind: "obsidian", available: false, version: null, reason: "not_installed" },
      { kind: "folder", available: true, version: null, reason: null },
      { kind: "file", available: true, version: null, reason: null },
    ]);

    const added = await callMethod(
      primary.daemon.socketPath,
      "memory.source.add",
      { kind: "aside", device, path: "~/Aside" },
      10_000,
    );
    expect(added.source.status).toBe("idle");
    expect(added.source.deviceOnline).toBe(true);
    expect(added.source.lastSyncAt).not.toBeNull();
    expect(added.source.fileCount).toBe(2);
    const sourceId = added.source.id;
    const firstSyncAt = added.source.lastSyncAt;
    const firstDocs = listExternalDocuments(primary.services.db, sourceId);
    expect(firstDocs.some((doc) => doc.content.includes("heron-box"))).toBe(true);
    expect(firstDocs.some((doc) => doc.content.includes("Thursday"))).toBe(true);

    writeFileSync(join(root, "MEMORY.md"), "# Memory\n\nStaging host is otter-box.\n");
    const synced = await callMethod(primary.daemon.socketPath, "memory.source.sync", { id: sourceId }, 10_000);
    expect(synced.sources[0]?.fileCount).toBe(2);
    const secondDocs = listExternalDocuments(primary.services.db, sourceId);
    expect(secondDocs.some((doc) => doc.content.includes("otter-box"))).toBe(true);
    expect(secondDocs.some((doc) => doc.content.includes("heron-box"))).toBe(false);
    expect(synced.sources[0]?.lastSyncAt).not.toBe(firstSyncAt);

    running.splice(running.indexOf(joined), 1);
    await joined.close();
    await until(() => !primary.asks.online(device), "the primary to see the device drop");
    const offline = await callMethod(primary.daemon.socketPath, "memory.source.sync", { id: sourceId }, 10_000);
    expect(offline.sources[0]?.deviceOnline).toBe(false);
    expect(offline.sources[0]?.lastSyncAt).toBe(synced.sources[0]?.lastSyncAt);
    expect(listExternalDocuments(primary.services.db, sourceId).some((doc) => doc.content.includes("otter-box"))).toBe(true);
  });
});
