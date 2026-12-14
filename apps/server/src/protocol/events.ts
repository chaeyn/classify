import type { DatabaseSync } from "node:sqlite";
import type { EventFrame, Message } from "@chaeyn/maru-protocol";
import { readAccount } from "../accounts/accounts.js";
import { readBot, readConversation } from "../bots/bots.js";
import { readConnection, readConnector } from "../connectors/connectors.js";
import { readPluginRecord } from "../plugins/install.js";
import { readProtocolMessage, readProtocolTurn } from "../conversations/messages.js";
import { listQueue } from "../conversations/queue.js";
import { readReaction } from "../conversations/reactions.js";
import { teamOfSeat } from "../conversations/teams.js";
import { newestSeq, type StoredEvent } from "../db/database.js";
import { readApproval } from "../approvals/store.js";
import { readRoutine } from "../routines/routines.js";
import { readRoutineRun } from "../routines/scheduler.js";
import { readHook } from "../hooks/hooks.js";
import { readWorker } from "../workers/workers.js";
import { readDevice } from "../devices/devices.js";
import { listPins } from "../devices/pins.js";
import { listAgents } from "../agents/agents.js";
import { readEventRun, type RunsContext } from "../runs/runs.js";
import { readPresented } from "../models/store.js";
import { readSettings } from "../settings/settings.js";
import { parsePrefsRef, readAppearance, readPins, readTeams } from "../prefs/prefs.js";
import { readDocumentRow, toDocumentRecord } from "../documents/record.js";
import { readBackupNotice, readBackupRun } from "../backup/schedule.js";

export { newestSeq };

function noticeKind(db: DatabaseSync, message: Message): "reply" | "failed" | null {
  if (message.kind === "assistant") return message.post === "reply" ? "reply" : null;
  if (message.kind === "card") {
    if (message.turn === null) return "reply";
    const turn = readProtocolTurn(db, message.turn);
    return turn !== null && turn.state === "error" ? "failed" : "reply";
  }
  if (message.kind === "event") return message.type === "turn-failed" ? "failed" : null;
  return null;
}

function noticeLine(message: Message): string {
  if (message.kind !== "assistant" && message.kind !== "card" && message.kind !== "event") return "";
  const [line] = message.text.split("\n");
  return line ?? "";
}

export const REPLAY_LIMIT = 1000;

type Resume = { readonly kind: "replay"; readonly after: number } | { readonly kind: "reset" };

export function planResume(db: DatabaseSync, lastSeq: number | null): Resume {
  const newest = newestSeq(db);
  if (lastSeq === null) return { kind: "replay", after: newest };
  if (lastSeq > newest) return { kind: "reset" };
  if (lastSeq === newest) return { kind: "replay", after: lastSeq };
  if (newest - lastSeq > REPLAY_LIMIT) return { kind: "reset" };
  const row = db.prepare("SELECT min(seq) AS oldest FROM events").get();
  const oldest = row?.oldest;
  if (typeof oldest !== "number" || oldest > lastSeq + 1) return { kind: "reset" };
  return { kind: "replay", after: lastSeq };
}

