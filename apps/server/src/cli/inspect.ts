import { FeatureMissingError, type Params, type Result } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { parseSince, runTeam } from "./team.js";

const TURN_STATUSES = ["running", "queued", "done", "failed"] as const;
const CONVERSATION_KINDS = ["main", "seat", "team", "worker"] as const;
const THREAD_KINDS = ["user", "assistant", "progress", "worker", "step"] as const;

const TURN_LIMIT_MAX = 200;
const THREAD_LIMIT_MAX = 200;
const LOG_LIMIT_MAX = 500;

type InspectTurnStatus = (typeof TURN_STATUSES)[number];
type InspectConversationKind = (typeof CONVERSATION_KINDS)[number];
type InspectThreadKind = (typeof THREAD_KINDS)[number];

type InspectMethod =
  | "inspect.turns"
  | "inspect.queue"
  | "inspect.conversations"
  | "inspect.thread"
  | "inspect.worker"
  | "inspect.logs";

export type InspectArgs =
  | {
      readonly action: "turns";
      readonly conversation?: string;
      readonly bot?: string;
      readonly team?: string;
      readonly status?: InspectTurnStatus;
      readonly since?: string;
      readonly limit?: number;
    }
  | { readonly action: "queue"; readonly all?: true; readonly conversation?: string }
  | {
      readonly action: "conversations";
      readonly bot?: string;
      readonly team?: string;
      readonly kind?: InspectConversationKind;
    }
  | {
      readonly action: "thread";
      readonly conversation: string;
      readonly limit?: number;
      readonly since?: string;
      readonly kinds?: readonly InspectThreadKind[];
    }
  | { readonly action: "worker"; readonly id: string }
  | {
      readonly action: "logs";
      readonly grep?: string;
      readonly conversation?: string;
      readonly since?: string;
      readonly limit?: number;
    }
  | { readonly action: "route-log"; readonly since?: string; readonly format: "text" | "json" | "jsonl" };

const TURNS_USAGE =
  "usage: classify inspect turns [--conversation <id>] [--bot <id>] [--team <id>] [--status running|queued|done|failed] [--since <iso>] [--limit <n>]";
const QUEUE_USAGE = "usage: classify inspect queue [--all | --conversation <id>]";
const CONVERSATIONS_USAGE =
  "usage: classify inspect conversations [--bot <id>] [--team <id>] [--kind main|seat|team|worker]";
const THREAD_USAGE =
  "usage: classify inspect thread <conversation> [--limit <n>] [--since <iso>] [--kinds user,assistant,progress,worker,step]";
const WORKER_USAGE = "usage: classify inspect worker <id>";
const LOGS_USAGE = "usage: classify inspect logs [--grep <text>] [--conversation <id>] [--since <iso>] [--limit <n>]";
const ROUTE_LOG_USAGE = "usage: classify inspect route-log [--since <iso>] [--json | --jsonl]";

export const INSPECT_USAGE = `  inspect turns [--conversation <id>] [--bot <id>] [--team <id>]
                [--status running|queued|done|failed] [--since <iso>] [--limit <n>]
                                       list recent turns with state, queued flag, times, age, and prompt head
  inspect queue [--all | --conversation <id>]
                                       list active and queued turns per conversation with wait age
  inspect conversations [--bot <id>] [--team <id>] [--kind main|seat|team|worker]
                                       list conversations with owner, team, and last activity
  inspect thread <conversation> [--limit <n>] [--since <iso>] [--kinds user,assistant,progress,worker,step]
                                       list recent messages with author, turn state, and text head
  inspect worker <id>                  show a Worker row and its recent turns
  inspect logs [--grep <text>] [--conversation <id>] [--since <iso>] [--limit <n>]
                                       show the daemon log tail with filters
  inspect route-log [--since <iso>] [--json]
                                       alias of classify team route-log
`;

const SUBCOMMANDS = "turns | queue | conversations | thread | worker | logs | route-log";

