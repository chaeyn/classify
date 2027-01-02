import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { writeMemoryText } from "../bots/files.js";
import { callMethod } from "../cli/client.js";
import { teamMemoryFolder } from "../permissions/paths.js";
import { PSTACK_DISABLED_REASON, PSTACK_PRIMARY_ONLY_REASON, planPstackLaunch } from "./pstack.js";
import { dshHomePath, dshProfileDir } from "../engines/dsh.js";
import { provisionedPstackDshPath } from "../pstack/dsh.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";

const CAPTURE_SCRIPT = `#!/bin/sh
case " $* " in
  *" --version "*) printf '2.1.0 (Claude Code)\\n'; exit 0 ;;
  *" login "*) exit 0 ;;
esac
case "$1" in
  auth) exit 0 ;;
esac
case " $* " in
  *" -- "*) ;;
  *) cat > /dev/null; exit 0 ;;
esac
saw=0
prompt=""
: > "$HOME/args.log"
for arg in "$@"; do
  if [ "$saw" = 1 ]; then prompt=$arg; continue; fi
  if [ "$arg" = "--" ]; then saw=1; continue; fi
  printf '%s\\n' "$arg" >> "$HOME/args.log"
done
printf '#args-done\\n' >> "$HOME/args.log"
printf '%s' "$prompt" > "$HOME/prompt.txt"
dir=$(printf '%s\\n' "$prompt" | sed -n 's/^Classify run folder: //p')
printf 'ready\\n'
while IFS= read -r line; do
  case "$line" in
    finish) printf 'summary\\n' > "$dir/result.md"; : > "$dir/.done" ;;
    quit) exit 0 ;;
  esac
done
`;

afterEach(async () => {
  await closeTmuxWorlds();
});

function writeEngine(world: TmuxWorld, name: string): void {
  const bin = (world.runEnv.PATH ?? "").split(delimiter)[0] ?? "";
  writeFileSync(join(bin, name), CAPTURE_SCRIPT, { mode: 0o755 });
  chmodSync(join(bin, name), 0o755);
}

async function captured(world: TmuxWorld, run: () => Promise<Worker>): Promise<{ worker: Worker; args: string[]; prompt: string }> {
  const argsPath = join(world.home, "args.log");
  const promptPath = join(world.home, "prompt.txt");
  rmSync(argsPath, { force: true });
  rmSync(promptPath, { force: true });
  const worker = await run();
  const argsText = await until(
    () => (existsSync(argsPath) ? readFileSync(argsPath, "utf8") : ""),
    (text) => text.includes("#args-done\n"),
    "the fake CLI arguments",
  );
  const prompt = await until(
    () => (existsSync(promptPath) ? readFileSync(promptPath, "utf8") : ""),
    (text) => text.length > 0,
    "the fake CLI prompt",
  );
  return { worker, args: argsText.split("\n").filter((line) => line !== "" && line !== "#args-done"), prompt };
}

function hasPair(args: readonly string[], flag: string, value?: string): boolean {
  const index = args.indexOf(flag);
  if (index < 0) return false;
  return value === undefined ? index + 1 < args.length : args[index + 1] === value;
}

async function finish(world: TmuxWorld, id: string, key: string): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.finish", { id, key, status: "done" });
}

