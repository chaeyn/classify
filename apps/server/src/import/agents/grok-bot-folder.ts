import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Schedule } from "@chaeyn/classify-protocol";
import {
  cronToSchedule,
  materialize,
  parseExport,
  slug,
  WITHHELD,
  ExportFormatError,
  type Automation,
  type ExportFile,
  type ClassifySchedule,
  type Redaction,
  type RoutinePlan,
} from "@chaeyn/classify-memory-import";
import { text, textOrNull } from "../../db/rows.js";
import { errorCode } from "../../daemon/errors.js";
import { containsSecret } from "../../tools/redact.js";
import type { CountSkip } from "../model.js";
import { directoryNames, isRealDirectory, readRegularBytes, textBytes } from "./files.js";
import { readGrokBundle } from "./grok-bot-bundle.js";
import { folderRequests, planSkills, slugify } from "./skills.js";
import { dataPath } from "./stage.js";
import {
  GROK_KINDS,
  type AgentPlan,
  type AgentReadInput,
  type AgentRecord,
  type PlannedBotWrite,
  type PlannedCopy,
  type PlannedProfileWrite,
  type PlannedRoutineWrite,
  type PlannedSkillWrite,
} from "./registry.js";

const PROFILE_CAP = 4 * 1024;
const NAME_LIMIT = 200;
const TEXT_LIMIT = 20_000;
const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPORT_NAME = /^grok-bot-export-.*\.json$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const ROUTINE_INDEX = /routines\[(\d+)\]/;

interface AppBot {
  readonly id: string;
  readonly name: string;
  readonly lower: string;
  readonly uuid: string;
}

interface ExportIdentity {
  readonly name: string;
  readonly lower: string;
  readonly slug: string;
}

interface Landing {
  bots: { source: number; imported: number };
  memories: { source: number; imported: number };
  facts: { source: number; imported: number };
  episodicDays: { source: number; imported: number };
  routines: { source: number; imported: number };
  skills: { source: number; imported: number };
  skipped: CountSkip[];
  records: AgentRecord[];
  copies: PlannedCopy[];
  skillWrites: PlannedSkillWrite[];
  botWrites: PlannedBotWrite[];
  profileWrites: PlannedProfileWrite[];
  routineWrites: PlannedRoutineWrite[];
}

interface Placement {
  readonly id: string;
  readonly reused: boolean;
  readonly record: boolean;
}

export function readGrokBot(input: AgentReadInput): AgentPlan {
  const claimed = new Set<string>();
  const folder = planFolder(input, claimed);
  const exported = planExport(input, folder.bots, claimed);
  return mergePlans([folder.plan, exported, readGrokBundle(input)]);
}

function planFolder(input: AgentReadInput, claimed: Set<string>): { readonly plan: AgentPlan; readonly bots: readonly AppBot[] } {
  const bag = emptyLanding();
  const bots: AppBot[] = [];
  const deleted = readDeleted(input.root, bag.skipped);
  const agents = directoryNames(join(input.root, "agents")).filter((name) => AGENT_ID.test(name));
  for (const uuid of agents) {
    const bot = acceptAppBot(input, uuid, deleted, claimed, bag);
    if (bot !== null) bots.push(bot);
  }
  const skills = planSkills({
    dataDir: input.dataDir,
    source: "grok-bot",
    deviceId: input.deviceId,
    requests: folderRequests(input.root, "workflows", new Set()),
  });
  bag.skills = { source: skills.source, imported: skills.imported };
  bag.skipped.push(...skills.skipped);
  bag.records.push(...skills.records);
  bag.skillWrites.push(...skills.writes);
  return { plan: toPlan(bag), bots };
}

