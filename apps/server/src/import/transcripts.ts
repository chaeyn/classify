import { createHash } from "node:crypto";
import { isPlainObject } from "@chaeyn/classify-protocol";
import type { PlannedAttempt, PlannedMessage, PlannedMessageKind, PlannedReaction, PlannedTurn, Skipped } from "./model.js";

const SILENT_TOKENS = new Set(["NO_REPLY", "HEARTBEAT_OK", "ANNOUNCE_SKIP", "REPLY_SKIP", "VISIBLE REPLY SENT."]);
const WAKE_MARKERS = [
  "[OpenClaw heartbeat poll]",
  "[OpenClaw cron wake]",
  "[OpenClaw exec completion]",
  "[OpenClaw session event]",
] as const;
const TOOL_CALL_TYPES = new Set(["toolcall", "tool_use", "tooluse"]);
const TOOL_RESULT_TYPES = new Set(["tool_result", "toolresult"]);
const CRON_TAG = /^\[cron:[^\s\]]+(?:\s+[^\]]+)?\]/;

type SessionKind = "main" | "older" | "card";

interface TranscriptSession {
  readonly botId: string;
  readonly key: string;
  readonly kind: SessionKind;
  readonly name: string;
}

interface TranscriptResult {
  readonly messages: readonly PlannedMessage[];
  readonly turns: readonly PlannedTurn[];
  readonly reactions: readonly PlannedReaction[];
  readonly sourceMessages: number;
  readonly sourceCards: number;
  readonly skipped: readonly Skipped[];
}

export function sessionKind(key: string): SessionKind | null {
  if (key.includes(":briefing") || key.includes(":cron:")) return "card";
  if (key.includes(":maru-")) return "older";
  if (key.endsWith(":main")) return "main";
  return null;
}

function rowId(kind: string, sourceId: string): string {
  return `imp-${kind}-${createHash("sha256").update(sourceId).digest("hex").slice(0, 24)}`;
}

export function readTranscript(lines: readonly string[], session: TranscriptSession, now: string): TranscriptResult {
  const messages: PlannedMessage[] = [];
  const turns: PlannedTurn[] = [];
  const reactions: PlannedReaction[] = [];
  const skipped: Skipped[] = [];
  const carried: string[] = [];
  let sourceMessages = 0;
  let sourceCards = 0;
  let lastUser: string | null = null;

  for (const [index, line] of lines.entries()) {
    if (line.length === 0) continue;
    const lineId = `${session.key}:${String(index + 1)}`;
    const parsed = parseLine(line);
    if (parsed === "unreadable") {
      skipped.push({ kind: "transcript", sourceId: lineId, reason: "not JSON" });
      continue;
    }
    if (parsed === null) continue;
    const row = isPlainObject(parsed["message"]) ? parsed["message"] : parsed;
    const createdAt = isoOf(row["timestamp"], now);
    const role = typeof row["role"] === "string" ? row["role"] : "";
    const body = textOf(row);

    if (session.kind === "card") {
      sourceCards += 1;
      if (role !== "assistant") {
        carried.push(line);
        skipped.push({ kind: "transcript", sourceId: lineId, reason: "scheduler prompt" });
        continue;
      }
      if (isSilent(body)) {
        carried.push(line);
        skipped.push({ kind: "routine_run", sourceId: session.key, reason: "quiet run" });
        continue;
      }
      const card = push(messages, session, lineId, "card", body, { routine: null }, createdAt, rawOf(carried, line), null);
      carried.length = 0;
      readReactions(row, session, lineId, card.id, createdAt, reactions, skipped);
      continue;
    }

    sourceMessages += 1;
    if (role !== "user" && role !== "assistant") {
      carried.push(line);
      skipped.push({ kind: "transcript", sourceId: lineId, reason: `${role === "" ? "unknown" : role} row` });
      continue;
    }
    if (role === "user" && isSchedulerPrompt(row, body)) {
      carried.push(line);
      skipped.push({ kind: "transcript", sourceId: lineId, reason: "scheduler prompt" });
      continue;
    }
    if (role === "assistant" && isDeliveryMirror(row)) {
      carried.push(line);
      skipped.push({ kind: "transcript", sourceId: lineId, reason: "delivery mirror" });
      continue;
    }
    const calls = role === "assistant" ? toolCalls(row) : [];
    if (role === "assistant" && calls.length === 0 && isSilent(body)) {
      carried.push(line);
      skipped.push({ kind: "transcript", sourceId: lineId, reason: "silent token" });
      continue;
    }
    const failure = role === "assistant" ? failureOf(row) : null;
    if (body.trim().length === 0 && calls.length === 0 && failure === null) {
      carried.push(line);
      skipped.push({ kind: "transcript", sourceId: lineId, reason: "empty text" });
      continue;
    }

    const raw = rawOf(carried, line);
    carried.length = 0;
    const turn = failure === null ? null : pushTurn(turns, session, lineId, createdAt, row, failure);
    const turnId = turn?.id ?? null;
    if (body.trim().length > 0) {
      const kind: PlannedMessageKind = role === "user" ? "user" : "assistant";
      const data =
        role === "user"
          ? { attachments: [], ...replyToOf(row) }
          : { post: "reply", attachments: [], model: null };
      const stored = push(messages, session, lineId, kind, body, data, createdAt, raw, turnId);
      readReactions(row, session, lineId, stored.id, createdAt, reactions, skipped);
      if (role === "user") lastUser = stored.id;
    }
    const results = toolResults(row);
    for (const [callIndex, call] of calls.entries()) {
      const callId = str(call["id"]) ?? `${lineId}:call:${String(callIndex)}`;
      const result = results.get(callId);
      push(
        messages,
        session,
        `${lineId}:call:${String(callIndex)}`,
        "step",
        "",
        {
          tool: toolName(call),
          status: result === undefined ? "running" : result.error ? "failed" : "done",
          summary: result === undefined ? "" : firstLine(result.output),
          narration: null,
          callId,
          arguments: toolArguments(call),
          batch: session.key,
          ...(result === undefined ? {} : { result: result.output }),
        },
        createdAt,
        raw,
        turnId,
      );
    }
    if (turn !== null) {
      push(messages, session, `${lineId}:failed`, "event", failure ?? "", { type: "turn-failed" }, createdAt, raw, turn.id);
      if (lastUser !== null) {
        const index = messages.findIndex((item) => item.id === lastUser);
        const user = messages[index];
        if (user !== undefined && user.turnSourceId === null) messages[index] = { ...user, turnSourceId: turn.id };
      }
    }
  }

  if (carried.length > 0) {
    const last = messages[messages.length - 1];
    if (last !== undefined) messages[messages.length - 1] = { ...last, raw: rawOf(carried, "") };
  }

  return { messages, turns, reactions, sourceMessages, sourceCards, skipped };
}

