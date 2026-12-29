import { randomUUID } from "node:crypto";
import { approveToolCall } from "../../approvals/tool.js";
import { clipText, insertMessage, listStoredMessages, updateStep, type StepData } from "../../conversations/messages.js";
import { appendEvent, withTransaction } from "../../db/database.js";
import type { LoopHost, StoredToolCall, ToolOutcome } from "../../loop/engine.js";
import { redactStoredText } from "../../tools/redact.js";
import { deriveStepMeta } from "../../tools/step-meta.js";
import { storeStepImages } from "../../media/store.js";
import type { AgentToolCall, AgentToolResult } from "../types.js";
import { readCompaction } from "../../loop/compact.js";
import { sentResult } from "../../loop/sent-result.js";
import { STEP_LIMIT_NOTE } from "../../loop/step-limit.js";

export type ToolBudget = { n: number };

const LIMIT_TEXT = "the step limit was reached";

export async function runAgentTool(input: {
  readonly host: LoopHost;
  readonly botId: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly batch: string;
  readonly signal: AbortSignal;
  readonly limit: number;
  readonly budget: ToolBudget;
  readonly call: AgentToolCall;
  readonly execute: (call: StoredToolCall) => Promise<ToolOutcome>;
  readonly messageId?: string | null;
}): Promise<AgentToolResult> {
  const now = input.host.now().toISOString();
  const messageId = input.messageId ?? randomUUID();
  const callId = input.call.callId.length > 0 ? input.call.callId : randomUUID();
  const name = input.call.name.length > 0 ? input.call.name : "tool";
  const args = argumentsText(input.call.arguments);
  const narration = input.call.narration.length > 0 ? clipText(input.call.narration) : null;
  if (input.budget.n >= input.limit - 1) {
    writeStep(input, messageId, failedStep(input, name, callId, args, narration), now);
    return { text: STEP_LIMIT_NOTE, isError: true };
  }
  input.budget.n += 1;
  const running: StepData = {
    tool: name,
    status: "running",
    summary: "",
    narration,
    callId,
    arguments: args,
    ...stepMeta(input, name, args),
    batch: input.batch,
  };
  writeStep(input, messageId, running, now);
  const outcome = await approveToolCall(
    input.host,
    {
      id: callId,
      name,
      arguments: args,
      botId: input.botId,
      conversationId: input.conversationId,
      turnId: input.turnId,
      messageId,
      signal: input.signal,
    },
    input.execute,
  );
  const finalArguments = outcome.arguments ?? running.arguments;
  const meta = stepMeta(input, name, finalArguments);
  const base: StepData = {
    ...running,
    ...meta,
    arguments: finalArguments,
    status: outcome.status,
    summary: clipText(redactStoredText(outcome.summary)),
    result: clipText(redactStoredText(outcome.text)),
    ...(outcome.suggestions === undefined ? {} : { suggestions: outcome.suggestions }),
  };
  if (input.signal.aborted) return { text: sentForm(input, messageId, base.result ?? ""), isError: true };
  const images = await storeStepImages({
    db: input.host.db,
    dataDir: input.host.dataDir,
    conversationId: input.conversationId,
    kind: meta.kind,
    content: outcome.content,
    now: input.host.now().toISOString(),
  });
  const stored: StepData = images.length === 0 ? base : { ...base, images };
  withTransaction(input.host.db, () => {
    updateStep(input.host.db, messageId, stored);
    appendEvent(input.host.db, { type: "message", ref: messageId, createdAt: input.host.now().toISOString() });
  });
  input.host.hub.flush();
  return {
    text: sentForm(input, messageId, stored.result ?? ""),
    isError: outcome.status !== "done",
    ...(outcome.content === undefined ? {} : { content: outcome.content }),
  };
}

function sentForm(
  input: { readonly host: LoopHost; readonly conversationId: string },
  messageId: string,
  text: string,
): string {
  const compaction = readCompaction(input.host.db, input.conversationId);
  const rows = listStoredMessages(input.host.db, input.conversationId, compaction.throughSeq);
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (row.message.kind !== "step" || row.message.id === messageId) continue;
    sentResult(row.step?.result ?? "", row.message.id, seen);
  }
  return sentResult(text, messageId, seen);
}

function stepMeta(input: { readonly call: AgentToolCall }, tool: string, args: string): ReturnType<typeof deriveStepMeta> {
  return deriveStepMeta({
    tool,
    arguments: args,
    ...(input.call.acpKind === undefined ? {} : { acpKind: input.call.acpKind }),
    ...(input.call.purpose === undefined ? {} : { purpose: input.call.purpose }),
  });
}

function failedStep(
  input: { readonly call: AgentToolCall; readonly batch: string },
  name: string,
  callId: string,
  args: string,
  narration: string | null,
): StepData {
  return {
    tool: name,
    status: "failed",
    summary: LIMIT_TEXT,
    narration,
    callId,
    arguments: args,
    ...stepMeta(input, name, args),
    batch: input.batch,
    result: LIMIT_TEXT,
  };
}

function writeStep(
  input: { readonly host: LoopHost; readonly conversationId: string; readonly botId: string; readonly turnId: string },
  messageId: string,
  data: StepData,
  now: string,
): void {
  withTransaction(input.host.db, () => {
    insertMessage(input.host.db, {
      id: messageId,
      conversationId: input.conversationId,
      kind: "step",
      authorBotId: input.botId,
      turnId: input.turnId,
      text: data.summary,
      data,
      createdAt: now,
      unread: false,
    });
    appendEvent(input.host.db, { type: "message", ref: messageId, createdAt: now });
  });
  input.host.hub.flush();
}

function argumentsText(value: unknown): string {
  if (typeof value === "string") return value.length > 0 ? value : "{}";
  try {
    const text = JSON.stringify(value ?? {});
    return typeof text === "string" && text.length > 0 ? text : "{}";
  } catch {
    return "{}";
  }
}
