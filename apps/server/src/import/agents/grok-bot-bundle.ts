import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { Readable } from "node:stream";
import { crc32, inflateRawSync } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import { createBot } from "../../bots/bots.js";
import { provisionBotFolder } from "../../bots/files.js";
import { createTeam } from "../../conversations/teams.js";
import { text, textOrNull } from "../../db/rows.js";
import { errorCode } from "../../daemon/errors.js";
import { storeStream } from "../../media/store.js";
import { MethodError } from "../../protocol/errors.js";
import { shippedSkillsRoot } from "../../skills/skills.js";
import { containsSecret } from "../../tools/redact.js";
import type { CountSkip } from "../model.js";
import { dataPath } from "./stage.js";
import { isRealDirectory, readRegularBytes, textBytes } from "./files.js";
import { planBundleMemory } from "./grok-bot-memory.js";
import { planSkills, slugify, type SkillRequest } from "./skills.js";
import {
  GROK_KINDS,
  emptyPlan,
  type AgentPlan,
  type AgentReadInput,
  type AgentRecord,
  type BundleSkip,
  type PlannedBotWrite,
  type PlannedCopy,
  type PlannedTeamWrite,
} from "./registry.js";

const ZIP_TOTAL_BYTES = 200 * 1024 * 1024;
const ZIP_FILE_BYTES = 20 * 1024 * 1024;
const ZIP_ENTRY_LIMIT = 10_000;
const NAME_MAX = 80;
const INSTRUCTIONS_MAX = 20_000;
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const KEY_PATTERN = /^[a-z0-9-]{1,40}$/;
const COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc: number;
  readonly compressed: number;
  readonly uncompressed: number;
  readonly localOffset: number;
  readonly external: number;
}

interface Manifest {
  readonly bots: readonly unknown[];
  readonly groups: readonly unknown[];
  readonly profile: readonly unknown[];
  readonly timezone: string | null;
}

interface AcceptedBot {
  readonly key: string;
  readonly sourceId: string;
  readonly id: string;
  readonly name: string;
  readonly reused: boolean;
  readonly color?: string;
  readonly role?: string;
  readonly instructions: string | null;
  readonly avatarPath: string | null;
  readonly skillNames: readonly string[];
  readonly copyFiles: boolean;
  readonly raw: Record<string, unknown>;
}

export function grokBotExportSkillText(): string {
  const root = shippedSkillsRoot();
  const file = root === null ? null : join(root, "grok-bot-export", "SKILL.md");
  if (file === null) throw new MethodError("unavailable", "the export skill is not available");
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new MethodError("unavailable", "the export skill is not available");
    throw error;
  }
}

export async function writeGrokExportSkill(dir: string): Promise<string> {
  const textBody = grokBotExportSkillText();
  await mkdir(dir, { recursive: true, mode: 0o755 });
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new MethodError("invalid_params", "save-skill directory is not a directory");
  }
  const file = join(dir, "SKILL.md");
  try {
    const existing = await lstat(file);
    if (existing.isSymbolicLink()) throw new MethodError("invalid_params", "save-skill file is a link");
  } catch (error) {
    if (error instanceof MethodError) throw error;
    if (errorCode(error) !== "ENOENT") throw error;
  }
  await writeFile(file, textBody, { encoding: "utf8", mode: 0o644 });
  await chmod(file, 0o644);
  return file;
}

export function readGrokBundle(input: AgentReadInput): AgentPlan {
  const bundleDir = input.bundleDir ?? null;
  if (bundleDir === null) return emptyPlan(GROK_KINDS);
  return planBundle(input, input.db, readManifest(bundleDir));
}

