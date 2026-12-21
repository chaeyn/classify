import type { DatabaseSync } from "node:sqlite";
import { readyConversations, type ReadyConversation } from "./ingest.js";
import { lintVault } from "./lint.js";
import { endRun, lintDue, startRun, waitUntil, ZERO, type RunCounts, type RunKind } from "./runs.js";
import { inFolder, inPrivateFolder, isLocalOnly } from "./rules.js";
import type { NoteVersion } from "./search.js";
import { TidyWriter } from "./tidy-writer.js";
import type { Vault } from "./vault.js";

const TIDY_EVERY_MS = 30 * 60 * 1000;
const TIDY_FIRST_MS = 5 * 60 * 1000;

export interface WorkNote extends NoteVersion {
  readonly localOnly: boolean;
}

interface TidyWork {
  readonly notes: readonly WorkNote[];
  readonly raw: readonly WorkNote[];
  readonly conversations: readonly ReadyConversation[];
}

export interface TidyRun {
  readonly vault: Vault;
  readonly work: TidyWork;
  readonly writer: TidyWriter;
  readonly now: Date;
}

export interface StepResult {
  readonly tidied: readonly NoteVersion[];
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface TidyStep {
  readonly name: string;
  run(run: TidyRun): Promise<StepResult>;
}

interface TidyOptions {
  readonly db: DatabaseSync;
  readonly vault: () => Promise<Vault>;
  readonly now: () => Date;
  readonly steps: readonly TidyStep[];
  readonly log: (message: string) => void;
  readonly paused?: () => boolean;
  readonly pid?: number;
}

type TickResult = { readonly kind: RunKind; readonly outcome: "done" | "busy" | "waiting" };

function findWork(vault: Vault, db: DatabaseSync, now: Date): TidyWork {
  const { rules } = vault;
  const changed = vault.fts
    .untidied()
    .filter((note) => !inPrivateFolder(rules, note.path) && !inFolder(rules.folders.review, note.path))
    .map((note) => {
      const source = vault.index.get(note.path)?.props["source"];
      return { ...note, localOnly: typeof source === "string" && isLocalOnly(rules, source) };
    });
  return {
    notes: changed.filter((note) => !inFolder(rules.folders.raw, note.path)),
    raw: changed.filter((note) => inFolder(rules.folders.raw, note.path)),
    conversations: readyConversations(db, vault.root, now),
  };
}

function workCount(work: TidyWork): number {
  return work.notes.length + work.raw.length + work.conversations.length;
}

export async function tidyTick(options: TidyOptions): Promise<TickResult[]> {
  if (options.paused?.() === true) return [];
  const vault = await options.vault();
  const results: TickResult[] = [];
  if (lintDue(options.db, vault.root, options.now())) {
    results.push({ kind: "lint", outcome: await runOnce(options, vault, "lint", async (writer, now) => ({ ...ZERO, seen: (await lintVault(vault, writer, now)).seen })) });
  }
  const wait = waitUntil(options.db, vault.root);
  if (wait !== null && options.now() < wait) return [...results, { kind: "tidy", outcome: "waiting" }];
  results.push({ kind: "tidy", outcome: await runOnce(options, vault, "tidy", (writer, now) => runSteps(options, vault, writer, now)) });
  return results;
}

async function runSteps(options: TidyOptions, vault: Vault, writer: TidyWriter, now: Date): Promise<RunCounts> {
  const work = findWork(vault, options.db, now);
  let counts: RunCounts = { ...ZERO, seen: workCount(work) };
  if (counts.seen === 0) return counts;
  for (const step of options.steps) {
    const result = await step.run({ vault, work, writer, now });
    vault.fts.markTidied(result.tidied);
    counts = { ...counts, inputTokens: counts.inputTokens + result.inputTokens, outputTokens: counts.outputTokens + result.outputTokens };
  }
  return counts;
}

async function runOnce(
  options: TidyOptions,
  vault: Vault,
  kind: RunKind,
  work: (writer: TidyWriter, now: Date) => Promise<RunCounts>,
): Promise<"done" | "busy"> {
  const now = options.now();
  const id = startRun(options.db, vault.root, kind, now, options.pid ?? process.pid, options.log);
  if (id === null) return "busy";
  const writer = new TidyWriter(vault, now);
  let counts: RunCounts = ZERO;
  let error: string | null = null;
  try {
    counts = await work(writer, now);
  } catch (caught) {
    error = reasonOf(caught);
  }
  try {
    await writer.commit();
  } catch (caught) {
    error ??= reasonOf(caught);
  }
  counts = { ...counts, written: writer.written, proposals: writer.proposals };
  endRun(options.db, id, options.now(), counts, error);
  options.log(
    `vault ${kind}: ${String(counts.seen)} seen, ${String(counts.written)} written, ${String(counts.proposals)} proposals, ${String(counts.inputTokens + counts.outputTokens)} tokens${error === null ? "" : `, failed: ${error}`}`,
  );
  if (error !== null && kind === "tidy") {
    const wait = waitUntil(options.db, vault.root);
    if (wait !== null) options.log(`vault tidy waits until ${wait.toISOString()} after repeated failures`);
  }
  return "done";
}

function reasonOf(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return reason.length === 0 ? "unknown error" : reason;
}

export function startTidyJob(options: TidyOptions): { stop(): void } {
  let running: Promise<unknown> = Promise.resolve();
  let interval: NodeJS.Timeout | null = null;
  const tick = (): void => {
    running = running
      .then(() => tidyTick(options))
      .catch((error: unknown) => {
        options.log(`vault tidy failed: ${reasonOf(error)}`);
      });
  };
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, TIDY_EVERY_MS);
    interval.unref();
  }, TIDY_FIRST_MS);
  first.unref();
  return {
    stop: () => {
      clearTimeout(first);
      if (interval !== null) clearInterval(interval);
    },
  };
}
