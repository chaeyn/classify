import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { chmod, lstat, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Schedule } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../../db/database.js";
import { text } from "../../db/rows.js";
import { errorCode } from "../../daemon/errors.js";
import { FILE_MODE } from "../../daemon/paths.js";
import { insertRoutineRow } from "../../routines/routines.js";
import { noteSchedule } from "../../routines/scheduler.js";
import { containsSecret } from "../../tools/redact.js";
import type { CountSkip } from "../model.js";
import { dataPath } from "./stage.js";
import type { AgentRecord, PlannedCopy, PlannedProfileWrite, PlannedRoutineWrite } from "./registry.js";

const PROFILE_CAP = 4 * 1024;
const TEXT_LIMIT = 20_000;
const NAME_LIMIT = 200;
const EVERY_MIN = 5;
const EVERY_MAX = 10_080;
const CLOCK_LIMIT = 24;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MINUTE = { min: 0, max: 59 };
const HOUR = { min: 0, max: 23 };
const WEEKDAY = { min: 0, max: 7 };

interface BundleMemoryBot {
  readonly key: string;
  readonly id: string;
  readonly name: string;
  readonly raw: Record<string, unknown>;
}

interface BundleMemoryGroup {
  readonly id: string;
  readonly name: string;
  readonly coordinatorId: string;
  readonly raw: Record<string, unknown>;
}

interface BundleMemoryRequest {
  readonly dataDir: string;
  readonly deviceId: string;
  readonly folder: string;
  readonly db: DatabaseSync;
  readonly timezone: string | null;
  readonly profile: readonly unknown[];
  readonly bots: readonly BundleMemoryBot[];
  readonly groups: readonly BundleMemoryGroup[];
}

interface BundleMemoryLanding {
  readonly facts: { readonly source: number; readonly imported: number };
  readonly episodicDays: { readonly source: number; readonly imported: number };
  readonly routines: { readonly source: number; readonly imported: number };
  readonly skipped: readonly CountSkip[];
  readonly records: readonly AgentRecord[];
  readonly copies: readonly PlannedCopy[];
  readonly profileWrites: readonly PlannedProfileWrite[];
  readonly routineWrites: readonly PlannedRoutineWrite[];
}

interface LandingBag {
  facts: { source: number; imported: number };
  episodicDays: { source: number; imported: number };
  routines: { source: number; imported: number };
  skipped: CountSkip[];
  records: AgentRecord[];
  copies: PlannedCopy[];
  profileWrites: PlannedProfileWrite[];
  routineWrites: PlannedRoutineWrite[];
}

interface CleanText {
  readonly ok: true;
  readonly text: string;
}

interface DirtyText {
  readonly ok: false;
  readonly reason: "text" | "secret";
}

export function planBundleMemory(input: BundleMemoryRequest): BundleMemoryLanding {
  const bag = emptyBag();
  planProfile(input, bag);
  for (const bot of input.bots) {
    planFacts(input, bag, bot);
    planEpisodes(input, bag, bot);
    planRoutines(input, bag, bot);
    planTriggers(bag, bot);
  }
  for (const group of input.groups) planGroup(input, bag, group);
  return bag;
}

export async function writePlannedProfiles(dataDir: string, profiles: readonly PlannedProfileWrite[]): Promise<void> {
  for (const profile of profiles) await writeAbsentFile(dataDir, "profile.md", profile.bytes);
}

export function writePlannedRoutines(db: DatabaseSync, now: string, routines: readonly PlannedRoutineWrite[]): void {
  if (routines.length === 0) return;
  const at = new Date(now);
  withTransaction(db, () => {
    const exists = db.prepare("SELECT 1 AS ok FROM routines WHERE id = ?");
    for (const routine of routines) {
      if (exists.get(routine.id) !== undefined) continue;
      insertRoutineRow(db, {
        id: routine.id,
        botId: routine.botId,
        name: routine.name,
        prompt: routine.prompt,
        schedule: routine.schedule,
        enabled: false,
        createdAt: now,
        now: at,
      });
      appendEvent(db, { type: "routine", ref: routine.id, createdAt: now });
    }
  });
  noteSchedule(db);
}

