import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { applyAgentReport, connectAgent, disconnectAgent } from "../agents/agents.js";
import { refreshOwnAgents } from "../agents/detect.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DaemonError } from "../daemon/errors.js";
import { applyReport, refreshSshCapacity, type CapacityProbe } from "../devices/capacity.js";
import { MethodError } from "../protocol/errors.js";
import { updateSettings } from "../settings/settings.js";
import {
  ENGINE_MEMORY_FLOOR,
  WORKER_RUN_ENGINES,
  checkWorker,
  correctDeadWindow,
  hasLauncher,
  launchWorker,
  launchesOnStart,
  parseRunProbe,
  parseWorkerTarget,
  placeInputOf,
  runEngineOf,
  runFactOf,
  startWorkerNow,
  tmuxLiteral,
  type LocalCapacity,
  type WorkerHost,
} from "./launch.js";
import { placeWorker, type PlaceInput } from "./place.js";
import { AGENT_SCRIPT, bootTmuxWorld, closeTmuxWorlds, killWindow, tmuxWindows, until, type TmuxWorld } from "./tmux-world.test-util.js";

vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  const core = { model: "test-cpu", speed: 1000, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } };
  return { ...os, cpus: () => Array.from({ length: 16 }, () => core) };
});

const LIVE = ["steer", "stop", "rerun", "terminal"];
const GIB = 1024 ** 3;
const LOCAL: LocalCapacity = { freeMemory: 64 * GIB, load: 1, cores: 4 };
const SMALL_MEMORY = 8 * GIB;
const BIG_MEMORY = 128 * GIB;
const BARE = { title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", engine: "claude" } as const;
const PAIRED_AT = "2026-01-02T03:04:05.000Z";

afterEach(async () => {
  await closeTmuxWorlds();
});

describe("worker engines", () => {
  it("maps Worker engines to the runner's engines and refuses the rest", () => {
    expect(WORKER_RUN_ENGINES).toEqual({ claude: "claude-code", "claude-code": "claude-code", codex: "codex" });
    expect(runEngineOf("codex")).toBe("codex");
    expect(runEngineOf("claude")).toBe("claude-code");
    expect(refused(() => runEngineOf("cursor"))).toEqual({ code: "invalid_params", message: "the engine cursor has no launcher yet" });
    expect(hasLauncher("cursor")).toBe(true);
    expect(hasLauncher("claude-code")).toBe(true);
    expect(hasLauncher("codex")).toBe(true);
    expect(hasLauncher("nope")).toBe(false);
    expect(hasLauncher("constructor")).toBe(false);
    expect(hasLauncher(null)).toBe(false);
    expect(refused(() => runEngineOf("nope"))).toEqual({ code: "invalid_params", message: "the engine nope has no launcher yet" });
    expect(refused(() => runEngineOf("constructor")).code).toBe("invalid_params");
    expect(refused(() => runEngineOf(null)).code).toBe("invalid_params");
  });
});

describe("runFactOf", () => {
  const none = { exitCode: null, reopened: false };
  it.each([
    { name: "a missing run folder is gone", run: null, probe: none, expected: { run: "gone", turnEnded: false } },
    { name: "a stop marker wins over an exit code", run: { state: "stopped", live: true }, probe: { exitCode: 130, reopened: false }, expected: { run: "stopped", turnEnded: false } },
    { name: "exit 0 succeeded even with no result", run: { state: "failed", live: false }, probe: { exitCode: 0, reopened: false }, expected: { run: "succeeded", turnEnded: false } },
    { name: "a non-zero exit failed even with a result", run: { state: "succeeded", live: true }, probe: { exitCode: 3, reopened: false }, expected: { run: "failed", turnEnded: false } },
    { name: "a live window with no result is running", run: { state: "running", live: true }, probe: none, expected: { run: "running", turnEnded: false } },
    { name: "a result in a live window ends the turn", run: { state: "succeeded", live: true }, probe: none, expected: { run: "running", turnEnded: true } },
    { name: "a done marker in a live window ends the turn", run: { state: "failed", live: true }, probe: none, expected: { run: "running", turnEnded: true } },
    { name: "a follow-up newer than the result reopens the turn", run: { state: "succeeded", live: true }, probe: { exitCode: null, reopened: true }, expected: { run: "running", turnEnded: false } },
    { name: "a window that died with no exit code is interrupted", run: { state: "interrupted", live: false }, probe: none, expected: { run: "interrupted", turnEnded: false } },
    { name: "a window that died after a result is gone", run: { state: "succeeded", live: false }, probe: none, expected: { run: "gone", turnEnded: false } },
  ] as const)("$name", ({ run, probe, expected }) => {
    expect(runFactOf(run, probe)).toEqual(expected);
  });

  it("reads the probe output and the stored tmux target", () => {
    expect(parseRunProbe("")).toEqual({ exitCode: null, reopened: false });
    expect(parseRunProbe("exit 0\n")).toEqual({ exitCode: 0, reopened: false });
    expect(parseRunProbe("exit 130\nreopened\n")).toEqual({ exitCode: 130, reopened: true });
    expect(parseRunProbe("exit what\n")).toEqual({ exitCode: 1, reopened: false });
    expect(parseWorkerTarget("maru-runs:20260101-0000-say-hello")).toEqual({
      target: { session: "maru-runs", window: "20260101-0000-say-hello" },
      id: "20260101-0000-say-hello",
    });
    expect(parseWorkerTarget("maru-w-wrk-1:20260101-0000-say-hello")).toEqual({
      target: { session: "maru-w-wrk-1", window: "20260101-0000-say-hello" },
      id: "20260101-0000-say-hello",
    });
    expect(parseWorkerTarget("maru-runs")).toBeNull();
    expect(parseWorkerTarget("maru-runs:a:b")).toBeNull();
    expect(parseWorkerTarget("-bad:run")).toBeNull();
  });
});

describe("correctDeadWindow", () => {
  const none = { exitCode: null, reopened: false };

  it("keeps a live window running when the first look said it had died", () => {
    expect(correctDeadWindow({ state: "interrupted", live: false }, none, true)).toEqual({ run: "running", turnEnded: false });
  });

  it("leaves the worker unchanged when the window list does not answer", () => {
    expect(correctDeadWindow({ state: "interrupted", live: false }, none, null)).toBeNull();
  });

  it("keeps a window that the second list confirms is gone", () => {
    expect(correctDeadWindow({ state: "interrupted", live: false }, none, false)).toEqual({ run: "interrupted", turnEnded: false });
  });

  it("ignores the second list when the run is already live", () => {
    expect(correctDeadWindow({ state: "running", live: true }, none, false)).toEqual({ run: "running", turnEnded: false });
  });

  it("still ends a turn when a result was only hidden by a bad list", () => {
    expect(correctDeadWindow({ state: "succeeded", live: false }, none, true)).toEqual({ run: "running", turnEnded: true });
  });
});

describe("launchWorker and checkWorker", () => {
  it("launches in tmux, stores the place, and follows the run to done", async () => {
    const world = await bootTmuxWorld();
    await record(world, "wrk-1", "claude");
    const launched = await launchWorker(world.services, "wrk-1", { device: world.primary, folder: world.work });
    expect(launched).toMatchObject({
      id: "wrk-1",
      bot: "bot-1",
      status: "running",
      progress: null,
      device: world.primary,
      folder: world.work,
      stopRequested: false,
      capabilities: LIVE,
    });
    const tmux = launched.tmux;
    if (tmux === null) throw new Error("no tmux target");
    expect(tmux).toMatch(/^maru-w-wrk-1:\d{8}-\d{4}-pstack-poteto-mode-say-hello/);
    expect(tmuxWindows(world.runEnv)).toContain(tmux);
    const runDir = join(world.dataDir, "runs", tmux.slice(tmux.lastIndexOf(":") + 1));
    expect(readFileSync(join(runDir, "prompt.txt"), "utf8")).toContain("Say hello");
    expect(readFileSync(join(runDir, "meta.txt"), "utf8")).toContain("notify=0");

    expect(await checkWorker(world.services, "wrk-1")).toEqual(launched);
    expect(await checkWorker(world.services, "missing")).toBeNull();

    writeFileSync(join(runDir, "result.md"), "summary\n");
    const turnEnded = await checkWorker(world.services, "wrk-1");
    expect(turnEnded).toMatchObject({ status: "done", seen: false, capabilities: LIVE, tmux });
    expect(await checkWorker(world.services, "wrk-1")).toEqual(turnEnded);
    expect(await checkWorker(world.services, "wrk-1", true)).toMatchObject({ status: "running", seen: true });

    killWindow(world.runEnv, tmux);
    const gone = await until(() => checkWorker(world.services, "wrk-1"), (worker) => worker?.capabilities.length === 1, "the window to go");
    expect(gone).toMatchObject({ status: "done", capabilities: ["rerun"], tmux, bot: "bot-1" });
    expect(await checkWorker(world.services, "wrk-1", true)).toEqual(gone);
  }, 60_000);

  it("ignores result files written outside the assigned run folder", async () => {
    const world = await bootTmuxWorld();
    await record(world, "wrk-1", "claude");
    const launched = await launchWorker(world.services, "wrk-1", { device: world.primary, folder: world.work });
    if (launched.tmux === null) throw new Error("no tmux target");
    const runDir = join(world.dataDir, "runs", launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1));
    const otherRun = join(world.dataDir, "runs", "20260101-0000-other-run");
    mkdirSync(otherRun, { recursive: true });
    writeFileSync(join(world.work, "result.md"), "wrong folder\n");
    writeFileSync(join(world.work, ".done"), "");
    writeFileSync(join(otherRun, "result.md"), "wrong run\n");
    writeFileSync(join(otherRun, ".done"), "");
    expect((await checkWorker(world.services, "wrk-1"))?.status).toBe("running");
    writeFileSync(join(runDir, "result.md"), "assigned run\n");
    expect((await checkWorker(world.services, "wrk-1"))?.status).toBe("done");
  });

  it("points a Worker's scratch TMPDIR at its run folder under the data directory", async () => {
    const world = await bootTmuxWorld();
    const bin = (world.runEnv.PATH ?? "").split(delimiter)[0] ?? "";
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh
prompt=""
for prompt in "$@"; do :; done
dir=$(printf '%s\n' "$prompt" | sed -n 's/^Classify run folder: //p')
printf '%s\n' "$TMPDIR" > "$dir/tmpdir"
printf 'ready\n'
while IFS= read -r line; do
  case "$line" in quit) exit 0 ;; esac
done
`,
      { mode: 0o755 },
    );
    await record(world, "wrk-tmp", "claude");
    const launched = await launchWorker(world.services, "wrk-tmp", { device: world.primary, folder: world.work });
    if (launched.tmux === null) throw new Error("no tmux target");
    const runDir = join(world.dataDir, "runs", launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1));
    const seen = await until(() => {
      const path = join(runDir, "tmpdir");
      return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
    }, (value) => value !== null, "the Worker TMPDIR");
    if (seen === null) throw new Error("no Worker TMPDIR");
    expect(seen).toBe(join(runDir, "tmp"));
    expect(seen.startsWith(join(world.dataDir, "runs"))).toBe(true);
    expect(statSync(join(runDir, "tmp")).mode & 0o777).toBe(0o700);
    await until(() => checkWorker(world.services, "wrk-tmp"), (worker) => worker?.status === "running", "the Worker to start");
    killWindow(world.runEnv, launched.tmux);
  }, 60_000);

  it("passes the reported Claude model to a Worker using a saved task model", async () => {
    const world = await bootTmuxWorld();
    const { db } = world.services;
    db.prepare("INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES ('acct-claude', 'claude', 'agent', 'Claude', 'signed-in', 'fresh')").run();
    db.prepare(
      `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
       VALUES ('acct-claude', 'sonnet', 'sonnet', '[]', NULL, ?)`,
    ).run(PAIRED_AT);
    updateSettings(db, {
      key: "model", task: { tier: "default", model: { account: "acct-claude", model: "claude-sonnet-5-6" } },
    }, PAIRED_AT);
    const bin = (world.runEnv.PATH ?? "").split(delimiter)[0] ?? "";
    const argsLog = join(world.work, "model-args.log");
    const script = AGENT_SCRIPT.replace('prompt=""', String.raw`case " $* " in *" --model "*) printf '%s\n' "$@" > model-args.log ;; esac
prompt=""`);
    writeFileSync(join(bin, "claude"), script, { mode: 0o755 });
    await record(world, "wrk-model", "claude", "default");
    const launched = await launchWorker(world.services, "wrk-model", { device: world.primary, folder: world.work });
    expect(launched.status).toBe("running");
    await until(() => existsSync(argsLog), Boolean, "the fake CLI arguments");
    expect(readFileSync(argsLog, "utf8")).toContain("--model\nsonnet\n");
  }, 60_000);

  it("applies a bot default engine and task model when a start omits them, and lets explicit flags win", async () => {
    const world = await bootTmuxWorld();
    const { db } = world.services;
    db.prepare("INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES ('acct-claude', 'claude', 'agent', 'Claude', 'signed-in', 'fresh')").run();
    db.prepare(
      `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
       VALUES ('acct-claude', 'sonnet', 'sonnet', '[]', NULL, ?)`,
    ).run(PAIRED_AT);
    updateSettings(db, {
      key: "model", task: { tier: "deep", model: { account: "acct-claude", model: "claude-sonnet-5-6" } },
    }, PAIRED_AT);
    const bin = (world.runEnv.PATH ?? "").split(delimiter)[0] ?? "";
    const argsLog = join(world.work, "model-args.log");
    const script = AGENT_SCRIPT.replace('prompt=""', String.raw`case " $* " in *" --model "*) printf '%s\n' "$@" > model-args.log ;; esac
prompt=""`);
    writeFileSync(join(bin, "claude"), script, { mode: 0o755 });
    const socket = world.daemon.socketPath;
    await callMethod(socket, "worker.default.set", {
      scope: "bot", target: "bot-1", engine: "claude", model: "deep", key: "k-def-bot",
    });
    const started = await callMethod(socket, "worker.start", {
      id: "wrk-default", title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", folder: world.work,
    });
    expect(started).toMatchObject({ status: "running", engine: "claude", model: "deep", device: world.primary });
    await until(() => existsSync(argsLog), Boolean, "the fake CLI arguments");
    expect(readFileSync(argsLog, "utf8")).toContain("--model\nsonnet\n");
    await callMethod(socket, "worker.finish", { id: "wrk-default", key: "k-default-done", status: "done" });
    const explicit = await callMethod(socket, "worker.start", {
      id: "wrk-explicit", title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", folder: world.work,
      engine: "claude-code", model: "custom-model",
    });
    expect(explicit).toMatchObject({ status: "running", engine: "claude-code", model: "custom-model" });
    await until(
      () => (existsSync(argsLog) ? readFileSync(argsLog, "utf8") : ""),
      (log) => log.includes("custom-model"),
      "the explicit model arguments",
    );
    expect(readFileSync(argsLog, "utf8")).toContain("--model\ncustom-model\n");
  }, 60_000);

  it("uses a folder default over a bot default, and starts with no default as before", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    await callMethod(socket, "worker.default.set", {
      scope: "bot", target: "bot-1", engine: "claude", model: "bot-model", key: "k-def-bot",
    });
    await callMethod(socket, "worker.default.set", {
      scope: "workspace", target: world.work, engine: "claude", model: "work-model", key: "k-def-work",
    });
    const workspace = await callMethod(socket, "worker.start", {
      id: "wrk-work", title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", folder: world.work,
    });
    expect(workspace).toMatchObject({ status: "running", engine: "claude", model: "work-model" });
    await callMethod(socket, "worker.finish", { id: "wrk-work", key: "k-work-done", status: "done" });
    await callMethod(socket, "worker.default.clear", { scope: "workspace", target: world.work, key: "k-clear-work" });
    const bot = await callMethod(socket, "worker.start", {
      id: "wrk-bot-def", title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", folder: world.work,
    });
    expect(bot).toMatchObject({ status: "running", engine: "claude", model: "bot-model" });
    await callMethod(socket, "worker.finish", { id: "wrk-bot-def", key: "k-bot-def-done", status: "done" });
    await callMethod(socket, "worker.default.clear", { scope: "bot", target: "bot-1", key: "k-clear-bot" });
    await callMethod(socket, "worker.default.set", {
      scope: "workspace", target: world.work, model: "only-model", key: "k-def-model",
    });
    const explicitEngine = await callMethod(socket, "worker.start", {
      id: "wrk-model", title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", folder: world.work, engine: "claude",
    });
    expect(explicitEngine).toMatchObject({ status: "running", engine: "claude", model: "only-model" });
    await callMethod(socket, "worker.finish", { id: "wrk-model", key: "k-model-done", status: "done" });
    await callMethod(socket, "worker.default.clear", { scope: "workspace", target: world.work, key: "k-clear-model" });
    const plain = await refusal(() =>
      callMethod(socket, "worker.start", {
        id: "wrk-plain", title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", folder: world.work,
      }),
    );
    expect(plain).toEqual({ code: "invalid_params", message: "a launched worker needs an engine" });
  }, 60_000);

  it("ends a Worker by the agent's exit code and never reopens a failed one", async () => {
    const world = await bootTmuxWorld();
    await record(world, "wrk-ok", "claude-code");
    await record(world, "wrk-bad", "claude");
    const ok = await launchWorker(world.services, "wrk-ok", { device: world.primary, folder: world.work });
    const bad = await launchWorker(world.services, "wrk-bad", { device: world.primary, folder: world.work });
    expect(ok.tmux).not.toBe(bad.tmux);
    await type(world, ok, "quit");
    await type(world, bad, "crash");
    const done = await until(() => checkWorker(world.services, "wrk-ok"), (worker) => worker?.status !== "running", "exit 0");
    expect(done).toMatchObject({ status: "done", capabilities: ["rerun"] });
    const failed = await until(() => checkWorker(world.services, "wrk-bad"), (worker) => worker?.status !== "running", "exit 3");
    expect(failed).toMatchObject({ status: "failed", capabilities: ["rerun"] });
    expect(await checkWorker(world.services, "wrk-bad", true)).toEqual(failed);
    expect(readFileSync(join(world.work, "input.log"), "utf8").split("\n").sort()).toEqual(["", "crash", "quit"]);
  }, 60_000);

  it("launches a CLI from ~/.local/bin and from the engine's own folder while PATH is /usr/bin:/bin", async () => {
    const world = await bootTmuxWorld([]);
    for (const [dir, name] of [[join(world.home, ".local", "bin"), "codex"], [join(world.home, ".claude", "local"), "claude"]] as const) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), AGENT_SCRIPT, { mode: 0o755 });
    }
    await refreshOwnAgents(world.services);
    await record(world, "wrk-codex", "codex");
    await record(world, "wrk-claude", "claude");
    const codex = await launchWorker(world.services, "wrk-codex", { device: world.primary, folder: world.work });
    const claude = await launchWorker(world.services, "wrk-claude", { device: world.primary, folder: world.work });
    expect(codex).toMatchObject({ status: "running", progress: null });
    expect(claude).toMatchObject({ status: "running", progress: null });
    expect(new Set(tmuxWindows(world.runEnv))).toEqual(new Set([codex.tmux, claude.tmux]));
  }, 60_000);

  it("waits for a Codex sign-in on the device and starts the Worker after it", async () => {
    const world = await bootTmuxWorld([]);
    const dir = join(world.home, ".local", "bin");
    const marker = join(world.home, "codex-signed-in");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "codex"),
      `#!/bin/sh\ncase "$1" in\n  login) [ -f "${marker}" ] && exit 0; exit 1 ;;\nesac\n${AGENT_SCRIPT.replace("#!/bin/sh\n", "")}`,
      { mode: 0o755 },
    );
    await refreshOwnAgents(world.services);
    await record(world, "wrk-codex", "codex");
    const waiting = await launchWorker(world.services, "wrk-codex", { device: world.primary, folder: world.work });
    expect(waiting).toMatchObject({ status: "needs-input", tmux: null, device: world.primary, capabilities: ["rerun"] });
    expect(waiting.progress).toMatch(/^Codex is not signed in on .+\. Sign in to Codex on .+, and the Worker starts\.$/);
    expect(tmuxWindows(world.runEnv)).toEqual([]);
    writeFileSync(marker, "");
    const started = await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-codex", key: "rerun-1" });
    expect(started).toMatchObject({ status: "running", progress: null, capabilities: LIVE });
    expect(tmuxWindows(world.runEnv)).toEqual([started.tmux]);
  }, 60_000);

  it("cancels a Worker that waits for a Codex sign-in when it is stopped", async () => {
    const world = await bootTmuxWorld([]);
    const dir = join(world.home, ".local", "bin");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "codex"), `#!/bin/sh\ncase "$1" in\n  login) exit 1 ;;\nesac\n${AGENT_SCRIPT.replace("#!/bin/sh\n", "")}`, { mode: 0o755 });
    await refreshOwnAgents(world.services);
    await record(world, "wrk-codex", "codex");
    await launchWorker(world.services, "wrk-codex", { device: world.primary, folder: world.work });
    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-codex", key: "stop-1" });
    expect(await checkWorker(world.services, "wrk-codex")).toMatchObject({ status: "cancelled" });
  }, 60_000);

  it("ends a Worker as failed when it cannot be launched", async () => {
    const world = await bootTmuxWorld();
    await record(world, "wrk-lost", "claude");
    const lost = await launchWorker(world.services, "wrk-lost", { device: world.primary, folder: join(world.work, "missing") });
    expect(lost).toMatchObject({ status: "failed", tmux: null, device: world.primary, capabilities: ["rerun"], seen: false });
    expect(lost.progress).toContain("does not exist");
    expect(await checkWorker(world.services, "wrk-lost")).toEqual(lost);

    await record(world, "wrk-grok", "grok");
    const grok = await launchWorker(world.services, "wrk-grok", { device: world.primary, folder: world.work });
    expect(grok.status).toBe("failed");
    expect(grok.progress).toMatch(/^Grok Build is not installed on this device\. Checked: .*\/grok$/);

    await record(world, "wrk-codex", "codex");
    const codex = await launchWorker(world.services, "wrk-codex", { device: world.primary, folder: world.work });
    expect(codex.status).toBe("failed");
    expect(codex.progress).toMatch(/^Codex is not installed on this device\. Checked: .*\/\.local\/bin\/codex, .*\/codex$/);

    await record(world, "wrk-nope", "nope");
    const nope = await refusal(() => launchWorker(world.services, "wrk-nope", { device: world.primary, folder: world.work }));
    expect(nope).toEqual({ code: "invalid_params", message: "the engine nope has no launcher yet" });
    expect((await refusal(() => launchWorker(world.services, "wrk-none", { device: world.primary, folder: world.work }))).code).toBe("not_found");
    expect((await refusal(() => launchWorker(world.services, "wrk-lost", { device: "dev-missing", folder: world.work }))).code).toBe("not_found");
    expect(tmuxWindows(world.runEnv)).toEqual([]);
    expect(existsSync(join(world.work, "input.log"))).toBe(false);
  }, 60_000);
});

