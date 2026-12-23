import type { DeviceResult } from "@chaeyn/classify-protocol";
import { cuaFailure, parseCuaReply, refusalCode, type MacReply } from "../desktop/mac-reply.js";
import { CUA_DRIVER_INSTALL, CUA_DRIVER_PIN, pinnedRelease } from "../desktop/mac-pin.js";
import { parseGuide, parsePermissions, parsePermissionTarget } from "../desktop/mac-permissions.js";
import { spawnRunner, type CommandResult, type CommandRunner } from "../desktop/runner.js";
import type { DeviceRequestHandlers } from "../join/requests.js";
import { MAC_TOOLS, macTool, planMacCall } from "./tools.js";
import { parseWindowRows, sameElementToken, type WindowRow } from "./window-rows.js";

export type ComputerStatus = DeviceResult<"computer.status">;
export type ComputerGrant = DeviceResult<"computer.grant">;
export type ComputerCallResult = DeviceResult<"computer.call">;

export interface MacComputer {
  status(): Promise<ComputerStatus>;
  grant(): Promise<ComputerGrant>;
  call(tool: string, args: unknown, chunk?: (data: string) => void): Promise<ComputerCallResult>;
}

interface MacComputerOptions {
  readonly run?: CommandRunner;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => number;
}

const IN_USE_SECONDS = 30;
export const NOT_A_MAC = "Computer use runs on a Mac with cua-driver.";
export const GRANT_STEP = "Open Classify Settings > Devices and press Grant for this Mac, then allow Classify Server (or CuaDriver, for a cua-driver installed on its own) in System Settings > Privacy & Security.";
const TEXT_MAX = 100_000;
const CHUNK = 699_052;
const OWN_INPUT_MS = 2_000;
const WINDOWS_KEPT = 32;
const READS_PER_WINDOW = 4;

type WindowReads = { readonly revision: number | undefined; readonly trees: readonly (readonly WindowRow[])[] };

export function installText(): string {
  return `cua-driver ${CUA_DRIVER_PIN} is not installed on this Mac. Install it with ${CUA_DRIVER_INSTALL}.`;
}

const WRITE_TOOLS = MAC_TOOLS.filter((entry) => entry.effect === "write").map((entry) => entry.name);

export function inUseText(seconds: number): string {
  return `The person used this Mac ${String(seconds)} seconds ago. Ask them before you act, then call this tool again with in_use_ok: true.`;
}

export function inUseNote(seconds: number): string {
  return `The person used this Mac ${String(seconds)} seconds ago. Reading is allowed. Before ${WRITE_TOOLS.join(", ")}, ask them, then pass in_use_ok: true.`;
}

function grantStepText(target?: string | null): string {
  if (target === "Classify Server" || target === "Maru Server" || target === "CuaDriver") {
    return `Open Classify Settings > Devices and press Grant for this Mac, then allow ${target} in System Settings > Privacy & Security.`;
  }
  if (target !== null && target !== undefined && target !== "") {
    return `Open Classify Settings > Devices and press Grant for this Mac, then allow ${target} in System Settings > Privacy & Security (or run classify service install so permissions belong to Classify Server).`;
  }
  return GRANT_STEP;
}

export function statusReason(
  status: Pick<ComputerStatus, "pinned" | "accessibility" | "screenRecording">,
  target?: string | null,
): string | null {
  if (!status.pinned) return installText();
  const owner = target !== null && target !== undefined && target !== "" ? target : "cua-driver";
  const step = grantStepText(target);
  if (status.accessibility !== "granted" && status.accessibility !== "not_required") return `Accessibility is not allowed for ${owner}. ${step}`;
  if (status.screenRecording !== "granted" && status.screenRecording !== "not_required") return `Screen Recording is not allowed for ${owner}. ${step}`;
  return null;
}

