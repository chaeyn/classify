import type { DatabaseSync } from "node:sqlite";
import type {
  Bot,
  DesignAnswers,
  DesignOrigin,
  DesignProposal,
  SignalProject,
} from "@chaeyn/classify-protocol";
import { readBot } from "../bots/bots.js";
import { readSoulSnapshot } from "../bots/soul.js";
import { BOT_TEMPLATES } from "../bots/templates.js";
import { slugify } from "../import/agents/skills.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { listSkills } from "../skills/skills.js";
import { containsSecret, redactStoredText } from "../tools/redact.js";
import { matchedTaskKinds, TASK_KINDS, type SignalPackPayload, type TaskKind } from "./signals.js";

const KIND_ARCHETYPE: Readonly<Record<TaskKind, string>> = {
  bugfix: "coder",
  ui: "coder",
  docs: "writer",
  deploy: "coder",
  research: "researcher",
};

const KIND_LABEL: Readonly<Record<TaskKind, string>> = {
  bugfix: "bug fixes",
  ui: "UI work",
  docs: "docs",
  deploy: "deploys",
  research: "research",
};

const ALIASES: Readonly<Record<string, readonly string[]>> = {
  assistant: ["assistant", "general help", "general"],
  coder: ["coder", "coding", "code", "programmer"],
  researcher: ["researcher", "research", "researching"],
  briefer: ["briefer", "briefing", "briefings", "brief"],
  writer: ["writer", "writing", "write", "docs", "documentation"],
};

const STOP_WORDS = new Set(
  (
    "a an the and or but if then else of to in on at by for with from as is are was were be been being " +
    "it its this that these those i you he she we they me him her us them my your his our their not no do " +
    "does did can could should would will shall may might must have has had about into over under"
  ).split(" "),
);

const REACH_LINES: Readonly<Record<string, string>> = {
  maru: "Reach me in Classify.",
  notification: "Reach me with a notification.",
  drafts: "Leave drafts only; do not send.",
};

interface ProposalContext {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly bots: readonly Bot[];
  readonly designerId: string | null;
  readonly catalog: ReadonlySet<string>;
}

interface ProposalInput {
  readonly origin: DesignOrigin;
  readonly packs: readonly SignalPackPayload[];
  readonly answers: DesignAnswers | undefined;
  readonly context: ProposalContext;
}

export function buildDesignProposals(input: ProposalInput): DesignProposal[] {
  const never = sanitizeNever(input.answers?.never);
  const reach = reachLines(input.answers);
  const fromAnswers = answerProposals(input.answers, never, reach, input.context);
  const fromPacks = packProposals(input.packs, input.answers, never, reach, input.context);
  const proposals = [...fromAnswers, ...fromPacks].slice(0, 3);
  return applyDuplicates(proposals, input.context);
}

export function connectorCatalogIds(): ReadonlySet<string> {
  const root = shippedCatalogRoot();
  if (root === null) return new Set();
  try {
    return new Set(loadCatalog(root).map((entry) => entry.id));
  } catch {
    return new Set();
  }
}

function existingSkillNames(dataDir: string): ReadonlySet<string> {
  try {
    return new Set(listSkills(dataDir).map((skill) => skill.name));
  } catch {
    return new Set();
  }
}

export function scopeTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter((token) => token.length > 1 && !STOP_WORDS.has(token)),
  );
}

