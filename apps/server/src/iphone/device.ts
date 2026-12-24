import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { IPHONE_CHECK_STATUSES, isPlainObject, type DeviceResult } from "@chaeyn/classify-protocol";
import { ensureScratchDir } from "../daemon/paths.js";
import type { CommandRunner } from "../desktop/runner.js";
import type { DeviceRequestHandlers } from "../join/requests.js";
import { MethodError } from "../protocol/errors.js";
import type { FetchLike } from "../providers/types.js";
import { imagePayload, tooLargeText } from "../tools/image-file.js";
import { REFUSED_TEXT, REFUSED_TOOLS, iphoneTool } from "./tools.js";

export type IphoneAccess = DeviceResult<"iphone.access">;
export type IphoneCheck = IphoneAccess["checks"][number];
export type IphoneCallResult = DeviceResult<"iphone.call">;
export type IphoneWaiting = (check: string) => void;
type IphoneLog = (level: "info" | "error", event: string, fields: Readonly<Record<string, string | number>>) => void;

export interface IphoneDevice {
  access(waiting?: IphoneWaiting): Promise<IphoneAccess>;
  call(tool: string, args: unknown, chunk?: (data: string) => void): Promise<IphoneCallResult>;
}

interface IphoneDeviceOptions {
  readonly dataDir: string;
  readonly run?: CommandRunner;
  readonly fetch?: FetchLike;
  readonly platform?: NodeJS.Platform;
  readonly log?: IphoneLog;
  readonly pollMs?: number;
  readonly waitMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly releases?: Partial<Record<NodeJS.Platform, IphRelease>>;
}

export const IPH_VERSION = "v0.1.10";

interface IphRelease {
  readonly asset: string;
  readonly sha256: string;
  readonly binary: string;
  readonly extract: readonly string[];
}

const IPH_RELEASES: Partial<Record<NodeJS.Platform, IphRelease>> = {
  darwin: {
    asset: "iph-macos-universal.tar.gz",
    sha256: "08a1c001a137612ac9b88ae5448c5be04a1cabf6f2404ef0ab9cd617a64d0dd0",
    binary: "iph",
    extract: ["-xzf"],
  },
  win32: {
    asset: "iph-windows-x86_64.zip",
    sha256: "f0ccfb72c3c44aa388c50499a96211c0e935c0dada61a61dd7638e7dd7ae50e9",
    binary: "iph.exe",
    extract: ["-xf"],
  },
};

const RELEASE_BASE = `https://github.com/HyunSeob/iphone-cli/releases/download/${IPH_VERSION}`;
const TEXT_MAX = 100_000;
const CHUNK = 699_052;
const POLL_MS = 3_000;
const WAIT_MS = 240_000;
const RUN_MS = 150_000;
const PERSON_CHECKS: ReadonlySet<string> = new Set(["pairing", "connection", "developer_mode", "screen_unlocked"]);
const NO_PHONE_ACTION = "Connect the iPhone to this computer by USB, unlock it, and tap Trust on it.";

function iphRunner(command: string, args: readonly string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { shell: false, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, IPH_LANG: "en" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(stdin ?? "");
  });
}