describe("worker.start", () => {
  it("launches only a new terminal or local-agent Worker whose engine has a launcher", () => {
    expect(launchesOnStart({ kind: "local-agent", engine: "claude" })).toBe(true);
    expect(launchesOnStart({ kind: "terminal", engine: "cursor", folder: "/srv/work" })).toBe(true);
    expect(launchesOnStart({ kind: "local-agent", engine: "codex" })).toBe(true);
    expect(launchesOnStart({ kind: "local-agent", engine: "nope" })).toBe(false);
    expect(launchesOnStart({ kind: "local-agent" })).toBe(false);
    expect(launchesOnStart({ kind: "cloud-agent", engine: "cursor" })).toBe(false);
    expect(launchesOnStart({ kind: "local-agent", engine: "claude", status: "running" })).toBe(false);
    const adapter = { name: "cursor-cloud", agentId: "agent-1" } as const;
    expect(launchesOnStart({ kind: "local-agent", engine: "claude", adapter })).toBe(false);
    expect(refused(() => launchesOnStart({ kind: "local-agent", engine: "claude", folder: "/srv/work", adapter })).code).toBe("invalid_params");
    expect(refused(() => launchesOnStart({ kind: "local-agent", engine: "nope", folder: "/srv/work" }))).toEqual({
      code: "invalid_params",
      message: "the engine nope has no launcher yet",
    });
    expect(refused(() => launchesOnStart({ kind: "local-agent", folder: "/srv/work" })).code).toBe("invalid_params");
    expect(refused(() => launchesOnStart({ kind: "ci", engine: "claude", folder: "/srv/work" })).code).toBe("invalid_params");
    expect(refused(() => launchesOnStart({ kind: "local-agent", engine: "claude", folder: "/srv/work", status: "queued" })).code).toBe("invalid_params");
  });

  it("launches on the primary in the named folder, once, and reports a failed launch", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const bare = { title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", engine: "claude" } as const;
    const params = { ...bare, id: "wrk-1", folder: world.work };
    const started = await callMethod(socket, "worker.start", params);
    expect(started).toMatchObject({ status: "running", device: world.primary, folder: world.work, capabilities: LIVE, bot: "bot-1" });
    expect(tmuxWindows(world.runEnv)).toEqual([started.tmux]);
    expect((await callMethod(socket, "worker.start", params)).tmux).toBe(started.tmux);
    expect(tmuxWindows(world.runEnv)).toEqual([started.tmux]);
    await callMethod(socket, "worker.finish", { id: "wrk-1", key: "k-1-done", status: "done" });

    const home = await callMethod(socket, "worker.start", { ...bare, id: "wrk-home" });
    expect(home).toMatchObject({ status: "running", folder: "~" });
    await callMethod(socket, "settings.update", { key: "k-set", folder: world.work });
    const preset = await callMethod(socket, "worker.start", { ...bare, id: "wrk-preset" });
    expect(preset).toMatchObject({ status: "running", folder: world.work });
    await callMethod(socket, "worker.finish", { id: "wrk-preset", key: "k-preset-done", status: "done" });

    const recorded = await callMethod(socket, "worker.start", { ...bare, id: "wrk-nope", engine: "nope" });
    expect(recorded).toMatchObject({ status: "running", tmux: null, device: null, capabilities: LIVE });
    const codex = await callMethod(socket, "worker.start", { ...bare, id: "wrk-codex", engine: "codex" });
    expect(codex).toMatchObject({ status: "needs-input", tmux: null, device: null, capabilities: [], placement: "no device can run this job" });
    expect(codex.progress).toBe("no device can run this job. the agent codex is not installed on the device primary");
    const refusedStart = await refusal(() => callMethod(socket, "worker.start", { ...params, id: "wrk-no", engine: "nope" }));
    expect(refusedStart).toEqual({ code: "invalid_params", message: "the engine nope has no launcher yet" });
    expect((await callMethod(socket, "worker.list", { bot: "bot-1" })).workers.map((worker) => worker.id).sort()).toEqual([
      "wrk-1",
      "wrk-codex",
      "wrk-home",
      "wrk-nope",
      "wrk-preset",
    ]);

    const cli = await run(
      ["worker", "start", "--id", "wrk-lost", "--bot", "bot-1", "--title", "Lost", "--kind", "local-agent", "--prompt", "Say hello", "--engine", "claude", "--folder", join(world.work, "missing")],
      { home: world.home, env: { MARU_HOME: world.dataDir } },
    );
    expect(cli.exitCode).toBe(1);
    expect(cli.stderr).toContain("does not exist");
    expect(await read(world, "wrk-lost")).toMatchObject({ status: "failed", capabilities: ["rerun"], tmux: null });
    const ok = await run(
      ["worker", "start", "--id", "wrk-cli", "--bot", "bot-1", "--title", "Cli", "--kind", "local-agent", "--prompt", "Say hello", "--engine", "claude-code", "--folder", world.work],
      { home: world.home, env: { MARU_HOME: world.dataDir } },
    );
    expect(ok).toEqual({ exitCode: 0, stdout: "started wrk-cli  pstack active 0.15.51 default\n", stderr: "" });
    expect((await read(world, "wrk-cli")).status).toBe("running");
  }, 60_000);
});

