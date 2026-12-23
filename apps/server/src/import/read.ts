import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { id, isPlainObject, label, parse } from "@chaeyn/classify-protocol";
import { errorCode } from "../daemon/errors.js";
import { planOpenClawMcp } from "./mcp.js";
import {
  mediaName,
  mediaRefsIn,
  mediaRefsInEntry,
  mediaTypeForName,
  parseMediaRef,
  resolveMediaFile,
} from "./media.js";
import {
  isInsideDirectory,
  matchChain,
  type ImportAccount,
  type ImportFacts,
  type ImportPlan,
  type PlannedBot,
  type PlannedConversation,
  type PlannedFile,
  type PlannedMedia,
  type PlannedMessage,
  type PlannedReaction,
  type PlannedRoutine,
  type PlannedTranscript,
  type PlannedTurn,
  type PlannedWorker,
  type Skipped,
} from "./model.js";
import { routineSchedule } from "./schedule.js";
import { AGENT_DATABASE, readAgentDatabase, readStateDatabase, STATE_DATABASE } from "./sqlite.js";
import { readTranscript, sessionKind } from "./transcripts.js";
import { agentOfSession, plannedJob, sessionConversationId, sessionShape, teamTitle } from "./worker.js";

const INSTRUCTION_FILES = ["AGENTS.md", "IDENTITY.md"] as const;
const CREDENTIAL_NAMES = new Set([
  "secrets.json",
  "auth.json",
  "auth-profiles.json",
  "openclaw.plugin.json",
  "openclaw.sqlite",
]);
const EPISODIC = /^memory\/(\d{4}-\d{2}-\d{2}(?:-.+)?\.md)$/;
const WORKER_JOB = /^work\/jobs\/[^/]+\.json$/;

interface ReadyAgent {
  readonly id: string;
  readonly name: string;
  readonly workspace: string;
  readonly agentDir: string;
  readonly refs: readonly string[];
}

interface ConfigAgent {
  readonly label: string;
  readonly value: unknown;
}

interface ListedPath {
  readonly relative: string;
  readonly absolute: string;
  readonly kind: "file" | "symlink";
}

interface SessionFile {
  readonly agentId: string;
  readonly key: string;
  readonly updatedAt: string;
  readonly group: boolean;
  readonly title: string | null;
  readonly members: readonly string[];
}

interface JobFile {
  readonly agentId: string;
  readonly relative: string;
  readonly absolute: string;
}

interface MediaRefSite {
  readonly agentId: string;
  readonly ref: string;
  readonly conversationSource: string;
}

export function readOpenClawState(
  stateDir: string,
  accounts: readonly ImportAccount[],
  importFolder: string,
  facts: ImportFacts,
  now: string,
): ImportPlan {
  const root = resolve(stateDir);
  const config = readConfig(root);
  const skipped: Skipped[] = [];
  const bots: PlannedBot[] = [];
  const files: PlannedFile[] = [];
  const jobFiles: JobFile[] = [];
  const sessionFiles: SessionFile[] = [];
  const mediaSites: MediaRefSite[] = [];
  const workspaceMedia: MediaCandidate[] = [];
  const transcripts: PlannedTranscript[] = [];
  const destinations = new Set<string>();
  const credentialPaths = new Set<string>();
  const mediaPaths = new Set<string>();
  let botSource = 0;
  let messages = 0;
  let cards = 0;
  let media = 0;
  let fileSource = 0;

  const ready: ReadyAgent[] = [];
  const seen = new Set<string>();
  for (const entry of config.agents) {
    botSource += 1;
    const prepared = prepareAgent(root, entry, config.defaults);
    if (prepared.skip !== undefined) {
      skipped.push(prepared.skip);
      continue;
    }
    const agent = prepared.agent;
    if (agent === undefined) continue;
    if (seen.has(agent.id)) {
      skipped.push({ kind: "agent", sourceId: agent.id, reason: "duplicate id" });
      continue;
    }
    seen.add(agent.id);
    ready.push(agent);
  }

  const defaultId = chooseDefault(ready, config.defaultId);
  const workspaces = new Map<string, string>();
  for (const agent of ready) {
    const matched = matchChain(agent.refs, accounts);
    bots.push({
      sourceId: agent.id,
      id: agent.id,
      name: agent.name,
      chain: matched.chain,
      unmatched: matched.unmatched,
    });
    for (const ref of matched.unmatched) {
      skipped.push({ kind: "model", sourceId: `${agent.id} ${ref}`, reason: "no matching account" });
    }
    for (const ref of matched.overflow) {
      skipped.push({ kind: "model", sourceId: `${agent.id} ${ref}`, reason: "chain is full" });
    }
    workspaces.set(agent.id, agent.workspace);
    const workspace = readWorkspace({
      stateDir: root,
      agent,
      importFolder,
      isDefault: agent.id === defaultId,
      files,
      skipped,
      destinations,
      credentialPaths,
      mediaPaths,
      workspaceMedia,
      jobFiles,
    });
    fileSource += workspace.files;
    const sessions = readSessions(root, agent, now, skipped, sessionFiles, mediaSites);
    messages += sessions.messages;
    cards += sessions.cards;
    if (sessions.transcript !== null) transcripts.push(sessions.transcript);
  }

  collectCredentials(root, credentialPaths, skipped);
  const mediaPlans = planMedia(root, workspaces, mediaSites, skipped);
  const referenced = new Set(mediaPlans.map((item) => item.absolute));
  for (const candidate of workspaceMedia) {
    if (referenced.has(resolve(candidate.absolute))) continue;
    media += 1;
    skipped.push({ kind: "media", sourceId: candidate.sourceId, reason: "media not referenced" });
  }
  media += collectStateMedia(root, mediaPaths, credentialPaths, skipped, referenced);
  const stateFile = join(root, "state", STATE_DATABASE);
  const state = readStateDatabase(stateFile, posixRelative(root, stateFile), skipped);
  const routines = readJobs(root, state.jobs, bots, defaultId, now);
  const teams = planTeams(sessionFiles, state.heads, bots);
  const workers = planWorkers(root, sessionFiles, jobFiles, bots);
  const mcp = planOpenClawMcp(
    root,
    ready.map((agent) => agent.workspace),
    facts,
  );
  const written = countWritten(transcripts);

  return {
    bots,
    routines: routines.planned,
    conversations: [...teams.conversations, ...workers.conversations],
    workers: workers.workers,
    media: mediaPlans,
    files,
    connectors: mcp.connectors,
    transcripts,
    skipped: [...skipped, ...routines.skipped, ...teams.skipped, ...workers.skipped, ...mcp.skipped],
    counts: {
      bots: { source: botSource, imported: bots.length },
      messages: { source: messages, imported: written.messages },
      cards: { source: cards, imported: written.cards },
      routines: { source: routines.source, imported: routines.planned.length },
      teams: { source: teams.source, imported: teams.conversations.length },
      files: { source: fileSource, imported: fileSource },
      media: { source: Math.max(media, mediaPlans.length), imported: mediaPlans.length },
      connectors: { source: mcp.source, imported: mcp.connectors.length },
    },
  };
}

