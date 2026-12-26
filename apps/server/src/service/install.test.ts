import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { permissionBits } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { freePort, removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { run } from "../cli/run.js";
import type { CommandResult, CommandRunner } from "../secrets/command.js";
import { CREDENTIAL_NAME } from "../secrets/names.js";
import { installService, launchdRestartScript, LAUNCHD_LABEL, SERVICE_MARKER, SERVICE_RESTART_LOG, SYSTEMD_UNIT, type InstallServiceOptions } from "./install.js";
import { runEnvOf } from "../daemon/run-env.js";
import { loginShellPath, servicePath, SYSTEM_PATH } from "./login-path.js";

const EXEC = "/usr/bin/node";
const SCRIPT = "/opt/maru/cli.js";
const CANARY = "sk-test-canary-7f3a9c2e1b84d0aa91";
const LOGIN_PATH = "/home/test-box/.local/bin:/usr/bin:/bin";
const ODD_PATH = "/home/test-box/My Tools/bin:/opt/a&b/bin:/opt/100%/bin:/usr/bin";

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly input: Buffer | undefined;
}

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) {
    await daemon.close();
  }
  removeTempHomes();
});

describe("maru service install", () => {
  it("writes a user unit, encrypts the sealing key, and starts the daemon with that credential", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const installed = await installService(options(home, dataDir, recordingRunner(calls)));
    const unit = await readFile(installed.unitPath, "utf8");
    const unitDir = join(home, ".config", "systemd", "user");

    expect(installed.unitPath).toBe(join(unitDir, SYSTEMD_UNIT));
    expect(installed.unitPath.includes(`${sep}systemd${sep}user${sep}`)).toBe(true);
    expect(installed.unitPath.startsWith(`${sep}etc${sep}`)).toBe(false);
    expect(unit).toContain("WantedBy=default.target");
    expect(unit).toContain("KillMode=process");
    expect(unit).toContain("OOMPolicy=continue");
    expect(unit).not.toContain("multi-user.target");
    expect(unit.split("\n").some((line) => line.startsWith("User="))).toBe(false);
    expect(unit.split("\n").some((line) => line.startsWith("LoadCredential=") || line.startsWith("SetCredential="))).toBe(false);
    expect(unit).toContain(`ExecStart=${EXEC} --max-semi-space-size=1 ${SCRIPT} serve`);
    expect(unit).toContain("Environment=MALLOC_ARENA_MAX=2\n");
    expect(environmentValue(unit)).toBe(dataDir);
    expect(permissionBits((await stat(installed.unitPath)).mode)).toBe(0o644);
    expect(permissionBits((await stat(unitDir)).mode)).toBe(0o700);

    const credential = loadCredential(unit);
    expect(credential.name).toBe(CREDENTIAL_NAME);
    expect(credential.path).toBe(join(unitDir, `${CREDENTIAL_NAME}.cred`));
    const encrypted = await readFile(credential.path);
    expect(permissionBits((await stat(credential.path)).mode)).toBe(0o600);
    const key = sealingKey(calls);
    expect(encrypted.equals(key)).toBe(false);
    expect(encrypted.includes(key)).toBe(false);
    expect(await readdir(unitDir)).not.toContain(CREDENTIAL_NAME);

    expect(calls.filter((call) => call.command === "systemd-creds").map((call) => call.args)).toEqual([
      ["--user", "encrypt", `--name=${CREDENTIAL_NAME}`, "-", credential.path],
    ]);
    expect(calls.filter((call) => call.command === "systemctl").map((call) => call.args)).toEqual([
      ["--user", "daemon-reload"],
      ["--user", "enable", "--now", SYSTEMD_UNIT],
    ]);
    expect(renderedArgs(calls)).not.toContain(key.toString("hex"));
    expect(renderedArgs(calls)).not.toContain(key.toString("base64"));
    expect(installed.summary).toContain(`user service: ${installed.unitPath}`);
    expect(installed.summary).toContain(`node: ${EXEC}`);
    expect(installed.summary).toContain(`sealing key: encrypted credential ${CREDENTIAL_NAME}`);
    expect(installed.summary).toContain("systemctl --user enable --now maru.service");

    const decrypted = join(home, "credentials");
    await mkdir(decrypted, { recursive: true });
    await writeFile(join(decrypted, credential.name), key, { mode: 0o600 });
    await mkdir(dataDir, { recursive: true });
    const port = await freePort();
    await writeFile(join(dataDir, "config.json"), `${JSON.stringify({ port }, null, 2)}\n`, { mode: 0o600 });

    const lines: string[] = [];
    const daemon = await startDaemon({
      dataDir,
      home,
      platform: "linux",
      env: { CREDENTIALS_DIRECTORY: decrypted },
      stderr: (line) => {
        lines.push(line);
      },
    });
    running.push(daemon);
    expect(daemon.port).toBe(port);
    expect(daemon.dataDir).toBe(resolve(dataDir));
    expect(daemon.secrets.source()).toBe("systemd");
    expect(daemon.secrets.locked()).toBe(false);
    await daemon.secrets.put("account", CANARY);
    expect(await daemon.secrets.get("account")).toBe(CANARY);
    expect(lines.join("")).toContain('"source":"systemd"');
    expect(lines.join("")).toContain('"state":"ready"');

    const before = await readFile(credential.path);
    await installService(options(home, dataDir, recordingRunner(calls)));
    expect(calls.filter((call) => call.command === "systemd-creds")).toHaveLength(1);
    expect(await readFile(credential.path)).toEqual(before);
    expect(await daemon.secrets.get("account")).toBe(CANARY);
    await daemon.close();
    running.pop();

    const log = await readFile(join(dataDir, "logs", "daemon.log"));
    assertSecretFree(
      Buffer.concat([await treeBytes(dataDir), await readFile(installed.unitPath), encrypted, log]),
      lines,
      key,
      CANARY,
    );
  });

  it("keeps a credential that is already there", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const cred = join(home, ".config", "systemd", "user", `${CREDENTIAL_NAME}.cred`);
    await mkdir(join(home, ".config", "systemd", "user"), { recursive: true });
    const sentinel = Buffer.from("already-encrypted-credential");
    await writeFile(cred, sentinel, { mode: 0o600 });
    await installService(options(home, dataDir, recordingRunner(calls)));
    expect(calls.some((call) => call.command === "systemd-creds")).toBe(false);
    expect(await readFile(cred)).toEqual(sentinel);
    expect(calls.filter((call) => call.command === "systemctl").every((call) => call.args[0] === "--user")).toBe(true);
  });

  it("refuses an empty credential, a failed encrypt, root, and a system path", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const unitDir = join(home, ".config", "systemd", "user");
    const cred = join(unitDir, `${CREDENTIAL_NAME}.cred`);
    await mkdir(unitDir, { recursive: true });
    await writeFile(cred, Buffer.alloc(0));
    await expect(installService(options(home, dataDir, recordingRunner(calls)))).rejects.toThrow(/will not replace/);
    expect(calls).toHaveLength(0);
    expect((await stat(cred)).size).toBe(0);
    await expect(stat(join(unitDir, SYSTEMD_UNIT))).rejects.toThrow();

    const failed = tempHome();
    const failedCalls: Call[] = [];
    await expect(installService(options(failed.home, failed.dataDir, recordingRunner(failedCalls, 1)))).rejects.toThrow(
      /plain-text/,
    );
    expect(failedCalls.map((call) => call.command)).toEqual(["systemd-creds"]);
    const failedDir = join(failed.home, ".config", "systemd", "user");
    expect(await readdir(failedDir)).not.toContain(SYSTEMD_UNIT);
    expect(await readdir(failedDir)).not.toContain(`${CREDENTIAL_NAME}.cred`);

    const rootCalls: Call[] = [];
    await expect(installService(options(home, dataDir, recordingRunner(rootCalls), { uid: 0 }))).rejects.toThrow(/root/);
    expect(rootCalls).toHaveLength(0);

    const refused: Call[] = [];
    await expect(
      installService(options(home, dataDir, recordingRunner(refused), { env: { XDG_CONFIG_HOME: "/etc" } })),
    ).rejects.toThrow(/user service directory/);
    expect(refused).toHaveLength(0);

    const agents = tempHome();
    const agentCalls: Call[] = [];
    await expect(
      installService(options(join(agents.home, "LaunchDaemons"), agents.dataDir, recordingRunner(agentCalls), { platform: "darwin", uid: 501 })),
    ).rejects.toThrow(/user service directory/);
    expect(agentCalls).toHaveLength(0);

    const other: Call[] = [];
    await expect(installService(options(home, dataDir, recordingRunner(other), { platform: "win32" }))).rejects.toThrow(
      /plain-text/,
    );
    expect(other).toHaveLength(0);
  });

  it("honors XDG_CONFIG_HOME and quotes a data directory that has a space", async () => {
    const { home } = tempHome();
    const xdg = join(home, "xdg-config");
    const dataDir = join(home, "my data");
    const calls: Call[] = [];
    const installed = await installService(options(home, dataDir, recordingRunner(calls), { env: { XDG_CONFIG_HOME: xdg } }));
    expect(installed.unitPath).toBe(join(xdg, "systemd", "user", SYSTEMD_UNIT));
    const unit = await readFile(installed.unitPath, "utf8");
    expect(unit).toContain(`Environment="MARU_HOME=${dataDir}"`);
    expect(loadCredential(unit).path.startsWith(xdg)).toBe(true);
  });

  it("rewrites a systemd unit on update only when its template changed", async () => {
    const { home, dataDir } = tempHome();
    const unitDir = join(home, ".config", "systemd", "user");
    const credentialPath = join(unitDir, `${CREDENTIAL_NAME}.cred`);
    await mkdir(unitDir, { recursive: true });
    await writeFile(credentialPath, "already-encrypted-credential", { mode: 0o600 });
    const unitPath = join(unitDir, SYSTEMD_UNIT);
    await writeFile(unitPath, "[Unit]\nDescription=Classify Server\n\n[Service]\nRestart=on-failure\n", { mode: 0o644 });

    const calls: Call[] = [];
    const rewritten = await installService({ ...options(home, dataDir, recordingRunner(calls)), update: true });
    const unit = await readFile(unitPath, "utf8");
    expect(unit).toContain("KillMode=process");
    expect(rewritten.summary).toContain("rewritten");
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([["systemctl", "--user", "daemon-reload"]]);
    expect(calls.some((call) => call.command === "systemd-creds")).toBe(false);
    expect(await readFile(credentialPath, "utf8")).toBe("already-encrypted-credential");

    const again: Call[] = [];
    const unchanged = await installService({ ...options(home, dataDir, recordingRunner(again)), update: true });
    expect(unchanged.summary).toContain("unchanged");
    expect(again).toEqual([]);
  });

  it("writes a LaunchAgent and does not put a key in the plist", async () => {
    const { home } = tempHome();
    const calls: Call[] = [];
    const marked = join(home, "a&b<c");
    const node = await fakeNode(home);
    const installed = await installService({
      ...options(home, marked, recordingRunner(calls), { platform: "darwin", uid: 501 }),
      execPath: node,
    });
    const app = join(home, "Library", "Application Support", "Maru", "Maru Server.app");
    const helper = join(app, "Contents", "MacOS", "Maru Server");
    const plistPath = join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
    expect(installed.unitPath).toBe(plistPath);
    expect(plistPath.includes(`${sep}LaunchAgents${sep}`)).toBe(true);
    expect(plistPath.includes(`${sep}LaunchDaemons${sep}`)).toBe(false);
    const plist = await readFile(plistPath, "utf8");
    expect(plist).toContain(`<string>${LAUNCHD_LABEL}</string>`);
    expect(plist).toContain("<string>serve</string>");
    expect(plist).toContain(`<string>--max-semi-space-size=1</string>\n<string>${SCRIPT}</string>\n<string>serve</string>`);
    expect(plist).toContain("<key>RunAtLoad</key>\n<true/>");
    expect(plist).toContain("<key>KeepAlive</key>\n<true/>");
    expect(plist).toContain("<key>AbandonProcessGroup</key>\n<true/>");
    expect(plist).toContain("<string>Background</string>");
    expect(plist).toContain(`<string>${helper}</string>`);
    expect(plist).not.toContain(`<string>${node}</string>`);
    expect(plist).toContain("<key>AssociatedBundleIdentifiers</key>\n<array>\n<string>com.chaeyn.maru</string>");
    expect(plist).toContain(`<string>${SCRIPT}</string>`);
    expect(plist).toContain(`<key>${SERVICE_MARKER}</key>\n<string>${LAUNCHD_LABEL}</string>`);
    expect(await readFile(helper, "utf8")).toBe("#!node\n");
    const info = await readFile(join(app, "Contents", "Info.plist"), "utf8");
    expect(info).toContain("<string>com.chaeyn.maru.server</string>");
    expect(info).toContain("<key>LSUIElement</key>\n<true/>");
    for (const key of ["NSLocalNetworkUsageDescription", "NSAppleEventsUsageDescription", "NSDocumentsFolderUsageDescription", "NSDesktopFolderUsageDescription", "NSDownloadsFolderUsageDescription"]) {
      expect(info).toContain(`<key>${key}</key>`);
    }
    expect(installed.summary).not.toContain("macOS may ask");
    const escaped = marked.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    expect(plist).toContain(`<string>${escaped}</string>`);
    expect(plist).not.toContain("a&b<c");
    expect(plist).not.toContain("LoadCredential");
    expect(plist).not.toContain(CREDENTIAL_NAME);
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([
      ["sips", "-s", "format", "icns", expect.stringMatching(/assets[\\/]icon\.png$/), "--out", join(app, "Contents", "Resources", "AppIcon.icns")],
      ["codesign", "--force", "--sign", "-", "--identifier", "com.chaeyn.maru.server", app],
      ["launchctl", "bootout", `gui/501/${LAUNCHD_LABEL}`],
      ["launchctl", "bootstrap", "gui/501", plistPath],
      ["launchctl", "enable", `gui/501/${LAUNCHD_LABEL}`],
    ]);
    expect(calls.some((call) => call.command === "systemd-creds" || call.command === "systemctl")).toBe(false);
    expect(installed.summary).toContain(`sealing key: Keychain item ${CREDENTIAL_NAME}`);
    expect(installed.summary).toContain(`node: ${node}`);
    expect(installed.summary).toContain(`helper app: ${app}`);
    expect(installed.summary).toContain(`enable: launchctl bootstrap gui/501 ${plistPath}`);
  });

  it("moves a node-based LaunchAgent to the helper app, says macOS may ask again, and keeps the helper when nothing changed", async () => {
    const { home, dataDir } = tempHome();
    const plistPath = join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
    await mkdir(join(home, "Library", "LaunchAgents"), { recursive: true });
    await writeFile(plistPath, `<string>${EXEC}</string>`);
    const first: Call[] = [];
    const moved = await installService(await mac(home, dataDir, recordingRunner(first)));
    expect(moved.summary).toContain("macOS may ask for each permission once more, now under the Maru name");
    const again: Call[] = [];
    const same = await installService(await mac(home, dataDir, recordingRunner(again)));
    expect(same.summary).not.toContain("macOS may ask");
    expect(again.map((call) => call.command)).toEqual(["launchctl", "launchctl", "launchctl"]);
  });

  it("rewrites a launchd plist on update only when its template changed and leaves launchd alone", async () => {
    const { home, dataDir } = tempHome();
    const firstCalls: Call[] = [];
    const first = await installService(await mac(home, dataDir, recordingRunner(firstCalls)));
    const template = await readFile(first.unitPath, "utf8");
    await writeFile(first.unitPath, template.replace("<key>AbandonProcessGroup</key>\n<true/>\n", ""));

    const calls: Call[] = [];
    const rewritten = await installService({ ...(await mac(home, dataDir, recordingRunner(calls))), update: true });
    const plist = await readFile(first.unitPath, "utf8");
    expect(plist).toContain("<key>AbandonProcessGroup</key>\n<true/>");
    expect(rewritten.summary).toContain("rewritten");
    expect(calls).toEqual([]);

    const again: Call[] = [];
    const unchanged = await installService({ ...(await mac(home, dataDir, recordingRunner(again))), update: true });
    expect(unchanged.summary).toContain("unchanged");
    expect(again).toEqual([]);
  });

  it("refuses to start the LaunchAgent when the helper app cannot be signed", async () => {
    const { home, dataDir } = tempHome();
    const runner: CommandRunner = (command) =>
      Promise.resolve({ status: command === "codesign" ? 1 : 0, stdout: Buffer.alloc(0), stderr: Buffer.from("no identity") });
    await expect(installService(await mac(home, dataDir, runner))).rejects.toThrow(/codesign failed.*no identity/);
    await expect(readFile(join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`), "utf8")).rejects.toThrow();
  });

  it("runs the helper app shipped with Maru.app when its Developer ID signature verifies, and does not sign anything itself", async () => {
    const { home, dataDir } = tempHome();
    const shipped = await shippedHelper(home, "signed-v1");
    const calls: Call[] = [];
    const installed = await installService({ ...(await mac(home, dataDir, recordingRunner(calls))), shippedHelpers: [shipped] });
    const app = join(home, "Library", "Application Support", "Maru", "Maru Server.app");
    expect(await readFile(join(app, "Contents", "MacOS", "Maru Server"), "utf8")).toBe("signed-v1");
    expect(await readFile(join(app, "Contents", "Info.plist"), "utf8")).toBe("shipped plist");
    expect(await readFile(join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`), "utf8")).toContain(
      `<string>${join(app, "Contents", "MacOS", "Maru Server")}</string>`,
    );
    const commands = calls.map((call) => call.command);
    expect(commands).toEqual(["codesign", "launchctl", "launchctl", "launchctl"]);
    expect(calls[0]?.args).toEqual([
      "--verify",
      "--strict",
      "--deep",
      expect.stringContaining('--test-requirement==identifier "com.chaeyn.maru.server" and anchor apple generic'),
      shipped,
    ]);
    expect(installed.summary).toContain("Developer ID, from Maru.app");
    expect(installed.summary).not.toContain("macOS may ask");
  });

  it("falls back to the ad hoc build when the shipped helper is missing or fails verification", async () => {
    const { home, dataDir } = tempHome();
    const missing = join(home, "nowhere", "Maru Server.app");
    const first: Call[] = [];
    const none = await installService({ ...(await mac(home, dataDir, recordingRunner(first))), shippedHelpers: [missing] });
    expect(none.summary).toContain("ad hoc, built on this Mac");
    expect(first.map((call) => call.command)).toContain("sips");

    const second = tempHome();
    const unsigned = await shippedHelper(second.home, "unsigned");
    const calls: Call[] = [];
    const rejecting: CommandRunner = async (command, args, input) => {
      const result = await recordingRunner(calls)(command, args, input);
      return command === "codesign" && args[0] === "--verify" ? failed(3) : result;
    };
    const fallback = await installService({ ...(await mac(second.home, second.dataDir, rejecting)), shippedHelpers: [unsigned] });
    const app = join(second.home, "Library", "Application Support", "Maru", "Maru Server.app");
    expect(await readFile(join(app, "Contents", "MacOS", "Maru Server"), "utf8")).toBe("#!node\n");
    expect(fallback.summary).toContain("ad hoc, built on this Mac");
    expect(calls.filter((call) => call.command === "codesign").map((call) => call.args[0])).toEqual(["--verify", "--force"]);
  });

  it("prefers the shipped helper over an existing ad hoc build, warns once, and copies again only when the shipped helper changes", async () => {
    const { home, dataDir } = tempHome();
    const adHoc = await installService(await mac(home, dataDir, recordingRunner([])));
    expect(adHoc.summary).toContain("ad hoc");
    const shipped = await shippedHelper(home, "signed-v1");
    const opts = { ...(await mac(home, dataDir, recordingRunner([]))), shippedHelpers: [shipped] };
    const app = join(home, "Library", "Application Support", "Maru", "Maru Server.app");
    const executable = join(app, "Contents", "MacOS", "Maru Server");

    const switched = await installService(opts);
    expect(await readFile(executable, "utf8")).toBe("signed-v1");
    expect(switched.summary).toContain("switched to the Developer ID helper");

    await writeFile(executable, "marker");
    await writeFile(join(shipped, "Contents", "MacOS", "Maru Server"), "signed-v1");
    const same = await installService(opts);
    expect(await readFile(executable, "utf8")).toBe("marker");
    expect(same.summary).not.toContain("switched");

    await writeFile(join(shipped, "Contents", "MacOS", "Maru Server"), "signed-v2");
    const updated = await installService(opts);
    expect(await readFile(executable, "utf8")).toBe("signed-v2");
    expect(updated.summary).not.toContain("switched");
  });

  it("installs from the CLI through the injected runner", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const result = await run(["service", "install"], {
      env: { MARU_HOME: dataDir },
      home,
      platform: "linux",
      uid: 1000,
      runCommand: recordingRunner(calls),
      program: { execPath: EXEC, scriptPath: SCRIPT },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("user service:");
    expect(result.stdout).toContain(`node: ${EXEC}`);
    expect(result.stdout).toContain(`encrypted credential ${CREDENTIAL_NAME}`);
    expect(result.stdout).toContain("systemctl --user enable --now maru.service");
    expect(result.stderr).toBe("");
    expect(calls.some((call) => call.command === "systemd-creds")).toBe(true);
    expect(calls.filter((call) => call.command === "systemctl").every((call) => call.args[0] === "--user")).toBe(true);

    const unitPath = join(home, ".config", "systemd", "user", SYSTEMD_UNIT);
    await writeFile(unitPath, "[Unit]\nDescription=Classify Server\n", { mode: 0o644 });
    const updateCalls: Call[] = [];
    const updated = await run(["service", "install", "--update"], {
      env: { MARU_HOME: dataDir },
      home,
      platform: "linux",
      uid: 1000,
      runCommand: recordingRunner(updateCalls),
      program: { execPath: EXEC, scriptPath: SCRIPT },
    });
    expect(updated.exitCode).toBe(0);
    expect(updated.stdout).toContain("update: rewritten");
    expect(await readFile(unitPath, "utf8")).toContain("KillMode=process");
    expect(updateCalls.map((call) => [call.command, ...call.args])).toEqual([["systemctl", "--user", "daemon-reload"]]);

    const missing: Call[] = [];
    const refused = await run(["service", "install"], {
      env: { MARU_HOME: dataDir },
      home,
      platform: "linux",
      uid: 1000,
      runCommand: recordingRunner(missing),
      program: { execPath: EXEC, scriptPath: "" },
    });
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toMatch(/program path/);
    expect(missing).toHaveLength(0);
  });
});

