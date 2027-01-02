import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PROTOCOL_VERSION, boolean, integer, object, parse, string } from "@chaeyn/classify-protocol";
import { SCHEMA_VERSION } from "../db/schema.js";
import {
  ENGINES,
  WORKER_ENGINES,
  checkEngineContract,
  claudeDoctorDetail,
  detectClaudeCli,
  detectEngine,
  engineCapabilities,
  engineModes,
  engineRunner,
  readSignIn,
} from "../engines/index.js";
import { notInstalledText } from "../engines/resolve.js";
import { dshHomePath, dshProfileDir } from "../engines/dsh.js";
import { dshProfileHasPstack, provisionedPstackDshPath, PSTACK_DSH_PACKAGE_VERSION, shippedPstackDshRoot, verifyPstackDshTree } from "../pstack/dsh.js";
import type { Runner, WorkerEngine } from "../engines/index.js";
import { WORKER_LAUNCHERS } from "../workers/launch.js";
import { readConfig } from "../daemon/config.js";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { assertLoopbackHost, dataPaths, permissionBits, SOCKET_MODE } from "../daemon/paths.js";
import type { DaemonStatus } from "../daemon/status.js";
import { runSshScript, type SshScriptResult } from "../devices/ssh.js";
import { fetchStatus } from "./client.js";

interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export async function runDoctor(dataDir: string, env: NodeJS.ProcessEnv = process.env): Promise<DoctorCheck[]> {
  const paths = dataPaths(dataDir);
  const directory = await checkDirectory(paths.root);
  const config = await checkConfig(paths.configPath);
  const socket = await checkSocket(paths.socketPath);
  const daemon = await checkDaemon(paths.socketPath);
  const health = await checkHealth(daemon.status);
  const claude = await checkClaude(env);
  const pstackDsh = await checkPstackDsh(dataDir);
  const engines = await checkEngines(WORKER_LAUNCHERS, engineRunner(env, dataDir));
  const hosts = await checkSshHosts(sshHostsOf(paths.databasePath), (host, script) => runSshScript(host, paths.root, env, script));
  return [directory, config, socket, daemon.check, health, claude, pstackDsh, ...engines, ...hosts];
}

const PROCESS_LIMIT = 100_000;
export const PROCESS_SCRIPT = "cut -d' ' -f4 /proc/loadavg 2>/dev/null | cut -d/ -f2\n";

interface SshHost {
  readonly name: string;
  readonly alias: string;
}

type SshScript = (host: string, script: string) => Promise<SshScriptResult>;

export async function checkSshHosts(hosts: readonly SshHost[], script: SshScript): Promise<DoctorCheck[]> {
  return Promise.all(
    hosts.map(async (host) => {
      const name = `ssh ${host.name}`;
      const result = await script(host.alias, PROCESS_SCRIPT);
      if (!result.ok) return fail(name, `could not check ${host.alias}: ${result.problem}`);
      const count = Number(result.stdout.trim());
      if (!Number.isInteger(count) || count <= 0) return ok(name, `${host.alias} is reachable`);
      if (count <= PROCESS_LIMIT) return ok(name, `${host.alias} runs ${String(count)} processes`);
      return fail(
        name,
        `${host.alias} runs ${String(count)} processes. Its container probably has no init process, so every finished process stays behind as a zombie. Restart the container with docker run --init, or run tini as its first process.`,
      );
    }),
  );
}

