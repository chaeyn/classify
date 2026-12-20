import type { DatabaseSync } from "node:sqlite";
import { MethodError } from "../protocol/errors.js";
import { containsSecret, redactStoredText } from "../tools/redact.js";
import { memoryFolderName } from "./memory.js";
import { joinFrontMatter, type Note, type NoteMeta } from "./note.js";
import { inFolder } from "./rules.js";
import type { TidyRun, TidyStep, WorkNote } from "./tidy.js";
import { jobOwns, shortTitle, type TidyWriter } from "./tidy-writer.js";

export const INGEST_PER_RUN = 20;
const CONVERSATION_ROWS = 10;
const CONVERSATION_IDLE_MS = 6 * 60 * 60 * 1000;
const INGEST_TEXT_CAP = 12_000;
const LINES_MAX = 10;
const LINE_MAX = 300;
const TAGS_MAX = 8;
const TAG = /^[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*$/u;

export interface ReadyConversation {
  readonly id: string;
  readonly bot: string;
  readonly botName: string;
  readonly afterSeq: number;
  readonly last: string;
}

export interface ModelAnswer {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export type IngestModel = (system: string, prompt: string, bot: string | null) => Promise<ModelAnswer>;

interface Summary {
  readonly title: string;
  readonly lines: readonly string[];
  readonly tags: readonly string[];
}

const SYSTEM = [
  "You file a summary note in a person's notes vault.",
  "Write a short title, 3 to 10 lines that each hold one fact, decision, or open question from the text, and up to 8 tags.",
  "Write in the language of the text. Keep only what is worth finding again months from now.",
  "Never copy secrets such as passwords, keys, or tokens, and leave out other people's private data beyond what the text needs.",
  'Answer with JSON only: {"title":"...","lines":["..."],"tags":["..."]}',
].join("\n");

const PERSON_OR_REPLY = `m.replaced_by IS NULL
  AND (json_extract(m.data, '$.teamPost') IS NULL OR json_extract(m.data, '$.leaderRead') = 1)
  AND json_extract(m.data, '$.planInput') IS NULL
  AND ((m.kind = 'user' AND m.author_bot_id IS NULL)
    OR (m.kind = 'assistant' AND coalesce(json_extract(m.data, '$.post'), 'reply') NOT IN ('progress', 'file')))`;

export function readyConversations(db: DatabaseSync, root: string, now: Date): ReadyConversation[] {
  const idleSince = new Date(now.getTime() - CONVERSATION_IDLE_MS).toISOString();
  return db
    .prepare(
      `SELECT c.id AS id, c.bot_id AS bot, b.name AS botName, coalesce(v.through_seq, 0) AS afterSeq, max(m.created_at) AS last
       FROM conversations c
       JOIN bots b ON b.id = c.bot_id
       JOIN messages m ON m.conversation_id = c.id
       LEFT JOIN vault_ingest v ON v.root = ? AND v.conversation_id = c.id
       WHERE c.kind IN ('main', 'briefing', 'team')
       GROUP BY c.id
       HAVING max(m.created_at) <= ? AND sum(CASE WHEN m.seq > coalesce(v.through_seq, 0) AND ${PERSON_OR_REPLY} THEN 1 ELSE 0 END) >= ?
       ORDER BY last, c.id`,
    )
    .all(root, idleSince, CONVERSATION_ROWS) as unknown as ReadyConversation[];
}

export function parseSummary(answer: string): Summary | null {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { title, lines, tags } = raw as Record<string, unknown>;
  if (typeof title !== "string" || !Array.isArray(lines)) return null;
  const kept = lines
    .filter((line): line is string => typeof line === "string")
    .map((line) => redactStoredText(line.replace(/\s+/gu, " ").trim()).slice(0, LINE_MAX))
    .filter((line) => line.length > 0)
    .slice(0, LINES_MAX);
  if (kept.length === 0) return null;
  const tagList = Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : [];
  return {
    title: containsSecret(title) ? "" : title,
    lines: kept,
    tags: [...new Set(tagList.map((tag) => tag.trim().replace(/^#/u, "")).filter((tag) => TAG.test(tag)))].slice(0, TAGS_MAX),
  };
}

type Item = { readonly kind: "raw"; readonly at: string; readonly note: WorkNote } | { readonly kind: "conversation"; readonly at: string; readonly conversation: ReadyConversation };

export function ingestStep(options: { readonly db: DatabaseSync; readonly model: () => IngestModel | null }): TidyStep {
  return {
    name: "ingest",
    run: async (run) => {
      const tokens = { inputTokens: 0, outputTokens: 0 };
      const model = options.model();
      if (model === null) return { tidied: [], ...tokens };
      const ask = async (prompt: string, bot: string | null): Promise<Summary> => {
        const answer = await model(SYSTEM, prompt, bot);
        tokens.inputTokens += answer.inputTokens;
        tokens.outputTokens += answer.outputTokens;
        const summary = parseSummary(answer.text);
        if (summary === null) throw new Error("the ingest answer did not parse");
        return summary;
      };
      for (const item of itemsOf(run)) {
        if (item.kind === "raw") await ingestRaw(run, item.note, ask);
        else await ingestConversation(options.db, run, item.conversation, ask);
      }
      return { tidied: [], ...tokens };
    },
  };
}

function itemsOf(run: TidyRun): Item[] {
  const raw: Item[] = run.work.raw.map((note) => ({ kind: "raw", at: run.vault.index.get(note.path)?.updated ?? "", note }));
  const conversations: Item[] = run.work.conversations.map((conversation) => ({ kind: "conversation", at: conversation.last, conversation }));
  return [...raw, ...conversations].sort((left, right) => left.at.localeCompare(right.at)).slice(0, INGEST_PER_RUN);
}

type Ask = (prompt: string, bot: string | null) => Promise<Summary>;

async function ingestRaw(run: TidyRun, work: WorkNote, ask: Ask): Promise<void> {
  const { vault, writer } = run;
  const meta = vault.index.get(work.path);
  if (meta?.version !== work.version) return;
  if (!work.localOnly) {
    const note = await vault.fullNote(work.path);
    if (note === null) return;
    if (note.body.trim().length > 0) {
      const summary = await ask(`File: ${note.path}\n\n${redactStoredText(note.body).slice(0, INGEST_TEXT_CAP)}`, null);
      const source = `[[${linkName(note.path)}]]`;
      const text = joinFrontMatter({ maru: "tidy", sources: [source], ...tagsOf(summary) }, bodyOf(summary));
      const existing = vault.index.all().find((other) => inFolder(vault.rules.folders.notes, other.path) && sourcesOf(other).includes(source));
      if (existing === undefined) await writeNew(writer, vault.rules.folders.notes, summary.title || note.title, text);
      else if (jobOwns(vault, existing)) {
        if ((await vault.fullNote(existing.path))?.text !== text) await writer.write(existing.path, text, { kind: "version", version: existing.version });
      } else {
        await writer.propose({
          kind: "edit",
          targets: [existing.path],
          title: `New summary of ${note.title}`,
          body: `[[${linkName(note.path)}]] changed. A new summary for [[${linkName(existing.path)}]]:\n\n${bodyOf(summary)}`,
        });
      }
    }
  }
  vault.fts.markTidied([work]);
}

async function ingestConversation(db: DatabaseSync, run: TidyRun, conversation: ReadyConversation, ask: Ask): Promise<void> {
  const rows = db
    .prepare(
      `SELECT m.seq AS seq, m.kind AS kind, coalesce(m.text, '') AS text, m.created_at AS at FROM messages m
       WHERE m.conversation_id = ? AND m.seq > ? AND ${PERSON_OR_REPLY} ORDER BY m.seq`,
    )
    .all(conversation.id, conversation.afterSeq) as { seq: number; kind: string; text: string; at: string }[];
  const taken: string[] = [];
  let length = 0;
  let through = rows[0];
  for (const row of rows) {
    const line = `${row.kind === "user" ? "Person" : "Bot"}: ${redactStoredText(row.text)}`;
    if (taken.length > 0 && length + line.length > INGEST_TEXT_CAP) break;
    taken.push(line.slice(0, INGEST_TEXT_CAP));
    length += line.length;
    through = row;
  }
  const first = rows[0];
  if (first === undefined || through === undefined) return;
  const summary = await ask(`Conversation with the bot ${conversation.botName}:\n\n${taken.join("\n")}`, conversation.bot);
  const date = run.now.toISOString().slice(0, 10);
  const props = { maru: "tidy", date, conversation: conversation.id, from: first.at, to: through.at, ...tagsOf(summary) };
  const folder = `${run.vault.rules.folders.notes}/Conversations/${memoryFolderName(conversation.botName)}`;
  await writeNew(run.writer, folder, `${date} ${summary.title || "Conversation"}`, joinFrontMatter(props, bodyOf(summary)));
  db.prepare(
    `INSERT INTO vault_ingest (root, conversation_id, through_seq) VALUES (?, ?, ?)
     ON CONFLICT (root, conversation_id) DO UPDATE SET through_seq = excluded.through_seq`,
  ).run(run.vault.root, conversation.id, through.seq);
}

async function writeNew(writer: TidyWriter, folder: string, title: string, text: string): Promise<Note> {
  const name = shortTitle(title, "Summary");
  for (let copy = 1; ; copy += 1) {
    try {
      return await writer.write(`${folder}/${copy === 1 ? name : `${name} ${String(copy)}`}.md`, text, { kind: "new" });
    } catch (error) {
      if (!(error instanceof MethodError && error.code === "conflict")) throw error;
    }
  }
}

function bodyOf(summary: Summary): string {
  return `${summary.lines.map((line) => `- ${line}`).join("\n")}\n`;
}

function tagsOf(summary: Summary): { tags?: string[] } {
  return summary.tags.length === 0 ? {} : { tags: [...summary.tags] };
}

function sourcesOf(note: NoteMeta): string[] {
  const value = note.props["sources"];
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function linkName(path: string): string {
  return path.replace(/\.md$/iu, "");
}