export function extractExportZip(zipPath: string, destDir: string): BundleSkip[] {
  let info;
  try {
    info = lstatSync(zipPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new MethodError("invalid_params", "the bundle is not a zip file");
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new MethodError("invalid_params", "the bundle is not a zip file");
  if (info.size > ZIP_TOTAL_BYTES) throw new MethodError("invalid_params", "the bundle is over 200 MB");
  return unpackZip(readFileSync(zipPath), destDir);
}

export async function writePlannedBots(
  db: DatabaseSync,
  dataDir: string,
  now: string,
  bots: readonly PlannedBotWrite[],
): Promise<void> {
  for (const bot of bots) {
    const avatar = bot.avatar === null ? undefined : await storeAvatar(db, dataDir, now, bot.avatar);
    const appearance = {
      ...(bot.color === undefined ? {} : { color: bot.color }),
      ...(bot.role === undefined ? {} : { role: bot.role }),
      ...(avatar === undefined ? {} : { avatar }),
    };
    createBot(db, {
      id: bot.id,
      name: bot.name,
      ...(Object.keys(appearance).length === 0 ? {} : { appearance }),
    }, now);
    const instructions = bot.instructions === null ? undefined : instructionDocument(bot.name, bot.instructions);
    await provisionBotFolder(dataDir, bot.id, bot.name, instructions);
  }
}

function instructionDocument(name: string, body: string): string {
  return `# ${name}\n\n## Role\n\n${body.trim()}\n`;
}

export function writePlannedTeams(db: DatabaseSync, now: string, teams: readonly PlannedTeamWrite[]): void {
  for (const team of teams) {
    createTeam(db, { id: team.id, title: team.title, coordinator: team.coordinator, members: [...team.members] }, now);
  }
}

async function storeAvatar(
  db: DatabaseSync,
  dataDir: string,
  now: string,
  avatar: { readonly name: string; readonly type: string; readonly bytes: Buffer },
): Promise<string> {
  const stored = await storeStream({
    db,
    dataDir,
    body: Readable.from([avatar.bytes]),
    name: avatar.name,
    type: avatar.type,
    now,
  });
  return stored.id;
}

function readManifest(bundleDir: string): Manifest {
  const bytes = readRegularBytes(join(bundleDir, "classify-export.json")) ?? readRegularBytes(join(bundleDir, "maru-export.json"));
  if (bytes === null) throw new MethodError("invalid_params", "classify-export.json is missing");
  const body = textBytes(bytes);
  if (body === null) throw new MethodError("invalid_params", "classify-export.json is not valid JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new MethodError("invalid_params", "classify-export.json is not valid JSON", { cause: error });
  }
  if (!isRecord(parsed)) throw new MethodError("invalid_params", "classify-export.json is not valid JSON");
  if (parsed.kind !== "classify-export" && parsed.kind !== "maru-export") throw new MethodError("invalid_params", 'kind must be "classify-export"');
  if (parsed.version !== 1) throw new MethodError("invalid_params", "version must be 1");
  if (!Array.isArray(parsed.bots)) throw new MethodError("invalid_params", "bots is missing");
  const timezone = typeof parsed.timezone === "string" && parsed.timezone.trim().length > 0 ? parsed.timezone.trim() : null;
  return {
    bots: parsed.bots,
    groups: Array.isArray(parsed.groups) ? parsed.groups : [],
    profile: Array.isArray(parsed.profile) ? parsed.profile : [],
    timezone,
  };
}

function planBundle(input: AgentReadInput, db: DatabaseSync, manifest: Manifest): AgentPlan {
  const skipped: CountSkip[] = [];
  for (const skip of input.bundleSkips ?? []) skipped.push({ kind: "file", item: skip.path, reason: skip.reason });
  const bundleDir = input.bundleDir ?? "";
  const accepted: AcceptedBot[] = [];
  const seenKeys = new Set<string>();
  const seenSources = new Set<string>();
  manifest.bots.forEach((item, index) => {
    const bot = acceptBot(db, item, index, seenKeys, seenSources, skipped);
    if (bot !== null) accepted.push(bot);
  });
  const keyToId = new Map(accepted.map((bot) => [bot.key, bot.id]));
  const skillRequests: SkillRequest[] = [];
  let skillSource = 0;
  const copies: PlannedCopy[] = [];
  const records: AgentRecord[] = [];
  const botWrites: PlannedBotWrite[] = [];
  const claimedMedia = new Set<string>();
  for (const bot of accepted) {
    records.push({ kind: "bot", sourceId: bot.sourceId, rowId: bot.id });
    if (!bot.reused) {
      const avatar = avatarOf(bundleDir, bot, skipped);
      if (avatar !== null) {
        const hash = createHash("sha256").update(avatar.bytes).digest("hex");
        const sourceId = `grok-bot:bundle:avatar:${hash}`;
        if (!claimedMedia.has(sourceId) && mappedRow(db, "media", sourceId) === null) {
          claimedMedia.add(sourceId);
          records.push({ kind: "media", sourceId, rowId: `media/${hash}` });
        }
      }
      botWrites.push({
        id: bot.id,
        name: bot.name,
        ...(bot.color === undefined ? {} : { color: bot.color }),
        ...(bot.role === undefined ? {} : { role: bot.role }),
        instructions: bot.instructions,
        avatar,
      });
    }
    skillSource += collectSkills(bundleDir, bot, skillRequests, skipped);
    if (bot.copyFiles) collectFiles(input, bot, copies, records, skipped);
  }
  const skills = planSkills({
    dataDir: input.dataDir,
    source: "grok-bot",
    deviceId: input.deviceId,
    requests: skillRequests,
  });
  const teamWrites: PlannedTeamWrite[] = [];
  const acceptedGroups: AcceptedGroup[] = [];
  const seenGroups = new Set<string>();
  manifest.groups.forEach((item, index) => {
    const team = acceptGroup(db, item, index, keyToId, seenGroups, skipped);
    if (team === null) return;
    acceptedGroups.push(team);
    records.push({ kind: "conversation", sourceId: team.sourceId, rowId: team.id });
    if (!team.reused) {
      teamWrites.push({ id: team.id, title: team.title, coordinator: team.coordinator, members: team.members });
    }
  });
  const memory = planBundleMemory({
    dataDir: input.dataDir,
    deviceId: input.deviceId,
    folder: input.folder,
    db,
    timezone: manifest.timezone,
    profile: manifest.profile,
    bots: accepted.map((bot) => ({ key: bot.key, id: bot.id, name: bot.name, raw: bot.raw })),
    groups: acceptedGroups.map((group) => ({
      id: group.id,
      name: group.title,
      coordinatorId: group.coordinator,
      raw: group.raw,
    })),
  });
  return {
    counts: GROK_KINDS.map((kind) => {
      if (kind === "bots") return { kind, source: manifest.bots.length, imported: accepted.length };
      if (kind === "skills") return { kind, source: skillSource + skills.source, imported: skills.imported };
      if (kind === "facts") return { kind, source: memory.facts.source, imported: memory.facts.imported };
      if (kind === "episodic days") return { kind, source: memory.episodicDays.source, imported: memory.episodicDays.imported };
      if (kind === "routines") return { kind, source: memory.routines.source, imported: memory.routines.imported };
      return { kind, source: 0, imported: 0 };
    }),
    skipped: [...skipped, ...skills.skipped, ...memory.skipped],
    records: [...records, ...skills.records, ...memory.records],
    copies: [...copies, ...memory.copies],
    skillWrites: skills.writes,
    botWrites,
    teamWrites,
    profileWrites: memory.profileWrites,
    routineWrites: memory.routineWrites,
  };
}

function acceptBot(
  db: DatabaseSync,
  item: unknown,
  index: number,
  seenKeys: Set<string>,
  seenSources: Set<string>,
  skipped: CountSkip[],
): AcceptedBot | null {
  const label = `bot ${String(index + 1)}`;
  if (!isRecord(item)) {
    skipped.push({ kind: "bot", item: label, reason: "name" });
    return null;
  }
  const key = typeof item.key === "string" ? item.key : "";
  const itemLabel = KEY_PATTERN.test(key) ? key : label;
  if (!KEY_PATTERN.test(key) || seenKeys.has(key)) {
    skipped.push({ kind: "bot", item: itemLabel, reason: seenKeys.has(key) ? "duplicate" : "key" });
    return null;
  }
  seenKeys.add(key);
  const name = typeof item.name === "string" ? item.name.trim() : "";
  if (name.length < 1 || name.length > NAME_MAX || hasControl(name)) {
    skipped.push({ kind: "bot", item: itemLabel, reason: "name" });
    return null;
  }
  const sourceId = `grok-bot:bundle:${name.toLowerCase()}`;
  if (seenSources.has(sourceId)) {
    skipped.push({ kind: "bot", item: itemLabel, reason: "duplicate" });
    return null;
  }
  seenSources.add(sourceId);
  const placed = placeBot(db, sourceId, name);
  if (placed === "retired" || placed === "name") {
    skipped.push({ kind: "bot", item: itemLabel, reason: placed });
    return null;
  }
  const instructions = instructionsOf(item.instructions, key, skipped);
  const color = typeof item.color === "string" && COLOR_PATTERN.test(item.color) ? item.color : undefined;
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const role = title.length > 0 && title.length <= NAME_MAX && !hasControl(title) ? title : undefined;
  const avatarPath = typeof item.avatar === "string" ? item.avatar : null;
  const skillNames = Array.isArray(item.skills) ? item.skills.filter((entry): entry is string => typeof entry === "string") : [];
  return {
    key,
    sourceId,
    id: placed.id,
    name,
    reused: placed.reused,
    ...(color === undefined ? {} : { color }),
    ...(role === undefined ? {} : { role }),
    instructions,
    avatarPath,
    skillNames,
    copyFiles: item.files === true,
    raw: item,
  };
}

function instructionsOf(value: unknown, key: string, skipped: CountSkip[]): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > INSTRUCTIONS_MAX) {
    skipped.push({ kind: "bot", item: key, reason: "instructions" });
    return null;
  }
  const body = value.trim();
  if (body.length === 0) return null;
  if (containsSecret(value)) {
    skipped.push({ kind: "secret", item: `bots/${key}/instructions`, reason: "withheld" });
    return null;
  }
  return body;
}