function planProfile(input: BundleMemoryRequest, bag: LandingBag): void {
  const lines: string[] = [];
  input.profile.forEach((item, index) => {
    const cleaned = cleanLine(item, TEXT_LIMIT);
    if (cleaned.ok) {
      lines.push(cleaned.text);
      return;
    }
    noteText(bag, cleaned.reason, `profile/${String(index + 1)}`);
  });
  if (lines.length === 0) return;
  const body = bulletList(lines);
  if (containsSecret(body)) {
    bag.skipped.push({ kind: "secret", item: "profile.md", reason: "withheld" });
    return;
  }
  const bytes = Buffer.from(body, "utf8");
  const sourceId = `grok-bot:${input.deviceId}:profile.md`;
  if (bytes.length > PROFILE_CAP) {
    placeAside(input, bag, "profile.md", bytes, "over 4 KB");
    return;
  }
  const state = storedBytes(dataPath(input.dataDir, "profile.md"));
  if (state !== null && state !== "other" && state.equals(bytes)) {
    bag.records.push({ kind: "file", sourceId, rowId: "profile.md" });
    return;
  }
  if (state === null) {
    bag.profileWrites.push({ bytes });
    bag.records.push({ kind: "file", sourceId, rowId: "profile.md" });
    return;
  }
  placeAside(input, bag, "profile.md", bytes, "left in place");
}

function planFacts(input: BundleMemoryRequest, bag: LandingBag, bot: BundleMemoryBot): void {
  if (!Array.isArray(bot.raw.facts)) return;
  const lines: string[] = [];
  bot.raw.facts.forEach((item, index) => {
    bag.facts.source += 1;
    const cleaned = cleanLine(item, TEXT_LIMIT);
    if (!cleaned.ok) {
      noteText(bag, cleaned.reason, `bots/${bot.key}/facts/${String(index + 1)}`);
      return;
    }
    lines.push(cleaned.text);
  });
  if (lines.length === 0) return;
  const body = bulletList(lines);
  const sourcePath = `bots/${bot.key}/memory/facts.md`;
  if (containsSecret(body)) {
    bag.skipped.push({ kind: "secret", item: sourcePath, reason: "withheld" });
    return;
  }
  const placed = placeDocument(input, sourcePath, `bots/${bot.id}/memory/facts.md`, Buffer.from(body, "utf8"), {
    id: bot.id,
    path: "memory/facts.md",
  });
  absorb(bag, placed);
  if (placed.imported) bag.facts.imported += lines.length;
}

function planEpisodes(input: BundleMemoryRequest, bag: LandingBag, bot: BundleMemoryBot): void {
  if (!Array.isArray(bot.raw.episodes)) return;
  const grouped = new Map<string, string[]>();
  bot.raw.episodes.forEach((item, index) => {
    bag.episodicDays.source += 1;
    const label = `bots/${bot.key}/episodes/${String(index + 1)}`;
    if (!isRecord(item) || typeof item.date !== "string" || !validDate(item.date)) {
      bag.skipped.push({ kind: "file", item: label, reason: "date" });
      return;
    }
    const cleaned = cleanLine(item.text, TEXT_LIMIT);
    if (!cleaned.ok) {
      noteText(bag, cleaned.reason, `bots/${bot.key}/episodes/${item.date}`);
      return;
    }
    const lines = grouped.get(item.date) ?? [];
    lines.push(cleaned.text);
    grouped.set(item.date, lines);
  });
  for (const [date, lines] of grouped) {
    const body = bulletList(lines);
    const sourcePath = `bots/${bot.key}/memory/episodic/${date}.md`;
    if (containsSecret(body)) {
      bag.skipped.push({ kind: "secret", item: sourcePath, reason: "withheld" });
      continue;
    }
    const placed = placeDocument(input, sourcePath, `bots/${bot.id}/memory/episodic/${date}.md`, Buffer.from(body, "utf8"), {
      id: bot.id,
      path: `memory/episodic/${date}.md`,
    });
    absorb(bag, placed);
    if (placed.imported) bag.episodicDays.imported += 1;
  }
}