async function mac(
  home: string,
  dataDir: string,
  run: CommandRunner,
  extra: { readonly path?: string } = {},
): Promise<InstallServiceOptions> {
  return { ...options(home, dataDir, run, { platform: "darwin", uid: 501, ...extra }), execPath: await fakeNode(home) };
}

async function shippedHelper(home: string, executable: string): Promise<string> {
  const app = join(home, "Applications", "Maru.app", "Contents", "Resources", "Maru Server.app");
  await mkdir(join(app, "Contents", "MacOS"), { recursive: true });
  await writeFile(join(app, "Contents", "MacOS", "Maru Server"), executable, { mode: 0o755 });
  await writeFile(join(app, "Contents", "Info.plist"), "shipped plist");
  return app;
}

async function fakeNode(home: string): Promise<string> {
  const path = join(home, "bin", "node");
  await mkdir(join(home, "bin"), { recursive: true });
  await writeFile(path, "#!node\n", { mode: 0o755, flag: "wx" }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  return path;
}

function options(
  home: string,
  dataDir: string,
  run: CommandRunner,
  extra: { readonly platform?: NodeJS.Platform; readonly uid?: number; readonly env?: NodeJS.ProcessEnv; readonly path?: string } = {},
): InstallServiceOptions {
  return {
    platform: extra.platform ?? "linux",
    home,
    dataDir,
    execPath: EXEC,
    scriptPath: SCRIPT,
    user: "test-box",
    uid: extra.uid ?? 1000,
    run,
    capturePath: () => Promise.resolve(extra.path ?? LOGIN_PATH),
    ...(extra.env === undefined ? {} : { env: extra.env }),
  };
}

function recordingRunner(calls: Call[], credsStatus = 0): CommandRunner {
  return async (command, args, input) => {
    const copied = input === undefined ? undefined : Buffer.from(input);
    calls.push({ command, args: [...args], input: copied });
    if (command === "systemd-creds") {
      if (credsStatus !== 0) return failed(credsStatus);
      const dest = args.at(-1);
      if (dest === undefined || dest === "-") throw new Error("systemd-creds dest missing");
      const digest = createHash("sha256").update(copied ?? Buffer.alloc(0)).digest();
      await writeFile(dest, Buffer.concat([Buffer.from("enc1"), digest]), { mode: 0o600 });
    }
    return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
}

function failed(status: number): CommandResult {
  return { status, stdout: Buffer.alloc(0), stderr: Buffer.from("systemd-creds missing") };
}

function sealingKey(calls: readonly Call[]): Buffer {
  const input = calls.find((call) => call.command === "systemd-creds")?.input;
  if (input === undefined || input.length !== 32) throw new Error("systemd-creds did not receive a 32-byte key");
  return input;
}

function renderedArgs(calls: readonly Call[]): string {
  return JSON.stringify(calls.map((call) => ({ command: call.command, args: call.args })));
}

function environmentValue(unit: string): string {
  const line = unit.split("\n").find((item) => item.startsWith("Environment=") && item.includes("MARU_HOME="));
  if (line === undefined) throw new Error("unit has no Environment");
  const value = unquote(line.slice("Environment=".length));
  const prefix = "MARU_HOME=";
  if (!value.startsWith(prefix)) throw new Error("unit Environment is missing MARU_HOME");
  return value.slice(prefix.length);
}

function loadCredential(unit: string): { readonly name: string; readonly path: string } {
  const line = unit.split("\n").find((item) => item.startsWith("LoadCredentialEncrypted="));
  if (line === undefined) throw new Error("unit has no LoadCredentialEncrypted");
  const value = unquote(line.slice("LoadCredentialEncrypted=".length));
  const splitAt = value.indexOf(":");
  if (splitAt <= 0) throw new Error("unit credential is missing a name");
  return { name: value.slice(0, splitAt), path: value.slice(splitAt + 1) };
}

function unquote(value: string): string {
  if (!value.startsWith("\"") || !value.endsWith("\"")) return value;
  return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
}

function assertSecretFree(blob: Buffer, lines: readonly string[], key: Buffer, canary: string): void {
  const text = `${lines.join("\n")}\n${blob.toString("latin1")}`;
  expect(text).not.toContain(canary);
  expect(text).not.toContain(key.toString("hex"));
  expect(text).not.toContain(key.toString("base64"));
  expect(blob.includes(key)).toBe(false);
  expect(blob.includes(Buffer.from(canary, "utf8"))).toBe(false);
}

async function treeBytes(dir: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) chunks.push(await treeBytes(path));
    else if (entry.isFile()) chunks.push(await readFile(path));
  }
  return Buffer.concat(chunks);
}

