import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isPlainObject, type Params, type Result, type SecretCard, type SecretOutcome } from "@chaeyn/classify-protocol";
import { writeAudit } from "../approvals/audit.js";
import { APPROVAL_TTL_MS } from "../approvals/constants.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { endTurnWithChoice, sendConversation } from "../loop/engine.js";
import { writeTurnNotice } from "../loop/notice.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { insertMessage, secretOf } from "./messages.js";
import { runSecretCheck } from "./secret-check.js";
import { assertSecretTarget, parseSecretTarget, writeSecret } from "./secret-target.js";

const saving = new Set<string>();

function secretText(card: Pick<SecretCard, "label" | "reason" | "target">, outcome?: SecretOutcome): string {
  const line =
    outcome === undefined ? `Saves to ${card.target}` : outcome.by === "saved" ? `Stored in ${card.target}` : `Not stored: ${card.target}`;
  return [card.label, "", card.reason, "", line].join("\n");
}

export function postSecret(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"conversation.post">,
  conversationId: string,
): Result<"conversation.post"> {
  if (params.secret === undefined) throw new MethodError("invalid_params", "classify ask --secret needs a label, a target, and a reason");
  const request = params.secret;
  if (request.reason.includes("\n")) throw new MethodError("invalid_params", "the reason is one line");
  const target = parseSecretTarget(request.target);
  assertSecretTarget(services.db, target);
  if (target.kind === "search" && request.check !== undefined && request.check !== `${target.provider}-key`) {
    throw new MethodError("invalid_params", `${request.target} is checked with --check ${target.provider}-key`);
  }
  if (target.kind === "apns" && request.check !== undefined) {
    throw new MethodError("invalid_params", `${request.target} is always checked with APNs; leave out --check`);
  }
  const check = target.kind === "search" ? undefined : request.check;
  withTransaction(services.db, () => {
    const existing = services.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      if (text(existing, "conversation_id") !== conversationId) {
        throw new MethodError("conflict", "that message id belongs to another conversation");
      }
      return;
    }
    const now = services.now().toISOString();
    const card: SecretCard = {
      label: request.label,
      reason: request.reason,
      target: request.target,
      expiresAt: new Date(Date.parse(now) + APPROVAL_TTL_MS).toISOString(),
      ...(check === undefined ? {} : { check }),
    };
    insertMessage(services.db, {
      id: params.id,
      conversationId,
      kind: "assistant",
      authorBotId: caller.botId,
      turnId: caller.turnId,
      text: secretText(card),
      data: { post: "reply", attachments: [], model: null, secret: card },
      createdAt: now,
      unread: true,
    });
    appendEvent(services.db, { type: "message", ref: params.id, createdAt: now });
    writeAudit(services.db, now, `bot:${caller.botId}`, "secret.ask", `${params.id} ${request.target}`);
    writeTurnNotice(services.db, conversationId, params.id, now);
  });
  services.hub.flush();
  endTurnWithChoice(services, caller.turnId, params.id);
  return { message: params.id };
}

interface StoredSecret {
  readonly conversationId: string;
  readonly data: Record<string, unknown>;
  readonly card: SecretCard;
  readonly asker: string;
}

function readSecret(db: DatabaseSync, messageId: string): StoredSecret {
  const row = db.prepare("SELECT conversation_id, author_bot_id, data FROM messages WHERE id = ? AND kind = 'assistant'").get(messageId);
  if (row === undefined) throw new MethodError("not_found", `no secret request ${messageId}`);
  const data: unknown = JSON.parse(text(row, "data"));
  const card = isPlainObject(data) ? secretOf(data["secret"]) : null;
  if (!isPlainObject(data) || card === null) throw new MethodError("not_found", `no secret request ${messageId}`);
  return { conversationId: text(row, "conversation_id"), data, card, asker: textOrNull(row, "author_bot_id") ?? "" };
}

function storeOutcome(services: Services, messageId: string, outcome: SecretOutcome): SecretCard {
  const now = services.now().toISOString();
  const stored = withTransaction(services.db, () => {
    const found = readSecret(services.db, messageId);
    if (found.card.outcome !== undefined) return found.card;
    const card = { ...found.card, outcome };
    services.db
      .prepare("UPDATE messages SET text = ?, data = ? WHERE id = ?")
      .run(secretText(card, outcome), JSON.stringify({ ...found.data, secret: card }), messageId);
    appendEvent(services.db, { type: "message", ref: messageId, createdAt: now });
    return card;
  });
  services.hub.flush();
  return stored;
}

export async function answerSecret(
  services: Services,
  caller: Caller,
  params: Params<"secret.answer">,
): Promise<Result<"secret.answer">> {
  if (caller.kind === "bot") throw new MethodError("forbidden", "only the person answers a secret request");
  const found = readSecret(services.db, params.message);
  if (found.card.outcome !== undefined) return found.card;
  const actor = caller.kind === "device" ? `device:${caller.id}` : "local";
  if (Date.parse(found.card.expiresAt) <= services.now().getTime()) {
    storeOutcome(services, params.message, { by: "expired" });
    throw new MethodError("conflict", "this request expired; ask the bot again");
  }
  if (params.by === "cancel") {
    const card = storeOutcome(services, params.message, { by: "cancelled" });
    writeAudit(services.db, services.now().toISOString(), actor, "secret.cancel", `${params.message} ${card.target}`);
    tellBot(services, found.conversationId, `Cancelled: ${card.label}. Nothing was saved.`);
    return card;
  }
  if (saving.has(params.message)) throw new MethodError("conflict", "this secret is being saved");
  saving.add(params.message);
  try {
    if (found.card.check !== undefined) await runSecretCheck(found.card.check, params.value, services.fetch);
    const target = parseSecretTarget(found.card.target);
    await writeSecret(services, target, found.card.label, params.value, found.asker);
    const card = storeOutcome(services, params.message, { by: "saved", last4: target.kind === "apns" ? "" : lastFour(params.value) });
    writeAudit(services.db, services.now().toISOString(), actor, "secret.save", `${params.message} ${card.target}`);
    tellBot(services, found.conversationId, `Saved: ${card.label} is stored in ${card.target}.`);
    return card;
  } finally {
    saving.delete(params.message);
  }
}

function lastFour(value: string): string {
  return value.length >= 12 ? value.slice(-4) : "";
}

function tellBot(services: Services, conversation: string, body: string): void {
  try {
    sendConversation(services, { conversation, id: randomUUID(), text: body });
  } catch {} // oxlint-disable-line no-empty
}
