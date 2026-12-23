import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, realpathSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  parse,
  soulApply,
  SOUL_CAP,
  SOUL_HEADINGS,
  SOUL_SECTIONS,
  type Params,
  type Soul,
  type SoulApply,
  type SoulChange,
  type SoulSection,
  type SoulSections,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { DIRECTORY_MODE, FILE_MODE } from "../daemon/paths.js";
import { insertMessage } from "../conversations/messages.js";
import { botFolder } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { readBot } from "./bots.js";

export type SoulHost = Pick<Services, "db" | "hub" | "now" | "dataDir" | "vault">;

interface ParsedSoul {
  readonly sections: SoulSections;
  readonly extra: string;
}

type ChangeSource = SoulChange["source"];

const SOUL_PROMPT_LINE =
  "This is what you learned about your own job. Keep it current with classify soul set. When it conflicts with Instructions, follow Instructions.";
const SOUL_NOTE_LINE = "Your ongoing work and where your outputs live are sent with each turn, not here.";
const SOUL_EMPTY_LINE =
  "Your SOUL is empty. In a turn the person started, fill in Role, In scope, and Out of scope from your instructions with classify soul set.";
const COPY_RUN = 60;

const STANDING: ReadonlySet<SoulSection> = new Set(["role", "in-scope", "out-of-scope", "how-i-work"]);
const STANDING_SECTIONS: readonly SoulSection[] = SOUL_SECTIONS.filter((section) => STANDING.has(section));
const PROMPT_READ_CAP = SOUL_CAP * 4;
const UNTRUSTED_CAP = 2_000_000;
const HISTORY_LIMIT = 50;
const locks = new Map<string, Promise<unknown>>();
const PENDING_ROW_LINE = "SOUL change waits for approval";

export function soulFile(dataDir: string, botId: string): string {
  return join(botFolder(dataDir, botId), "memory", "SOUL.md");
}

export function parseSoul(input: string): ParsedSoul {
  const sections = emptySections();
  const seen = new Set<SoulSection>();
  const extra: string[] = [];
  let current: SoulSection | null = null;
  let lines: string[] = [];
  const flush = (): void => {
    if (current === null) {
      const block = lines.join("\n").trim();
      if (block.length > 0) extra.push(block);
    } else {
      sections[current] = lines.join("\n").trim();
    }
    lines = [];
  };
  for (const line of input.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^##\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading !== null) {
      flush();
      const section = sectionFor(heading[1] ?? "");
      if (section !== null && !seen.has(section)) {
        seen.add(section);
        current = section;
        continue;
      }
      current = null;
    }
    lines.push(line);
  }
  flush();
  return { sections, extra: extra.join("\n\n") };
}

export function renderSoul(soul: ParsedSoul, sections: readonly SoulSection[] = SOUL_SECTIONS): string {
  const blocks = sections.map((section) => {
    const body = soul.sections[section].trim();
    return body.length === 0 ? `## ${SOUL_HEADINGS[section]}\n` : `## ${SOUL_HEADINGS[section]}\n${body}\n`;
  });
  const extra = soul.extra.trim();
  const split = extra.startsWith("## ") ? 0 : extra.indexOf("\n## ");
  const lead = (split < 0 ? extra : extra.slice(0, split)).trim();
  const tail = (split < 0 ? "" : extra.slice(split)).trim();
  const body = blocks.join("\n");
  return `${lead.length === 0 ? "" : `${lead}\n\n`}${body}${tail.length === 0 ? "" : `\n${tail}\n`}`;
}

function soulBytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function readSoulSnapshot(dataDir: string, botId: string): SoulSections {
  return parseSoul(readSoulText(dataDir, botId, PROMPT_READ_CAP)).sections;
}

export function soulPromptText(dataDir: string, botId: string): string {
  return soulPromptFromText(readSoulText(dataDir, botId, PROMPT_READ_CAP));
}

export function soulPromptFromText(stored: string): string {
  const parsed = parseSoul(stored);
  const empty = SOUL_SECTIONS.every((section) => parsed.sections[section].length === 0);
  const body = renderSoul(parsed, STANDING_SECTIONS).trimEnd();
  const lead = `${SOUL_PROMPT_LINE}\n${SOUL_NOTE_LINE}`;
  return empty ? `${lead}\n${SOUL_EMPTY_LINE}\n\n${body}` : `${lead}\n\n${body}`;
}

