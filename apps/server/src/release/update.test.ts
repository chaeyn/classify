import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import {
  removeTempDirs,
  tempDatabaseFile,
} from "../db/temp-database.test-util.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { systemPath } from "../test/system-path.test-util.js";
import {
  APP_INSTALL,
  createSelfUpdate,
  installedServer,
  installerEnv,
  restartCommand,
  restartScript,
  runningService,
  type SelfUpdateDeps,
} from "./update.js";

const dirs: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

function deps(
  overrides: Partial<SelfUpdateDeps> = {},
): SelfUpdateDeps & { launched: string[] } {
  const launched: string[] = [];
  return {
    current: () => "0.1.0",
    install: { by: "install.sh", dir: "/srv/maru-server" },
    service: "systemd",
    port: () => 7420,
    runInstaller: () => Promise.resolve({ code: 0, output: "done\n" }),
    syncService: () => Promise.resolve(),
    launch: (_service, script) => {
      launched.push(script);
    },
    later: (fn) => {
      fn();
    },
    launched,
    ...overrides,
  };
}

describe("createSelfUpdate", () => {
  it("runs the kept installer for the release and starts the restart helper", async () => {
    const runInstaller = vi.fn<SelfUpdateDeps["runInstaller"]>(() =>
      Promise.resolve({ code: 0, output: "" }),
    );
    const fake = deps({ runInstaller });
    await expect(createSelfUpdate(fake)("0.2.0")).resolves.toEqual({
      from: "0.1.0",
      to: "0.2.0",
    });
    expect(runInstaller).toHaveBeenCalledWith(
      "/srv/maru-server/install.sh",
      installerEnv("/srv/maru-server", "0.2.0"),
    );
    expect(installerEnv("/srv/maru-server", "0.2.0")).toEqual({
      MARU_VERSION: "v0.2.0",
      MARU_CHANNEL: "stable",
      MARU_SERVER_DIR: "/srv/maru-server",
      MARU_SERVER_KEEP_PREVIOUS: "1",
    });
    expect(fake.launched).toHaveLength(1);
    expect(fake.launched[0]).toContain("systemctl --user restart maru.service");
    expect(fake.launched[0]).toContain(`'"version":"0.2.0"'`);
  });

  it("installs the app's Beta from the Beta line, even from a checkout without a stamp", async () => {
    const runInstaller = vi.fn<SelfUpdateDeps["runInstaller"]>(() =>
      Promise.resolve({ code: 0, output: "done\n" }),
    );
    const fake = deps({ current: () => "0.1.0-beta.0", runInstaller });
    await expect(createSelfUpdate(fake)("0.1.0-beta.5")).resolves.toEqual({
      from: "0.1.0-beta.0",
      to: "0.1.0-beta.5",
    });
    expect(runInstaller.mock.calls[0]?.[1]).toMatchObject({
      MARU_VERSION: "v0.1.0-beta.5",
      MARU_CHANNEL: "beta",
    });
    expect(fake.launched[0]).toContain(`'"version":"0.1.0-beta.5"'`);
  });

  it("syncs the service unit from the new build before starting the restart helper", async () => {
    const order: string[] = [];
    const fake = {
      ...deps(),
      runInstaller: () => {
        order.push("install");
        return Promise.resolve({ code: 0, output: "done\n" });
      },
      syncService: (app: string) => {
        order.push(`sync ${app}`);
        return Promise.resolve();
      },
      launch: () => {
        order.push("launch");
      },
    };
    await expect(createSelfUpdate(fake)("0.2.0")).resolves.toEqual({
      from: "0.1.0",
      to: "0.2.0",
    });
    expect(order).toEqual(["install", "sync /srv/maru-server/app", "launch"]);
  });

  it("restores the previous build and does not restart when the service unit cannot be rewritten", async () => {
    const root = mkdtempSync(join(tmpdir(), "classify-update-sync-"));
    dirs.push(root);
    const app = join(root, "app");
    mkdirSync(app);
    mkdirSync(`${app}.previous`);
    writeFileSync(join(app, "build"), "new\n");
    writeFileSync(join(`${app}.previous`, "build"), "old\n");
    const fake = deps({
      current: () => "0.1.0",
      install: { by: "install.sh", dir: root },
      syncService: () => Promise.reject(new Error("service unit: daemon-reload failed")),
    });
    await expect(createSelfUpdate(fake)("0.2.0")).rejects.toThrow(
      "The server update failed: service unit: daemon-reload failed. Classify Server keeps running 0.1.0.",
    );
    expect(readFileSync(join(app, "build"), "utf8")).toBe("old\n");
    expect(fake.launched).toEqual([]);
  });

  it("does nothing when the server is already on the version", async () => {
    const runInstaller = vi.fn<SelfUpdateDeps["runInstaller"]>();
    const fake = deps({ runInstaller });
    await expect(createSelfUpdate(fake)("0.1.0")).resolves.toEqual({
      from: "0.1.0",
      to: "0.1.0",
    });
    expect(runInstaller).not.toHaveBeenCalled();
    expect(fake.launched).toEqual([]);
  });

  it("keeps the old server running and does not restart when the install fails", async () => {
    const fake = deps({
      runInstaller: () =>
        Promise.resolve({
          code: 1,
          output: "downloading\ninstall.sh: error: source download failed\n",
        }),
    });
    const update = createSelfUpdate(fake);
    await expect(update("0.2.0")).rejects.toThrow(
      "The server update failed: source download failed. Classify Server keeps running 0.1.0.",
    );
    expect(fake.launched).toEqual([]);
  });

  it("leaves an install the Mac app made to the app", async () => {
    const runInstaller = vi.fn<SelfUpdateDeps["runInstaller"]>();
    const fake = deps({
      install: { by: "app", dir: "/Users/test/.local/share/maru-server" },
      service: "launchd",
      runInstaller,
    });
    const update = createSelfUpdate(fake);
    await expect(update("0.2.0")).rejects.toThrow(
      new MethodError("unavailable", APP_INSTALL),
    );
    await expect(update("0.2.0")).rejects.toMatchObject({ code: "unavailable" });
    await expect(update("0.1.0")).resolves.toEqual({ from: "0.1.0", to: "0.1.0" });
    expect(runInstaller).not.toHaveBeenCalled();
    expect(fake.launched).toEqual([]);
  });

  it("refuses a downgrade, a non-release version, and installs it cannot restart", async () => {
    await expect(createSelfUpdate(deps())("0.0.9")).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(createSelfUpdate(deps())("latest")).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(
      createSelfUpdate(deps({ install: null }))("0.2.0"),
    ).rejects.toThrow(/not installed with install\.sh/);
    await expect(
      createSelfUpdate(deps({ service: null }))("0.2.0"),
    ).rejects.toThrow(/does not run as a user service/);
  });

  it("refuses with conflict and the Worker count while Workers run, and leaves them alone", async () => {
    const runInstaller = vi.fn<SelfUpdateDeps["runInstaller"]>();
    const fake = deps({ runInstaller, workers: () => 2 });
    await expect(createSelfUpdate(fake)("0.2.0")).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(createSelfUpdate(fake)("0.2.0")).rejects.toThrow(
      "busy: 2 Workers are running",
    );
    await expect(
      createSelfUpdate(deps({ runInstaller, workers: () => 1 }))("0.2.0"),
    ).rejects.toThrow("busy: 1 Worker is running");
    expect(runInstaller).not.toHaveBeenCalled();
    expect(fake.launched).toEqual([]);
  });

  it("answers already current and refuses a downgrade before it looks at Workers", async () => {
    const busy = deps({ workers: () => 3 });
    await expect(createSelfUpdate(busy)("0.1.0")).resolves.toEqual({
      from: "0.1.0",
      to: "0.1.0",
    });
    await expect(createSelfUpdate(busy)("0.0.9")).rejects.toMatchObject({
      code: "invalid_params",
    });
  });

  it("installs once the Workers are gone", async () => {
    let running = 1;
    const update = createSelfUpdate(deps({ workers: () => running }));
    await expect(update("0.2.0")).rejects.toMatchObject({ code: "conflict" });
    running = 0;
    await expect(update("0.2.0")).resolves.toEqual({
      from: "0.1.0",
      to: "0.2.0",
    });
  });

  it("refuses a second update while one runs", async () => {
    let finish: (value: { code: number; output: string }) => void = () =>
      undefined;
    const update = createSelfUpdate(
      deps({
        runInstaller: () => new Promise((resolve) => (finish = resolve)),
      }),
    );
    const first = update("0.2.0");
    await expect(update("0.2.0")).rejects.toMatchObject({ code: "conflict" });
    finish({ code: 0, output: "" });
    await expect(first).resolves.toEqual({ from: "0.1.0", to: "0.2.0" });
  });
});

