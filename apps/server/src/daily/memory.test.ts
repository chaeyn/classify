import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLEANUP_DEFAULTS, cleanBotFolder } from "./memory.js";
import type { CleanupPolicy } from "./memory.js";

const NOW = new Date("2026-05-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function botFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-cleanup-"));
  dirs.push(dir);
  return dir;
}

function write(root: string, path: string, body: string, daysAgo: number): string {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
  const at = (NOW.getTime() - daysAgo * DAY_MS) / 1000;
  utimesSync(full, at, at);
  return full;
}

function policy(overrides: Partial<CleanupPolicy> = {}): CleanupPolicy {
  return { ...CLEANUP_DEFAULTS, ...overrides };
}

function plantProtected(root: string): string[] {
  return [
    write(root, "memory/profile.md", "profile", 400),
    write(root, "memory/facts.md", "facts", 400),
    write(root, "memory/sites/example.com.md", "site", 400),
    write(root, "work/notes.md", "work", 400),
    write(root, "artifacts/code/main.ts", "code", 400),
  ];
}

function expectProtected(root: string): void {
  for (const path of [
    "memory/profile.md",
    "memory/facts.md",
    "memory/sites/example.com.md",
    "work/notes.md",
    "artifacts/code/main.ts",
  ]) {
    expect(existsSync(join(root, path)), path).toBe(true);
  }
}

describe("cleanBotFolder", () => {
  it("removes cache files older than seven days and keeps newer ones", () => {
    const root = botFolder();
    const old = write(root, "artifacts/cache/a.bin", "old!", 30);
    const fresh = write(root, "artifacts/cache/b.bin", "new!", 1);

    const report = cleanBotFolder(root, NOW);

    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(report.removed).toBe(1);
    expect(report.bytes).toBe(4);
    expect(report.skipped).toEqual([]);
    expect(existsSync(join(root, "artifacts", "cache"))).toBe(true);
  });

  it("removes the oldest cache files first while over the byte cap", () => {
    const root = botFolder();
    const oldest = write(root, "artifacts/cache/1.bin", "aaaaaa", 3);
    const middle = write(root, "artifacts/cache/2.bin", "bbbbbb", 2);
    const newest = write(root, "artifacts/cache/3.bin", "cccccc", 1);

    const report = cleanBotFolder(root, NOW, policy({ cacheMaxBytes: 7 }));

    expect(existsSync(oldest)).toBe(false);
    expect(existsSync(middle)).toBe(false);
    expect(existsSync(newest)).toBe(true);
    expect(report.removed).toBe(2);
    expect(report.bytes).toBe(12);
  });

  it("keeps logs for fourteen days and drops the older ones", () => {
    const root = botFolder();
    const old = write(root, "artifacts/logs/old.log", "old", 20);
    const edge = write(root, "artifacts/logs/edge.log", "edge", 13);
    const fresh = write(root, "artifacts/logs/fresh.log", "fresh", 2);

    const report = cleanBotFolder(root, NOW, policy({ logsMaxBytes: 1_000 }));

    expect(existsSync(old)).toBe(false);
    expect(existsSync(edge)).toBe(true);
    expect(existsSync(fresh)).toBe(true);
    expect(report.removed).toBe(1);
  });

  it("removes nested cache directories once they are empty but keeps the area root", () => {
    const root = botFolder();
    write(root, "artifacts/cache/nested/deep/a.bin", "old", 40);
    write(root, "artifacts/cache/nested/kept/b.bin", "new", 1);

    cleanBotFolder(root, NOW);

    expect(existsSync(join(root, "artifacts", "cache", "nested", "deep"))).toBe(false);
    expect(existsSync(join(root, "artifacts", "cache", "nested", "kept", "b.bin"))).toBe(true);
    expect(existsSync(join(root, "artifacts", "cache"))).toBe(true);
  });

  it("removes episodic entries by the date in the name only when retention is a number", () => {
    const root = botFolder();
    const old = write(root, "memory/episodic/2026-01-01.md", "old", 1);
    const recent = write(root, "memory/episodic/2026-05-18.md", "recent", 200);
    const other = write(root, "memory/episodic/notes.md", "notes", 200);

    const off = cleanBotFolder(root, NOW, policy({ episodicRetentionDays: null }));
    expect(off.removed).toBe(0);
    expect(existsSync(old)).toBe(true);

    const report = cleanBotFolder(root, NOW, policy({ episodicRetentionDays: 30 }));

    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(report.removed).toBe(1);
  });

  it("keeps protected paths across every cleanup area", () => {
    const root = botFolder();
    plantProtected(root);
    write(root, "artifacts/cache/gone.bin", "x", 90);
    write(root, "artifacts/logs/gone.log", "x", 90);
    write(root, "memory/episodic/2020-01-01.md", "x", 90);

    const report = cleanBotFolder(root, NOW, policy({ episodicRetentionDays: 1 }));

    expect(report.removed).toBe(3);
    expectProtected(root);
  });

  it("skips a symlink without following it and leaves its target alone", () => {
    const root = botFolder();
    const target = write(root, "outside/target.bin", "keep me", 90);
    mkdirSync(join(root, "artifacts", "cache"), { recursive: true });
    symlinkSync(target, join(root, "artifacts", "cache", "link.bin"));

    const report = cleanBotFolder(root, NOW);

    expect(existsSync(target)).toBe(true);
    expect(report.skipped).toEqual(["artifacts/cache/link.bin"]);
    expect(report.removed).toBe(0);
  });

  it("skips a symlinked directory inside a cleanup area", () => {
    const root = botFolder();
    const outside = write(root, "outside/keep.bin", "keep me", 90);
    mkdirSync(join(root, "artifacts", "logs"), { recursive: true });
    symlinkSync(join(root, "outside"), join(root, "artifacts", "logs", "linked"));

    const report = cleanBotFolder(root, NOW);

    expect(existsSync(outside)).toBe(true);
    expect(report.skipped).toEqual(["artifacts/logs/linked"]);
  });

  it("skips an area that is itself a symlink", () => {
    const root = botFolder();
    const outside = write(root, "outside/old.bin", "keep me", 90);
    mkdirSync(join(root, "artifacts"), { recursive: true });
    symlinkSync(join(root, "outside"), join(root, "artifacts", "cache"));

    const report = cleanBotFolder(root, NOW);

    expect(existsSync(outside)).toBe(true);
    expect(report.removed).toBe(0);
    expect(report.skipped).toEqual(["artifacts/cache"]);
  });

  it("treats missing areas as nothing to do and writes no history", () => {
    const root = botFolder();

    const report = cleanBotFolder(root, NOW);

    expect(report).toEqual({ removed: 0, bytes: 0, skipped: [] });
    expect(existsSync(join(root, "history.log"))).toBe(false);
  });

  it("appends one history line per pass that removed something and none otherwise", () => {
    const root = botFolder();
    write(root, "artifacts/cache/a.bin", "aaaa", 30);

    cleanBotFolder(root, NOW);
    cleanBotFolder(root, NOW);

    const lines = readFileSync(join(root, "history.log"), "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe("2026-05-20T12:00:00.000Z cleanup removed=1 bytes=4");

    write(root, "artifacts/cache/b.bin", "bb", 30);
    cleanBotFolder(root, NOW);
    expect(readFileSync(join(root, "history.log"), "utf8").trimEnd().split("\n")).toHaveLength(2);
  });
});