describe("Worker folders and worktrees", () => {
  it("dispatches independent Workers in separate worktrees and releases dependents only after success", async () => {
    const world = await bootTmuxWorld();
    gitRepo(world);
    const socket = world.daemon.socketPath;
    const params = {
      ...BARE, folder: world.work, id: "batch-a", title: "A",
      batch: { slots: 2, tasks: [
        { title: "B", prompt: "implement B", after: [] },
        { title: "C", prompt: "use A", after: [0] },
      ] },
    };
    const list = async () => (await callMethod(socket, "worker.list", { bot: "bot-1" })).workers;
    await callMethod(socket, "worker.start", params);
    await callMethod(socket, "worker.start", params);
    const before = await until(list, (rows) => rows.filter((w) => w.status === "running").length === 2, "two running Workers");
    expect(before).toHaveLength(3);
    const a = before.find((w) => w.title === "A");
    const b = before.find((w) => w.title === "B");
    if (!a?.folder || !b?.folder) throw new Error("missing Worker folders");
    expect(a.tmux).toBeTruthy();
    expect(b.tmux).toBeTruthy();
    expect(branchAt(world, a.folder)).not.toBe(branchAt(world, b.folder));
    expect(before.find((w) => w.title === "C")?.status).toBe("queued");
    await expect(callMethod(socket, "worker.finish", { id: a.id, key: "guess", status: "done" })).rejects.toThrow("observed run");
    await type(world, a, "finish");
    const after = await until(list, (rows) => rows.some((w) => w.title === "C" && w.status === "running"), "dependent Worker");
    expect(after.find((w) => w.id === b.id)?.status).toBe("running");
    expect(after.find((w) => w.id === a.id)?.status).toBe("done");
  }, 60_000);

  it("queues a second Worker at capacity and never launches it after cancellation", async () => {
    const world = await bootTmuxWorld();
    gitRepo(world);
    const socket = world.daemon.socketPath;
    const params = {
      ...BARE, folder: world.work, id: "serial",
      batch: { slots: 1, tasks: [{ title: "later", prompt: "later", after: [] }] },
    };
    const first = await callMethod(socket, "worker.start", params);
    const { workers } = await callMethod(socket, "worker.list", { bot: "bot-1" });
    const other = workers.find((w) => w.id !== first.id);
    if (!other) throw new Error("missing queued Worker");
    expect(other).toMatchObject({ status: "queued", progress: "Waiting for a Worker slot", tmux: null });
    await callMethod(socket, "worker.stop", { id: other.id, key: "stop-queued" });
    expect(await read(world, other.id)).toMatchObject({ status: "cancelled", tmux: null });
  }, 60_000);

  it("refuses a second Worker in the folder a running Worker already uses on the same device", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const params = { ...BARE, folder: world.work };
    const first = await callMethod(socket, "worker.start", { ...params, id: "wrk-a" });
    expect(first).toMatchObject({ status: "running", folder: world.work });
    expect(await refusal(() => callMethod(socket, "worker.start", { ...params, id: "wrk-b" }))).toEqual({
      code: "conflict",
      message: `a Worker wrk-a is already running in ${world.work} on the device primary. Start with worktree to use its own git worktree, or choose another folder.`,
    });
    await expect(read(world, "wrk-b")).rejects.toThrow("no worker wrk-b");
    const other = join(world.work, "other");
    mkdirSync(other);
    const second = await callMethod(socket, "worker.start", { ...params, id: "wrk-c", folder: other });
    expect(second).toMatchObject({ status: "running", folder: other });
  }, 60_000);

  it("starts the second Worker in its own git worktree with the worktree option", async () => {
    const world = await bootTmuxWorld();
    gitRepo(world);
    const params = { ...BARE, folder: world.work };
    const first = await callMethod(world.daemon.socketPath, "worker.start", { ...params, id: "wrk-a" });
    expect(first).toMatchObject({ status: "running", folder: world.work });
    const cli = await run(
      [
        "worker",
        "start",
        "--id",
        "wrk-b",
        "--bot",
        "bot-1",
        "--title",
        "Worktree",
        "--kind",
        "local-agent",
        "--prompt",
        "Say hello",
        "--engine",
        "claude",
        "--folder",
        world.work,
        "--worktree",
      ],
      { home: world.home, env: { MARU_HOME: world.dataDir } },
    );
    expect(cli).toEqual({ exitCode: 0, stdout: "started wrk-b  pstack active 0.15.51 default\n", stderr: "" });
    const worktree = join(dirname(world.work), "wt", "wrk-b");
    expect(await read(world, "wrk-b")).toMatchObject({ status: "running", folder: worktree, device: world.primary });
    expect(existsSync(join(worktree, "readme.txt"))).toBe(true);
    expect(branchAt(world, worktree)).toBe("worker/wrk-b");
    expect(branchAt(world, world.work)).toBe("main");
    expect((await read(world, "wrk-a")).folder).toBe(world.work);
  }, 60_000);

  it("refuses worktree in a folder that is not a git repository", async () => {
    const world = await bootTmuxWorld();
    expect(await refusal(() => callMethod(world.daemon.socketPath, "worker.start", { ...BARE, id: "wrk-wt", folder: world.work, worktree: true }))).toEqual({
      code: "invalid_params",
      message: `the folder ${world.work} is not a git repository`,
    });
    await expect(read(world, "wrk-wt")).rejects.toThrow("no worker wrk-wt");
  }, 60_000);

  it("makes a per-Worker worktree the default in a git folder when the setting is on", async () => {
    const world = await bootTmuxWorld();
    gitRepo(world);
    const now = world.services.now().toISOString();
    updateSettings(world.services.db, { key: "k-worktree", worktree: true }, now);
    const params = { ...BARE, folder: world.work };
    const first = await callMethod(world.daemon.socketPath, "worker.start", { ...params, id: "wrk-a" });
    const second = await callMethod(world.daemon.socketPath, "worker.start", { ...params, id: "wrk-b" });
    expect(first).toMatchObject({ status: "running", folder: join(dirname(world.work), "wt", "wrk-a") });
    expect(second).toMatchObject({ status: "running", folder: join(dirname(world.work), "wt", "wrk-b") });
    const plain = join(dirname(world.work), "plain");
    mkdirSync(plain);
    const fallback = await callMethod(world.daemon.socketPath, "worker.start", { ...params, id: "wrk-plain", folder: plain });
    expect(fallback).toMatchObject({ status: "running", folder: plain });
    const explicitOff = await callMethod(world.daemon.socketPath, "worker.start", { ...params, id: "wrk-off", worktree: false });
    expect(explicitOff).toMatchObject({ status: "running", folder: world.work });
  }, 60_000);
});

