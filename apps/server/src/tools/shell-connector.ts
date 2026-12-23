import { randomUUID } from "node:crypto";
import type { Params, Result } from "@chaeyn/classify-protocol";
import { pendingBinding } from "../approvals/edit.js";
import { approveRuled } from "../approvals/tool.js";
import type { LoopHost, StoredToolCall, ToolOutcome } from "../loop/engine.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { assessShellConnectorCall, runShellConnectorCall } from "./run.js";

const NOT_ALLOWED: ToolOutcome = { status: "denied", summary: "Not allowed", text: "This call is not allowed." };

export async function callConnectorFromShell(
  host: LoopHost,
  caller: Caller,
  params: Params<"connector.call">,
): Promise<Result<"connector.call">> {
  if (caller.kind !== "bot") throw new MethodError("forbidden", "connector.call runs inside a bot turn");
  const call: StoredToolCall = {
    id: randomUUID(),
    name: "connector_call",
    arguments: JSON.stringify({ connection: params.connection, tool: params.tool, arguments: params.arguments }),
    botId: caller.botId,
    conversationId: caller.conversationId,
    turnId: caller.turnId,
    messageId: randomUUID(),
    signal: new AbortController().signal,
  };
  const first = await assessShellConnectorCall(call);
  if (first === null) throw new MethodError("unavailable", "connectors are not ready yet");
  if (first.kind === "refused") return resultOf(first.outcome);
  const recheck = async (): Promise<boolean> => {
    const again = await assessShellConnectorCall(call);
    return again?.kind === "ruled" && again.decision === "allow";
  };
  const execute = async (approved: StoredToolCall, approvalId: string | null): Promise<ToolOutcome> => {
    const again = await assessShellConnectorCall(approved);
    if (again === null) return NOT_ALLOWED;
    if (again.kind === "refused") return again.outcome;
    const expected = (approvalId === null ? null : pendingBinding(approvalId)) ?? first.binding;
    if (again.binding !== expected) return NOT_ALLOWED;
    const waived = approved.granted === true && again.decision === "ask";
    if (again.decision !== "allow" && !waived) return NOT_ALLOWED;
    return runShellConnectorCall(approved);
  };
  return resultOf(await approveRuled(host, call, first, recheck, execute));
}

function resultOf(outcome: ToolOutcome): Result<"connector.call"> {
  return { status: outcome.status, text: outcome.text };
}