describe("the PATH in the service file", () => {
  it("writes the login-shell PATH into the systemd unit, quoting spaces and doubling %", async () => {
    const { home, dataDir } = tempHome();
    const installed = await installService(options(home, dataDir, recordingRunner([]), { path: ODD_PATH }));
    const unit = await readFile(installed.unitPath, "utf8");
    expect(unit).toContain('Environment="PATH=/home/test-box/My Tools/bin:/opt/a&b/bin:/opt/100%%/bin:/usr/bin"\n');
    expect(installed.summary).toContain(`PATH: ${ODD_PATH}`);
    const plain = await installService(options(home, dataDir, recordingRunner([])));
    expect(await readFile(plain.unitPath, "utf8")).toContain(`Environment=PATH=${LOGIN_PATH}\n`);
  });

  it("writes the login-shell PATH into the LaunchAgent as escaped XML", async () => {
    const { home, dataDir } = tempHome();
    const installed = await installService(await mac(home, dataDir, recordingRunner([]), { path: ODD_PATH }));
    const plist = await readFile(installed.unitPath, "utf8");
    expect(plist).toContain(
      "<key>PATH</key>\n<string>/home/test-box/My Tools/bin:/opt/a&amp;b/bin:/opt/100%/bin:/usr/bin</string>\n</dict>",
    );
    expect(plist).not.toContain("a&b");
  });

  it("gives a joined device the same PATH and refreshes it on reinstall", async () => {
    const { home, dataDir } = tempHome();
    const joined = { join: "https://classify.example.com" };
    const first = await installService({ ...(await mac(home, dataDir, recordingRunner([]))), ...joined });
    expect(await readFile(first.unitPath, "utf8")).toContain(`<key>PATH</key>\n<string>${LOGIN_PATH}</string>`);
    const next = "/opt/new/bin:/usr/bin";
    const again = await installService({ ...(await mac(home, dataDir, recordingRunner([]), { path: next })), ...joined });
    const plist = await readFile(again.unitPath, "utf8");
    expect(plist).toContain(`<string>${next}</string>`);
    expect(plist).not.toContain(LOGIN_PATH);
    const linux = await installService({ ...options(home, dataDir, recordingRunner([]), { path: next }), ...joined });
    expect(await readFile(linux.unitPath, "utf8")).toContain(`Environment=PATH=${next}\n`);
    expect(await readFile(linux.unitPath, "utf8")).toContain("Environment=MALLOC_ARENA_MAX=2\n");
  });

  it("falls back to the process PATH, then to the system directories, and never writes an empty PATH", async () => {
    const failing = (): Promise<string | undefined> => Promise.reject(new Error("no shell"));
    expect(await servicePath({ PATH: "/usr/local/bin:/usr/bin" }, failing)).toBe("/usr/local/bin:/usr/bin");
    expect(await servicePath({ PATH: "/usr/bin" }, () => Promise.resolve("  "))).toBe("/usr/bin");
    expect(await servicePath({ PATH: "" }, () => Promise.resolve(undefined))).toBe(SYSTEM_PATH);
    expect(await servicePath({}, () => Promise.resolve(""))).toBe(SYSTEM_PATH);
    expect(await servicePath({ PATH: "/usr/bin" }, () => Promise.resolve("/opt/x/bin:/usr/bin"))).toBe("/opt/x/bin:/usr/bin");
  });

  it("reads the PATH from the user's login shell, and from /bin/sh when SHELL is unset", async () => {
    const { home } = tempHome();
    await mkdir(home, { recursive: true });
    await writeFile(join(home, ".profile"), 'PATH="$HOME/login-bin:$PATH"; export PATH\n');
    const env = { HOME: home, PATH: "/usr/bin:/bin" };
    const login = await loginShellPath(env);
    expect(login?.startsWith(`${home}/login-bin:`)).toBe(true);
    expect(login?.split(":")).toEqual(expect.arrayContaining(["/usr/bin", "/bin"]));
    const shell = join(home, "fake-shell");
    await writeFile(shell, '#!/bin/sh\n[ "$1" = -lc ] || exit 9\necho "a banner line"\nprintf %s "/opt/login shell/bin:$PATH"\n', { mode: 0o755 });
    expect(await loginShellPath({ ...env, SHELL: shell })).toBe("/opt/login shell/bin:/usr/bin:/bin");
    expect(await loginShellPath({ ...env, SHELL: join(home, "no-such-shell") })).toBeUndefined();
  });
});