describe("restartScript", () => {
  function box(health: string) {
    const root = mkdtempSync(join(tmpdir(), "classify-update-test-"));
    dirs.push(root);
    const bin = join(root, "bin");
    const app = join(root, "app");
    mkdirSync(bin);
    mkdirSync(app);
    mkdirSync(`${app}.previous`);
    writeFileSync(join(app, "build"), "new\n");
    writeFileSync(join(`${app}.previous`, "build"), "old\n");
    const fakeCurl = join(bin, "curl");
    writeFileSync(fakeCurl, `#!/bin/sh\nprintf '%s' '${health}'\n`);
    chmodSync(fakeCurl, 0o755);
    const restarts = join(root, "restarts");
    const restart = `echo restart >> '${restarts}'`;
    return {
      root,
      app,
      restarts,
      restart,
      env: { PATH: `${bin}:${systemPath()}` },
    };
  }

  it("drops the kept copy once the new server answers with the target version", () => {
    const fake = box('{"ok":true,"protocol":1,"version":"0.2.0"}');
    const script = restartScript({
      app: fake.app,
      port: 7420,
      target: "0.2.0",
      restart: fake.restart,
      waitSeconds: 2,
    });
    const run = spawnSync("sh", ["-c", script], {
      env: fake.env,
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(existsSync(`${fake.app}.previous`)).toBe(false);
    expect(readFileSync(join(fake.app, "build"), "utf8")).toBe("new\n");
    expect(readFileSync(fake.restarts, "utf8")).toBe("restart\n");
  });

  it("puts the old build back and restarts again when the new server never answers", () => {
    const fake = box('{"ok":true,"protocol":1,"version":"0.1.0"}');
    const script = restartScript({
      app: fake.app,
      port: 7420,
      target: "0.2.0",
      restart: fake.restart,
      waitSeconds: 1,
    });
    const run = spawnSync("sh", ["-c", script], {
      env: fake.env,
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(readFileSync(join(fake.app, "build"), "utf8")).toBe("old\n");
    expect(readFileSync(join(`${fake.app}.failed`, "build"), "utf8")).toBe(
      "new\n",
    );
    expect(readFileSync(fake.restarts, "utf8")).toBe("restart\nrestart\n");
  });

  it("reloads systemd units before restarting", () => {
    expect(restartCommand("systemd")).toBe(
      "systemctl --user daemon-reload\nsystemctl --user restart maru.service",
    );
  });

  it("reloads a changed launchd plist when restarting the job on macOS", () => {
    const command = restartCommand("launchd");
    expect(command).toContain(`launchctl bootout "gui/$(id -u)/com.maru.server"`);
    expect(command).toContain(
      `launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.maru.server.plist"`,
    );
    expect(command).toContain(`launchctl enable "gui/$(id -u)/com.maru.server"`);
  });
});

describe("install detection", () => {
  function serverDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "classify-server-dir-"));
    dirs.push(dir);
    mkdirSync(join(dir, "app", "apps", "server", "dist", "release"), {
      recursive: true,
    });
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(dir, name), text);
    return dir;
  }

  const entry = (dir: string) =>
    join(dir, "app", "apps", "server", "dist", "release");

  it("finds the install.sh directory above the running build", () => {
    const dir = serverDir({ "install.sh": "# Maru one-line installer\n" });
    expect(installedServer(entry(dir))).toEqual({ by: "install.sh", dir });
    expect(installedServer(entry(serverDir({})))).toBeNull();
    expect(installedServer("/work/maru/apps/server/src/release")).toBeNull();
  });

  it("knows an install the Mac app made, with or without install.sh beside it", () => {
    const app = serverDir({ "installed-by": "app\n" });
    expect(installedServer(entry(app))).toEqual({ by: "app", dir: app });
    const adopted = serverDir({
      "installed-by": "app\n",
      "install.sh": "# Maru one-line installer\n",
    });
    expect(installedServer(entry(adopted))).toEqual({ by: "app", dir: adopted });
    const other = serverDir({
      "installed-by": "someone\n",
      "install.sh": "# Maru one-line installer\n",
    });
    expect(installedServer(entry(other))).toEqual({ by: "install.sh", dir: other });
  });

  it("knows the user service it runs under", () => {
    expect(runningService("linux", { INVOCATION_ID: "abc" })).toBe("systemd");
    expect(runningService("linux", {})).toBeNull();
    expect(
      runningService("darwin", { XPC_SERVICE_NAME: "com.maru.server" }),
    ).toBe("launchd");
    expect(
      runningService("darwin", { XPC_SERVICE_NAME: "com.apple.Terminal" }),
    ).toBeNull();
    expect(
      runningService("darwin", { XPC_SERVICE_NAME: "0", MARU_SERVICE: "com.maru.server" }),
    ).toBe("launchd");
  });
});

