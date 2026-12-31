import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeMainRoute } from "../../engines/claude-route.js";
import { CLAUDE_ADAPTER_PACKAGE, CLAUDE_ADAPTER_VERSION } from "../../engines/index.js";
import { engineGuardActive, notInstalledText, resolveEngine, withBinDir } from "../../engines/resolve.js";
import { DIRECTORY_MODE } from "../../daemon/paths.js";
import { AgentError, lastOutputLine } from "./error.js";

export const ADAPTERS_DIRNAME = "engines";
const ADAPTER_INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

const INSTALL_PREFIX = ".install-";
const OUTPUT_TAIL = 4096;

type InstallCommand = { readonly bin: string; readonly args: readonly string[] };

let root: string | null = null;
let installCommand: InstallCommand | null = null;
let installTimeoutMs: number | null = null;
let pending: Promise<readonly string[]> | null = null;

export function setAdapterRoot(dataDir: string | null): void {
  root = dataDir === null ? null : join(dataDir, ADAPTERS_DIRNAME);
  pending = null;
}

export function setAdapterInstallCommand(command: InstallCommand | null, timeoutMs: number | null = null): void {
  installCommand = command;
  installTimeoutMs = timeoutMs;
  pending = null;
}

export function npxAdapterCommand(): readonly string[] {
  return ["npx", "--yes", `${CLAUDE_ADAPTER_PACKAGE}@${CLAUDE_ADAPTER_VERSION}`];
}

export function claudeAdapterDir(): string | null {
  if (root === null) return null;
  return join(root, `claude-agent-acp-${CLAUDE_ADAPTER_VERSION}`);
}

export function prepareClaudeAdapter(account: { readonly kind: string; readonly provider: string }): void {
  if (root === null || claudeMainRoute(account) === "http") return;
  if (engineGuardActive() && installCommand === null) return;
  void claudeAdapterCommand().catch(() => undefined);
}

export function claudeAdapterCommand(): Promise<readonly string[]> {
  const dir = claudeAdapterDir();
  if (dir === null) return Promise.resolve(npxAdapterCommand());
  if (pending !== null) return pending;
  const started = installedCommand(dir).then((found) => found ?? installAdapter(dir));
  pending = started;
  const settle = (): void => {
    if (pending === started) pending = null;
  };
  started.then(settle, settle);
  return started;
}

async function installedCommand(dir: string): Promise<readonly string[] | null> {
  const packageDir = join(dir, "node_modules", ...CLAUDE_ADAPTER_PACKAGE.split("/"));
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(manifest) || manifest["version"] !== CLAUDE_ADAPTER_VERSION) return null;
  const bin = manifest["bin"];
  const script = typeof bin === "string" ? bin : isRecord(bin) ? Object.values(bin).find((value) => typeof value === "string") : undefined;
  if (typeof script !== "string") return null;
  const entry = join(packageDir, script);
  if (!existsSync(entry)) return null;
  return [process.execPath, entry];
}

async function installAdapter(dir: string): Promise<readonly string[]> {
  const parent = join(dir, "..");
  await mkdir(parent, { recursive: true, mode: DIRECTORY_MODE });
  await removeLeftovers(parent);
  const staging = await mkdtemp(join(parent, INSTALL_PREFIX));
  try {
    await writeFile(join(staging, "package.json"), `${JSON.stringify({ name: "classify-claude-adapter", private: true })}\n`);
    await runInstall(staging);
    if ((await installedCommand(staging)) === null) {
      throw new AgentError("could not install the Claude Code adapter: npm finished without it", null, null);
    }
    await rm(dir, { recursive: true, force: true });
    await rename(staging, dir);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  const found = await installedCommand(dir);
  if (found === null) throw new AgentError("could not install the Claude Code adapter", null, null);
  return found;
}

async function removeLeftovers(parent: string): Promise<void> {
  const names = await readdir(parent).catch(() => [] as string[]);
  await Promise.all(
    names.filter((name) => name.startsWith(INSTALL_PREFIX)).map((name) => rm(join(parent, name), { recursive: true, force: true })),
  );
}

async function runInstall(staging: string): Promise<void> {
  const command = installCommand ?? {
    bin: "npm",
    args: ["install", "--save-exact", "--no-audit", "--no-fund", "--prefer-offline", `${CLAUDE_ADAPTER_PACKAGE}@${CLAUDE_ADAPTER_VERSION}`],
  };
  const env = processEnv();
  const npm = await resolveEngine({ label: command.bin, bin: command.bin }, env);
  if (!npm.found) {
    throw new AgentError(`could not install the Claude Code adapter: ${notInstalledText({ label: command.bin }, npm.checked)}`, null, null);
  }
  const ms = installTimeoutMs ?? ADAPTER_INSTALL_TIMEOUT_MS;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(npm.path, [...command.args], {
      cwd: staging,
      env: withBinDir(withBinDir(env, process.execPath), npm.path),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const keep = (chunk: Buffer): void => {
      output = `${output}${chunk.toString("utf8")}`.slice(-OUTPUT_TAIL);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, ms);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new AgentError(`could not install the Claude Code adapter: ${error.message}`, null, null));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) {
        resolve();
        return;
      }
      const detail = timedOut ? `npm did not finish in ${ms < 1000 ? `${String(ms)}ms` : `${String(Math.round(ms / 1000))}s`}` : (lastOutputLine(output) ?? `npm exited with code ${String(code)}`);
      reject(new AgentError(`could not install the Claude Code adapter: ${detail}`, null, null));
    });
  });
}

function processEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
