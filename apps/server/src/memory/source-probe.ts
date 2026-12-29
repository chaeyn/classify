import { execFile } from "node:child_process";
import { access, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { DeviceResult, MemoryProviderKind } from "@chaeyn/classify-protocol";
import type { ExternalWorld } from "./external-scan.js";

export interface ProbeCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
}

export interface SourceProbeDeps {
  readonly pathExists?: (path: string) => Promise<boolean>;
  readonly readText?: (path: string) => Promise<string | null>;
  readonly runCommand?: (command: string, args: readonly string[]) => Promise<ProbeCommandResult>;
  readonly findOnPath?: (binary: string) => Promise<string | null>;
}

const PROBE_TIMEOUT_MS = 5_000;

export async function probeSourceProviders(
  world: ExternalWorld,
  deps: SourceProbeDeps = {},
): Promise<DeviceResult<"memory.source.probe">> {
  const pathExists = deps.pathExists ?? lstatExists;
  const readText = deps.readText ?? defaultReadText;
  const runCommand = deps.runCommand ?? ((command, args) => defaultRunCommand(world, command, args));
  const findOnPath = deps.findOnPath ?? ((binary) => defaultFindOnPath(world, binary));
  const home = worldHome(world);
  const platform = world.platform ?? process.platform;
  const aside = await probeAside(world, { pathExists, readText, runCommand, findOnPath, home, platform });
  const obsidian = await probeObsidian({ pathExists, readText, runCommand, findOnPath, home, platform });
  return {
    kinds: [
      aside,
      obsidian,
      { kind: "folder", available: true, version: null, reason: null },
      { kind: "file", available: true, version: null, reason: null },
    ],
  };
}

async function probeAside(
  world: ExternalWorld,
  deps: {
    readonly pathExists: (path: string) => Promise<boolean>;
    readonly readText: (path: string) => Promise<string | null>;
    readonly runCommand: (command: string, args: readonly string[]) => Promise<ProbeCommandResult>;
    readonly findOnPath: (binary: string) => Promise<string | null>;
    readonly home: string;
    readonly platform: NodeJS.Platform;
  },
): Promise<MemoryProviderKind> {
  if (deps.platform === "darwin") {
    const candidates =
      world.asideInfoPaths !== undefined
        ? world.asideInfoPaths
        : ["/Applications/Aside.app/Contents/Info.plist", join(deps.home, "Applications", "Aside.app", "Contents", "Info.plist")];
    for (const infoPath of candidates) {
      if (!(await deps.pathExists(infoPath))) continue;
      const version = await plistVersion(deps.readText, infoPath);
      if (version !== null) return { kind: "aside", available: true, version, reason: null };
      const cliVersion = await commandVersion(deps.runCommand, "aside");
      return { kind: "aside", available: true, version: cliVersion, reason: null };
    }
  }
  const result = await deps.runCommand("aside", ["--version"]);
  if (result.exitCode === 0) {
    return { kind: "aside", available: true, version: parseVersion(result.stdout), reason: null };
  }
  return { kind: "aside", available: false, version: null, reason: "not_installed" };
}

async function probeObsidian(deps: {
  readonly pathExists: (path: string) => Promise<boolean>;
  readonly readText: (path: string) => Promise<string | null>;
  readonly runCommand: (command: string, args: readonly string[]) => Promise<ProbeCommandResult>;
  readonly findOnPath: (binary: string) => Promise<string | null>;
  readonly home: string;
  readonly platform: NodeJS.Platform;
}): Promise<MemoryProviderKind> {
  if (deps.platform !== "darwin" && deps.platform !== "linux") {
    return { kind: "obsidian", available: false, version: null, reason: "device_unsupported" };
  }
  if (deps.platform === "darwin") {
    const bundles = ["/Applications/Obsidian.app", join(deps.home, "Applications", "Obsidian.app")];
    for (const bundle of bundles) {
      if (!(await deps.pathExists(bundle))) continue;
      const version = await plistVersion(deps.readText, join(bundle, "Contents", "Info.plist"));
      return { kind: "obsidian", available: true, version, reason: null };
    }
    const binary = await deps.findOnPath("obsidian");
    if (binary !== null) {
      const version = await commandVersion(deps.runCommand, "obsidian");
      return { kind: "obsidian", available: true, version, reason: null };
    }
    return { kind: "obsidian", available: false, version: null, reason: "not_installed" };
  }
  const binary = await deps.findOnPath("obsidian");
  if (binary !== null) {
    const version = await commandVersion(deps.runCommand, "obsidian");
    return { kind: "obsidian", available: true, version, reason: null };
  }
  if (await deps.pathExists(join(deps.home, ".config", "obsidian", "obsidian.json"))) {
    return { kind: "obsidian", available: true, version: null, reason: null };
  }
  return { kind: "obsidian", available: false, version: null, reason: "not_installed" };
}

async function commandVersion(
  runCommand: (command: string, args: readonly string[]) => Promise<ProbeCommandResult>,
  command: string,
): Promise<string | null> {
  const result = await runCommand(command, ["--version"]);
  if (result.exitCode !== 0) return null;
  return parseVersion(result.stdout);
}

function parseVersion(stdout: string): string | null {
  const first = stdout.split(/\r?\n/u)[0]?.trim() ?? "";
  if (first.length === 0) return null;
  return first.slice(0, 128);
}

async function plistVersion(
  readText: (path: string) => Promise<string | null>,
  infoPath: string,
): Promise<string | null> {
  const plist = await readText(infoPath);
  if (plist === null) return null;
  const match = /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>([^<]+)<\/string>/u.exec(plist);
  const version = match?.[1]?.trim();
  return version !== undefined && version.length > 0 ? version.slice(0, 128) : null;
}

function worldHome(world: ExternalWorld): string {
  const configured = world.home ?? world.env["HOME"];
  return configured !== undefined && configured !== "" ? configured : homedir();
}

async function lstatExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function defaultReadText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

function defaultRunCommand(
  world: ExternalWorld,
  command: string,
  args: readonly string[],
): Promise<ProbeCommandResult> {
  return new Promise<ProbeCommandResult>((resolve) => {
    const env = { ...process.env, ...world.env };
    if (world.home !== undefined && world.home.length > 0) env["HOME"] = world.home;
    execFile(
      command,
      [...args],
      { timeout: PROBE_TIMEOUT_MS, env, windowsHide: true },
      (error, stdout) => {
        const output = stdout;
        if (error !== null) {
          const code = typeof error.code === "number" ? error.code : 1;
          resolve({ exitCode: code, stdout: output });
          return;
        }
        resolve({ exitCode: 0, stdout: output });
      },
    );
  });
}

async function defaultFindOnPath(world: ExternalWorld, binary: string): Promise<string | null> {
  const rawPath = world.env["PATH"] ?? process.env["PATH"] ?? "";
  for (const directory of rawPath.split(delimiter)) {
    if (directory.length === 0) continue;
    const candidate = join(directory, binary);
    try {
      await access(candidate, 1);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}
