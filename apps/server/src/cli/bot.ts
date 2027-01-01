import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { APPROVAL_MINUTES_MAX, FeatureMissingError, HANDOFF_MODES, PERMISSION_MODES, TASK_TIERS, botApplyChanges, parse, type Appearance, type BotApplyChange, type HandoffMode, type PermissionMode, type TaskTierName } from "@chaeyn/classify-protocol";
import { formatBotMessageResult } from "../bots/exchange-cap-text.js";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

type ChainEntry = { readonly account: string; readonly model: string };

type BotFields = {
  readonly name?: string;
  readonly appearance?: Appearance;
  readonly chain?: readonly ChainEntry[];
  readonly effort?: string | null;
  readonly device?: string | null;
  readonly template?: string;
  readonly checkIn?: number | null;
  readonly greet?: boolean;
  readonly tier?: TaskTierName | null;
  readonly handoff?: HandoffMode | null;
  readonly handoffCountdown?: boolean;
  readonly approvalMinutes?: number | null;
};

export type BotArgs =
  | { readonly action: "ls" }
  | { readonly action: "templates" }
  | { readonly action: "add"; readonly id: string; readonly name: string; readonly fields: BotFields; readonly ignored?: true }
  | { readonly action: "set"; readonly id: string; readonly fields: BotFields; readonly ignored?: true }
  | { readonly action: "rm"; readonly ids: readonly string[] }
  | { readonly action: "apply"; readonly source: { readonly json: string } | { readonly file: string } }
  | {
      readonly action: "message";
      readonly require?: "run" | "checks" | "merge";
      readonly bot: string;
      readonly text: string;
      readonly handoff?: "send" | "skip";
      readonly urgent?: true;
    }
  | { readonly action: "file-ls"; readonly bot: string; readonly dir?: string }
  | { readonly action: "file-read"; readonly bot: string; readonly path: string }
  | { readonly action: "file-write"; readonly bot: string; readonly path: string; readonly text: string; readonly baseModifiedAt?: string }
  | { readonly action: "file-rm"; readonly bot: string; readonly path: string };

export const BOT_USAGE = `  bot ls                               list bots
  bot add <id> <name> [--emoji <text>] [--color <#rrggbb>] [--avatar <id>]
               [--role <text>] [--chain <account> <model>] [--tier <tier> | --no-tier]
               [--effort <level> | --no-effort]
               [--device <id> | --no-device] [--template <id>] [--greet]
  bot templates                        list the starter templates for bot add
  bot set <id> [--name <name>] [same flags as add, except --template and --greet]
               [--check-in <minutes> | --no-check-in]
               [--handoff ask|auto|off|default]  hand over out-of-scope requests
               [--handoff-countdown on|off]      hand over after the countdown when nobody answers
               [--approval-minutes <1-60>|default]  how long an approval waits before it expires
  bot rm <id> [<id> ...]               archive bots; several ids share one approval card
  bot apply --json <json> | --file <path>
                                       apply a JSON array of bot.delete, team.delete, and
                                       team.update changes under one approval card
  bot message [--urgent] [--require run|checks|merge] <bot> <text>  message or assign work to a bot
                                       or refused. It waits behind that bot's running turn;
                                       --urgent stops that turn and starts now (only for an
                                       outage, a security problem, or a broken release)
  bot message --handoff [--urgent] <bot> <brief>
                                       hand off to a bot the user mentioned
  bot message --no-handoff <bot> <reason>
                                       do not hand off to a mentioned bot, and say why
  bot file ls <bot> [--dir <path>]     list files in a bot folder
  bot file read <bot> <path>           print one file
  bot file write <bot> <path> --text <text> [--base <time>]
  bot file rm <bot> <path>             delete one file
`;