function countWritten(transcripts: readonly PlannedTranscript[]): { readonly messages: number; readonly cards: number } {
  let messages = 0;
  let cards = 0;
  for (const transcript of transcripts) {
    for (const message of transcript.messages) {
      if (message.kind === "card") cards += 1;
      else messages += 1;
    }
  }
  return { messages, cards };
}

interface WorkspaceInput {
  readonly stateDir: string;
  readonly agent: ReadyAgent;
  readonly importFolder: string;
  readonly isDefault: boolean;
  readonly files: PlannedFile[];
  readonly skipped: Skipped[];
  readonly destinations: Set<string>;
  readonly credentialPaths: Set<string>;
  readonly mediaPaths: Set<string>;
  readonly workspaceMedia: MediaCandidate[];
  readonly jobFiles: JobFile[];
}

interface MediaCandidate {
  readonly sourceId: string;
  readonly absolute: string;
}

function readWorkspace(input: WorkspaceInput): { readonly files: number } {
  const instructions = new Map<string, Buffer>();
  const instructionOrigins: string[] = [];
  let fileSource = 0;
  for (const listed of listTree(input.agent.workspace)) {
    const noted = `${input.agent.id}/${listed.relative}`;
    if (listed.kind === "symlink") {
      input.skipped.push({ kind: "symlink", sourceId: noted, reason: "not followed" });
      continue;
    }
    const fromState = posixRelative(input.stateDir, listed.absolute);
    if (isCredentialPath(listed.relative) || isCredentialPath(fromState)) {
      noteCredential(input.credentialPaths, input.skipped, fromState);
      continue;
    }
    if (isUnderMediaDir(listed.relative)) {
      if (input.mediaPaths.has(listed.absolute)) continue;
      input.mediaPaths.add(listed.absolute);
      input.workspaceMedia.push({ sourceId: noted, absolute: listed.absolute });
      continue;
    }
    const bytes = readFileSync(listed.absolute);
    const origin = noted;
    fileSource += 1;
    if ((INSTRUCTION_FILES as readonly string[]).includes(listed.relative)) {
      instructions.set(listed.relative, bytes);
      instructionOrigins.push(origin);
      pushFile(input, {
        sourceId: `${input.importFolder}/${input.agent.id}/${listed.relative}`,
        destination: `${input.importFolder}/${input.agent.id}/${listed.relative}`,
        bytes,
        origins: [origin],
      });
      continue;
    }
    if (listed.relative === "SOUL.md") {
      const kept = `${input.importFolder}/${input.agent.id}/SOUL.md`;
      pushFile(input, { sourceId: kept, destination: kept, bytes, origins: [origin] });
      const destination = `bots/${input.agent.id}/memory/SOUL.md`;
      pushFile(input, { sourceId: destination, destination, bytes, origins: [origin] });
      continue;
    }
    if (listed.relative === "USER.md") {
      if (input.isDefault) {
        pushFile(input, { sourceId: "profile.md", destination: "profile.md", bytes, origins: [origin] });
      } else {
        const destination = `${input.importFolder}/${input.agent.id}/USER.md`;
        pushFile(input, { sourceId: destination, destination, bytes, origins: [origin] });
        input.skipped.push({ kind: "profile", sourceId: noted, reason: "manual merge" });
      }
      continue;
    }
    if (listed.relative === "MEMORY.md") {
      const destination = `bots/${input.agent.id}/memory/facts.md`;
      pushFile(input, { sourceId: destination, destination, bytes, origins: [origin] });
      continue;
    }
    const episodic = EPISODIC.exec(listed.relative);
    const episodicName = episodic?.[1];
    if (episodicName !== undefined) {
      const destination = `bots/${input.agent.id}/memory/episodic/${episodicName}`;
      pushFile(input, { sourceId: destination, destination, bytes, origins: [origin] });
      continue;
    }
    const destination = `bots/${input.agent.id}/${listed.relative}`;
    pushFile(input, { sourceId: destination, destination, bytes, origins: [origin] });
    if (WORKER_JOB.test(listed.relative)) {
      input.jobFiles.push({
        agentId: input.agent.id,
        relative: listed.relative,
        absolute: listed.absolute,
      });
    }
  }
  if (instructionOrigins.length > 0) {
    const chunks: Buffer[] = [];
    for (const name of INSTRUCTION_FILES) {
      const bytes = instructions.get(name);
      if (bytes === undefined) continue;
      chunks.push(Buffer.from(`# ${name}\n\n`, "utf8"), bytes);
    }
    const destination = `bots/${input.agent.id}/instructions.md`;
    pushFile(input, {
      sourceId: destination,
      destination,
      bytes: Buffer.concat(chunks),
      origins: instructionOrigins,
    });
  }
  return { files: fileSource };
}

