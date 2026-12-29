import { STEP_PURPOSE_MAX, type WorkStepKind } from "@chaeyn/classify-protocol";
import { containsSecret, redactStoredText } from "./redact.js";

const KIND_BY_NAME: Readonly<Record<string, WorkStepKind>> = {
  shell: "shell",
  bash: "shell",
  exec: "shell",
  command: "shell",
  process: "shell",
  exec_command: "shell",
  run_terminal_command: "shell",
  edit: "edit",
  write: "edit",
  multiedit: "edit",
  notebookedit: "edit",
  apply_patch: "edit",
  search_replace: "edit",
  read: "read",
  read_file: "read",
  list_dir: "read",
  search: "search",
  search_files: "search",
  grep: "search",
  rg: "search",
  glob: "search",
  toolsearch: "search",
  history: "search",
  web_search: "web",
  web_fetch: "web",
  websearch: "web",
  webfetch: "web",
  browser: "web",
  skill: "skill",
  connector_search: "connector",
  connector_call: "connector",
  worker: "worker",
  sessions_spawn: "worker",
  task: "worker",
  agent: "worker",
  memory_search: "memory",
  memory_get: "memory",
};

const READ_NAMES: ReadonlySet<string> = new Set(["read", "read_file", "list_dir"]);
const ACP_KIND_BY_NAME: Readonly<Record<string, WorkStepKind>> = {
  execute: "shell",
  edit: "edit",
  move: "edit",
  delete: "edit",
  read: "read",
  search: "search",
  fetch: "web",
};

const PURPOSE_KEYS = ["description", "purpose", "toolSummary"] as const;
const ACP_PURPOSE_KEYS = ["toolSummary", "description", "purpose"] as const;
const MARU_PREFIXES = ["mcp__maru__", "mcp.maru.", "mcp_maru_"] as const;
const URL_ONLY = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;
const FILE_BLOB = /^[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,16}$/;
const PATH_START = /^(?:~|\/|\.\.?\/|[A-Za-z]:[\\/])/;

interface StepMetaInput {
  readonly tool: string;
  readonly arguments?: unknown;
  readonly rawInput?: unknown;
  readonly acpKind?: string | null;
  readonly purpose?: string | null;
}

interface StepMeta {
  readonly kind: WorkStepKind;
  readonly purpose?: string;
}

export function deriveStepMeta(input: StepMetaInput): StepMeta {
  const args = asRecord(input.arguments);
  const rawInput = input.rawInput === undefined ? undefined : asRecord(input.rawInput);
  const kind = stepKindOf(input.tool, args, input.acpKind);
  const purpose = purposeOf(input.purpose, rawInput, args);
  return purpose === undefined ? { kind } : { kind, purpose };
}

export function stepToolName(tool: string): string {
  let name = tool.trim();
  if (name.endsWith("?")) name = name.slice(0, -1).trim();
  const lower = name.toLowerCase();
  if (lower.startsWith("running ")) name = name.slice("running ".length).trim();
  else if (lower.startsWith("run ")) name = name.slice("run ".length).trim();
  if (name.toLowerCase().startsWith("mcp tool ")) name = name.slice("mcp tool ".length).trim();
  const normalized = name.toLowerCase();
  for (const prefix of MARU_PREFIXES) {
    if (normalized.startsWith(prefix)) return name.slice(prefix.length);
  }
  return name;
}

function stepKindOf(tool: string, args: Record<string, unknown> | undefined, acpKind: string | null | undefined): WorkStepKind {
  const name = stepToolName(tool);
  const lower = name.toLowerCase();
  if (lower === "skill") return "skill";
  if (READ_NAMES.has(lower) && isSkillPath(args)) return "skill";
  const alias = KIND_BY_NAME[lower];
  if (alias !== undefined) return alias;
  if (isScreenName(lower)) return "screen";
  if (isConnectorName(lower)) return "connector";
  if (exactName(tool, "file")) return "read";
  const acp = typeof acpKind === "string" ? acpKind.trim().toLowerCase() : "";
  const fromAcp = ACP_KIND_BY_NAME[acp];
  if (fromAcp !== undefined) return fromAcp;
  return "other";
}

function exactName(tool: string, prefix: string): boolean {
  const lower = stepToolName(tool).toLowerCase();
  return lower.startsWith(`${prefix} `);
}

function isScreenName(lower: string): boolean {
  return (
    lower === "snapshot" ||
    lower === "screenshot" ||
    lower === "screen_capture" ||
    lower.endsWith("_screenshot") ||
    lower.endsWith("_snapshot")
  );
}

function isConnectorName(lower: string): boolean {
  return lower.startsWith("mcp__") || lower.startsWith("mcp_") || lower.startsWith("mcp.");
}

function isSkillPath(args: Record<string, unknown> | undefined): boolean {
  if (args === undefined) return false;
  for (const key of ["path", "file_path", "filePath"] as const) {
    const value = args[key];
    if (typeof value === "string" && value.trim().startsWith("skill:")) return true;
  }
  return false;
}

function purposeOf(
  explicit: string | null | undefined,
  rawInput: Record<string, unknown> | undefined,
  args: Record<string, unknown> | undefined,
): string | undefined {
  const seen = new Set<string>();
  const attempt = (value: unknown): string | undefined => {
    if (typeof value !== "string" || seen.has(value)) return undefined;
    seen.add(value);
    return sanitizePurpose(value);
  };
  const fromExplicit = attempt(explicit);
  if (fromExplicit !== undefined) return fromExplicit;
  if (rawInput !== undefined) {
    for (const key of ACP_PURPOSE_KEYS) {
      const found = attempt(rawInput[key]);
      if (found !== undefined) return found;
    }
  }
  if (args !== undefined) {
    for (const key of PURPOSE_KEYS) {
      const found = attempt(args[key]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function sanitizePurpose(raw: string): string | undefined {
  let value = collapse(raw);
  if (value.length === 0 || unusablePurpose(value)) return undefined;
  value = collapse(redactStoredText(value));
  if (value.length === 0 || value === "[redacted]" || containsSecret(value) || unusablePurpose(value)) return undefined;
  const clipped = value.length <= STEP_PURPOSE_MAX ? value : value.slice(0, STEP_PURPOSE_MAX).trimEnd();
  return clipped.length > 0 ? clipped : undefined;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function unusablePurpose(value: string): boolean {
  if (value.startsWith("{") || value.startsWith("[")) return true;
  if (URL_ONLY.test(value)) return true;
  return pathBlob(value);
}

function pathBlob(value: string): boolean {
  if (/\s/.test(value)) return false;
  if (PATH_START.test(value)) return true;
  if (value.includes("/") || value.includes("\\")) return true;
  return FILE_BLOB.test(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{")) return undefined;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
