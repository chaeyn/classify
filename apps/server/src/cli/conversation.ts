import { randomUUID } from "node:crypto";
import {
  array,
  attachment,
  parse,
  PERMISSION_MODES,
  type Attachment,
  type Message,
  type PermissionMode,
  type QueuedItem,
} from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

type ChainEntry = { readonly account: string; readonly model: string };

export type ConversationArgs =
  | { readonly action: "read"; readonly id: string; readonly before?: number; readonly limit?: number }
  | {
      readonly action: "search";
      readonly query: string;
      readonly bot?: string;
      readonly from?: string;
      readonly to?: string;
      readonly limit?: number;
    }
  | { readonly action: "send"; readonly id: string; readonly text: string }
  | { readonly action: "stop"; readonly id: string }
  | { readonly action: "retry"; readonly id: string; readonly turn: string }
  | {
      readonly action: "edit";
      readonly id: string;
      readonly message: string;
      readonly text: string;
      readonly attachments?: readonly Attachment[];
    }
  | {
      readonly action: "settings";
      readonly id: string;
      readonly model?: ChainEntry | null;
      readonly effort?: string | null;
      readonly ignored?: true;
    }
  | { readonly action: "mark-read"; readonly id: string; readonly seq: number }
  | { readonly action: "queue"; readonly sub: "list"; readonly id: string }
  | { readonly action: "queue"; readonly sub: "edit"; readonly id: string; readonly turn: string; readonly text: string }
  | { readonly action: "queue"; readonly sub: "rm" | "send-now"; readonly id: string; readonly turn: string }
  | { readonly action: "queue"; readonly sub: "move"; readonly id: string; readonly turn: string; readonly index: number };

export const CONVERSATION_USAGE = `  conversation read <id> [--before <seq>] [--limit <n>]
                                       print one page of a conversation
  conversation search <text> [--bot <id>] [--from <time>] [--to <time>] [--limit <n>]
                                       find past messages by their words
  conversation send <id> <text>        send as the person
  conversation stop <id>               stop the running turn
  conversation retry <id> <turn>       run a turn again
  conversation edit <id> <message> <text> [--attachments <json>]
                                       replace a message and run again; the JSON
                                       array of { media, name, type, size }
                                       replaces its files, omitted keeps them
  conversation settings <id> [--model <account> <model> | --no-model]
               [--effort <level> | --no-effort]
  conversation mark-read <id> <seq>    set read-through
  conversation queue list <id>         list the turns waiting to run
  conversation queue edit <id> <turn> <text>
                                       replace a waiting message
  conversation queue rm <id> <turn>    drop a waiting turn
  conversation queue move <id> <turn> <index>
                                       put a waiting turn at a position
  conversation queue send-now <id> <turn>
                                       start a waiting turn now
`;

export function parseConversationArgs(argv: readonly string[]): ConversationArgs {
  const [action, ...rest] = argv;
  if (action === "read") return parseRead(rest);
  if (action === "search") return parseSearch(rest);
  if (action === "send") return parseSend(rest);
  if (action === "stop") return { action, id: one(rest, "usage: classify conversation stop <id>") };
  if (action === "retry") return parseRetry(rest);
  if (action === "edit") return parseEdit(rest);
  if (action === "settings") return parseSettings(rest);
  if (action === "mark-read") return parseMarkRead(rest);
  if (action === "queue") return parseQueue(rest);
  throw new UsageError("usage: classify conversation read | search | send | stop | retry | edit | settings | mark-read | queue");
}