describe("automatic placement from real data", () => {
  it("feeds each device's name, state, agent and capacity into the placement", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    addSshDevice(world.services.db, "dev-box", "Box");
    const online = await inputOf(world, { local: LOCAL, folder: true, probe: onlineProbe(BIG_MEMORY) }, "claude");
    expect(online.devices.find((device) => device.id === "dev-box")).toEqual({
      id: "dev-box",
      primary: false,
      problem: null,
      freeMemory: BIG_MEMORY,
      name: "Box",
      online: true,
      engineProblem: null,
      loadPerCore: 0.125,
      activeWorkers: 0,
      workerLimit: 4,
    });
    expect(online.devices.find((device) => device.id === world.primary)).toMatchObject({
      primary: true,
      online: true,
      workspace: true,
      freeMemory: LOCAL.freeMemory,
      loadPerCore: 0.25,
    });
    expect(online.memoryFloor).toBe(2 * GIB);
    expect((await inputOf(world, { local: LOCAL, folder: true, probe: onlineProbe(BIG_MEMORY) }, "nope")).memoryFloor).toBeNull();
  }, 60_000);

  it("marks a device without a report offline and hides its memory", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    addSshDevice(world.services.db, "dev-box", "Box");
    const input = await inputOf(world, { local: LOCAL, folder: false, probe: onlineProbe(null) }, "claude");
    expect(input.devices.find((device) => device.id === "dev-box")).toMatchObject({ online: false, freeMemory: null });
    expect(input.devices.find((device) => device.id === world.primary)).toMatchObject({ workspace: false, online: true });
  }, 60_000);

  it("runs on the device with the most free memory and says so", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    addSshDevice(world.services.db, "dev-box", "Box");
    const roomier = placeHost(world, { local: { ...LOCAL, freeMemory: BIG_MEMORY * 2 }, folder: false, probe: onlineProbe(BIG_MEMORY) });
    const worker = await startWorkerNow(roomier, { kind: "local" }, { ...BARE, id: "wrk-memory", folder: world.work });
    expect(worker).toMatchObject({ status: "running", device: world.primary, placement: "most free memory" });
    const remote = await inputOf(world, { local: { ...LOCAL, freeMemory: SMALL_MEMORY }, folder: false, probe: onlineProbe(BIG_MEMORY) }, "claude");
    expect(placeWorker(remote)).toEqual({ placed: true, device: "dev-box", reason: "most free memory" });
  }, 60_000);

  it("skips an offline device that reported more memory", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    addSshDevice(world.services.db, "dev-box", "Box");
    world.services.db
      .prepare("UPDATE devices SET capacity = ? WHERE id = 'dev-box'")
      .run(JSON.stringify({ state: "offline", cores: 8, load: 1, totalMemory: BIG_MEMORY, freeMemory: BIG_MEMORY, workers: 0, reportedAt: PAIRED_AT }));
    const host = placeHost(world, { local: { ...LOCAL, freeMemory: SMALL_MEMORY }, folder: false, probe: onlineProbe(null) });
    const input = await placeInputOf(host, "bot-1", world.work, null, null, "claude");
    expect(input.devices.find((device) => device.id === "dev-box")).toMatchObject({ online: false, freeMemory: null });
    expect(placeWorker(input)).toEqual({ placed: true, device: world.primary, reason: "most free memory" });
  }, 60_000);

  it("skips a device below the engine's memory floor", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    addSshDevice(world.services.db, "dev-box", "Box");
    expect(ENGINE_MEMORY_FLOOR["claude"]).toBe(2 * GIB);
    const input = await inputOf(world, { local: LOCAL, folder: false, probe: onlineProbe(GIB) }, "claude");
    expect(placeWorker(input)).toEqual({ placed: true, device: world.primary, reason: "most free memory" });
  }, 60_000);

  it("skips a device whose agent is not connected", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    await callMethod(world.daemon.socketPath, "agent.disconnect", { device: world.primary, name: "claude", key: "k-off" });
    const host = placeHost(world, { local: LOCAL, folder: false, probe: onlineProbe(null) });
    const worker = await startWorkerNow(host, { kind: "local" }, { ...BARE, id: "wrk-agent-off", folder: world.work });
    expect(worker).toMatchObject({
      status: "needs-input",
      device: null,
      tmux: null,
      placement: "no device can run this job",
      progress: "no device can run this job. the agent claude is not connected on the device primary",
    });
  }, 60_000);

  it("places on a joined device once it reports a signed-in agent, and skips it when disconnected or signed out", async () => {
    const world = await bootTmuxWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    addJoinedDevice(world.services.db, "dev-joined", "Joined");
    applyReport(
      world.services.db,
      "dev-joined",
      { cores: 8, load: 1, totalMemory: BIG_MEMORY * 2, freeMemory: BIG_MEMORY * 2, workers: 0 },
      world.services.now(),
    );
    const at = world.services.now().toISOString();
    applyAgentReport(world.services.db, "dev-joined", [{ name: "claude", version: "2.0.0", signedIn: true }], at);
    const ready = await inputOf(world, { local: { ...LOCAL, freeMemory: SMALL_MEMORY }, folder: false, probe: onlineProbe(null) }, "claude");
    expect(ready.devices.find((device) => device.id === "dev-joined")).toMatchObject({
      online: true,
      freeMemory: BIG_MEMORY * 2,
      engineProblem: null,
    });
    expect(placeWorker(ready)).toEqual({ placed: true, device: "dev-joined", reason: "most free memory" });

    applyAgentReport(world.services.db, "dev-joined", [{ name: "claude", version: "2.0.0", signedIn: false }], at);
    const signedOut = await inputOf(world, { local: { ...LOCAL, freeMemory: SMALL_MEMORY }, folder: false, probe: onlineProbe(null) }, "claude");
    expect(signedOut.devices.find((device) => device.id === "dev-joined")).toMatchObject({
      online: true,
      freeMemory: BIG_MEMORY * 2,
      engineProblem: "the agent claude is not signed in on the device Joined",
    });
    expect(placeWorker(signedOut)).toEqual({ placed: true, device: world.primary, reason: "most free memory" });

    applyAgentReport(world.services.db, "dev-joined", [{ name: "claude", version: "2.0.0", signedIn: true }], at);
    disconnectAgent(world.services.db, { device: "dev-joined", name: "claude", key: "k-off" }, at);
    const disconnected = await inputOf(world, { local: { ...LOCAL, freeMemory: SMALL_MEMORY }, folder: false, probe: onlineProbe(null) }, "claude");
    expect(disconnected.devices.find((device) => device.id === "dev-joined")).toMatchObject({
      online: true,
      freeMemory: BIG_MEMORY * 2,
      engineProblem: "the agent claude is not connected on the device Joined",
    });
    expect(placeWorker(disconnected)).toEqual({ placed: true, device: world.primary, reason: "most free memory" });
  }, 60_000);

  it("refuses a job pinned to an offline device with the reason and the choices, and creates no Worker", async () => {
    const world = await bootTmuxWorld();
    addSshDevice(world.services.db, "dev-box", "Box");
    const host = placeHost(world, { local: LOCAL, folder: false, probe: onlineProbe(null) });
    const params = { ...BARE, id: "wrk-pinned-off", folder: world.work, device: "dev-box" } as const;
    expect(await refusal(() => startWorkerNow(host, { kind: "local" }, params))).toEqual({
      code: "conflict",
      message: "pinned for this job, but the device Box is offline. the device Box is offline; choose another device",
    });
    await expect(read(world, "wrk-pinned-off")).rejects.toThrow("no worker wrk-pinned-off");
  }, 60_000);

  it("leaves an ACP job pinned to an offline joined device as needs-input", async () => {
    const world = await bootTmuxWorld();
    addJoinedDevice(world.services.db, "dev-joined", "Joined");
    const report = { cores: 8, load: 1, totalMemory: BIG_MEMORY, freeMemory: BIG_MEMORY, workers: 0 };
    const now = world.services.now();
    applyReport(world.services.db, "dev-joined", report, now);
    applyAgentReport(world.services.db, "dev-joined", [{ name: "antigravity", version: "1.0.0", signedIn: null }], now.toISOString());
    connectAgent(world.services.db, { device: "dev-joined", name: "antigravity", key: "k-connect" }, now.toISOString());
    const host = placeHost(world, { local: LOCAL, folder: false, probe: onlineProbe(null) });
    const params = { ...BARE, id: "wrk-acp-joined", engine: "antigravity", folder: world.work, device: "dev-joined" } as const;
    const worker = await startWorkerNow(host, { kind: "local" }, params);
    expect(worker).toMatchObject({ status: "needs-input", device: "dev-joined", progress: "the device Joined is offline" });
  }, 60_000);

  it("prefers the primary when the workspace is already there", async () => {
    const world = await bootTmuxWorld();
    addSshDevice(world.services.db, "dev-box", "Box");
    const host = placeHost(world, { local: LOCAL, folder: true, probe: onlineProbe(BIG_MEMORY) });
    const worker = await startWorkerNow(host, { kind: "local" }, { ...BARE, id: "wrk-here", folder: world.work });
    expect(worker).toMatchObject({ status: "running", device: world.primary, placement: "the workspace is already there" });
  }, 60_000);
});