export function soulNoteText(dataDir: string, botId: string): string {
  const parsed = parseSoul(readSoulText(dataDir, botId, PROMPT_READ_CAP));
  const blocks = SOUL_SECTIONS.filter((section) => !STANDING.has(section) && parsed.sections[section].length > 0).map(
    (section) => `## ${SOUL_HEADINGS[section]}\n${parsed.sections[section]}`,
  );
  return blocks.length === 0 ? "" : `# Soul, current work\n${blocks.join("\n\n")}`;
}

export function soulScope(
  dataDir: string,
  botId: string,
  name: string,
  instructions: string,
  includeOngoing = true,
): string {
  const parsed = parseSoul(readSoulText(dataDir, botId, PROMPT_READ_CAP));
  const parts = (["role", "in-scope", "ongoing-work", "out-of-scope"] as const)
    .filter((section) => includeOngoing || section !== "ongoing-work")
    .filter((section) => parsed.sections[section].length > 0)
    .map((section) => `${SOUL_HEADINGS[section]}: ${parsed.sections[section]}`);
  if (parts.length > 0) return parts.join("\n");
  const start = instructions.trim().slice(0, 600);
  return start.length === 0 ? name : `${name}\n${start}`;
}

export function soulApplyMode(db: DatabaseSync): SoulApply {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'soul.apply'").get();
  if (row === undefined) return "auto";
  const parsed = parse(soulApply, JSON.parse(text(row, "value")) as unknown);
  return parsed.ok ? parsed.value : "auto";
}

