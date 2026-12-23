import {
  MAX_WORKER_INSTRUCTION_CHARS,
  MAX_WORKER_OUTPUT_CHARS,
  MAX_WORKER_TRANSCRIPT_TURNS,
  MAX_WORKER_TURN_CHARS,
  WORKER_CAPABILITIES,
  WORKER_KINDS,
  WORKER_RECORD_VERSION,
  WORKER_STATUSES,
  type WorkerAttach,
  type WorkerCapability,
  type WorkerControlChannel,
  type WorkerKind,
  type WorkerLinks,
  type WorkerRecord,
  type WorkerStatus,
  type WorkerTurn,
  type WorkerWhere,
} from "./schema.js";

export type WorkerValidationError = {
  readonly path: string;
  readonly message: string;
};

export type WorkerParseResult =
  | { readonly ok: true; readonly record: WorkerRecord }
  | { readonly ok: false; readonly errors: readonly WorkerValidationError[] };

export type JobValidationError = WorkerValidationError;
export type JobParseResult = WorkerParseResult;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function push(errors: WorkerValidationError[], path: string, message: string): void {
  errors.push({ path, message });
}

function parseKind(value: unknown, errors: WorkerValidationError[]): WorkerKind | null {
  if (typeof value !== "string" || !(WORKER_KINDS as readonly string[]).includes(value)) {
    push(errors, "kind", `must be one of ${WORKER_KINDS.join(", ")}`);
    return null;
  }
  return value as WorkerKind;
}

function parseStatus(value: unknown, errors: WorkerValidationError[]): WorkerStatus | null {
  if (typeof value !== "string" || !(WORKER_STATUSES as readonly string[]).includes(value)) {
    push(errors, "status", `must be one of ${WORKER_STATUSES.join(", ")}`);
    return null;
  }
  return value as WorkerStatus;
}

function parseWhere(value: unknown, errors: WorkerValidationError[]): WorkerWhere | null {
  if (!isRecord(value)) {
    push(errors, "where", "must be an object");
    return null;
  }
  const kind = asString(value.kind);
  if (kind !== "gateway" && kind !== "node" && kind !== "cloud" && kind !== "unknown") {
    push(errors, "where.kind", "must be gateway, node, cloud, or unknown");
    return null;
  }
  const label = asString(value.label)?.trim() ?? "";
  if (label === "" || label.length > 200) {
    push(errors, "where.label", "must be a non-empty string up to 200 characters");
    return null;
  }
  return { kind, label };
}

function parseLinks(value: unknown, errors: WorkerValidationError[]): WorkerLinks | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    push(errors, "links", "must be an object");
    return undefined;
  }
  const links: {
    url?: string;
    prUrl?: string;
    logPath?: string;
  } = {};
  for (const key of ["url", "prUrl", "logPath"] as const) {
    if (value[key] === undefined) continue;
    const text = asString(value[key])?.trim() ?? "";
    if (text === "" || text.length > 2000) {
      push(errors, `links.${key}`, "must be a non-empty string up to 2000 characters");
      continue;
    }
    if ((key === "url" || key === "prUrl") && !/^https?:\/\//i.test(text)) {
      push(errors, `links.${key}`, "must be an http(s) URL");
      continue;
    }
    links[key] = text;
  }
  return Object.keys(links).length > 0 ? links : undefined;
}
export function looksLikeSecret(text: string): boolean {
  if (/Bearer\s+[A-Za-z0-9._-]+/i.test(text)) return true;
  if (/ghp_[A-Za-z0-9]{20,}/.test(text)) return true;
  if (/github_pat_[A-Za-z0-9_]{20,}/.test(text)) return true;
  if (/xox[baprs]-[A-Za-z0-9-]{10,}/i.test(text)) return true;
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)) return true;
  if (/(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+/i.test(text)) return true;
  return false;
}

function rejectSecrets(path: string, text: string | undefined, errors: WorkerValidationError[]): void {
  if (text && looksLikeSecret(text)) {
    push(errors, path, "must not contain secrets or credentials");
  }
}

function parseFreeText(
  value: unknown,
  path: string,
  max: number,
  errors: WorkerValidationError[],
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) {
    push(errors, path, `must be a string up to ${String(max)} characters`);
    return undefined;
  }
  const text = value.trim();
  return text === "" || looksLikeSecret(text) ? undefined : text;
}

const ENGINE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/;
const TMUX_TARGET_RE = /^[A-Za-z0-9._-]{1,128}:[A-Za-z0-9._-]{1,128}$/;

const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

