import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const CLASSIFY_AUTHOR = "Classify";

const IDENTITY = ["-c", `user.name=${CLASSIFY_AUTHOR}`, "-c", "user.email=classify@classify.invalid", "-c", "commit.gpgsign=false"];
const TIMEOUT_MS = 30_000;
const HISTORY_DEPTH = 20;

interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type RunGit = (root: string, args: readonly string[]) => Promise<GitResult>;

export function systemGit(env: NodeJS.ProcessEnv = process.env): RunGit {
  return (root, args) =>
    new Promise((resolve) => {
      execFile(
        "git",
        ["--literal-pathspecs", "-C", root, ...IDENTITY, ...args],
        { env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          resolve({ ok: error === null, stdout, stderr });
        },
      );
    });
}

export async function insideRepository(git: RunGit, root: string): Promise<boolean> {
  const result = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.stdout.trim() === "true";
}

export async function initRepository(git: RunGit, root: string): Promise<boolean> {
  if (!(await git(root, ["init", "-q"])).ok) return false;
  await git(root, ["add", "-A"]);
  const committed = await git(root, ["commit", "-q", "--no-verify", "--allow-empty", "-m", "Start the vault"]);
  return committed.ok;
}

function authorLine(name: string): string {
  const clean = name.replace(/[<>\r\n]/gu, " ").replace(/\s+/gu, " ").trim();
  return `${clean.length === 0 ? CLASSIFY_AUTHOR : clean} <bot@classify.invalid>`;
}

export class Committer {
  private queue: Promise<void> = Promise.resolve();

  private readonly git: RunGit;
  private readonly root: string;
  private readonly log: (message: string) => void;

  constructor(git: RunGit, root: string, log: (message: string) => void) {
    this.git = git;
    this.root = root;
    this.log = log;
  }

  commit(paths: readonly string[], author: string, message: string): Promise<void> {
    const run = async (): Promise<void> => {
      const changed = await this.changed(paths);
      if (changed.length === 0) return;
      const added = await this.git(this.root, ["add", "-A", "--", ...changed]);
      if (!added.ok) {
        this.log(`git add failed: ${added.stderr.trim()}`);
        return;
      }
      const committed = await this.git(this.root, [
        "commit",
        "-q",
        "--no-verify",
        `--author=${authorLine(author)}`,
        "-m",
        message,
        "--",
        ...changed,
      ]);
      if (!committed.ok && !/nothing|no changes/u.test(`${committed.stdout}${committed.stderr}`)) {
        this.log(`git commit failed: ${committed.stderr.trim()}`);
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  idle(): Promise<void> {
    return this.queue;
  }

  async diffSince(path: string, matches: (text: string) => boolean): Promise<string | null> {
    await this.queue;
    const log = await this.git(this.root, ["log", `-n${String(HISTORY_DEPTH)}`, "--format=%H", "--", path]);
    if (!log.ok) return null;
    for (const commit of log.stdout.split("\n").filter((line) => line.length > 0)) {
      const shown = await this.git(this.root, ["show", `${commit}:./${path}`]);
      if (!shown.ok || !matches(shown.stdout)) continue;
      const diff = await this.git(this.root, ["diff", "--no-color", "--no-ext-diff", "-U2", commit, "--", path]);
      if (!diff.ok) return null;
      const at = diff.stdout.indexOf("\n@@");
      return at < 0 ? null : diff.stdout.slice(at + 1);
    }
    return null;
  }

  private async changed(paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const listed = await this.git(this.root, ["ls-files", "-z", "--", ...paths]);
    const tracked = new Set(listed.ok ? listed.stdout.split("\0").filter((item) => item.length > 0) : []);
    return paths.filter((path) => tracked.has(path) || existsSync(join(this.root, path)));
  }
}
