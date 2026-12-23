import { readdirSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { errorCode } from "../../daemon/errors.js";
import { followClaude } from "../../engines/claude-transcript.js";
import { storedRow } from "../../engines/rows.js";
import { followLines, splitLines, type TranscriptLineDelta } from "../../engines/transcript.js";
import { redactStoredText } from "../../tools/redact.js";
import type { CountSkip, NamedCount } from "../model.js";
import {
  directoryNames,
  emptyFileLanding,
  isRealDirectory,
  planFileCopies,
  readRegularBytes,
  textBytes,
  type FileCandidate,
  type FileLanding,
} from "./files.js";
import { buildSourcePlan, SESSION_KINDS, type AgentPlan, type AgentReadInput } from "./registry.js";
import {
  isClassifyWorkerSession,
  CLASSIFY_WORKER_REASON,
  type ImportSessionPlan,
  type ImportSessionRow,
} from "./sessions.js";
import { commandRequests, emptySkillLanding, folderRequests, planSkills, slugify, type SkillLanding } from "./skills.js";

const SYNCED = new Set(["synced"]);
const SESSION_COUNT_KINDS = new Set(["sessions", "messages", "steps"]);
const TITLE_MAX = 120;
const PROMPT_MAX = 8000;
const FOLDER_MAX = 1024;
const SOURCE = "claude-code";
const FALLBACK = "(imported session)";
const SESSION_FILE = /^projects\/[^/]+\/([^/]+)\.jsonl$/;
const SUBAGENT_FILE = /^projects\/[^/]+\/([^/]+)\/subagents\/([^/]+)\.jsonl$/;
const HTTP_URL = /^https?:\/\/\S+$/;

export async function readClaudeCode(input: AgentReadInput): Promise<AgentPlan> {
  const files = buildSourcePlan(SESSION_KINDS, claudeMemory(input), claudeSkills(input));
  const sessions = await planClaudeSessions(input);
  return {
    ...files,
    counts: withSessionCounts(files.counts, sessions.counts),
    skipped: [...files.skipped, ...sessions.skipped],
    sessions: sessions.sessions,
  };
}

function withSessionCounts(files: readonly NamedCount[], sessions: readonly NamedCount[]): NamedCount[] {
  return files.map((count) => {
    if (!SESSION_COUNT_KINDS.has(count.kind)) return count;
    return sessions.find((item) => item.kind === count.kind) ?? count;
  });
}

function claudeMemory(input: AgentReadInput): FileLanding {
  const botId = input.botId;
  if (botId === null) return emptyFileLanding();
  return planFileCopies({
    dataDir: input.dataDir,
    botId,
    source: "claude-code",
    deviceId: input.deviceId,
    folder: input.folder,
    files: claudeMemoryFiles(input.root),
  });
}

function claudeSkills(input: AgentReadInput): SkillLanding {
  if (!isRealDirectory(input.root)) return emptySkillLanding();
  const requests = [
    ...folderRequests(input.root, "skills", SYNCED),
    ...commandRequests(input.root, "commands", true),
  ];
  return planSkills({ dataDir: input.dataDir, source: "claude-code", deviceId: input.deviceId, requests });
}

function claudeMemoryFiles(root: string): FileCandidate[] {
  if (!isRealDirectory(root)) return [];
  const files: FileCandidate[] = [];
  const instructions = readRegularBytes(join(root, "CLAUDE.md"));
  if (instructions !== null) files.push({ sourcePath: "CLAUDE.md", relativePath: "CLAUDE.md", bytes: instructions });
  const projects = join(root, "projects");
  const folders = directoryNames(projects);
  const names = assignProjectNames(
    folders.map((folder) => ({ folder, base: projectBase(folder, newestCwd(join(projects, folder))) })),
  );
  for (const folder of folders) {
    const dest = names.get(folder);
    const memory = join(projects, folder, "memory");
    if (dest === undefined || !isSafeSegment(dest) || !isRealDirectory(memory)) continue;
    for (const entry of readdirSync(memory, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      const bytes = readRegularBytes(join(memory, entry.name));
      if (bytes === null) continue;
      files.push({
        sourcePath: `projects/${folder}/memory/${entry.name}`,
        relativePath: `${dest}/${entry.name}`,
        bytes,
      });
    }
  }
  return files;
}

function projectBase(folder: string, cwd: string | null): string {
  if (cwd === null) return folder;
  const slug = slugify(lastSegment(cwd));
  return slug.length > 0 ? slug : folder;
}

function newestCwd(projectDir: string): string | null {
  if (!isRealDirectory(projectDir)) return null;
  let winner: { readonly time: number; readonly cwd: string | null; readonly file: string } | null = null;
  for (const entry of readdirSync(projectDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const bytes = readRegularBytes(join(projectDir, entry.name));
    if (bytes === null) continue;
    const text = textBytes(bytes);
    if (text === null) continue;
    const stamp = sessionCwd(text);
    if (stamp === null || !newerSession(stamp.time, entry.name, winner)) continue;
    winner = { time: stamp.time, cwd: stamp.cwd, file: entry.name };
  }
  return winner === null ? null : winner.cwd;
}

function newerSession(
  time: number,
  file: string,
  winner: { readonly time: number; readonly file: string } | null,
): boolean {
  if (winner === null) return true;
  if (time !== winner.time) return time > winner.time;
  return file > winner.file;
}

function sessionCwd(text: string): { readonly time: number; readonly cwd: string | null } | null {
  let bestTime = Number.NEGATIVE_INFINITY;
  let bestCwd: string | null = null;
  let found = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const record = parseRecord(trimmed);
    if (record === null) continue;
    found = true;
    if (record.time >= bestTime) {
      bestTime = record.time;
      if (record.cwd !== null) bestCwd = record.cwd;
    }
  }
  if (!found) return null;
  return { time: bestTime, cwd: bestCwd };
}

function parseRecord(line: string): { readonly time: number; readonly cwd: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as { readonly timestamp?: unknown; readonly cwd?: unknown };
  if (typeof record.timestamp !== "string") return null;
  const time = Date.parse(record.timestamp);
  if (Number.isNaN(time)) return null;
  const cwd = typeof record.cwd === "string" && record.cwd.length > 0 ? record.cwd : null;
  return { time, cwd };
}

interface ProjectBase {
  readonly folder: string;
  readonly base: string;
}

function assignProjectNames(projects: readonly ProjectBase[]): Map<string, string> {
  const groups = new Map<string, ProjectBase[]>();
  for (const project of projects) {
    const list = groups.get(project.base);
    if (list === undefined) groups.set(project.base, [project]);
    else list.push(project);
  }
  const preferred = new Map<string, string>();
  for (const [base, list] of groups) {
    const ordered = list.slice().sort((left, right) => left.folder.localeCompare(right.folder));
    ordered.forEach((project, index) => {
      preferred.set(project.folder, index === 0 ? base : `${base}-${String(index + 1)}`);
    });
  }
  const taken = new Set<string>();
  const assigned = new Map<string, string>();
  const ordered = projects.slice().sort((left, right) => left.folder.localeCompare(right.folder));
  for (const project of ordered) {
    let name = preferred.get(project.folder) ?? project.base;
    if (taken.has(name)) {
      let suffix = 2;
      while (taken.has(`${project.base}-${String(suffix)}`)) suffix += 1;
      name = `${project.base}-${String(suffix)}`;
    }
    taken.add(name);
    assigned.set(project.folder, name);
  }
  return assigned;
}

function lastSegment(cwd: string): string {
  const normalized = cwd.replaceAll("\\", "/").replace(/\/+$/u, "");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? normalized : normalized.slice(index + 1);
}

function isSafeSegment(value: string): boolean {
  return value.length > 0 && value !== "." && value !== ".." && !value.includes("/") && !value.includes("\\") && !value.includes("\0");
}

interface ClaudeSessionLanding {
  readonly counts: readonly NamedCount[];
  readonly skipped: readonly CountSkip[];
  readonly sessions: readonly ImportSessionPlan[];
}

interface LineInfo {
  readonly at: string | null;
  readonly uuid: string;
  readonly record: Readonly<Record<string, unknown>> | null;
  readonly broken: boolean;
  readonly compaction: boolean;
}

interface SessionFacts {
  readonly infos: readonly LineInfo[];
  readonly aiTitle: string | null;
  readonly summary: string | null;
  readonly prUrl: string | null;
  readonly folder: string | null;
  readonly startedAt: string | null;
  readonly updatedAt: string | null;
  readonly skipped: readonly CountSkip[];
}

interface ReadSession {
  readonly session: ImportSessionPlan | null;
  readonly messages: number;
  readonly steps: number;
  readonly skipped: readonly CountSkip[];
}

async function planClaudeSessions(input: AgentReadInput): Promise<ClaudeSessionLanding> {
  const files = await regularFiles(input.root);
  const skipped: CountSkip[] = [];
  const sessions: ImportSessionPlan[] = [];
  let sessionCount = 0;
  let importedSessions = 0;
  let messageCount = 0;
  let stepCount = 0;
  for (const file of files) {
    const subagent = SUBAGENT_FILE.exec(file);
    if (subagent !== null) {
      const sessionId = subagent[1] ?? file;
      const stem = subagent[2] ?? "agent";
      skipped.push({ kind: "subagent", item: `${sessionId}/${stem}`, reason: "subagents are not imported" });
      continue;
    }
    const session = SESSION_FILE.exec(file);
    if (session === null) continue;
    const sessionId = session[1] ?? file;
    sessionCount += 1;
    const read = await readSession(input, file, sessionId);
    skipped.push(...read.skipped);
    if (read.session === null) continue;
    importedSessions += 1;
    messageCount += read.messages;
    stepCount += read.steps;
    sessions.push(read.session);
  }
  return {
    counts: [
      { kind: "sessions", source: sessionCount, imported: importedSessions },
      { kind: "messages", source: messageCount, imported: messageCount },
      { kind: "steps", source: stepCount, imported: stepCount },
    ],
    skipped,
    sessions,
  };
}

async function readSession(input: AgentReadInput, relativePath: string, sessionId: string): Promise<ReadSession> {
  let textBody: string;
  try {
    textBody = await readFile(join(input.root, ...relativePath.split("/")), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "EACCES") {
      return { session: null, messages: 0, steps: 0, skipped: [{ kind: "transcript", item: relativePath, reason: "not readable" }] };
    }
    throw error;
  }
  const facts = sessionFacts(sessionId, relativePath, splitLines("", textBody).lines);
  const fed = followLines(followClaude, textBody);
  const firstUser = fed.state.rows.find((row) => row.kind === "user");
  const firstText = firstUser === undefined ? null : firstUser.text;
  if (isClassifyWorkerSession(input.db, input.dataDir, firstText)) {
    return {
      session: null,
      messages: 0,
      steps: 0,
      skipped: [...facts.skipped, { kind: "session", item: sessionId, reason: CLASSIFY_WORKER_REASON }],
    };
  }
  const rows = plannedRows(sessionId, facts.infos, fed.lines, input.now);
  let messages = 0;
  let steps = 0;
  for (const row of rows) {
    if (row.row.kind === "step") steps += 1;
    else messages += 1;
  }
  const startedAt = facts.startedAt ?? input.now;
  return {
    session: {
      sourceId: `${SOURCE}:${sessionId}`,
      sessionId,
      engine: "claude",
      title: sessionTitle(facts.aiTitle, facts.summary, firstText),
      prompt: sessionPrompt(firstText),
      folder: facts.folder,
      startedAt,
      updatedAt: facts.updatedAt ?? startedAt,
      links: facts.prUrl === null ? null : { prUrl: facts.prUrl },
      rows,
    },
    messages,
    steps,
    skipped: facts.skipped,
  };
}

function sessionFacts(sessionId: string, relativePath: string, lines: readonly string[]): SessionFacts {
  const infos: LineInfo[] = [];
  const skipped: CountSkip[] = [];
  let aiTitle: string | null = null;
  let summary: string | null = null;
  let prUrl: string | null = null;
  let folder: string | null = null;
  let startedAt: string | null = null;
  let updatedAt: string | null = null;
  for (const [index, line] of lines.entries()) {
    const lineNumber = String(index + 1);
    const info = inspectLine(line, lineNumber);
    infos.push(info);
    if (info.broken) {
      skipped.push({ kind: "transcript", item: `${relativePath}:${lineNumber}`, reason: "did not parse" });
      continue;
    }
    if (info.compaction) skipped.push({ kind: "compaction", item: `${sessionId}:${lineNumber}`, reason: "compacted" });
    const record = info.record;
    if (record === null) continue;
    if (info.at !== null) {
      if (startedAt === null) startedAt = info.at;
      updatedAt = info.at;
    }
    const cwd = folderOf(record["cwd"]);
    if (cwd !== null) folder = cwd;
    if (record["type"] === "ai-title") {
      const title = oneLine(record["aiTitle"]);
      if (title !== null) aiTitle = title;
    } else if (record["type"] === "summary") {
      const title = oneLine(record["summary"]);
      if (title !== null) summary = title;
    } else if (record["type"] === "pr-link") {
      const url = httpUrl(record["prUrl"]);
      if (url !== null) prUrl = url;
    }
  }
  return { infos, aiTitle, summary, prUrl, folder, startedAt, updatedAt, skipped };
}

function plannedRows(
  sessionId: string,
  infos: readonly LineInfo[],
  lines: readonly TranscriptLineDelta[],
  fallback: string,
): ImportSessionRow[] {
  const rows: ImportSessionRow[] = [];
  for (const [index, delta] of lines.entries()) {
    const info = infos[index];
    const createdAt = info?.at ?? fallback;
    for (const change of delta.changed) {
      const current = rows[change.index];
      const next = storedRow(change.row);
      if (current !== undefined && current.row.kind === "step" && next.kind === "step") {
        rows[change.index] = { sourceId: current.sourceId, createdAt: current.createdAt, row: next };
      }
    }
    const uuid = info?.uuid ?? `line-${String(index + 1)}`;
    for (let added = 0; added < delta.added.length; added += 1) {
      const row = delta.added[added];
      if (row === undefined) continue;
      rows.push({ sourceId: `${SOURCE}:${sessionId}:${uuid}:${String(added)}`, createdAt, row: storedRow(row) });
    }
  }
  return rows;
}

function inspectLine(line: string, lineNumber: string): LineInfo {
  if (line.trim().length === 0) return { at: null, uuid: `line-${lineNumber}`, record: null, broken: false, compaction: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { at: null, uuid: `line-${lineNumber}`, record: null, broken: true, compaction: false };
  }
  if (!isRecord(parsed)) return { at: null, uuid: `line-${lineNumber}`, record: null, broken: true, compaction: false };
  return {
    at: timeOf(parsed["timestamp"]),
    uuid: lineUuid(parsed["uuid"], lineNumber),
    record: parsed,
    broken: false,
    compaction: parsed["isCompactSummary"] === true,
  };
}

function sessionTitle(aiTitle: string | null, summary: string | null, firstUser: string | null): string {
  const chosen = aiTitle ?? summary ?? firstUser ?? "";
  const line = redactStoredText(chosen).replace(/[\r\n]+/g, " ").trim();
  if (line.length === 0) return FALLBACK;
  return line.length <= TITLE_MAX ? line : line.slice(0, TITLE_MAX);
}

function sessionPrompt(firstUser: string | null): string {
  if (firstUser === null) return FALLBACK;
  const redacted = redactStoredText(firstUser).trim();
  if (redacted.length === 0) return FALLBACK;
  return redacted.length <= PROMPT_MAX ? redacted : redacted.slice(0, PROMPT_MAX);
}

function oneLine(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = value.replace(/[\r\n]+/g, " ").trim();
  return line.length === 0 ? null : line;
}

function folderOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const folder = value.trim();
  if (folder.length === 0 || folder.length > FOLDER_MAX) return null;
  return folder;
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048 || !HTTP_URL.test(value)) return null;
  return value;
}

function timeOf(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function lineUuid(value: unknown, lineNumber: string): string {
  if (typeof value !== "string" || value.length === 0 || value.includes(":") || value.includes("/")) return `line-${lineNumber}`;
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function regularFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  await collect(root, root, found);
  found.sort();
  return found;
}

async function collect(root: string, dir: string, found: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collect(root, absolute, found);
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await lstat(absolute);
    if (info.isSymbolicLink() || !info.isFile()) continue;
    const rel = relative(root, absolute).split(sep).join("/");
    if (rel.length === 0 || rel.startsWith("../") || rel.split("/").includes("..")) continue;
    found.push(rel);
  }
}
