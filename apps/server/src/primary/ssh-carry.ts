import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DaemonError, errorCode } from "../daemon/errors.js";
import type { CarryTarget, CarryTargets } from "./carry.js";
import type { Prepared, TargetFacts } from "./target.js";

const SSH_OPTIONS = [
  "BatchMode=yes",
  "ConnectTimeout=8",
  "ServerAliveInterval=15",
  "ServerAliveCountMax=3",
  "ControlMaster=no",
  "ControlPath=none",
  "ExitOnForwardFailure=yes",
  "StrictHostKeyChecking=yes",
].flatMap((option) => ["-o", option]);

export const REMOTE_PATH =
  'n=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -n 1); PATH="$HOME/.local/bin:${n:+$n:}$PATH"';
const MARU = `${REMOTE_PATH} maru`;
const NODE_HINT =
  " Classify needs Node 24 or newer, and `node -v` must work over non-interactive ssh (a Node set up only in ~/.zshrc or ~/.bashrc is not found).";
const NOT_FOUND = 127;
const TIMEOUT_MS = 30 * 60_000;

export interface SshResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type SshRun = (
  args: readonly string[],
  stdin: string,
) => Promise<SshResult>;

interface SshCarryOptions {
  readonly host: string;
  readonly serverDir: string;
  readonly run?: SshRun;
}

export function sshCarryTargets(
  env: NodeJS.ProcessEnv,
  home = homedir(),
): CarryTargets {
  const serverDir =
    env.MARU_SERVER_DIR ??
    join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "maru-server");
  return (device) =>
    device.kind === "ssh"
      ? sshCarryTarget({ host: device.sshAlias, serverDir })
      : null;
}

export function sshCarryTarget(options: SshCarryOptions): CarryTarget {
  const run = options.run ?? spawnSsh;
  const remote = async (
    command: string,
    stdin = "",
    forward: readonly string[] = [],
  ): Promise<SshResult> =>
    run([...SSH_OPTIONS, ...forward, options.host, command], stdin);
  const json = async <T>(command: string): Promise<T> => {
    let result = await remote(command);
    if (result.status === NOT_FOUND) {
      await install(options, remote);
      result = await remote(command);
    }
    return JSON.parse(okText(options.host, result)) as T;
  };
  return {
    probe: () => json<TargetFacts>(`${MARU} primary prepare --check`),
    prepare: (move) => json<Prepared>(`${MARU} primary prepare --move ${move}`),
    trySsh: async (host) => {
      const result = await remote(
        `ssh -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=yes -- ${shellQuote(host)} true </dev/null`,
      );
      return result.status === 0
        ? null
        : (lastLine(result.stderr) ?? `exit ${String(result.status)}`);
    },
    receive: async ({ move, port, path, token }) => {
      const far = farPort();
      const result = await remote(
        `${MARU} primary receive --move ${move} --from http://127.0.0.1:${String(far)}${path}`,
        `${token}\n`,
        ["-R", `127.0.0.1:${String(far)}:127.0.0.1:${String(port)}`],
      );
      okText(options.host, result);
    },
  };
}

async function install(
  options: SshCarryOptions,
  remote: (command: string, stdin?: string) => Promise<SshResult>,
): Promise<void> {
  const script = await installerCopy(options);
  const tag = await installedTag(options.serverDir);
  const pin = tag === null ? "" : `MARU_VERSION=${tag} `;
  const result = await remote(
    `${REMOTE_PATH}; ${pin}sh -s -- --server`,
    script,
  );
  try {
    okText(options.host, result);
  } catch (error) {
    if (error instanceof DaemonError && /\bnode\b/i.test(error.message))
      throw new DaemonError("refused", `${error.message}.${NODE_HINT}`);
    throw error;
  }
}

async function installedTag(serverDir: string): Promise<string | null> {
  try {
    const text = await readFile(join(serverDir, "version"), "utf8");
    return /^release ([A-Za-z0-9._-]+)\s*$/.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

function okText(host: string, result: SshResult): string {
  if (result.status === 0) return result.stdout;
  const last = lastLine(result.stderr) ?? `exit ${String(result.status)}`;
  throw new DaemonError("refused", `ssh to ${host}: ${last}`);
}

function lastLine(text: string): string | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1)?.replace(/^(?:maru|classify): /, "") ?? null;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function farPort(): number {
  return randomInt(20_000, 60_000);
}

function spawnSsh(args: readonly string[], stdin: string): Promise<SshResult> {
  return new Promise((resolve) => {
    const child = spawn("ssh", [...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: "could not start ssh" });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin);
  });
}

async function installerCopy(options: SshCarryOptions): Promise<string> {
  for (const path of [
    join(options.serverDir, "install.sh"),
    join(options.serverDir, "app", "scripts", "install.sh"),
  ]) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
  throw new DaemonError(
    "refused",
    `Classify Server is not installed on ${options.host}, and this computer has no installer copy to send. Install it there first.`,
  );
}