function pushFile(input: WorkspaceInput, file: PlannedFile): void {
  if (input.destinations.has(file.destination)) throw new Error("duplicate import path");
  input.destinations.add(file.destination);
  input.files.push(file);
}

function prepareAgent(
  stateDir: string,
  entry: ConfigAgent,
  defaults: { readonly workspace: string | undefined; readonly model: readonly string[] },
): { readonly agent?: ReadyAgent; readonly skip?: Skipped } {
  const fallback = entry.label;
  const value = entry.value;
  if (!isPlainObject(value)) return { skip: { kind: "agent", sourceId: fallback, reason: "not an agent" } };
  if (typeof value.id !== "string" || !parse(id, value.id).ok) {
    const sourceId = typeof value.id === "string" && value.id.length > 0 ? oneLine(value.id) : fallback;
    return { skip: { kind: "agent", sourceId, reason: "id is not usable" } };
  }
  const workspace = typeof value.workspace === "string" && value.workspace.length > 0 ? value.workspace : defaults.workspace;
  if (workspace === undefined) {
    return { skip: { kind: "workspace", sourceId: value.id, reason: "workspace is missing" } };
  }
  const resolved = resolveWorkspace(stateDir, workspace, value.id);
  if (resolved.skip !== undefined) return { skip: resolved.skip };
  const refs = "model" in value ? (readModel(value.model) ?? []) : defaults.model;
  return {
    agent: {
      id: value.id,
      name: readName(value, value.id),
      workspace: resolved.path ?? workspace,
      agentDir: resolveAgentDir(stateDir, value.agentDir, value.id),
      refs,
    },
  };
}

function resolveAgentDir(stateDir: string, value: unknown, agentId: string): string {
  const standard = join(stateDir, "agents", agentId, "agent");
  if (typeof value !== "string" || value.length === 0 || value.includes("\0") || value.split(/[\\/]/).includes("..")) {
    return standard;
  }
  const absolute = isAbsolute(value) ? resolve(value) : resolve(stateDir, value);
  if (isInsideDirectory(stateDir, absolute) && existsSync(absolute)) return absolute;
  return relocate(stateDir, value, agentId) ?? standard;
}

function relocate(stateDir: string, path: string, agentId: string): string | undefined {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);
  const candidates: string[][] = [];
  for (const name of new Set([basename(stateDir), ".openclaw"])) {
    const at = parts.lastIndexOf(name);
    if (at >= 0) candidates.push(parts.slice(at + 1));
  }
  for (let at = parts.length - 2; at >= 0; at -= 1) {
    if (parts[at] === "agents" && parts[at + 1] === agentId) {
      candidates.push(parts.slice(at));
      break;
    }
  }
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    const absolute = resolve(stateDir, ...candidate);
    if (!isInsideDirectory(stateDir, absolute) || pathHasSymlink(stateDir, absolute)) continue;
    if (existsSync(absolute)) return absolute;
  }
  return undefined;
}

function resolveWorkspace(
  stateDir: string,
  workspace: string,
  agentId: string,
): { readonly path?: string; readonly skip?: Skipped } {
  if (workspace.includes("\0") || workspace.split(/[\\/]/).includes("..")) {
    return { skip: { kind: "workspace", sourceId: agentId, reason: "outside the state directory" } };
  }
  const given = isAbsolute(workspace) ? resolve(workspace) : resolve(stateDir, workspace);
  const absolute =
    existsSync(given) && isInsideDirectory(stateDir, given) ? given : (relocate(stateDir, workspace, agentId) ?? given);
  if (!isInsideDirectory(stateDir, absolute)) {
    return { skip: { kind: "workspace", sourceId: agentId, reason: "outside the state directory" } };
  }
  if (pathHasSymlink(stateDir, absolute)) {
    return { skip: { kind: "symlink", sourceId: `${agentId}/${posixRelative(stateDir, absolute)}`, reason: "not followed" } };
  }
  let info;
  try {
    info = lstatSync(absolute);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { skip: { kind: "workspace", sourceId: agentId, reason: "workspace is missing" } };
    }
    throw error;
  }
  if (info.isSymbolicLink()) {
    return { skip: { kind: "symlink", sourceId: posixRelative(stateDir, absolute), reason: "not followed" } };
  }
  if (!info.isDirectory()) {
    return { skip: { kind: "workspace", sourceId: agentId, reason: "workspace is missing" } };
  }
  return { path: absolute };
}