describe("controls and the watcher", () => {
  it("fails a Claude Worker that stops on an API error and tells only its owner bot which one", async () => {
    const world = await bootTmuxWorld();
    const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
    writeFileSync(join(bin, "claude"), API_ERROR_SCRIPT, { mode: 0o755 });
    await record(world, "wrk-api", "claude");
    await launchWorker(world.services, "wrk-api", { device: world.primary, folder: world.work });
    const failed = await until(() => checkWorker(world.services, "wrk-api"), (worker) => worker?.status !== "running", "the API error");
    expect(failed).toMatchObject({
      status: "failed",
      progress: "API Error: Can't reach the API server (EAI_AGAIN)",
      capabilities: ["rerun"],
      seen: false,
    });
    expect(workerWakes(world)).toEqual(["Worker wrk-api failed. Hello API Error: Can't reach the API server (EAI_AGAIN)"]);
    expect(await checkWorker(world.services, "wrk-api")).toEqual(failed);
  }, 60_000);

  it("sends the person no notice for a stale Worker", async () => {
    const world = await bootTmuxWorld();
    await record(world, "wrk-quiet", "claude");
    await callMethod(world.daemon.socketPath, "worker.update", { id: "wrk-quiet", key: "stale-1", status: "stale" });
    const notices = world.services.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'worker-notice'").get()?.["n"];
    expect(notices).toBe(0);
  }, 60_000);

  it("answers Claude Code's trust question for the Worker's folder and keeps it running", async () => {
    const world = await bootTmuxWorld();
    const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
    writeFileSync(join(bin, "claude"), TRUST_SCRIPT, { mode: 0o755 });
    await record(world, "wrk-trust", "claude");
    await launchWorker(world.services, "wrk-trust", { device: world.primary, folder: world.work });
    const log = join(world.work, "trust.log");
    const answer = await until(
      async () => {
        await checkWorker(world.services, "wrk-trust");
        return existsSync(log) ? readFileSync(log, "utf8") : "";
      },
      (text) => text !== "",
      "the trust answer",
    );
    expect(answer).toContain("[B");
    expect(await checkWorker(world.services, "wrk-trust")).toMatchObject({ status: "running", progress: null });
  }, 60_000);

  it("accepts Claude Code's Bypass Permissions warning for a full-access Worker and keeps it running", async () => {
    const world = await bootTmuxWorld();
    const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
    writeFileSync(join(bin, "claude"), BYPASS_SCRIPT, { mode: 0o755 });
    await record(world, "wrk-bypass", "claude");
    await launchWorker(world.services, "wrk-bypass", { device: world.primary, folder: world.work });
    const log = join(world.work, "bypass.log");
    const answer = await until(
      async () => {
        await checkWorker(world.services, "wrk-bypass");
        return existsSync(log) ? readFileSync(log, "utf8") : "";
      },
      (text) => text !== "",
      "the bypass answer",
    );
    expect(answer).toContain("[B");
    expect(await checkWorker(world.services, "wrk-bypass")).toMatchObject({ status: "running", progress: null });
  }, 60_000);

  it("places a start by its pins and never moves a pin that cannot run the job", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const db = world.services.db;
    const at = "2026-01-02T03:04:05.000Z";
    db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-laptop', 'Laptop', 'client', ?)").run(at);
    db.prepare(
      "INSERT INTO devices (id, name, kind, ssh_alias, paired_at, revoked_at) VALUES ('dev-old', 'Old', 'ssh', 'old-host', ?, ?)",
    ).run(at, at);
    const bare = { title: "Hello", kind: "local-agent", prompt: "Say hello", bot: "bot-1", engine: "claude" } as const;

    const free = await callMethod(socket, "worker.start", { ...bare, id: "wrk-free", folder: world.work });
    expect(free).toMatchObject({ status: "running", device: world.primary, placement: "most free memory" });
    await callMethod(socket, "worker.finish", { id: "wrk-free", key: "k-finish-free", status: "done" });

    const job = await callMethod(socket, "worker.start", { ...bare, id: "wrk-job", folder: world.work, device: world.primary });
    expect(job).toMatchObject({ status: "running", device: world.primary, placement: "pinned for this job" });
    await callMethod(socket, "worker.finish", { id: "wrk-job", key: "k-finish-job", status: "done" });

    const revoked = await refusal(() => callMethod(socket, "worker.start", { ...bare, id: "wrk-revoked", folder: world.work, device: "dev-old" }));
    expect(revoked).toEqual({
      code: "conflict",
      message:
        "pinned for this job, but the device Old is revoked. the device Laptop cannot run Workers; the device Old is revoked; choose another device",
    });
    const cli = await run(
      ["worker", "start", "--id", "wrk-cli-old", "--bot", "bot-1", "--title", "Old", "--kind", "local-agent", "--prompt", "Say hello", "--engine", "claude", "--device", "dev-old"],
      { home: world.home, env: { MARU_HOME: world.dataDir } },
    );
    expect(cli).toMatchObject({ exitCode: 1, stdout: "" });
    expect(cli.stderr).toContain("classify: pinned for this job, but the device Old is revoked");

    await callMethod(socket, "pin.set", { scope: "bot", target: "bot-1", device: world.primary, key: "k-pin-bot" });
    await callMethod(socket, "pin.set", { scope: "workspace", target: world.work, device: "dev-laptop", key: "k-pin-work" });
    const before = tmuxWindows(world.runEnv);
    const pinned = await callMethod(socket, "worker.start", { ...bare, id: "wrk-pinned", folder: join(world.work, "inner") });
    expect(pinned).toMatchObject({
      status: "needs-input",
      device: "dev-laptop",
      tmux: null,
      placement: "pinned to the workspace, but the device Laptop cannot run Workers",
    });
    expect(tmuxWindows(world.runEnv)).toEqual(before);
    expect(await read(world, "wrk-pinned")).toMatchObject({ status: "needs-input", device: "dev-laptop" });
    await callMethod(socket, "worker.stop", { id: "wrk-pinned", key: "k-stop-pinned" });
    expect(await read(world, "wrk-pinned")).toMatchObject({ status: "cancelled", device: "dev-laptop", capabilities: [] });
    const waiting = await callMethod(socket, "worker.start", { ...bare, id: "wrk-waiting", folder: world.work });
    expect(waiting).toMatchObject({ status: "needs-input", tmux: null, capabilities: [] });
    expect(await callMethod(socket, "worker.dismiss", { id: "wrk-waiting", key: "k-dismiss-waiting" })).toMatchObject({
      status: "cancelled",
      seen: true,
    });

    await callMethod(socket, "pin.clear", { scope: "workspace", target: world.work, key: "k-pin-clear" });
    const bot = await callMethod(socket, "worker.start", { ...bare, id: "wrk-bot", folder: world.work });
    expect(bot).toMatchObject({ status: "running", device: world.primary, placement: "pinned to the bot" });

    const unknown = await refusal(() => callMethod(socket, "worker.start", { ...bare, id: "wrk-unknown", device: "dev-none" }));
    expect(unknown).toEqual({ code: "not_found", message: "no device dev-none" });
    const tracked = await refusal(() =>
      callMethod(socket, "worker.start", { ...bare, id: "wrk-tracked", engine: "codex", status: "running", device: world.primary }),
    );
    expect(tracked.code).toBe("invalid_params");
  });

  it("reads an ssh device's runs once per tick and checks a finished Worker less often", async () => {
    const world = await bootTmuxWorld(["claude"], 100);
    const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
    const log = join(world.work, "ssh.log");
    const live = "20260101-0000-live";
    const ended = "20260101-0001-ended";
    const listing = ["maru-runs 1", `W\tmaru-runs\t${live}\t0`, `W\tmaru-runs\t${ended}\t0`]
      .concat([live, ended].flatMap((id) => [`R\t${id}`, `F\tstarted_at\t${Buffer.from("2026-01-01T00:00:00Z").toString("base64")}`]))
      .concat(["T\tresult.md\t1767225600", `F\tresult.md\t${Buffer.from("summary").toString("base64")}`])
      .join("\n");
    writeFileSync(join(bin, "ssh"), `#!/bin/sh
for last in "$@"; do :; done
input=$(cat)
case "$input" in
  "set -u"*) echo list >> ${log}; printf '%s\\n' '${listing}' ;;
  *${live}*exit_code*) echo probe-live >> ${log} ;;
  *${ended}*exit_code*) echo probe-ended >> ${log} ;;
  *) echo "other $last" >> ${log} ;;
esac
exit 0
`, { mode: 0o755 });
    const db = world.services.db;
    db.prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES ('dev-ssh', 'Box', 'ssh', 'test-box', ?)").run(PAIRED_AT);
    for (const [id, run, status] of [["wrk-live", live, "running"], ["wrk-ended", ended, "done"]] as const) {
      await record(world, id, "codex");
      db.prepare(
        "UPDATE workers SET status = ?, device_id = 'dev-ssh', folder = '/srv/work', tmux_target = ?, capabilities = ? WHERE id = ?",
      ).run(status, `maru-runs:${run}`, JSON.stringify(LIVE), id);
    }
    const calls = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : []);

    await until(calls, (lines) => lines.filter((line) => line === "probe-live").length >= 10, "ten checks of the running Worker");

    const seen = calls();
    expect(seen.filter((line) => line === "probe-ended")).toHaveLength(1);
    expect(seen.filter((line) => line === "list").length).toBeLessThanOrEqual(seen.filter((line) => line === "probe-live").length + 1);
  }, 60_000);

  it("steers at once, reopens on a follow-up, stops, and reruns under the same owner", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const recorded = await record(world, "wrk-1", "claude");
    const launched = await launchWorker(world.services, "wrk-1", { device: world.primary, folder: world.work });
    await ready(world, launched);
    const input = (): string[] => (existsSync(join(world.work, "input.log")) ? readFileSync(join(world.work, "input.log"), "utf8").split("\n").filter((line) => line !== "") : []);

    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s1", text: "note; -l two;" });
    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s1", text: "note; -l two;" });
    await until(input, (lines) => lines.length > 0, "the first steer");
    expect(input()).toEqual(["note; -l two;"]);
    expect(await inbox(world, "wrk-1")).toEqual([]);

    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s2", text: "finish" });
    const turnEnded = await until(() => read(world, "wrk-1"), (worker) => worker.status === "done", "the watcher to see the turn end");
    expect(turnEnded).toMatchObject({ seen: false, capabilities: LIVE, tmux: launched.tmux });

    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s3", text: "more" });
    expect(await read(world, "wrk-1")).toMatchObject({ status: "running", seen: true });
    await until(input, (lines) => lines.includes("more"), "the follow-up");
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await read(world, "wrk-1")).status).toBe("running");
    }
    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s4", text: "finish" });
    await until(() => read(world, "wrk-1"), (worker) => worker.status === "done", "the second turn end");

    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s5", text: "again" });
    expect((await read(world, "wrk-1")).status).toBe("running");
    expect((await callMethod(socket, "worker.rerun", { id: "wrk-1", key: "k-r0" })).tmux).toBe(launched.tmux);

    await callMethod(socket, "worker.stop", { id: "wrk-1", key: "k-stop" });
    expect((await read(world, "wrk-1")).stopRequested).toBe(true);
    const cancelled = await until(() => read(world, "wrk-1"), (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled).toMatchObject({ capabilities: ["rerun"], stopRequested: true, tmux: launched.tmux });
    await until(() => tmuxWindows(world.runEnv), (windows) => windows.length === 0, "the window to close");
    expect(await inbox(world, "wrk-1")).toEqual([]);
    expect(await refusal(() => callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s6", text: "late" }))).toEqual({
      code: "forbidden",
      message: "this worker cannot steer",
    });

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-1", key: "k-r1" });
    expect(rerun).toMatchObject({
      id: "wrk-1",
      bot: recorded.bot,
      conversation: recorded.conversation,
      status: "running",
      stopRequested: false,
      seen: true,
      capabilities: LIVE,
      device: world.primary,
      folder: world.work,
    });
    expect(rerun.tmux).not.toBe(launched.tmux);
    expect(tmuxWindows(world.runEnv)).toEqual([rerun.tmux]);
    expect((await callMethod(socket, "worker.rerun", { id: "wrk-1", key: "k-r1" })).tmux).toBe(rerun.tmux);
    expect(tmuxWindows(world.runEnv)).toEqual([rerun.tmux]);

    await ready(world, rerun);
    await callMethod(socket, "worker.steer", { id: "wrk-1", key: "k-s7", text: "quit" });
    const done = await until(() => read(world, "wrk-1"), (worker) => worker.status !== "running", "the rerun to exit");
    expect(done).toMatchObject({ status: "done", bot: "bot-1", capabilities: ["rerun"] });
    expect(input()).toEqual(["note; -l two;", "finish", "more", "finish", "again", "quit"]);
  }, 60_000);

  it("escapes a trailing semicolon for tmux", () => {
    expect(tmuxLiteral("plain")).toBe("plain");
    expect(tmuxLiteral("a; b")).toBe("a; b");
    expect(tmuxLiteral("done;")).toBe("done\\;");
  });
});