function planGroup(input: BundleMemoryRequest, bag: LandingBag, group: BundleMemoryGroup): void {
  if (containsSecret(group.name)) {
    bag.skipped.push({ kind: "secret", item: `groups/${group.id}`, reason: "withheld" });
    return;
  }
  const instructions = fieldBlock(bag, group.raw.instructions, `groups/${group.id}/instructions`);
  const facts = fieldLines(bag, group.raw.facts, `groups/${group.id}/facts`);
  if (instructions === null && facts.length === 0) return;
  const body = groupDocument(group.name, instructions, facts);
  if (containsSecret(body)) {
    bag.skipped.push({ kind: "secret", item: `groups/${group.id}.md`, reason: "withheld" });
    return;
  }
  const sourcePath = `groups/${group.id}.md`;
  const botPath = `memory/imported/grok-bot/${group.id}.md`;
  absorb(
    bag,
    placeDocument(input, sourcePath, `bots/${group.coordinatorId}/${botPath}`, Buffer.from(body, "utf8"), {
      id: group.coordinatorId,
      path: botPath,
    }),
  );
}

function planRoutines(input: BundleMemoryRequest, bag: LandingBag, bot: BundleMemoryBot): void {
  if (!Array.isArray(bot.raw.routines)) return;
  const claimed = new Set<string>();
  bot.raw.routines.forEach((item, index) => {
    bag.routines.source += 1;
    const fallback = `${bot.key}/${String(index + 1)}`;
    if (!isRecord(item)) {
      bag.skipped.push({ kind: "routine", item: fallback, reason: "name" });
      return;
    }
    const name = cleanLine(item.name, NAME_LIMIT);
    const prompt = cleanLine(item.prompt, TEXT_LIMIT);
    const label = name.ok ? `${bot.key}/${name.text}` : fallback;
    if (!name.ok || !prompt.ok) {
      const secret = (!name.ok && name.reason === "secret") || (!prompt.ok && prompt.reason === "secret");
      if (secret) noteText(bag, "secret", `bots/${bot.key}/routines/${String(index + 1)}`);
      if (!name.ok && name.reason === "text") bag.skipped.push({ kind: "routine", item: label, reason: "name" });
      else if (!prompt.ok && prompt.reason === "text") bag.skipped.push({ kind: "routine", item: label, reason: "prompt" });
      return;
    }
    if (!isRecord(item.schedule)) {
      bag.skipped.push({ kind: "routine", item: label, reason: "schedule" });
      return;
    }
    const schedule = bundleSchedule(item.schedule, item.timezone, input.timezone);
    if (!schedule.ok) {
      bag.skipped.push({ kind: "routine", item: label, reason: schedule.reason });
      return;
    }
    const sourceId = routineSourceId(bot.name, name.text, prompt.text);
    if (claimed.has(sourceId)) {
      bag.skipped.push({ kind: "routine", item: label, reason: "duplicate" });
      return;
    }
    claimed.add(sourceId);
    const mapped = mappedRow(input.db, "routine", sourceId);
    if (mapped !== null) claimed.add(mapped);
    const rowId = mapped ?? routineRowId(input.db, bot.id, routineHash(name.text, prompt.text), claimed);
    if (rowId === null) {
      bag.skipped.push({ kind: "routine", item: label, reason: "name" });
      return;
    }
    bag.records.push({ kind: "routine", sourceId, rowId });
    bag.routines.imported += 1;
    if (mapped === null) {
      bag.routineWrites.push({ id: rowId, botId: bot.id, name: name.text, prompt: prompt.text, schedule: schedule.schedule });
    }
    if (typeof item.on === "boolean") bag.skipped.push({ kind: "routine", item: label, reason: item.on ? "on" : "off" });
  });
}

function planTriggers(bag: LandingBag, bot: BundleMemoryBot): void {
  if (!Array.isArray(bot.raw.triggers)) return;
  bot.raw.triggers.forEach((item, index) => {
    const indexLabel = `${bot.key}/${String(index + 1)}`;
    if (!isRecord(item)) {
      bag.skipped.push({ kind: "trigger", item: indexLabel, reason: "no equivalent" });
      return;
    }
    const name = cleanLine(item.name, NAME_LIMIT);
    for (const field of [item.name, item.prompt, item.when]) {
      if (typeof field === "string" && containsSecret(field)) {
        noteText(bag, "secret", `bots/${bot.key}/triggers/${String(index + 1)}`);
        break;
      }
    }
    bag.skipped.push({
      kind: "trigger",
      item: name.ok ? `${bot.key}/${name.text}` : indexLabel,
      reason: "no equivalent",
    });
  });
}

