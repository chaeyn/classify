import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DeviceRequestName, DeviceResult } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { memorySourceHandlers } from "../join/memory-source.js";
import { asideInstallOnDevice, asideInstallStatus } from "./aside-install.js";

const open: DatabaseSync[] = [];
const at = "2026-12-29T10:00:00.000Z";

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempHomes();
});

function plist(version?: string): string {
  const entry = version === undefined ? "" : `  <key>CFBundleShortVersionString</key>\n  <string>${version}</string>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${entry}</dict>\n</plist>\n`;
}

function writeAside(home: string, version?: string): string {
  const contents = join(home, "Applications", "Aside.app", "Contents");
  mkdirSync(contents, { recursive: true });
  const info = join(contents, "Info.plist");
  writeFileSync(info, plist(version));
  return info;
}

function makeDb(): DatabaseSync {
  const { home } = tempHome();
  const db = openDatabase(join(home, "classify.db"));
  open.push(db);
  migrate(db);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-primary', 'primary', 'primary', ?)").run(at);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-join', 'test-box', 'joined', ?)").run(at);
  return db;
}

describe("Aside installation detection", () => {
  it("reads the version from an injected Aside bundle path and reports absence", async () => {
    const { home } = tempHome();
    const info = writeAside(home, "261218");
    const found = await asideInstallStatus({ env: {}, home, platform: "darwin", asideInfoPaths: [info] });
    expect(found).toEqual({ installed: true, version: "261218" });
    const missing = await asideInstallStatus({
      env: {},
      home,
      platform: "darwin",
      asideInfoPaths: [join(home, "Nowhere", "Aside.app", "Contents", "Info.plist")],
    });
    expect(missing).toEqual({ installed: false });
  });

  it("finds Aside in the home Applications folder and tolerates a missing version", async () => {
    const { home } = tempHome();
    writeAside(home);
    const found = await asideInstallStatus({ env: {}, home, platform: "darwin" });
    expect(found.installed).toBe(true);
    const explicit = await asideInstallStatus({
      env: {},
      home,
      platform: "darwin",
      asideInfoPaths: [join(home, "Applications", "Aside.app", "Contents", "Info.plist")],
    });
    expect(explicit.installed).toBe(true);
    expect(explicit.version).toBeUndefined();
  });

  it("reports not installed on platforms other than macOS", async () => {
    const { home } = tempHome();
    const info = writeAside(home, "261218");
    for (const platform of ["linux", "win32"] as const) {
      const result = await asideInstallStatus({ env: {}, home, platform, asideInfoPaths: [info] });
      expect(result).toEqual({ installed: false });
    }
  });

  it("answers the device request through the memory source handlers", async () => {
    const { home } = tempHome();
    writeAside(home, "261218");
    const handler = memorySourceHandlers({ env: {}, home, platform: "darwin" })["memory.aside.status"];
    if (handler === undefined) throw new Error("missing memory.aside.status handler");
    const result = await handler({}, { signal: new AbortController().signal, part: () => undefined });
    expect(result.installed).toBe(true);
    expect(result.version).toBe("261218");
  });

  it("checks a joined device through its status request and treats an unsupported device as not installed", async () => {
    const db = makeDb();
    const asked: string[] = [];
    const joined = await asideInstallOnDevice(
      {
        db,
        port: {
          supports: () => true,
          ask: <N extends DeviceRequestName>(_device: string, name: N): Promise<DeviceResult<N>> => {
            asked.push(name);
            return Promise.resolve({ installed: true, version: "261218" } as DeviceResult<N>);
          },
        },
      },
      { id: "dev-join", kind: "joined" },
      true,
    );
    expect(joined).toEqual({ online: true, installed: true, version: "261218" });
    expect(asked).toEqual(["memory.aside.status"]);
    const unsupported = await asideInstallOnDevice(
      {
        db,
        port: {
          supports: () => false,
          ask: <N extends DeviceRequestName>(_device: string, name: N): Promise<DeviceResult<N>> => {
            throw new Error(`unexpected device request ${name}`);
          },
        },
      },
      { id: "dev-join", kind: "joined" },
      true,
    );
    expect(unsupported).toEqual({ online: true, installed: false, version: null });
  });

  it("checks the primary device locally without a device request", async () => {
    const db = makeDb();
    const { home } = tempHome();
    const info = writeAside(home, "261218");
    const result = await asideInstallOnDevice(
      { db, localWorld: { env: {}, home, platform: "darwin", asideInfoPaths: [info] } },
      { id: "dev-primary", kind: "primary" },
      true,
    );
    expect(result).toEqual({ online: true, installed: true, version: "261218" });
  });
});
