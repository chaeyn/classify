import type { DatabaseSync } from "node:sqlite";
import type { Schedule, SignalProject } from "@chaeyn/maru-protocol";
import type { AgentPlan, AgentRecord } from "../import/agents/registry.js";
import { slugify } from "../import/agents/skills.js";
import { text } from "../db/rows.js";

const TASK_KINDS = ["bugfix", "ui", "docs", "deploy", "research"] as const;
type TaskKind = (typeof TASK_KINDS)[number];

const KEYWORDS: Readonly<Record<TaskKind, readonly string[]>> = {
  bugfix: ["fix", "bug", "broken", "failing", "error", "crash", "regression", "debug", "버그", "오류", "수정"],
  ui: ["ui", "css", "layout", "design", "style", "component", "screen", "button", "화면", "디자인"],
  docs: ["doc", "docs", "readme", "spec", "문서"],
  deploy: ["deploy", "release", "publish", "ci", "docker", "배포", "릴리스"],
  research: ["research", "compare", "investigate", "analyze", "조사", "비교", "분석"],
};

const ASCII_KEYWORD = /^[a-z0-9]+$/;

export interface SignalAttach {
  readonly sessions: readonly string[];
  readonly memory: readonly string[];
  readonly routines: readonly string[];
}

export interface StoredSignalProject extends SignalProject {
  readonly attach: SignalAttach;
}

export interface SignalPackPayload {
  readonly source: string;
  readonly device: string;
  readonly skills: readonly string[];
  readonly projects: readonly StoredSignalProject[];
}

export interface SignalPackRow {
  readonly source: string;
  readonly device: string;
  readonly importedAt: string;
  readonly projects: readonly SignalProject[];
}

interface ProjectSeed {
  readonly key: string;
  readonly name: string;
  readonly sessions: readonly { readonly sourceId: string; readonly title: string; readonly prompt: string; readonly startedAt: string; readonly tools: readonly string[] }[];
  readonly botId?: string;
  readonly agentFiles: readonly string[];
  readonly memoryFiles: readonly string[];
  readonly memoryPaths: readonly string[];
  readonly routines: readonly { readonly id: string; readonly schedule: Schedule }[];
  readonly taskKinds?: Record<TaskKind, number>;
  readonly skills?: readonly string[];
}

export function deriveImportSignal(
  db: DatabaseSync,
  plan: AgentPlan,
  source: string,
  device: string,
  botId: string | null,
): SignalPackPayload | null {
  const skills = skillNames(plan);
  const seeds = source === "grok-bot" ? grokSeeds(db, plan, skills) : sessionSeeds(plan, source, botId);
  if (seeds.length === 0 && skills.length === 0) return null;
  const projects = seeds.map((seed) => projectFrom(seed));
  return { source, device, skills, projects };
}

export function writeImportSignal(
  db: DatabaseSync,
  input: {
    readonly source: string;
    readonly device: string;
    readonly now: string;
    readonly plan: AgentPlan;
    readonly botId: string | null;
  },
): boolean {
  const payload = deriveImportSignal(db, input.plan, input.source, input.device, input.botId);
  if (payload === null) return false;
  db.prepare(
    `INSERT INTO import_signals (source, device, created_at, payload)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (source, device) DO UPDATE SET created_at = excluded.created_at, payload = excluded.payload`,
  ).run(input.source, input.device, input.now, JSON.stringify(payload));
  return true;
}

export function listSignalPacks(db: DatabaseSync): SignalPackRow[] {
  return db
    .prepare("SELECT source, device, created_at, payload FROM import_signals ORDER BY source, device")
    .all()
    .map((row) => {
      const payload = parsePayload(text(row, "payload"));
      return {
        source: text(row, "source"),
        device: text(row, "device"),
        importedAt: text(row, "created_at"),
        projects: payload.projects.map(publicProject),
      };
    });
}

export function readSignalPayloads(
  db: DatabaseSync,
  refs: readonly { readonly source: string; readonly device: string }[],
): SignalPackPayload[] {
  const found: SignalPackPayload[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.source}\u0000${ref.device}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = db
      .prepare("SELECT payload FROM import_signals WHERE source = ? AND device = ?")
      .get(ref.source, ref.device);
    if (row === undefined) continue;
    found.push(parsePayload(text(row, "payload")));
  }
  return found;
}

export function allSignalPayloads(db: DatabaseSync): SignalPackPayload[] {
  return db
    .prepare("SELECT payload FROM import_signals ORDER BY source, device")
    .all()
    .map((row) => parsePayload(text(row, "payload")));
}