export function parseBotArgs(argv: readonly string[]): BotArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("bot ls takes no arguments");
    return { action };
  }
  if (action === "templates") {
    if (rest.length > 0) throw new UsageError("bot templates takes no arguments");
    return { action };
  }
  if (action === "rm") {
    if (rest.length === 0 || rest.some((id) => id.startsWith("-"))) {
      throw new UsageError("usage: classify bot rm <id> [<id> ...]");
    }
    return { action, ids: rest };
  }
  if (action === "apply") return parseApply(rest);
  if (action === "add") {
    const id = rest[0];
    const name = rest[1];
    if (id === undefined || name === undefined || id.startsWith("-") || name.startsWith("-")) {
      throw new UsageError("usage: classify bot add <id> <name>");
    }
    return { action, id, name, ...parseFlags(rest.slice(2), false) };
  }
  if (action === "set") {
    const id = rest[0];
    if (id === undefined || id.startsWith("-")) throw new UsageError("usage: classify bot set <id>");
    const parsed = parseFlags(rest.slice(1), true);
    if (!hasField(parsed.fields) && parsed.ignored !== true) throw new UsageError("usage: classify bot set <id> needs a setting");
    return { action, id, ...parsed };
  }
  if (action === "message") return parseMessage(rest);
  if (action === "file") return parseFile(rest);
  throw new UsageError("usage: classify bot ls | add | templates | set | rm | apply | message | file");
}

const APPLY_USAGE = "usage: classify bot apply --json <json> | --file <path>";

function parseApply(argv: readonly string[]): BotArgs {
  const [flag, value, ...extra] = argv;
  if (value === undefined || value.length === 0 || extra.length > 0) throw new UsageError(APPLY_USAGE);
  if (flag === "--json") return { action: "apply", source: { json: value } };
  if (flag === "--file") return { action: "apply", source: { file: value } };
  throw new UsageError(APPLY_USAGE);
}

async function readApplyChanges(source: { readonly json: string } | { readonly file: string }): Promise<readonly BotApplyChange[]> {
  const raw = "json" in source ? source.json : await readFile(source.file, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new UsageError("bot apply needs a JSON array of changes");
  }
  const parsed = parse(botApplyChanges, value);
  if (!parsed.ok) {
    const issue = parsed.issues[0];
    throw new UsageError(issue === undefined ? "bot apply needs a JSON array of changes" : `changes${issue.path}: ${issue.message}`);
  }
  return parsed.value;
}

async function applyBotChanges(
  socketPath: string,
  changes: readonly BotApplyChange[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  try {
    const result = await callMethod(socketPath, "bot.apply", { key: randomUUID(), changes }, undefined, env);
    return result.applied
      .map((entry) => (entry.method === "team.update" ? `updated ${entry.id}\n` : `removed ${entry.id}\n`))
      .join("");
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: "bot.apply" });
    }
    throw error;
  }
}

export async function runBot(args: BotArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  switch (args.action) {
    case "ls": {
      const { bots } = await callMethod(socketPath, "bot.list", {}, undefined, env);
      if (bots.length === 0) return "no bots\n";
      return bots
        .map(
          (bot) =>
            `${bot.id}  ${bot.name}  ${bot.permission ?? "-"}  ${bot.appearance.emoji ?? "-"}  ${checkInText(bot.checkIn ?? null)}\n`,
        )
        .join("");
    }
    case "templates": {
      const { templates } = await callMethod(socketPath, "bot.templates", {}, undefined, env);
      return templates.map((template) => `${template.id}  ${template.role}  ${template.description}\n`).join("");
    }
    case "add": {
      const bot = await callMethod(
        socketPath,
        "bot.create",
        { id: args.id, name: args.name, ...args.fields },
        undefined,
        env,
      );
      return `${bot.id}\n`;
    }
    case "set": {
      const bot = await callMethod(
        socketPath,
        "bot.update",
        { id: args.id, key: randomUUID(), ...args.fields },
        undefined,
        env,
      );
      return `${bot.id}\n`;
    }
    case "rm": {
      if (args.ids.length === 1) {
        const id = args.ids[0] ?? "";
        await callMethod(socketPath, "bot.delete", { id, key: randomUUID() }, undefined, env);
        return `removed ${id}\n`;
      }
      return applyBotChanges(
        socketPath,
        args.ids.map((id) => ({ method: "bot.delete" as const, id })),
        env,
      );
    }
    case "apply":
      return applyBotChanges(socketPath, await readApplyChanges(args.source), env);
    case "message": {
      const result = await callMethod(
        socketPath,
        "bot.message",
        {
          bot: args.bot,
          text: args.text,
          key: randomUUID(),
          ...(args.require === undefined ? {} : { require: args.require }),
          ...(args.handoff === undefined ? {} : { handoff: args.handoff }),
          ...(args.urgent === undefined ? {} : { urgent: true }),
        },
        undefined,
        env,
      );
      return formatBotMessageResult(result);
    }
    case "file-ls": {
      const { files } = await callMethod(
        socketPath,
        "bot.files.list",
        { bot: args.bot, ...(args.dir === undefined ? {} : { dir: args.dir }) },
        undefined,
        env,
      );
      if (files.length === 0) return "no files\n";
      return files.map((file) => `${file.path}  ${String(file.size)}\n`).join("");
    }
    case "file-read": {
      const file = await callMethod(socketPath, "bot.files.read", { bot: args.bot, path: args.path }, undefined, env);
      return file.text.endsWith("\n") ? file.text : `${file.text}\n`;
    }
    case "file-write": {
      const file = await callMethod(
        socketPath,
        "bot.files.write",
        {
          bot: args.bot,
          path: args.path,
          text: args.text,
          key: randomUUID(),
          ...(args.baseModifiedAt === undefined ? {} : { baseModifiedAt: args.baseModifiedAt }),
        },
        undefined,
        env,
      );
      return `${file.path}\n`;
    }
    case "file-rm":
      await callMethod(socketPath, "bot.files.delete", { bot: args.bot, path: args.path, key: randomUUID() }, undefined, env);
      return `removed ${args.path}\n`;
  }
}

