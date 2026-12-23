import { isPlainObject } from "@chaeyn/classify-protocol";
import { writeAudit } from "./audit.js";
import { buildDraftPreview } from "./draft.js";
import { APPROVAL_EXPIRED } from "./constants.js";
import { observedOf, pendingCallArguments, registerPendingEdit, unregisterPendingEdit } from "./edit.js";
import { markApprovalPreview, markPreviewApproved, recordPreview } from "./previews.js";
import { requestApproval } from "./store.js";
import { displayTokenArguments } from "../tools/token-args.js";
import { assessInstalled, type ToolAssessment } from "../tools/run.js";
import type { LoopHost, StoredToolCall, ToolOutcome } from "../loop/engine.js";
import { Cancelled } from "../providers/index.js";

type RuledAssessment = Extract<ToolAssessment, { kind: "ruled" }>;

export async function approveToolCall(
  host: LoopHost,
  call: StoredToolCall,
  execute: (call: StoredToolCall) => Promise<ToolOutcome>,
): Promise<ToolOutcome> {
  const assessed = await assessInstalled(call);
  if (assessed === null) return execute(call);
  if (assessed.kind === "stored") return execute(call);
  const recheck = async (): Promise<boolean> => {
    const again = await assessInstalled(call);
    return again !== null && again.kind !== "stored" && again.decision === "allow";
  };
  return approveRuled(host, call, assessed, recheck, execute);
}

export async function approveRuled(
  host: LoopHost,
  call: StoredToolCall,
  assessed: RuledAssessment,
  recheck: () => Promise<boolean>,
  execute: (call: StoredToolCall, approvalId: string | null) => Promise<ToolOutcome>,
): Promise<ToolOutcome> {
  const now = host.now().toISOString();
  const actor = `bot:${call.botId}`;
  if (assessed.decision === "allow") {
    writeAudit(host.db, now, actor, "tool.allow", assessed.tool);
    const outcome = await execute(call, null);
    recordPreviewOutcome(host, call, outcome, false, null);
    return outcome;
  }
  if (assessed.decision === "deny") {
    writeAudit(host.db, now, actor, "tool.deny", assessed.tool);
    return denied("This call is not allowed.");
  }
  const created: { id: string | null } = { id: null };
  const common = {
    db: host.db,
    hub: host.hub,
    now,
    botId: call.botId,
    conversationId: call.conversationId,
    turnId: call.turnId,
    tool: assessed.tool,
    summary: assessed.summary,
    detail: assessed.detail,
    actor,
    signal: call.signal,
    onCreated: (id: string) => {
      created.id = id;
      if (assessed.draft !== undefined && assessed.edit !== undefined) {
        registerPendingEdit({
          approvalId: id,
          botId: call.botId,
          messageId: call.messageId,
          wrapper: wrapperOf(call.arguments),
          call: assessed.edit,
          binding: assessed.binding ?? "",
        });
      }
    },
    ...(assessed.binding === undefined ? {} : { binding: assessed.binding }),
  };
  const observed = assessed.edit === undefined ? null : observedOf(assessed.edit.plan);
  try {
    const answer =
      assessed.draft === undefined
        ? await requestApproval({ ...common, recheck })
        : await requestApproval({
            ...common,
            kind: "draft",
            preview: buildDraftPreview(assessed.draft),
            ...(observed === null ? {} : { observed }),
          });
    if (call.signal.aborted) throw new Cancelled();
    if (answer === "allow") {
      const approvalId = created.id;
      const pendingCall = approvalId === null ? null : pendingCallArguments(approvalId);
      const edited = pendingCall !== null && pendingCall.edited;
      const finalCall =
        pendingCall !== null && pendingCall.edited
          ? { ...call, arguments: JSON.stringify({ ...pendingCall.wrapper, arguments: pendingCall.toolArguments }) }
          : call;
      const outcome = await execute({ ...finalCall, granted: true }, approvalId);
      if (assessed.previewId !== undefined && !edited) markPreviewApproved(host.db, assessed.previewId, approvalId, now);
      recordPreviewOutcome(host, finalCall, outcome, true, approvalId);
      if (pendingCall !== null && pendingCall.edited) {
        return editedOutcome(outcome, pendingCall.toolArguments, finalCall.arguments);
      }
      return outcome;
    }
    if (answer === "expire") return denied(APPROVAL_EXPIRED);
    return denied("This call is not allowed.");
  } finally {
    if (created.id !== null) unregisterPendingEdit(created.id);
  }
}

function wrapperOf(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function editedOutcome(outcome: ToolOutcome, toolArguments: Record<string, unknown>, callArguments: string): ToolOutcome {
  const display = displayTokenArguments(toolArguments);
  const note = `The person edited the text before sending. Final arguments: ${JSON.stringify(display)}`;
  return {
    ...outcome,
    arguments: callArguments,
    ...(outcome.status === "done" ? { text: outcome.text.length > 0 ? `${outcome.text}\n\n${note}` : note } : {}),
  };
}

function recordPreviewOutcome(
  host: LoopHost,
  call: StoredToolCall,
  outcome: ToolOutcome,
  approved: boolean,
  approvalId: string | null,
): void {
  const preview = outcome.preview;
  if (preview === undefined) return;
  const now = host.now().toISOString();
  if (approved && preview.matchedPreviewId !== null) {
    markPreviewApproved(host.db, preview.matchedPreviewId, approvalId, now);
  }
  recordPreview(host.db, {
    botId: call.botId,
    conversationId: call.conversationId,
    address: preview.address,
    tool: preview.tool,
    arguments: preview.arguments,
    plan: preview.plan,
    approved,
    approvalId,
    now,
  });
  if (approved && approvalId !== null) {
    markApprovalPreview(host.db, approvalId, now);
    host.hub.flush();
  }
}

function denied(text: string): ToolOutcome {
  return { status: "denied", summary: "Not allowed", text };
}
