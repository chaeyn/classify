import type { DatabaseSync } from "node:sqlite";
import { readTurnSources } from "../bots/files.js";
import { teamMemoryChangeNote, teamMemoryPromptFor, type TeamMemoryPrompt } from "../memory/team-prompt.js";
import { connectionLines } from "../tools/connector.js";
import { NOTES_CONNECTOR } from "../vault/effects.js";
import { readHome } from "../vault/home.js";
import { readCompaction } from "./compact.js";
import type { TurnSources } from "./context.js";

interface Snapshot {
  readonly through: number | null;
  readonly botId: string;
  readonly facts: string;
  readonly truncated: boolean;
  readonly notes: boolean;
  readonly vault: string;
  readonly teamMemory: TeamMemoryPrompt | null;
}

const MAX_SNAPSHOTS = 1000;
const snapshots = new WeakMap<DatabaseSync, Map<string, Snapshot>>();

export function sessionSources(
  db: DatabaseSync,
  dataDir: string,
  botId: string,
  conversationId: string,
  person: string | null = null,
): TurnSources {
  const sources = readTurnSources(dataDir, botId, person);
  const through = readCompaction(db, conversationId).throughSeq;
  const held = snapshots.get(db) ?? new Map<string, Snapshot>();
  if (!snapshots.has(db)) snapshots.set(db, held);
  let snapshot = held.get(conversationId);
  if (snapshot === undefined || snapshot.through !== through || snapshot.botId !== botId) {
    const notes = connectionLines(db).some((line) => line.address.startsWith(`${NOTES_CONNECTOR}/`));
    snapshot = {
      through,
      botId,
      facts: sources.facts,
      truncated: sources.unread?.facts === true,
      notes,
      vault: notes ? readHome(db) : "",
      teamMemory: teamMemoryPromptFor(db, dataDir, conversationId),
    };
    held.delete(conversationId);
    held.set(conversationId, snapshot);
    const oldest = held.keys().next();
    if (held.size > MAX_SNAPSHOTS && !oldest.done) held.delete(oldest.value);
  }
  return {
    ...sources,
    facts: snapshot.facts,
    ...(snapshot.teamMemory === null ? {} : { teamMemory: snapshot.teamMemory.body }),
    notes: snapshot.notes,
    vault: snapshot.vault,
    unread: { ...sources.unread, facts: snapshot.truncated },
  };
}

export function teamMemoryNote(db: DatabaseSync, dataDir: string, conversationId: string): string {
  const snapshot = snapshots.get(db)?.get(conversationId);
  if (snapshot === undefined || snapshot.teamMemory === null) return "";
  const current = teamMemoryPromptFor(db, dataDir, conversationId);
  if (current === null || current.body === snapshot.teamMemory.body) return "";
  return teamMemoryChangeNote(snapshot.teamMemory.lines, current);
}