function sshHostsOf(databasePath: string): SshHost[] {
  if (!existsSync(databasePath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(databasePath, { readOnly: true });
    return db
      .prepare("SELECT name, ssh_alias FROM devices WHERE kind = 'ssh' AND revoked_at IS NULL AND ssh_alias IS NOT NULL ORDER BY name")
      .all()
      .map((row) => ({ name: String(row["name"]), alias: String(row["ssh_alias"]) }));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

interface EngineFacts {
  readonly installed: boolean;
  readonly version: string | null;
  readonly checked?: readonly string[];
  readonly signIn: "signed-in" | "signed-out" | "unknown";
}

export async function checkEngines(launchers: readonly string[], run?: Runner): Promise<DoctorCheck[]> {
  return Promise.all(
    WORKER_ENGINES.map(async (name) => {
      const engine = ENGINES[name];
      return engineCheck(engine, await readEngineFacts(engine, run), checkEngineContract(engine, launchers));
    }),
  );
}

export async function readEngineFacts(engine: WorkerEngine, run?: Runner): Promise<EngineFacts> {
  const found = await detectEngine(engine, run);
  if (!found.installed) return { ...found, signIn: "unknown" };
  return { ...found, signIn: await readSignIn(engine, run) };
}

export function engineCheck(engine: WorkerEngine, facts: EngineFacts, problems: readonly string[]): DoctorCheck {
  const name = `engine-${engine.name}`;
  if (problems.length > 0) return fail(name, `contract broken: ${problems.join("; ")}`);
  return ok(name, engineDetail(engine, facts));
}

export function engineDetail(engine: WorkerEngine, facts: EngineFacts): string {
  const modes = `modes ${engineModes(engine).join(", ")}`;
  const capabilities = `capabilities ${engineCapabilities(engine).join(", ")}`;
  return [installText(engine, facts), modes, capabilities].join("; ");
}

function installText(engine: WorkerEngine, facts: EngineFacts): string {
  if (facts.checked !== undefined) return notInstalledText(engine, facts.checked);
  if (!facts.installed || facts.version === null) return `${engine.label} is not installed`;
  return `${engine.label} ${facts.version}, ${SIGN_IN_TEXT[facts.signIn]}`;
}

const SIGN_IN_TEXT: Readonly<Record<EngineFacts["signIn"], string>> = {
  "signed-in": "signed in",
  "signed-out": "signed out",
  unknown: "sign-in unknown",
};

export function formatDoctor(checks: readonly DoctorCheck[]): string {
  return `${checks
    .map((check) => `${check.ok ? "ok" : "fail"} ${check.name}: ${check.detail}`)
    .join("\n")}\n`;
}

export function doctorExitCode(checks: readonly DoctorCheck[]): number {
  return checks.every((check) => check.ok) ? 0 : 1;
}

async function checkPstackDsh(dataDir: string): Promise<DoctorCheck> {
  const name = "pstack-dsh";
  const root = shippedPstackDshRoot();
  if (root === null) return fail(name, `bundled pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is missing`);
  const bundled = await verifyPstackDshTree(root);
  if (!bundled.ok) return fail(name, `bundled pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is not valid: ${bundled.reason}`);
  const provisioned = provisionedPstackDshPath(dataDir);
  if (!existsSync(provisioned)) return ok(name, `${PSTACK_DSH_PACKAGE_VERSION} bundled tree verified; not provisioned yet`);
  const checked = await verifyPstackDshTree(provisioned);
  if (!checked.ok) return fail(name, `provisioned pstack-dsh ${PSTACK_DSH_PACKAGE_VERSION} tree is not valid: ${checked.reason}`);
  const profile = dshProfileDir(dshHomePath(dataDir));
  const profileState = !existsSync(join(profile, "package.json"))
    ? "Classify DSH profile not initialized"
    : dshProfileHasPstack(dshHomePath(dataDir))
      ? "bundle installed in the Classify DSH profile"
      : "bundle not installed in the Classify DSH profile";
  return ok(name, `${PSTACK_DSH_PACKAGE_VERSION} tree verified and provisioned; ${profileState}`);
}

async function checkDirectory(root: string): Promise<DoctorCheck> {
  try {
    const info = await stat(root);
    if (!info.isDirectory()) return fail("data-directory", "not a directory");
    if (!privateMode(info.mode)) return fail("data-directory", `mode ${modeText(info.mode)} is not private`);
    return ok("data-directory", `mode ${modeText(info.mode)}`);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return fail("data-directory", "missing");
    return fail("data-directory", error instanceof Error ? error.message : "unreadable");
  }
}

async function checkConfig(configPath: string): Promise<DoctorCheck> {
  try {
    const info = await stat(configPath);
    if (!privateMode(info.mode)) return fail("config", `mode ${modeText(info.mode)} is not private`);
    const config = await readConfig(configPath);
    return ok("config", `port ${String(config.port)}`);
  } catch (error) {
    if (error instanceof DaemonError) return fail("config", error.message);
    if (errorCode(error) === "ENOENT") return fail("config", "config.json is missing");
    return fail("config", error instanceof Error ? error.message : "unreadable");
  }
}

async function checkSocket(socketPath: string): Promise<DoctorCheck> {
  try {
    const info = await stat(socketPath);
    if (!info.isSocket()) return fail("socket", "not a socket");
    const bits = permissionBits(info.mode);
    if (bits !== SOCKET_MODE) return fail("socket", `mode ${modeText(info.mode)}, expected 0600`);
    return ok("socket", "mode 0600");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return fail("socket", "missing");
    return fail("socket", error instanceof Error ? error.message : "unreadable");
  }
}

async function checkDaemon(socketPath: string): Promise<{ readonly check: DoctorCheck; readonly status?: DaemonStatus }> {
  try {
    const status = await fetchStatus(socketPath);
    if (status.protocol !== PROTOCOL_VERSION) {
      return {
        check: fail("daemon", `protocol ${String(status.protocol)}, this build speaks ${String(PROTOCOL_VERSION)}`),
      };
    }
    if (status.schemaVersion !== SCHEMA_VERSION) {
      return {
        check: fail("daemon", `schema ${String(status.schemaVersion)}, this build uses ${String(SCHEMA_VERSION)}`),
      };
    }
    return {
      status,
      check: ok(
        "daemon",
        `pid ${String(status.pid)}, protocol ${String(status.protocol)}, schema ${String(status.schemaVersion)}`,
      ),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "the daemon is not running";
    return { check: fail("daemon", message) };
  }
}

async function checkHealth(status: DaemonStatus | undefined): Promise<DoctorCheck> {
  if (status === undefined) return fail("healthz", "daemon is not running");
  try {
    assertLoopbackHost(status.host);
  } catch (error) {
    return fail("healthz", error instanceof Error ? error.message : "host is not loopback");
  }
  const host = status.host.includes(":") ? `[${status.host}]` : status.host;
  const url = `http://${host}:${String(status.port)}/healthz`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return fail("healthz", "non-JSON body");
    }
    if (response.ok && isHealth(body)) return ok("healthz", "ok");
    return fail("healthz", `HTTP ${String(response.status)}`);
  } catch (error) {
    return fail("healthz", error instanceof Error ? error.message : "request failed");
  }
}

const healthSchema = object(
  {
    ok: boolean,
    protocol: integer({ min: 1 }),
  },
  { version: string({ min: 1, max: 80 }), workers: integer({ min: 0 }) },
);

function isHealth(value: unknown): boolean {
  const parsed = parse(healthSchema, value);
  return parsed.ok && parsed.value.ok && parsed.value.protocol === PROTOCOL_VERSION;
}

async function checkClaude(env: NodeJS.ProcessEnv): Promise<DoctorCheck> {
  return ok("claude-code", claudeDoctorDetail(await detectClaudeCli(env)));
}

function privateMode(mode: number): boolean {
  return (permissionBits(mode) & 0o077) === 0;
}

function modeText(mode: number): string {
  return permissionBits(mode).toString(8).padStart(3, "0");
}

function ok(name: string, detail: string): DoctorCheck {
  return { name, ok: true, detail };
}

function fail(name: string, detail: string): DoctorCheck {
  return { name, ok: false, detail };
}
