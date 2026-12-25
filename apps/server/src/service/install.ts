import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { DIRECTORY_MODE, LOG_DIRNAME } from "../daemon/paths.js";
import { redact, runCommand, type CommandResult, type CommandRunner } from "../secrets/command.js";
import { KEY_BYTES } from "../secrets/format.js";
import { CREDENTIAL_NAME } from "../secrets/names.js";
import { DESKTOP_BUNDLE_ID, HELPER_NAME, installHelperApp } from "./helper-app.js";
import { servicePath, type PathCapture } from "./login-path.js";
import { insideLaunchdJob, LAUNCHD_LABEL, SERVICE_MARKER } from "./marker.js";
import { SEMI_SPACE_FLAG } from "../node-flags.js";

export { LAUNCHD_LABEL, SERVICE_MARKER };

export const SYSTEMD_UNIT = "maru.service";
export const SERVICE_RESTART_LOG = "service-restart.log";
const RESTART_DELAY_SECONDS = 2;
const BOOTSTRAP_TRIES = 10;
const BOOTSTRAP_RETRY_MS = 1000;

type DetachedRun = (script: string, logPath: string) => void;

export interface InstallServiceOptions {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly dataDir: string;
  readonly execPath: string;
  readonly scriptPath: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly join?: string;
  readonly uid?: number;
  readonly run?: CommandRunner;
  readonly user?: string;
  readonly capturePath?: PathCapture;
  readonly shippedHelpers?: readonly string[];
  readonly detach?: DetachedRun;
  readonly wait?: (ms: number) => Promise<void>;
  readonly update?: boolean;
}

interface InstallResult {
  readonly summary: string;
  readonly unitPath: string;
  readonly warnings: readonly string[];
}

export async function installService(options: InstallServiceOptions): Promise<InstallResult> {
  const uid = options.uid ?? process.getuid?.();
  if (uid === undefined) {
    throw new DaemonError("refused", "classify service install cannot see the user id");
  }
  if (uid === 0) {
    throw new DaemonError("refused", "classify service install writes a user service and refuses to run as root");
  }
  const env = options.env ?? process.env;
  const run = options.run ?? runCommand;
  if (options.platform === "linux") return installSystemd(options, env, run, await servicePath(env, options.capturePath));
  if (options.platform === "darwin") return installLaunchd(options, env, run, uid, await servicePath(env, options.capturePath));
  throw new DaemonError(
    "refused",
    `classify service install does not support ${options.platform}. Run classify serve and classify unlock. Classify does not write a plain-text key file.`,
  );
}