function readName(value: Record<string, unknown>, agentId: string): string {
  const named = typeof value.name === "string" ? value.name : "";
  const identity = isPlainObject(value.identity) && typeof value.identity.name === "string" ? value.identity.name : "";
  const chosen = named.length > 0 ? named : identity.length > 0 ? identity : agentId;
  const parsed = parse(label, chosen);
  return parsed.ok ? parsed.value : agentId;
}

function readModel(value: unknown): readonly string[] | undefined {
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (!isPlainObject(value)) return undefined;
  const refs: string[] = [];
  if (typeof value.primary === "string" && value.primary.length > 0) refs.push(value.primary);
  if (Array.isArray(value.fallbacks)) {
    for (const entry of value.fallbacks) {
      if (typeof entry === "string" && entry.length > 0) refs.push(entry);
    }
  }
  return refs;
}

function chooseDefault(agents: readonly ReadyAgent[], requested: string | undefined): string | undefined {
  if (requested !== undefined && agents.some((agent) => agent.id === requested)) return requested;
  const main = agents.find((agent) => agent.id === "main");
  if (main !== undefined) return main.id;
  return agents[0]?.id;
}

function readSessions(
  stateDir: string,
  agent: ReadyAgent,
  now: string,
  skipped: Skipped[],
  sessionFiles: SessionFile[],
  mediaSites: MediaRefSite[],
): { readonly messages: number; readonly cards: number; readonly transcript: PlannedTranscript | null } {
  const agentId = agent.id;
  const sources = [...readJsonlSessions(stateDir, agentId), ...readDatabaseSessions(stateDir, agent, skipped)];
  const messages: PlannedMessage[] = [];
  const turns: PlannedTurn[] = [];
  const reactions: PlannedReaction[] = [];
  let sourceMessages = 0;
  let sourceCards = 0;
  for (const key of new Set(sources.map((source) => source.key))) {
    const candidates = sources.filter((source) => source.key === key);
    const source =
      candidates.find((candidate) => candidate.lines?.some((line) => line.length > 0) === true) ??
      candidates.find((candidate) => candidate.lines !== null);
    if (source === undefined || source.lines === null) {
      for (const candidate of candidates) skipped.push(...candidate.skipped);
      continue;
    }
    const lines = source.lines;
    sessionFiles.push({ agentId, key, updatedAt: source.updatedAt, group: source.group, title: source.title, members: source.members });
    collectMediaSites(lines, agentId, key, mediaSites);
    const kind = sessionKind(key);
    if (kind === null) {
      if (sessionShape(key).kind === "other" && !source.group) {
        skipped.push({ kind: "transcript", sourceId: oneLine(key), reason: "session kind not imported" });
      }
      continue;
    }
    const read = readTranscript(lines, { botId: agentId, key, kind, name: source.name }, now);
    sourceMessages += read.sourceMessages;
    sourceCards += read.sourceCards;
    messages.push(...read.messages);
    turns.push(...read.turns);
    reactions.push(...read.reactions);
    skipped.push(...read.skipped);
  }
  const transcript = messages.length === 0 && turns.length === 0 ? null : { botId: agentId, messages, turns, reactions };
  return { messages: sourceMessages, cards: sourceCards, transcript };
}

interface SessionSource {
  readonly key: string;
  readonly name: string;
  readonly lines: readonly string[] | null;
  readonly skipped: readonly Skipped[];
  readonly updatedAt: string;
  readonly group: boolean;
  readonly title: string | null;
  readonly members: readonly string[];
}

function readJsonlSessions(stateDir: string, agentId: string): SessionSource[] {
  const indexSkipped: Skipped[] = [];
  const indexPath = join(stateDir, "agents", agentId, "sessions", "sessions.json");
  const index = readSessionIndex(stateDir, indexPath, indexSkipped);
  const sources: SessionSource[] = [];
  if (index === undefined) {
    if (indexSkipped.length > 0) sources.push(emptySource(`${agentId}\0index`, indexSkipped));
    return sources;
  }
  for (const [key, value] of Object.entries(index)) {
    const transcript = isPlainObject(value) && typeof value.sessionId === "string" ? sessionFile(stateDir, agentId, value.sessionId) : undefined;
    if (transcript === undefined) {
      sources.push(emptySource(key, [{ kind: "transcript", sourceId: oneLine(key), reason: "session id is missing" }]));
      continue;
    }
    const lineSkipped: Skipped[] = [];
    const lines = readSessionLines(transcript, key, lineSkipped);
    sources.push({
      key,
      name: basename(transcript),
      lines,
      skipped: lineSkipped,
      updatedAt: fileTime(transcript),
      group: false,
      title: null,
      members: [],
    });
  }
  return sources;
}

