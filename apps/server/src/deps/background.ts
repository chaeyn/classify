import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureScratchDir } from "../daemon/paths.js";
import { CUA_DRIVER_INSTALL, CUA_DRIVER_INSTALLER, CUA_DRIVER_PIN, pinnedRelease, type InstallerFile } from "../desktop/mac-pin.js";
import { cuaDriverRoute, cuaRunner, type CuaDriverSource } from "../desktop/cua-bundled.js";
import type { CommandResult, CommandRunner } from "../desktop/runner.js";

type DepId = "tmux" | "cua-driver";

type DepState = "present" | "installing" | "installed" | "failed" | "manual";

interface DepRow {
  readonly id: DepId;
  readonly version: string | null;
  readonly state: DepState;
  readonly reason: string | null;
  readonly command: string | null;
  readonly bundled?: true;
}

interface DepsStatus {
  readonly updatedAt: string;
  readonly enabled: boolean;
  readonly tools: readonly DepRow[];
}

export interface BackgroundDepsOptions {
  readonly dataDir: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly run?: CommandRunner;
  readonly cuaSource?: () => Promise<CuaDriverSource>;
  readonly recheckMs?: number;
  readonly download?: (url: string) => Promise<Uint8Array>;
  readonly installer?: { readonly baseUrl: string; readonly files: readonly InstallerFile[] };
  readonly uid?: number | null;
  readonly now?: () => Date;
  readonly log?: (level: "info" | "error", event: string, fields: Readonly<Record<string, string | number>>) => void;
  readonly signal?: AbortSignal;
}

const DEPS_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

const LINUX_INSTALL: Readonly<Record<string, readonly string[]>> = {
  "apt-get": ["apt-get", "install", "-y", "tmux"],
  dnf: ["dnf", "install", "-y", "tmux"],
  pacman: ["pacman", "-S", "--noconfirm", "tmux"],
  zypper: ["zypper", "install", "-y", "tmux"],
};

const TOOL_PATH = '"$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"';

function depsDir(dataDir: string): string {
  return join(dataDir, "deps");
}

function depsStatusPath(dataDir: string): string {
  return join(depsDir(dataDir), "status.json");
}

export function depsSettingsPath(dataDir: string): string {
  return join(depsDir(dataDir), "settings.json");
}

export async function backgroundDepsEnabled(dataDir: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const flag = env["MARU_NO_DEPS"]?.trim();
  if (flag !== undefined && flag !== "" && flag !== "0") return false;
  try {
    const parsed = JSON.parse(await readFile(depsSettingsPath(dataDir), "utf8")) as unknown;
    return !(typeof parsed === "object" && parsed !== null && (parsed as Record<string, unknown>)["background"] === false);
  } catch {
    return true;
  }
}

export async function readDepsStatus(dataDir: string): Promise<DepsStatus | null> {
  try {
    return JSON.parse(await readFile(depsStatusPath(dataDir), "utf8")) as DepsStatus;
  } catch {
    return null;
  }
}

export function startBackgroundDeps(options: BackgroundDepsOptions): Promise<DepsStatus> {
  const installer = new Installer(options);
  const done = installer.run();
  const every = options.recheckMs ?? 0;
  if (every > 0) {
    void done.then(() => {
      installer.watchCua(every);
    });
  }
  return done;
}

class Installer {
  private readonly platform: NodeJS.Platform;
  private readonly run_: CommandRunner;
  private rows: DepRow[] = [];
  private enabled = true;
  private cuaSeen: string | null = null;
  private readonly options: BackgroundDepsOptions;

  constructor(options: BackgroundDepsOptions) {
    this.options = options;
    this.platform = options.platform ?? process.platform;
    this.run_ = options.run ?? cuaRunner(timedRunner, cuaDriverRoute);
  }

  async run(): Promise<DepsStatus> {
    this.enabled = await backgroundDepsEnabled(this.options.dataDir, this.options.env);
    if (!this.enabled) return this.write();
    const steps: readonly (() => Promise<void>)[] = [() => this.tmux(), ...(this.platform === "darwin" ? [() => this.cua()] : [])];
    for (const step of steps) {
      if (this.options.signal?.aborted === true) break;
      try {
        await step();
      } catch {
        continue;
      }
    }
    return this.write();
  }

