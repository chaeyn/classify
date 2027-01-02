import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENGINES, detectClaudeCli, engineRunner } from "../engines/index.js";
import type { Runner } from "../engines/index.js";
import {
  PROCESS_SCRIPT,
  checkEngines,
  checkSshHosts,
  doctorExitCode,
  engineCheck,
  engineDetail,
  formatDoctor,
  readEngineFacts,
  runDoctor,
} from "./doctor.js";

const LAUNCHERS = ["claude", "codex", "copilot", "auggie", "kiro", "grok", "antigravity", "qwen", "opencode", "pi", "dsh"] as const;

function fakeRunner(answers: Readonly<Record<string, { readonly code: number | null; readonly stdout: string }>>): {
  readonly run: Runner;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const run: Runner = (engine, args) => {
    const call = [engine.bin, ...args].join(" ");
    calls.push(call);
    return Promise.resolve(answers[call] ?? { code: null, stdout: "" });
  };
  return { run, calls };
}

const boxes: string[] = [];

afterEach(() => {
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

describe("engine checks in classify doctor", () => {
  it("finds a CLI in ~/.local/bin while PATH is /usr/bin:/bin, and lists every checked path when one is missing", async () => {
    const box = mkdtempSync(join(tmpdir(), "classify-doctor-"));
    boxes.push(box);
    const bin = join(box, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), '#!/bin/sh\n[ "$1" = --version ] && echo "9.9.9 (Claude Code)"\nexit 0\n', { mode: 0o755 });
    const env = { HOME: box, PATH: "/usr/bin:/bin", npm_config_prefix: join(box, "npm") };
    const checks = await checkEngines(LAUNCHERS, engineRunner(env));
    expect(checks.find((check) => check.name === "engine-claude")?.detail).toMatch(/^Claude Code 9\.9\.9 \(Claude Code\), signed in;/);
    expect(checks.find((check) => check.name === "engine-codex")?.detail).toMatch(
      new RegExp(`^Codex is not installed on this device\\. Checked: /usr/bin/codex, /bin/codex, ${bin}/codex, .*${box}/npm/bin/codex;`),
    );
    expect(await detectClaudeCli(env)).toEqual({ installed: true, version: "9.9.9 (Claude Code)" });
  });

  it("reports each engine, and a missing CLI is not a failure", async () => {
    const { run, calls } = fakeRunner({
      "claude --version": { code: 0, stdout: "9.9.9 (Claude Code)\n" },
      "claude auth status": { code: 0, stdout: "" },
      "copilot --version": { code: 0, stdout: "1.0.0-test\n" },
      "kiro-cli --version": { code: 0, stdout: "kiro-cli 3.5.0-test\n" },
      "grok --version": { code: 0, stdout: "grok 1.0.0-test (abc1234) [stable]\n" },
      "agy --version": { code: 0, stdout: "1.0.0-test\n" },
      "opencode --version": { code: 0, stdout: "1.0.0-test\n" },
      "pi --version": { code: 0, stdout: "1.0.0-test\n" },
      "dsh --version": { code: 0, stdout: "0.4.0-rc.2\n" },
    });
    const checks = await checkEngines(LAUNCHERS, run);
    expect(formatDoctor(checks)).toBe(
      [
        "ok engine-claude: Claude Code 9.9.9 (Claude Code), signed in; modes read-only, guarded, workspace, full; capabilities steer, stop, rerun, terminal, transcript",
        "ok engine-codex: Codex is not installed; modes read-only, workspace, full; capabilities steer, stop, rerun, terminal, transcript",
        "ok engine-copilot: GitHub Copilot 1.0.0-test, sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-auggie: Auggie is not installed; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-kiro: Kiro kiro-cli 3.5.0-test, sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-grok: Grok Build grok 1.0.0-test (abc1234) [stable], sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-antigravity: Antigravity 1.0.0-test, sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-qwen: Qwen Code is not installed; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-opencode: OpenCode 1.0.0-test, sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-pi: Pi 1.0.0-test, sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "ok engine-dsh: DeepSeek Harness 0.4.0-rc.2, sign-in unknown; modes guarded; capabilities steer, stop, rerun, transcript",
        "",
      ].join("\n"),
    );
    expect(doctorExitCode(checks)).toBe(0);
    expect(calls).not.toContain("codex login status");
  });

  it("fails doctor when an engine breaks the contract", async () => {
    const { run } = fakeRunner({});
    const checks = await checkEngines(["claude", "grok", "copilot"], run);
    expect(checks.map((check) => check.ok)).toEqual([true, false, true, false, false, true, false, false, false, false, false]);
    expect(checks[1]).toEqual({ name: "engine-codex", ok: false, detail: "contract broken: no launcher" });
    expect(doctorExitCode(checks)).toBe(1);
  });

  it("reads the sign-in state only for an installed engine", async () => {
    const { run } = fakeRunner({ "codex --version": { code: 0, stdout: "codex-cli 9.9.9\n" } });
    expect(await readEngineFacts(ENGINES.codex, run)).toEqual({ installed: true, version: "codex-cli 9.9.9", signIn: "unknown" });
    expect(await readEngineFacts(ENGINES.claude, run)).toEqual({ installed: false, version: null, unanswered: true, signIn: "unknown" });
  });

  it("joins several contract problems", () => {
    const facts = { installed: false, version: null, signIn: "unknown" } as const;
    expect(engineCheck(ENGINES.grok, facts, ["no launcher", "no permission mode"]).detail).toBe(
      "contract broken: no launcher; no permission mode",
    );
    expect(engineDetail(ENGINES.grok, facts)).toBe("Grok Build is not installed; modes guarded; capabilities steer, stop, rerun, transcript");
  });
});

describe("pstack-dsh checks in classify doctor", () => {
  it("reports the bundled tree and rejects an invalid provisioned tree with a reason", async () => {
    const box = mkdtempSync(join(tmpdir(), "classify-doctor-pstack-"));
    boxes.push(box);
    const okCheck = (await runDoctor(box)).find((check) => check.name === "pstack-dsh");
    expect(okCheck?.ok).toBe(true);
    expect(okCheck?.detail).toContain("0.15.51-dsh.3");
    const bad = join(box, "agents", "pstack-dsh", "0.15.51-dsh.3");
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, "package.json"), "{}");
    const badCheck = (await runDoctor(box)).find((check) => check.name === "pstack-dsh");
    expect(badCheck?.ok).toBe(false);
    expect(badCheck?.detail).toContain("provisioned pstack-dsh 0.15.51-dsh.3 tree is not valid");
  }, 30_000);
});