function readDatabaseSessions(stateDir: string, agent: ReadyAgent, skipped: Skipped[]): SessionSource[] {
  const file = join(agent.agentDir, AGENT_DATABASE);
  if (!isInsideDirectory(stateDir, file)) return [];
  return readAgentDatabase(file, posixRelative(stateDir, file), agent.id, skipped).map((session) => ({
    key: session.key,
    name: AGENT_DATABASE,
    lines: session.lines,
    skipped: [],
    updatedAt: session.updatedAt ?? new Date(0).toISOString(),
    group: session.group,
    title: session.title,
    members: session.members,
  }));
}

function emptySource(key: string, skipped: readonly Skipped[]): SessionSource {
  return { key, name: "", lines: null, skipped, updatedAt: new Date(0).toISOString(), group: false, title: null, members: [] };
}

function readSessionIndex(stateDir: string, file: string, skipped: Skipped[]): Record<string, unknown> | undefined {
  let info;
  try {
    info = lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  const sourceId = posixRelative(stateDir, file);
  if (info.isSymbolicLink()) {
    skipped.push({ kind: "symlink", sourceId, reason: "not followed" });
    return undefined;
  }
  if (!info.isFile()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    skipped.push({ kind: "transcript", sourceId: basename(file), reason: "not JSON" });
    return undefined;
  }
  if (!isPlainObject(parsed)) {
    skipped.push({ kind: "transcript", sourceId: basename(file), reason: "not JSON" });
    return undefined;
  }
  return parsed;
}

function sessionFile(stateDir: string, agentId: string, sessionId: string): string | undefined {
  if (sessionId.length === 0 || sessionId.includes("\0") || sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("..")) {
    return undefined;
  }
  const root = join(stateDir, "agents", agentId, "sessions");
  const absolute = join(root, `${sessionId}.jsonl`);
  if (!isInsideDirectory(root, absolute)) return undefined;
  return absolute;
}

function readSessionLines(file: string, sessionKey: string, skipped: Skipped[]): readonly string[] | null {
  let info;
  try {
    info = lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      skipped.push({ kind: "transcript", sourceId: oneLine(sessionKey), reason: "missing" });
      return null;
    }
    throw error;
  }
  if (info.isSymbolicLink()) {
    skipped.push({ kind: "symlink", sourceId: basename(file), reason: "not followed" });
    return null;
  }
  if (!info.isFile()) return null;
  return readFileSync(file, "utf8").split("\n");
}

function collectMediaSites(lines: readonly string[], agentId: string, key: string, mediaSites: MediaRefSite[]): void {
  const conversationSource = sessionConversationId(key);
  for (const line of lines) {
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    const refs = parsed.type === "message" ? mediaRefsIn(line) : mediaRefsInEntry(parsed);
    for (const ref of refs) mediaSites.push({ agentId, ref, conversationSource });
  }
}

interface Routines {
  readonly planned: readonly PlannedRoutine[];
  readonly source: number;
  readonly skipped: readonly Skipped[];
}

function readJobs(
  stateDir: string,
  stored: readonly Record<string, unknown>[],
  bots: readonly PlannedBot[],
  defaultId: string | undefined,
  now: string,
): Routines {
  const skipped: Skipped[] = [];
  const listed = readJobFile(stateDir, skipped);
  const ids = new Set(listed.map((job) => job.id));
  const jobs = [...listed, ...stored.filter((job) => !ids.has(job.id))];
  const planned: PlannedRoutine[] = [];
  const seen = new Set<string>();
  let source = 0;
  for (const job of jobs) {
    if (typeof job.id !== "string" || job.id.length === 0) continue;
    source += 1;
    const jobId = oneLine(job.id);
    if (isSystemJob(job)) {
      skipped.push({ kind: "routine", sourceId: jobId, reason: "system job left out" });
      continue;
    }
    const botId = jobBot(job, bots, defaultId);
    if (botId === null) {
      skipped.push({ kind: "routine", sourceId: jobId, reason: "no bot to own the routine" });
      continue;
    }
    const id = routineId(botId, job.id, seen);
    if (id === null) {
      skipped.push({ kind: "routine", sourceId: jobId, reason: "id is not usable" });
      continue;
    }
    seen.add(id);
    const name = routineName(job, job.id);
    const prompt = jobPrompt(job);
    const converted = routineSchedule(job.schedule);
    if (!converted.ok) {
      const expression = converted.expression ?? "";
      skipped.push({
        kind: "routine",
        sourceId: jobId,
        reason:
          expression.length > 0
            ? `imported disabled; the schedule "${expression}" is not supported`
            : "imported disabled; the schedule is not supported",
      });
      planned.push({
        sourceId: jobId,
        id,
        botId,
        name,
        prompt: prompt.length > 0 ? prompt : name,
        schedule: { kind: "once", at: now },
        enabled: false,
      });
      continue;
    }
    planned.push({
      sourceId: jobId,
      id,
      botId,
      name,
      prompt: prompt.length > 0 ? prompt : name,
      schedule: converted.schedule,
      enabled: job.enabled !== false,
    });
  }
  return { planned, source, skipped };
}

