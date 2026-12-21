import { randomUUID } from "node:crypto";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";

export const DESKTOP_USAGE = `  desktop ls                           list desktop sessions
  desktop start <bot> [--network open|restricted] [--idle <minutes>] [--device <id or name> | --no-device]
                                       --device with a joined device runs the desktop there (a Mac)
  desktop stop <bot>                   stop a desktop and keep its home
  desktop rm <bot>                     remove a desktop container and keep its home
  desktop status <bot>                 print one desktop session
  desktop tool <bot> <name> [--arg <key=value>]
  desktop task <bot> [--url <url>] <task>
                                       hand a browser task to Aside on the bot's Mac desktop
  desktop mcp                          serve desktop tools over stdio
`;

export type DesktopArgs =
  | { readonly action: "ls" }
  | { readonly action: "start"; readonly bot: string; readonly network?: "open" | "restricted"; readonly idleMinutes?: number; readonly device?: string | null }
  | { readonly action: "stop"; readonly bot: string }
  | { readonly action: "rm"; readonly bot: string }
  | { readonly action: "status"; readonly bot: string }
  | { readonly action: "tool"; readonly bot: string; readonly name: string; readonly arguments: Record<string, string> }
  | { readonly action: "mcp" };

export function parseDesktopArgs(argv: readonly string[]): DesktopArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("desktop ls takes no arguments");
    return { action };
  }
  if (action === "mcp") {
    if (rest.length > 0) throw new UsageError("desktop mcp takes no arguments");
    return { action };
  }
  if (action === "start") return parseStart(rest);
  if (action === "stop" || action === "rm" || action === "status") {
    const bot = one(rest, `usage: classify desktop ${action} <bot>`);
    return { action, bot };
  }
  if (action === "tool") return parseTool(rest);
  if (action === "task") return parseTask(rest);
  throw new UsageError("usage: classify desktop ls | start | stop | rm | status | tool | task | mcp");
}

export async function runDesktop(
  args: DesktopArgs,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string> {
  if (args.action === "mcp") {
    const { serveDesktopMcp } = await import("../desktop/mcp.js");
    await serveDesktopMcp({
      socketPath,
      ...(env === undefined ? {} : { env }),
      ...(signal === undefined ? {} : { signal }),
    });
    return "";
  }
  if (args.action === "ls") {
    const listed = await callMethod(socketPath, "desktop.list", {}, undefined, env);
    if (listed.sessions.length === 0) return "no desktops\n";
    return listed.sessions
      .map((session) => `${session.bot}\t${session.state}\t${session.container}\t${session.viewHost}:${String(session.viewPort)}\n`)
      .join("");
  }
  if (args.action === "start") {
    const started = await callMethod(
      socketPath,
      "desktop.start",
      {
        bot: args.bot,
        key: randomUUID(),
        ...(args.network === undefined ? {} : { network: args.network }),
        ...(args.idleMinutes === undefined ? {} : { idleMinutes: args.idleMinutes }),
        ...(args.device === undefined ? {} : { device: typeof args.device === "string" ? await deviceIdFor(socketPath, env, args.device) : null }),
      },
      undefined,
      env,
    );
    return `${started.bot}\t${started.state}\t${started.container}\n`;
  }
  if (args.action === "stop") {
    const stopped = await callMethod(socketPath, "desktop.stop", { bot: args.bot, key: randomUUID() }, undefined, env);
    return `${stopped.bot}\t${stopped.state}\n`;
  }
  if (args.action === "rm") {
    await callMethod(socketPath, "desktop.remove", { bot: args.bot, key: randomUUID() }, undefined, env);
    return `removed ${args.bot}\n`;
  }
  const name = args.action === "status" ? "status" : args.name;
  const argumentsValue = args.action === "tool" ? args.arguments : {};
  const called = await callMethod(
    socketPath,
    "desktop.call",
    { bot: args.bot, name, key: randomUUID(), arguments: argumentsValue },
    name === "status" ? undefined : name === "task" ? TASK_WAIT_MS : TOOL_WAIT_MS,
    env,
  );
  return `${called.text}\n`;
}

function parseStart(rest: readonly string[]): DesktopArgs {
  const bot = rest[0];
  if (bot === undefined || bot.startsWith("-")) throw new UsageError("usage: classify desktop start <bot>");
  let network: "open" | "restricted" | undefined;
  let idleMinutes: number | undefined;
  let device: string | null | undefined;
  for (let index = 1; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === "--network") {
      const value = rest[index + 1];
      if (value !== "open" && value !== "restricted") throw new UsageError("network must be open or restricted");
      network = value;
      index += 1;
      continue;
    }
    if (flag === "--idle") {
      const value = rest[index + 1];
      const parsed = value === undefined ? Number.NaN : Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) throw new UsageError("idle must be 1 to 1440 minutes");
      idleMinutes = parsed;
      index += 1;
      continue;
    }
    if (flag === "--device") {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith("-")) throw new UsageError("usage: classify desktop start <bot> --device <id>");
      device = value;
      index += 1;
      continue;
    }
    if (flag === "--no-device") {
      device = null;
      continue;
    }
    throw new UsageError("usage: classify desktop start <bot>");
  }
  return {
    action: "start",
    bot,
    ...(network === undefined ? {} : { network }),
    ...(idleMinutes === undefined ? {} : { idleMinutes }),
    ...(device === undefined ? {} : { device }),
  };
}

const TASK_USAGE = "usage: classify desktop task <bot> [--url <url>] <task>";
const TOOL_WAIT_MS = 90_000;
const TASK_WAIT_MS = 630_000;

function parseTask(rest: readonly string[]): DesktopArgs {
  const bot = rest[0];
  if (bot === undefined || bot.startsWith("-")) throw new UsageError(TASK_USAGE);
  const words = rest.slice(1);
  const argumentsValue: Record<string, string> = {};
  if (words[0] === "--url") {
    const url = words[1];
    if (url === undefined || url.length === 0) throw new UsageError(TASK_USAGE);
    argumentsValue["url"] = url;
    words.splice(0, 2);
  }
  const task = words.join(" ").trim();
  if (task.length === 0) throw new UsageError(TASK_USAGE);
  return { action: "tool", bot, name: "task", arguments: { ...argumentsValue, task } };
}

function parseTool(rest: readonly string[]): DesktopArgs {
  const bot = rest[0];
  const name = rest[1];
  if (bot === undefined || name === undefined || bot.startsWith("-") || name.startsWith("-")) {
    throw new UsageError("usage: classify desktop tool <bot> <name>");
  }
  if (!/^[a-z0-9_]+$/.test(name)) throw new UsageError("tool name must be lowercase letters, digits, and underscores");
  const argumentsValue: Record<string, string> = {};
  for (let index = 2; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag !== "--arg") throw new UsageError("usage: classify desktop tool <bot> <name> [--arg <key=value>]");
    const pair = rest[index + 1];
    if (pair === undefined) throw new UsageError("usage: classify desktop tool <bot> <name> --arg <key=value>");
    const eq = pair.indexOf("=");
    if (eq < 1) throw new UsageError("--arg must be key=value");
    argumentsValue[pair.slice(0, eq)] = pair.slice(eq + 1);
    index += 1;
  }
  return { action: "tool", bot, name, arguments: argumentsValue };
}

function one(rest: readonly string[], usage: string): string {
  const value = rest[0];
  if (rest.length !== 1 || value === undefined || value.startsWith("-")) throw new UsageError(usage);
  return value;
}