export async function runConversation(args: ConversationArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  switch (args.action) {
    case "read": {
      const page = await callMethod(
        socketPath,
        "conversation.read",
        {
          conversation: args.id,
          ...(args.before === undefined ? {} : { before: args.before }),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
        },
        undefined,
        env,
      );
      if (page.messages.length === 0) return "no messages\n";
      return page.messages.map((message) => `${formatMessage(message)}\n`).join("");
    }
    case "search": {
      const found = await callMethod(
        socketPath,
        "message.search",
        {
          query: args.query,
          ...(args.bot === undefined ? {} : { bot: args.bot }),
          ...(args.from === undefined ? {} : { from: args.from }),
          ...(args.to === undefined ? {} : { to: args.to }),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
        },
        undefined,
        env,
      );
      if (found.hits.length === 0) return "no matches\n";
      return found.hits.map((hit) => `${hit.createdAt}  ${hit.conversation}  ${hit.message}  ${hit.snippet}\n`).join("");
    }
    case "send": {
      const sent = await callMethod(
        socketPath,
        "conversation.send",
        { conversation: args.id, id: randomUUID(), text: args.text },
        undefined,
        env,
      );
      return `${sent.message}  ${sent.turn}\n`;
    }
    case "stop":
      await callMethod(socketPath, "conversation.stop", { conversation: args.id, key: randomUUID() }, undefined, env);
      return `stopped ${args.id}\n`;
    case "retry": {
      const retried = await callMethod(
        socketPath,
        "conversation.retry",
        { conversation: args.id, turn: args.turn, key: randomUUID() },
        undefined,
        env,
      );
      return `${retried.turn}\n`;
    }
    case "edit": {
      const edited = await callMethod(
        socketPath,
        "conversation.edit",
        {
          conversation: args.id,
          message: args.message,
          text: args.text,
          key: randomUUID(),
          ...(args.attachments === undefined ? {} : { attachments: args.attachments }),
        },
        undefined,
        env,
      );
      return `${edited.turn}\n`;
    }
    case "settings": {
      const conversation = await callMethod(
        socketPath,
        "conversation.settings",
        {
          conversation: args.id,
          key: randomUUID(),
          ...(args.model === undefined ? {} : { model: args.model }),
          ...(args.effort === undefined ? {} : { effort: args.effort }),
        },
        undefined,
        env,
      );
      const model =
        conversation.model === null
          ? "-"
          : conversation.model.account === undefined
            ? conversation.model.model
            : `${conversation.model.account} ${conversation.model.model}`;
      return `permission: ${conversation.permission ?? "-"}\neffort: ${conversation.effort ?? "-"}\nmodel: ${model}\n`;
    }
    case "mark-read": {
      const marked = await callMethod(
        socketPath,
        "conversation.markRead",
        { conversation: args.id, seq: args.seq },
        undefined,
        env,
      );
      return `read ${String(marked.readSeq)}\nunread ${String(marked.unread)}\n`;
    }
    case "queue":
      return runQueue(args, socketPath, env);
  }
}

function parseRead(argv: readonly string[]): ConversationArgs {
  const id = argv[0];
  if (id === undefined || id.startsWith("-")) throw new UsageError("usage: classify conversation read <id>");
  let before: number | undefined;
  let limit: number | undefined;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--before" || token.startsWith("--before=")) {
      if (before !== undefined) throw new UsageError("--before was given twice");
      const read = readValue(argv, index, "--before");
      before = integerOf(read.value, "before");
      index = read.index;
      continue;
    }
    if (token === "--limit" || token.startsWith("--limit=")) {
      if (limit !== undefined) throw new UsageError("--limit was given twice");
      const read = readValue(argv, index, "--limit");
      limit = integerOf(read.value, "limit");
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  return {
    action: "read",
    id,
    ...(before === undefined ? {} : { before }),
    ...(limit === undefined ? {} : { limit }),
  };
}

function parseSearch(argv: readonly string[]): ConversationArgs {
  const words: string[] = [];
  const found: { bot?: string; from?: string; to?: string; limit?: number } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    const name = (["--bot", "--from", "--to", "--limit"] as const).find(
      (option) => token === option || token.startsWith(`${option}=`),
    );
    if (name === undefined) {
      if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
      words.push(token);
      continue;
    }
    const key = name.slice(2) as "bot" | "from" | "to" | "limit";
    if (found[key] !== undefined) throw new UsageError(`${name} was given twice`);
    const read = readValue(argv, index, name);
    index = read.index;
    if (key === "limit") found.limit = integerOf(read.value, "limit");
    else found[key] = read.value;
  }
  if (words.length === 0) throw new UsageError("usage: classify conversation search <text>");
  return { action: "search", query: words.join(" "), ...found };
}

