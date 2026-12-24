import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareReleaseVersions,
  displayVersion,
  parseReleaseVersion,
} from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { LAUNCHD_LABEL, SYSTEMD_UNIT } from "../service/install.js";
import { insideLaunchdJob } from "../service/marker.js";

/** How long the restart helper waits for the new server to answer before it puts the old one back. */
const UPDATE_HEALTH_WAIT_SECONDS = 90;

const BUSY_PREFIX = "busy: ";

const INSTALLED_BY_FILE = "installed-by";

export const APP_INSTALL = "Classify Server on this Mac updates with the Classify app.";

export interface ServerInstall {
  readonly by: "install.sh" | "app";
  readonly dir: string;
}

/** The Worker count in a device's busy refusal, or null when the message is another one. */
export function busyWorkers(message: string): number | null {
  if (!message.startsWith(BUSY_PREFIX)) return null;
  const count = Number.parseInt(message.slice(BUSY_PREFIX.length), 10);
  return Number.isInteger(count) && count > 0 ? count : null;
}

type InstallerRun = (
  installer: string,
  env: NodeJS.ProcessEnv,
) => Promise<{ code: number; output: string }>;

export type SelfUpdateDeps = {
  readonly current: () => string;
  readonly install: ServerInstall | null;
  /** How the running server restarts, or null when it does not run as a user service. */
  readonly service: ServiceKind | null;
  readonly port: () => number;
  readonly runInstaller: InstallerRun;
  readonly syncService?: (appDir: string) => Promise<void>;
  /** Starts the restart helper apart from this process, so it outlives the restart. */
  readonly launch: (service: ServiceKind, script: string) => void;
  /** Runs `launch` after the answer is sent. */
  readonly later?: (fn: () => void) => void;
  /** Workers this device still runs. A restart would end them, so a positive count refuses the update with `conflict`. */
  readonly workers?: () => number;
};

export type ServiceKind = "systemd" | "launchd";

export type SelfUpdate = (
  version: string,
) => Promise<{ from: string; to: string }>;

/** Installs a release with the kept `install.sh`, then restarts the service with a rollback helper. */
export function createSelfUpdate(deps: SelfUpdateDeps): SelfUpdate {
  let busy = false;
  const later =
    deps.later ??
    ((fn: () => void) => {
      setTimeout(fn, 500);
    });
  return async (version) => {
    const from = deps.current();
    const order = compareReleaseVersions(version, from);
    if (order === null)
      throw new MethodError(
        "invalid_params",
        `${version} is not a release version`,
      );
    if (order === 0) return { from, to: from };
    if (order < 0)
      throw new MethodError(
        "invalid_params",
        `Classify Server is ${displayVersion(from)} and does not move back to ${displayVersion(version)}`,
      );
    const install = deps.install;
    if (install?.by === "app") throw new MethodError("unavailable", APP_INSTALL);
    if (install === null) {
      throw new MethodError(
        "unavailable",
        "This server was not installed with install.sh, so it cannot update itself. Update it by hand.",
      );
    }
    if (deps.service === null) {
      throw new MethodError(
        "unavailable",
        "This server does not run as a user service, so it cannot restart itself. Run classify service install, or update it by hand.",
      );
    }
    const workers = deps.workers?.() ?? 0;
    if (workers > 0) {
      throw new MethodError(
        "conflict",
        `${BUSY_PREFIX}${String(workers)} ${workers === 1 ? "Worker is" : "Workers are"} running here. Update after ${workers === 1 ? "it" : "they"} finish${workers === 1 ? "es" : ""}.`,
      );
    }
    if (busy)
      throw new MethodError(
        "conflict",
        "an update of this server is already running",
      );
    busy = true;
    try {
      const installed = await deps.runInstaller(
        join(install.dir, "install.sh"),
        installerEnv(install.dir, version),
      );
      if (installed.code !== 0) {
        throw new MethodError(
          "unavailable",
          `The server update failed: ${lastLine(installed.output)}. Classify Server keeps running ${displayVersion(from)}.`,
        );
      }
      const service = deps.service;
      const app = join(install.dir, "app");
      if (deps.syncService !== undefined) {
        try {
          await deps.syncService(app);
        } catch (error) {
          restorePreviousApp(app);
          const reason = error instanceof Error ? error.message : "the service unit could not be updated";
          throw new MethodError(
            "unavailable",
            `The server update failed: ${reason}. Classify Server keeps running ${displayVersion(from)}.`,
          );
        }
      }
      const script = restartScript({
        app,
        port: deps.port(),
        target: version,
        restart: restartCommand(service),
      });
      later(() => {
        deps.launch(service, script);
      });
      return { from, to: version };
    } finally {
      busy = false;
    }
  };
}

/** `MARU_CHANNEL` is always set, so a service started with `MARU_CHANNEL=beta` can still move to a stable release. */
export function installerEnv(
  serverDir: string,
  version: string,
): NodeJS.ProcessEnv {
  return {
    MARU_VERSION: `v${version}`,
    MARU_CHANNEL:
      parseReleaseVersion(version)?.channel === "beta" ? "beta" : "stable",
    MARU_SERVER_DIR: serverDir,
    MARU_SERVER_KEEP_PREVIOUS: "1",
  };
}