function placeBot(
  db: DatabaseSync,
  sourceId: string,
  name: string,
): { readonly id: string; readonly reused: boolean } | "retired" | "name" {
  const mapped = mappedRow(db, "bot", sourceId);
  if (mapped !== null) {
    const row = db.prepare("SELECT archived_at FROM bots WHERE id = ?").get(mapped);
    if (row === undefined) return { id: mapped, reused: false };
    if (textOrNull(row, "archived_at") !== null) return "retired";
    return { id: mapped, reused: true };
  }
  const slug = slugify(name);
  const id = nextFreeId(slug, (candidate) => db.prepare("SELECT 1 AS ok FROM bots WHERE id = ?").get(candidate) !== undefined);
  if (id === null) return "name";
  return { id, reused: false };
}

function avatarOf(
  bundleDir: string,
  bot: AcceptedBot,
  skipped: CountSkip[],
): { readonly name: string; readonly type: string; readonly bytes: Buffer } | null {
  const path = bot.avatarPath;
  if (path === null) return null;
  if (!safeRelative(path)) {
    skipped.push({ kind: "file", item: path, reason: "escapes" });
    return null;
  }
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const type = IMAGE_TYPES[extension];
  if (type === undefined) {
    skipped.push({ kind: "file", item: path, reason: "not an image" });
    return null;
  }
  const bytes = readRegularBytes(join(bundleDir, ...path.split("/")));
  if (bytes === null) return null;
  if (containsSecret(bytes.toString("latin1"))) {
    skipped.push({ kind: "secret", item: path, reason: "withheld" });
    return null;
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  return { name, type, bytes };
}

function collectSkills(bundleDir: string, bot: AcceptedBot, requests: SkillRequest[], skipped: CountSkip[]): number {
  let missing = 0;
  for (const name of bot.skillNames) {
    if (!KEY_PATTERN.test(name)) {
      skipped.push({ kind: "skill", item: name.length > 0 ? name : bot.key, reason: "name" });
      missing += 1;
      continue;
    }
    const sourcePath = `bots/${bot.key}/skills/${name}`;
    const directory = join(bundleDir, "bots", bot.key, "skills", name);
    if (readRegularBytes(join(directory, "SKILL.md")) === null) {
      skipped.push({ kind: "skill", item: name, reason: "missing" });
      missing += 1;
      continue;
    }
    requests.push({ kind: "folder", sourcePath, name, directory });
  }
  return missing;
}

function collectFiles(
  input: AgentReadInput,
  bot: AcceptedBot,
  copies: PlannedCopy[],
  records: AgentRecord[],
  skipped: CountSkip[],
): void {
  const bundleDir = input.bundleDir ?? "";
  const root = join(bundleDir, "bots", bot.key, "files");
  if (!isRealDirectory(root)) {
    skipped.push({ kind: "file", item: `bots/${bot.key}/files`, reason: "missing" });
    return;
  }
  const found = walkFiles(root, `bots/${bot.key}/files`);
  found.sort((left, right) => left.path.localeCompare(right.path));
  for (const file of found) {
    if (file.link) {
      skipped.push({ kind: "file", item: file.path, reason: "link" });
      continue;
    }
    const bytes = file.bytes;
    if (bytes === undefined) continue;
    const secretText = textBytes(bytes);
    if ((secretText !== null && containsSecret(secretText)) || (secretText === null && containsSecret(bytes.toString("latin1")))) {
      skipped.push({ kind: "secret", item: file.path, reason: "withheld" });
      continue;
    }
    const relativePath = file.path.slice(`bots/${bot.key}/files/`.length);
    placeWorkFile(input, bot.id, file.path, relativePath, bytes, copies, records, skipped);
  }
}

function placeWorkFile(
  input: AgentReadInput,
  botId: string,
  sourcePath: string,
  relativePath: string,
  bytes: Buffer,
  copies: PlannedCopy[],
  records: AgentRecord[],
  skipped: CountSkip[],
): void {
  if (!safeRelative(relativePath)) {
    skipped.push({ kind: "file", item: sourcePath, reason: "escapes" });
    return;
  }
  const botPath = `work/imported/grok-bot/${relativePath}`;
  const destination = `bots/${botId}/${botPath}`;
  const sourceId = `grok-bot:${input.deviceId}:${sourcePath}`;
  const textBody = textBytes(bytes);
  const existing = readStored(dataPath(input.dataDir, destination));
  if (existing !== null && existing.equals(bytes)) {
    records.push({ kind: "file", sourceId, rowId: destination });
    return;
  }
  if (existing === null && !existsOther(dataPath(input.dataDir, destination))) {
    records.push({ kind: "file", sourceId, rowId: destination });
    copies.push(
      textBody === null
        ? { destination, bytes }
        : { destination, bytes, botId, botPath },
    );
    return;
  }
  const conflict = `${input.folder}/files/${sourcePath}`;
  const conflictBytes = readStored(dataPath(input.dataDir, conflict));
  records.push({ kind: "file", sourceId, rowId: conflict });
  if (conflictBytes === null || !conflictBytes.equals(bytes)) copies.push({ destination: conflict, bytes });
  skipped.push({ kind: "file", item: sourcePath, reason: "left in place" });
}

interface FoundFile {
  readonly path: string;
  readonly bytes?: Buffer;
  readonly link: boolean;
}

function walkFiles(root: string, prefix: string): FoundFile[] {
  const found: FoundFile[] = [];
  const visit = (dir: string, pathPrefix: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
      throw error;
    }
    for (const entry of entries) {
      const path = `${pathPrefix}/${entry.name}`;
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        found.push({ path, link: true });
        continue;
      }
      if (entry.isDirectory()) {
        visit(absolute, path);
        continue;
      }
      if (!entry.isFile()) continue;
      const bytes = readRegularBytes(absolute);
      if (bytes === null) continue;
      found.push({ path, bytes, link: false });
    }
  };
  visit(root, prefix);
  return found;
}

