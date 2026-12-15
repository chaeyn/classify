import { basename } from "node:path";
import type { ShellExec } from "@chaeyn/maru-runner";
import { transcriptFollower, transcriptPlace, workerEngineName } from "../engines/followers.js";
import { findRemoteTranscriptFile } from "./ssh-transcript.js";
import { findTranscriptFile, ownsTranscript, transcriptMarker, type TranscriptRun } from "./transcript.js";

const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ROLLOUT_SESSION = /^rollout-.*-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl$/;

export const RESUME_CONTINUE_PROMPT = "Continue the task where you left off. Check your uncommitted changes first, then finish the task.";
export const RESUME_MISSING_NOTE =
  "\n\nThe earlier session for this Worker could not be found. Check the workspace for uncommitted changes or uncommitted work before you continue.";

function validSessionId(value: string): string | null {
  return SESSION_ID.test(value) ? value : null;
}

function codexSessionId(head: string): string | null {
  for (const line of head.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      const record = parsed as Record<string, unknown>;
      if (record["type"] !== "session_meta") continue;
      const payload = record["payload"];
      if (typeof payload !== "object" || payload === null || Array.isArray(payload)) continue;
      const id = (payload as Record<string, unknown>)["id"];
      if (typeof id === "string") {
        const valid = validSessionId(id);
        if (valid !== null) return valid;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function sessionIdOfTranscript(engine: string | null, path: string, head: string): string | null {
  const name = workerEngineName(engine);
  const file = basename(path);
  if (name === "claude") return validSessionId(file.endsWith(".jsonl") ? file.slice(0, -".jsonl".length) : file);
  if (name === "codex") {
    const meta = codexSessionId(head);
    if (meta !== null) return meta;
    const match = ROLLOUT_SESSION.exec(file);
    return match === null ? null : validSessionId(match[1] ?? "");
  }
  return null;
}

export function resumeArgsFor(engine: string | null, session: string): readonly string[] | null {
  const name = workerEngineName(engine);
  if (name === "claude") return ["--resume", session];
  if (name === "codex") return ["resume", session];
  return null;
}

export async function localRunSession(
  engine: string | null,
  env: NodeJS.ProcessEnv,
  run: TranscriptRun,
): Promise<string | null> {
  const follower = transcriptFollower(engine);
  const place = transcriptPlace(engine, env);
  if (follower === null || place === null) return null;
  const found = await findTranscriptFile(place, follower, run);
  return found === null ? null : sessionIdOfTranscript(engine, found.path, found.head);
}

export async function remoteRunSession(
  engine: string | null,
  exec: ShellExec,
  run: TranscriptRun,
): Promise<string | null> {
  const follower = transcriptFollower(engine);
  if (follower === null) return null;
  const marker = transcriptMarker(run.id);
  const owns = (head: string): boolean => ownsTranscript(follower, head, marker);
  const found = await findRemoteTranscriptFile(
    exec,
    engine,
    { marker, ...(run.dir === undefined ? {} : { dir: run.dir }) },
    owns,
  );
  return found === null ? null : sessionIdOfTranscript(engine, found.path, found.head);
}