export function createIphoneDevice(options: IphoneDeviceOptions): IphoneDevice {
  const run = options.run ?? iphRunner;
  const platform = options.platform ?? process.platform;
  const log = options.log ?? (() => undefined);
  const pollMs = options.pollMs ?? POLL_MS;
  const waitMs = options.waitMs ?? WAIT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let installing: Promise<string> | null = null;
  const release = (): IphRelease => {
    const found = (options.releases ?? IPH_RELEASES)[platform];
    if (found === undefined) throw new MethodError("unavailable", "The iPhone connection needs a Mac or a Windows computer, and this device is neither.");
    return found;
  };
  const binary = (): Promise<string> => {
    const chosen = release();
    installing ??= install(chosen).catch((error: unknown) => {
      installing = null;
      throw error;
    });
    return installing;
  };
  const install = async (chosen: IphRelease): Promise<string> => {
    const folder = join(options.dataDir, "tools", "iph", IPH_VERSION);
    const target = join(folder, chosen.binary);
    if (await isFile(target)) return target;
    const started = Date.now();
    try {
      await mkdir(folder, { recursive: true });
      const work = await mkdtemp(join(folder, "install-"));
      try {
        const response = await (options.fetch ?? fetch)(`${RELEASE_BASE}/${chosen.asset}`);
        if (!response.ok) throw new MethodError("unavailable", `Could not download iph ${IPH_VERSION}. Check the internet connection of this computer, then try again.`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== chosen.sha256) {
          throw new MethodError("unavailable", `The iph ${IPH_VERSION} download did not match its checksum, so it was not installed.`);
        }
        const archive = join(work, chosen.asset);
        await writeFile(archive, bytes);
        const unpacked = await run("tar", [...chosen.extract, archive, "-C", work]);
        if (unpacked.code !== 0) throw new MethodError("internal", `Could not unpack iph ${IPH_VERSION}.`);
        const found = await firstFile([join(work, "iph", chosen.binary), join(work, chosen.binary)]);
        if (found === null) throw new MethodError("internal", `The iph ${IPH_VERSION} download has no ${chosen.binary}.`);
        await chmod(found, 0o755);
        await rename(found, target);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
      log("info", "iphone-install", { version: IPH_VERSION, ms: Date.now() - started, ok: "yes" });
      return target;
    } catch (error) {
      log("error", "iphone-install", { version: IPH_VERSION, ms: Date.now() - started, ok: "no" });
      throw error;
    }
  };
  const mcp = async (tool: string, args: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> => {
    const iph = await binary();
    const started = Date.now();
    const stdin = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "classify", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: `iph_${tool}`, arguments: args } },
    ]
      .map((message) => JSON.stringify(message))
      .join("\n");
    let output;
    try {
      output = await run(iph, ["mcp", "--tools", tool], `${stdin}\n`);
    } catch (error) {
      log("error", "iphone-helper", { tool, ms: Date.now() - started, ok: "no" });
      throw error;
    }
    const answer = envelopeOf(output.stdout);
    log(answer === null ? "error" : "info", "iphone-helper", { tool, ms: Date.now() - started, ok: answer?.["ok"] === true ? "yes" : "no" });
    if (answer === null) throw new MethodError("internal", "iph on this computer did not answer.");
    return answer;
  };
  const doctor = async (fixWifi: boolean): Promise<IphoneAccess> => reportOf(await mcp("doctor", { no_touch_test: true, fix_wifi: fixWifi }));
  return {
    async access(waiting) {
      release();
      const started = Date.now();
      let report = await doctor(false);
      let waited: string | null = null;
      for (;;) {
        const step = personStep(report);
        if (step === null || Date.now() - started >= waitMs) break;
        if (waited !== step.check) log("info", "iphone-wait", { check: step.check, ms: Date.now() - started });
        waited = step.check;
        waiting?.(step.check);
        await sleep(pollMs);
        report = await doctor(false);
      }
      if (report.ready && report.connection === "usb" && report.checks.some((check) => check.check === "wifi" && check.status !== "ok")) {
        report = await doctor(true);
        log("info", "iphone-wifi", { ok: report.checks.some((check) => check.check === "wifi" && check.status === "ok") ? "yes" : "no" });
      }
      return report;
    },
    async call(tool, args, chunk) {
      release();
      if (REFUSED_TOOLS.has(tool)) return { ok: false, text: REFUSED_TEXT, image: null };
      const entry = iphoneTool(tool);
      if (entry === undefined) return { ok: false, text: "This connection has no tool with that name.", image: null };
      const given = isPlainObject(args) ? args : {};
      const picked = Object.fromEntries(entry.fields.filter((field) => given[field] !== undefined).map((field) => [field, given[field]]));
      if (entry.iph === "devices") return devices(run, await binary());
      if (entry.iph !== "screenshot") {
        const answer = await mcp(entry.iph, picked);
        return { ok: answer["ok"] === true, text: clip(JSON.stringify(withoutElapsed(answer))), image: null };
      }
      const folder = await mkdtemp(join(await ensureScratchDir(options.dataDir, "iphone"), "shot-"));
      try {
        const path = join(folder, "screen.png");
        const answer = await mcp("screenshot", { path });
        if (answer["ok"] !== true) return { ok: false, text: clip(JSON.stringify(withoutElapsed(answer))), image: null };
        const image = imagePayload(await readFile(path));
        if (image.kind === "too-large") return { ok: false, text: tooLargeText(image.bytes), image: null };
        if (image.kind !== "image" || image.mediaType !== "image/png") return { ok: false, text: "iph did not write a PNG screenshot.", image: null };
        for (let index = 0; index < image.data.length; index += CHUNK) chunk?.(image.data.slice(index, index + CHUNK));
        return { ok: true, text: `Screenshot of the iPhone's screen (PNG, ${String(image.bytes)} bytes).`, image: "image/png" };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

async function devices(run: CommandRunner, iph: string): Promise<IphoneCallResult> {
  const output = await run(iph, ["devices"]);
  const answer = envelopeOf(output.stdout);
  if (answer === null) throw new MethodError("internal", "iph on this computer did not answer.");
  return { ok: answer["ok"] === true, text: clip(JSON.stringify(withoutElapsed(answer))), image: null };
}

function envelopeOf(stdout: string): Record<string, unknown> | null {
  for (const line of stdout.split("\n")) {
    const message = parseJson(line);
    if (!isPlainObject(message) || message["id"] !== 2) continue;
    const error = message["error"];
    if (isPlainObject(error)) return { ok: false, outcome: "not_sent", error: { code: "mcp", message: typeof error["message"] === "string" ? error["message"] : "" } };
    const result = message["result"];
    const content = isPlainObject(result) && Array.isArray(result["content"]) ? (result["content"][0] as unknown) : null;
    const text = isPlainObject(content) && typeof content["text"] === "string" ? content["text"] : null;
    const parsed = text === null ? null : parseJson(text);
    return isPlainObject(parsed) ? parsed : null;
  }
  const whole = parseJson(stdout);
  return isPlainObject(whole) ? whole : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.trim()) as unknown;
  } catch {
    return null;
  }
}

function reportOf(answer: Record<string, unknown>): IphoneAccess {
  const raw = Array.isArray(answer["checks"]) ? answer["checks"] : [];
  const checks: IphoneCheck[] = [];
  for (const item of raw.slice(0, 32)) {
    if (!isPlainObject(item) || typeof item["check"] !== "string" || !/^[a-z_]{1,64}$/.test(item["check"])) continue;
    const status = IPHONE_CHECK_STATUSES.find((value) => value === item["status"]) ?? "info";
    const action = typeof item["user_action"] === "string" ? item["user_action"].slice(0, 2000) : null;
    checks.push({ check: item["check"], status, required: item["required"] === true, action });
  }
  if (checks.length === 0) {
    const error = isPlainObject(answer["error"]) ? answer["error"] : {};
    const hint = typeof error["hint"] === "string" && error["code"] !== "no_device" ? error["hint"].slice(0, 2000) : NO_PHONE_ACTION;
    return { ready: false, connection: null, checks: [{ check: "connection", status: "fail", required: true, action: hint }] };
  }
  const ready = checks.every((check) => !check.required || check.status === "ok" || (check.check === "touch_input" && check.status === "skipped"));
  const connection = answer["connection"] === "usb" || answer["connection"] === "wifi" ? answer["connection"] : null;
  return { ready, connection, checks };
}

function personStep(report: IphoneAccess): IphoneCheck | null {
  const failing = report.checks.find((check) => check.required && check.status === "fail");
  return failing !== undefined && PERSON_CHECKS.has(failing.check) ? failing : null;
}

function withoutElapsed(answer: Record<string, unknown>): Record<string, unknown> {
  const { elapsed_ms: _elapsed, udid: _udid, ...rest } = answer;
  return rest;
}

function clip(text: string): string {
  return text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX - 40)} … (cut at ${String(TEXT_MAX)} characters)`;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function firstFile(paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    if (await isFile(path)) return path;
  }
  return null;
}

export function iphoneRequestHandlers(device: IphoneDevice): DeviceRequestHandlers {
  return {
    "iphone.access": (_params, context) =>
      device.access((check) => {
        context.part({ waiting: check });
      }),
    "iphone.call": (params, context) =>
      device.call(params.tool, params.arguments, (data) => {
        context.part({ data });
      }),
  };
}
