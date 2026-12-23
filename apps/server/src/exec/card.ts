import type { DatabaseSync } from "node:sqlite";
import { RUN_COMMAND_MAX, RUN_REASON_MAX } from "@chaeyn/classify-protocol";
import { insertMessage } from "../conversations/messages.js";
import { runBindingOf, runText } from "../conversations/run-command.js";
import { appendEvent, withTransaction } from "../db/database.js";

interface ExecCard {
  readonly conversation: string;
  readonly bot: string;
  readonly turn: string;
  readonly exec: string;
  readonly device: string;
  readonly command: string;
  readonly reason: string;
}

export function postExecCard(db: DatabaseSync, card: ExecCard, now: string): void {
  const command = card.command.slice(0, RUN_COMMAND_MAX);
  const reason = card.reason.replace(/\s+/g, " ").trim().slice(0, RUN_REASON_MAX);
  withTransaction(db, () => {
    insertMessage(db, {
      id: card.exec,
      conversationId: card.conversation,
      kind: "assistant",
      authorBotId: card.bot,
      turnId: knownTurn(db, card.turn),
      text: runText(reason, command),
      data: {
        post: "reply",
        attachments: [],
        model: null,
        run: {
          command,
          reason,
          binding: runBindingOf(command, card.device),
          approval: card.exec,
          device: card.device,
          exec: card.exec,
        },
      },
      createdAt: now,
      unread: true,
    });
    appendEvent(db, { type: "message", ref: card.exec, createdAt: now });
  });
}

function knownTurn(db: DatabaseSync, turn: string): string | null {
  return db.prepare("SELECT 1 FROM turns WHERE id = ?").get(turn) === undefined ? null : turn;
}
