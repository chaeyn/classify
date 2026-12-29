import { SOUL_HEADINGS, SOUL_SECTIONS, type SoulSection } from "@chaeyn/classify-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import type { StoredMessage } from "../conversations/messages.js";
import type { LoopHost } from "../loop/engine.js";
import {
  CAPTURE_RULES,
  memoryPrompt,
  parseMemories,
  relatedItems,
  storeMemories,
  type CaptureSource,
} from "../memory/capture.js";
import { clipExtractionError, insertExtractionRun, newExtractionRunId } from "../memory/history.js";
import { memoryAutoGenerate } from "../settings/memory.js";
import { backgroundTarget } from "../models/tasks.js";
import { meteredStream, type ModelCall } from "../usage/model-usage.js";
import { readBot } from "./bots.js";
import { readTurnSources } from "./files.js";
import { parseSoul, proposeSoul, readSoul, type SoulHost } from "./soul.js";

const SOUL_FAST_TIMEOUT_MS = 8000;
const PROPOSAL_LIMIT = 3;
const MAX_TOKENS = 700;
const INSTRUCTIONS_CAP = 6_000;
const HISTORY_CAP = 12_000;
const DRAFT_SECTIONS: readonly SoulSection[] = ["role", "in-scope", "out-of-scope"];

export type FastHost = LoopHost;

interface Proposal {
  readonly section: SoulSection;
  readonly text: string;
}

const SECTION_LIST = SOUL_SECTIONS.map((section) => `${section} (${SOUL_HEADINGS[section]})`).join(", ");

const DRAFT_SYSTEM = [
  "You write the first draft of a bot's SOUL from its name and the instructions its owner wrote.",
  "Write only what the instructions support. Keep each section to a few short lines.",
  "role is one or two lines. in-scope and out-of-scope are short bullet lists.",
  'Answer with JSON only: {"proposals":[{"section":"role|in-scope|out-of-scope","text":"..."}]}',
].join("\n");

const COMPACT_SYSTEM = [
  "You keep a bot's SOUL current. Read the person's messages and the bot's replies from a stretch of history that is being dropped, and the current SOUL.",
  "Propose a change only for something that is a lasting fact about the bot's job and is not already in the SOUL.",
  `Sections: ${SECTION_LIST}.`,
  "Each proposal replaces the whole section, so write the section in full and keep it short.",
  "Never copy secrets or another person's data. Write in your own words.",
  `Give at most ${String(PROPOSAL_LIMIT)} proposals, or none.`,
  CAPTURE_RULES,
  'Answer with JSON only: {"proposals":[{"section":"<section id>","text":"..."}],"memories":[{"text":"...","replaces":null}]}',
].join("\n");

const background = new Set<Promise<unknown>>();

export function inBackground(work: Promise<unknown>): void {
  const tracked = work.catch(() => undefined).finally(() => {
    background.delete(tracked);
  });
  background.add(tracked);
}

export async function settleSoulWork(): Promise<void> {
  while (background.size > 0) await Promise.all([...background]);
}

export async function draftSoul(host: FastHost, botId: string): Promise<number> {
  const bot = readBot(host.db, botId);
  if (bot === null || host.dataDir === undefined) return 0;
  const target = backgroundTarget(host.db);
  if (target === null) return 0;
  const soul = readSoul(hostFor(host), botId);
  if (soul.text.trim().length > 0) return 0;
  const instructions = readTurnSources(host.dataDir, botId).instructions.trim().slice(0, INSTRUCTIONS_CAP);
  if (instructions.length === 0) return 0;
  const answer = await askFast(host, target, { kind: "soul", bot: botId, conversation: null }, DRAFT_SYSTEM, `Bot name: ${bot.name}\n\nInstructions:\n${instructions}`);
  return apply(host, botId, parseProposals(answer, DRAFT_SECTIONS), "draft");
}

export async function proposeFromHistory(
  host: FastHost,
  botId: string,
  fold: readonly StoredMessage[],
): Promise<number> {
  if (host.dataDir === undefined) return 0;
  const target = backgroundTarget(host.db);
  if (target === null) return 0;
  const lines = historyLines(host, fold);
  if (!lines.person) return 0;
  const soul = readSoul(hostFor(host), botId);
  const shown = relatedItems(host.db, botId, lines.text);
  const prompt = `Current SOUL:\n${soul.text.trim().length === 0 ? "(empty)" : soul.text.trim()}\n\n${memoryPrompt(shown)}\n\nHistory being dropped:\n${lines.text}`;
  const autoGenerate = memoryAutoGenerate(host.db);
  const source = captureSource(fold);
  const startedAt = host.now().toISOString();
  const result = await askFastResult(host, target, { kind: "soul", bot: botId, conversation: null }, COMPACT_SYSTEM, prompt);
  if (autoGenerate) {
    if (!result.ok) {
      insertExtractionRun(host.db, {
        id: newExtractionRunId(),
        botId,
        conversationId: source.conversationId ?? null,
        turnId: source.turnId ?? null,
        status: "failed",
        startedAt,
        finishedAt: host.now().toISOString(),
        added: 0,
        retired: 0,
        capped: null,
        error: clipExtractionError(result.error ?? "the fast model call failed"),
      });
    } else {
      const stored = storeMemories(host.db, host.dataDir, botId, parseMemories(result.text), shown, host.now(), source);
      insertExtractionRun(host.db, {
        id: newExtractionRunId(),
        botId,
        conversationId: source.conversationId ?? null,
        turnId: source.turnId ?? null,
        status: "completed",
        startedAt,
        finishedAt: host.now().toISOString(),
        added: stored.added,
        retired: stored.retired,
        capped: stored.capped ?? null,
        error: null,
      });
      if (stored.capped !== undefined) {
        process.stderr.write(`memory capture stored nothing for ${botId}: facts.md would be ${String(stored.capped)} characters, over the cap\n`);
      }
    }
  }
  return apply(host, botId, parseProposals(result.text, SOUL_SECTIONS), "compaction");
}