function acceptAppBot(
  input: AgentReadInput,
  uuid: string,
  deleted: ReadonlySet<string>,
  claimed: Set<string>,
  bag: Landing,
): AppBot | null {
  bag.bots.source += 1;
  const path = `agents/${uuid}/profile.json`;
  const profile = readProfile(input.root, uuid, path, bag);
  if (profile === null) return null;
  if (deleted.has(uuid.toLowerCase())) {
    bag.skipped.push({ kind: "bot", item: profile.name, reason: "deleted" });
    return null;
  }
  const placed = placeBot(input.db, `grok-bot:${uuid}`, profile.name, profile.lower, claimed);
  if (placed === null) {
    bag.skipped.push({ kind: "bot", item: profile.name, reason: "name" });
    return null;
  }
  if (placed.record) bag.records.push({ kind: "bot", sourceId: `grok-bot:${uuid}`, rowId: placed.id });
  if (!placed.reused) {
    bag.botWrites.push({
      id: placed.id,
      name: profile.name,
      ...(profile.color === undefined ? {} : { color: profile.color }),
      ...(profile.role === undefined ? {} : { role: profile.role }),
      instructions: profile.instructions,
      avatar: null,
    });
  }
  bag.bots.imported += 1;
  return { id: placed.id, name: profile.name, lower: profile.lower, uuid };
}

interface ProfileFields {
  readonly name: string;
  readonly lower: string;
  readonly instructions: string | null;
  readonly color?: string;
  readonly role?: string;
}

function readProfile(root: string, uuid: string, path: string, bag: Landing): ProfileFields | null {
  const bytes = readRegularBytes(join(root, "agents", uuid, "profile.json"));
  if (bytes === null) {
    bag.skipped.push({ kind: "file", item: path, reason: "missing" });
    return null;
  }
  const body = textBytes(bytes);
  if (body === null) {
    bag.skipped.push({ kind: "file", item: path, reason: "not text" });
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    bag.skipped.push({ kind: "file", item: path, reason: invalidJson(error) });
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.name !== "string") {
    bag.skipped.push({ kind: "bot", item: uuid, reason: "name" });
    return null;
  }
  const name = parsed.name.trim();
  if (!usableName(name) || containsSecret(name)) {
    if (containsSecret(name)) bag.skipped.push({ kind: "secret", item: path, reason: "withheld" });
    else bag.skipped.push({ kind: "bot", item: name.length > 0 ? name : uuid, reason: "name" });
    return null;
  }
  const description = typeof parsed.description === "string" ? parsed.description.trim() : "";
  const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
  const color = typeof parsed.avatarColor === "string" ? parsed.avatarColor.trim() : "";
  let secret = false;
  if (description.length > 0 && containsSecret(description)) secret = true;
  if (title.length > 0 && containsSecret(title)) secret = true;
  if (secret) bag.skipped.push({ kind: "secret", item: path, reason: "withheld" });
  const instructions = description.length === 0 || secret || description.length > TEXT_LIMIT ? null : description;
  if (description.length > TEXT_LIMIT) bag.skipped.push({ kind: "bot", item: name, reason: "instructions" });
  const role = title.length > 0 && title.length <= NAME_LIMIT && !hasControl(title) && !secret ? title : undefined;
  const colour = COLOR.test(color) ? color : undefined;
  return {
    name,
    lower: name.toLowerCase(),
    instructions,
    ...(colour === undefined ? {} : { color: colour }),
    ...(role === undefined ? {} : { role }),
  };
}

function readDeleted(root: string, skipped: CountSkip[]): Set<string> {
  const bytes = readRegularBytes(join(root, "deleted-agents.json"));
  if (bytes === null) return new Set();
  const body = textBytes(bytes);
  if (body === null) {
    skipped.push({ kind: "file", item: "deleted-agents.json", reason: "not text" });
    return new Set();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    skipped.push({ kind: "file", item: "deleted-agents.json", reason: invalidJson(error) });
    return new Set();
  }
  if (!isRecord(parsed) || !isRecord(parsed.agents)) {
    skipped.push({ kind: "file", item: "deleted-agents.json", reason: "agents" });
    return new Set();
  }
  return new Set(Object.keys(parsed.agents).map((id) => id.toLowerCase()));
}