async function installSystemd(
  options: InstallServiceOptions,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
  path: string,
): Promise<InstallResult> {
  const unitDir = join(configHome(options.home, env), "systemd", "user");
  const unitPath = join(unitDir, SYSTEMD_UNIT);
  const credentialPath = join(unitDir, `${CREDENTIAL_NAME}.cred`);
  assertUserPath(unitPath, "systemd unit");
  assertUserPath(credentialPath, "encrypted credential");
  await mkdir(unitDir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(unitDir, DIRECTORY_MODE);

  const primary = options.join;
  const text = primary !== undefined
    ? systemdUnit({ ...options, join: primary, path })
    : systemdUnit({
        execPath: options.execPath,
        scriptPath: options.scriptPath,
        dataDir: options.dataDir,
        credentialPath,
        path,
      });
  if (options.update === true) {
    if ((await existingText(unitPath)) === text) {
      return { unitPath, warnings: [], summary: [`user service: ${unitPath}`, "update: unchanged"].join("\n") };
    }
    await writeFile(unitPath, text, { mode: 0o644 });
    await chmod(unitPath, 0o644);
    const reload = await run("systemctl", ["--user", "daemon-reload"]);
    if (reload.status !== 0) {
      throw new DaemonError("refused", failed("systemctl --user daemon-reload", reload.stderr));
    }
    return { unitPath, warnings: [], summary: [`user service: ${unitPath}`, "update: rewritten"].join("\n") };
  }
  if (primary !== undefined) {
    await writeFile(unitPath, text, { mode: 0o644 });
    await chmod(unitPath, 0o644);
    await enableSystemd(run);
    const warnings = await ensureLinger(run, options.user ?? userInfo().username);
    return {
      unitPath,
      warnings,
      summary: [
        `user service: ${unitPath}`,
        `node: ${options.execPath}`,
        `PATH: ${path}`,
        `joined: ${primary}`,
        "sealing key: none, a joined device stores no secrets",
        `enable: systemctl --user enable --now ${SYSTEMD_UNIT}`,
        ...warnings.map((line) => `warning: ${line}`),
      ].join("\n"),
    };
  }
  const existing = await credentialState(credentialPath);
  if (existing === "empty") {
    throw new DaemonError(
      "refused",
      "the encrypted credential is empty. Classify will not replace it with a new key, because that would orphan secrets.enc.",
    );
  }
  if (existing === "missing") await encryptKey(run, credentialPath);

  await writeFile(unitPath, text, { mode: 0o644 });
  await chmod(unitPath, 0o644);

  await enableSystemd(run);
  const warnings = await ensureLinger(run, options.user ?? userInfo().username);
  return {
    unitPath,
    warnings,
    summary: [
      `user service: ${unitPath}`,
      `node: ${options.execPath}`,
      `PATH: ${path}`,
      `sealing key: encrypted credential ${CREDENTIAL_NAME}`,
      `enable: systemctl --user enable --now ${SYSTEMD_UNIT}`,
      ...warnings.map((line) => `warning: ${line}`),
    ].join("\n"),
  };
}

async function ensureLinger(run: CommandRunner, user: string): Promise<string[]> {
  try {
    const shown = await run("loginctl", ["show-user", user, "-p", "Linger", "--value"]);
    if (shown.status === 0 && shown.stdout.toString("utf8").trim() === "yes") return [];
    const enabled = await run("loginctl", ["enable-linger", user]);
    if (enabled.status === 0) return [];
  } catch {
    return [warning(user)];
  }
  return [warning(user)];
}

function warning(user: string): string {
  return `Classify stops when you sign out of this computer. Run: sudo loginctl enable-linger ${user}`;
}

async function enableSystemd(run: CommandRunner): Promise<void> {
  const reload = await run("systemctl", ["--user", "daemon-reload"]);
  if (reload.status !== 0) {
    throw new DaemonError("refused", failed("systemctl --user daemon-reload", reload.stderr));
  }
  const enable = await run("systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT]);
  if (enable.status !== 0) {
    throw new DaemonError("refused", failed(`systemctl --user enable --now ${SYSTEMD_UNIT}`, enable.stderr));
  }
}

async function installLaunchd(
  options: InstallServiceOptions,
  env: NodeJS.ProcessEnv,
  run: CommandRunner,
  uid: number,
  path: string,
): Promise<InstallResult> {
  const dir = join(options.home, "Library", "LaunchAgents");
  const unitPath = join(dir, `${LAUNCHD_LABEL}.plist`);
  assertUserPath(unitPath, "LaunchAgent");
  await mkdir(dir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(dir, DIRECTORY_MODE);
  const moved = await runsPlainNode(unitPath);
  const helper = await installHelperApp({
    home: options.home,
    nodePath: options.execPath,
    run,
    ...(options.shippedHelpers === undefined ? {} : { shipped: options.shippedHelpers }),
  });
  const text = launchdPlist(options, path, helper.executable);
  if (options.update === true) {
    if ((await existingText(unitPath)) === text) {
      return { unitPath, warnings: [], summary: [`user agent: ${unitPath}`, "update: unchanged"].join("\n") };
    }
    await writeFile(unitPath, text, { mode: 0o644 });
    await chmod(unitPath, 0o644);
    return { unitPath, warnings: [], summary: [`user agent: ${unitPath}`, "update: rewritten"].join("\n") };
  }
  await writeFile(unitPath, text, { mode: 0o644 });
  await chmod(unitPath, 0o644);

  const domain = `gui/${String(uid)}`;
  const inside = insideLaunchdJob(env);
  let restart: string;
  if (inside) {
    const logDir = join(options.dataDir, LOG_DIRNAME);
    await mkdir(logDir, { recursive: true, mode: DIRECTORY_MODE });
    const logPath = join(logDir, SERVICE_RESTART_LOG);
    (options.detach ?? detachedRun)(launchdRestartScript(domain, unitPath), logPath);
    restart = `restart: this runs inside ${LAUNCHD_LABEL}, so a separate process reloads it in ${String(RESTART_DELAY_SECONDS)} seconds (log: ${logPath})`;
  } else {
    await run("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
    const bootstrap = await bootstrapAfterBootout(run, domain, unitPath, options.wait ?? delay);
    if (bootstrap.status !== 0) {
      throw new DaemonError("refused", failed("launchctl bootstrap", bootstrap.stderr));
    }
    const enable = await run("launchctl", ["enable", `${domain}/${LAUNCHD_LABEL}`]);
    if (enable.status !== 0) {
      throw new DaemonError("refused", failed("launchctl enable", enable.stderr));
    }
    restart = `enable: launchctl bootstrap ${domain} ${unitPath}`;
  }
  return {
    unitPath,
    warnings: [],
    summary: [
      `user agent: ${unitPath}`,
      `node: ${options.execPath}`,
      `helper app: ${helper.bundlePath} (${helper.kind === "shipped" ? `Developer ID, from ${helper.from ?? "the app"}` : "ad hoc, built on this Mac: a node upgrade makes macOS ask again"})`,
      `PATH: ${path}`,
      options.join === undefined ? `sealing key: Keychain item ${CREDENTIAL_NAME}` : "sealing key: none, a joined device stores no secrets",
      restart,
      ...(helper.replacedAdHoc ? [`switched to the Developer ID helper from ${helper.from ?? "the app"}: macOS may ask for each permission once more, then later node upgrades keep the grants`] : []),
      ...(moved ? ["moved from plain node to Maru Server.app: macOS may ask for each permission once more, now under the Maru name"] : []),
    ].join("\n"),
  };
}

/** launchd refuses bootstrap (error 5) while the old job is still being torn down, so retry for about ten seconds. */
async function bootstrapAfterBootout(
  run: CommandRunner,
  domain: string,
  unitPath: string,
  wait: (ms: number) => Promise<void>,
): Promise<CommandResult> {
  let result = await run("launchctl", ["bootstrap", domain, unitPath]);
  for (let tries = 1; result.status !== 0 && tries < BOOTSTRAP_TRIES; tries += 1) {
    await wait(BOOTSTRAP_RETRY_MS);
    result = await run("launchctl", ["bootstrap", domain, unitPath]);
  }
  return result;
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export function launchdRestartScript(domain: string, unitPath: string): string {
  const job = shellQuote(`${domain}/${LAUNCHD_LABEL}`);
  return [
    "set -u",
    `sleep ${String(RESTART_DELAY_SECONDS)}`,
    `launchctl bootout ${job}`,
    "n=0",
    `until launchctl bootstrap ${shellQuote(domain)} ${shellQuote(unitPath)}; do`,
    "  n=$((n + 1))",
    `  if [ "$n" -ge ${String(BOOTSTRAP_TRIES)} ]; then exit 1; fi`,
    "  sleep 1",
    "done",
    `launchctl enable ${job}`,
  ].join("\n");
}

function detachedRun(script: string, logPath: string): void {
  const log = openSync(logPath, "a", 0o600);
  try {
    const child = spawn("/bin/sh", ["-c", script], { detached: true, stdio: ["ignore", log, log] });
    child.on("error", () => undefined);
    child.unref();
  } finally {
    closeSync(log);
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

async function encryptKey(run: CommandRunner, dest: string): Promise<void> {
  const key = randomBytes(KEY_BYTES);
  try {
    const result = await run(
      "systemd-creds",
      ["--user", "encrypt", `--name=${CREDENTIAL_NAME}`, "-", dest],
      key,
    );
    if (result.status !== 0) {
      const detail = redact(result.stderr.toString("utf8"), [key]);
      const suffix = detail.length > 0 ? `: ${detail}` : "";
      throw new DaemonError("refused", `systemd-creds failed${suffix}. Classify will not write a plain-text key file.`);
    }
  } finally {
    key.fill(0);
  }
  await chmod(dest, 0o600);
}

function systemdUnit(options: {
  readonly execPath: string;
  readonly scriptPath: string;
  readonly dataDir: string;
  readonly credentialPath?: string;
  readonly join?: string;
  readonly path: string;
}): string {
  const serve = options.join === undefined ? "serve" : `serve --join ${systemdWord(options.join)}`;
  const credential = options.credentialPath === undefined
    ? []
    : [`LoadCredentialEncrypted=${systemdWord(`${CREDENTIAL_NAME}:${options.credentialPath}`)}`];
  return [
    "[Unit]",
    "Description=Classify Server",
    "After=default.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${systemdWord(options.execPath)} ${SEMI_SPACE_FLAG} ${systemdWord(options.scriptPath)} ${serve}`,
    `Environment=${systemdWord(`MARU_HOME=${options.dataDir}`)}`,
    `Environment=${systemdWord(`PATH=${options.path}`)}`,
    "Environment=MALLOC_ARENA_MAX=2",
    "Restart=on-failure",
    "RestartSec=2",
    "KillMode=process",
    // A Worker child killed by the OOM killer must not stop the server; OOMPolicy=continue keeps the unit running.
    "OOMPolicy=continue",
    ...credential,
    "NoNewPrivileges=yes",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

function launchdPlist(options: InstallServiceOptions, path: string, executable: string): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    `<key>Label</key>`,
    `<string>${LAUNCHD_LABEL}</string>`,
    `<key>ProgramArguments</key>`,
    `<array>`,
    `<string>${xml(executable)}</string>`,
    `<string>${SEMI_SPACE_FLAG}</string>`,
    `<string>${xml(options.scriptPath)}</string>`,
    `<string>serve</string>`,
    ...(options.join === undefined ? [] : [`<string>--join</string>`, `<string>${xml(options.join)}</string>`]),
    `</array>`,
    `<key>AssociatedBundleIdentifiers</key>`,
    `<array>`,
    `<string>${DESKTOP_BUNDLE_ID}</string>`,
    `</array>`,
    `<key>EnvironmentVariables</key>`,
    `<dict>`,
    `<key>MARU_HOME</key>`,
    `<string>${xml(options.dataDir)}</string>`,
    `<key>${SERVICE_MARKER}</key>`,
    `<string>${LAUNCHD_LABEL}</string>`,
    `<key>PATH</key>`,
    `<string>${xml(path)}</string>`,
    `</dict>`,
    `<key>RunAtLoad</key>`,
    `<true/>`,
    `<key>KeepAlive</key>`,
    `<true/>`,
    `<key>AbandonProcessGroup</key>`,
    `<true/>`,
    `<key>ProcessType</key>`,
    `<string>Background</string>`,
    `</dict>`,
    `</plist>`,
    "",
  ].join("\n");
}

async function existingText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function runsPlainNode(unitPath: string): Promise<boolean> {
  try {
    const text = await readFile(unitPath, "utf8");
    return !text.includes(`${HELPER_NAME}.app/`);
  } catch {
    return false;
  }
}

export function sealingCredentialFile(home: string, env: NodeJS.ProcessEnv): string {
  return join(configHome(home, env), "systemd", "user", `${CREDENTIAL_NAME}.cred`);
}

function configHome(home: string, env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg !== undefined && xdg.length > 0) return xdg;
  return join(home, ".config");
}

async function credentialState(path: string): Promise<"missing" | "ready" | "empty"> {
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      throw new DaemonError("refused", "the encrypted credential path is not a file. Classify will not replace it.");
    }
    return info.size === 0 ? "empty" : "ready";
  } catch (error) {
    if (error instanceof DaemonError) throw error;
    if (errorCode(error) === "ENOENT") return "missing";
    throw error;
  }
}

function assertUserPath(path: string, kind: string): void {
  const normalized = path.split("\\").join("/");
  if (normalized === "/etc" || normalized.startsWith("/etc/") || normalized.includes("/LaunchDaemons/")) {
    throw new DaemonError("refused", `refusing to write a ${kind} outside the user service directory`);
  }
}

function failed(command: string, stderr: Buffer): string {
  const detail = redact(stderr.toString("utf8"), []);
  return detail.length > 0 ? `${command} failed: ${detail}` : `${command} failed`;
}

function systemdWord(value: string): string {
  if (/^[A-Za-z0-9_./:@+=-]+$/.test(value)) return value;
  return `"${value.replace(/[\\"]/g, (char) => `\\${char}`).replaceAll("%", "%%")}"`;
}

function xml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&apos;";
  });
}