function rawOf(carried: readonly string[], line: string): string {
  return [...carried, line].filter((item) => item.length > 0).join("\n");
}

export function compareMessages(left: PlannedMessage, right: PlannedMessage): number {
  if (left.createdAt < right.createdAt) return -1;
  if (left.createdAt > right.createdAt) return 1;
  if (left.sourceId < right.sourceId) return -1;
  if (left.sourceId > right.sourceId) return 1;
  return 0;
}

function push(
  messages: PlannedMessage[],
  session: TranscriptSession,
  sourceId: string,
  kind: PlannedMessageKind,
  text: string,
  data: Readonly<Record<string, unknown>>,
  createdAt: string,
  raw: string,
  turnSourceId: string | null,
): PlannedMessage {
  const full = `${session.botId}\n${sourceId}`;
  const stored: PlannedMessage = {
    sourceId: full,
    id: rowId(kind, full),
    botId: session.botId,
    kind,
    text,
    data,
    turnSourceId,
    createdAt,
    raw,
  };
  messages.push(stored);
  return stored;
}

function pushTurn(
  turns: PlannedTurn[],
  session: TranscriptSession,
  sourceId: string,
  createdAt: string,
  row: Record<string, unknown>,
  error: string,
): PlannedTurn {
  const full = `${session.botId}\n${sourceId}:turn`;
  const provider = str(row["provider"]) ?? "unknown";
  const attempt: PlannedAttempt = {
    account: accountId(provider),
    accountLabel: provider,
    model: str(row["model"]) ?? "unknown",
    outcome: "failed",
    error,
  };
  const turn: PlannedTurn = {
    sourceId: full,
    id: rowId("turn", full),
    botId: session.botId,
    trigger: "user",
    status: "error",
    startedAt: createdAt,
    endedAt: createdAt,
    attempts: [attempt],
    error,
  };
  turns.push(turn);
  return turn;
}

function readReactions(
  row: Record<string, unknown>,
  session: TranscriptSession,
  sourceId: string,
  messageId: string,
  createdAt: string,
  reactions: PlannedReaction[],
  skipped: Skipped[],
): void {
  const list = row["reactions"];
  if (!Array.isArray(list)) return;
  for (const [index, item] of list.entries()) {
    if (!isPlainObject(item)) continue;
    const emoji = str(item["emoji"]);
    if (emoji === null) {
      skipped.push({ kind: "reaction", sourceId: `${sourceId}:reaction:${String(index)}`, reason: "no emoji" });
      continue;
    }
    reactions.push({
      sourceId: `${session.botId}\n${sourceId}:reaction:${String(index)}`,
      messageId,
      actor: str(item["actor"]) ?? "user",
      emoji,
      createdAt: str(item["createdAt"]) ?? createdAt,
    });
  }
}