describe("ssh host checks in classify doctor", () => {
  it("flags an ssh host whose process count shows zombies piling up, in plain words", async () => {
    const answers: Readonly<Record<string, string>> = { "test-box": "789610\n", "small-box": "412\n" };
    const scripts: string[] = [];
    const checks = await checkSshHosts(
      [
        { name: "Box", alias: "test-box" },
        { name: "Small", alias: "small-box" },
        { name: "Gone", alias: "gone-box" },
      ],
      (host, script) => {
        scripts.push(script);
        const stdout = answers[host];
        return Promise.resolve(stdout === undefined ? { ok: false, problem: "unreachable: Could not reach gone-box." } : { ok: true, stdout, stderr: "" });
      },
    );

    expect(scripts).toEqual([PROCESS_SCRIPT, PROCESS_SCRIPT, PROCESS_SCRIPT]);
    expect(checks).toEqual([
      {
        name: "ssh Box",
        ok: false,
        detail:
          "test-box runs 789610 processes. Its container probably has no init process, so every finished process stays behind as a zombie. Restart the container with docker run --init, or run tini as its first process.",
      },
      { name: "ssh Small", ok: true, detail: "small-box runs 412 processes" },
      { name: "ssh Gone", ok: false, detail: "could not check gone-box: unreachable: Could not reach gone-box." },
    ]);
  });
});
