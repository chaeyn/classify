import {
  MEMORY_KINDS,
  MEMORY_SCOPE_KINDS,
  type MemoryExternalHit,
  type MemoryKind,
  type MemoryRecordSummary,
  type MemoryScopeKind,
  type Result,
} from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { externalExcerpt } from "./external.js";
import { memoryAllowlist, memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import {
  getMemoryRecord,
  listActiveMemoryRecordPage,
  type MemoryRecord as StoredMemoryRecord,
  type MemoryRecordCursor,
} from "./records.js";
import { renderRecallNote, selectMemoryRecall } from "./selector.js";
import type { MemoryHost } from "./service.js";

type Args = Readonly<Record<string, unknown>>;

const DEFAULT_SEARCH_LIMIT = 5;
const DEFAULT_LIST_LIMIT = 20;
const MAX_SEARCH_LIMIT = 10;
const MAX_LIST_LIMIT = 50;
const QUERY_MAX = 400;
const CURSOR_MAX = 400;
const ID_MAX = 200;

export interface AgentSearchArgs {
  readonly query: string;
  readonly kind?: MemoryKind;
  readonly scopeKind?: MemoryScopeKind;
  readonly limit?: number;
}

export interface AgentListArgs {
  readonly scopeKind?: MemoryScopeKind;
  readonly scopeRef?: string;
  readonly kind?: MemoryKind;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface AgentReadArgs {
  readonly id: string;
}

export interface AgentSearchOutput {
  readonly records: readonly MemoryRecordSummary[];
  readonly external: readonly MemoryExternalHit[];
  readonly rendered: string;
}

export interface AgentListOutput {
  readonly records: readonly MemoryRecordSummary[];
  readonly hasMore: boolean;
  readonly nextCursor?: string;
}

export function parseAgentSearchArgs(args: Args): AgentSearchArgs {
  const query = args["query"];
  if (typeof query !== "string" || query.length === 0 || query.length > QUERY_MAX) {
    throw new MethodError("invalid_params", `query must be a string of 1 to ${String(QUERY_MAX)} characters`);
  }
  const kind = optionalEnum(args, "kind", MEMORY_KINDS);
  const scopeKind = optionalEnum(args, "scopeKind", MEMORY_SCOPE_KINDS);
  const limit = optionalBoundedInt(args, "limit", 1, MAX_SEARCH_LIMIT);
  return {
    query,
    ...(kind === undefined ? {} : { kind }),
    ...(scopeKind === undefined ? {} : { scopeKind }),
    ...(limit === undefined ? {} : { limit }),
  };
}

export function parseAgentListArgs(args: Args): AgentListArgs {
  const scopeKind = optionalEnum(args, "scopeKind", MEMORY_SCOPE_KINDS);
  const kind = optionalEnum(args, "kind", MEMORY_KINDS);
  const scopeRef = optionalString(args, "scopeRef", 1, ID_MAX);
  const cursor = optionalString(args, "cursor", 1, CURSOR_MAX);
  const limit = optionalBoundedInt(args, "limit", 1, MAX_LIST_LIMIT);
  return {
    ...(scopeKind === undefined ? {} : { scopeKind }),
    ...(scopeRef === undefined ? {} : { scopeRef }),
    ...(kind === undefined ? {} : { kind }),
    ...(limit === undefined ? {} : { limit }),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

export function parseAgentReadArgs(args: Args): AgentReadArgs {
  const id = optionalString(args, "id", 1, ID_MAX);
  if (id === undefined) throw new MethodError("invalid_params", "id is required");
  return { id };
}

export function searchMemoryForAgent(host: MemoryHost, caller: Caller, args: AgentSearchArgs): AgentSearchOutput {
  const policy = memoryCallerPolicy(host.db, caller);
  const allowlist = memoryAllowlist(host.db, caller, policy, args.scopeKind);
  const limit = args.limit ?? DEFAULT_SEARCH_LIMIT;
  const result = selectMemoryRecall(host.db, {
    query: args.query,
    allowlist,
    ...(args.kind === undefined ? {} : { kinds: [args.kind] }),
    limit,
    externalLimit: limit,
    now: host.now().toISOString(),
  });
  const records = result.selected.map((entry) => summaryOf(entry.record));
  const external = result.externalSelected.map((entry) => externalHitOf(entry.chunk));
  return { records, external, rendered: result.rendered.text };
}

function renderAgentRecall(
  records: readonly MemoryRecordSummary[],
  external: readonly MemoryExternalHit[],
): string {
  const fullRecords: StoredMemoryRecord[] = records.map((record) => ({
    ...record,
    detail: record.hasDetail ? "" : null,
    sourceConversationId: null,
    sourceTurnId: null,
  }));
  return renderRecallNote(fullRecords, {
    external: external.map((hit) => ({
      id: hit.id,
      sourceLabel: hit.sourceLabel,
      relPath: hit.relPath,
      mtime: hit.mtime,
      content: hit.excerpt,
    })),
  }).text;
}

export function shapeAgentSearch(
  records: readonly MemoryRecordSummary[],
  external: readonly MemoryExternalHit[],
  rendered?: string,
): AgentSearchOutput {
  return { records, external, rendered: rendered ?? renderAgentRecall(records, external) };
}

export function listMemoryForAgent(host: MemoryHost, _caller: Caller, args: AgentListArgs): AgentListOutput {
  const result = listActiveMemoryRecordPage(host.db, {
    ...(args.scopeKind === undefined ? {} : { scopeKind: args.scopeKind }),
    ...(args.scopeRef === undefined ? {} : { scopeRef: args.scopeRef }),
    ...(args.kind === undefined ? {} : { kind: args.kind }),
    limit: args.limit ?? DEFAULT_LIST_LIMIT,
    ...(args.cursor === undefined ? {} : { cursor: decodeListCursor(args.cursor) }),
    nowIso: host.now().toISOString(),
  });
  return {
    records: result.records.map(summaryOf),
    hasMore: result.hasMore,
    ...(result.nextCursor === null ? {} : { nextCursor: encodeListCursor(result.nextCursor) }),
  };
}

export function filterActiveRecords(
  records: readonly MemoryRecordSummary[],
  nowIso: string,
): MemoryRecordSummary[] {
  return records.filter(
    (record) =>
      record.status === "active" &&
      (record.expiresAt === null || record.expiresAt > nowIso),
  );
}

function decodeListCursor(raw: string): MemoryRecordCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new MethodError("invalid_params", "the cursor is not valid");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new MethodError("invalid_params", "the cursor is not valid");
  }
  const record = parsed as Record<string, unknown>;
  const updatedAt = record["u"];
  const id = record["i"];
  if (typeof updatedAt !== "string" || updatedAt.length === 0 || typeof id !== "string" || id.length === 0) {
    throw new MethodError("invalid_params", "the cursor is not valid");
  }
  return { updatedAt, id };
}

function encodeListCursor(cursor: MemoryRecordCursor): string {
  return Buffer.from(JSON.stringify({ u: cursor.updatedAt, i: cursor.id }), "utf8").toString("base64url");
}

export function readMemoryForAgent(
  host: MemoryHost,
  args: AgentReadArgs,
): StoredMemoryRecord & { readonly hasDetail: boolean } {
  const record = getMemoryRecord(host.db, args.id);
  const nowIso = host.now().toISOString();
  if (
    record === null ||
    record.status !== "active" ||
    (record.expiresAt !== null && record.expiresAt <= nowIso)
  ) {
    throw new MethodError("not_found", `no active memory record ${args.id}`);
  }
  return { ...record, hasDetail: record.detail !== null && record.detail.length > 0 };
}

export function isActiveUnexpiredRecord(record: StoredMemoryRecord, nowIso: string): boolean {
  return record.status === "active" && (record.expiresAt === null || record.expiresAt > nowIso);
}

export function memoryAgentEndpoint(
  host: MemoryHost & { readonly listener?: { readonly host: string; readonly port: () => number } },
  caller: Caller,
): Result<"memory.agent.endpoint"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "read the external agent endpoint");
  return {
    stdio: { command: "classify", args: ["mcp", "serve"] },
    httpUrl: listenerUrl(host.listener),
  };
}