function planExport(input: AgentReadInput, apps: readonly AppBot[], claimed: Set<string>): AgentPlan {
  const bag = emptyLanding();
  if (input.exportDir === null) return toPlan(bag);
  const read = readExportFiles(input.exportDir, bag.skipped);
  if (read.files.length === 0) return toPlan(bag);
  const materialized = materialize(read.files);
  const memories = memoryCount(read.files, materialized.conversion.redactions);
  bag.memories = memories;
  for (const redaction of materialized.conversion.redactions) {
    bag.skipped.push({ kind: "secret", item: `${redaction.file} ${redaction.field}`, reason: "withheld" });
  }
  for (const skill of materialized.conversion.skills) {
    const reason = skill.description === null || skill.description.length === 0 ? "inventory" : clip(skill.description);
    bag.skipped.push({ kind: "skill", item: clip(skill.name), reason });
  }
  if (materialized.conversion.directives.length > 0) {
    const profile = materialized.files.get("profile.md");
    if (profile !== undefined) landProfile(input, bag, profile);
  }
  const routineClaims = new Set<string>();
  for (const identity of exportIdentities(read.files, materialized.conversion.redactions)) {
    const app = apps.find((bot) => bot.lower === identity.lower);
    const bot = app ?? createExportBot(input, identity, claimed, bag);
    if (bot === null) {
      countUnlanded(bag, materialized, identity.slug);
      continue;
    }
    landFacts(input, bag, materialized, identity.slug, bot.id);
    landEpisodes(input, bag, materialized, identity.slug, bot.id);
    const key = app === undefined ? `name:${identity.lower}` : app.uuid;
    landRoutines(input, bag, materialized.conversion.routines, identity, bot.id, key, routineClaims);
  }
  return toPlan(bag);
}

function createExportBot(input: AgentReadInput, identity: ExportIdentity, claimed: Set<string>, bag: Landing): { readonly id: string } | null {
  bag.bots.source += 1;
  const sourceId = `grok-bot:name:${identity.lower}`;
  const placed = placeBot(input.db, sourceId, identity.name, identity.lower, claimed);
  if (placed === null) {
    bag.skipped.push({ kind: "bot", item: identity.name, reason: "name" });
    return null;
  }
  if (placed.record) bag.records.push({ kind: "bot", sourceId, rowId: placed.id });
  if (!placed.reused) {
    bag.botWrites.push({ id: placed.id, name: identity.name, instructions: null, avatar: null });
  }
  bag.bots.imported += 1;
  return { id: placed.id };
}

function countUnlanded(bag: Landing, materialized: ReturnType<typeof materialize>, agent: string): void {
  bag.facts.source += materialized.conversion.facts.filter((fact) => fact.agent === agent).length;
  const dates = new Set(
    materialized.conversion.journal.filter((line) => line.agent === agent).map((line) => line.date ?? "undated"),
  );
  bag.episodicDays.source += dates.size;
  bag.routines.source += materialized.conversion.routines.filter((routine) => routine.agent === agent).length;
}