function readJobFile(stateDir: string, skipped: Skipped[]): Record<string, unknown>[] {
  const file = join(stateDir, "cron", "jobs.json");
  let info;
  try {
    info = lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  if (info.isSymbolicLink()) {
    skipped.push({ kind: "symlink", sourceId: "cron/jobs.json", reason: "not followed" });
    return [];
  }
  if (!info.isFile()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    skipped.push({ kind: "routine", sourceId: "cron/jobs.json", reason: "not JSON" });
    return [];
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.jobs)) return [];
  return parsed.jobs.filter((job): job is Record<string, unknown> => isPlainObject(job));
}

function jobPrompt(job: Record<string, unknown>): string {
  const payload = isPlainObject(job.payload) ? job.payload : {};
  for (const value of [job.prompt, payload.message, payload.text]) {
    if (typeof value === "string" && value.trim().length > 0) return oneLine(value);
  }
  return "";
}

const SYSTEM_NAMES = new Set(["heartbeat"]);

function isSystemJob(job: Record<string, unknown>): boolean {
  if (job.system === true || job.builtin === true || job.managed === true) return true;
  const candidates = [job.id, job.name];
  return candidates.some((value) => typeof value === "string" && SYSTEM_NAMES.has(value.toLowerCase()));
}

function jobBot(job: Record<string, unknown>, bots: readonly PlannedBot[], defaultId: string | undefined): string | null {
  const named = [job.agentId, job.effectiveAgentId].filter((value): value is string => typeof value === "string");
  for (const candidate of named) {
    if (bots.some((bot) => bot.id === candidate)) return candidate;
  }
  if (defaultId !== undefined && bots.some((bot) => bot.id === defaultId)) return defaultId;
  return bots[0]?.id ?? null;
}