describe("maru service install on a joined device", () => {
  it("runs serve --join with no sealing key on Linux", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const installed = await installService({ ...options(home, dataDir, recordingRunner(calls)), join: "https://classify.example.com" });
    const unit = await readFile(installed.unitPath, "utf8");

    expect(unit).toContain(`ExecStart=${EXEC} --max-semi-space-size=1 ${SCRIPT} serve --join https://classify.example.com`);
    expect(unit).not.toContain("LoadCredentialEncrypted=");
    expect(calls.map((call) => call.command)).toEqual(["systemctl", "systemctl", "loginctl", "loginctl"]);
    expect(await readdir(join(home, ".config", "systemd", "user"))).toEqual([SYSTEMD_UNIT]);
    expect(installed.summary).toContain("a joined device stores no secrets");
  });

  it("passes --join to the LaunchAgent", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const installed = await installService({
      ...(await mac(home, dataDir, recordingRunner(calls))),
      join: "https://classify.example.com",
    });
    const plist = await readFile(installed.unitPath, "utf8");

    expect(plist).toContain(`<string>--max-semi-space-size=1</string>\n<string>${SCRIPT}</string>\n<string>serve</string>\n<string>--join</string>\n<string>https://classify.example.com</string>`);
    expect(installed.summary).toContain("a joined device stores no secrets");
  });

  it("reads the primary from join.json when the CLI installs", async () => {
    const { home, dataDir } = tempHome();
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(dataDir, "join.json"),
      JSON.stringify({ primary: "https://classify.example.com", device: "dev-1", publicKey: "AAAA", lastSeq: null }),
      { mode: 0o600 },
    );
    const calls: Call[] = [];
    const result = await run(["service", "install"], {
      env: { MARU_HOME: dataDir },
      home,
      platform: "linux",
      uid: 1000,
      runCommand: recordingRunner(calls),
      program: { execPath: EXEC, scriptPath: SCRIPT },
    });

    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("joined: https://classify.example.com");
    expect(calls.some((call) => call.command === "systemd-creds")).toBe(false);
  });

  it("never writes Cloudflare Access credentials into systemd units or LaunchAgent plists", async () => {
    const cfEnv = {
      CLASSIFY_CF_ACCESS_CLIENT_ID: "cf-secret-id.access",
      CLASSIFY_CF_ACCESS_CLIENT_SECRET: "cf-super-secret-value",
      MARU_CF_ACCESS_CLIENT_ID: "maru-cf-id.access",
      MARU_CF_ACCESS_CLIENT_SECRET: "maru-cf-secret-value",
    };

    const linux = tempHome();
    const linuxInstalled = await installService({
      ...options(linux.home, linux.dataDir, recordingRunner([]), { env: cfEnv }),
      join: "https://classify.example.com",
    });
    const unit = await readFile(linuxInstalled.unitPath, "utf8");
    expect(unit).not.toContain("CF_ACCESS");
    expect(unit).not.toContain("cf-super-secret-value");
    expect(unit).not.toContain("maru-cf-secret-value");

    const darwin = tempHome();
    const darwinInstalled = await installService({
      ...(await mac(darwin.home, darwin.dataDir, recordingRunner([]))),
      env: { PATH: "/usr/bin:/bin", ...cfEnv },
      join: "https://classify.example.com",
    });
    const plist = await readFile(darwinInstalled.unitPath, "utf8");
    expect(plist).not.toContain("CF_ACCESS");
    expect(plist).not.toContain("cf-super-secret-value");
    expect(plist).not.toContain("maru-cf-secret-value");
  });
});