function turnError(entry: unknown): string | null {
  const kind = isRecord(entry) ? entry.kind : undefined;
  if (!isRecord(entry)) return "must be an object";
  if (kind === "user" || kind === "assistant") {
    const text = asString(entry.text)?.trim() ?? "";
    return text === "" || text.length > MAX_WORKER_TURN_CHARS
      ? `text must be 1-${String(MAX_WORKER_TURN_CHARS)} characters`
      : null;
  }
  if (kind !== "tool") return "kind must be user, assistant, or tool";
  const title = asString(entry.title)?.trim() ?? "";
  if (!TOOL_NAME_RE.test(asString(entry.tool) ?? "") || title === "" || title.length > 500) {
    return "a tool turn needs a tool name and a title up to 500 characters";
  }
  const status: unknown = entry.status;
  return status === undefined || status === "done" || status === "error"
    ? null
    : "status must be done or error";
}

function toTurn(entry: Record<string, unknown>): WorkerTurn | null {
  if (entry.kind === "user" || entry.kind === "assistant") {
    const text = asString(entry.text)?.trim() ?? "";
    return looksLikeSecret(text) ? null : { kind: entry.kind, text };
  }
  const title = asString(entry.title)?.trim() ?? "";
  const status = entry.status === "done" || entry.status === "error" ? entry.status : undefined;
  return looksLikeSecret(title)
    ? null
    : { kind: "tool", tool: asString(entry.tool) ?? "", title, ...(status ? { status } : {}) };
}

function parseTranscript(value: unknown, errors: WorkerValidationError[]): WorkerTurn[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_WORKER_TRANSCRIPT_TURNS) {
    push(errors, "transcript", `must be an array of up to ${String(MAX_WORKER_TRANSCRIPT_TURNS)} turns`);
    return undefined;
  }
  const entries = value as unknown[];
  const invalid = entries.findIndex((entry) => turnError(entry) !== null);
  if (invalid >= 0) {
    push(errors, `transcript[${String(invalid)}]`, turnError(entries[invalid]) ?? "");
    return undefined;
  }
  const turns = entries.flatMap((entry) => {
    const turn = isRecord(entry) ? toTurn(entry) : null;
    return turn ? [turn] : [];
  });
  return turns.length > 0 ? turns : undefined;
}

function parseAttach(value: unknown, errors: WorkerValidationError[]): WorkerAttach | undefined {
  if (value === undefined) return undefined;
  const target = isRecord(value) && value.kind === "tmux" ? asString(value.target) : null;
  if (!target || !TMUX_TARGET_RE.test(target)) {
    push(errors, "attach", "must be { kind: \"tmux\", target: \"session:window\" }");
    return undefined;
  }
  return { kind: "tmux", target };
}

