import { createHash } from "node:crypto";
import { posix } from "node:path";
import { remotePath, type RunsSource } from "@chaeyn/maru-runner";
import { MethodError } from "../protocol/errors.js";

export type WorktreeOutcome =
  | { readonly created: true; readonly folder: string; readonly branch: string }
  | { readonly created: false };

export async function createWorkerWorktree(source: RunsSource, folder: string, workerId: string): Promise<WorktreeOutcome> {
  const probe = await source.exec(`git -C ${remotePath(folder)} rev-parse --show-toplevel 2>/dev/null || true`);
  if (!probe.ok) throw new MethodError("unavailable", probe.problem);
  const root = probe.stdout.trim();
  if (root === "") return { created: false };
  const place = worktreePlace(root, workerId);
  const added = await source.exec(
    `git -C ${remotePath(root)} worktree add -b ${remotePath(place.branch)} ${remotePath(place.folder)} HEAD 2>&1`,
  );
  if (!added.ok) {
    const lines = added.stdout.trim().split("\n").filter((line) => line !== "");
    const detail = lines.at(-1) ?? added.problem;
    throw new MethodError("unavailable", `could not create a git worktree in ${place.folder}: ${detail}`);
  }
  return { created: true, ...place };
}

export function worktreePlace(root: string, workerId: string): { readonly folder: string; readonly branch: string } {
  const name = worktreeName(workerId);
  return { folder: posix.join(posix.dirname(root), "wt", name), branch: `worker/${name}` };
}

function worktreeName(workerId: string): string {
  const safe = workerId
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+|[.-]+$/g, "");
  return safe === "" ? createHash("sha256").update(workerId).digest("hex").slice(0, 16) : safe;
}
