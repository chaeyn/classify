import type { Params, Result } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import {
  consolidationStatus,
  readConsolidationLog,
  runMemoryConsolidation,
  undoConsolidationRun,
  type ConsolidationHost,
} from "./consolidate.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";

function requireOwner(host: ConsolidationHost, caller: Caller, action: string): void {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, action);
}

export async function runMemoryConsolidationMethod(
  host: ConsolidationHost,
  caller: Caller,
  params: Params<"memory.consolidate.run">,
): Promise<Result<"memory.consolidate.run">> {
  requireOwner(host, caller, "run memory consolidation");
  return runMemoryConsolidation(host, { dryRun: params.dryRun === true, trigger: "manual" });
}

export function memoryConsolidationStatus(
  host: ConsolidationHost,
  caller: Caller,
): Result<"memory.consolidate.status"> {
  requireOwner(host, caller, "read memory consolidation status");
  return consolidationStatus(host);
}

export async function readMemoryConsolidationLog(
  host: ConsolidationHost,
  caller: Caller,
  params: Params<"memory.consolidate.log">,
): Promise<Result<"memory.consolidate.log">> {
  requireOwner(host, caller, "read the memory consolidation log");
  return readConsolidationLog(host, params);
}

export async function undoMemoryConsolidation(
  host: ConsolidationHost,
  caller: Caller,
  params: Params<"memory.consolidate.undo">,
): Promise<Result<"memory.consolidate.undo">> {
  requireOwner(host, caller, "undo memory consolidation");
  const runId = params.runId ?? params.id;
  if (runId === undefined) throw new MethodError("invalid_params", "A consolidation run id is required.");
  return undoConsolidationRun(host, runId);
}