function routineId(botId: string, raw: string, seen: ReadonlySet<string>): string | null {
  const trimmed = raw.trim();
  const direct = parse(id, trimmed).ok ? trimmed : null;
  if (direct !== null && !seen.has(direct)) return direct;
  const cleaned = trimmed.replace(/[^A-Za-z0-9._:-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  const base = cleaned.length > 0 ? cleaned : "routine";
  const prefixed = `${botId}-${base}`.slice(0, 128);
  if (parse(id, prefixed).ok && !seen.has(prefixed)) return prefixed;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${prefixed}-${String(index)}`.slice(0, 128);
    if (parse(id, candidate).ok && !seen.has(candidate)) return candidate;
  }
  return null;
}

function routineName(job: Record<string, unknown>, fallback: string): string {
  for (const field of ["displayName", "name", "title"]) {
    const value = job[field];
    if (typeof value === "string") {
      const parsed = parse(label, oneLine(value));
      if (parsed.ok) return parsed.value;
    }
  }
  const parsed = parse(label, oneLine(fallback));
  return parsed.ok ? parsed.value : "Routine";
}

interface PlannedTeams {
  readonly conversations: readonly PlannedConversation[];
  readonly source: number;
  readonly skipped: readonly Skipped[];
}

function planTeams(
  sessionFiles: readonly SessionFile[],
  heads: ReadonlyMap<string, readonly string[]>,
  bots: readonly PlannedBot[],
): PlannedTeams {
  const conversations: PlannedConversation[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  const known = new Set(bots.map((bot) => bot.id));
  for (const session of sessionFiles) {
    const shape = sessionShape(session.key);
    if (shape.kind !== "team" && !session.group) continue;
    const id = sessionConversationId(session.key);
    if (seen.has(id)) continue;
    seen.add(id);
    const coordinator = agentOfSession(session.key);
    if (coordinator === null || !known.has(coordinator)) {
      skipped.push({ kind: "team", sourceId: oneLine(session.key), reason: "no imported bot leads the team" });
      continue;
    }
    const members = [...new Set([...session.members, ...(heads.get(session.key) ?? [])])].filter(
      (member) => member !== coordinator && known.has(member),
    );
    const slug = shape.kind === "team" ? shape.slug : session.key.split(":").slice(2).join(" ");
    conversations.push({
      sourceId: session.key,
      id,
      botId: coordinator,
      kind: "team",
      title: teamTitle(session.title ?? slug),
      ...(members.length === 0 ? {} : { members }),
    });
  }
  return { conversations, source: seen.size, skipped };
}

interface PlannedWorkers {
  readonly conversations: readonly PlannedConversation[];
  readonly workers: readonly PlannedWorker[];
  readonly skipped: readonly Skipped[];
}

function planWorkers(
  stateDir: string,
  sessionFiles: readonly SessionFile[],
  jobFiles: readonly JobFile[],
  bots: readonly PlannedBot[],
): PlannedWorkers {
  const conversations: PlannedConversation[] = [];
  const workers: PlannedWorker[] = [];
  const skipped: Skipped[] = [];
  const seen = new Set<string>();
  const known = new Set(bots.map((bot) => bot.id));

  for (const session of sessionFiles) {
    const shape = sessionShape(session.key);
    if (shape.kind !== "subagent") continue;
    const owner = session.key.split(":")[1];
    if (owner === undefined || !known.has(owner)) {
      skipped.push({ kind: "worker", sourceId: oneLine(session.key), reason: "no imported bot owns the session" });
      continue;
    }
    const conversationId = sessionConversationId(session.key);
    const id = workerId(owner, session.key);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    conversations.push({
      sourceId: session.key,
      id: conversationId,
      botId: owner,
      kind: "worker",
      title: shape.label,
    });
    workers.push({
      sourceId: session.key,
      id,
      botId: owner,
      conversationSource: `agent:${owner}:main`,
      kind: "local-agent",
      status: "done",
      title: shape.label,
      prompt: shape.label,
      engine: null,
      progress: null,
      links: null,
      startedAt: session.updatedAt,
      updatedAt: session.updatedAt,
      transcriptConversationId: conversationId,
    });
  }

  for (const job of jobFiles) {
    const sourceId = posixRelative(stateDir, job.absolute);
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(job.absolute, "utf8")) as unknown;
    } catch {
      skipped.push({ kind: "worker", sourceId, reason: "not JSON" });
      continue;
    }
    const record = plannedJob(value);
    if (record === null) {
      skipped.push({ kind: "worker", sourceId, reason: "not a worker record" });
      continue;
    }
    const owner = record.agentId !== null && known.has(record.agentId) ? record.agentId : job.agentId;
    if (!known.has(owner)) {
      skipped.push({ kind: "worker", sourceId, reason: "no imported bot owns the record" });
      continue;
    }
    const id = workerId(owner, record.id);
    if (id === null || seen.has(id)) {
      skipped.push({ kind: "worker", sourceId, reason: "id is not usable" });
      continue;
    }
    seen.add(id);
    workers.push({
      sourceId,
      id,
      botId: owner,
      conversationSource: `agent:${owner}:main`,
      kind: record.kind,
      status: record.status,
      title: record.title,
      prompt: record.prompt,
      engine: record.engine,
      progress: record.progress,
      links: record.links,
      startedAt: record.startedAt,
      updatedAt: record.updatedAt,
      transcriptConversationId: null,
    });
  }

  return { conversations, workers, skipped };
}

function workerId(botId: string, recordId: string): string | null {
  const combined = `${botId}:${recordId}`;
  if (parse(id, combined).ok) return combined;
  const cleaned = combined.replace(/[^A-Za-z0-9._:-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  const candidate = cleaned.slice(0, 128);
  return parse(id, candidate).ok ? candidate : null;
}

function fileTime(path: string): string {
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function planMedia(
  stateDir: string,
  workspaces: ReadonlyMap<string, string>,
  sites: readonly MediaRefSite[],
  skipped: Skipped[],
): PlannedMedia[] {
  const planned: PlannedMedia[] = [];
  const byHash = new Set<string>();
  const reported = new Set<string>();
  for (const site of sites) {
    const ref = parseMediaRef(site.ref);
    if (ref === null) {
      if (isMediaRefShape(site.ref) && !reported.has(site.ref)) {
        reported.add(site.ref);
        skipped.push({ kind: "media", sourceId: oneLine(site.ref), reason: "media reference is not understood" });
      }
      continue;
    }
    const workspace = workspaces.get(site.agentId) ?? stateDir;
    const absolute = resolveMediaFile({ stateDir, workspace }, ref);
    if (absolute === null) {
      if (!reported.has(site.ref)) {
        reported.add(site.ref);
        skipped.push({ kind: "media", sourceId: oneLine(site.ref), reason: "file is missing" });
      }
      continue;
    }
    const name = mediaName(absolute);
    let hash: string;
    try {
      hash = createHash("sha256").update(readFileSync(absolute)).digest("hex");
    } catch {
      skipped.push({ kind: "media", sourceId: oneLine(site.ref), reason: "file is not readable" });
      continue;
    }
    if (byHash.has(hash)) continue;
    byHash.add(hash);
    planned.push({
      sourceId: `media:${posixRelative(stateDir, absolute)}`,
      absolute,
      hash,
      name,
      type: mediaTypeForName(name),
      conversationSource: site.conversationSource,
    });
  }
  return planned;
}

function isMediaRefShape(value: string): boolean {
  return (
    /^media:\/\/inbound\//i.test(value) ||
    value.startsWith("/api/chat/media/outgoing/") ||
    value.startsWith("/__openclaw__/assistant-media")
  );
}

function collectCredentials(stateDir: string, seen: Set<string>, skipped: Skipped[]): void {
  walk(stateDir);
  function walk(dir: string): void {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name.includes("\0")) continue;
      const absolute = join(dir, entry.name);
      if (!isInsideDirectory(stateDir, absolute)) continue;
      const rel = posixRelative(stateDir, absolute);
      if (entry.isSymbolicLink()) {
        if (isCredentialPath(rel)) noteCredential(seen, skipped, rel);
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === "credentials" || isCredentialPath(rel)) {
          noteTree(absolute, stateDir, seen, skipped);
          continue;
        }
        walk(absolute);
        continue;
      }
      if (entry.isFile() && isCredentialPath(rel)) noteCredential(seen, skipped, rel);
    }
  }
}

function noteTree(dir: string, stateDir: string, seen: Set<string>, skipped: Skipped[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
    throw error;
  }
  if (entries.length === 0) {
    noteCredential(seen, skipped, posixRelative(stateDir, dir));
    return;
  }
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    if (!isInsideDirectory(stateDir, absolute)) continue;
    const rel = posixRelative(stateDir, absolute);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      noteTree(absolute, stateDir, seen, skipped);
      continue;
    }
    noteCredential(seen, skipped, rel);
  }
}

function collectStateMedia(
  stateDir: string,
  seen: Set<string>,
  credentials: Set<string>,
  skipped: Skipped[],
  referenced: ReadonlySet<string>,
): number {
  const root = join(stateDir, "media");
  let info;
  try {
    info = lstatSync(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return 0;
    throw error;
  }
  if (info.isSymbolicLink()) {
    skipped.push({ kind: "symlink", sourceId: "media", reason: "not followed" });
    return 0;
  }
  if (!info.isDirectory()) return 0;
  let count = 0;
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relativePath = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      const sourceId = `media/${relativePath}`;
      const absolute = join(dir, entry.name);
      if (!isInsideDirectory(root, absolute)) continue;
      if (entry.isSymbolicLink()) {
        skipped.push({ kind: "symlink", sourceId, reason: "not followed" });
        continue;
      }
      if (entry.isDirectory()) {
        walk(absolute, relativePath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isCredentialPath(sourceId)) {
        noteCredential(credentials, skipped, sourceId);
        continue;
      }
      if (seen.has(absolute) || referenced.has(resolve(absolute))) continue;
      seen.add(absolute);
      count += 1;
      skipped.push({ kind: "media", sourceId, reason: "media not referenced" });
    }
  };
  walk(root, "");
  return count;
}

function noteCredential(seen: Set<string>, skipped: Skipped[], relativePath: string): void {
  if (seen.has(relativePath)) return;
  seen.add(relativePath);
  skipped.push({ kind: "credential", sourceId: relativePath, reason: "not copied" });
}

function listTree(root: string): ListedPath[] {
  const found: ListedPath[] = [];
  walk(root, "");
  return found;

  function walk(dir: string, prefix: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.length === 0 || entry.name === "." || entry.name === ".." || entry.name.includes("\0")) continue;
      const relativePath = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      if (relativePath.split("/").includes("..")) continue;
      const absolute = join(dir, entry.name);
      if (!isInsideDirectory(root, absolute)) continue;
      if (entry.isSymbolicLink()) {
        found.push({ relative: relativePath, absolute, kind: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        walk(absolute, relativePath);
        continue;
      }
      if (entry.isFile()) found.push({ relative: relativePath, absolute, kind: "file" });
    }
  }
}

function readConfig(stateDir: string): {
  readonly defaultId: string | undefined;
  readonly defaults: { readonly workspace: string | undefined; readonly model: readonly string[] };
  readonly agents: readonly ConfigAgent[];
} {
  const file = join(stateDir, "openclaw.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new Error("openclaw.json is missing", { cause: error });
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error("openclaw.json is not JSON");
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.agents)) throw new Error("openclaw.json has no agents");
  const section = parsed.agents;
  const agents: ConfigAgent[] = [];
  if (Array.isArray(section.list)) {
    for (const [index, value] of section.list.entries()) agents.push({ label: `agents.list[${String(index)}]`, value });
  }
  if (isPlainObject(section.entries)) {
    for (const [key, value] of Object.entries(section.entries)) {
      const label = `agents.entries.${oneLine(key)}`;
      if (!isPlainObject(value)) {
        agents.push({ label, value });
        continue;
      }
      agents.push({ label, value: typeof value.id === "string" ? value : { ...value, id: key } });
    }
  }
  if (!Array.isArray(section.list) && !isPlainObject(section.entries)) throw new Error("openclaw.json has no agents");
  const defaults = isPlainObject(section.defaults) ? section.defaults : {};
  const workspace = typeof defaults.workspace === "string" && defaults.workspace.length > 0 ? defaults.workspace : undefined;
  const model = "model" in defaults ? (readModel(defaults.model) ?? []) : [];
  const marked = agents.find((agent) => isPlainObject(agent.value) && agent.value.default === true)?.value;
  const markedId = isPlainObject(marked) && typeof marked.id === "string" ? marked.id : undefined;
  const defaultId = typeof section.defaultId === "string" ? section.defaultId : markedId;
  return { defaultId, defaults: { workspace, model }, agents };
}

function isCredentialPath(relativePath: string): boolean {
  const parts = relativePath.split("/");
  if (parts.includes("credentials") || parts.includes("mcp-oauth")) return true;
  const name = parts[parts.length - 1];
  return name !== undefined && CREDENTIAL_NAMES.has(name);
}

function isUnderMediaDir(relativePath: string): boolean {
  const parts = relativePath.split("/");
  if (parts.length < 2) return false;
  return parts.slice(0, -1).includes("media");
}

function pathHasSymlink(root: string, target: string): boolean {
  const base = resolve(root);
  const rel = relative(base, resolve(target));
  if (rel.length === 0) return false;
  let current = base;
  for (const part of rel.split(sep)) {
    if (part.length === 0 || part === ".") continue;
    current = join(current, part);
    let info;
    try {
      info = lstatSync(current);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
    if (info.isSymbolicLink()) return true;
  }
  return false;
}

function posixRelative(root: string, target: string): string {
  return relative(root, target).split(sep).join("/");
}

function oneLine(value: string): string {
  const cleaned = value.replace(/[\r\n]/g, " ").slice(0, 200);
  return cleaned.length > 0 ? cleaned : "unknown";
}