export function parseInspectArgs(argv: readonly string[]): InspectArgs {
  const [action, ...rest] = argv;
  if (action === "turns") return parseTurns(rest);
  if (action === "queue") return parseQueue(rest);
  if (action === "conversations") return parseConversations(rest);
  if (action === "thread") return parseThread(rest);
  if (action === "worker") return parseWorker(rest);
  if (action === "logs") return parseLogs(rest);
  if (action === "route-log") return parseRouteLog(rest);
  throw new UsageError(`usage: classify inspect ${SUBCOMMANDS}`);
}

export async function runInspect(args: InspectArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  switch (args.action) {
    case "turns": {
      const params: Params<"inspect.turns"> = {
        ...(args.conversation === undefined ? {} : { conversation: args.conversation }),
        ...(args.bot === undefined ? {} : { bot: args.bot }),
        ...(args.team === undefined ? {} : { team: args.team }),
        ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.since === undefined ? {} : { since: args.since }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      };
      const result = await callInspect(socketPath, "inspect.turns", params, env);
      return formatTurns(result.turns);
    }
    case "queue": {
      const params: Params<"inspect.queue"> = {
        ...(args.all === true ? { all: true } : {}),
        ...(args.conversation === undefined ? {} : { conversation: args.conversation }),
      };
      const result = await callInspect(socketPath, "inspect.queue", params, env);
      return formatQueue(result.conversations);
    }
    case "conversations": {
      const params: Params<"inspect.conversations"> = {
        ...(args.bot === undefined ? {} : { bot: args.bot }),
        ...(args.team === undefined ? {} : { team: args.team }),
        ...(args.kind === undefined ? {} : { kind: args.kind }),
      };
      const result = await callInspect(socketPath, "inspect.conversations", params, env);
      return formatConversations(result.conversations);
    }
    case "thread": {
      const params: Params<"inspect.thread"> = {
        conversation: args.conversation,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        ...(args.since === undefined ? {} : { since: args.since }),
        ...(args.kinds === undefined ? {} : { kinds: args.kinds }),
      };
      const result = await callInspect(socketPath, "inspect.thread", params, env);
      return formatThread(result);
    }
    case "worker": {
      const result = await callInspect(socketPath, "inspect.worker", { id: args.id }, env);
      return formatWorker(result);
    }
    case "logs": {
      const params: Params<"inspect.logs"> = {
        ...(args.grep === undefined ? {} : { grep: args.grep }),
        ...(args.conversation === undefined ? {} : { conversation: args.conversation }),
        ...(args.since === undefined ? {} : { since: args.since }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      };
      const result = await callInspect(socketPath, "inspect.logs", params, env);
      return formatLogs(result.lines);
    }
    case "route-log":
      return runTeam(
        {
          action: "route-log",
          ...(args.since === undefined ? {} : { since: args.since }),
          format: args.format,
        },
        socketPath,
        env,
      );
  }
}

async function callInspect<M extends InspectMethod>(
  socketPath: string,
  method: M,
  params: Params<M>,
  env?: NodeJS.ProcessEnv,
): Promise<Result<M>> {
  try {
    return await callMethod(socketPath, method, params, undefined, env);
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: method });
    }
    throw error;
  }
}

function parseTurns(argv: readonly string[]): InspectArgs {
  let conversation: string | undefined;
  let bot: string | undefined;
  let team: string | undefined;
  let status: InspectTurnStatus | undefined;
  let since: string | undefined;
  let limit: number | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    const name = optionName(token, ["--conversation", "--bot", "--team", "--status", "--since", "--limit"]);
    if (name === undefined) throw unexpected(token, TURNS_USAGE);
    const read = readValue(argv, index, name, TURNS_USAGE);
    index = read.index;
    if (name === "--conversation") {
      ensureAbsent(conversation, name);
      conversation = read.value;
    } else if (name === "--bot") {
      ensureAbsent(bot, name);
      bot = read.value;
    } else if (name === "--team") {
      ensureAbsent(team, name);
      team = read.value;
    } else if (name === "--status") {
      ensureAbsent(status, name);
      status = choice(read.value, TURN_STATUSES, name);
    } else if (name === "--since") {
      ensureAbsent(since, name);
      since = parseSince(read.value, TURNS_USAGE);
    } else {
      ensureAbsent(limit, name);
      limit = clampLimit(read.value, TURN_LIMIT_MAX, TURNS_USAGE);
    }
  }
  return {
    action: "turns",
    ...(conversation === undefined ? {} : { conversation }),
    ...(bot === undefined ? {} : { bot }),
    ...(team === undefined ? {} : { team }),
    ...(status === undefined ? {} : { status }),
    ...(since === undefined ? {} : { since }),
    ...(limit === undefined ? {} : { limit }),
  };
}