export function parseProposals(answer: string, allowed: readonly SoulSection[]): Proposal[] {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>)["proposals"];
  if (!Array.isArray(list)) return [];
  const seen = new Set<SoulSection>();
  const out: Proposal[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const { section, text } = item as Record<string, unknown>;
    if (typeof section !== "string" || typeof text !== "string") continue;
    const known = allowed.find((id) => id === section);
    if (known === undefined || seen.has(known) || text.trim().length === 0) continue;
    seen.add(known);
    out.push({ section: known, text: text.trim() });
    if (out.length === PROPOSAL_LIMIT) break;
  }
  return out;
}

function captureSource(fold: readonly StoredMessage[]): CaptureSource {
  let conversationId: string | null = null;
  let turnId: string | null = null;
  for (const row of fold) {
    if (row.message.conversation.length > 0) conversationId = row.message.conversation;
    if (row.message.turn !== null) turnId = row.message.turn;
  }
  return { conversationId, turnId };
}

function historyLines(host: FastHost, fold: readonly StoredMessage[]): { person: boolean; text: string } {
  const parts: string[] = [];
  let person = false;
  for (const row of fold) {
    const message = row.message;
    if (message.kind === "user") {
      if (!fromPerson(host, message.id)) continue;
      person = true;
      parts.push(`Person: ${message.text}`);
    } else if (message.kind === "assistant" && message.post === "reply") {
      parts.push(`Bot: ${message.text}`);
    }
  }
  const joined = parts.join("\n");
  return { person, text: joined.length > HISTORY_CAP ? joined.slice(joined.length - HISTORY_CAP) : joined };
}

function fromPerson(host: FastHost, messageId: string): boolean {
  const row = host.db.prepare("SELECT author_bot_id FROM messages WHERE id = ?").get(messageId);
  return row !== undefined && row["author_bot_id"] === null;
}

async function apply(
  host: FastHost,
  botId: string,
  proposals: readonly Proposal[],
  source: "compaction" | "draft",
): Promise<number> {
  let stored = 0;
  const current = parseSoul(readSoul(hostFor(host), botId).text);
  for (const proposal of proposals) {
    if (current.sections[proposal.section] === proposal.text) continue;
    const change = await proposeSoul(hostFor(host), { botId, section: proposal.section, text: proposal.text, source });
    if (change !== null) stored += 1;
  }
  return stored;
}

function hostFor(host: FastHost): SoulHost {
  if (host.dataDir === undefined) throw new Error("no data folder");
  return { db: host.db, hub: host.hub, now: host.now, dataDir: host.dataDir, ...(host.vault === undefined ? {} : { vault: host.vault }) };
}

interface AskFastOptions {
  readonly timeoutMs?: number;
  readonly maxTokens?: number;
}

export interface AskFastResult {
  readonly ok: boolean;
  readonly text: string;
  readonly error: string | null;
}

export async function askFast(
  host: FastHost,
  target: { readonly account: string; readonly model: string; readonly effort: string | null },
  call: ModelCall,
  system: string,
  prompt: string,
  options: AskFastOptions = {},
): Promise<string> {
  return (await askFastResult(host, target, call, system, prompt, options)).text;
}

export async function askFastResult(
  host: FastHost,
  target: { readonly account: string; readonly model: string; readonly effort: string | null },
  call: ModelCall,
  system: string,
  prompt: string,
  options: AskFastOptions = {},
): Promise<AskFastResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? SOUL_FAST_TIMEOUT_MS);
  timer.unref();
  const aborted = (): AskFastResult => ({
    ok: false,
    text: "",
    error: timedOut ? "the fast model timed out" : "the fast model call was aborted",
  });
  try {
    const load =
      host.loadProvider ?? ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now: host.now() }));
    const loaded = await load(host.db, host.secrets, target.account);
    let answer = "";
    for await (const event of meteredStream(
      { ...call, db: host.db, now: host.now },
      loaded,
      {
        model: target.model,
        system,
        messages: [{ role: "user", text: prompt }],
        maxTokens: options.maxTokens ?? MAX_TOKENS,
        cacheTtl: "5m",
        signal: controller.signal,
        ...(target.effort === null || target.effort.length === 0 ? {} : { effort: target.effort }),
      },
      { fetch: host.fetch },
    )) {
      if (controller.signal.aborted) return aborted();
      if (event.type === "text") answer += event.text;
      if (event.type === "text_taken") answer = "";
      if (event.type === "done" && event.stop !== "end" && event.stop !== "max_tokens") {
        return {
          ok: false,
          text: "",
          error: event.error?.message ?? `the model stopped with ${event.stop}`,
        };
      }
    }
    if (controller.signal.aborted) return aborted();
    return { ok: true, text: answer, error: null };
  } catch (error) {
    if (controller.signal.aborted) return aborted();
    return {
      ok: false,
      text: "",
      error: error instanceof Error && error.message.length > 0 ? error.message : "the fast model call failed",
    };
  } finally {
    clearTimeout(timer);
  }
}