function checkInText(minutes: number | null): string {
  return minutes === null ? "-" : `check-in ${String(minutes)}m`;
}

function hasField(fields: BotFields): boolean {
  return (
    fields.name !== undefined ||
    fields.appearance !== undefined ||
    fields.chain !== undefined ||
    fields.effort !== undefined ||
    fields.device !== undefined ||
    fields.checkIn !== undefined ||
    fields.tier !== undefined ||
    fields.handoff !== undefined ||
    fields.handoffCountdown !== undefined ||
    fields.approvalMinutes !== undefined
  );
}

function parseFlags(
  argv: readonly string[],
  allowName: boolean,
): { readonly fields: BotFields; readonly ignored?: true } {
  let name: string | undefined;
  let emoji: string | undefined;
  let color: string | undefined;
  let avatar: string | undefined;
  let role: string | undefined;
  const chain: ChainEntry[] = [];
  let effort: string | undefined;
  let clearEffort = false;
  let permission: PermissionMode | undefined;
  let confirm: "full-access" | undefined;
  let allow: string | undefined;
  let device: string | undefined;
  let clearDevice = false;
  let template: string | undefined;
  let checkIn: number | undefined;
  let clearCheckIn = false;
  let greet = false;
  let tier: TaskTierName | undefined;
  let clearTier = false;
  let handoff: HandoffMode | null | undefined;
  let handoffCountdown: boolean | undefined;
  let approvalMinutes: number | null | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--name" || token.startsWith("--name=")) {
      if (!allowName) throw new UsageError("unknown option --name");
      if (name !== undefined) throw new UsageError("--name was given twice");
      const read = readValue(argv, index, "--name");
      name = read.value;
      index = read.index;
      continue;
    }
    if (token === "--emoji" || token.startsWith("--emoji=")) {
      if (emoji !== undefined) throw new UsageError("--emoji was given twice");
      const read = readValue(argv, index, "--emoji");
      emoji = read.value;
      index = read.index;
      continue;
    }
    if (token === "--color" || token.startsWith("--color=")) {
      if (color !== undefined) throw new UsageError("--color was given twice");
      const read = readValue(argv, index, "--color");
      color = read.value;
      index = read.index;
      continue;
    }
    if (token === "--avatar" || token.startsWith("--avatar=")) {
      if (avatar !== undefined) throw new UsageError("--avatar was given twice");
      const read = readValue(argv, index, "--avatar");
      avatar = read.value;
      index = read.index;
      continue;
    }
    if (token === "--role" || token.startsWith("--role=")) {
      if (role !== undefined) throw new UsageError("--role was given twice");
      const read = readValue(argv, index, "--role");
      role = read.value;
      index = read.index;
      continue;
    }
    if (token === "--chain") {
      const account = argv[index + 1];
      const model = argv[index + 2];
      if (
        account === undefined ||
        model === undefined ||
        account.length === 0 ||
        model.length === 0 ||
        account.startsWith("-") ||
        model.startsWith("-")
      ) {
        throw new UsageError("usage: --chain <account> <model>");
      }
      chain.push({ account, model });
      index += 2;
      continue;
    }
    if (token === "--effort" || token.startsWith("--effort=")) {
      if (effort !== undefined) throw new UsageError("--effort was given twice");
      if (clearEffort) throw new UsageError("--effort and --no-effort cannot be combined");
      const read = readValue(argv, index, "--effort");
      effort = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-effort") {
      if (clearEffort) throw new UsageError("--no-effort was given twice");
      if (effort !== undefined) throw new UsageError("--effort and --no-effort cannot be combined");
      clearEffort = true;
      continue;
    }
    if (token === "--permission" || token.startsWith("--permission=")) {
      if (permission !== undefined) throw new UsageError("--permission was given twice");
      const read = readValue(argv, index, "--permission");
      permission = permissionOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--confirm" || token.startsWith("--confirm=")) {
      if (confirm !== undefined) throw new UsageError("--confirm was given twice");
      const read = readValue(argv, index, "--confirm");
      if (read.value !== "full-access") throw new UsageError("usage: --confirm full-access");
      confirm = "full-access";
      index = read.index;
      continue;
    }
    if (token === "--allow" || token.startsWith("--allow=")) {
      if (allow !== undefined) throw new UsageError("--allow was given twice");
      const read = readValue(argv, index, "--allow");
      allow = read.value;
      index = read.index;
      continue;
    }
    if (token === "--device" || token.startsWith("--device=")) {
      if (device !== undefined) throw new UsageError("--device was given twice");
      if (clearDevice) throw new UsageError("--device and --no-device cannot be combined");
      const read = readValue(argv, index, "--device");
      device = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-device") {
      if (clearDevice) throw new UsageError("--no-device was given twice");
      if (device !== undefined) throw new UsageError("--device and --no-device cannot be combined");
      clearDevice = true;
      continue;
    }
    if (token === "--template" || token.startsWith("--template=")) {
      if (allowName) throw new UsageError("unknown option --template");
      if (template !== undefined) throw new UsageError("--template was given twice");
      const read = readValue(argv, index, "--template");
      template = read.value;
      index = read.index;
      continue;
    }
    if (token === "--check-in" || token.startsWith("--check-in=")) {
      if (!allowName) throw new UsageError("unknown option --check-in: set it with classify bot set");
      if (checkIn !== undefined) throw new UsageError("--check-in was given twice");
      if (clearCheckIn) throw new UsageError("--check-in and --no-check-in cannot be combined");
      const read = readValue(argv, index, "--check-in");
      checkIn = checkInOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--no-check-in") {
      if (!allowName) throw new UsageError("unknown option --no-check-in");
      if (clearCheckIn) throw new UsageError("--no-check-in was given twice");
      if (checkIn !== undefined) throw new UsageError("--check-in and --no-check-in cannot be combined");
      clearCheckIn = true;
      continue;
    }
    if (token === "--tier" || token.startsWith("--tier=")) {
      if (tier !== undefined) throw new UsageError("--tier was given twice");
      if (clearTier) throw new UsageError("--tier and --no-tier cannot be combined");
      const read = readValue(argv, index, "--tier");
      tier = tierOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--no-tier") {
      if (clearTier) throw new UsageError("--no-tier was given twice");
      if (tier !== undefined) throw new UsageError("--tier and --no-tier cannot be combined");
      clearTier = true;
      continue;
    }
    if (token === "--handoff" || token.startsWith("--handoff=")) {
      if (!allowName) throw new UsageError("unknown option --handoff: set it with classify bot set");
      if (handoff !== undefined) throw new UsageError("--handoff was given twice");
      const read = readValue(argv, index, "--handoff");
      handoff = handoffOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--handoff-countdown" || token.startsWith("--handoff-countdown=")) {
      if (!allowName) throw new UsageError("unknown option --handoff-countdown: set it with classify bot set");
      if (handoffCountdown !== undefined) throw new UsageError("--handoff-countdown was given twice");
      const read = readValue(argv, index, "--handoff-countdown");
      if (read.value !== "on" && read.value !== "off") throw new UsageError("--handoff-countdown is on or off");
      handoffCountdown = read.value === "on";
      index = read.index;
      continue;
    }
    if (token === "--approval-minutes" || token.startsWith("--approval-minutes=")) {
      if (!allowName) throw new UsageError("unknown option --approval-minutes: set it with classify bot set");
      if (approvalMinutes !== undefined) throw new UsageError("--approval-minutes was given twice");
      const read = readValue(argv, index, "--approval-minutes");
      approvalMinutes = approvalMinutesOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--greet") {
      if (allowName) throw new UsageError("unknown option --greet");
      greet = true;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  const appearance = {
    ...(emoji === undefined ? {} : { emoji }),
    ...(color === undefined ? {} : { color }),
    ...(avatar === undefined ? {} : { avatar }),
    ...(role === undefined ? {} : { role }),
  };
  const hasAppearance = emoji !== undefined || color !== undefined || avatar !== undefined || role !== undefined;
  const ignored = permission !== undefined || confirm !== undefined || allow !== undefined;
  return {
    ...(ignored ? { ignored: true as const } : {}),
    fields: {
      ...(name === undefined ? {} : { name }),
      ...(hasAppearance ? { appearance } : {}),
      ...(chain.length === 0 ? {} : { chain }),
      ...(effort !== undefined ? { effort } : clearEffort ? { effort: null } : {}),
      ...(device !== undefined ? { device } : clearDevice ? { device: null } : {}),
      ...(template === undefined ? {} : { template }),
      ...(checkIn !== undefined ? { checkIn } : clearCheckIn ? { checkIn: null } : {}),
      ...(greet ? { greet: true } : {}),
      ...(tier !== undefined ? { tier } : clearTier ? { tier: null } : {}),
      ...(handoff === undefined ? {} : { handoff }),
      ...(handoffCountdown === undefined ? {} : { handoffCountdown }),
      ...(approvalMinutes === undefined ? {} : { approvalMinutes }),
    },
  };
}