function parseQueue(argv: readonly string[]): InspectArgs {
  let all = false;
  let conversation: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--all") {
      if (all) throw new UsageError("--all was given twice");
      if (conversation !== undefined) throw new UsageError("--all and --conversation cannot be combined");
      all = true;
      continue;
    }
    if (token === "--conversation" || token.startsWith("--conversation=")) {
      if (conversation !== undefined) throw new UsageError("--conversation was given twice");
      if (all) throw new UsageError("--all and --conversation cannot be combined");
      const read = readValue(argv, index, "--conversation", QUEUE_USAGE);
      index = read.index;
      conversation = read.value;
      continue;
    }
    throw unexpected(token, QUEUE_USAGE);
  }
  return {
    action: "queue",
    ...(all ? { all: true as const } : {}),
    ...(conversation === undefined ? {} : { conversation }),
  };
}

function parseConversations(argv: readonly string[]): InspectArgs {
  let bot: string | undefined;
  let team: string | undefined;
  let kind: InspectConversationKind | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    const name = optionName(token, ["--bot", "--team", "--kind"]);
    if (name === undefined) throw unexpected(token, CONVERSATIONS_USAGE);
    const read = readValue(argv, index, name, CONVERSATIONS_USAGE);
    index = read.index;
    if (name === "--bot") {
      ensureAbsent(bot, name);
      bot = read.value;
    } else if (name === "--team") {
      ensureAbsent(team, name);
      team = read.value;
    } else {
      ensureAbsent(kind, name);
      kind = choice(read.value, CONVERSATION_KINDS, name);
    }
  }
  return {
    action: "conversations",
    ...(bot === undefined ? {} : { bot }),
    ...(team === undefined ? {} : { team }),
    ...(kind === undefined ? {} : { kind }),
  };
}

function parseThread(argv: readonly string[]): InspectArgs {
  const conversation = argv[0];
  if (conversation === undefined || conversation.startsWith("-")) throw new UsageError(THREAD_USAGE);
  let limit: number | undefined;
  let since: string | undefined;
  let kinds: readonly InspectThreadKind[] | undefined;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    const name = optionName(token, ["--limit", "--since", "--kinds"]);
    if (name === undefined) throw unexpected(token, THREAD_USAGE);
    const read = readValue(argv, index, name, THREAD_USAGE);
    index = read.index;
    if (name === "--limit") {
      ensureAbsent(limit, name);
      limit = clampLimit(read.value, THREAD_LIMIT_MAX, THREAD_USAGE);
    } else if (name === "--since") {
      ensureAbsent(since, name);
      since = parseSince(read.value, THREAD_USAGE);
    } else {
      ensureAbsent(kinds, name);
      kinds = kindList(read.value);
    }
  }
  return {
    action: "thread",
    conversation,
    ...(limit === undefined ? {} : { limit }),
    ...(since === undefined ? {} : { since }),
    ...(kinds === undefined ? {} : { kinds }),
  };
}

function parseWorker(argv: readonly string[]): InspectArgs {
  const [id, ...extra] = argv;
  if (id === undefined || id.startsWith("-") || extra.length > 0) throw new UsageError(WORKER_USAGE);
  return { action: "worker", id };
}