function parseSend(argv: readonly string[]): ConversationArgs {
  const id = argv[0];
  if (id === undefined || id.startsWith("-")) throw new UsageError("usage: classify conversation send <id> <text>");
  const words: string[] = [];
  for (const token of argv.slice(1)) {
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  if (words.length === 0) throw new UsageError("usage: classify conversation send <id> <text>");
  return { action: "send", id, text: words.join(" ") };
}

function parseRetry(argv: readonly string[]): ConversationArgs {
  const id = argv[0];
  const turn = argv[1];
  if (id === undefined || turn === undefined || id.startsWith("-") || turn.startsWith("-") || argv.length !== 2) {
    throw new UsageError("usage: classify conversation retry <id> <turn>");
  }
  return { action: "retry", id, turn };
}

function parseEdit(argv: readonly string[]): ConversationArgs {
  const id = argv[0];
  const message = argv[1];
  if (id === undefined || message === undefined || id.startsWith("-") || message.startsWith("-")) {
    throw new UsageError("usage: classify conversation edit <id> <message> <text> [--attachments <json>]");
  }
  let attachments: readonly Attachment[] | undefined;
  const words: string[] = [];
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--attachments" || token.startsWith("--attachments=")) {
      if (attachments !== undefined) throw new UsageError("--attachments was given twice");
      const read = readValue(argv, index, "--attachments");
      attachments = parseAttachments(read.value);
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  if (words.length === 0) throw new UsageError("usage: classify conversation edit <id> <message> <text> [--attachments <json>]");
  return {
    action: "edit",
    id,
    message,
    text: words.join(" "),
    ...(attachments === undefined ? {} : { attachments }),
  };
}

function parseAttachments(value: string): readonly Attachment[] {
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    throw new UsageError("--attachments needs a JSON array");
  }
  const parsed = parse(array(attachment, { max: 20 }), raw);
  if (!parsed.ok) {
    const issue = parsed.issues[0];
    throw new UsageError(issue === undefined ? "--attachments needs a JSON array" : `attachments${issue.path}: ${issue.message}`);
  }
  return parsed.value;
}

function parseSettings(argv: readonly string[]): ConversationArgs {
  const id = argv[0];
  if (id === undefined || id.startsWith("-")) throw new UsageError("usage: classify conversation settings <id>");
  let model: ChainEntry | undefined;
  let clearModel = false;
  let effort: string | undefined;
  let clearEffort = false;
  let permission: PermissionMode | undefined;
  let confirm: "full-access" | undefined;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--model") {
      if (model !== undefined) throw new UsageError("--model was given twice");
      if (clearModel) throw new UsageError("--model and --no-model cannot be combined");
      const account = argv[index + 1];
      const name = argv[index + 2];
      if (
        account === undefined ||
        name === undefined ||
        account.length === 0 ||
        name.length === 0 ||
        account.startsWith("-") ||
        name.startsWith("-")
      ) {
        throw new UsageError("usage: --model <account> <model>");
      }
      model = { account, model: name };
      index += 2;
      continue;
    }
    if (token === "--no-model") {
      if (clearModel) throw new UsageError("--no-model was given twice");
      if (model !== undefined) throw new UsageError("--model and --no-model cannot be combined");
      clearModel = true;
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
    throw new UsageError(`unknown option ${token}`);
  }
  const ignored = permission !== undefined || confirm !== undefined;
  if (!ignored && model === undefined && !clearModel && effort === undefined && !clearEffort) {
    throw new UsageError("usage: classify conversation settings <id> needs a setting");
  }
  return {
    action: "settings",
    id,
    ...(ignored ? { ignored: true as const } : {}),
    ...(model !== undefined ? { model } : clearModel ? { model: null } : {}),
    ...(effort !== undefined ? { effort } : clearEffort ? { effort: null } : {}),
  };
}

function parseMarkRead(argv: readonly string[]): ConversationArgs {
  const id = argv[0];
  const seq = argv[1];
  if (id === undefined || seq === undefined || id.startsWith("-") || argv.length !== 2) {
    throw new UsageError("usage: classify conversation mark-read <id> <seq>");
  }
  return { action: "mark-read", id, seq: integerOf(seq, "seq") };
}