function landProfile(input: AgentReadInput, bag: Landing, body: string): void {
  if (containsSecret(body)) {
    bag.skipped.push({ kind: "secret", item: "profile.md", reason: "withheld" });
    return;
  }
  const bytes = Buffer.from(body, "utf8");
  const sourceId = `grok-bot:${input.deviceId}:profile.md`;
  if (bytes.length > PROFILE_CAP) {
    aside(input, bag, "profile.md", sourceId, bytes, "over 4 KB");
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
  aside(input, bag, "profile.md", sourceId, bytes, "left in place");
}

function landFacts(
  input: AgentReadInput,
  bag: Landing,
  materialized: ReturnType<typeof materialize>,
  agent: string,
  botId: string,
): void {
  const lines = materialized.conversion.facts.filter((fact) => fact.agent === agent);
  if (lines.length === 0) return;
  bag.facts.source += lines.length;
  const sourcePath = `bots/${agent}/memory/facts.md`;
  const body = materialized.files.get(sourcePath);
  if (body === undefined) return;
  const placed = landBotFile(input, bag, sourcePath, `bots/${botId}/memory/facts.md`, "memory/facts.md", botId, body);
  if (placed) bag.facts.imported += lines.length;
}

function landEpisodes(
  input: AgentReadInput,
  bag: Landing,
  materialized: ReturnType<typeof materialize>,
  agent: string,
  botId: string,
): void {
  const dates = new Set(
    materialized.conversion.journal.filter((line) => line.agent === agent).map((line) => line.date ?? "undated"),
  );
  for (const date of [...dates].sort()) {
    bag.episodicDays.source += 1;
    const sourcePath = `bots/${agent}/memory/episodic/${date}.md`;
    const body = materialized.files.get(sourcePath);
    if (body === undefined) continue;
    const placed = landBotFile(
      input,
      bag,
      sourcePath,
      `bots/${botId}/memory/episodic/${date}.md`,
      `memory/episodic/${date}.md`,
      botId,
      body,
    );
    if (placed) bag.episodicDays.imported += 1;
  }
}

function landBotFile(
  input: AgentReadInput,
  bag: Landing,
  sourcePath: string,
  destination: string,
  botPath: string,
  botId: string,
  body: string,
): boolean {
  if (containsSecret(body)) {
    bag.skipped.push({ kind: "secret", item: sourcePath, reason: "withheld" });
    return false;
  }
  const bytes = Buffer.from(body, "utf8");
  const sourceId = `grok-bot:${input.deviceId}:${sourcePath}`;
  const state = storedBytes(dataPath(input.dataDir, destination));
  if (state !== null && state !== "other" && state.equals(bytes)) {
    bag.records.push({ kind: "file", sourceId, rowId: destination });
    return true;
  }
  if (state === null) {
    bag.copies.push({ destination, bytes, botId, botPath });
    bag.records.push({ kind: "file", sourceId, rowId: destination });
    return true;
  }
  aside(input, bag, sourcePath, sourceId, bytes, "left in place");
  return false;
}

function landRoutines(
  input: AgentReadInput,
  bag: Landing,
  routines: readonly RoutinePlan[],
  identity: ExportIdentity,
  botId: string,
  botKey: string,
  claimed: Set<string>,
): void {
  const seen = new Set<string>();
  for (const routine of routines) {
    if (routine.agent !== identity.slug) continue;
    bag.routines.source += 1;
    const outcome = acceptRoutine(input, routine, identity, botId, botKey, seen, claimed);
    if (outcome.skip !== null) bag.skipped.push(outcome.skip);
    if (outcome.record === null) continue;
    bag.records.push(outcome.record);
    bag.routines.imported += 1;
    if (outcome.write !== null) bag.routineWrites.push(outcome.write);
  }
}

interface RoutineOutcome {
  readonly skip: CountSkip | null;
  readonly record: AgentRecord | null;
  readonly write: PlannedRoutineWrite | null;
}

function acceptRoutine(
  input: AgentReadInput,
  routine: RoutinePlan,
  identity: ExportIdentity,
  botId: string,
  botKey: string,
  seen: Set<string>,
  claimed: Set<string>,
): RoutineOutcome {
  const label = routineLabel(identity.slug, routine);
  if (routine.name === WITHHELD || routine.instruction === null) {
    return { skip: { kind: "secret", item: routineItem(routine), reason: "withheld" }, record: null, write: null };
  }
  const name = routine.name.trim();
  const prompt = routine.instruction.trim();
  if (!usableName(name) || prompt.length === 0 || prompt.length > TEXT_LIMIT) {
    const reason = prompt.length > TEXT_LIMIT || prompt.length === 0 ? "prompt" : "name";
    return { skip: { kind: "routine", item: label, reason }, record: null, write: null };
  }
  if (containsSecret(name) || containsSecret(prompt)) {
    return { skip: { kind: "secret", item: routineItem(routine), reason: "withheld" }, record: null, write: null };
  }
  const schedule = scheduleOf(routine.automation);
  if (schedule === null) return { skip: { kind: "routine", item: label, reason: routineReason(routine) }, record: null, write: null };
  const index = routineIndex(routine.source.field);
  const hash = routineHash(name, prompt);
  const sourceId = `grok-bot:${botKey}:routine:${index}:${hash}`;
  if (seen.has(sourceId)) return { skip: { kind: "routine", item: label, reason: "duplicate" }, record: null, write: null };
  seen.add(sourceId);
  const mapped = mappedRow(input.db, "routine", sourceId);
  if (mapped !== null) {
    claimed.add(mapped);
    return { skip: null, record: { kind: "routine", sourceId, rowId: mapped }, write: null };
  }
  const rowId = routineRowId(input.db, botId, hash, claimed);
  if (rowId === null) return { skip: { kind: "routine", item: label, reason: "name" }, record: null, write: null };
  return {
    skip: null,
    record: { kind: "routine", sourceId, rowId },
    write: { id: rowId, botId, name, prompt, schedule },
  };
}

function scheduleOf(automation: Automation): Schedule | null {
  if (automation.kind !== "cron") return null;
  const schedule = automation.schedule ?? recoveredSchedule(automation);
  if (schedule === null) return null;
  if (schedule.kind === "every") return { kind: "every", minutes: schedule.minutes };
  return { kind: "weekly", days: schedule.days, times: schedule.times, tz: schedule.tz };
}

function recoveredSchedule(automation: Extract<Automation, { kind: "cron" }>): ClassifySchedule | null {
  if (automation.note !== "the export names no time zone") return null;
  if (automation.cron === WITHHELD || automation.cron.trim().length === 0) return null;
  const again = cronToSchedule(automation.cron, serverZone());
  return again.ok ? again.schedule : null;
}

function routineReason(routine: RoutinePlan): string {
  const automation = routine.automation;
  switch (automation.kind) {
    case "cron":
      return automation.note ?? "this expression has no Classify form";
    case "one-shot":
      return "the Grok schedule text names no time Classify can store; set the time by hand";
    case "gmail-hook":
      return "a mail event trigger; wire a connector and write the routine by hand (spec 0028)";
    case "webhook":
      return "a webhook trigger; wire a connector and write the routine by hand (spec 0028)";
    case "manual":
      return `unknown trigger ${shellQuote(automation.trigger)}`;
  }
}

function placeBot(db: DatabaseSync, sourceId: string, name: string, lower: string, claimed: Set<string>): Placement | null {
  const own = mappedRow(db, "bot", sourceId);
  if (own !== null) {
    if (archived(db, own)) return null;
    claimed.add(own);
    return { id: own, reused: true, record: true };
  }
  for (const other of [`grok-bot:bundle:${lower}`, `grok-bot:name:${lower}`]) {
    if (other === sourceId) continue;
    const mapped = mappedRow(db, "bot", other);
    if (mapped === null || archived(db, mapped)) continue;
    claimed.add(mapped);
    return { id: mapped, reused: true, record: false };
  }
  const id = nextFreeId(slugify(name), (candidate) => claimed.has(candidate) || botExists(db, candidate));
  if (id === null) return null;
  claimed.add(id);
  return { id, reused: false, record: true };
}

function nextFreeId(base: string, taken: (id: string) => boolean): string | null {
  if (base.length === 0 || base.length > 128 || !ID_PATTERN.test(base)) return null;
  if (!taken(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${String(index)}`;
    if (candidate.length > 128 || !ID_PATTERN.test(candidate)) continue;
    if (!taken(candidate)) return candidate;
  }
  return null;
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

function routineHash(name: string, instruction: string): string {
  return createHash("sha256").update(name, "utf8").update("\0").update(instruction, "utf8").digest("hex").slice(0, 12);
}

function aside(input: AgentReadInput, bag: Landing, sourcePath: string, sourceId: string, bytes: Buffer, reason: string): void {
  const conflict = `${input.folder}/files/${sourcePath}`;
  const state = storedBytes(dataPath(input.dataDir, conflict));
  if (state === null || state === "other" || !state.equals(bytes)) bag.copies.push({ destination: conflict, bytes });
  bag.records.push({ kind: "file", sourceId, rowId: conflict });
  bag.skipped.push({ kind: "file", item: sourcePath, reason });
}

function readExportFiles(dir: string, skipped: CountSkip[]): { readonly files: ExportFile[] } {
  const files: ExportFile[] = [];
  if (!isRealDirectory(dir)) return { files };
  const names: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile() || !EXPORT_NAME.test(entry.name)) continue;
    names.push(entry.name);
  }
  names.sort();
  for (const name of names) {
    const parsed = readOneExport(dir, name, skipped);
    if (parsed !== null) files.push(parsed);
  }
  return { files };
}

function readOneExport(dir: string, name: string, skipped: CountSkip[]): ExportFile | null {
  const bytes = readRegularBytes(join(dir, name));
  if (bytes === null) return null;
  const body = textBytes(bytes);
  if (body === null) {
    skipped.push({ kind: "file", item: name, reason: "not text" });
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (error) {
    skipped.push({ kind: "file", item: name, reason: invalidJson(error) });
    return null;
  }
  try {
    return parseExport(name, raw);
  } catch (error) {
    const reason = error instanceof ExportFormatError ? clip(error.message) : "invalid export";
    skipped.push({ kind: "file", item: name, reason });
    return null;
  }
}

function exportIdentities(files: readonly ExportFile[], redactions: readonly Redaction[]): ExportIdentity[] {
  const tainted = new Set(redactions.map((item) => `${item.file}\0${item.field}`));
  const seen = new Set<string>();
  const identities: ExportIdentity[] = [];
  files.flatMap((file) => file.bots).forEach((bot, index) => {
    const secret = tainted.has(`${bot.file}\0${bot.name.field}`);
    const label = secret ? `agent-${String(index + 1)}` : bot.name.value;
    const agent = slug(label);
    if (seen.has(agent)) return;
    seen.add(agent);
    const name = secret ? label : label.trim();
    if (!usableName(name)) return;
    identities.push({ name, lower: name.toLowerCase(), slug: agent });
  });
  return identities;
}

function memoryCount(files: readonly ExportFile[], redactions: readonly Redaction[]): { source: number; imported: number } {
  const tainted = new Set(redactions.map((item) => `${item.file}\0${item.field}`));
  let source = 0;
  let imported = 0;
  for (const file of files) {
    for (const bot of file.bots) {
      for (const memory of bot.memories) {
        source += 1;
        if (!tainted.has(`${file.file}\0${memory.field}`)) imported += 1;
      }
    }
  }
  return { source, imported };
}

function mergePlans(parts: readonly AgentPlan[]): AgentPlan {
  const copies: PlannedCopy[] = [];
  const copyDest = new Set<string>();
  const records: AgentRecord[] = [];
  const recordKeys = new Set<string>();
  const botWrites: PlannedBotWrite[] = [];
  const botIds = new Set<string>();
  for (const part of parts) {
    for (const copy of part.copies ?? []) {
      if (copyDest.has(copy.destination)) continue;
      copyDest.add(copy.destination);
      copies.push(copy);
    }
    for (const record of part.records) {
      const key = `${record.kind}\0${record.rowId}`;
      if (recordKeys.has(key)) continue;
      recordKeys.add(key);
      records.push(record);
    }
    for (const bot of part.botWrites ?? []) {
      if (botIds.has(bot.id)) continue;
      botIds.add(bot.id);
      botWrites.push(bot);
    }
  }
  return {
    counts: GROK_KINDS.map((kind) => ({
      kind,
      source: parts.reduce((sum, part) => sum + countOf(part, kind).source, 0),
      imported: parts.reduce((sum, part) => sum + countOf(part, kind).imported, 0),
    })),
    skipped: parts.flatMap((part) => part.skipped),
    records,
    copies,
    skillWrites: parts.flatMap((part) => part.skillWrites ?? []),
    botWrites,
    teamWrites: parts.flatMap((part) => part.teamWrites ?? []),
    profileWrites: parts.flatMap((part) => part.profileWrites ?? []),
    routineWrites: parts.flatMap((part) => part.routineWrites ?? []),
  };
}

function countOf(plan: AgentPlan, kind: string): { readonly source: number; readonly imported: number } {
  return plan.counts.find((count) => count.kind === kind) ?? { source: 0, imported: 0 };
}

function toPlan(bag: Landing): AgentPlan {
  return {
    counts: GROK_KINDS.map((kind) => ({ kind, source: bag[kindKey(kind)].source, imported: bag[kindKey(kind)].imported })),
    skipped: bag.skipped,
    records: bag.records,
    copies: bag.copies,
    skillWrites: bag.skillWrites,
    botWrites: bag.botWrites,
    profileWrites: bag.profileWrites,
    routineWrites: bag.routineWrites,
  };
}

function kindKey(kind: string): keyof Pick<Landing, "bots" | "memories" | "facts" | "episodicDays" | "routines" | "skills"> {
  switch (kind) {
    case "bots":
      return "bots";
    case "memories":
      return "memories";
    case "facts":
      return "facts";
    case "episodic days":
      return "episodicDays";
    case "routines":
      return "routines";
    case "skills":
      return "skills";
    default:
      return "bots";
  }
}

function emptyLanding(): Landing {
  return {
    bots: { source: 0, imported: 0 },
    memories: { source: 0, imported: 0 },
    facts: { source: 0, imported: 0 },
    episodicDays: { source: 0, imported: 0 },
    routines: { source: 0, imported: 0 },
    skills: { source: 0, imported: 0 },
    skipped: [],
    records: [],
    copies: [],
    skillWrites: [],
    botWrites: [],
    profileWrites: [],
    routineWrites: [],
  };
}

function mappedRow(db: DatabaseSync, kind: string, sourceId: string): string | null {
  const row = db.prepare("SELECT row_id FROM import_sources WHERE kind = ? AND source_id = ?").get(kind, sourceId);
  return row === undefined ? null : text(row, "row_id");
}

function archived(db: DatabaseSync, id: string): boolean {
  const row = db.prepare("SELECT archived_at FROM bots WHERE id = ?").get(id);
  if (row === undefined) return false;
  return textOrNull(row, "archived_at") !== null;
}

function botExists(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT 1 AS ok FROM bots WHERE id = ?").get(id) !== undefined;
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

function routineIndex(field: string): string {
  return ROUTINE_INDEX.exec(field)?.[1] ?? "0";
}

function routineLabel(agent: string, routine: RoutinePlan): string {
  const name = routine.name === WITHHELD ? "withheld" : routine.name.trim();
  return name.length > 0 ? `${agent}/${name}` : agent;
}

function routineItem(routine: RoutinePlan): string {
  return `${routine.source.file} ${routine.source.field}`;
}

function usableName(name: string): boolean {
  return name.length > 0 && name.length <= NAME_LIMIT && !hasControl(name);
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function clip(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}

function invalidJson(error: unknown): string {
  return error instanceof Error ? clip(error.message) : "invalid JSON";
}

function serverZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone.length > 0 ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