export function parseWorkerRecord(raw: unknown): WorkerParseResult {
  const errors: WorkerValidationError[] = [];
  if (!isRecord(raw)) {
    return { ok: false, errors: [{ path: "", message: "worker record must be a JSON object" }] };
  }

  if (raw.version !== WORKER_RECORD_VERSION) {
    push(errors, "version", `must be ${String(WORKER_RECORD_VERSION)}`);
  }

  const id = asString(raw.id)?.trim() ?? "";
  if (!ID_RE.test(id)) {
    push(errors, "id", "must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}");
  }

  const title = asString(raw.title)?.trim() ?? "";
  if (title === "" || title.length > 200) {
    push(errors, "title", "must be a non-empty string up to 200 characters");
  }
  rejectSecrets("title", title, errors);

  const kind = parseKind(raw.kind, errors);
  const status = parseStatus(raw.status, errors);
  const where = parseWhere(raw.where, errors);

  const startedAt = asString(raw.startedAt)?.trim() ?? "";
  const updatedAt = asString(raw.updatedAt)?.trim() ?? "";
  if (!ISO_RE.test(startedAt)) push(errors, "startedAt", "must be an ISO 8601 timestamp");
  if (!ISO_RE.test(updatedAt)) push(errors, "updatedAt", "must be an ISO 8601 timestamp");

  let progress: string | undefined;
  if (raw.progress !== undefined) {
    const text = asString(raw.progress)?.trim() ?? "";
    if (text === "" || text.length > 500) {
      push(errors, "progress", "must be a non-empty string up to 500 characters");
    } else {
      rejectSecrets("progress", text, errors);
      progress = text;
    }
  }

  const instruction = parseFreeText(
    raw.instruction,
    "instruction",
    MAX_WORKER_INSTRUCTION_CHARS,
    errors,
  );
  const output = parseFreeText(raw.output, "output", MAX_WORKER_OUTPUT_CHARS, errors);
  const transcript = parseTranscript(raw.transcript, errors);
  let engine: string | undefined;
  if (raw.engine !== undefined) {
    const value = asString(raw.engine)?.trim() ?? "";
    if (!ENGINE_RE.test(value)) push(errors, "engine", "must be a short engine name");
    else engine = value;
  }
  const attach = parseAttach(raw.attach, errors);
  const links = parseLinks(raw.links, errors);

  let parentSessionKey: string | undefined;
  if (raw.parentSessionKey !== undefined) {
    const key = asString(raw.parentSessionKey)?.trim() ?? "";
    if (key === "" || key.length > 300) {
      push(errors, "parentSessionKey", "must be a non-empty session key");
    } else parentSessionKey = key;
  }

  let agentId: string | undefined;
  if (raw.agentId !== undefined) {
    const value = asString(raw.agentId)?.trim() ?? "";
    if (value === "" || value.length > 128) {
      push(errors, "agentId", "must be a non-empty agent id");
    } else agentId = value;
  }

  let stoppable: boolean | undefined;
  if (raw.stoppable !== undefined) {
    if (typeof raw.stoppable !== "boolean") push(errors, "stoppable", "must be a boolean");
    else stoppable = raw.stoppable;
  }

  let nativeRef: string | undefined;
  if (raw.nativeRef !== undefined) {
    const value = asString(raw.nativeRef)?.trim() ?? "";
    if (value === "" || value.length > 300) {
      push(errors, "nativeRef", "must be a non-empty string");
    } else nativeRef = value;
  }

  const capabilities = parseCapabilities(raw.capabilities, errors);
  const control = parseControl(raw.control, errors);

  if (errors.length > 0 || !kind || !status || !where) {
    return { ok: false, errors };
  }

  const record: WorkerRecord = {
    version: WORKER_RECORD_VERSION,
    id,
    title,
    kind,
    where,
    status,
    startedAt,
    updatedAt,
    ...(progress !== undefined ? { progress } : {}),
    ...(instruction !== undefined ? { instruction } : {}),
    ...(engine !== undefined ? { engine } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(transcript !== undefined ? { transcript } : {}),
    ...(attach !== undefined ? { attach } : {}),
    ...(links !== undefined ? { links } : {}),
    ...(parentSessionKey !== undefined ? { parentSessionKey } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
    ...(stoppable !== undefined ? { stoppable } : {}),
    ...(nativeRef !== undefined ? { nativeRef } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(control !== undefined ? { control } : {}),
  };
  return { ok: true, record };
}

function parseCapabilities(
  value: unknown,
  errors: WorkerValidationError[],
): readonly WorkerCapability[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    push(errors, "capabilities", "must be an array");
    return undefined;
  }
  const allowed = new Set<string>(WORKER_CAPABILITIES);
  const out: WorkerCapability[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || !allowed.has(entry)) {
      push(errors, `capabilities[${String(index)}]`, `must be one of ${WORKER_CAPABILITIES.join(", ")}`);
      continue;
    }
    out.push(entry as WorkerCapability);
  }
  return out;
}

function parseControl(
  value: unknown,
  errors: WorkerValidationError[],
): WorkerControlChannel | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    push(errors, "control", "must be an object");
    return undefined;
  }
  const kind = asString(value.kind);
  if (kind === "file") {
    const path = asString(value.path)?.trim() ?? "";
    if (!path || path.length > 400 || path.includes("..")) {
      push(errors, "control.path", "must be a relative workspace path");
      return undefined;
    }
    return { kind: "file", path };
  }
  if (kind === "session") {
    const sessionKey = asString(value.sessionKey)?.trim() ?? "";
    if (!sessionKey || sessionKey.length > 300) {
      push(errors, "control.sessionKey", "must be a non-empty session key");
      return undefined;
    }
    return { kind: "session", sessionKey };
  }
  if (kind === "provider") {
    const provider = asString(value.provider);
    const remoteId = asString(value.remoteId)?.trim() ?? "";
    if (provider !== "cursor-cloud" && provider !== "github") {
      push(errors, "control.provider", "must be cursor-cloud or github");
      return undefined;
    }
    if (!remoteId || remoteId.length > 200) {
      push(errors, "control.remoteId", "must be a non-empty provider id");
      return undefined;
    }
    return { kind: "provider", provider, remoteId };
  }
  push(errors, "control.kind", "must be file, session, or provider");
  return undefined;
}

export function parseWorkerRecordJson(text: string): WorkerParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, errors: [{ path: "", message: "invalid JSON" }] };
  }
  return parseWorkerRecord(raw);
}

export function serializeWorkerRecord(record: WorkerRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

export const parseJobRecord = parseWorkerRecord;
export const parseJobRecordJson = parseWorkerRecordJson;
export const serializeJobRecord = serializeWorkerRecord;
