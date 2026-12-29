import { MEMORY_KEEP_DAYS_MAX, type Params, type Result } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller } from "../protocol/dispatch.js";
import {
  memoryManagementSettings,
  writeMemoryManagementSettings,
} from "../settings/memory.js";
import { sweepExpiredMemory } from "./expiry.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import type { MemoryHost } from "./service.js";

export function getMemorySettings(host: MemoryHost, caller: Caller): Result<"memory.settings.get"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "read memory settings");
  return memoryManagementSettings(host.db);
}

export function updateMemorySettings(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.settings.update">,
): Result<"memory.settings.update"> {
  const policy = memoryCallerPolicy(host.db, caller);
  requireMemoryManager(policy, "change memory settings");
  if (params.keepDays !== undefined && params.keepDays !== null) {
    if (!Number.isSafeInteger(params.keepDays) || params.keepDays < 1 || params.keepDays > MEMORY_KEEP_DAYS_MAX) {
      throw new MethodError("invalid_params", `keepDays must be a whole number from 1 to ${String(MEMORY_KEEP_DAYS_MAX)}, or null.`);
    }
  }
  const now = host.now();
  const nowIso = now.toISOString();
  withTransaction(host.db, () => {
    const changed = writeMemoryManagementSettings(host.db, params);
    if (!changed) return;
    appendEvent(host.db, { type: "settings", ref: "memory", createdAt: nowIso });
    if (params.keepDays !== undefined) sweepExpiredMemory(host.db, now);
  });
  return memoryManagementSettings(host.db);
}