function listenerUrl(listener: { readonly host: string; readonly port: () => number } | undefined): string | null {
  if (listener === undefined) return null;
  const host = listener.host.trim();
  if (host.length === 0 || host === "0.0.0.0" || host === "::") return null;
  let port: number;
  try {
    port = listener.port();
  } catch {
    return null;
  }
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) return null;
  const formatted = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${formatted}:${String(port)}/mcp`;
}

function summaryOf(record: StoredMemoryRecord): MemoryRecordSummary {
  return {
    id: record.id,
    scopeKind: record.scopeKind,
    scopeRef: record.scopeRef,
    botId: record.botId,
    kind: record.kind,
    subject: record.subject,
    summary: record.summary,
    tags: [...record.tags],
    status: record.status,
    retention: record.retention,
    admission: record.admission,
    supersededBy: record.supersededBy,
    retireReason: record.retireReason,
    pinned: record.pinned,
    recallCount: record.recallCount,
    lastRecalledAt: record.lastRecalledAt,
    expiresAt: record.expiresAt,
    reviewDueAt: record.reviewDueAt,
    hasDetail: record.detail !== null && record.detail.length > 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function externalHitOf(chunk: {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly sourceKind: string;
  readonly relPath: string;
  readonly heading: string;
  readonly mtime: string;
  readonly content: string;
  readonly lastSyncedAt: string | null;
}): MemoryExternalHit {
  return {
    id: chunk.id,
    sourceId: chunk.sourceId,
    sourceLabel: chunk.sourceLabel,
    sourceKind: chunk.sourceKind as MemoryExternalHit["sourceKind"],
    relPath: chunk.relPath,
    heading: chunk.heading,
    mtime: chunk.mtime,
    excerpt: externalExcerpt(chunk.content, 300),
    lastSyncedAt: chunk.lastSyncedAt,
  };
}

function optionalEnum<T extends string>(args: Args, key: string, allowed: readonly T[]): T | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new MethodError("invalid_params", `${key} must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function optionalString(args: Args, key: string, min: number, max: number): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length < min || value.length > max) {
    throw new MethodError("invalid_params", `${key} must be a string of ${String(min)} to ${String(max)} characters`);
  }
  return value;
}

function optionalBoundedInt(args: Args, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new MethodError("invalid_params", `${key} must be a whole number from ${String(min)} to ${String(max)}`);
  }
  return value;
}
