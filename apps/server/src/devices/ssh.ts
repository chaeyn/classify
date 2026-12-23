import { spawn } from "node:child_process";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describeSshFailure, discoveryScript, sshOptions, sshProblemOf } from "@chaeyn/classify-runner";

const PROBE_TIMEOUT_MS = 15_000;
const DIRECTORY_MODE = 0o700;

type SshProbe = { readonly ok: true } | { readonly ok: false; readonly problem: string };

export type SshScriptResult =
  | { readonly ok: true; readonly stdout: string; readonly stderr: string }
  | { readonly ok: false; readonly problem: string };

export async function probeSshHost(host: string, dataDir: string, env: NodeJS.ProcessEnv): Promise<SshProbe> {
  const script = discoveryScript({ root: "~/.maru/runs", defaultSession: "maru-runs" });
  const result = await runSshScript(host, dataDir, env, script);
  if (!result.ok) return result;
  const first = result.stdout.split("\n", 1)[0] ?? "";
  if (first === "maru-runs 1") return { ok: true };
  return { ok: false, problem: `other: ${describeSshFailure(host, 0, result.stderr)}` };
}

export async function runSshScript(
  host: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
  script: string,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<SshScriptResult> {
  const socketDir = join(dataDir, "ssh");
  await mkdir(socketDir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(socketDir, DIRECTORY_MODE);
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn("ssh", [...sshOptions({ host, socketDir }), host, "sh -s"], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, problem: `timeout: ${describeSshFailure(host, null, stderr)}` });
    }, timeoutMs);
    function finish(result: SshScriptResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    }
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: Error) => {
      const problem = errnoCode(error) === "ENOENT" ? "no-ssh: Could not start ssh. Is OpenSSH installed?" : `other: ${error.message}`;
      finish({ ok: false, problem });
    });
    child.on("close", (code) => {
      if (settled) return;
      if (code === 0) {
        finish({ ok: true, stdout, stderr });
        return;
      }
      finish({ ok: false, problem: `${sshProblemOf(code, stderr)}: ${describeSshFailure(host, code, stderr)}` });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(script);
  });
}

function errnoCode(error: Error): string | undefined {
  if (!("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" ? code : undefined;
}
