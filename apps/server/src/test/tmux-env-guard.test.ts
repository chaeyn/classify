import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// A test that builds a tmux env from process.env must drop TMUX and TMUX_PANE
// (runEnvOf does). Otherwise, run inside tmux, its tmux calls reach the real
// server, and a cleanup kill-server ends every session on it (issue #1930).
const ROOT = join(import.meta.dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.test(-util)?\.ts$/.test(name) ? [path] : [];
  });
}

describe("tmux env in tests", () => {
  it("never spreads process.env next to TMUX_TMPDIR without runEnvOf", () => {
    const offenders = files(ROOT).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line, index) => ({
          line,
          at: `${relative(ROOT, path)}:${String(index + 1)}`,
        }))
        .filter(
          ({ line }) =>
            /\.\.\.process\.env\b.*TMUX_TMPDIR/.test(line) &&
            !line.includes("runEnvOf"),
        )
        .map(({ at }) => at),
    );
    expect(offenders).toEqual([]);
  });
});