export function scopeOverlap(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

function answerProposals(
  answers: DesignAnswers | undefined,
  never: string | null,
  reach: readonly string[],
  context: ProposalContext,
): DesignProposal[] {
  const help = answers?.help?.trim() ?? "";
  if (help.length === 0) return [];
  const matched = matchedTemplates(help);
  const ids = matched.length === 0 ? ["assistant"] : matched.slice(0, 3);
  return ids.map((id) => {
    const template = templateById(id);
    const name = uniqueName(template.name, context.bots);
    return {
      id: `answer-${id}`,
      kind: "new",
      state: "proposed",
      name,
      template: id,
      job: template.description,
      notDo: never === null ? [] : [never],
      teamNames: [],
      projectKeys: [],
      reasons: answerReasons(help, template.name),
      skills: [],
      connectors: pickedConnectors(answers, context),
      routine: null,
      ...(reach.length === 0 ? {} : { howIWork: [...reach] }),
    };
  });
}

function packProposals(
  packs: readonly SignalPackPayload[],
  answers: DesignAnswers | undefined,
  never: string | null,
  reach: readonly string[],
  context: ProposalContext,
): DesignProposal[] {
  const projects = new Map<string, SignalProject>();
  for (const pack of packs) {
    for (const project of pack.projects) {
      if (project.sessions < 3 || projects.has(project.key)) continue;
      projects.set(project.key, project);
    }
  }
  const chosen = [...projects.values()]
    .sort((left, right) => right.sessions - left.sessions || left.key.localeCompare(right.key))
    .slice(0, 3);
  const skills = existingSkillNames(context.dataDir);
  return chosen.map((project) => {
    const kind = dominantKind(project.taskKinds);
    const templateId = project.schedule !== null ? "briefer" : kind === null ? "assistant" : KIND_ARCHETYPE[kind];
    const template = templateById(templateId);
    const connectors = new Set(pickedConnectors(answers, context));
    for (const tool of project.tools) {
      if (!tool.name.startsWith("mcp:")) continue;
      const id = tool.name.slice("mcp:".length);
      if (context.catalog.has(id)) connectors.add(id);
    }
    const name = uniqueName(`${project.name} ${template.name}`, context.bots);
    return {
      id: `pack-${project.key}`,
      kind: "new",
      state: "proposed",
      name,
      template: templateId,
      job:
        project.schedule !== null
          ? `A scheduled briefing from ${project.name}.`
          : `${kind === null ? "General help" : capitalize(KIND_LABEL[kind])} in ${project.name}.`,
      notDo: never === null ? [] : [never],
      teamNames: [],
      projectKeys: [project.key],
      reasons: packReasons(project, kind),
      skills: project.files.skills.filter((skill) => skills.has(skill)),
      connectors: [...connectors].sort(),
      routine:
        project.schedule === null
          ? null
          : { name: `${project.name} ${template.name}`, schedule: project.schedule },
      ...(reach.length === 0 ? {} : { howIWork: [...reach] }),
    };
  });
}

function applyDuplicates(proposals: readonly DesignProposal[], context: ProposalContext): DesignProposal[] {
  const attachments = new Map(
    context.db
      .prepare("SELECT project_key, bot_id FROM designer_attachments")
      .all()
      .map((row) => [String(row.project_key), String(row.bot_id)] as const),
  );
  return proposals.map((proposal) => {
    if (proposal.kind !== "new") return proposal;
    const attached = proposal.projectKeys
      .map((key) => attachments.get(key))
      .find((botId): botId is string => botId !== undefined);
    const attachedBot = attached === undefined ? null : readBot(context.db, attached);
    if (attachedBot !== null) return toExisting(proposal, attachedBot, context);
    const template = templateById(proposal.template);
    const wanted = scopeTokens(template.soul.inScope.join(" "));
    let best: { bot: Bot; score: number } | null = null;
    for (const bot of context.bots) {
      if (bot.id === context.designerId || bot.builtIn !== undefined) continue;
      const soul = readSoulSnapshot(context.dataDir, bot.id);
      const score = scopeOverlap(wanted, scopeTokens(`${soul.role}\n${soul["in-scope"]}`));
      if (score < 0.5) continue;
      if (best === null || score > best.score || (score === best.score && bot.id.localeCompare(best.bot.id) < 0)) {
        best = { bot, score };
      }
    }
    if (best !== null) return toExisting(proposal, best.bot, context);
    return { ...proposal, name: uniqueName(proposal.name, context.bots) };
  });
}

function toExisting(proposal: DesignProposal, bot: Bot, context: ProposalContext): DesignProposal {
  return {
    ...proposal,
    kind: "existing",
    existingBotId: bot.id,
    name: bot.name,
    job: `Add this work to ${bot.name}.`,
    teamNames: teamNames(context.db, bot.id),
  };
}

function teamNames(db: DatabaseSync, botId: string): string[] {
  return db
    .prepare(
      `SELECT conversations.id AS id, conversations.title AS title
       FROM team_members JOIN conversations ON conversations.id = team_members.conversation_id
       WHERE team_members.bot_id = ? AND conversations.kind = 'team'
       ORDER BY conversations.created_at, conversations.id`,
    )
    .all(botId)
    .map((row) => {
      const title = String(row.title ?? "").trim();
      return title.length > 0 ? title : String(row.id);
    });
}

function matchedTemplates(help: string): string[] {
  const text = help.toLowerCase();
  const matched = new Set<string>();
  for (const [id, aliases] of Object.entries(ALIASES)) {
    if (aliases.some((alias) => text.includes(alias))) matched.add(id);
  }
  for (const kind of matchedTaskKinds(help)) matched.add(KIND_ARCHETYPE[kind]);
  return BOT_TEMPLATES.map((template) => template.id).filter((id) => matched.has(id));
}

function pickedConnectors(answers: DesignAnswers | undefined, context: ProposalContext): string[] {
  const apps = answers?.apps ?? [];
  return [...new Set(apps.filter((id) => context.catalog.has(id)))].sort();
}

function answerReasons(help: string, templateName: string): string[] {
  const clipped = help.length <= 80 ? help : `${help.slice(0, 77)}...`;
  return [`Your answer: "${clipped}"`, `Matched ${templateName} from your answers.`, "No existing bot covers this scope."];
}

function packReasons(project: SignalProject, kind: TaskKind | null): string[] {
  const sessions = `${project.name} · ${String(project.sessions)} session${project.sessions === 1 ? "" : "s"}`;
  const task = `${project.name} · ${kind === null ? "no task keywords" : `mostly ${KIND_LABEL[kind]}`}`;
  const tool = project.tools[0];
  const file = project.files.agentFiles[0];
  const skill = project.files.skills[0];
  const detail =
    tool !== undefined
      ? `${tool.name} in ${String(tool.sessions)} session${tool.sessions === 1 ? "" : "s"}`
      : file !== undefined
        ? `has ${file}`
        : project.files.memoryFiles > 0
          ? `${String(project.files.memoryFiles)} memory file${project.files.memoryFiles === 1 ? "" : "s"}`
          : skill !== undefined
            ? `skill ${skill}`
            : "no tools recorded";
  return [sessions, task, `${project.name} · ${detail}`];
}

function dominantKind(counts: Readonly<Record<TaskKind, number>>): TaskKind | null {
  let best: TaskKind | null = null;
  for (const kind of TASK_KINDS) {
    if (counts[kind] <= 0) continue;
    if (best === null || counts[kind] > counts[best]) best = kind;
  }
  return best;
}

export function sanitizeNever(value: string | undefined): string | null {
  const raw = value?.trim() ?? "";
  if (raw.length === 0 || containsSecret(raw)) return null;
  const clipped = raw.length <= 300 ? raw : raw.slice(0, 300);
  const redacted = redactStoredText(clipped).trim();
  return redacted.length === 0 ? null : redacted;
}

function reachLines(answers: DesignAnswers | undefined): string[] {
  const reach = answers?.reach;
  if (reach === undefined) return [];
  const line = REACH_LINES[reach];
  return line === undefined ? [] : [line];
}

function templateById(id: string): (typeof BOT_TEMPLATES)[number] {
  const found = BOT_TEMPLATES.find((template) => template.id === id);
  if (found === undefined) throw new Error(`unknown template ${id}`);
  return found;
}

export function uniqueName(name: string, bots: readonly Bot[]): string {
  const taken = new Set<string>();
  for (const bot of bots) {
    taken.add(bot.name.toLowerCase());
    taken.add(bot.id.toLowerCase());
  }
  const free = (candidate: string): boolean =>
    !taken.has(candidate.toLowerCase()) && !taken.has(slugify(candidate));
  if (free(name)) return name;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${name} ${String(suffix)}`;
    if (free(candidate)) return candidate;
  }
}

function capitalize(value: string): string {
  return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`;
}