function parseLogs(argv: readonly string[]): InspectArgs {
  let grep: string | undefined;
  let conversation: string | undefined;
  let since: string | undefined;
  let limit: number | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    const name = optionName(token, ["--grep", "--conversation", "--since", "--limit"]);
    if (name === undefined) throw unexpected(token, LOGS_USAGE);
    const read = readValue(argv, index, name, LOGS_USAGE);
    index = read.index;
    if (name === "--grep") {
      ensureAbsent(grep, name);
      if (read.value.length > 200) throw new UsageError("--grep must be 1 to 200 characters");
      grep = read.value;
    } else if (name === "--conversation") {
      ensureAbsent(conversation, name);
      conversation = read.value;
    } else if (name === "--since") {
      ensureAbsent(since, name);
      since = parseSince(read.value, LOGS_USAGE);
    } else {
      ensureAbsent(limit, name);
      limit = clampLimit(read.value, LOG_LIMIT_MAX, LOGS_USAGE);
    }
  }
  return {
    action: "logs",
    ...(grep === undefined ? {} : { grep }),
    ...(conversation === undefined ? {} : { conversation }),
    ...(since === undefined ? {} : { since }),
    ...(limit === undefined ? {} : { limit }),
  };
}

function parseRouteLog(argv: readonly string[]): InspectArgs {
  let since: string | undefined;
  let format: "text" | "json" | "jsonl" = "text";
  let sawFormat = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--json" || token === "--jsonl") {
      if (sawFormat) throw new UsageError(ROUTE_LOG_USAGE);
      sawFormat = true;
      format = token === "--json" ? "json" : "jsonl";
      continue;
    }
    if (token === "--since" || token.startsWith("--since=")) {
      if (since !== undefined) throw new UsageError("--since was given twice");
      const read = readValue(argv, index, "--since", ROUTE_LOG_USAGE);
      index = read.index;
      since = parseSince(read.value, ROUTE_LOG_USAGE);
      continue;
    }
    throw unexpected(token, ROUTE_LOG_USAGE);
  }
  return {
    action: "route-log",
    ...(since === undefined ? {} : { since }),
    format,
  };
}