function fieldBlock(bag: LandingBag, value: unknown, item: string): string | null {
  if (value === undefined) return null;
  const cleaned = cleanBlock(value, TEXT_LIMIT);
  if (cleaned.ok) return cleaned.text;
  noteText(bag, cleaned.reason, item);
  return null;
}

function fieldLines(bag: LandingBag, value: unknown, item: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    bag.skipped.push({ kind: "file", item, reason: "text" });
    return [];
  }
  const lines: string[] = [];
  value.forEach((entry, index) => {
    const cleaned = cleanLine(entry, TEXT_LIMIT);
    if (cleaned.ok) {
      lines.push(cleaned.text);
      return;
    }
    noteText(bag, cleaned.reason, `${item}/${String(index + 1)}`);
  });
  return lines;
}

interface MutablePlacement {
  readonly imported: boolean;
  readonly copy: PlannedCopy | null;
  readonly record: AgentRecord;
  readonly skipped: CountSkip | null;
}

function placeDocument(
  input: BundleMemoryRequest,
  sourcePath: string,
  destination: string,
  bytes: Buffer,
  bot: { readonly id: string; readonly path: string },
): MutablePlacement {
  const sourceId = `grok-bot:${input.deviceId}:${sourcePath}`;
  const state = storedBytes(dataPath(input.dataDir, destination));
  if (state !== null && state !== "other" && state.equals(bytes)) {
    return { imported: true, copy: null, record: { kind: "file", sourceId, rowId: destination }, skipped: null };
  }
  if (state === null) {
    return {
      imported: true,
      copy: { destination, bytes, botId: bot.id, botPath: bot.path },
      record: { kind: "file", sourceId, rowId: destination },
      skipped: null,
    };
  }
  return conflictPlacement(input, sourcePath, sourceId, bytes, "left in place");
}

function placeAside(input: BundleMemoryRequest, bag: LandingBag, sourcePath: string, bytes: Buffer, reason: string): void {
  absorb(bag, conflictPlacement(input, sourcePath, `grok-bot:${input.deviceId}:${sourcePath}`, bytes, reason));
}

function conflictPlacement(
  input: BundleMemoryRequest,
  sourcePath: string,
  sourceId: string,
  bytes: Buffer,
  reason: string,
): MutablePlacement {
  const conflict = `${input.folder}/files/${sourcePath}`;
  const state = storedBytes(dataPath(input.dataDir, conflict));
  const copy = state !== null && state !== "other" && state.equals(bytes) ? null : { destination: conflict, bytes };
  return {
    imported: false,
    copy,
    record: { kind: "file", sourceId, rowId: conflict },
    skipped: { kind: "file", item: sourcePath, reason },
  };
}

function absorb(bag: LandingBag, placed: MutablePlacement): void {
  bag.records.push(placed.record);
  if (placed.copy !== null) bag.copies.push(placed.copy);
  if (placed.skipped !== null) bag.skipped.push(placed.skipped);
}

function bundleSchedule(
  schedule: Record<string, unknown>,
  routineZone: unknown,
  bundleZone: string | null,
): { readonly ok: true; readonly schedule: Schedule } | { readonly ok: false; readonly reason: string } {
  const present = ["cron", "everyMinutes", "at"].filter((key) => schedule[key] !== undefined);
  if (present.length !== 1) return { ok: false, reason: present.length > 1 ? "two schedules" : "schedule" };
  const kind = present[0];
  const zone = resolveZone(routineZone, bundleZone);
  if (!zone.ok && zone.explicit) return { ok: false, reason: zone.reason };
  if (kind === "everyMinutes") return everySchedule(schedule.everyMinutes);
  if (kind === "at") return onceSchedule(schedule.at);
  if (!zone.ok) return zone;
  if (typeof schedule.cron !== "string") return { ok: false, reason: "not a five-field cron expression" };
  return cronSchedule(schedule.cron, zone.zone);
}

function everySchedule(value: unknown): { readonly ok: true; readonly schedule: Schedule } | { readonly ok: false; readonly reason: string } {
  if (typeof value !== "number" || !Number.isInteger(value) || value < EVERY_MIN || value > EVERY_MAX) {
    return { ok: false, reason: "everyMinutes" };
  }
  return { ok: true, schedule: { kind: "every", minutes: value } };
}

