import { spawn } from "node:child_process";
import { PERMISSION_MODES } from "@chaeyn/classify-protocol";
import type { PermissionMode } from "@chaeyn/classify-protocol";
import { ANTIGRAVITY_AUTH_ARGS, antigravityLocalAuthStdout, isAntigravityAuthProbe, parseAntigravityAuthProbe } from "../accounts/antigravity-auth.js";
import { field } from "../providers/agent/jsonrpc.js";
import { acpEngine } from "./acp.js";
import { ACP_ENGINES, ACP_ENGINE_NAMES, acpEngineEntry, type AcpEngineName } from "./acp-engines.js";
import { acpSessionProbeArgs, acpSessionProbeStdout, isAcpSessionProbe, parseAcpSessionProbe } from "./acp-session-probe.js";
import { resolveEngine, withBinDir, type EngineBinary } from "./resolve.js";

export const WORKER_ENGINES = ["claude", "codex", ...ACP_ENGINE_NAMES] as const;

export type WorkerEngineName = (typeof WORKER_ENGINES)[number];

export interface WorkerEngine extends EngineBinary {
  readonly name: string;
  readonly label: string;
  readonly bin: string;
  readonly installDirs: readonly string[];
  readonly versionArgs: readonly string[];
  readonly signInArgs: readonly string[] | null;
  readonly identityField?: string;
  readonly transcript: "jsonl" | "live" | "none";
  readonly modelFlag?: string;
  readonly prompts?: readonly EnginePrompt[];
  readonly modes: Readonly<Partial<Record<PermissionMode, readonly string[]>>>;
}

export interface EnginePrompt {
  readonly pattern: RegExp;
  readonly reason: string;
  readonly accept?: RegExp | "Enter";
}

const ACP_WORKER_ENGINES = Object.fromEntries(
  ACP_ENGINE_NAMES.map((name) => [name, acpEngine(ACP_ENGINES[name])]),
) as Readonly<Record<AcpEngineName, WorkerEngine>>;

export const ENGINES: Readonly<Record<WorkerEngineName, WorkerEngine>> = {
  ...ACP_WORKER_ENGINES,
  claude: {
    name: "claude",
    label: "Claude Code",
    bin: "claude",
    installDirs: ["~/.claude/local"],
    versionArgs: ["--version"],
    signInArgs: ["auth", "status"],
    identityField: "email",
    transcript: "jsonl",
    modelFlag: "--model",
    prompts: [
      {
        pattern: /Choose the text style that looks best with your terminal/,
        reason: "Claude Code asks to pick a text style. Open the terminal and answer it.",
        accept: /✔/,
      },
      {
        pattern: /Select login method|Paste code here if prompted/,
        reason: "Claude Code is not signed in for this Worker. Sign in to the account in Classify, then start the Worker again.",
      },
      {
        pattern: /Press Enter to continue/,
        reason: "Claude Code shows a notice that waits for Enter. Open the terminal and answer it.",
        accept: "Enter",
      },
      {
        pattern: /Is this a project you created or one you trust|Yes, I trust this folder/,
        reason: "Claude Code asks whether to trust this folder. Open the terminal and answer it.",
        accept: /Yes, I trust this folder/,
      },
      {
        pattern: /Claude Code running in Bypass Permissions mode/,
        reason: "Claude Code asks to confirm Bypass Permissions mode. Open the terminal and answer it.",
        accept: /Yes, I accept/,
      },
      {
        pattern: /Do you want to (proceed|make this edit|create|overwrite|allow)/,
        reason: "Claude Code asks for permission. Open the terminal and answer it.",
      },
    ],
    modes: {
      "read-only": ["--permission-mode", "plan"],
      guarded: ["--permission-mode", "default"],
      workspace: ["--permission-mode", "acceptEdits"],
      full: ["--dangerously-skip-permissions"],
    },
  },
  codex: {
    name: "codex",
    label: "Codex",
    bin: "codex",
    installDirs: [],
    versionArgs: ["--version"],
    signInArgs: ["login", "status"],
    transcript: "jsonl",
    modelFlag: "--model",
    prompts: [
      {
        pattern: /The '[^'\n]{1,200}' model is not supported[^\n]*/,
        reason: "Codex cannot use its default model with this account. Stop this Worker and start it again with a model, or change the model in Codex's own settings.",
      },
      {
        pattern: /Do you trust the contents of this directory/,
        reason: "Codex asks whether to trust this folder. Open the terminal and answer it.",
        accept: /\d\.\s+Yes\b/,
      },
      {
        pattern: /Would you like to run the following command|Allow command\?/,
        reason: "Codex asks for permission. Open the terminal and answer it.",
      },
    ],
    modes: {
      "read-only": ["--sandbox", "read-only"],
      workspace: ["--sandbox", "workspace-write"],
      full: ["--dangerously-bypass-approvals-and-sandbox"],
    },
  },
};

export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr?: string;
  readonly checked?: readonly string[];
}

export type Runner = (engine: EngineBinary, args: readonly string[]) => Promise<RunResult>;

const VERSION_TIMEOUT_MS = 6_000;
const OUTPUT_LIMIT = 64 * 1024;

export function engineRunner(env: NodeJS.ProcessEnv, dataDir?: string): Runner {
  return async (engine, args) => {
    if (isAntigravityAuthProbe(engine.bin, args)) {
      return { code: 0, stdout: await antigravityLocalAuthStdout(engine, env, dataDir) };
    }
    if (isAcpSessionProbe(args)) return { code: 0, stdout: await acpSessionProbeStdout(engine, args, env, dataDir) };
    const located = await resolveEngine(engine, env);
    if (!located.found) return { code: null, stdout: "", checked: located.checked };
    return runCommand(located.path, args, withBinDir(env, located.path));
  };
}