function handoffOf(value: string): HandoffMode | null {
  if (value === "default") return null;
  if ((HANDOFF_MODES as readonly string[]).includes(value)) return value as HandoffMode;
  throw new UsageError("--handoff is ask, auto, off, or default");
}

function tierOf(value: string): TaskTierName {
  if ((TASK_TIERS as readonly string[]).includes(value)) return value as TaskTierName;
  throw new UsageError(`--tier must be one of ${TASK_TIERS.join(", ")}`);
}

function checkInOf(value: string): number {
  const minutes = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(minutes) || minutes < 15 || minutes > 1440) {
    throw new UsageError("--check-in is 15 to 1440 minutes");
  }
  return minutes;
}

function approvalMinutesOf(value: string): number | null {
  if (value === "default") return null;
  const minutes = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > APPROVAL_MINUTES_MAX) {
    throw new UsageError(`--approval-minutes is 1 to ${String(APPROVAL_MINUTES_MAX)}, or default`);
  }
  return minutes;
}

function parseMessage(argv: readonly string[]): BotArgs {
  const usage = "usage: classify bot message [--urgent] [--handoff | --no-handoff] <bot> <text>";
  let handoff: "send" | "skip" | undefined;
  let urgent = false;
  let required: "run" | "checks" | "merge" | undefined;
  let rest = argv;
  for (let flag = rest[0]; flag !== undefined && MESSAGE_FLAGS.has(flag); flag = rest[0]) {
    if (flag === "--require") {
      const value = rest[1];
      if (required !== undefined || (value !== "run" && value !== "checks" && value !== "merge")) throw new UsageError(usage);
      required = value;
      rest = rest.slice(1);
    } else if (flag === "--urgent") urgent = true;
    else if (handoff !== undefined) throw new UsageError(usage);
    else handoff = flag === "--handoff" ? "send" : "skip";
    rest = rest.slice(1);
  }
  if (required !== undefined && handoff !== undefined) throw new UsageError(usage);
  if (urgent && handoff === "skip") throw new UsageError("--urgent does not go with --no-handoff");
  const bot = rest[0];
  if (bot === undefined || bot.startsWith("-")) throw new UsageError(usage);
  const words: string[] = [];
  for (const token of rest.slice(1)) {
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  if (words.length === 0) throw new UsageError(usage);
  return {
    action: "message",
    bot,
    text: words.join(" "),
    ...(required === undefined ? {} : { require: required }),
    ...(handoff === undefined ? {} : { handoff }),
    ...(urgent ? { urgent: true as const } : {}),
  };
}

const MESSAGE_FLAGS = new Set(["--urgent", "--require", "--handoff", "--no-handoff"]);

function parseFile(argv: readonly string[]): BotArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    const bot = rest[0];
    if (bot === undefined || bot.startsWith("-")) throw new UsageError("usage: classify bot file ls <bot>");
    let dir: string | undefined;
    for (let index = 1; index < rest.length; index += 1) {
      const token = rest[index];
      if (token === undefined) break;
      if (token === "--dir" || token.startsWith("--dir=")) {
        if (dir !== undefined) throw new UsageError("--dir was given twice");
        const read = readValue(rest, index, "--dir");
        dir = read.value;
        index = read.index;
        continue;
      }
      throw new UsageError(`unknown option ${token}`);
    }
    return dir === undefined ? { action: "file-ls", bot } : { action: "file-ls", bot, dir };
  }
  if (action === "read") {
    const bot = rest[0];
    const path = rest[1];
    if (bot === undefined || path === undefined || bot.startsWith("-") || path.startsWith("-") || rest.length !== 2) {
      throw new UsageError("usage: classify bot file read <bot> <path>");
    }
    return { action: "file-read", bot, path };
  }
  if (action === "rm") {
    const bot = rest[0];
    const path = rest[1];
    if (bot === undefined || path === undefined || bot.startsWith("-") || path.startsWith("-") || rest.length !== 2) {
      throw new UsageError("usage: classify bot file rm <bot> <path>");
    }
    return { action: "file-rm", bot, path };
  }
  if (action !== "write") throw new UsageError("usage: classify bot file ls | read | write | rm");
  const bot = rest[0];
  const path = rest[1];
  if (bot === undefined || path === undefined || bot.startsWith("-") || path.startsWith("-")) {
    throw new UsageError("usage: classify bot file write <bot> <path> --text <text>");
  }
  let text: string | undefined;
  let baseModifiedAt: string | undefined;
  for (let index = 2; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === undefined) break;
    if (token === "--text" || token.startsWith("--text=")) {
      if (text !== undefined) throw new UsageError("--text was given twice");
      const read = readValue(rest, index, "--text");
      text = read.value;
      index = read.index;
      continue;
    }
    if (token === "--base" || token.startsWith("--base=")) {
      if (baseModifiedAt !== undefined) throw new UsageError("--base was given twice");
      const read = readValue(rest, index, "--base");
      baseModifiedAt = read.value;
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  if (text === undefined) throw new UsageError("usage: classify bot file write <bot> <path> --text <text>");
  return baseModifiedAt === undefined
    ? { action: "file-write", bot, path, text }
    : { action: "file-write", bot, path, text, baseModifiedAt };
}

function permissionOf(value: string): PermissionMode {
  if ((PERMISSION_MODES as readonly string[]).includes(value)) return value as PermissionMode;
  throw new UsageError(`permission must be one of ${PERMISSION_MODES.join(", ")}`);
}

function readValue(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`usage: ${flag} <value>`);
  if (token.startsWith(`${flag}=`)) {
    const value = token.slice(flag.length + 1);
    if (value.length === 0) throw new UsageError(`usage: ${flag} <value>`);
    return { value, index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("-")) throw new UsageError(`usage: ${flag} <value>`);
  return { value, index: index + 1 };
}