function onceSchedule(
  value: unknown,
): { readonly ok: true; readonly schedule: Schedule } | { readonly ok: false; readonly reason: string } {
  if (typeof value !== "string" || !TIMESTAMP.test(value)) return { ok: false, reason: "at" };
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return { ok: false, reason: "at" };
  return { ok: true, schedule: { kind: "once", at: at.toISOString() } };
}

function cronSchedule(
  expression: string,
  zone: string,
): { readonly ok: true; readonly schedule: Schedule } | { readonly ok: false; readonly reason: string } {
  const fields = expression.trim().split(/\s+/).filter((field) => field.length > 0);
  const minuteText = fields[0];
  const hourText = fields[1];
  const dayText = fields[2];
  const monthText = fields[3];
  const weekdayText = fields[4];
  if (
    fields.length !== 5 ||
    minuteText === undefined ||
    hourText === undefined ||
    dayText === undefined ||
    monthText === undefined ||
    weekdayText === undefined
  ) {
    return { ok: false, reason: "not a five-field cron expression" };
  }
  if (dayText !== "*" || monthText !== "*") return { ok: false, reason: "a day-of-month or month rule has no Classify form" };
  const minutes = expand(minuteText, MINUTE);
  const hours = expand(hourText, HOUR);
  const weekdays = expand(weekdayText, WEEKDAY);
  if (minutes === null || hours === null || weekdays === null) return { ok: false, reason: "a field of this expression cannot be read" };
  if (hourText === "*" && weekdayText === "*" && (minuteText === "*" || minuteText.startsWith("*/"))) {
    const every = minuteText === "*" ? 1 : Number(minuteText.slice(2));
    if (!Number.isInteger(every) || every < 1 || 60 % every !== 0) {
      return { ok: false, reason: "an interval that does not divide an hour has no Classify form" };
    }
    return { ok: true, schedule: { kind: "every", minutes: every } };
  }
  if (hourText.includes("*")) return { ok: false, reason: "a rule that fires every hour has no Classify form" };
  if (minuteText.includes("*")) return { ok: false, reason: "a rule that fires every minute has no Classify form" };
  const times: { hour: number; minute: number }[] = [];
  for (const hour of hours) for (const minute of minutes) times.push({ hour, minute });
  if (times.length > CLOCK_LIMIT) return { ok: false, reason: "more times than a Classify schedule holds" };
  const days = [...new Set(weekdays.map((day) => (day === 7 ? 0 : day)))].sort((left, right) => left - right);
  if (days.length === 0) return { ok: false, reason: "a field of this expression cannot be read" };
  return { ok: true, schedule: { kind: "weekly", days, times, tz: zone } };
}

type ZoneResult = { readonly ok: true; readonly zone: string } | { readonly ok: false; readonly reason: string; readonly explicit: boolean };

function resolveZone(routineZone: unknown, bundleZone: string | null): ZoneResult {
  const routine = zoneText(routineZone);
  if (routine !== null) return zoneResult(routine, true);
  const bundle = bundleZone === null ? null : zoneText(bundleZone);
  if (bundle !== null) return zoneResult(bundle, false);
  return zoneResult(serverZone(), false);
}

function zoneResult(zone: string, explicit: boolean): ZoneResult {
  return isZone(zone) ? { ok: true, zone } : { ok: false, reason: "the export's time zone is not an IANA name", explicit };
}