export function renderEvent(db: DatabaseSync, event: StoredEvent, runs: RunsContext | null = null): EventFrame | null {
  const ref = event.ref;
  if (ref === null) return null;
  switch (event.type) {
    case "bot": {
      const bot = readBot(db, ref);
      const data = bot === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, bot };
      return { event: "bot", seq: event.seq, data };
    }
    case "conversation": {
      const conversation = readConversation(db, teamOfSeat(db, ref) ?? ref);
      return conversation === null ? null : { event: "conversation", seq: event.seq, data: conversation };
    }
    case "device": {
      const device = readDevice(db, ref);
      return device === null ? null : { event: "device", seq: event.seq, data: device };
    }
    case "account": {
      const account = readAccount(db, ref);
      const data = account === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, account };
      return { event: "account", seq: event.seq, data };
    }
    case "model": {
      const list = readPresented(db, ref, new Date());
      return list === null ? null : { event: "model", seq: event.seq, data: list };
    }
    case "message": {
      const message = readProtocolMessage(db, ref);
      return message === null ? null : { event: "message", seq: event.seq, data: message };
    }
    case "turn": {
      const turn = readProtocolTurn(db, ref);
      return turn === null ? null : { event: "turn", seq: event.seq, data: turn };
    }
    case "read": {
      const conversation = readConversation(db, ref);
      if (conversation === null) return null;
      return {
        event: "read",
        seq: event.seq,
        data: { conversation: conversation.id, readSeq: conversation.readSeq, unread: conversation.unread },
      };
    }
    case "reaction": {
      const reaction = readReaction(db, ref);
      if (reaction === null) return null;
      return {
        event: "reaction",
        seq: event.seq,
        data: {
          message: reaction.messageId,
          conversation: reaction.conversationId,
          bot: reaction.actor === "user" ? null : reaction.actor,
          emoji: reaction.emoji,
          removed: reaction.removedAt !== null,
        },
      };
    }
    case "connector": {
      const connector = readConnector(db, ref);
      const data = connector === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, connector };
      return { event: "connector", seq: event.seq, data };
    }
    case "connection": {
      const connection = readConnection(db, ref);
      const data = connection === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, connection };
      return { event: "connection", seq: event.seq, data };
    }
    case "plugin": {
      const plugin = readPluginRecord(db, ref);
      const data = plugin === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, plugin };
      return { event: "plugin", seq: event.seq, data };
    }
    case "approval": {
      const approval = readApproval(db, ref);
      return approval === null ? null : { event: "approval", seq: event.seq, data: approval };
    }
    case "settings":
      return { event: "settings", seq: event.seq, data: readSettings(db) };
    case "pin":
      return { event: "pin", seq: event.seq, data: { pins: listPins(db) } };
    case "agent":
      return { event: "agent", seq: event.seq, data: { agents: listAgents(db) } };
    case "prefs": {
      const prefs = parsePrefsRef(ref);
      if (prefs === null) return null;
      if (prefs.change === "pins") return { event: "prefs", seq: event.seq, data: { change: "pins", pins: readPins(db) } };
      if (prefs.change === "groups") {
        return { event: "prefs", seq: event.seq, data: { change: "groups", groups: readTeams(db), teams: readTeams(db) } };
      }
      return { event: "prefs", seq: event.seq, data: { change: "appearance", ...readAppearance(db, prefs.bot) } };
    }
    case "queue": {
      if (readConversation(db, ref) === null) return null;
      return { event: "conversation.queue", seq: event.seq, data: { conversation: ref, items: listQueue(db, ref) } };
    }
    case "routine": {
      const routine = readRoutine(db, ref);
      const data = routine === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, routine };
      return { event: "routine", seq: event.seq, data };
    }
    case "routine.run": {
      const run = readRoutineRun(db, ref);
      return run === null ? null : { event: "routine.run", seq: event.seq, data: run };
    }
    case "hook": {
      const hook = readHook(db, ref);
      const data = hook === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, hook };
      return { event: "hook", seq: event.seq, data };
    }
    case "worker": {
      const worker = readWorker(db, ref);
      return worker === null ? null : { event: "worker", seq: event.seq, data: worker };
    }
    case "run": {
      const run = readEventRun(db, ref, runs);
      return run === null ? null : { event: "run", seq: event.seq, data: run };
    }
    case "worker-notice":
      return null;
    case "notice": {
      const message = readProtocolMessage(db, ref);
      if (message === null) return null;
      const kind = noticeKind(db, message);
      if (kind === null) return null;
      const conversation = readConversation(db, message.conversation);
      if (conversation === null) return null;
      const bot = readBot(db, conversation.bot);
      if (bot === null) return null;
      const line = noticeLine(message);
      return {
        event: "notice",
        seq: event.seq,
        data: {
          kind,
          bot: bot.id,
          conversation: message.team?.conversation ?? teamOfSeat(db, conversation.id) ?? conversation.id,
          seq: message.seq,
          title: bot.name,
          text: line.length > 0 ? line : kind === "failed" ? "the turn failed" : "",
        },
      };
    }
    case "document": {
      const row = readDocumentRow(db, ref);
      const data = row === null ? { change: "delete" as const, id: ref } : { change: "upsert" as const, document: toDocumentRecord(row) };
      return { event: "document", seq: event.seq, data };
    }
    case "backup": {
      const run = readBackupRun(db, ref);
      return run === null ? null : { event: "backup", seq: event.seq, data: run };
    }
    case "backup-notice": {
      const data = readBackupNotice(db, ref);
      return data === null ? null : { event: "notice", seq: event.seq, data };
    }
    default:
      return null;
  }
}
