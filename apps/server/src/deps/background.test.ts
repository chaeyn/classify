import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CUA_DRIVER_INSTALL, CUA_DRIVER_PIN } from "../desktop/mac-pin.js";
import type { CuaDriverSource } from "../desktop/cua-bundled.js";
import type { CommandRunner } from "../desktop/runner.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { backgroundDepsEnabled, depsSettingsPath, readDepsStatus, startBackgroundDeps } from "./background.js";

afterEach(removeTempHomes);

type Reply = { readonly code: number; readonly stdout?: string };

function world(replies: Readonly<Record<string, Reply | ((count: number) => Reply)>>) {
  const calls: string[] = [];
  const counts = new Map<string, number>();
  const run: CommandRunner = (command, args) => {
    const key = [command, ...args].join(" ");
    calls.push(key);
    const hit = Object.entries(replies).find(([pattern]) => key.includes(pattern));
    const count = (counts.get(hit?.[0] ?? key) ?? 0) + 1;
    counts.set(hit?.[0] ?? key, count);
    const reply = hit === undefined ? { code: 127 } : typeof hit[1] === "function" ? hit[1](count) : hit[1];
    return Promise.resolve({ code: reply.code, stdout: reply.stdout ?? "", stderr: "secret screen text" });
  };
  return { calls, run };
}

const INSTALL_RUN = `CUA_DRIVER_RS_VERSION=${CUA_DRIVER_PIN} /bin/bash`;
const FILES = { "install.sh": "echo install", "_install-rust.sh": "echo rust", "_install-common.sh": "echo common" } as const;
const installer = {
  baseUrl: "https://example.com/pinned",
  files: Object.entries(FILES).map(([name, text]) => ({ name, sha256: createHash("sha256").update(text).digest("hex") })),
};
const serve = (tamper?: string) => {
  const urls: string[] = [];
  const download = (url: string): Promise<Uint8Array> => {
    urls.push(url);
    const name = url.slice(url.lastIndexOf("/") + 1) as keyof typeof FILES;
    return Promise.resolve(new TextEncoder().encode(name === tamper ? "echo owned" : FILES[name]));
  };
  return { urls, download };
};

const logs: string[] = [];
const log = (level: string, event: string, fields: Readonly<Record<string, string | number>>) => {
  logs.push(JSON.stringify({ level, event, ...fields }));
};

