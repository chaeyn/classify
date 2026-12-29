import type { Params, Result } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import { listExternalDocuments, getExternalSource } from "./external-store.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import type { MemoryHost } from "./service.js";

const SOURCE_READ_MAX_CHARS = 1_048_576;

export function memorySourceTree(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.source.tree">,
): Result<"memory.source.tree"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "browse external memory sources");
  requireEnabledSource(host, params.sourceId);
  const grouped = new Map<string, { path: string; size: number; mtime: string; chunkCount: number }>();
  for (const doc of listExternalDocuments(host.db, params.sourceId)) {
    const entry = grouped.get(doc.relPath);
    if (entry === undefined) {
      grouped.set(doc.relPath, { path: doc.relPath, size: doc.size, mtime: doc.mtime, chunkCount: 1 });
    } else {
      entry.chunkCount += 1;
    }
  }
  const files = [...grouped.values()].sort((left, right) => left.path.localeCompare(right.path));
  return { files };
}

export function memorySourceRead(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.source.read">,
): Result<"memory.source.read"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "browse external memory sources");
  requireEnabledSource(host, params.sourceId);
  const docs = listExternalDocuments(host.db, params.sourceId).filter((doc) => doc.relPath === params.path);
  if (docs.length === 0) throw new MethodError("not_found", `no indexed file ${params.path} in memory source ${params.sourceId}`);
  docs.sort((left, right) => left.ordinal - right.ordinal);
  const first = docs[0];
  if (first === undefined) throw new MethodError("not_found", `no indexed file ${params.path}`);
  const joined = docs.map((doc) => doc.content).join("\n\n");
  const truncated = joined.length > SOURCE_READ_MAX_CHARS;
  return {
    path: first.relPath,
    markdown: truncated ? joined.slice(0, SOURCE_READ_MAX_CHARS) : joined,
    mtime: first.mtime,
    truncated,
  };
}

function requireEnabledSource(host: MemoryHost, sourceId: string): void {
  const source = getExternalSource(host.db, sourceId);
  if (source === null || !source.enabled) {
    throw new MethodError("not_found", `no memory source ${sourceId}`);
  }
}