  private async tmux(): Promise<void> {
    if (this.platform !== "darwin" && this.platform !== "linux") return;
    const found = await this.tmuxVersion();
    if (found !== null) return this.settle({ id: "tmux", version: found, state: "present", reason: null, command: null }, "present");
    const plan = await this.tmuxPlan();
    if (plan.kind === "manual") {
      return this.settle({ id: "tmux", version: null, state: "manual", reason: plan.reason, command: plan.command }, "manual");
    }
    await this.set({ id: "tmux", version: null, state: "installing", reason: null, command: plan.command });
    const ran = await this.capture(plan.file, plan.args);
    const after = ran.code === 0 ? await this.tmuxVersion() : null;
    if (after !== null) return this.settle({ id: "tmux", version: after, state: "installed", reason: null, command: null }, "installed");
    const reason = ran.code === 0 ? "tmux is still missing after the install." : `The install command exited with code ${String(ran.code)}.`;
    return this.settle({ id: "tmux", version: null, state: "failed", reason, command: plan.command }, "failed");
  }

  private async tmuxPlan(): Promise<
    | { readonly kind: "run"; readonly file: string; readonly args: readonly string[]; readonly command: string }
    | { readonly kind: "manual"; readonly reason: string; readonly command: string | null }
  > {
    if (this.platform === "darwin") {
      const brew = (await this.shell('command -v brew')).stdout.trim();
      if (brew === "") return { kind: "manual", reason: "Homebrew is not installed, so tmux needs a person to install it.", command: "brew install tmux" };
      return { kind: "run", file: brew, args: ["install", "tmux"], command: "brew install tmux" };
    }
    let manager: string | null = null;
    for (const candidate of Object.keys(LINUX_INSTALL)) {
      if ((await this.shell(`command -v ${candidate}`)).stdout.trim() !== "") {
        manager = candidate;
        break;
      }
    }
    const install = manager === null ? undefined : LINUX_INSTALL[manager];
    if (install === undefined) return { kind: "manual", reason: "No supported package manager was found. Install tmux with your package manager.", command: null };
    const command = `sudo ${install.join(" ")}`;
    if (this.uid() === 0) return { kind: "run", file: install[0] ?? "", args: install.slice(1), command: install.join(" ") };
    const sudo = await this.capture("sudo", ["-n", "true"]);
    if (sudo.code !== 0) return { kind: "manual", reason: "Installing tmux needs sudo with a password, so it was not run in the background.", command };
    return { kind: "run", file: "sudo", args: ["-n", ...install], command };
  }