export function forgetSignalPacks(
  db: DatabaseSync,
  filter: { readonly source?: string; readonly device?: string },
): number {
  if (filter.source !== undefined && filter.device !== undefined) {
    const result = db.prepare("DELETE FROM import_signals WHERE source = ? AND device = ?").run(filter.source, filter.device);
    return Number(result.changes);
  }
  if (filter.source !== undefined) {
    const result = db.prepare("DELETE FROM import_signals WHERE source = ?").run(filter.source);
    return Number(result.changes);
  }
  if (filter.device !== undefined) {
    const result = db.prepare("DELETE FROM import_signals WHERE device = ?").run(filter.device);
    return Number(result.changes);
  }
  const result = db.prepare("DELETE FROM import_signals").run();
  return Number(result.changes);
}

function parsePayload(raw: string): SignalPackPayload {
  const parsed = JSON.parse(raw) as SignalPackPayload;
  return {
    source: parsed.source,
    device: parsed.device,
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    projects: Array.isArray(parsed.projects) ? parsed.projects : [],
  };
}

function publicProject(project: StoredSignalProject): SignalProject {
  return {
    key: project.key,
    name: project.name,
    sessions: project.sessions,
    firstAt: project.firstAt,
    lastAt: project.lastAt,
    activeWeeks: project.activeWeeks,
    taskKinds: project.taskKinds,
    tools: project.tools,
    files: project.files,
    schedule: project.schedule,
  };
}

function sessionSeeds(
  plan: AgentPlan,
  source: string,
  botId: string | null,
): ProjectSeed[] {
  const sessions = plan.sessions ?? [];
  const folders = [...new Set(sessions.map((session) => session.folder).filter((folder): folder is string => folder !== null))];
  const names = assignProjectSlugs(folders);
  const byFolder = new Map<string, (typeof sessions)[number][]>();
  for (const session of sessions) {
    if (session.folder === null) continue;
    const list = byFolder.get(session.folder) ?? [];
    list.push(session);
    byFolder.set(session.folder, list);
  }
  const seeds: ProjectSeed[] = [];
  for (const folder of [...byFolder.keys()].sort((left, right) => left.localeCompare(right))) {
    const slug = names.get(folder);
    if (slug === undefined) continue;
    const projectSessions = (byFolder.get(folder) ?? []).slice().sort((left, right) => left.sourceId.localeCompare(right.sourceId));
    const memory = memoryForSlug(plan, source, botId, slug);
    seeds.push({
      key: `${source}:${slug}`,
      name: slug,
      sessions: projectSessions.map((session) => ({
        sourceId: session.sourceId,
        title: session.title,
        prompt: session.prompt,
        startedAt: session.startedAt,
        tools: toolsOf(session.rows),
      })),
      agentFiles: agentFiles(plan, source),
      memoryFiles: memory.names,
      memoryPaths: memory.paths,
      routines: [],
    });
  }
  return seeds;
}

function grokSeeds(db: DatabaseSync, plan: AgentPlan, skills: readonly string[]): ProjectSeed[] {
  const ids = new Set<string>();
  for (const record of plan.records) {
    if (record.kind === "bot") ids.add(record.rowId);
  }
  for (const bot of plan.botWrites ?? []) ids.add(bot.id);
  const bots = [...ids]
    .map((id) => botIdentity(db, plan, id))
    .filter((bot): bot is { id: string; name: string; role: string } => bot !== null)
    .sort((left, right) => left.id.localeCompare(right.id));
  const names = assignProjectSlugs(bots.map((bot) => bot.id), bots.map((bot) => slugify(bot.name)));
  return bots.map((bot) => {
    const slug = names.get(bot.id) ?? slugify(bot.name);
    const memory = memoryForBot(plan, bot.id);
    const routines = routineRecords(db, plan, bot.id);
    const taskText = `${bot.name}\n${bot.role}`;
    return {
      key: `grok-bot:${slug}`,
      name: slug,
      sessions: [],
      botId: bot.id,
      agentFiles: [],
      memoryFiles: memory.names,
      memoryPaths: memory.paths,
      routines,
      taskKinds: taskKindsOf(taskText),
      skills,
    };
  });
}