interface AcceptedGroup {
  readonly sourceId: string;
  readonly id: string;
  readonly title: string;
  readonly coordinator: string;
  readonly members: readonly string[];
  readonly reused: boolean;
  readonly raw: Record<string, unknown>;
}

function acceptGroup(
  db: DatabaseSync,
  item: unknown,
  index: number,
  keyToId: ReadonlyMap<string, string>,
  seenGroups: Set<string>,
  skipped: CountSkip[],
): AcceptedGroup | null {
  const label = groupLabel(item, index);
  if (!isRecord(item) || typeof item.name !== "string") {
    skipped.push({ kind: "group", item: label, reason: "name" });
    return null;
  }
  const name = item.name.trim();
  if (name.length < 1 || name.length > NAME_MAX || hasControl(name)) {
    skipped.push({ kind: "group", item: label, reason: "name" });
    return null;
  }
  const sourceId = `grok-bot:bundle:group:${name.toLowerCase()}`;
  if (seenGroups.has(sourceId)) {
    skipped.push({ kind: "group", item: name, reason: "duplicate" });
    return null;
  }
  seenGroups.add(sourceId);
  const leadKey = typeof item.lead === "string" ? item.lead : "";
  const lead = keyToId.get(leadKey);
  if (lead === undefined) {
    skipped.push({ kind: "group", item: name, reason: "lead" });
    return null;
  }
  const memberKeys = Array.isArray(item.members) ? item.members.filter((entry): entry is string => typeof entry === "string") : [];
  const members: string[] = [];
  const seen = new Set<string>();
  for (const key of [leadKey, ...memberKeys]) {
    const id = keyToId.get(key);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    members.push(id);
  }
  if (members.length < 2 || members.length > 6 || !members.includes(lead)) {
    skipped.push({ kind: "group", item: name, reason: "members" });
    return null;
  }
  const mapped = mappedRow(db, "conversation", sourceId);
  if (mapped !== null) {
    const row = db.prepare("SELECT kind FROM conversations WHERE id = ?").get(mapped);
    if (row !== undefined && text(row, "kind") !== "team") {
      skipped.push({ kind: "group", item: name, reason: "id" });
      return null;
    }
    return { sourceId, id: mapped, title: name, coordinator: lead, members, reused: row !== undefined, raw: item };
  }
  const id = nextFreeId(slugify(name), (candidate) => {
    return db.prepare("SELECT 1 AS ok FROM conversations WHERE id = ?").get(candidate) !== undefined;
  });
  if (id === null) {
    skipped.push({ kind: "group", item: name, reason: "name" });
    return null;
  }
  return { sourceId, id, title: name, coordinator: lead, members, reused: false, raw: item };
}