async function read(world: TmuxWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

async function inbox(world: TmuxWorld, id: string): Promise<readonly unknown[]> {
  return (await callMethod(world.daemon.socketPath, "worker.inbox", { id })).requests;
}

async function ready(world: TmuxWorld, worker: Worker): Promise<void> {
  if (worker.tmux === null) throw new Error("no tmux target");
  const dir = join(world.dataDir, "runs", worker.tmux.slice(worker.tmux.lastIndexOf(":") + 1));
  await until(() => (existsSync(join(dir, "tty.log")) ? readFileSync(join(dir, "tty.log"), "utf8") : ""), (log) => log.includes("ready"), "the agent to be ready");
}

const API_ERROR_SCRIPT = `#!/bin/sh
printf '%s\\n\\n' "⏺ API Error: Can't reach the API server (EAI_AGAIN)"
printf '╭──────────────────╮\\n│ ❯                │\\n╰──────────────────╯\\n'
while IFS= read -r line; do :; done
`;

const TRUST_SCRIPT = `#!/bin/sh
printf ' Quick safety check: Is this a project you created or one you trust?\\n ❯ No, exit\\n   Yes, I trust this folder\\n Enter to confirm\\n'
IFS= read -r answer
printf '%s\\n' "$answer" > trust.log
printf '\\033[2J\\033[Hready\\n'
while IFS= read -r line; do :; done
`;

const BYPASS_SCRIPT = `#!/bin/sh
case " $* " in *" --version "*) echo 1.0.0; exit 0 ;; *" auth status "*) exit 0 ;; *" --dangerously-skip-permissions "*) ;; *) exit 3 ;; esac
printf ' WARNING: Claude Code running in Bypass Permissions mode\\n ❯ 1. No, exit\\n   2. Yes, I accept\\n Enter to confirm\\n'
IFS= read -r answer
printf '%s\\n' "$answer" > bypass.log
printf '\\033[2J\\033[Hready\\n'
while IFS= read -r line; do :; done
`;

function gitRepo(world: TmuxWorld): void {
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: world.work, env: world.runEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("-c", "init.defaultBranch=main", "init", "-q");
  writeFileSync(join(world.work, "readme.txt"), "hello\n");
  git("add", "readme.txt");
  git("-c", "user.email=test@example.com", "-c", "user.name=Test Person", "commit", "-qm", "init");
}

function branchAt(world: TmuxWorld, folder: string): string {
  return execFileSync("git", ["-C", folder, "rev-parse", "--abbrev-ref", "HEAD"], {
    env: world.runEnv,
    encoding: "utf8",
  }).trim();
}

async function record(world: TmuxWorld, id: string, engine: string, model?: string): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Hello",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine,
    status: "queued",
    ...(model === undefined ? {} : { model }),
  });
}

