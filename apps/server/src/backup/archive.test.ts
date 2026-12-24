import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractArchive, writeArchive, type ArchiveMember } from "./archive.js";

const LONG_DIR = `skills/synced/${"a".repeat(36)}_${"b".repeat(36)}/docx/scripts/office/schemas/${"c".repeat(60)}`;
const LONG_FILE = `${LONG_DIR}/${"d".repeat(245 - LONG_DIR.length - 1)}`;

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "classify-archive-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function source(name: string, text: string): string {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
}

function stage(name: string): string {
  const path = join(dir, name);
  mkdirSync(path);
  return path;
}

describe("archive", () => {
  it("round-trips a 245-character path and links as links", async () => {
    expect(LONG_FILE).toHaveLength(245);
    const longTarget = `/${"t".repeat(150)}/memory`;
    const members: ArchiveMember[] = [
      { kind: "directory", path: LONG_DIR, mode: 0o700 },
      { kind: "file", path: LONG_FILE, mode: 0o600, source: source("long.txt", "long-file\n") },
      { kind: "symlink", path: "bots/bot-1/memory", target: "/vault/Maru/Bot" },
      { kind: "symlink", path: `${LONG_DIR}/link`, target: longTarget },
    ];
    const file = join(dir, "out.tar");
    await writeArchive(file, members);

    const listing = execFileSync("tar", ["-tvf", file], { encoding: "utf8" });
    expect(listing).toContain(LONG_FILE);
    expect(listing).toContain(`bots/bot-1/memory -> /vault/Maru/Bot`);
    expect(listing).toContain(`${LONG_DIR}/link -> ${longTarget}`);

    const out = stage("out");
    await extractArchive(file, out, () => false);
    expect(readFileSync(join(out, LONG_FILE), "utf8")).toBe("long-file\n");
    expect(lstatSync(join(out, "bots", "bot-1", "memory")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(out, "bots", "bot-1", "memory"))).toBe("/vault/Maru/Bot");
    expect(readlinkSync(join(out, LONG_DIR, "link"))).toBe(longTarget);
  });

  it("restores an old ustar archive and a GNU long-name archive", async () => {
    const tree = stage("tree");
    mkdirSync(join(tree, LONG_DIR), { recursive: true });
    writeFileSync(join(tree, LONG_FILE), "gnu\n");
    writeFileSync(join(tree, "facts.md"), "ustar\n");

    const ustar = join(dir, "old.tar");
    execFileSync("tar", ["--format=ustar", "-cf", ustar, "-C", tree, "facts.md"]);
    const fromUstar = stage("from-ustar");
    await extractArchive(ustar, fromUstar, () => false);
    expect(readFileSync(join(fromUstar, "facts.md"), "utf8")).toBe("ustar\n");

    const gnu = join(dir, "gnu.tar");
    execFileSync("tar", ["--format=gnu", "-cf", gnu, "-C", tree, "."]);
    const fromGnu = stage("from-gnu");
    await extractArchive(gnu, fromGnu, () => false);
    expect(readFileSync(join(fromGnu, LONG_FILE), "utf8")).toBe("gnu\n");
  });

  it("skips a long path the caller leaves out", async () => {
    const file = join(dir, "skip.tar");
    await writeArchive(file, [
      { kind: "file", path: LONG_FILE, mode: 0o600, source: source("a.txt", "a\n") },
      { kind: "file", path: "kept.txt", mode: 0o600, source: source("b.txt", "b\n") },
    ]);
    const out = stage("out");
    await extractArchive(file, out, (path) => path === LONG_FILE);
    expect(existsSync(join(out, "skills"))).toBe(false);
    expect(readFileSync(join(out, "kept.txt"), "utf8")).toBe("b\n");
  });

  it("refuses to write through a link the archive made", async () => {
    const outside = stage("outside");
    const file = join(dir, "escape.tar");
    await writeArchive(file, [
      { kind: "symlink", path: "a", target: outside },
      { kind: "symlink", path: "a/b", target: "/etc" },
    ]);
    await expect(extractArchive(file, stage("out"), () => false)).rejects.toThrow("archive path escapes the stage");
    expect(existsSync(join(outside, "b"))).toBe(false);

    const shadow = join(dir, "shadow.tar");
    await writeArchive(shadow, [
      { kind: "symlink", path: "c", target: outside },
      { kind: "file", path: "c/evil", mode: 0o600, source: source("evil.txt", "evil\n") },
    ]);
    await expect(extractArchive(shadow, stage("out-2"), () => false)).rejects.toThrow();
    expect(existsSync(join(outside, "evil"))).toBe(false);
  });
});
