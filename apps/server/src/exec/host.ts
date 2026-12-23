import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:os";
import { join } from "node:path";
import {
  createSshExec,
  createTmux,
  describeSshFailure,
  resolveLoginPath,
  shellQuote,
  sshOptions,
  sshTmux,
  type SshTarget,
  type Tmux,
} from "@chaeyn/classify-runner";
import { EXEC_OUTPUT_MAX } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { exitOf } from "./output.js";

export interface ShellRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface ExecHost {
  run(script: string, timeoutMs: number, signal?: AbortSignal, input?: string): Promise<ShellRun>;
  readonly tmux: Tmux;
  paneCommand(script: string): readonly string[];
}

const KEEP = EXEC_OUTPUT_MAX * 4;
const KILL_GRACE_MS = 2000;
const SSH_FAILED = 255;

const loginPaths = new WeakMap<NodeJS.ProcessEnv, Promise<string>>();

function loginPathOf(env: NodeJS.ProcessEnv): Promise<string> {
  const known = loginPaths.get(env);
  if (known !== undefined) return known;
  const resolved = resolveLoginPath(env);
  loginPaths.set(env, resolved);
  return resolved;
}

export async function localHost(env: NodeJS.ProcessEnv): Promise<ExecHost> {
  const path = await loginPathOf(env);
  const runEnv = { ...env, PATH: path };
  return {
    run: (script, timeoutMs, signal, input) =>
      runChild(spawn("/bin/sh", ["-c", script], childOptions(runEnv, input)), timeoutMs, signal, input),
    tmux: createTmux(env),
    paneCommand: (script) => ["/usr/bin/env", `PATH=${path}`, "/bin/sh", "-c", script],
  };
}

export function sshHost(alias: string, dataDir: string, env: NodeJS.ProcessEnv): ExecHost {
  const target: SshTarget = { host: alias, socketDir: join(dataDir, "ssh") };
  const remote = (script: string): string => `exec "\${SHELL:-/bin/sh}" -lc ${shellQuote(script)}`;
  return {
    run: async (script, timeoutMs, signal, input) => {
      const child = spawn("ssh", [...sshOptions(target), alias, remote(script)], childOptions(env, input));
      const ran = await runChild(child, timeoutMs, signal, input);
      if (!ran.timedOut && ran.code === SSH_FAILED) {
        throw new MethodError("unavailable", describeSshFailure(alias, ran.code, ran.stderr).slice(0, 2000));
      }
      return ran;
    },
    tmux: sshTmux(createSshExec(target, undefined, env)),
    paneCommand: (script) => ["/bin/sh", "-c", remote(script)],
  };
}

function childOptions(env: NodeJS.ProcessEnv, input?: string): Parameters<typeof spawn>[2] {
  return { env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], detached: true };
}

function runChild(child: ChildProcess, timeoutMs: number, signal?: AbortSignal, input?: string): Promise<ShellRun> {
  return new Promise((resolve, reject) => {
    if (input !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(input);
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const stop = (): void => {
      killGroup(child, "SIGTERM");
      setTimeout(() => {
        killGroup(child, "SIGKILL");
      }, KILL_GRACE_MS).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const onAbort = (): void => {
      stop();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-KEEP);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-KEEP);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new MethodError("unavailable", `could not start a shell: ${error.message}`.slice(0, 2000)));
    });
    child.on("close", (code, killed) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code: exitOf(code, killed, constants.signals), stdout, stderr, timedOut });
    });
  });
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}