describe("server.update", () => {
  function services(selfUpdate?: Services["selfUpdate"]): Services {
    const db = openDatabase(tempDatabaseFile());
    databases.push(db);
    migrate(db);
    const insert = db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, ?, ?, ?)",
    );
    insert.run(
      "dev-app",
      "Laptop",
      "client",
      "key-a",
      "2026-01-01T00:00:00.000Z",
    );
    insert.run(
      "dev-joined",
      "Box",
      "joined",
      "key-b",
      "2026-01-01T00:00:00.000Z",
    );
    return {
      db,
      move: { assertAllows: () => undefined },
      ...(selfUpdate === undefined ? {} : { selfUpdate }),
    } as unknown as Services;
  }

  const request = {
    id: 1,
    method: "server.update" as const,
    params: { version: "0.2.0" },
  };

  it("runs for the paired app and for the local CLI", async () => {
    const selfUpdate = vi.fn(() =>
      Promise.resolve({ from: "0.1.0", to: "0.2.0" }),
    );
    const live = services(selfUpdate);
    await expect(
      dispatch(live, { kind: "device", id: "dev-app" }, request),
    ).resolves.toEqual({
      id: 1,
      ok: true,
      result: { from: "0.1.0", to: "0.2.0" },
    });
    await expect(
      dispatch(live, { kind: "local" }, request),
    ).resolves.toMatchObject({ ok: true });
    expect(selfUpdate).toHaveBeenCalledWith("0.2.0");
  });

  it("refuses a bot and a joined computer", async () => {
    const selfUpdate = vi.fn(() =>
      Promise.resolve({ from: "0.1.0", to: "0.2.0" }),
    );
    const live = services(selfUpdate);
    const bot: Caller = {
      kind: "bot",
      botId: "bot-1",
      conversationId: "c",
      turnId: "t",
      orchestrator: false,
    };
    const refused = [
      await dispatch(live, bot, request),
      await dispatch(live, { kind: "device", id: "dev-joined" }, request),
    ];
    for (const frame of refused)
      expect(frame).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(selfUpdate).not.toHaveBeenCalled();
  });

  it("answers the installer's reason when the update fails", async () => {
    const live = services(() =>
      Promise.reject(
        new MethodError("unavailable", "The server update failed: no network."),
      ),
    );
    await expect(
      dispatch(live, { kind: "local" }, request),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "unavailable",
        message: "The server update failed: no network.",
      },
    });
  });
});