function botIdentity(
  db: DatabaseSync,
  plan: AgentPlan,
  id: string,
): { readonly id: string; readonly name: string; readonly role: string } | null {
  const row = db.prepare("SELECT name, appearance FROM bots WHERE id = ?").get(id);
  const planned = (plan.botWrites ?? []).find((bot) => bot.id === id);
  if (row === undefined && planned === undefined) return null;
  const name = row === undefined ? (planned?.name ?? id) : text(row, "name");
  let role = planned?.role ?? "";
  if (row !== undefined) {
    try {
      const appearance = JSON.parse(text(row, "appearance")) as { role?: unknown };
      if (typeof appearance.role === "string") role = appearance.role;
    } catch {
      role = planned?.role ?? "";
    }
  }
  return { id, name, role };
}

function projectFrom(seed: ProjectSeed & { taskKinds?: Record<TaskKind, number>; skills?: readonly string[] }): StoredSignalProject {
  const sessions = seed.sessions;
  const times = sessions.map((session) => session.startedAt).filter((value) => value.length > 0).sort();
  const taskKinds = seed.taskKinds ?? sessionTaskKinds(sessions);
  const toolCounts = new Map<string, number>();
  for (const session of sessions) {
    for (const tool of new Set(session.tools)) toolCounts.set(tool, (toolCounts.get(tool) ?? 0) + 1);
  }
  const tools = [...toolCounts.entries()]
    .map(([name, count]) => ({ name, sessions: count }))
    .sort((left, right) => right.sessions - left.sessions || left.name.localeCompare(right.name))
    .slice(0, 12);
  const schedule = seed.routines[0]?.schedule ?? null;
  return {
    key: seed.key,
    name: seed.name,
    sessions: sessions.length,
    firstAt: times[0] ?? null,
    lastAt: times.at(-1) ?? null,
    activeWeeks: activeWeeks(times),
    taskKinds,
    tools,
    files: {
      agentFiles: seed.agentFiles,
      memoryFiles: seed.memoryFiles.length,
      skills: [...(seed.skills ?? [])],
    },
    schedule,
    attach: {
      sessions: sessions.map((session) => session.sourceId),
      memory: seed.memoryPaths,
      routines: seed.routines.map((routine) => routine.id),
    },
  };
}

function sessionTaskKinds(
  sessions: readonly { readonly title: string; readonly prompt: string }[],
): Record<TaskKind, number> {
  const total: Record<TaskKind, number> = { bugfix: 0, ui: 0, docs: 0, deploy: 0, research: 0 };
  for (const session of sessions) {
    const counts = taskKindsOf(`${session.title}\n${firstLine(session.prompt)}`);
    for (const kind of TASK_KINDS) total[kind] += counts[kind];
  }
  return total;
}

function taskKindsOf(body: string): Record<TaskKind, number> {
  const text = body.toLowerCase();
  const counts: Record<TaskKind, number> = { bugfix: 0, ui: 0, docs: 0, deploy: 0, research: 0 };
  for (const kind of TASK_KINDS) {
    if (KEYWORDS[kind].some((keyword) => matches(text, keyword))) counts[kind] = 1;
  }
  return counts;
}

function matches(text: string, keyword: string): boolean {
  if (ASCII_KEYWORD.test(keyword)) {
    return new RegExp(`\\b${keyword}`, "u").test(text);
  }
  return text.includes(keyword);
}

function firstLine(value: string): string {
  const index = value.search(/[\r\n]/u);
  return index < 0 ? value : value.slice(0, index);
}

function activeWeeks(times: readonly string[]): number {
  const weeks = new Set<string>();
  for (const value of times) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) continue;
    const day = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - day);
    weeks.add(date.toISOString().slice(0, 10));
  }
  return weeks.size;
}

function toolsOf(rows: readonly { readonly row: { readonly kind: string; readonly tool?: string } }[]): string[] {
  const names = new Set<string>();
  for (const row of rows) {
    if (row.row.kind !== "step" || typeof row.row.tool !== "string") continue;
    const tool = row.row.tool.trim();
    if (tool.length === 0) continue;
    const mcp = /^mcp__(.+?)__.+$/u.exec(tool);
    names.add(mcp?.[1] === undefined ? tool : `mcp:${mcp[1]}`);
  }
  return [...names].sort();
}

function skillNames(plan: AgentPlan): string[] {
  const names = new Set<string>();
  for (const record of plan.records) {
    if (record.kind !== "file") continue;
    const match = /^skills\/([^/]+)\/SKILL\.md$/u.exec(record.rowId);
    if (match?.[1] !== undefined) names.add(match[1]);
  }
  for (const write of plan.skillWrites ?? []) names.add(write.name);
  return [...names].sort();
}