export function writeSoulApplyMode(db: DatabaseSync, mode: SoulApply): boolean {
  if (soulApplyMode(db) === mode) return false;
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('soul.apply', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(JSON.stringify(mode));
  return true;
}

export function readSoul(host: SoulHost, botId: string): Soul {
  requireBot(host.db, botId);
  const current = syncOutside(host, botId);
  const parsed = parseSoul(current);
  return { text: current, sections: parsed.sections, extra: parsed.extra, bytes: soulBytes(current), cap: SOUL_CAP };
}

export function soulHistory(host: SoulHost, botId: string, limit: number | undefined): SoulChange[] {
  requireBot(host.db, botId);
  syncOutside(host, botId);
  return host.db
    .prepare("SELECT * FROM soul_changes WHERE bot_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(botId, limit ?? HISTORY_LIMIT)
    .map(changeFrom);
}

export async function updateSoul(host: SoulHost, caller: Caller, params: Params<"bot.soul.update">): Promise<SoulChange> {
  if (caller.kind !== "bot") throw new MethodError("forbidden", "only a bot changes its own SOUL; edit SOUL.md to change it yourself");
  const botId = params.id ?? caller.botId;
  if (botId !== caller.botId) throw new MethodError("forbidden", "a bot can change only its own SOUL");
  return serial(botId, async () => {
    const existing = changeForKey(host.db, botId, params.key);
    if (existing !== null) return existing;
    if (STANDING.has(params.section) && !personStarted(host.db, caller.turnId)) {
      throw new MethodError(
        "forbidden",
        `${SOUL_HEADINGS[params.section]} changes only in a turn the person started. Ask the person in your reply instead.`,
      );
    }
    if (copiesUntrusted(params.text, untrustedText(host.db, caller.botId, caller.turnId))) {
      throw new MethodError(
        "forbidden",
        "SOUL cannot quote tool output or another bot's message. Write the point in your own words.",
      );
    }
    const current = parseSoul(syncOutside(host, botId));
    const before = current.sections[params.section];
    const after = params.text.trim();
    assertFits(current, params.section, after);
    const mode = soulApplyMode(host.db);
    const change = storeChange(host, {
      botId,
      section: params.section,
      before,
      after,
      source: "bot",
      turnId: caller.turnId,
      key: params.key,
      status: "pending",
    });
    if (mode === "approve") {
      notePendingChange(host, change);
      return change;
    }
    return applyChange(host, change);
  });
}

interface SoulProposal {
  readonly botId: string;
  readonly section: SoulSection;
  readonly text: string;
  readonly source: "compaction" | "draft";
}

export async function proposeSoul(host: SoulHost, proposal: SoulProposal): Promise<SoulChange | null> {
  return serial(proposal.botId, async () => {
    if (readBot(host.db, proposal.botId) === null) return null;
    const current = parseSoul(syncOutside(host, proposal.botId));
    const before = current.sections[proposal.section];
    const after = proposal.text.trim();
    if (after.length === 0 || after === before) return null;
    try {
      assertFits(current, proposal.section, after);
    } catch {
      return null;
    }
    const change = storeChange(host, {
      botId: proposal.botId,
      section: proposal.section,
      before,
      after,
      source: proposal.source,
      turnId: null,
      key: null,
      status: "pending",
    });
    if (soulApplyMode(host.db) === "approve") {
      notePendingChange(host, change);
      return change;
    }
    try {
      return await applyChange(host, change);
    } catch {
      host.db.prepare("UPDATE soul_changes SET status = 'rejected', decided_at = ? WHERE id = ?").run(host.now().toISOString(), change.id);
      return null;
    }
  });
}

interface DesignedSoulInput {
  readonly botId: string;
  readonly key: string;
  readonly sections: readonly { readonly section: SoulSection; readonly text: string }[];
}

export async function writeDesignedSoul(
  host: SoulHost,
  input: DesignedSoulInput,
): Promise<{ readonly changes: readonly SoulChange[]; readonly pending: boolean }> {
  return serial(input.botId, async () => {
    const changes: SoulChange[] = [];
    let pending = false;
    for (const entry of input.sections) {
      const key = `${input.key}:${entry.section}`;
      const existing = changeForKey(host.db, input.botId, key);
      if (existing !== null) {
        changes.push(existing);
        pending ||= existing.status === "pending";
        continue;
      }
      const current = parseSoul(syncOutside(host, input.botId));
      const after = entry.text.trim();
      if (after.length === 0 || after === current.sections[entry.section]) continue;
      assertFits(current, entry.section, after);
      const change = storeChange(host, {
        botId: input.botId,
        section: entry.section,
        before: current.sections[entry.section],
        after,
        source: "designer",
        turnId: null,
        key,
        status: "pending",
      });
      if (soulApplyMode(host.db) === "approve") {
        notePendingChange(host, change);
        changes.push(change);
        pending = true;
        continue;
      }
      changes.push(await applyChange(host, change));
    }
    return { changes, pending };
  });
}

export async function revertSoul(host: SoulHost, caller: Caller, params: Params<"bot.soul.revert">): Promise<SoulChange> {
  refuseBot(caller, "a bot cannot revert a SOUL change; ask the person");
  requireBot(host.db, params.id);
  return serial(params.id, async () => {
    const existing = changeForKey(host.db, params.id, params.key);
    if (existing !== null) return existing;
    const target = readChange(host.db, params.id, params.change);
    if (target.status !== "applied") throw new MethodError("conflict", "only an applied change can be reverted");
    const current = parseSoul(syncOutside(host, params.id));
    if (current.sections[target.section] !== target.after) {
      throw new MethodError("conflict", `${SOUL_HEADINGS[target.section]} changed since; revert the newer change first`);
    }
    const change = storeChange(host, {
      botId: params.id,
      section: target.section,
      before: target.after,
      after: target.before,
      source: "revert",
      turnId: null,
      key: params.key,
      status: "pending",
    });
    const applied = await applyChange(host, change);
    host.db.prepare("UPDATE soul_changes SET status = 'reverted' WHERE id = ?").run(target.id);
    return applied;
  });
}

export async function resolveSoul(host: SoulHost, caller: Caller, params: Params<"bot.soul.resolve">): Promise<SoulChange> {
  refuseBot(caller, "a bot cannot approve a SOUL change; ask the person");
  requireBot(host.db, params.id);
  return serial(params.id, async () => {
    const target = readChange(host.db, params.id, params.change);
    if (target.status !== "pending") return target;
    if (params.decision === "approve") return applyChange(host, target);
    const now = host.now().toISOString();
    host.db.prepare("UPDATE soul_changes SET status = 'rejected', decided_at = ? WHERE id = ?").run(now, target.id);
    return readChange(host.db, params.id, target.id);
  });
}

export function copiesUntrusted(candidate: string, sources: readonly string[]): boolean {
  const folded = fold(candidate);
  if (folded.length < COPY_RUN) return false;
  const windows = new Set<string>();
  for (let index = 0; index + COPY_RUN <= folded.length; index += 1) windows.add(folded.slice(index, index + COPY_RUN));
  for (const source of sources) {
    const plain = fold(source);
    for (let index = 0; index + COPY_RUN <= plain.length; index += 1) {
      if (windows.has(plain.slice(index, index + COPY_RUN))) return true;
    }
  }
  return false;
}

function fold(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, " ").trim();
}

export function untrustedText(db: DatabaseSync, botId: string, turnId: string): string[] {
  const rows = db
    .prepare(
      `SELECT kind, text, data FROM messages
       WHERE turn_id = ? AND (kind = 'step' OR (author_bot_id IS NOT NULL AND author_bot_id != ?))
       ORDER BY seq`,
    )
    .all(turnId, botId);
  const out: string[] = [];
  let total = 0;
  for (const row of rows) {
    const value = text(row, "kind") === "step" ? stepResult(textOrNull(row, "data")) : (textOrNull(row, "text") ?? "");
    if (value.length === 0) continue;
    const kept = value.slice(0, Math.max(0, UNTRUSTED_CAP - total));
    total += kept.length;
    out.push(kept);
    if (total >= UNTRUSTED_CAP) break;
  }
  return out;
}

function stepResult(data: string | null): string {
  if (data === null) return "";
  try {
    const parsed = JSON.parse(data) as unknown;
    if (typeof parsed !== "object" || parsed === null) return "";
    const result = (parsed as Record<string, unknown>)["result"];
    return typeof result === "string" ? result : "";
  } catch {
    return "";
  }
}

function personStarted(db: DatabaseSync, turnId: string): boolean {
  const row = db.prepare("SELECT trigger FROM turns WHERE id = ?").get(turnId);
  return row !== undefined && text(row, "trigger") === "user";
}

function assertFits(current: ParsedSoul, section: SoulSection, after: string): void {
  const before = soulBytes(renderSoul(current));
  const next = soulBytes(renderSoul({ ...current, sections: { ...current.sections, [section]: after } }));
  if (next > SOUL_CAP && next > before) {
    throw new MethodError(
      "invalid_params",
      `SOUL would be ${String(next)} bytes and the cap is ${String(SOUL_CAP)}. Shorten this section or another one first.`,
    );
  }
}

interface NewChange {
  readonly botId: string;
  readonly section: SoulSection;
  readonly before: string;
  readonly after: string;
  readonly source: ChangeSource;
  readonly turnId: string | null;
  readonly key: string | null;
  readonly status: SoulChange["status"];
}

function storeChange(host: SoulHost, input: NewChange): SoulChange {
  const id = randomUUID();
  const now = host.now().toISOString();
  host.db
    .prepare(
      `INSERT INTO soul_changes (id, bot_id, section, before, after, source, turn_id, status, key, created_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.botId,
      input.section,
      input.before,
      input.after,
      input.source,
      input.turnId,
      input.status,
      input.key,
      now,
      input.status === "pending" ? null : now,
    );
  return readChange(host.db, input.botId, id);
}

async function applyChange(host: SoulHost, change: SoulChange): Promise<SoulChange> {
  const current = parseSoul(syncOutside(host, change.bot));
  if (current.sections[change.section] !== change.before) {
    throw new MethodError("conflict", "SOUL changed since; read it again");
  }
  assertFits(current, change.section, change.after);
  const next = renderSoul({ ...current, sections: { ...current.sections, [change.section]: change.after } });
  await writeSoulFile(host.dataDir, change.bot, next);
  const now = host.now().toISOString();
  withTransaction(host.db, () => {
    rememberText(host.db, change.bot, next);
    host.db.prepare("UPDATE soul_changes SET status = 'applied', decided_at = ? WHERE id = ?").run(now, change.id);
  });
  const applied = readChange(host.db, change.bot, change.id);
  await commitSoul(host, change.bot, change.section);
  return applied;
}

function notePendingChange(host: SoulHost, change: SoulChange): void {
  const conversationId = mainConversation(host.db, change.bot);
  if (conversationId === null) return;
  const heading = SOUL_HEADINGS[change.section];
  const line = `${PENDING_ROW_LINE}: ${heading}`;
  const now = host.now().toISOString();
  withTransaction(host.db, () => {
    const id = randomUUID();
    insertMessage(host.db, {
      id,
      conversationId,
      kind: "event",
      authorBotId: null,
      turnId: null,
      text: line,
      data: { type: "soul-change", soul: { bot: change.bot, change: change.id, section: change.section, status: "pending" } },
      createdAt: now,
      unread: false,
    });
    appendEvent(host.db, { type: "message", ref: id, createdAt: now });
  });
  host.hub.flush();
}

async function commitSoul(host: SoulHost, botId: string, section: SoulSection): Promise<void> {
  if (host.vault === undefined) return;
  try {
    const vault = await host.vault.current();
    const real = realpathSync(soulFile(host.dataDir, botId));
    const inside = relative(realpathSync(vault.root), real);
    if (inside.startsWith("..") || isAbsolute(inside)) return;
    const name = readBot(host.db, botId)?.name ?? botId;
    await vault.commit([inside.split("\\").join("/")], name, `soul: ${SOUL_HEADINGS[section]}`);
  } catch {
    return;
  }
}

function syncOutside(host: SoulHost, botId: string): string {
  const current = readSoulText(host.dataDir, botId, PROMPT_READ_CAP);
  const row = host.db.prepare("SELECT text FROM souls WHERE bot_id = ?").get(botId);
  if (row === undefined) {
    rememberText(host.db, botId, current);
    return current;
  }
  const known = text(row, "text");
  if (known === current) return current;
  const was = parseSoul(known);
  const now = parseSoul(current);
  const at = host.now().toISOString();
  withTransaction(host.db, () => {
    for (const section of SOUL_SECTIONS) {
      if (was.sections[section] === now.sections[section]) continue;
      host.db
        .prepare(
          `INSERT INTO soul_changes (id, bot_id, section, before, after, source, turn_id, status, key, created_at, decided_at)
           VALUES (?, ?, ?, ?, ?, 'outside', NULL, 'applied', NULL, ?, ?)`,
        )
        .run(randomUUID(), botId, section, was.sections[section], now.sections[section], at, at);
    }
    rememberText(host.db, botId, current);
  });
  return current;
}

function rememberText(db: DatabaseSync, botId: string, value: string): void {
  db.prepare(
    `INSERT INTO souls (bot_id, text) VALUES (?, ?)
     ON CONFLICT (bot_id) DO UPDATE SET text = excluded.text`,
  ).run(botId, value);
}

function readSoulText(dataDir: string, botId: string, cap: number): string {
  const file = soulFile(dataDir, botId);
  if (!existsSync(file)) return "";
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return "";
  }
  try {
    const buffer = Buffer.alloc(cap);
    const count = readSync(fd, buffer, 0, cap, 0);
    const slice = buffer.subarray(0, count);
    return slice.includes(0) ? "" : slice.toString("utf8");
  } catch {
    return "";
  } finally {
    closeSync(fd);
  }
}

async function writeSoulFile(dataDir: string, botId: string, value: string): Promise<void> {
  const file = soulFile(dataDir, botId);
  await mkdir(dirname(file), { recursive: true, mode: DIRECTORY_MODE });
  const existing = await readFile(file, "utf8").catch(() => null);
  if (existing === value) return;
  await writeFile(file, value, { encoding: "utf8", mode: FILE_MODE });
  await chmod(file, FILE_MODE);
}

function changeForKey(db: DatabaseSync, botId: string, key: string): SoulChange | null {
  const row = db.prepare("SELECT * FROM soul_changes WHERE bot_id = ? AND key = ?").get(botId, key);
  return row === undefined ? null : changeFrom(row);
}

function readChange(db: DatabaseSync, botId: string, id: string): SoulChange {
  const row = db.prepare("SELECT * FROM soul_changes WHERE bot_id = ? AND id = ?").get(botId, id);
  if (row === undefined) throw new MethodError("not_found", `no SOUL change ${id}`);
  return changeFrom(row);
}

function changeFrom(row: Row): SoulChange {
  return {
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    section: text(row, "section") as SoulSection,
    before: text(row, "before"),
    after: text(row, "after"),
    source: text(row, "source") as ChangeSource,
    status: text(row, "status") as SoulChange["status"],
    turn: textOrNull(row, "turn_id"),
    createdAt: text(row, "created_at"),
    decidedAt: textOrNull(row, "decided_at"),
  };
}

function mainConversation(db: DatabaseSync, botId: string): string | null {
  const row = db.prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1").get(botId);
  return row === undefined ? null : text(row, "id");
}

function requireBot(db: DatabaseSync, botId: string): void {
  if (readBot(db, botId) === null) throw new MethodError("not_found", `no bot ${botId}`);
}

function refuseBot(caller: Caller, message: string): void {
  if (caller.kind === "bot") throw new MethodError("forbidden", message);
}

function sectionFor(heading: string): SoulSection | null {
  const wanted = heading.trim().toLowerCase();
  for (const section of SOUL_SECTIONS) {
    if (SOUL_HEADINGS[section].toLowerCase() === wanted) return section;
  }
  return null;
}

function emptySections(): { -readonly [K in SoulSection]: string } {
  return { role: "", "in-scope": "", "out-of-scope": "", "ongoing-work": "", "how-i-work": "", outputs: "" };
}

function serial<T>(botId: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(botId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.catch(() => undefined);
  locks.set(botId, settled);
  void settled.then(() => {
    if (locks.get(botId) === settled) locks.delete(botId);
  });
  return next;
}