async function type(world: TmuxWorld, worker: Worker, line: string): Promise<void> {
  await ready(world, worker);
  if (worker.tmux === null) throw new Error("no tmux target");
  const [session = "", window = ""] = worker.tmux.split(":");
  const socket = session.startsWith("maru-w-") ? ["-L", session] : [];
  execFileSync("tmux", ["-u", ...socket, "send-keys", "-t", `=${session}:=${window}`, "-l", line], { env: world.runEnv, timeout: 5_000 });
  execFileSync("tmux", ["-u", ...socket, "send-keys", "-t", `=${session}:=${window}`, "Enter"], { env: world.runEnv, timeout: 5_000 });
}
function refused(attempt: () => unknown): { code: string; message: string } {
  try {
    attempt();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

interface PlaceOptions {
  readonly local: LocalCapacity;
  readonly folder: boolean;
  readonly probe: CapacityProbe;
}

function placeHost(world: TmuxWorld, options: PlaceOptions): WorkerHost {
  return {
    ...world.services,
    folderExists: () => options.folder,
    localCapacity: () => options.local,
    probeCapacity: options.probe,
  };
}

async function inputOf(world: TmuxWorld, options: PlaceOptions, engine: string): Promise<PlaceInput> {
  const host = placeHost(world, options);
  await refreshSshCapacity(host.db, host.now, options.probe);
  return placeInputOf(host, "bot-1", world.work, null, null, engine);
}

function onlineProbe(freeMemory: number | null): CapacityProbe {
  return () => Promise.resolve(freeMemory === null ? null : { cores: 8, load: 1, totalMemory: BIG_MEMORY, freeMemory });
}

function addSshDevice(db: DatabaseSync, id: string, name: string): void {
  db.prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES (?, ?, 'ssh', ?, ?)").run(id, name, "test-box", PAIRED_AT);
}

function addJoinedDevice(db: DatabaseSync, id: string, name: string): void {
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'joined', ?)").run(id, name, PAIRED_AT);
}

async function refusal(attempt: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await attempt();
  } catch (error) {
    if (error instanceof MethodError || error instanceof DaemonError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

function workerWakes(world: TmuxWorld): string[] {
  return world.services.db
    .prepare("SELECT prompt FROM turns WHERE trigger = 'worker' ORDER BY rowid")
    .all()
    .map((row) => String(row["prompt"]));
}