const QUEUE_USAGE = "usage: classify conversation queue list | edit | rm | move | send-now";

function parseQueue(argv: readonly string[]): ConversationArgs {
  const [sub, ...rest] = argv;
  if (sub === "list") return { action: "queue", sub, id: one(rest, "usage: classify conversation queue list <id>") };
  if (sub === "edit") {
    const usage = "usage: classify conversation queue edit <id> <turn> <text>";
    const [id, turn] = turnOf(rest, usage);
    const body = rest[2];
    if (body === undefined || rest.length !== 3) throw new UsageError(usage);
    return { action: "queue", sub, id, turn, text: body };
  }
  if (sub === "rm" || sub === "send-now") {
    const usage = `usage: classify conversation queue ${sub} <id> <turn>`;
    const [id, turn] = turnOf(rest, usage);
    if (rest.length !== 2) throw new UsageError(usage);
    return { action: "queue", sub, id, turn };
  }
  if (sub === "move") {
    const usage = "usage: classify conversation queue move <id> <turn> <index>";
    const [id, turn] = turnOf(rest, usage);
    const index = rest[2];
    if (index === undefined || rest.length !== 3) throw new UsageError(usage);
    return { action: "queue", sub, id, turn, index: integerOf(index, "index") };
  }
  throw new UsageError(QUEUE_USAGE);
}

function turnOf(argv: readonly string[], usage: string): readonly [string, string] {
  const [id, turn] = argv;
  if (id === undefined || turn === undefined || id.startsWith("-") || turn.startsWith("-")) throw new UsageError(usage);
  return [id, turn];
}

async function runQueue(
  args: Extract<ConversationArgs, { readonly action: "queue" }>,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const target = { conversation: args.id };
  switch (args.sub) {
    case "list": {
      const listed = await callMethod(socketPath, "conversation.queue.list", target, undefined, env);
      return formatQueue(listed.items);
    }
    case "edit": {
      const item = await callMethod(
        socketPath,
        "conversation.queue.edit",
        { ...target, turn: args.turn, text: args.text, key: randomUUID() },
        undefined,
        env,
      );
      return formatQueue([item]);
    }
    case "rm":
      await callMethod(socketPath, "conversation.queue.remove", { ...target, turn: args.turn, key: randomUUID() }, undefined, env);
      return `removed ${args.turn}\n`;
    case "move": {
      const moved = await callMethod(
        socketPath,
        "conversation.queue.move",
        { ...target, turn: args.turn, index: args.index, key: randomUUID() },
        undefined,
        env,
      );
      return formatQueue(moved.items);
    }
    case "send-now": {
      const sent = await callMethod(
        socketPath,
        "conversation.queue.sendNow",
        { ...target, turn: args.turn, key: randomUUID() },
        undefined,
        env,
      );
      return `${sent.turn}\n`;
    }
  }
}

function formatQueue(items: readonly QueuedItem[]): string {
  if (items.length === 0) return "no queued turns\n";
  return items.map((item) => `${String(item.position)}  ${item.turn}  ${item.text}\n`).join("");
}

function formatMessage(message: Message): string {
  const seq = String(message.seq);
  if (message.kind === "step") return `${seq}  step  ${message.tool}  ${message.summary}`;
  if (message.kind === "card") return `${seq}  card  ${message.text}${formatCardSuffix(message)}`;
  return `${seq}  ${message.kind}  ${message.text}`;
}

function formatCardSuffix(message: Extract<Message, { readonly kind: "card" }>): string {
  const parts: string[] = [];
  if (message.routineName !== undefined) parts.push(message.routineName);
  if (message.error !== undefined) parts.push(`error ${message.error.code}: ${message.error.message}`);
  return parts.length === 0 ? "" : `  ${parts.join("  ")}`;
}

function one(argv: readonly string[], usage: string): string {
  const [id, ...extra] = argv;
  if (id === undefined || id.startsWith("-") || extra.length > 0) throw new UsageError(usage);
  return id;
}

function integerOf(value: string, label: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`${label} must be an integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new UsageError(`${label} must be an integer`);
  return parsed;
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
