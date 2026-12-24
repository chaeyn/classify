import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bundledCuaCandidates, cuaRunner, embeddedDaemon, findBundledCua, trackedCuaSource, type CuaDriverRoute, type DaemonChild } from "./cua-bundled.js";
import type { CommandRunner } from "./runner.js";

const BUNDLED = "/Applications/Maru.app/Contents/Resources/cua-driver/cua-driver";
const ENV = ["/usr/bin/env", "CUA_DRIVER_EMBEDDED=1", "CUA_DRIVER_HOST_BUNDLE_ID=com.chaeyn.maru.server"];

let root: string | null = null;
const servers: Server[] = [];

function temp(): string {
  root = mkdtempSync(join(tmpdir(), "classify-cua-bundled-"));
  return root;
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  if (root !== null) rmSync(root, { recursive: true, force: true });
  root = null;
});

function recorder(code = 0, stdout = "out"): { readonly calls: string[][]; readonly stdins: (string | undefined)[]; readonly run: CommandRunner } {
  const calls: string[][] = [];
  const stdins: (string | undefined)[] = [];
  return {
    calls,
    stdins,
    run: (command, args, stdin) => {
      calls.push([command, ...args]);
      stdins.push(stdin);
      return Promise.resolve({ code, stdout, stderr: "" });
    },
  };
}

function route(
  kind: "bundled" | "installed",
  socket: (path: string) => Promise<string> = () => Promise.resolve("/s/cua.sock"),
  extra: Pick<CuaDriverRoute, "running" | "stop"> = {},
): CuaDriverRoute {
  return { source: () => Promise.resolve(kind === "bundled" ? { kind, path: BUNDLED } : { kind }), socket, ...extra };
}