export function createMacComputer(options: MacComputerOptions = {}): MacComputer {
  const run = options.run ?? spawnRunner;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => Date.now());
  let lastAction: number | null = null;
  const reads = new Map<string, WindowReads>();

  const remember = (window: string, reply: MacReply): void => {
    const trees = [parseWindowRows(reply.text), ...(reads.get(window)?.trees ?? [])].slice(0, READS_PER_WINDOW);
    reads.delete(window);
    reads.set(window, { revision: reply.revision, trees });
    const oldest = reads.keys().next().value;
    if (reads.size > WINDOWS_KEPT && oldest !== undefined) reads.delete(oldest);
  };

  const withRevision = (input: Readonly<Record<string, unknown>>, window: string | null): Readonly<Record<string, unknown>> => {
    const revision = window === null ? undefined : reads.get(window)?.revision;
    return "element_token" in input && revision !== undefined ? { ...input, ui_tree_revision: revision } : input;
  };

  const sameElementAfterReread = async (input: Readonly<Record<string, unknown>>, window: string): Promise<Readonly<Record<string, unknown>> | null> => {
    const token = input["element_token"];
    const read = planMacCall("mac_get_window_state", { pid: input["pid"], window_id: input["window_id"] });
    if (typeof token !== "string" || read.kind !== "cua") return null;
    const ran = await capture("cua-driver", ["call", read.tool], JSON.stringify(read.input));
    const reply = parseCuaReply("snapshot", ran.stdout, ran.code, ran.stderr);
    if (!reply.ok) return null;
    const fresh = sameElementToken(reads.get(window)?.trees ?? [], token, parseWindowRows(reply.text));
    remember(window, reply);
    return fresh === null ? null : { ...input, element_token: fresh };
  };

  const capture = async (command: string, args: readonly string[], stdin?: string): Promise<CommandResult> => {
    try {
      return await run(command, args, stdin);
    } catch {
      return { code: 1, stdout: "", stderr: "" };
    }
  };

  const idleSeconds = async (): Promise<number | null> => {
    const ran = await capture("ioreg", ["-c", "IOHIDSystem", "-r", "-d", "1"]);
    if (ran.code !== 0) return null;
    const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ran.stdout);
    if (match?.[1] === undefined) return null;
    return Math.floor(Number(match[1]) / 1_000_000_000);
  };

  const readStatus = async (): Promise<{ readonly status: ComputerStatus; readonly target: string | null }> => {
    if (platform !== "darwin") {
      return {
        status: { installed: false, version: null, pinned: false, accessibility: "unknown", screenRecording: "unknown", idleSeconds: null },
        target: null,
      };
    }
    const version = await capture("cua-driver", ["--version"]);
    const pin = pinnedRelease(version.code === 0 ? version.stdout : "");
    if (pin.release === null) {
      return {
        status: { installed: false, version: null, pinned: false, accessibility: "unknown", screenRecording: "unknown", idleSeconds: await idleSeconds() },
        target: null,
      };
    }
    const raw = (await capture("cua-driver", ["permissions", "status", "--json"])).stdout;
    const permissions = parsePermissions(raw);
    return {
      status: { installed: true, version: pin.release, pinned: pin.pinned, ...permissions, idleSeconds: await idleSeconds() },
      target: parsePermissionTarget(raw),
    };
  };

  const status = async (): Promise<ComputerStatus> => (await readStatus()).status;

  const personActive = (idle: number | null): number | null => {
    if (idle === null || idle >= IN_USE_SECONDS) return null;
    const inputAt = now() - idle * 1000;
    if (lastAction !== null && inputAt <= lastAction + OWN_INPUT_MS) return null;
    return idle;
  };

  return {
    status,
    async grant() {
      if (platform !== "darwin") return { ok: false, text: NOT_A_MAC };
      const version = await capture("cua-driver", ["--version"]);
      if (pinnedRelease(version.code === 0 ? version.stdout : "").release === null) return { ok: false, text: installText() };
      const ran = await capture("cua-driver", ["permissions", "grant"]);
      if (ran.code !== 0) return { ok: false, text: "The permission guide did not open." };
      return { ok: true, text: parseGuide(ran.stdout) };
    },
    async call(name, args, chunk) {
      if (platform !== "darwin") return { ok: false, text: NOT_A_MAC, image: null };
      const tool = macTool(name);
      if (tool === undefined) return { ok: false, text: "This connection has no tool with that name.", image: null };
      const plan = planMacCall(name, args);
      if (plan.kind === "refuse") return { ok: false, text: plan.text, image: null };
      const { status: current, target } = await readStatus();
      const reason = statusReason(current, target);
      if (reason !== null) return { ok: false, text: reason, image: null };
      const active = personActive(current.idleSeconds);
      if (tool.effect !== "read" && active !== null && !inUseAllowed(args)) return { ok: false, text: inUseText(active), image: null };
      const notice = active === null ? "" : `${inUseNote(active)}\n`;
      if (plan.kind === "open") {
        const opened = await capture("open", ["-a", plan.app]);
        lastAction = now();
        return opened.code === 0 ? { ok: true, text: `${notice}opened ${plan.app}`, image: null } : { ok: false, text: `No app named ${plan.app} opened.`, image: null };
      }
      const window = windowKey(plan.input);
      let ran = await capture("cua-driver", ["call", plan.tool], JSON.stringify(withRevision(plan.input, window)));
      if (tool.effect !== "read") lastAction = now();
      if (window !== null && "element_token" in plan.input && refusalCode(ran.stdout) === "stale_element_token") {
        const again = await sameElementAfterReread(plan.input, window);
        if (again !== null) ran = await capture("cua-driver", ["call", plan.tool], JSON.stringify(withRevision(again, window)));
      }
      if (plan.reply === "json") {
        const failure = cuaFailure(ran.stdout, ran.code, ran.stderr);
        if (failure !== null) return { ok: false, text: failure, image: null };
        return { ok: true, text: `${notice}${ran.stdout.trim()}`.slice(0, TEXT_MAX), image: null };
      }
      const reply = parseCuaReply(plan.reply === "image" ? "screenshot" : "snapshot", ran.stdout, ran.code, ran.stderr);
      if (plan.reply === "tree" && window !== null && reply.ok) remember(window, reply);
      if (plan.reply === "image") {
        if (!reply.ok || reply.imageBase64 === undefined) return { ok: false, text: reply.text, image: null };
        for (let start = 0; start < reply.imageBase64.length; start += CHUNK) chunk?.(reply.imageBase64.slice(start, start + CHUNK));
        return { ok: true, text: `${notice}window screenshot`, image: "image/png" };
      }
      return { ok: reply.ok, text: `${notice}${reply.text}`.slice(0, TEXT_MAX), image: null };
    },
  };
}

function windowKey(input: Readonly<Record<string, unknown>>): string | null {
  const pid = input["pid"];
  const window = input["window_id"];
  return typeof pid === "number" && typeof window === "number" ? `${String(pid)}:${String(window)}` : null;
}

function inUseAllowed(args: unknown): boolean {
  return typeof args === "object" && args !== null && (args as Record<string, unknown>)["in_use_ok"] === true;
}

export function computerRequestHandlers(computer: MacComputer): DeviceRequestHandlers {
  return {
    "computer.status": () => computer.status(),
    "computer.grant": () => computer.grant(),
    "computer.call": (params, context) =>
      computer.call(params.tool, params.arguments, (data) => {
        context.part({ data });
      }),
  };
}