function parseLine(line: string): Record<string, unknown> | "unreadable" | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    return "unreadable";
  }
  if (!isPlainObject(parsed)) return "unreadable";
  if (parsed["type"] !== "message") return null;
  return parsed;
}

function textOf(row: Record<string, unknown>): string {
  const content = row["content"];
  if (typeof content === "string") return content;
  if (typeof row["text"] === "string") return row["text"];
  if (!Array.isArray(content)) return "";
  return content
    .filter(isPlainObject)
    .flatMap((block) => (block["type"] === "text" && typeof block["text"] === "string" ? [block["text"]] : []))
    .join("");
}

function blocksOf(row: Record<string, unknown>): Record<string, unknown>[] {
  const content = row["content"];
  if (!Array.isArray(content)) return [];
  return content.filter(isPlainObject);
}

function toolCalls(row: Record<string, unknown>): Record<string, unknown>[] {
  return blocksOf(row).filter((block) => TOOL_CALL_TYPES.has(String(block["type"]).toLowerCase()));
}

function toolResults(row: Record<string, unknown>): Map<string, { readonly output: string; readonly error: boolean }> {
  const found = new Map<string, { readonly output: string; readonly error: boolean }>();
  for (const block of blocksOf(row)) {
    if (!TOOL_RESULT_TYPES.has(String(block["type"]).toLowerCase())) continue;
    const id = str(block["tool_use_id"]) ?? str(block["toolCallId"]);
    if (id === null) continue;
    found.set(id, {
      output: outputOf(block["content"]),
      error: block["is_error"] === true || block["isError"] === true,
    });
  }
  return found;
}

function outputOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) {
    return value.flatMap((block) => (isPlainObject(block) && typeof block["text"] === "string" ? [block["text"]] : [])).join("");
  }
  return JSON.stringify(value);
}

function toolName(block: Record<string, unknown>): string {
  const direct = str(block["name"]) ?? str(block["toolName"]) ?? str(block["tool"]);
  if (direct !== null) return direct;
  const fn = isPlainObject(block["function"]) ? block["function"] : null;
  return (fn === null ? null : str(fn["name"])) ?? "tool";
}

function toolArguments(block: Record<string, unknown>): string {
  const value = block["arguments"] ?? block["input"] ?? block["args"];
  if (typeof value === "string") return value.length > 0 ? value : "{}";
  if (value === undefined || value === null) return "{}";
  return JSON.stringify(value);
}

function replyToOf(row: Record<string, unknown>): Record<string, string> {
  const meta = isPlainObject(row["__openclaw"]) ? row["__openclaw"] : {};
  const id = str(meta["replyToId"]);
  return id === null ? {} : { replyTo: id };
}

function isDeliveryMirror(row: Record<string, unknown>): boolean {
  if (row["provider"] === "openclaw" && row["model"] === "delivery-mirror") return true;
  return isPlainObject(row["openclawDeliveryMirror"]) || isPlainObject(row["openclawMessageToolMirror"]);
}

function isSchedulerPrompt(row: Record<string, unknown>, body: string): boolean {
  if (row["display"] === false) return true;
  const provenance = isPlainObject(row["provenance"]) ? row["provenance"] : null;
  if (provenance !== null && (provenance["kind"] === "internal_system" || provenance["kind"] === "inter_session")) {
    return true;
  }
  const trimmed = body.trim();
  if (CRON_TAG.test(trimmed)) return true;
  return WAKE_MARKERS.some((marker) => trimmed === marker || trimmed.startsWith(`${marker}\n`));
}

function isSilent(body: string): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0) return true;
  return SILENT_TOKENS.has(trimmed.toUpperCase());
}

function failureOf(row: Record<string, unknown>): string | null {
  if (row["stopReason"] !== "error") return null;
  return str(row["errorMessage"]) ?? "The model returned an error without details.";
}

function firstLine(value: string): string {
  const line = value.split("\n").find((item) => item.trim().length > 0) ?? "";
  return line.length <= 200 ? line : line.slice(0, 200);
}

function accountId(provider: string): string {
  const cleaned = provider.replace(/[^A-Za-z0-9._:-]/g, "-");
  return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `provider-${cleaned}`;
}

function isoOf(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
