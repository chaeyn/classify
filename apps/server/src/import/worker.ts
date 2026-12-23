import { id as idSchema, parse, type Worker, type WorkerLinks } from "@chaeyn/classify-protocol";

const KINDS: Readonly<Record<string, Worker["kind"]>> = {
  terminal: "terminal",
  subagent: "local-agent",
  "local-agent": "local-agent",
  "cloud-agent": "cloud-agent",
  ci: "ci",
  pr: "pr",
  cron: "other",
  other: "other",
};

const FINISHED: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const MAX_PROMPT = 8000;
const MAX_TITLE = 200;
const MAX_PROGRESS = 2000;
const MAX_ENGINE = 32;
const MAX_PATH = 1024;

interface PlannedJob {
  readonly id: string;
  readonly title: string;
  readonly kind: Worker["kind"];
  readonly status: Worker["status"];
  readonly prompt: string;
  readonly engine: string | null;
  readonly progress: string | null;
  readonly links: WorkerLinks | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly parentSessionKey: string | null;
  readonly agentId: string | null;
}

type SessionShape =
  | { readonly kind: "main" }
  | { readonly kind: "briefing" }
  | { readonly kind: "cron"; readonly jobId: string }
  | { readonly kind: "subagent"; readonly label: string }
  | { readonly kind: "team"; readonly slug: string }
  | { readonly kind: "other" };

export function plannedJob(value: unknown): PlannedJob | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (typeof value.id !== "string" || !parse(idSchema, value.id).ok) return null;
  const title = clip(oneLine(typeof value.title === "string" ? value.title : ""), MAX_TITLE);
  const kind = typeof value.kind === "string" ? KINDS[value.kind] : undefined;
  const startedAt = timestamp(value.startedAt);
  if (title === null || kind === undefined || startedAt === null) return null;
  const updatedAt = timestamp(value.updatedAt) ?? startedAt;
  const status =
    typeof value.status === "string" && FINISHED.has(value.status) ? (value.status as Worker["status"]) : "done";
  const instruction = typeof value.instruction === "string" ? clip(value.instruction, MAX_PROMPT) : null;
  return {
    id: value.id,
    title,
    kind,
    status,
    prompt: instruction ?? title,
    engine: engine(value.engine),
    progress: typeof value.progress === "string" ? clip(oneLine(value.progress), MAX_PROGRESS) : null,
    links: links(value.links),
    startedAt,
    updatedAt,
    parentSessionKey: typeof value.parentSessionKey === "string" ? oneLine(value.parentSessionKey) : null,
    agentId: typeof value.agentId === "string" ? oneLine(value.agentId) : null,
  };
}

export function sessionShape(key: string): SessionShape {
  const parts = key.split(":");
  if (parts.length < 3 || parts[0] !== "agent") return { kind: "other" };
  const rest = parts.slice(2).join(":");
  if (rest === "main") return { kind: "main" };
  if (rest === "briefing") return { kind: "briefing" };
  if (rest.startsWith("cron:")) return { kind: "cron", jobId: rest.slice("cron:".length) };
  if (rest.startsWith("subagent:")) {
    const label = rest.slice("subagent:".length);
    return { kind: "subagent", label: label.length > 0 ? label : "subagent" };
  }
  if (rest.startsWith("group-")) {
    const slug = rest.slice("group-".length);
    return { kind: "team", slug: slug.length > 0 ? slug : "team" };
  }
  return { kind: "other" };
}

export function agentOfSession(key: string): string | null {
  const parts = key.split(":");
  if (parts.length < 3 || parts[0] !== "agent") return null;
  const agent = parts[1];
  return agent !== undefined && agent.length > 0 ? agent : null;
}

export function sessionConversationId(key: string): string {
  if (key.length <= 128 && SESSION_ID.test(key)) return key;
  const cleaned = key.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 128);
  return SESSION_ID.test(cleaned) ? cleaned : `session-${cleaned}`.slice(0, 128);
}

export function teamTitle(slug: string): string {
  const words = slug.replace(/[-_]+/g, " ").trim();
  return clip(oneLine(words.length > 0 ? words : slug), MAX_TITLE) ?? "Team";
}

function engine(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > MAX_ENGINE) return null;
  return /^[a-z0-9][a-z0-9._-]*$/.test(trimmed) ? trimmed : null;
}

function links(value: unknown): WorkerLinks | null {
  if (!isRecord(value)) return null;
  const found: { url?: string; prUrl?: string; logPath?: string } = {};
  if (typeof value.url === "string" && isHttpUrl(value.url)) found.url = value.url;
  if (typeof value.prUrl === "string" && isHttpUrl(value.prUrl)) found.prUrl = value.prUrl;
  if (typeof value.logPath === "string" && value.logPath.length > 0 && value.logPath.length <= MAX_PATH) {
    found.logPath = value.logPath;
  }
  return Object.keys(found).length === 0 ? null : found;
}

function isHttpUrl(value: string): boolean {
  return value.length <= 2048 && /^https?:\/\/\S+$/.test(value);
}

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function clip(value: string, max: number): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max);
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
