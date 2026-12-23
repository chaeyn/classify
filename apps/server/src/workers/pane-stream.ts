import type { DatabaseSync } from "node:sqlite";
import type { Worker } from "@chaeyn/classify-protocol";
import { targetTmuxArgs, windowArg, type RunsSource, type TmuxTarget } from "@chaeyn/classify-runner";
import { text } from "../db/rows.js";
import type { LoopHost } from "../loop/engine.js";
import { redactStoredText } from "../tools/redact.js";
import { paneReply, squashReply } from "./claude-pane.js";
import { readClaudeScreen } from "./claude-turn.js";
import { cancelWorkerStream, hasWorkerDraft, streamWorkerDraft } from "./stream.js";
import { transcriptTurnEnded } from "./transcript.js";
import { readWorker } from "./workers.js";

const PANE_STREAM_MS = 250;
const HISTORY_LINES = 400;
const SCREEN_LINES = 40;
const STORED_CHECK = 3;

interface PaneRun {
  readonly source: Pick<RunsSource, "tmux">;
  readonly target: TmuxTarget;
}

export function startPaneStream(host: LoopHost, open: (worker: Worker) => PaneRun | null, intervalMs = PANE_STREAM_MS): () => Promise<void> {
  const reading = new Map<string, Promise<void>>();
  const streamed = new Set<string>();
  const tick = (): void => {
    const ids = streamingWorkerIds(host.db);
    const now = host.now().toISOString();
    for (const id of [...streamed]) {
      if (ids.includes(id) || reading.has(id)) continue;
      streamed.delete(id);
      if (hasWorkerDraft(host.db, id)) cancelWorkerStream(host.db, id, now);
    }
    for (const id of ids) {
      if (reading.has(id)) continue;
      const read = readPane(host, id, open, streamed)
        .catch(() => undefined)
        .finally(() => reading.delete(id));
      reading.set(id, read);
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await Promise.all(reading.values());
  };
}

async function readPane(host: LoopHost, id: string, open: (worker: Worker) => PaneRun | null, streamed: Set<string>): Promise<void> {
  const worker = readWorker(host.db, id);
  if (worker === null || worker.tmux === null) return;
  const run = open(worker);
  if (run === null) return;
  const shown = await run.source.tmux(targetTmuxArgs(run.target, ["capture-pane", "-p", "-J", "-S", `-${String(HISTORY_LINES)}`, "-t", windowArg(run.target)]));
  if (!shown.ok) return;
  const current = readWorker(host.db, id);
  if (current === null || current.tmux !== worker.tmux || current.status !== "running") return;
  const reply = paneReply(shown.stdout);
  if (reply === null) {
    const screen = readClaudeScreen(shown.stdout.split("\n").slice(-SCREEN_LINES).join("\n"));
    if (screen === "idle" && transcriptTurnEnded(host.db, id) && hasWorkerDraft(host.db, id)) {
      cancelWorkerStream(host.db, id, host.now().toISOString());
      host.hub.flush();
    }
    return;
  }
  if (alreadyStored(host.db, current, reply.text)) return;
  streamed.add(id);
  streamWorkerDraft(host, id, reply.head, reply.text);
}

function alreadyStored(db: DatabaseSync, worker: Worker, reply: string): boolean {
  const shown = squashReply(redactStoredText(reply));
  if (shown === "") return true;
  if (worker.transcript === null || worker.tmux === null) return false;
  const rows = db
    .prepare(
      `SELECT text FROM messages
       WHERE conversation_id = ? AND kind = 'assistant' AND json_extract(data, '$.extra.run') = ?
       ORDER BY seq DESC LIMIT ?`,
    )
    .all(worker.transcript, worker.tmux, STORED_CHECK);
  return rows.some((row) => squashReply(text(row, "text")).startsWith(shown));
}

function streamingWorkerIds(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT workers.id AS id FROM workers
       JOIN devices ON devices.id = workers.device_id
       WHERE devices.kind IN ('primary', 'ssh') AND devices.revoked_at IS NULL
         AND workers.status = 'running'
         AND workers.tmux_target IS NOT NULL
         AND workers.engine IN ('claude', 'claude-code')
       ORDER BY workers.id`,
    )
    .all();
  return rows.map((row) => text(row, "id"));
}