function zoneText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function isZone(zone: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

function serverZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone.length > 0 ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

function expand(textValue: string, bounds: { readonly min: number; readonly max: number }): number[] | null {
  const values = new Set<number>();
  for (const part of textValue.split(",")) {
    const pieces = part.split("/");
    if (pieces.length > 2) return null;
    const body = pieces[0] ?? "";
    const stepText = pieces[1];
    if (stepText !== undefined && !/^\d+$/.test(stepText)) return null;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (step < 1) return null;
    const range = boundsOf(body, bounds);
    if (range === null) return null;
    for (let value = range.low; value <= range.high; value += step) values.add(value);
  }
  return values.size === 0 ? null : [...values].sort((left, right) => left - right);
}

function boundsOf(
  body: string,
  bounds: { readonly min: number; readonly max: number },
): { readonly low: number; readonly high: number } | null {
  if (body === "*") return { low: bounds.min, high: bounds.max };
  if (body.includes("-")) {
    const ends = body.split("-");
    const from = ends[0] ?? "";
    const to = ends[1] ?? "";
    if (ends.length !== 2 || !/^\d+$/.test(from) || !/^\d+$/.test(to)) return null;
    const low = Number(from);
    const high = Number(to);
    if (low > high || low < bounds.min || high > bounds.max) return null;
    return { low, high };
  }
  if (!/^\d+$/.test(body)) return null;
  const value = Number(body);
  if (value < bounds.min || value > bounds.max) return null;
  return { low: value, high: value };
}

function routineSourceId(botName: string, name: string, prompt: string): string {
  return `grok-bot:bundle:${botName.toLowerCase()}:routine:${routineHash(name, prompt)}`;
}

function routineHash(name: string, prompt: string): string {
  return createHash("sha256").update(name, "utf8").update("\0").update(prompt, "utf8").digest("hex").slice(0, 12);
}

function routineRowId(db: DatabaseSync, botId: string, hash: string, claimed: Set<string>): string | null {
  const candidates = [`${botId}-${hash}`, `r-${hash}`];
  for (let index = 2; index < 1000; index += 1) candidates.push(`r-${hash}-${String(index)}`);
  for (const candidate of candidates) {
    if (candidate.length > 128 || !ID_PATTERN.test(candidate) || claimed.has(candidate)) continue;
    if (db.prepare("SELECT 1 AS ok FROM routines WHERE id = ?").get(candidate) !== undefined) continue;
    claimed.add(candidate);
    return candidate;
  }
  return null;
}

function mappedRow(db: DatabaseSync, kind: string, sourceId: string): string | null {
  const row = db.prepare("SELECT row_id FROM import_sources WHERE kind = ? AND source_id = ?").get(kind, sourceId);
  return row === undefined ? null : text(row, "row_id");
}

function bulletList(lines: readonly string[]): string {
  return `${lines.map((line) => `- ${line}`).join("\n")}\n`;
}

function groupDocument(name: string, instructions: string | null, facts: readonly string[]): string {
  const parts = [`# ${name}`, ""];
  if (instructions !== null) parts.push("## Instructions", "", instructions, "");
  if (facts.length > 0) {
    parts.push("## Facts", "");
    for (const fact of facts) parts.push(`- ${fact}`);
    parts.push("");
  }
  return parts.join("\n").replace(/\n*$/, "\n");
}

function cleanLine(value: unknown, limit: number): CleanText | DirtyText {
  return cleanText(value, limit, false);
}

function cleanBlock(value: unknown, limit: number): CleanText | DirtyText {
  return cleanText(value, limit, true);
}

function cleanText(value: unknown, limit: number, allowBreaks: boolean): CleanText | DirtyText {
  if (typeof value !== "string") return { ok: false, reason: "text" };
  const body = value.trim();
  if (body.length === 0 || body.length > limit || hasControl(body, allowBreaks)) return { ok: false, reason: "text" };
  if (containsSecret(body)) return { ok: false, reason: "secret" };
  return { ok: true, text: body };
}

function noteText(bag: LandingBag, reason: "text" | "secret", item: string): void {
  if (reason === "secret") bag.skipped.push({ kind: "secret", item, reason: "withheld" });
  else bag.skipped.push({ kind: "file", item, reason: "text" });
}

function validDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function hasControl(value: string, allowBreaks: boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (allowBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storedBytes(absolute: string): Buffer | null | "other" {
  try {
    const info = lstatSync(absolute);
    if (info.isSymbolicLink() || !info.isFile()) return "other";
    return readFileSync(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function writeAbsentFile(dataDir: string, relativePath: string, bytes: Buffer): Promise<void> {
  const absolute = dataPath(dataDir, relativePath);
  let info;
  try {
    info = await lstat(absolute);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    info = null;
  }
  if (info !== null) return;
  const temporary = join(dirname(absolute), `.${basename(absolute)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { mode: FILE_MODE });
    await chmod(temporary, FILE_MODE);
    await rename(temporary, absolute);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await chmod(absolute, FILE_MODE);
}

function emptyBag(): LandingBag {
  return {
    facts: { source: 0, imported: 0 },
    episodicDays: { source: 0, imported: 0 },
    routines: { source: 0, imported: 0 },
    skipped: [],
    records: [],
    copies: [],
    profileWrites: [],
    routineWrites: [],
  };
}