describe("maru service install run from inside its own service", () => {
  it("hands the LaunchAgent reload to a separate process, so the installer is not killed before bootstrap", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const detached: { script: string; logPath: string }[] = [];
    const installed = await installService({
      ...(await mac(home, dataDir, recordingRunner(calls))),
      env: { XPC_SERVICE_NAME: LAUNCHD_LABEL },
      join: "https://classify.example.com",
      detach: (script, logPath) => {
        detached.push({ script, logPath });
      },
    });
    const logPath = join(dataDir, "logs", SERVICE_RESTART_LOG);

    expect(calls.some((call) => call.command === "launchctl")).toBe(false);
    expect(detached).toEqual([{ script: launchdRestartScript("gui/501", installed.unitPath), logPath }]);
    expect((await stat(join(dataDir, "logs"))).isDirectory()).toBe(true);
    expect(installed.summary).toContain(`restart: this runs inside ${LAUNCHD_LABEL}`);
    expect(installed.summary).toContain(logPath);
    expect(installed.summary).not.toContain("enable: launchctl bootstrap");
  });

  it("takes the detached path through device exec, where macOS shows node XPC_SERVICE_NAME=0 but the daemon's marker survives", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const detached: string[] = [];
    const execEnv = runEnvOf({ XPC_SERVICE_NAME: LAUNCHD_LABEL, PATH: "/usr/bin:/bin" });
    expect(execEnv[SERVICE_MARKER]).toBe(LAUNCHD_LABEL);
    const installed = await installService({
      ...(await mac(home, dataDir, recordingRunner(calls))),
      env: { ...execEnv, XPC_SERVICE_NAME: "0" },
      join: "https://classify.example.com",
      detach: (script) => {
        detached.push(script);
      },
    });

    expect(calls.some((call) => call.command === "launchctl")).toBe(false);
    expect(detached).toEqual([launchdRestartScript("gui/501", installed.unitPath)]);
  });

  it("does not mark run environments outside the Maru launchd job", () => {
    expect(runEnvOf({ XPC_SERVICE_NAME: "0", PATH: "/usr/bin" })[SERVICE_MARKER]).toBeUndefined();
    expect(runEnvOf({ XPC_SERVICE_NAME: "application.com.apple.Terminal" })[SERVICE_MARKER]).toBeUndefined();
  });

  it("retries bootstrap in this process while launchd still tears the old job down (error 5)", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const waits: number[] = [];
    const base = recordingRunner(calls);
    let refusals = 2;
    const run: CommandRunner = async (command, args, input) => {
      const result = await base(command, args, input);
      if (command === "launchctl" && args[0] === "bootstrap" && refusals > 0) {
        refusals -= 1;
        return { status: 5, stdout: Buffer.alloc(0), stderr: Buffer.from("Bootstrap failed: 5: Input/output error") };
      }
      return result;
    };
    const installed = await installService({
      ...(await mac(home, dataDir, run)),
      env: { XPC_SERVICE_NAME: "application.com.apple.Terminal" },
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });

    expect(calls.filter((call) => call.command === "launchctl").map((call) => call.args[0])).toEqual(["bootout", "bootstrap", "bootstrap", "bootstrap", "enable"]);
    expect(waits).toEqual([1000, 1000]);
    expect(installed.summary).toContain("enable: launchctl bootstrap gui/501");
  });

  it("gives up after about ten seconds of bootstrap refusals and says so", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const base = recordingRunner(calls);
    const run: CommandRunner = async (command, args, input) => {
      const result = await base(command, args, input);
      if (command === "launchctl" && args[0] === "bootstrap") {
        return { status: 5, stdout: Buffer.alloc(0), stderr: Buffer.from("Bootstrap failed: 5: Input/output error") };
      }
      return result;
    };
    await expect(installService({
      ...(await mac(home, dataDir, run)),
      env: {},
      wait: () => Promise.resolve(),
    })).rejects.toThrow("launchctl bootstrap failed: Bootstrap failed: 5");
    expect(calls.filter((call) => call.command === "launchctl" && call.args[0] === "bootstrap")).toHaveLength(10);
  });

  it("keeps bootout, bootstrap and enable in this process when another launchd job runs it", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const detached: string[] = [];
    await installService({
      ...(await mac(home, dataDir, recordingRunner(calls))),
      env: { XPC_SERVICE_NAME: "application.com.apple.Terminal" },
      detach: (script) => {
        detached.push(script);
      },
    });

    expect(detached).toEqual([]);
    expect(calls.filter((call) => call.command === "launchctl").map((call) => call.args[0])).toEqual(["bootout", "bootstrap", "enable"]);
  });

  it("the reload script waits, boots the job out, retries bootstrap until launchd lets go, then enables it", async () => {
    const { home } = tempHome();
    const bin = join(home, "fake-bin");
    const record = join(home, "launchctl.log");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "sleep"), `#!/bin/sh\necho "sleep $*" >> '${record}'\n`, { mode: 0o755 });
    await writeFile(
      join(bin, "launchctl"),
      [
        "#!/bin/sh",
        `echo "launchctl $*" >> '${record}'`,
        `if [ "$1" = bootstrap ] && [ "$(grep -c '^launchctl bootstrap' '${record}')" -lt 3 ]; then exit 5; fi`,
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const plist = join(home, "Library", "LaunchAgents", "it's.plist");
    const code = await runScript(launchdRestartScript("gui/501", plist), `${bin}:/usr/bin:/bin`);

    expect(code).toBe(0);
    expect((await readFile(record, "utf8")).trim().split("\n")).toEqual([
      "sleep 2",
      `launchctl bootout gui/501/${LAUNCHD_LABEL}`,
      `launchctl bootstrap gui/501 ${plist}`,
      "sleep 1",
      `launchctl bootstrap gui/501 ${plist}`,
      "sleep 1",
      `launchctl bootstrap gui/501 ${plist}`,
      `launchctl enable gui/501/${LAUNCHD_LABEL}`,
    ]);
  });

  it("leaves a running systemd unit alone, because enable --now never stops it", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    await installService({
      ...options(home, dataDir, recordingRunner(calls), { env: { INVOCATION_ID: "test-invocation" } }),
      join: "https://classify.example.com",
    });

    expect(calls.map((call) => [call.command, ...call.args])).toEqual([
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "--now", SYSTEMD_UNIT],
      ["loginctl", "show-user", "test-box", "-p", "Linger", "--value"],
      ["loginctl", "enable-linger", "test-box"],
    ]);
  });
});

