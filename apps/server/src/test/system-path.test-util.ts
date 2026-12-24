import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const SYSTEM_DIRS = ["/usr/bin", "/bin"];

let cached: string | undefined;

export function systemPath(): string {
  cached ??= [...SYSTEM_DIRS, ...tmuxDir()].join(delimiter);
  return cached;
}

function tmuxDir(): string[] {
  if (SYSTEM_DIRS.some((dir) => existsSync(join(dir, "tmux")))) return [];
  let found: string;
  try {
    found = execFileSync("sh", ["-c", "command -v tmux"], { encoding: "utf8", timeout: 5_000 }).trim();
  } catch {
    return [];
  }
  if (found === "" || !found.startsWith("/")) return [];
  const dir = mkdtempSync(join(tmpdir(), "classify-test-tools-"));
  symlinkSync(found, join(dir, "tmux"));
  process.once("exit", () => {
    rmSync(dir, { recursive: true, force: true });
  });
  return [dir];
}