describe("pstack on launched Claude coding Workers", () => {
  it("loads the verified plugin, prepends the default entry before team rules, and keeps the stored prompt", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude");
    const socket = world.daemon.socketPath;
    const team = await callMethod(socket, "team.create", {
      id: "team-pstack",
      title: "Rules team",
      coordinator: "bot-1",
      members: ["bot-1", "bot-2"],
    });
    if (!writeMemoryText(teamMemoryFolder(world.dataDir, team.id), "facts.md", "- Commit once per step (as of 2026-01-02)\n")) {
      throw new Error("team rules not written");
    }
    const pluginDir = join(world.dataDir, "agents", "pstack", "0.15.51");
    const { worker, args, prompt } = await captured(world, () =>
      callMethod(socket, "worker.start", {
        id: "wrk-pstack",
        bot: "bot-1",
        conversation: team.id,
        title: "Fix",
        kind: "local-agent",
        prompt: "Ship the fix",
        engine: "claude",
        folder: world.work,
        model: "sonnet",
      }),
    );
    expect(worker.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    expect(worker.prompt.startsWith("# Team rules\n\n")).toBe(true);
    expect(worker.prompt.endsWith("Ship the fix")).toBe(true);
    expect(worker.prompt).not.toContain("/pstack:poteto-mode");
    expect(prompt.startsWith("/pstack:poteto-mode\n# Team rules\n\n")).toBe(true);
    expect(prompt.indexOf("/pstack:poteto-mode")).toBeLessThan(prompt.indexOf("# Team rules"));
    expect(prompt).toContain("Ship the fix");
    expect(prompt).toContain("classify web search");
    expect(hasPair(args, "--plugin-dir", pluginDir)).toBe(true);
    expect(hasPair(args, "--dangerously-skip-permissions")).toBe(true);
    expect(hasPair(args, "--model", "sonnet")).toBe(true);
  }, 60_000);

  it("leaves out team rules with withoutTeamRules while keeping the entry", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude");
    const socket = world.daemon.socketPath;
    const team = await callMethod(socket, "team.create", {
      id: "team-bare",
      title: "Rules team",
      coordinator: "bot-1",
      members: ["bot-1", "bot-2"],
    });
    if (!writeMemoryText(teamMemoryFolder(world.dataDir, team.id), "facts.md", "- Commit once per step (as of 2026-01-02)\n")) {
      throw new Error("team rules not written");
    }
    const { worker, prompt } = await captured(world, () =>
      callMethod(socket, "worker.start", {
        id: "wrk-bare",
        bot: "bot-1",
        conversation: team.id,
        title: "Bare",
        kind: "local-agent",
        prompt: "Ship the fix",
        engine: "claude",
        folder: world.work,
        withoutTeamRules: true,
      }),
    );
    expect(worker.prompt).toBe("Ship the fix");
    expect(prompt.startsWith("/pstack:poteto-mode\nShip the fix")).toBe(true);
    expect(prompt).not.toContain("# Team rules");
    expect(worker.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
  }, 60_000);

  it("preserves an explicit leading skill and still loads pstack", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude");
    const { worker, args, prompt } = await captured(world, () =>
      callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-explicit",
        bot: "bot-1",
        title: "Architect",
        kind: "local-agent",
        prompt: "/pstack:architect Ship the fix",
        engine: "claude",
        folder: world.work,
        withoutTeamRules: true,
      }),
    );
    expect(worker.pstack).toEqual({ state: "active", version: "0.15.51", entry: "explicit" });
    expect(worker.prompt).toBe("/pstack:architect Ship the fix");
    expect(prompt.startsWith("/pstack:architect Ship the fix")).toBe(true);
    expect(prompt).not.toContain("/pstack:poteto-mode");
    expect(hasPair(args, "--plugin-dir", join(world.dataDir, "agents", "pstack", "0.15.51"))).toBe(true);
  }, 60_000);

  it("skips loading and entry withoutPstack, persists the opt-out for reruns, and lets rerun override it", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude");
    const socket = world.daemon.socketPath;
    const pluginDir = join(world.dataDir, "agents", "pstack", "0.15.51");
    const started = await captured(world, () =>
      callMethod(socket, "worker.start", {
        id: "wrk-off",
        bot: "bot-1",
        title: "Off",
        kind: "local-agent",
        prompt: "Say hello",
        engine: "claude",
        folder: world.work,
        withoutPstack: true,
      }),
    );
    expect(started.worker.pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    expect(started.worker.prompt).toBe("Say hello");
    expect(started.prompt.startsWith("Say hello")).toBe(true);
    expect(started.prompt).not.toContain("/pstack:poteto-mode");
    expect(hasPair(started.args, "--plugin-dir")).toBe(false);

    await finish(world, "wrk-off", "done-1");
    const inherited = await captured(world, () => callMethod(socket, "worker.rerun", { id: "wrk-off", key: "k-rerun-1" }));
    expect(inherited.worker.pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    expect(inherited.prompt.startsWith("Say hello")).toBe(true);
    expect(hasPair(inherited.args, "--plugin-dir")).toBe(false);

    await finish(world, "wrk-off", "done-2");
    const enabled = await captured(world, () =>
      callMethod(socket, "worker.rerun", { id: "wrk-off", key: "k-rerun-2", withoutPstack: false }),
    );
    expect(enabled.worker.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    expect(enabled.worker.prompt).toBe("Say hello");
    expect(enabled.prompt.startsWith("/pstack:poteto-mode\nSay hello")).toBe(true);
    expect(hasPair(enabled.args, "--plugin-dir", pluginDir)).toBe(true);

    await finish(world, "wrk-off", "done-3");
    const disabled = await captured(world, () =>
      callMethod(socket, "worker.rerun", { id: "wrk-off", key: "k-rerun-3", withoutPstack: true }),
    );
    expect(disabled.worker.pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    expect(disabled.worker.prompt).toBe("Say hello");
    expect(disabled.prompt.startsWith("Say hello")).toBe(true);
    expect(hasPair(disabled.args, "--plugin-dir")).toBe(false);
  }, 60_000);

  it("reports missing with a reason and injects nothing when the provisioned tree is invalid", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude");
    const target = join(world.dataDir, "agents", "pstack", "0.15.51");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "plugin.json"), '{"name":"pstack","version":"0.15.50","license":"MIT"}');
    const { worker, args, prompt } = await captured(world, () =>
      callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-missing",
        bot: "bot-1",
        title: "Missing",
        kind: "local-agent",
        prompt: "Say hello",
        engine: "claude",
        folder: world.work,
      }),
    );
    expect(worker.pstack).toMatchObject({ state: "missing" });
    expect(worker.pstack?.reason ?? "").toContain("provisioned pstack 0.15.51 tree is not valid");
    expect(prompt.startsWith("Say hello")).toBe(true);
    expect(prompt).not.toContain("/pstack:poteto-mode");
    expect(hasPair(args, "--plugin-dir")).toBe(false);

    await finish(world, "wrk-missing", "done-missing");
    rmSync(target, { recursive: true, force: true });
    const repaired = await captured(world, () => callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-missing", key: "k-rerun-missing" }));
    expect(repaired.worker.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    expect(repaired.prompt.startsWith("/pstack:poteto-mode\nSay hello")).toBe(true);
    expect(hasPair(repaired.args, "--plugin-dir", join(world.dataDir, "agents", "pstack", "0.15.51"))).toBe(true);
  }, 60_000);

  it("does not report active when the CLI launch fails before loading the plugin", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude");
    const socket = world.daemon.socketPath;
    const record = await callMethod(socket, "worker.start", {
      id: "wrk-failed",
      bot: "bot-1",
      title: "Failed",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "claude",
      status: "queued",
    });
    const failed = await launchWorker(world.services, record.id, { device: world.primary, folder: join(world.work, "missing") });
    expect(failed.status).toBe("failed");
    expect(failed.pstack).toMatchObject({ state: "missing" });
    expect(failed.pstack?.reason ?? "").toContain("did not start");
  }, 60_000);

  it("reports unsupported for Codex and loads no plugin or entry", async () => {
    const world = await bootTmuxWorld(["claude", "codex"]);
    writeEngine(world, "codex");
    const { worker, args, prompt } = await captured(world, () =>
      callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-codex",
        bot: "bot-1",
        title: "Codex",
        kind: "local-agent",
        prompt: "Say hello",
        engine: "codex",
        folder: world.work,
      }),
    );
    expect(worker.pstack).toMatchObject({ state: "unsupported" });
    expect(worker.pstack?.reason ?? "").toContain("codex");
    expect(prompt.startsWith("Say hello")).toBe(true);
    expect(prompt).not.toContain("/pstack:poteto-mode");
    expect(hasPair(args, "--plugin-dir")).toBe(false);
  }, 60_000);

  it("omits pstack for command and non-launched Worker kinds", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const command = await callMethod(socket, "worker.start", {
      id: "wrk-command",
      bot: "bot-1",
      title: "Command",
      kind: "command",
      command: "true",
      status: "queued",
    });
    expect(command.pstack).toBeUndefined();
    expect(command.prompt).toBe("Run command: true");
    const cloud = await callMethod(socket, "worker.start", {
      id: "wrk-cloud",
      bot: "bot-1",
      title: "Cloud",
      kind: "cloud-agent",
      prompt: "Review the change",
      status: "queued",
    });
    expect(cloud.pstack).toBeUndefined();
    expect(cloud.prompt).toBe("Review the change");
  }, 60_000);
});