function optionName(token: string, options: readonly string[]): string | undefined {
  const found = options.find((option) => token === option || token.startsWith(`${option}=`));
  if (found === undefined && token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
  return found;
}

function unexpected(token: string, usage: string): UsageError {
  if (token.startsWith("-")) return new UsageError(`unknown option ${token}`);
  return new UsageError(usage);
}

function readValue(
  argv: readonly string[],
  index: number,
  flag: string,
  usage: string,
): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(usage);
  if (token.startsWith(`${flag}=`)) {
    const value = token.slice(flag.length + 1);
    if (value.length === 0) throw new UsageError(usage);
    return { value, index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("-")) throw new UsageError(usage);
  return { value, index: index + 1 };
}

function ensureAbsent(current: unknown, flag: string): void {
  if (current !== undefined) throw new UsageError(`${flag} was given twice`);
}

function choice<T extends string>(value: string, options: readonly T[], flag: string): T {
  if ((options as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`${flag} must be one of ${options.join(", ")}`);
}

function clampLimit(value: string, max: number, usage: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`limit must be a positive integer: ${usage}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new UsageError(`limit must be a positive integer: ${usage}`);
  return Math.min(parsed, max);
}

function kindList(value: string): readonly InspectThreadKind[] {
  const parts = value.split(",").map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) throw new UsageError(THREAD_USAGE);
  const chosen: InspectThreadKind[] = [];
  for (const part of parts) {
    const kind = choice(part, THREAD_KINDS, "--kinds");
    if (!chosen.includes(kind)) chosen.push(kind);
  }
  return chosen;
}

function formatTurns(turns: Result<"inspect.turns">["turns"]): string {
  if (turns.length === 0) return "no turns\n";
  return turns
    .map((turn) => {
      const parts = [
        shortId(turn.id),
        `${turn.kind}/${turn.bot}`,
        turn.trigger,
        turn.state,
        `queued=${turn.queued ? "1" : "0"}`,
        `${turn.startedAt}..${turn.endedAt ?? "-"}`,
        formatAge(turn.ageSeconds),
      ];
      if (turn.promptHead.length > 0) parts.push(turn.promptHead);
      return `${parts.join("  ")}\n`;
    })
    .join("");
}

function formatQueue(conversations: Result<"inspect.queue">["conversations"]): string {
  if (conversations.length === 0) return "no active or queued turns\n";
  const lines: string[] = [];
  for (const conversation of conversations) {
    lines.push(`${conversation.id}  ${conversation.kind}/${conversation.bot}`);
    if (conversation.active.length === 0 && conversation.queued.length === 0) {
      lines.push("  idle");
      continue;
    }
    for (const turn of conversation.active) appendQueueTurn(lines, "active", turn);
    for (const turn of conversation.queued) appendQueueTurn(lines, "queued", turn);
  }
  return `${lines.join("\n")}\n`;
}

function appendQueueTurn(
  lines: string[],
  label: "active" | "queued",
  turn: Result<"inspect.queue">["conversations"][number]["active"][number],
): void {
  const head = [label, shortId(turn.id), turn.trigger];
  if (turn.position !== undefined) head.push(`pos=${String(turn.position)}`);
  head.push(formatAge(turn.ageSeconds));
  if (turn.wakeLines !== undefined && turn.wakeLines.length > 0) {
    lines.push(`  ${head.join("  ")}`);
    for (const line of turn.wakeLines) lines.push(`    ${line}`);
    return;
  }
  if (turn.promptHead.length > 0) head.push(turn.promptHead);
  lines.push(`  ${head.join("  ")}`);
}

function formatConversations(conversations: Result<"inspect.conversations">["conversations"]): string {
  if (conversations.length === 0) return "no conversations\n";
  return conversations
    .map((conversation) =>
      [
        conversation.id,
        conversation.kind,
        `bot=${conversation.bot}`,
        `team=${conversation.team ?? "-"}`,
        conversation.lastActivity,
      ].join("  "),
    )
    .map((line) => `${line}\n`)
    .join("");
}

function formatThread(result: Result<"inspect.thread">): string {
  if (result.messages.length === 0) return "no messages\n";
  const lines = result.messages.map((message) => {
    const parts = [
      message.createdAt,
      message.kind,
      message.author,
      message.turnState ?? "-",
    ];
    if (message.textHead.length > 0) parts.push(message.textHead);
    return parts.join("  ");
  });
  if (result.more) lines.push("more messages omitted");
  return `${lines.join("\n")}\n`;
}

function formatWorker(worker: Result<"inspect.worker">): string {
  const lines = [
    `id: ${worker.id}`,
    `bot: ${worker.bot}`,
    `conversation: ${worker.conversation}`,
    `turn: ${worker.turn ?? "-"}`,
    `kind: ${worker.kind}`,
    `engine: ${worker.engine ?? "-"}`,
    `model: ${worker.model ?? "-"}`,
    `account: ${worker.account ?? "-"}`,
    `status: ${worker.status}`,
    `seen: ${worker.seen ? "yes" : "no"}`,
    `title: ${worker.title}`,
    `started: ${worker.startedAt}`,
    `updated: ${worker.updatedAt}`,
    `folder: ${worker.folder ?? "-"}`,
    `transcript: ${worker.transcript ?? "-"}`,
    `transcript path: ${worker.transcriptPath ?? "-"}`,
    `device: ${worker.device ?? "-"}`,
  ];
  if (worker.recentTurns.length === 0) lines.push("recent turns: none");
  else {
    lines.push("recent turns:");
    for (const turn of worker.recentTurns) {
      const parts = [
        shortId(turn.id),
        turn.trigger,
        turn.state,
        `${turn.startedAt}..${turn.endedAt ?? "-"}`,
        formatAge(turn.ageSeconds),
      ];
      if (turn.promptHead.length > 0) parts.push(turn.promptHead);
      lines.push(`  ${parts.join("  ")}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function formatLogs(lines: Result<"inspect.logs">["lines"]): string {
  if (lines.length === 0) return "no log lines\n";
  return lines
    .map((line) => {
      const parts = [line.ts ?? "-", line.level ?? "-", line.event ?? "-"];
      if (line.fields.length > 0) parts.push(line.fields);
      return `${parts.join("  ")}\n`;
    })
    .join("");
}

function shortId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8);
}

function formatAge(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h${String(minutes % 60)}m`;
  const days = Math.floor(hours / 24);
  return `${String(days)}d${String(hours % 24)}h`;
}