function agentFiles(plan: AgentPlan, source: string): string[] {
  const names = new Set<string>();
  for (const record of plan.records) {
    if (record.kind !== "file") continue;
    if (record.sourceId.endsWith(":CLAUDE.md") && source === "claude-code") names.add("CLAUDE.md");
    if (record.sourceId.endsWith(":AGENTS.md") && source === "codex") names.add("AGENTS.md");
  }
  return [...names].sort();
}

function memoryForSlug(
  plan: AgentPlan,
  source: string,
  botId: string | null,
  slug: string,
): { readonly names: string[]; readonly paths: string[] } {
  if (botId === null) return { names: [], paths: [] };
  const prefix = `bots/${botId}/memory/imported/${source}/`;
  const names: string[] = [];
  const paths: string[] = [];
  for (const record of fileRecords(plan)) {
    if (!record.rowId.startsWith(prefix)) continue;
    const relative = record.rowId.slice(`bots/${botId}/`.length);
    if (source === "claude-code") {
      const rest = record.rowId.slice(prefix.length);
      const first = rest.split("/")[0];
      if (first !== slug) continue;
      names.push(rest);
      paths.push(relative);
      continue;
    }
    if (source === "codex") {
      names.push(relative);
    }
  }
  return { names: names.sort(), paths: paths.sort() };
}

function memoryForBot(
  plan: AgentPlan,
  botId: string,
): { readonly names: string[]; readonly paths: string[] } {
  const prefix = `bots/${botId}/memory/`;
  const names: string[] = [];
  const paths: string[] = [];
  for (const record of fileRecords(plan)) {
    if (!record.rowId.startsWith(prefix)) continue;
    const relative = record.rowId.slice(`bots/${botId}/`.length);
    if (relative === "memory/SOUL.md" || relative.endsWith("/SOUL.md")) continue;
    names.push(relative);
    paths.push(relative);
  }
  return { names: names.sort(), paths: paths.sort() };
}

function fileRecords(plan: AgentPlan): AgentRecord[] {
  return plan.records.filter((record) => record.kind === "file");
}

function routineRecords(
  db: DatabaseSync,
  plan: AgentPlan,
  botId: string,
): { readonly id: string; readonly schedule: Schedule }[] {
  const found: { id: string; schedule: Schedule }[] = [];
  for (const record of plan.records) {
    if (record.kind !== "routine") continue;
    const row = db.prepare("SELECT bot_id, schedule FROM routines WHERE id = ?").get(record.rowId);
    if (row === undefined || text(row, "bot_id") !== botId) continue;
    try {
      found.push({ id: record.rowId, schedule: JSON.parse(text(row, "schedule")) as Schedule });
    } catch {
      continue;
    }
  }
  return found.sort((left, right) => left.id.localeCompare(right.id));
}

function assignProjectSlugs(folders: readonly string[], bases?: readonly string[]): Map<string, string> {
  const baseFor = new Map<string, string>();
  folders.forEach((folder, index) => {
    const base = bases?.[index] ?? (slugify(lastSegment(folder)) || "project");
    baseFor.set(folder, base.length > 0 ? base : "project");
  });
  const groups = new Map<string, string[]>();
  for (const folder of folders) {
    const base = baseFor.get(folder) ?? "project";
    const list = groups.get(base) ?? [];
    list.push(folder);
    groups.set(base, list);
  }
  const preferred = new Map<string, string>();
  for (const [base, list] of groups) {
    const ordered = list.slice().sort((left, right) => left.localeCompare(right));
    ordered.forEach((folder, index) => {
      preferred.set(folder, index === 0 ? base : `${base}-${String(index + 1)}`);
    });
  }
  const taken = new Set<string>();
  const assigned = new Map<string, string>();
  const ordered = folders.slice().sort((left, right) => left.localeCompare(right));
  for (const folder of ordered) {
    const base = baseFor.get(folder) ?? "project";
    let name = preferred.get(folder) ?? base;
    if (taken.has(name)) {
      let suffix = 2;
      while (taken.has(`${base}-${String(suffix)}`)) suffix += 1;
      name = `${base}-${String(suffix)}`;
    }
    taken.add(name);
    assigned.set(folder, name);
  }
  return assigned;
}

function lastSegment(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/\/+$/u, "");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? normalized : normalized.slice(index + 1);
}