describe("pstack launch planning", () => {
  it("reports unsupported on joined and ssh devices and for ACP engines without loading", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const claude = await callMethod(socket, "worker.start", {
      id: "wrk-plan",
      bot: "bot-1",
      title: "Plan",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "claude",
      status: "queued",
    });
    for (const deviceKind of ["joined", "ssh"] as const) {
      const plan = await planPstackLaunch({
        dataDir: world.dataDir,
        db: world.services.db,
        worker: claude,
        deviceKind,
        prompt: "Say hello",
        fresh: true,
      });
      expect(plan).toEqual({
        result: { state: "unsupported", reason: PSTACK_PRIMARY_ONLY_REASON },
        plugin: null,
        prompt: "Say hello",
      });
    }
    const acp = await callMethod(socket, "worker.start", {
      id: "wrk-acp-plan",
      bot: "bot-1",
      title: "ACP",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "copilot",
      status: "queued",
    });
    const plan = await planPstackLaunch({
      dataDir: world.dataDir,
      db: world.services.db,
      worker: acp,
      deviceKind: "primary",
      prompt: "Say hello",
      fresh: true,
    });
    expect(plan.result).toMatchObject({ state: "unsupported" });
    expect(plan.result?.reason ?? "").toContain("copilot");
    expect(plan.plugin).toBeNull();
    expect(plan.prompt).toBe("Say hello");
  }, 60_000);

  it("does not prepend on resume prompts and keeps the earlier entry", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const record = await callMethod(socket, "worker.start", {
      id: "wrk-resume-plan",
      bot: "bot-1",
      title: "Resume",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "claude",
      status: "queued",
    });
    const started = await launchWorker(world.services, record.id, { device: world.primary, folder: world.work });
    await callMethod(socket, "worker.finish", { id: record.id, key: "done-plan", status: "done" });
    const current = await callMethod(socket, "worker.list", { bot: "bot-1" });
    const worker = current.workers.find((item) => item.id === record.id);
    if (worker === undefined) throw new Error("no worker");
    expect(started.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    const plan = await planPstackLaunch({
      dataDir: world.dataDir,
      db: world.services.db,
      worker,
      deviceKind: "primary",
      prompt: "Continue the task where you left off.",
      fresh: false,
    });
    expect(plan.prompt).toBe("Continue the task where you left off.");
    expect(plan.result).toMatchObject({ state: "active", version: "0.15.51", entry: "default" });
    expect(plan.plugin).toEqual({ kind: "claude-plugin-dir", path: join(world.dataDir, "agents", "pstack", "0.15.51") });
  }, 60_000);

  it("plans DSH pstack as loaded or active, preserves explicit entries, and reports joined and ssh unsupported", async () => {
    const world = await bootTmuxWorld();
    const home = dshHomePath(world.dataDir);
    const profile = dshProfileDir(home);
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(profile, "package.json"),
      JSON.stringify(
        {
          name: "dsh-profile-classify-acp",
          private: true,
          dependencies: {},
          dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"] } },
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
    const base = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-dsh-plan-base",
      bot: "bot-1",
      title: "Base",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "claude",
      status: "queued",
    });
    const dsh: Worker = { ...base, id: "wrk-dsh-plan", engine: "dsh" };
    const loaded = await planPstackLaunch({
      dataDir: world.dataDir,
      db: world.services.db,
      worker: dsh,
      deviceKind: "primary",
      prompt: "Say hello",
      fresh: true,
      dsh: { home, engagementProven: false },
    });
    expect(loaded.result).toEqual({ state: "loaded", version: "0.15.51", entry: "default" });
    expect(loaded.prompt).toBe("/poteto-mode\nSay hello");
    expect(loaded.plugin).toEqual({ kind: "dsh-profile-bundle", path: provisionedPstackDshPath(world.dataDir) });

    const active = await planPstackLaunch({
      dataDir: world.dataDir,
      db: world.services.db,
      worker: dsh,
      deviceKind: "primary",
      prompt: "Say hello",
      fresh: true,
      dsh: { home },
    });
    expect(active.result).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    expect(active.prompt).toBe("/poteto-mode\nSay hello");

    const resumed = await planPstackLaunch({
      dataDir: world.dataDir,
      db: world.services.db,
      worker: { ...dsh, pstack: { state: "active", version: "0.15.51", entry: "default" } },
      deviceKind: "primary",
      prompt: "Continue the task where you left off.",
      fresh: false,
      dsh: { home },
    });
    expect(resumed.prompt).toBe("Continue the task where you left off.");
    expect(resumed.result).toEqual({ state: "active", version: "0.15.51", entry: "default" });

    for (const deviceKind of ["joined", "ssh"] as const) {
      const unsupported = await planPstackLaunch({
        dataDir: world.dataDir,
        db: world.services.db,
        worker: dsh,
        deviceKind,
        prompt: "Say hello",
        fresh: true,
        dsh: { home },
      });
      expect(unsupported).toEqual({
        result: { state: "unsupported", reason: PSTACK_PRIMARY_ONLY_REASON },
        plugin: null,
        prompt: "Say hello",
      });
    }
  }, 60_000);
});
