import { existsSync } from "node:fs";
import { join } from "node:path";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { runDueBackup } from "../backup/schedule.js";
import { refreshModelListsDue, type ModelDeps } from "../models/refresh.js";
import { compactPending } from "../documents/compact.js";
import { loadYjs } from "../lazy/yjs.js";
import { cleanupPolicySetting } from "../settings/cleanup.js";
import { cleanBotFolder } from "./memory.js";
import { collectMedia, pruneWorkers, retainDocuments } from "./retention.js";
import { forgetOldMailAttachments } from "../connectors/mail-attachments.js";
import { forgetOldWorkspaceData } from "../connectors/workspace-data.js";
import { pruneReplySuggestionText } from "../conversations/reply-learning.js";

const DAILY_HOUR = 4;

interface Timer {
  unref(): void;
  cancel(): void;
}

type Later = (ms: number, run: () => void) => Timer;

export interface DailyLogger {
  warn(message: string): void;
}

export type DailyHost = ModelDeps & {
  readonly dataDir: string;
  readonly logger?: DailyLogger;
};

interface DailyReport {
  readonly memory: "ok" | "failed";
  readonly workers: "ok" | "failed";
  readonly media: "ok" | "failed";
  readonly models: "ok" | "failed";
  readonly documents: "ok" | "failed";
  readonly workspace: "ok" | "failed";
  readonly suggestions: "ok" | "failed";
}

export interface DailyParts {
  readonly memory: (host: DailyHost) => void | Promise<void>;
  readonly workers: (host: DailyHost) => void | Promise<void>;
  readonly media: (host: DailyHost) => void | Promise<void>;
  readonly models: (host: DailyHost) => void | Promise<void>;
  readonly documents: (host: DailyHost) => void | Promise<void>;
  readonly workspace: (host: DailyHost) => void | Promise<void>;
  readonly suggestions: (host: DailyHost) => void | Promise<void>;
}

type Outcome = "ok" | "failed";

export function nextDailyRun(now: Date): Date {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), DAILY_HOUR, 0, 0, 0);
  if (today.getTime() > now.getTime()) return today;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, DAILY_HOUR, 0, 0, 0);
}

export async function runDailyJob(host: DailyHost, parts: DailyParts = DEFAULT_PARTS): Promise<DailyReport> {
  const report: DailyReport = {
    memory: await attempt(host, "memory", () => parts.memory(host)),
    workers: await attempt(host, "workers", () => parts.workers(host)),
    media: await attempt(host, "media", () => parts.media(host)),
    models: await attempt(host, "models", () => parts.models(host)),
    documents: await attempt(host, "documents", () => parts.documents(host)),
    workspace: await attempt(host, "workspace", () => parts.workspace(host)),
    suggestions: await attempt(host, "suggestions", () => parts.suggestions(host)),
  };
  try {
    await runDueBackup(host);
  } catch (error) {
    if (host.logger !== undefined) host.logger.warn(`backup failed: ${messageOf(error)}`);
  }
  return report;
}

export function startDailyJob(host: DailyHost, later: Later = defaultLater): () => void {
  let stopped = false;
  let timer: Timer | null = null;

  const arm = (): void => {
    timer?.cancel();
    timer = null;
    if (stopped) return;
    const now = host.now();
    const wait = Math.max(0, nextDailyRun(now).getTime() - now.getTime());
    const handle = later(wait, () => {
      timer = null;
      if (stopped) return;
      void runDailyJob(host).then(() => {
        arm();
      });
    });
    handle.unref();
    timer = handle;
  };

  arm();
  return () => {
    stopped = true;
    timer?.cancel();
    timer = null;
  };
}

async function attempt(host: DailyHost, part: string, run: () => void | Promise<void>): Promise<Outcome> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (host.logger !== undefined) host.logger.warn(`${part} failed: ${messageOf(error)}`);
    return "failed";
  }
}

function cleanMemory(host: DailyHost): void {
  const now = host.now();
  const policy = cleanupPolicySetting(host.db);
  const rows = host.db.prepare("SELECT id FROM bots ORDER BY id").all();
  for (const row of rows) {
    const root = join(host.dataDir, "bots", text(row, "id"));
    if (!existsSync(root)) continue;
    cleanBotFolder(root, now, policy);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const DEFAULT_PARTS: DailyParts = {
  memory: cleanMemory,
  workers: (host) => {
    pruneWorkers(host.db, host.now());
  },
  media: (host) => {
    collectMedia(host.db, host.dataDir, host.now());
  },
  models: (host) => refreshModelListsDue(host),
  documents: async (host) => {
    await loadYjs();
    const removed = retainDocuments(host.db, host.now());
    compactPending(host.db);
    if (removed.length > 0) host.hub.flush();
  },
  workspace: (host) => {
    const removed = withTransaction(host.db, () => forgetOldWorkspaceData(host.db, host.now()));
    if (removed > 0) host.hub.flush();
    forgetOldMailAttachments(host.dataDir, host.now());
  },
  suggestions: (host) => {
    pruneReplySuggestionText(host.db, host.now());
  },
};

function defaultLater(ms: number, run: () => void): Timer {
  const timer = setTimeout(run, ms);
  return {
    unref() {
      timer.unref();
    },
    cancel() {
      clearTimeout(timer);
    },
  };
}