function lastLine(output: string): string {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1) ?? "the installer stopped";
  return last.replace(/^install\.sh:\s*(error:\s*)?/i, "").slice(0, 300);
}

function restorePreviousApp(app: string): void {
  const previous = `${app}.previous`;
  const failed = `${app}.failed`;
  try {
    if (!existsSync(previous)) return;
    rmSync(failed, { recursive: true, force: true });
    renameSync(app, failed);
    renameSync(previous, app);
  } catch {
    return;
  }
}

export function restartCommand(service: ServiceKind): string {
  if (service === "systemd") return `systemctl --user daemon-reload\nsystemctl --user restart ${SYSTEMD_UNIT}`;
  const job = `"gui/$(id -u)/${LAUNCHD_LABEL}"`;
  const plist = `"$HOME/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"`;
  return [
    `launchctl bootout ${job} 2>/dev/null || true`,
    "tries=0",
    `until launchctl bootstrap "gui/$(id -u)" ${plist}; do`,
    "  tries=$((tries + 1))",
    '  if [ "$tries" -ge 10 ]; then exit 1; fi',
    "  sleep 1",
    "done",
    `launchctl enable ${job}`,
  ].join("\n");
}

/**
 * Restarts the service and waits for `/healthz` to report `target`. When it does not,
 * the helper moves the kept previous build back and restarts again.
 */
export function restartScript(input: {
  app: string;
  port: number;
  target: string;
  restart: string;
  waitSeconds?: number;
}): string {
  const app = quote(input.app);
  const previous = quote(`${input.app}.previous`);
  const failed = quote(`${input.app}.failed`);
  const health = quote(`http://127.0.0.1:${String(input.port)}/healthz`);
  const wanted = quote(`"version":"${input.target}"`);
  const wait = input.waitSeconds ?? UPDATE_HEALTH_WAIT_SECONDS;
  return [
    "set -u",
    input.restart,
    "n=0",
    `while [ "$n" -lt ${String(wait)} ]; do`,
    `  if curl -fsS --max-time 2 ${health} 2>/dev/null | grep -Fq ${wanted}; then`,
    `    rm -rf ${previous}`,
    "    exit 0",
    "  fi",
    "  sleep 1",
    "  n=$((n + 1))",
    "done",
    `if [ -d ${previous} ]; then`,
    `  rm -rf ${failed}`,
    `  mv ${app} ${failed} && mv ${previous} ${app}`,
    "fi",
    input.restart,
    "exit 1",
  ].join("\n");
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function installedServer(entry: string): ServerInstall | null {
  const marker = `${sep}app${sep}apps${sep}server${sep}`;
  const at = entry.lastIndexOf(marker);
  if (at < 0) return null;
  const dir = entry.slice(0, at);
  if (installedBy(dir) === "app") return { by: "app", dir };
  return existsSync(join(dir, "install.sh")) ? { by: "install.sh", dir } : null;
}

function installedBy(dir: string): string | null {
  try {
    return readFileSync(join(dir, INSTALLED_BY_FILE), "utf8").trim();
  } catch {
    return null;
  }
}

/** systemd sets `INVOCATION_ID` for the job; Classify marks its launchd job with `MARU_SERVICE` (see marker.ts). */
export function runningService(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ServiceKind | null {
  if (
    platform === "linux" &&
    typeof env.INVOCATION_ID === "string" &&
    env.INVOCATION_ID.length > 0
  )
    return "systemd";
  if (platform === "darwin" && insideLaunchdJob(env))
    return "launchd";
  return null;
}

/** The real helpers. Tests pass fakes and never run an installer or restart a service. */
export function systemSelfUpdate(options: {
  current: () => string;
  port: () => number;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  workers?: () => number;
}): SelfUpdate {
  const here = resolve(dirname(fileURLToPath(import.meta.url)));
  return createSelfUpdate({
    current: options.current,
    install: installedServer(here),
    service: runningService(options.platform, options.env),
    port: options.port,
    ...(options.workers === undefined ? {} : { workers: options.workers }),
    runInstaller: (installer, env) =>
      runInstaller(installer, { ...options.env, ...env }),
    syncService: (appDir) => syncServiceUnit(appDir, options.env),
    launch: (service, script) => {
      launchHelper(service, script, options.env);
    },
  });
}

function syncServiceUnit(appDir: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [join(appDir, "apps", "server", "dist", "cli", "bin.js"), "service", "install", "--update"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-8000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => {
      reject(new Error(`service unit: ${error.message}`));
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`service unit: ${lastLine(output)}`));
    });
  });
}

function runInstaller(
  installer: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; output: string }> {
  return new Promise((done) => {
    const child = spawn("sh", [installer, "--server"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-8000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => {
      done({ code: 1, output: error.message });
    });
    child.on("close", (code) => {
      done({ code: code ?? 1, output });
    });
  });
}

/** systemd stops every process of the unit on restart, so the helper runs as its own transient unit. */
function launchHelper(
  service: ServiceKind,
  script: string,
  env: NodeJS.ProcessEnv,
): void {
  const [command, args] =
    service === "systemd"
      ? ["systemd-run", ["--user", "--collect", "--quiet", "sh", "-c", script]]
      : ["sh", ["-c", script]];
  const child = spawn(command, args, { env, detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}
