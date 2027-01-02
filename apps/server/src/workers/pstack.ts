import type { DatabaseSync } from "node:sqlite";
import { supportsWorkerPstackEngine, type Device, type Worker, type WorkerPstack } from "@chaeyn/classify-protocol";
import { applyPstackEntry, ensurePstack, PSTACK_VERSION } from "../pstack/pstack.js";

export const PSTACK_DISABLED_REASON = "pstack is off for this Worker (opted out with --without-pstack).";
export const PSTACK_PRIMARY_ONLY_REASON = `pstack ${PSTACK_VERSION} runs only on the main device for now.`;
const PSTACK_NOT_STARTED_REASON = "pstack was not loaded because the Worker did not start.";
const PSTACK_KINDS: ReadonlySet<Worker["kind"]> = new Set(["terminal", "local-agent"]);

function pstackApplies(kind: Worker["kind"]): boolean {
  return PSTACK_KINDS.has(kind);
}

function pstackEngineUnsupportedReason(engine: string | null | undefined): string {
  return `pstack ${PSTACK_VERSION} runs only on Claude Code and Claude Agent SDK Workers (claude, claude-code, claude-sdk); this Worker uses ${engine ?? "no engine"}.`;
}

interface WorkerPstackFlags {
  readonly withoutPstack: boolean;
  readonly explicit: boolean;
}

function readWorkerPstackFlags(db: DatabaseSync, id: string): WorkerPstackFlags {
  const row = db.prepare("SELECT without_pstack, caller_explicit_skill FROM workers WHERE id = ?").get(id);
  if (row === undefined) return { withoutPstack: false, explicit: false };
  return {
    withoutPstack: Number(row["without_pstack"]) === 1,
    explicit: Number(row["caller_explicit_skill"]) === 1,
  };
}

export type PstackPlugin =
  | { readonly kind: "claude-plugin-dir"; readonly path: string }
  | { readonly kind: "claude-sdk-local-plugin"; readonly path: string };

export interface PstackPlan {
  readonly result: WorkerPstack | null;
  readonly plugin: PstackPlugin | null;
  readonly prompt: string;
}

export function pstackPluginArgs(plugin: PstackPlugin | null): readonly string[] {
  return plugin?.kind === "claude-plugin-dir" ? ["--plugin-dir", plugin.path] : [];
}

export async function planPstackLaunch(input: {
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly worker: Worker;
  readonly deviceKind: Device["kind"];
  readonly prompt: string;
  readonly fresh: boolean;
}): Promise<PstackPlan> {
  const { dataDir, db, worker, deviceKind, prompt, fresh } = input;
  if (!pstackApplies(worker.kind)) return { result: null, plugin: null, prompt };
  const flags = readWorkerPstackFlags(db, worker.id);
  if (flags.withoutPstack) {
    return { result: { state: "disabled", reason: PSTACK_DISABLED_REASON }, plugin: null, prompt };
  }
  const engine = worker.engine ?? null;
  if (!supportsWorkerPstackEngine(engine ?? "")) {
    return { result: { state: "unsupported", reason: pstackEngineUnsupportedReason(engine) }, plugin: null, prompt };
  }
  if (deviceKind !== "primary") {
    return { result: { state: "unsupported", reason: PSTACK_PRIMARY_ONLY_REASON }, plugin: null, prompt };
  }
  const availability = await ensurePstack(dataDir);
  if (!availability.ok) {
    return { result: { state: "missing", reason: availability.reason }, plugin: null, prompt };
  }
  const state = engine === "claude-sdk" ? "loaded" : "active";
  let nextPrompt = prompt;
  let entry: WorkerPstack["entry"];
  if (fresh) {
    const applied = applyPstackEntry(prompt, flags.explicit);
    nextPrompt = applied.prompt;
    entry = applied.entry;
  } else if (worker.pstack !== undefined && (worker.pstack.state === "active" || worker.pstack.state === "loaded")) {
    entry = worker.pstack.entry;
  }
  return {
    result: { state, version: PSTACK_VERSION, ...(entry === undefined ? {} : { entry }) },
    plugin: {
      kind: engine === "claude-sdk" ? "claude-sdk-local-plugin" : "claude-plugin-dir",
      path: availability.path,
    },
    prompt: nextPrompt,
  };
}

export function pstackStartFailure(result: WorkerPstack): WorkerPstack {
  if (result.state !== "active" && result.state !== "loaded") return result;
  return { state: "missing", reason: PSTACK_NOT_STARTED_REASON };
}
