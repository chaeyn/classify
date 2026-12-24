import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DaemonError } from "../daemon/errors.js";
import { DIRECTORY_MODE } from "../daemon/paths.js";
import type { CommandRunner } from "../secrets/command.js";

const HELPER_BUNDLE_ID = "com.chaeyn.maru.server";
export const DESKTOP_BUNDLE_ID = "com.chaeyn.maru";
export const HELPER_NAME = "Maru Server";

const ICON = fileURLToPath(new URL("../../assets/icon.png", import.meta.url));

const PLIST = fileURLToPath(new URL("../../assets/classify-server-Info.plist", import.meta.url));

const DEVELOPER_ID_REQUIREMENT = [
  `identifier "${HELPER_BUNDLE_ID}"`,
  "anchor apple generic",
  "certificate 1[field.1.2.840.113635.100.6.2.6]",
  "certificate leaf[field.1.2.840.113635.100.6.1.13]",
].join(" and ");

interface HelperApp {
  readonly bundlePath: string;
  readonly executable: string;
  readonly kind: "shipped" | "ad hoc";
  readonly replacedAdHoc: boolean;
  readonly from?: string;
}

function helperAppPath(home: string): string {
  return join(home, "Library", "Application Support", "Maru", `${HELPER_NAME}.app`);
}

function shippedHelperCandidates(home: string): readonly string[] {
  return ["/Applications", join(home, "Applications")].flatMap((dir) =>
    ["Classify.app", "Maru.app"].map((app) => join(dir, app, "Contents", "Resources", `${HELPER_NAME}.app`)),
  );
}

export async function installHelperApp(options: {
  readonly home: string;
  readonly nodePath: string;
  readonly run: CommandRunner;
  readonly icon?: string;
  readonly shipped?: readonly string[];
}): Promise<HelperApp> {
  const bundlePath = helperAppPath(options.home);
  const shipped = await findShipped(options.shipped ?? shippedHelperCandidates(options.home), options.run);
  if (shipped !== undefined) return copyShipped(shipped, bundlePath);
  return buildAdHoc(bundlePath, options);
}

async function findShipped(candidates: readonly string[], runner: CommandRunner): Promise<string | undefined> {
  for (const candidate of candidates) {
    try {
      await stat(join(candidate, "Contents", "MacOS", HELPER_NAME));
    } catch {
      continue;
    }
    const verified = await runner("codesign", ["--verify", "--strict", "--deep", `--test-requirement==${DEVELOPER_ID_REQUIREMENT}`, candidate]);
    if (verified.status === 0) return candidate;
  }
  return undefined;
}

async function copyShipped(source: string, bundlePath: string): Promise<HelperApp> {
  const executable = join(bundlePath, "Contents", "MacOS", HELPER_NAME);
  const stampPath = shippedStampPath(bundlePath);
  const stamp = `${await fileHash(join(source, "Contents", "MacOS", HELPER_NAME))}\n`;
  const from = basename(dirname(dirname(dirname(source))));
  if (await isCurrent(executable, stampPath, stamp)) return { bundlePath, executable, kind: "shipped", replacedAdHoc: false, from };
  const replacedAdHoc = await exists(join(bundlePath, "Contents", "Resources", NODE_STAMP));
  await rm(bundlePath, { recursive: true, force: true });
  await mkdir(dirname(bundlePath), { recursive: true, mode: DIRECTORY_MODE });
  await cp(source, bundlePath, { recursive: true, verbatimSymlinks: true });
  await writeFile(stampPath, stamp);
  return { bundlePath, executable, kind: "shipped", replacedAdHoc, from };
}

async function buildAdHoc(
  bundlePath: string,
  options: { readonly nodePath: string; readonly run: CommandRunner; readonly icon?: string },
): Promise<HelperApp> {
  const executable = join(bundlePath, "Contents", "MacOS", HELPER_NAME);
  const stamp = await nodeStamp(options.nodePath);
  const stampPath = join(bundlePath, "Contents", "Resources", NODE_STAMP);
  if (await isCurrent(executable, stampPath, stamp)) return { bundlePath, executable, kind: "ad hoc", replacedAdHoc: false };
  await rm(shippedStampPath(bundlePath), { force: true });

  await rm(bundlePath, { recursive: true, force: true });
  const macos = join(bundlePath, "Contents", "MacOS");
  const resources = join(bundlePath, "Contents", "Resources");
  await mkdir(macos, { recursive: true, mode: DIRECTORY_MODE });
  await mkdir(resources, { recursive: true, mode: DIRECTORY_MODE });
  await copyFile(options.nodePath, executable);
  await chmod(executable, 0o755);
  await copyFile(PLIST, join(bundlePath, "Contents", "Info.plist"));
  const icns = await run(options.run, "sips", ["-s", "format", "icns", options.icon ?? ICON, "--out", join(resources, "AppIcon.icns")], false);
  if (!icns) await rm(join(resources, "AppIcon.icns"), { force: true });
  await run(options.run, "codesign", ["--force", "--sign", "-", "--identifier", HELPER_BUNDLE_ID, bundlePath], true);
  await writeFile(stampPath, stamp);
  return { bundlePath, executable, kind: "ad hoc", replacedAdHoc: false };
}

async function run(runner: CommandRunner, command: string, args: readonly string[], required: boolean): Promise<boolean> {
  const result = await runner(command, args);
  if (result.status === 0) return true;
  if (required) {
    const detail = result.stderr.toString("utf8").trim();
    throw new DaemonError("refused", `${command} failed while building ${HELPER_NAME}.app${detail.length > 0 ? `: ${detail}` : ""}`);
  }
  return false;
}

async function nodeStamp(nodePath: string): Promise<string> {
  const info = await stat(nodePath);
  return `${nodePath}\n${String(info.size)}\n${String(info.mtimeMs)}\n`;
}

async function isCurrent(executable: string, stampPath: string, stamp: string): Promise<boolean> {
  try {
    await stat(executable);
    return (await readFile(stampPath, "utf8")) === stamp;
  } catch {
    return false;
  }
}

const NODE_STAMP = "node.stamp";

function shippedStampPath(bundlePath: string): string {
  return join(dirname(bundlePath), `${HELPER_NAME}.shipped`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function fileHash(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