describe("background host tools", () => {
  it("installs tmux with brew and the pinned cua-driver on a Mac without a prompt", async () => {
    const { dataDir } = tempHome();
    logs.length = 0;
    const { run, calls } = world({
      "tmux -V": (count) => (count === 1 ? { code: 127 } : { code: 0, stdout: "tmux 3.5a\n" }),
      "command -v brew": { code: 0, stdout: "/opt/homebrew/bin/brew\n" },
      "/opt/homebrew/bin/brew install tmux": { code: 0 },
      "cua-driver --version": (count) => (count === 1 ? { code: 0, stdout: "cua-driver 0.61.0\n" } : { code: 0, stdout: `cua-driver ${CUA_DRIVER_PIN}\n` }),
      [INSTALL_RUN]: { code: 0 },
    });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, log, ...serve(), installer });
    expect(status.tools).toEqual([
      { id: "tmux", version: "3.5a", state: "installed", reason: null, command: null },
      { id: "cua-driver", version: CUA_DRIVER_PIN, state: "installed", reason: null, command: null },
    ]);
    expect(calls.filter((call) => call.startsWith("sudo"))).toEqual([]);
    expect(await readDepsStatus(dataDir)).toEqual(status);
    expect(logs).toContain(JSON.stringify({ level: "info", event: "deps-install", tool: "cua-driver", version: CUA_DRIVER_PIN, result: "installed" }));
    expect(logs.join("\n")).not.toContain("secret screen text");
    expect(await readdir(join(dataDir, "tmp", "deps"))).toEqual([]);
  });

  it("reinstalls cua-driver when the pin differs from the installed version, and leaves a matching one alone", async () => {
    const { dataDir } = tempHome();
    const present = { "tmux -V": { code: 0, stdout: "tmux 3.4" } };
    const old = world({ ...present, "cua-driver --version": (count) => (count === 1 ? { code: 0, stdout: "0.60.2" } : { code: 0, stdout: CUA_DRIVER_PIN }), [INSTALL_RUN]: { code: 0 } });
    await startBackgroundDeps({ dataDir, platform: "darwin", run: old.run, env: {}, ...serve(), installer });
    expect(old.calls.filter((call) => call.includes(INSTALL_RUN))).toHaveLength(1);

    const same = world({ ...present, "cua-driver --version": { code: 0, stdout: CUA_DRIVER_PIN } });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run: same.run, env: {}, ...serve(), installer });
    expect(same.calls.filter((call) => call.includes("install"))).toEqual([]);
    expect(status.tools.map((tool) => tool.state)).toEqual(["present", "present"]);
  });

  it("uses the cua-driver bundled with Maru and never runs the installer", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({ "tmux -V": { code: 0, stdout: "tmux 3.4" }, "cua-driver --version": { code: 0, stdout: `cua-driver ${CUA_DRIVER_PIN}\n` } });
    const served = serve();
    const cuaSource = () => Promise.resolve({ kind: "bundled" as const, path: "/Applications/Maru.app/Contents/Resources/cua-driver/cua-driver" });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, cuaSource, ...served, installer });
    expect(status.tools[1]).toEqual({ id: "cua-driver", version: CUA_DRIVER_PIN, state: "present", reason: null, command: null, bundled: true });
    expect(served.urls).toEqual([]);
    expect(calls.filter((call) => call.includes(INSTALL_RUN))).toEqual([]);
  });

  it("moves the cua-driver row to bundled when the bundle appears after start, without a restart", async () => {
    const { dataDir } = tempHome();
    const path = "/Applications/Maru.app/Contents/Resources/cua-driver/cua-driver";
    const { run } = world({ "tmux -V": { code: 0, stdout: "tmux 3.4" }, "cua-driver --version": { code: 0, stdout: CUA_DRIVER_PIN } });
    let source: CuaDriverSource = { kind: "installed" };
    const stop = new AbortController();
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, cuaSource: () => Promise.resolve(source), recheckMs: 20, signal: stop.signal, ...serve(), installer });
    expect(status.tools[1]).toEqual({ id: "cua-driver", version: CUA_DRIVER_PIN, state: "present", reason: null, command: null });
    source = { kind: "bundled", path };
    await vi.waitFor(async () => {
      expect((await readDepsStatus(dataDir))?.tools[1]).toEqual({ id: "cua-driver", version: CUA_DRIVER_PIN, state: "present", reason: null, command: null, bundled: true });
    });
    stop.abort();
  });

  it("reports a bundled cua-driver of another release instead of installing over it", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({ "tmux -V": { code: 0, stdout: "tmux 3.4" }, "cua-driver --version": { code: 0, stdout: "cua-driver 0.60.0\n" } });
    const cuaSource = () => Promise.resolve({ kind: "bundled" as const, path: "/Applications/Maru.app/Contents/Resources/cua-driver/cua-driver" });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, cuaSource, ...serve(), installer });
    expect(status.tools[1]).toMatchObject({ id: "cua-driver", version: "0.60.0", state: "failed", bundled: true });
    expect(calls.filter((call) => call.includes(INSTALL_RUN))).toEqual([]);
  });

  it("falls back to the hash-checked install on a Mac without the app", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({
      "tmux -V": { code: 0, stdout: "tmux 3.4" },
      "cua-driver --version": (count) => (count === 1 ? { code: 127 } : { code: 0, stdout: CUA_DRIVER_PIN }),
      [INSTALL_RUN]: { code: 0 },
    });
    const served = serve();
    const cuaSource = () => Promise.resolve({ kind: "installed" as const });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, cuaSource, ...served, installer });
    expect(status.tools[1]).toEqual({ id: "cua-driver", version: CUA_DRIVER_PIN, state: "installed", reason: null, command: null });
    expect(served.urls).toHaveLength(3);
    expect(calls.filter((call) => call.includes(INSTALL_RUN))).toHaveLength(1);
  });

  it("reports why an install failed without echoing installer output", async () => {
    const { dataDir } = tempHome();
    logs.length = 0;
    const { run } = world({
      "tmux -V": { code: 0, stdout: "tmux 3.4" },
      "cua-driver --version": { code: 0, stdout: "0.60.2" },
      [INSTALL_RUN]: { code: 22 },
    });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, log, ...serve(), installer });
    const cua = status.tools.find((tool) => tool.id === "cua-driver");
    expect(cua).toMatchObject({ state: "failed", version: "0.60.2", reason: `The cua-driver ${CUA_DRIVER_PIN} installer exited with code 22.`, command: CUA_DRIVER_INSTALL });
    expect(JSON.stringify(status)).not.toContain("secret screen text");
    expect(logs).toContain(JSON.stringify({ level: "error", event: "deps-install", tool: "cua-driver", version: CUA_DRIVER_PIN, result: "failed" }));
  });

  it("runs the installer from the verified download only when every file matches its pin", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({
      "tmux -V": { code: 0, stdout: "tmux 3.4" },
      "cua-driver --version": (count) => (count === 1 ? { code: 127 } : { code: 0, stdout: CUA_DRIVER_PIN }),
      [INSTALL_RUN]: { code: 0 },
    });
    const files = serve();
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, ...files, installer });
    expect(files.urls).toEqual(installer.files.map((file) => `${installer.baseUrl}/${file.name}`));
    expect(calls.filter((call) => call.includes(INSTALL_RUN))).toHaveLength(1);
    expect(calls.some((call) => call.includes("curl"))).toBe(false);
    expect(status.tools[1]).toMatchObject({ id: "cua-driver", state: "installed", reason: null });
  });

  it.each(Object.keys(FILES))("installs nothing and says why when %s was tampered with", async (name) => {
    const { dataDir } = tempHome();
    const { run, calls } = world({ "tmux -V": { code: 0, stdout: "tmux 3.4" }, "cua-driver --version": { code: 127 }, [INSTALL_RUN]: { code: 0 } });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, ...serve(name), installer });
    expect(calls.some((call) => call.includes(INSTALL_RUN))).toBe(false);
    const cua = status.tools.find((tool) => tool.id === "cua-driver");
    expect(cua).toMatchObject({ state: "failed", command: CUA_DRIVER_INSTALL });
    expect(cua?.reason).toBe(`${name} of the cua-driver ${CUA_DRIVER_PIN} installer does not match its pinned SHA-256, so nothing was installed.`);
    expect((await readDepsStatus(dataDir))?.tools.find((tool) => tool.id === "cua-driver")?.reason).toBe(cua?.reason);
  });

  it("installs nothing when the installer cannot be downloaded", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({ "tmux -V": { code: 0, stdout: "tmux 3.4" }, "cua-driver --version": { code: 127 }, [INSTALL_RUN]: { code: 0 } });
    const download = () => Promise.reject(new Error("offline"));
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, download, installer });
    expect(calls.some((call) => call.includes(INSTALL_RUN))).toBe(false);
    expect(status.tools[1]).toMatchObject({ state: "failed", reason: `Could not download install.sh of the cua-driver ${CUA_DRIVER_PIN} installer, so nothing was installed.` });
  });

  it("fails when the installer succeeds but cua-driver still reports another version", async () => {
    const { dataDir } = tempHome();
    const { run } = world({ "tmux -V": { code: 0, stdout: "tmux 3.4" }, "cua-driver --version": { code: 0, stdout: "0.60.2" }, [INSTALL_RUN]: { code: 0 } });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, ...serve(), installer });
    expect(status.tools[1]).toMatchObject({ state: "failed", reason: `cua-driver reports 0.60.2 after the install, not ${CUA_DRIVER_PIN}.` });
  });

  it("leaves tmux to the person on a Mac without Homebrew", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({ "tmux -V": { code: 127 }, "command -v brew": { code: 1 }, "cua-driver --version": { code: 0, stdout: CUA_DRIVER_PIN } });
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, ...serve(), installer });
    expect(status.tools[0]).toMatchObject({ id: "tmux", state: "manual", command: "brew install tmux" });
    expect(calls.some((call) => call.includes("install tmux"))).toBe(false);
  });

  it("shows the sudo command in Setup check on Linux without passwordless sudo", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({ "tmux -V": { code: 127 }, "command -v apt-get": { code: 0, stdout: "/usr/bin/apt-get\n" }, "sudo -n true": { code: 1 } });
    const status = await startBackgroundDeps({ dataDir, platform: "linux", run, env: {}, uid: 1000 });
    expect(status.tools).toEqual([
      { id: "tmux", version: null, state: "manual", reason: "Installing tmux needs sudo with a password, so it was not run in the background.", command: "sudo apt-get install -y tmux" },
    ]);
    expect(calls.some((call) => call.startsWith("sudo -n apt-get"))).toBe(false);
  });

  it("installs tmux on Linux when sudo needs no password", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({
      "tmux -V": (count) => (count === 1 ? { code: 127 } : { code: 0, stdout: "tmux 3.4" }),
      "command -v apt-get": { code: 0, stdout: "/usr/bin/apt-get\n" },
      "sudo -n true": { code: 0 },
      "sudo -n apt-get install -y tmux": { code: 0 },
    });
    const status = await startBackgroundDeps({ dataDir, platform: "linux", run, env: {}, uid: 1000 });
    expect(status.tools).toEqual([{ id: "tmux", version: "3.4", state: "installed", reason: null, command: null }]);
    expect(calls).toContain("sudo -n apt-get install -y tmux");
  });

  it("does nothing, and says so, when the background install is turned off", async () => {
    const { dataDir } = tempHome();
    const { run, calls } = world({});
    expect((await startBackgroundDeps({ dataDir, platform: "darwin", run, env: { MARU_NO_DEPS: "1" } })).enabled).toBe(false);
    await mkdir(join(dataDir, "deps"), { recursive: true });
    await writeFile(depsSettingsPath(dataDir), JSON.stringify({ background: false }));
    const status = await startBackgroundDeps({ dataDir, platform: "darwin", run, env: {}, ...serve(), installer });
    expect(status).toMatchObject({ enabled: false, tools: [] });
    expect(calls).toEqual([]);
    expect(await backgroundDepsEnabled(dataDir, {})).toBe(false);
    expect(JSON.parse(await readFile(join(dataDir, "deps", "status.json"), "utf8"))).toMatchObject({ enabled: false });
  });

  it("stays on when the setting file is missing or unreadable", async () => {
    const { dataDir } = tempHome();
    expect(await backgroundDepsEnabled(dataDir, {})).toBe(true);
    await mkdir(join(dataDir, "deps"), { recursive: true });
    await writeFile(depsSettingsPath(dataDir), "not json");
    expect(await backgroundDepsEnabled(dataDir, {})).toBe(true);
  });
});