  watchCua(everyMs: number): void {
    if (this.platform !== "darwin" || !this.enabled || this.options.signal?.aborted === true) return;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void this.recheckCua().finally(() => {
        busy = false;
      });
    }, everyMs);
    timer.unref();
    this.options.signal?.addEventListener("abort", () => {
      clearInterval(timer);
    });
  }

  private async recheckCua(): Promise<void> {
    try {
      if (this.options.signal?.aborted === true) return;
      if (describeSource(await this.cuaSource()) === this.cuaSeen) return;
      await this.cua();
    } catch {
      return;
    }
  }

  private cuaSource(): Promise<CuaDriverSource> {
    return (this.options.cuaSource ?? cuaDriverRoute.source)();
  }

  private async cua(): Promise<void> {
    const source = await this.cuaSource();
    this.cuaSeen = describeSource(source);
    const before = await this.cuaVersion();
    if (source.kind === "bundled") {
      if (before.pinned) {
        return this.settle({ id: "cua-driver", version: before.release, state: "present", reason: null, command: null, bundled: true }, "bundled", CUA_DRIVER_PIN);
      }
      const reason = `The cua-driver bundled with Classify reports ${before.release ?? "no version"}, not ${CUA_DRIVER_PIN}. Reinstall Classify.`;
      return this.settle({ id: "cua-driver", version: before.release, state: "failed", reason, command: null, bundled: true }, "failed", CUA_DRIVER_PIN);
    }
    if (before.pinned) return this.settle({ id: "cua-driver", version: before.release, state: "present", reason: null, command: null }, "present", CUA_DRIVER_PIN);
    await this.set({ id: "cua-driver", version: before.release, state: "installing", reason: null, command: CUA_DRIVER_INSTALL });
    const failed = (reason: string, version: string | null) =>
      this.settle({ id: "cua-driver", version, state: "failed", reason, command: CUA_DRIVER_INSTALL }, "failed", CUA_DRIVER_PIN);
    const dir = await mkdtemp(join(await ensureScratchDir(this.options.dataDir, "deps"), "classify-cua-installer-"));
    try {
      const rejected = await this.fetchPinnedInstaller(dir);
      if (rejected !== null) {
        await failed(rejected, before.release);
        return;
      }
      const ran = await this.capture("/usr/bin/env", [`CUA_DRIVER_RS_VERSION=${CUA_DRIVER_PIN}`, "/bin/bash", join(dir, "install.sh")]);
      const after = await this.cuaVersion();
      if (ran.code === 0 && after.pinned) {
        await this.settle({ id: "cua-driver", version: after.release, state: "installed", reason: null, command: null }, "installed", CUA_DRIVER_PIN);
        return;
      }
      await failed(
        ran.code !== 0
          ? `The cua-driver ${CUA_DRIVER_PIN} installer exited with code ${String(ran.code)}.`
          : `cua-driver reports ${after.release ?? "no version"} after the install, not ${CUA_DRIVER_PIN}.`,
        after.release,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async fetchPinnedInstaller(dir: string): Promise<string | null> {
    const download = this.options.download ?? httpDownload;
    const installer = this.options.installer ?? CUA_DRIVER_INSTALLER;
    for (const file of installer.files) {
      let bytes: Uint8Array;
      try {
        bytes = await download(`${installer.baseUrl}/${file.name}`);
      } catch {
        return `Could not download ${file.name} of the cua-driver ${CUA_DRIVER_PIN} installer, so nothing was installed.`;
      }
      if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
        return `${file.name} of the cua-driver ${CUA_DRIVER_PIN} installer does not match its pinned SHA-256, so nothing was installed.`;
      }
      await writeFile(join(dir, file.name), bytes, { mode: 0o600 });
    }
    return null;
  }

  private async tmuxVersion(): Promise<string | null> {
    const ran = await this.shell("tmux -V");
    return ran.code === 0 ? (/\b(\d+(?:\.\d+)*[a-z]?)\b/.exec(ran.stdout)?.[1] ?? "unknown") : null;
  }

  private async cuaVersion(): Promise<{ readonly release: string | null; readonly pinned: boolean }> {
    const ran = await this.capture("cua-driver", ["--version"]);
    return pinnedRelease(ran.code === 0 ? ran.stdout : "");
  }

  private shell(script: string): Promise<CommandResult> {
    return this.capture("/bin/sh", ["-c", `PATH=${TOOL_PATH}; export PATH; ${script}`]);
  }

  private async capture(command: string, args: readonly string[]): Promise<CommandResult> {
    try {
      return await this.run_(command, args);
    } catch {
      return { code: 127, stdout: "", stderr: "" };
    }
  }

  private uid(): number | null {
    if (this.options.uid !== undefined) return this.options.uid;
    return typeof process.getuid === "function" ? process.getuid() : null;
  }

  private settle(row: DepRow, result: string, version?: string): Promise<void> {
    this.options.log?.(row.state === "failed" ? "error" : "info", "deps-install", {
      tool: row.id,
      version: version ?? row.version ?? "unknown",
      result,
    });
    return this.set(row);
  }

  private async set(row: DepRow): Promise<void> {
    this.rows = [...this.rows.filter((entry) => entry.id !== row.id), row];
    await this.write();
  }

  private async write(): Promise<DepsStatus> {
    const status: DepsStatus = {
      updatedAt: (this.options.now ?? (() => new Date()))().toISOString(),
      enabled: this.enabled,
      tools: this.rows,
    };
    try {
      await mkdir(depsDir(this.options.dataDir), { recursive: true, mode: 0o700 });
      const path = depsStatusPath(this.options.dataDir);
      const temp = `${path}.tmp`;
      await writeFile(temp, JSON.stringify(status), { mode: 0o600 });
      await rename(temp, path);
    } catch {
      return status;
    }
    return status;
  }
}

const describeSource = (source: CuaDriverSource): string => (source.kind === "bundled" ? `bundled:${source.path}` : "installed");

const httpDownload = async (url: string): Promise<Uint8Array> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return new Uint8Array(await response.arrayBuffer());
};

const timedRunner: CommandRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: DEPS_INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error === null ? 0 : (error as NodeJS.ErrnoException & { code?: unknown }).code;
      resolve({ code: typeof code === "number" ? code : code === "ENOENT" ? 127 : 1, stdout, stderr });
    });
  });