describe("cua-driver bundled with Maru", () => {
  it("looks in /Applications and ~/Applications for Classify.app and legacy Maru.app", () => {
    expect(bundledCuaCandidates("/Users/test-person")).toEqual([
      "/Applications/Classify.app/Contents/Resources/cua-driver/cua-driver",
      BUNDLED,
      "/Users/test-person/Applications/Classify.app/Contents/Resources/cua-driver/cua-driver",
      "/Users/test-person/Applications/Maru.app/Contents/Resources/cua-driver/cua-driver",
    ]);
  });

  it("chooses the first bundled copy that passes the Developer ID check", async () => {
    const dir = temp();
    const [missing, unsigned, signed] = ["a", "b", "c"].map((name) => join(dir, name, "cua-driver"));
    for (const file of [unsigned, signed]) {
      mkdirSync(join(file ?? "", ".."), { recursive: true });
      writeFileSync(file ?? "", "");
    }
    const calls: string[][] = [];
    const run: CommandRunner = (command, args) => {
      calls.push([command, ...args]);
      return Promise.resolve({ code: args.at(-1) === signed ? 0 : 3, stdout: "", stderr: "" });
    };
    expect(await findBundledCua([missing ?? "", unsigned ?? "", signed ?? ""], run)).toEqual({ kind: "bundled", path: signed });
    expect(calls.map((call) => call.at(-1))).toEqual([unsigned, signed]);
    expect(calls[0]?.slice(0, 3)).toEqual(["codesign", "--verify", "--strict"]);
    expect(calls[0]?.[3]).toMatch(
      /^--test-requirement==\(identifier "com\.chaeyn\.classify\.cua-driver" or identifier "com\.chaeyn\.maru\.cua-driver"\) and anchor apple generic and /,
    );
  });

  it("falls back to the installed cua-driver when no bundled copy passes", async () => {
    const dir = temp();
    const file = join(dir, "cua-driver");
    writeFileSync(file, "");
    expect(await findBundledCua([join(dir, "missing"), file], recorder(1).run)).toEqual({ kind: "installed" });
  });

  it("runs the installed cua-driver and every other command unchanged", async () => {
    const { calls, run } = recorder();
    await cuaRunner(run, route("installed"))("cua-driver", ["call", "list_apps"], "{}");
    await cuaRunner(run, route("bundled"))("open", ["-a", "Calculator"]);
    expect(calls).toEqual([
      ["cua-driver", "call", "list_apps"],
      ["open", "-a", "Calculator"],
    ]);
  });

  it("runs the bundled cua-driver in embedded mode and checks permissions through the embedded daemon", async () => {
    const granted = JSON.stringify({ accessibility: true, screen_recording: true });
    const { calls, stdins, run } = recorder(0, granted);
    let stopped = 0;
    const bundled = cuaRunner(
      run,
      route("bundled", undefined, {
        running: () => false,
        stop: () => {
          stopped += 1;
        },
      }),
    );
    await bundled("cua-driver", ["--version"]);
    await bundled("cua-driver", ["permissions", "status", "--json"]);
    await bundled("cua-driver", ["call", "click", "{}"]);
    expect(calls).toEqual([
      [...ENV, BUNDLED, "--version"],
      [...ENV, BUNDLED, "call", "--socket", "/s/cua.sock", "check_permissions"],
      [...ENV, BUNDLED, "call", "--socket", "/s/cua.sock", "click", "{}"],
    ]);
    expect(stdins[1]).toBe(JSON.stringify({ prompt: false }));
    expect(stopped).toBe(0);
  });

  it("stops a fresh embedded daemon when a permission is not granted yet so no negative TCC cache stays", async () => {
    const denied = JSON.stringify({ accessibility: false, screen_recording: false });
    const { calls, run } = recorder(0, denied);
    let stopped = 0;
    const bundled = cuaRunner(
      run,
      route("bundled", undefined, {
        running: () => false,
        stop: () => {
          stopped += 1;
        },
      }),
    );
    const result = await bundled("cua-driver", ["permissions", "status", "--json"]);
    expect(result).toEqual({ code: 0, stdout: denied, stderr: "" });
    expect(calls).toEqual([[...ENV, BUNDLED, "call", "--socket", "/s/cua.sock", "check_permissions"]]);
    expect(stopped).toBe(1);
  });

  it("restarts a reused embedded daemon when it reports a missing permission so a new grant is detected", async () => {
    let isRunning = true;
    let stops = 0;
    let starts = 0;
    let generation = 0;
    const calls: string[][] = [];
    const run: CommandRunner = (command, args) => {
      calls.push([command, ...args]);
      const payload =
        generation === 0
          ? { accessibility: true, screen_recording: false }
          : { accessibility: true, screen_recording: true };
      return Promise.resolve({ code: 0, stdout: JSON.stringify(payload), stderr: "" });
    };
    const bundled = cuaRunner(
      run,
      route(
        "bundled",
        () => {
          if (!isRunning) {
            starts += 1;
            generation += 1;
            isRunning = true;
          }
          return Promise.resolve("/s/cua.sock");
        },
        {
          running: () => isRunning,
          stop: () => {
            stops += 1;
            isRunning = false;
          },
        },
      ),
    );
    const result = await bundled("cua-driver", ["permissions", "status", "--json"]);
    expect(JSON.parse(result.stdout)).toEqual({ accessibility: true, screen_recording: true });
    expect(stops).toBe(1);
    expect(starts).toBe(1);
    expect(isRunning).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("stops the restarted embedded daemon if a permission is still missing after restart", async () => {
    let isRunning = true;
    let stops = 0;
    const denied = JSON.stringify({ accessibility: false, screen_recording: false });
    const { calls, run } = recorder(0, denied);
    const bundled = cuaRunner(
      run,
      route(
        "bundled",
        () => {
          isRunning = true;
          return Promise.resolve("/s/cua.sock");
        },
        {
          running: () => isRunning,
          stop: () => {
            stops += 1;
            isRunning = false;
          },
        },
      ),
    );
    const result = await bundled("cua-driver", ["permissions", "status", "--json"]);
    expect(result.stdout).toBe(denied);
    expect(calls).toHaveLength(2);
    expect(stops).toBe(2);
    expect(isRunning).toBe(false);
  });

  it("raises the permission prompts from Maru instead of CuaDriver.app and stops any running embedded daemon", async () => {
    const { calls, run } = recorder();
    let stopped = 0;
    const granted = await cuaRunner(
      run,
      route("bundled", undefined, {
        stop: () => {
          stopped += 1;
        },
      }),
    )("cua-driver", ["permissions", "grant"]);
    expect(granted).toEqual({ code: 0, stdout: JSON.stringify({ guide: "started" }), stderr: "" });
    expect(calls.map((call) => call[0])).toEqual(["/usr/bin/osascript", "/usr/sbin/screencapture"]);
    expect(calls[0]?.join(" ")).toContain("AXIsProcessTrustedWithOptions");
    expect(calls.flat()).not.toContain(BUNDLED);
    expect(stopped).toBe(1);
  });

  it("answers a failed call when the bundled daemon does not start", async () => {
    const { calls, run } = recorder();
    const down = route("bundled", () => Promise.reject(new Error("The cua-driver bundled with Maru did not start.")));
    expect(await cuaRunner(run, down)("cua-driver", ["call", "list_apps"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "The cua-driver bundled with Maru did not start.",
    });
    expect(calls).toEqual([]);
  });
});

describe("cua-driver source tracking", () => {
  function tracked(options: { readonly now?: () => number; readonly onBundledChanged?: () => void } = {}) {
    const dir = temp();
    const file = join(dir, "Maru.app", "cua-driver");
    const signed = { value: true };
    const verified: string[] = [];
    const run: CommandRunner = (_command, args) => {
      verified.push(args.at(-1) ?? "");
      return Promise.resolve({ code: signed.value ? 0 : 3, stdout: "", stderr: "" });
    };
    const put = (mtime: number): void => {
      mkdirSync(join(dir, "Maru.app"), { recursive: true });
      writeFileSync(file, "driver");
      utimesSync(file, new Date(mtime), new Date(mtime));
    };
    return { file, signed, verified, put, source: trackedCuaSource([file], run, options) };
  }

  it("switches from installed to bundled when the app update brings the bundle later", async () => {
    const { file, verified, put, source } = tracked();
    expect(await source()).toEqual({ kind: "installed" });
    expect(await source()).toEqual({ kind: "installed" });
    expect(verified).toEqual([]);
    put(1_000_000);
    expect(await source()).toEqual({ kind: "bundled", path: file });
    expect(verified).toEqual([file]);
  });

  it("does not run codesign again while the bundled file is unchanged", async () => {
    const { verified, put, source } = tracked();
    put(1_000_000);
    await source();
    await source();
    await Promise.all([source(), source()]);
    expect(verified).toHaveLength(1);
  });

  it("verifies a replaced bundle again and stops the old embedded daemon", async () => {
    let stopped = 0;
    const { signed, verified, put, source } = tracked({ onBundledChanged: () => (stopped += 1) });
    put(1_000_000);
    expect((await source()).kind).toBe("bundled");
    put(2_000_000);
    expect((await source()).kind).toBe("bundled");
    expect(verified).toHaveLength(2);
    expect(stopped).toBe(1);
    signed.value = false;
    put(3_000_000);
    expect(await source()).toEqual({ kind: "installed" });
    expect(stopped).toBe(2);
  });

  it("retries a bundle that failed the check only after the retry interval", async () => {
    let clock = 0;
    const { signed, verified, put, source } = tracked({ now: () => clock });
    signed.value = false;
    put(1_000_000);
    expect(await source()).toEqual({ kind: "installed" });
    expect(await source()).toEqual({ kind: "installed" });
    expect(verified).toHaveLength(1);
    signed.value = true;
    clock += 6 * 60 * 1000;
    expect((await source()).kind).toBe("bundled");
    expect(verified).toHaveLength(2);
  });
});

describe("embedded cua-driver daemon", () => {
  function setup() {
    const dir = temp();
    const driver = join(dir, "cua-driver");
    writeFileSync(driver, "");
    const socketPath = join(dir, "cua.sock");
    const spawned: string[] = [];
    const killed: string[] = [];
    const listening = (path: string, socket: string): DaemonChild => {
      spawned.push(path);
      const server = createServer();
      servers.push(server);
      server.listen(socket);
      return {
        kill: () => {
          killed.push(path);
          server.close();
        },
        once: () => undefined,
      };
    };
    return { driver, socketPath, spawned, killed, listening };
  }

  it("starts one daemon on Maru's socket and reuses it", async () => {
    const { driver, socketPath, spawned, listening } = setup();
    const socket = embeddedDaemon({ socketPath, spawnDaemon: listening });
    const [first, second] = await Promise.all([socket(driver), socket(driver)]);
    expect([first, second]).toEqual([socketPath, socketPath]);
    expect(await socket(driver)).toBe(socketPath);
    expect(spawned).toEqual([driver]);
  });

  it("restarts the daemon when an app update replaced the bundled cua-driver", async () => {
    const { driver, socketPath, spawned, killed, listening } = setup();
    const socket = embeddedDaemon({ socketPath, spawnDaemon: listening });
    await socket(driver);
    utimesSync(driver, new Date(), new Date(Date.now() + 60_000));
    expect(await socket(driver)).toBe(socketPath);
    expect(spawned).toEqual([driver, driver]);
    expect(killed).toEqual([driver]);
  });

  it("stops the running daemon on request", async () => {
    const { driver, socketPath, killed, listening } = setup();
    const socket = embeddedDaemon({ socketPath, spawnDaemon: listening });
    expect(socket.running()).toBe(false);
    await socket(driver);
    expect(socket.running()).toBe(true);
    await socket.stop();
    expect(socket.running()).toBe(false);
    expect(killed).toEqual([driver]);
  });

  it("shuts down a pre-existing orphaned listener instead of adopting it", async () => {
    const { driver, socketPath, spawned, listening } = setup();
    let shutdownRequests = 0;
    const orphan = createServer((conn) => {
      conn.on("data", (chunk) => {
        if (chunk.toString("utf8").includes('"shutdown"')) {
          shutdownRequests += 1;
          conn.end('{"ok":true,"result":{"shutdown":true}}\n');
          orphan.close();
        }
      });
    });
    servers.push(orphan);
    await new Promise<void>((resolve) => orphan.listen(socketPath, resolve));
    const socket = embeddedDaemon({ socketPath, spawnDaemon: listening });
    expect(await socket(driver)).toBe(socketPath);
    expect(shutdownRequests).toBe(1);
    expect(spawned).toEqual([driver]);
    expect(socket.running()).toBe(true);
  });

  it("gives up and stops a daemon that never accepts connections", async () => {
    const { driver, socketPath } = setup();
    const killed: string[] = [];
    const silent = (path: string): DaemonChild => ({ kill: () => killed.push(path), once: () => undefined });
    const socket = embeddedDaemon({ socketPath, spawnDaemon: silent, startMs: 300 });
    await expect(socket(driver)).rejects.toThrow("The cua-driver bundled with Classify did not start.");
    expect(killed).toEqual([driver]);
  });
});
