import { ENGINE_ALIASES } from "@chaeyn/classify-protocol";
import { join } from "node:path";
import { followClaude } from "./claude-transcript.js";
import { followCodex } from "./codex-transcript.js";
import type { TranscriptFollower } from "./transcript.js";
import { ENGINES, WORKER_ENGINES } from "./worker.js";
import type { WorkerEngineName } from "./worker.js";

export interface TranscriptPlace {
  readonly root: string;
  readonly depth: number;
}

const ALIASES: Readonly<Record<string, WorkerEngineName>> = { "claude-code": "claude", ...ENGINE_ALIASES };

const FOLLOWERS: Readonly<Partial<Record<WorkerEngineName, TranscriptFollower>>> = {
  claude: followClaude,
  codex: followCodex,
};

export function workerEngineName(engine: string | null): WorkerEngineName | null {
  if (engine === null) return null;
  const alias = Object.hasOwn(ALIASES, engine) ? ALIASES[engine] : undefined;
  if (alias !== undefined) return alias;
  return WORKER_ENGINES.find((name) => name === engine) ?? null;
}

export function transcriptFollower(engine: string | null): TranscriptFollower | null {
  const name = workerEngineName(engine);
  if (name === null || ENGINES[name].transcript === "none") return null;
  return FOLLOWERS[name] ?? null;
}

export function transcriptPlace(engine: string | null, env: NodeJS.ProcessEnv): TranscriptPlace | null {
  const name = workerEngineName(engine);
  const home = env["HOME"];
  if (name === "claude") {
    const config = env["CLAUDE_CONFIG_DIR"] ?? (home === undefined ? null : join(home, ".claude"));
    return config === null ? null : { root: join(config, "projects"), depth: 1 };
  }
  if (name === "codex") {
    const config = env["CODEX_HOME"] ?? (home === undefined ? null : join(home, ".codex"));
    return config === null ? null : { root: join(config, "sessions"), depth: 3 };
  }
  return null;
}
