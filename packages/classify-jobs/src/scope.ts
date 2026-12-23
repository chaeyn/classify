import type { WorkerRecord } from "./schema.js";

const SESSION_AGENT_RE = /^agent:([^:]+):/;
const GROUP_SESSION_RE = /^agent:[^:]+:group-/;

export function sessionKeyAgentId(sessionKey: string | undefined): string | null {
  return sessionKey ? (SESSION_AGENT_RE.exec(sessionKey)?.[1] ?? null) : null;
}

function isGroupSession(sessionKey: string | undefined): boolean {
  return sessionKey !== undefined && GROUP_SESSION_RE.test(sessionKey);
}

export function workerOwnerAgentId(worker: WorkerRecord): string | null {
  return (
    worker.agentId ??
    sessionKeyAgentId(worker.parentSessionKey) ??
    (worker.control?.kind === "session" ? sessionKeyAgentId(worker.control.sessionKey) : null)
  );
}

export type WorkerScope = {
  readonly agentId: string;
  readonly sessionKey?: string | null;
};

export function isWorkerInScope(worker: WorkerRecord, scope: WorkerScope): boolean {
  if (workerOwnerAgentId(worker) !== scope.agentId) return false;
  if (!scope.sessionKey) return true;
  if (isGroupSession(scope.sessionKey)) return worker.parentSessionKey === scope.sessionKey;
  return !isGroupSession(worker.parentSessionKey);
}