const defaultRunner: Runner = (engine, args) => engineRunner(process.env)(engine, args);

function runCommand(
  bin: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<RunResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(bin, [...args], { stdio: ["ignore", "pipe", "pipe"], env });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, stdout: "" });
    }, VERSION_TIMEOUT_MS);
    let stdout = "";
    let stderr = "";
    const append = (current: string, chunk: string): string =>
      current.length >= OUTPUT_LIMIT ? current : (current + chunk).slice(0, OUTPUT_LIMIT);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = append(stderr, chunk);
    });
    child.on("error", () => {
      finish({ code: null, stdout: "" });
    });
    child.on("close", (code) => {
      finish({ code, stdout, stderr });
    });
  });
}

export function engineModes(engine: WorkerEngine): readonly PermissionMode[] {
  return PERMISSION_MODES.filter((mode) => engine.modes[mode] !== undefined);
}

export function launchArgs(engine: WorkerEngine, mode: PermissionMode): readonly string[] | null {
  const args = engine.modes[mode];
  return args === undefined ? null : args;
}

export function fullAccessArgs(engine: WorkerEngine): readonly string[] {
  return engine.modes.full ?? [];
}

export function engineCapabilities(
  engine: WorkerEngine,
): readonly ("steer" | "stop" | "rerun" | "terminal" | "transcript")[] {
  if (engine.transcript === "none") return ["steer", "stop", "rerun", "terminal"];
  if (engine.transcript === "live") return ["steer", "stop", "rerun", "transcript"];
  return ["steer", "stop", "rerun", "terminal", "transcript"];
}

export function parseVersion(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    return trimmed.slice(0, 80);
  }
  return null;
}

interface EngineDetection {
  readonly installed: boolean;
  readonly version: string | null;
  readonly checked?: readonly string[];
  readonly unanswered?: true;
}

export async function detectEngine(engine: WorkerEngine, run: Runner = defaultRunner): Promise<EngineDetection> {
  const result = await run(engine, engine.versionArgs);
  if (result.checked !== undefined) return { installed: false, version: null, checked: result.checked };
  if (result.code === null) return { installed: false, version: null, unanswered: true };
  if (result.code !== 0) return { installed: false, version: null };
  const version = parseVersion(result.stdout);
  if (version === null) return { installed: false, version: null };
  return { installed: true, version };
}

interface SignInReading {
  readonly state: "signed-in" | "signed-out" | "unknown";
  readonly identity: string | null;
}

export async function readSignIn(
  engine: WorkerEngine,
  run: Runner = defaultRunner,
): Promise<SignInReading["state"]> {
  return (await readSignInDetail(engine, run)).state;
}

export async function readSignInDetail(
  engine: WorkerEngine,
  run: Runner = defaultRunner,
  now = Date.now(),
): Promise<SignInReading> {
  if (engine.name === "antigravity") {
    const result = await run(engine, ANTIGRAVITY_AUTH_ARGS);
    if (result.code === null) return { state: "unknown", identity: null };
    return parseAntigravityAuthProbe(result.stdout, now);
  }
  const acp = acpEngineEntry(engine.name);
  if (acp?.signIn.sessionProbe === true) {
    const result = await run(engine, acpSessionProbeArgs(acp.command.slice(1)));
    const state = result.code === 0 ? parseAcpSessionProbe(result.stdout) : null;
    return { state: state === "signed-in" ? "signed-in" : "unknown", identity: null };
  }
  const args = engine.signInArgs;
  if (args === null) return { state: "unknown", identity: null };
  const result = await run(engine, args);
  if (result.code === null) return { state: "unknown", identity: null };
  const state = result.code === 0 ? "signed-in" : "signed-out";
  return { state, identity: state === "signed-in" ? identityOf(result.stdout, engine.identityField) : null };
}

function identityOf(stdout: string, name: string | undefined): string | null {
  if (name === undefined) return null;
  try {
    const value = field(JSON.parse(stdout), name);
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

export function modelArgs(engine: WorkerEngine, model: string | null | undefined): readonly string[] {
  if (model === null || model === undefined || engine.modelFlag === undefined) return [];
  return [engine.modelFlag, model];
}

export function screenMatch(engine: WorkerEngine, screen: string): EnginePrompt | null {
  return (engine.prompts ?? []).find((prompt) => prompt.pattern.test(screen)) ?? null;
}

export function screenPrompt(engine: WorkerEngine, screen: string): string | null {
  return screenMatch(engine, screen)?.reason ?? null;
}

const CURSOR = /^\s*[❯›>]\s/;

export function acceptKeys(prompt: EnginePrompt, screen: string): readonly string[] | null {
  const accept = prompt.accept;
  if (accept === undefined) return null;
  if (accept === "Enter") return ["Enter"];
  const lines = screen.split("\n");
  const target = lines.findIndex((line) => accept.test(line));
  if (target < 0) return null;
  const cursors = lines.flatMap((line, index) => (CURSOR.test(line) ? [index] : []));
  if (cursors.length === 0) return null;
  const cursor = cursors.reduce((best, index) => (Math.abs(index - target) < Math.abs(best - target) ? index : best));
  const step = target > cursor ? "Down" : "Up";
  return [...Array<string>(Math.abs(target - cursor)).fill(step), "Enter"];
}
