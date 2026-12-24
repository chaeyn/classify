import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { botFolder, contained } from "./paths.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-paths-"));
  dirs.push(dir);
  return dir;
}

describe("contained paths", () => {
  it("accepts a path inside the bot folder and rejects .. and a symlink out", () => {
    const dataDir = tempDir();
    const root = botFolder(dataDir, "bot-1");
    const outside = join(dataDir, "outside");
    mkdirSync(root, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(root, "note.txt"), "hi");
    expect(contained(join(root, "note.txt"), [root])).toBe(true);
    expect(contained(join(root, "new.txt"), [root])).toBe(true);
    expect(contained(`${root}/sub/../../outside`, [root])).toBe(false);

    symlinkSync(outside, join(root, "link"));
    expect(contained(join(root, "link"), [root])).toBe(false);
    expect(contained(join(root, "link", "file.txt"), [root])).toBe(false);

    symlinkSync(join(root, "note.txt"), join(root, "inside"));
    expect(contained(join(root, "inside"), [root])).toBe(true);

    writeFileSync(join(root, "..note.txt"), "hi");
    expect(contained(join(root, "..note.txt"), [root])).toBe(true);
  });

  it("does not treat a missing root as containing a path", () => {
    const dataDir = tempDir();
    const missing = botFolder(dataDir, "absent");
    expect(contained(join(missing, "note.txt"), [missing])).toBe(false);
  });
});