function groupLabel(item: unknown, index: number): string {
  if (isRecord(item) && typeof item.name === "string") {
    const name = item.name.trim();
    if (name.length > 0 && !hasControl(name)) return name;
  }
  return String(index + 1);
}

function nextFreeId(slug: string, taken: (id: string) => boolean): string | null {
  if (slug.length === 0 || slug.length > 128 || !ID_PATTERN.test(slug)) return null;
  if (!taken(slug)) return slug;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${slug}-${String(index)}`;
    if (candidate.length > 128) return null;
    if (!ID_PATTERN.test(candidate)) continue;
    if (!taken(candidate)) return candidate;
  }
  return null;
}

function mappedRow(db: DatabaseSync, kind: string, sourceId: string): string | null {
  const row = db.prepare("SELECT row_id FROM import_sources WHERE kind = ? AND source_id = ?").get(kind, sourceId);
  return row === undefined ? null : text(row, "row_id");
}

function unpackZip(bytes: Buffer, destDir: string): BundleSkip[] {
  const eocd = findEocd(bytes);
  if (eocd === null) throw new MethodError("invalid_params", "the bundle is not a zip file");
  const count = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new MethodError("invalid_params", "the bundle is over 200 MB");
  }
  if (count > ZIP_ENTRY_LIMIT) throw new MethodError("invalid_params", "the bundle has too many files");
  const entries = readCentral(bytes, centralOffset, count);
  let total = 0;
  for (const entry of entries) {
    total += entry.uncompressed;
    if (total > ZIP_TOTAL_BYTES) throw new MethodError("invalid_params", "the bundle is over 200 MB");
  }
  const skipped: BundleSkip[] = [];
  for (const entry of entries) {
    const outcome = extractEntry(bytes, entry, destDir);
    if (outcome !== null) skipped.push(outcome);
  }
  return skipped;
}

function extractEntry(bytes: Buffer, entry: ZipEntry, destDir: string): BundleSkip | null {
  if ((entry.flags & 0x1) !== 0) throw new MethodError("invalid_params", "the bundle is encrypted");
  if (entry.name.endsWith("/")) return null;
  if (!safeRelative(entry.name)) return { path: entry.name, reason: "escapes" };
  if (((entry.external >>> 16) & S_IFMT) === S_IFLNK) return { path: entry.name, reason: "link" };
  if (entry.uncompressed > ZIP_FILE_BYTES && !insideFiles(entry.name)) return { path: entry.name, reason: "too large" };
  let data: Buffer;
  try {
    data = inflateEntry(bytes, entry);
  } catch (error) {
    if (error instanceof MethodError) throw error;
    const reason = zipFault(error) ?? "too large";
    if (entry.name === "classify-export.json" || entry.name === "maru-export.json") {
      const message = reason === "checksum" ? "classify-export.json failed its checksum" : "the bundle is not a zip file";
      throw new MethodError("invalid_params", message, { cause: error });
    }
    return { path: entry.name, reason };
  }
  const absolute = contained(destDir, entry.name);
  if (absolute === null) return { path: entry.name, reason: "escapes" };
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, data, { mode: 0o600 });
  return null;
}

function inflateEntry(bytes: Buffer, entry: ZipEntry): Buffer {
  const compressed = localSlice(bytes, entry);
  if (entry.method === 0) {
    if (compressed.length !== entry.uncompressed) throw new Error("zip too large");
    return checked(compressed, entry.crc);
  }
  if (entry.method !== 8) throw new Error("zip too large");
  let data: Buffer;
  try {
    data = inflateRawSync(compressed, { maxOutputLength: entry.uncompressed });
  } catch (error) {
    throw new Error("zip too large", { cause: error });
  }
  if (data.length !== entry.uncompressed) throw new Error("zip too large");
  return checked(data, entry.crc);
}

function checked(data: Buffer, crc: number): Buffer {
  if ((crc32(data) >>> 0) !== crc) throw new Error("zip checksum");
  return data;
}

function zipFault(error: unknown): "checksum" | "too large" | null {
  if (!(error instanceof Error)) return null;
  if (error.message === "zip checksum") return "checksum";
  if (error.message === "zip too large") return "too large";
  return null;
}

function localSlice(bytes: Buffer, entry: ZipEntry): Buffer {
  if (entry.localOffset < 0 || entry.localOffset + 30 > bytes.length) {
    throw new MethodError("invalid_params", "the bundle is not a zip file");
  }
  if (bytes.readUInt32LE(entry.localOffset) !== LOCAL) throw new MethodError("invalid_params", "the bundle is not a zip file");
  const nameLen = bytes.readUInt16LE(entry.localOffset + 26);
  const extraLen = bytes.readUInt16LE(entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLen + extraLen;
  const end = start + entry.compressed;
  if (end > bytes.length) throw new MethodError("invalid_params", "the bundle is not a zip file");
  return bytes.subarray(start, end);
}

function readCentral(bytes: Buffer, offset: number, count: number): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let cursor = offset;
  for (let index = 0; index < count; index += 1) {
    if (cursor < 0 || cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== CENTRAL) {
      throw new MethodError("invalid_params", "the bundle is not a zip file");
    }
    const method = bytes.readUInt16LE(cursor + 10);
    const flags = bytes.readUInt16LE(cursor + 8);
    const crc = bytes.readUInt32LE(cursor + 16);
    const compressed = bytes.readUInt32LE(cursor + 20);
    const uncompressed = bytes.readUInt32LE(cursor + 24);
    const nameLen = bytes.readUInt16LE(cursor + 28);
    const extraLen = bytes.readUInt16LE(cursor + 30);
    const commentLen = bytes.readUInt16LE(cursor + 32);
    const external = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
      throw new MethodError("invalid_params", "the bundle is over 200 MB");
    }
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > bytes.length) throw new MethodError("invalid_params", "the bundle is not a zip file");
    const name = bytes.subarray(nameStart, nameEnd).toString("utf8");
    cursor = nameEnd + extraLen + commentLen;
    entries.push({ name, method, flags, crc, compressed, uncompressed, localOffset, external });
  }
  return entries;
}

function findEocd(bytes: Buffer): number | null {
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= min; offset -= 1) {
    if (bytes.readUInt32LE(offset) !== EOCD) continue;
    const comment = bytes.readUInt16LE(offset + 20);
    if (offset + 22 + comment === bytes.length) return offset;
  }
  return null;
}

function insideFiles(path: string): boolean {
  const parts = path.split("/");
  return parts.length >= 4 && parts[0] === "bots" && parts[2] === "files";
}

function safeRelative(path: string): boolean {
  if (path.length === 0 || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function contained(root: string, path: string): string | null {
  if (!safeRelative(path)) return null;
  const absolute = join(root, ...path.split("/"));
  const rel = relative(root, absolute);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return absolute;
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStored(absolute: string): Buffer | null {
  try {
    const info = lstatSync(absolute);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return readFileSync(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function existsOther(absolute: string): boolean {
  try {
    lstatSync(absolute);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}