describe("lingering after maru service install", () => {
  it("turns lingering on and does not warn", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const installed = await installService({ ...options(home, dataDir, recordingRunner(calls)), user: "test-box" });
    expect(installed.warnings).toEqual([]);
    expect(calls.map((call) => [call.command, ...call.args]).filter(([command]) => command === "loginctl")).toEqual([
      ["loginctl", "show-user", "test-box", "-p", "Linger", "--value"],
      ["loginctl", "enable-linger", "test-box"],
    ]);
  });

  it("leaves lingering alone when it is already on", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const inner = recordingRunner(calls);
    const runner: CommandRunner = async (command, args, input) => {
      const result = await inner(command, args, input);
      return command === "loginctl" && args[0] === "show-user" ? { ...result, stdout: Buffer.from("yes\n") } : result;
    };
    const installed = await installService({ ...options(home, dataDir, runner), user: "test-box" });
    expect(installed.warnings).toEqual([]);
    expect(calls.some((call) => call.args[0] === "enable-linger")).toBe(false);
  });

  it("warns with the command when lingering cannot be turned on, and still installs", async () => {
    const { home, dataDir } = tempHome();
    const calls: Call[] = [];
    const inner = recordingRunner(calls);
    const runner: CommandRunner = async (command, args, input) =>
      command === "loginctl" ? { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("denied") } : inner(command, args, input);
    const installed = await installService({ ...options(home, dataDir, runner), user: "test-box" });
    expect(installed.warnings).toEqual([
      "Classify stops when you sign out of this computer. Run: sudo loginctl enable-linger test-box",
    ]);
    expect(installed.summary).toContain("warning: Classify stops when you sign out of this computer. Run: sudo loginctl enable-linger test-box");
  });

  it("warns when loginctl is missing", async () => {
    const { home, dataDir } = tempHome();
    const inner = recordingRunner([]);
    const runner: CommandRunner = async (command, args, input) => {
      if (command === "loginctl") throw new Error("spawn loginctl ENOENT");
      return inner(command, args, input);
    };
    const installed = await installService({ ...options(home, dataDir, runner), user: "test-box" });
    expect(installed.warnings).toHaveLength(1);
  });
});

function runScript(script: string, path: string): Promise<number> {
  return new Promise((done) => {
    execFile("/bin/sh", ["-c", script], { env: { PATH: path } }, (error) => {
      done(error === null ? 0 : typeof error.code === "number" ? error.code : 1);
    });
  });
}
