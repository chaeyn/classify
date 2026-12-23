import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Approval, Device, Params, Result } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { endTurnWithChoice, type LoopHost } from "../loop/engine.js";
import { writeTurnNotice } from "../loop/notice.js";
import { insertMessage } from "../conversations/messages.js";
import {
  RunCommandError,
  commandArgv,
  deviceCommandArgv,
  isClassifyCommand,
  prepareRun,
  presentOutput,
  runBindingOf,
  runText,
} from "../conversations/run-command.js";
import { readRunCard } from "../conversations/run-card.js";
import { MethodError } from "../protocol/errors.js";
import { readPrimary } from "../devices/devices.js";
import { requireExecDevice } from "../exec/device-exec.js";
import { NO_NEW_PRIVILEGES, gainsPrivileges, serverHasNoNewPrivileges } from "../exec/privilege.js";
import { runCardOnDevice, settleRunCard } from "../exec/run-card.js";
import type { Caller } from "../protocol/dispatch.js";
import { writeAudit } from "./audit.js";
import { TURN_TOKEN_ENV } from "./constants.js";
import { approvalExpiry } from "./store.js";

type RunApproval = Extract<Approval, { kind: "run" }>;

type RunHost = LoopHost & { readonly dataDir: string; readonly runEnv: NodeJS.ProcessEnv };

const CHANGED = "the command on this card changed";

export function postRun(
  host: LoopHost,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"conversation.post">,
  conversationId: string,
): Result<"conversation.post"> {
  if (params.run === undefined) throw new MethodError("invalid_params", "classify ask --run needs a command and a one-line reason");
  const checked = prepareOrThrow(params.run.command, params.run.reason);
  const device = params.run.device ?? (isClassifyCommand(checked.command) ? undefined : mainDevice(host));
  if (device !== undefined) refuseUnrunnable(requireCardDevice(host, device), checked.command);
  const prepared = device === undefined ? checked : { ...checked, binding: runBindingOf(checked.command, device) };
  const approvalId = randomUUID();
  withTransaction(host.db, () => {
    const existing = host.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      if (text(existing, "conversation_id") !== conversationId) {
        throw new MethodError("conflict", "that message id belongs to another conversation");
      }
      return;
    }
    const now = host.now().toISOString();
    const expiresAt = approvalExpiry(host.db, caller.botId, now);
    host.db
      .prepare(
        `INSERT INTO approvals (
          id, bot_id, conversation_id, tool, summary, detail, status, created_at, expires_at, decided_by, decided_at, binding, kind, preview
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, ?, 'run', NULL)`,
      )
      .run(
        approvalId,
        caller.botId,
        conversationId,
        clipTool(prepared.command),
        prepared.reason,
        prepared.command,
        now,
        expiresAt,
        prepared.binding,
      );
    insertMessage(host.db, {
      id: params.id,
      conversationId,
      kind: "assistant",
      authorBotId: caller.botId,
      turnId: caller.turnId,
      text: runText(prepared.reason, prepared.command),
      data: {
        post: "reply",
        attachments: [],
        model: null,
        run: {
          command: prepared.command,
          reason: prepared.reason,
          binding: prepared.binding,
          approval: approvalId,
          ...(device === undefined ? {} : { device }),
        },
      },
      createdAt: now,
      unread: true,
    });
    appendEvent(host.db, { type: "approval", ref: approvalId, createdAt: now });
    appendEvent(host.db, { type: "message", ref: params.id, createdAt: now });
    writeAudit(host.db, now, `bot:${caller.botId}`, "tool.ask", `${approvalId} ${clipTool(prepared.command)}`);
    writeTurnNotice(host.db, conversationId, params.id, now);
  });
  host.hub.flush();
  endTurnWithChoice(host, caller.turnId, params.id);
  return { message: params.id };
}

export function assertRunBinding(db: DatabaseSync, id: string): void {
  const row = db.prepare("SELECT kind, detail, binding, status FROM approvals WHERE id = ?").get(id);
  if (row === undefined || text(row, "kind") !== "run" || text(row, "status") !== "pending") return;
  const command = textOrNull(row, "detail") ?? "";
  const binding = textOrNull(row, "binding") ?? "";
  const card = readRunCard(db, id);
  if (binding !== runBindingOf(command, card?.device ?? undefined)) throw new MethodError("invalid_params", CHANGED);
  if (card === null || card.command !== command || card.binding !== binding) {
    throw new MethodError("invalid_params", CHANGED);
  }
}

export async function finishRunApproval(host: RunHost, approval: RunApproval): Promise<void> {
  if (approval.conversation === null) return;
  const device = readRunCard(host.db, approval.id)?.device ?? null;
  if (runBindingOf(approval.command, device ?? undefined) !== approval.binding) return;
  if (device !== null) {
    void runCardOnDevice(host, { id: approval.id, conversation: approval.conversation, command: approval.command }, device);
    return;
  }
  const executed = await execute(host, approval.command);
  settleRunCard(
    host,
    { id: approval.id, conversation: approval.conversation },
    executed.exitCode,
    presentOutput(executed.stdout, executed.stderr),
  );
}

async function execute(
  host: RunHost,
  command: string,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  try {
    const argv = commandArgv(command);
    const env = personEnv(host);
    const { run } = await import("../cli/run.js");
    const result = await run(argv.slice(1), { env });
    return { exitCode: clampExit(result.exitCode), stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const message = error instanceof Error ? error.message : "the command failed";
    return { exitCode: 1, stdout: "", stderr: message };
  }
}

function prepareOrThrow(command: string, reason: string): ReturnType<typeof prepareRun> {
  try {
    return prepareRun(command, reason);
  } catch (error) {
    if (error instanceof RunCommandError) throw new MethodError("invalid_params", error.message);
    throw error;
  }
}

function mainDevice(host: LoopHost): string {
  const id = readPrimary(host.db);
  if (id === null) throw new MethodError("invalid_params", "this server has no main device to run the command on");
  return id;
}

function refuseUnrunnable(device: Device, command: string): void {
  if (device.kind !== "primary" || !gainsPrivileges(deviceCommandArgv(command))) return;
  if (serverHasNoNewPrivileges()) throw new MethodError("invalid_params", NO_NEW_PRIVILEGES);
}

function requireCardDevice(host: LoopHost, device: string): Device {
  try {
    return requireExecDevice(host.db, device);
  } catch (error) {
    if (error instanceof MethodError) throw new MethodError("invalid_params", error.message);
    throw error;
  }
}

function personEnv(host: RunHost): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { MARU_HOME: host.dataDir };
  for (const [key, value] of Object.entries(host.runEnv)) {
    if (key === TURN_TOKEN_ENV || key === "MARU_HOME") continue;
    env[key] = value;
  }
  return env;
}

function clampExit(code: number): number {
  if (!Number.isInteger(code) || code < 0) return 1;
  if (code > 255) return 255;
  return code;
}

function clipTool(value: string): string {
  const clipped = value.slice(0, 200);
  return clipped.length > 0 ? clipped : "tool";
}
