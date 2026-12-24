import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MethodError } from "../protocol/errors.js";
import { botFolder } from "../permissions/paths.js";
import { composeSystem } from "../loop/context.js";
import {
  deleteBotFile,
  listBotFiles,
  locateBotPath,
  provisionBotFolder,
  readBotFile,
  readTurnSources,
  removeBotFolder,
  writeBotFile,
} from "./files.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-files-"));
  dirs.push(dir);
  return dir;
}

describe("bot folder paths", () => {
  it("refuses a path that escapes the bot folder", async () => {
    const dataDir = tempDir();
    await provisionBotFolder(dataDir, "bot-1", "Bot");
    const outside = join(dataDir, "outside.txt");
    for (const path of ["../outside.txt", "/etc/passwd", "memory/../../outside.txt", "a\0b", "sub\\..\\outside.txt"]) {
      await expect(readBotFile(dataDir, "bot-1", path)).rejects.toMatchObject({
        code: "forbidden",
        message: "that path is outside the bot folder",
      });
      await expect(writeBotFile(dataDir, "bot-1", path, "nope", undefined)).rejects.toBeInstanceOf(MethodError);
    }
    expect(existsSync(outside)).toBe(false);
    expect(() => locateBotPath(dataDir, "absent", "../outside.txt")).toThrow(MethodError);
  });

  it("does not follow a symlink out of the bot folder", async () => {
    const dataDir = tempDir();
    await provisionBotFolder(dataDir, "bot-1", "Bot");
    const outside = join(dataDir, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(botFolder(dataDir, "bot-1"), "link"));
    await expect(writeBotFile(dataDir, "bot-1", "link/secret.txt", "nope", undefined)).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(existsSync(join(outside, "secret.txt"))).toBe(false);
    const listed = await listBotFiles(dataDir, "bot-1", undefined);
    expect(listed.map((file) => file.path)).not.toContain("link");
  });

  it("writes and reads only inside the folder", async () => {
    const dataDir = tempDir();
    await provisionBotFolder(dataDir, "bot-1", "Bot\nTwo");
    const instructions = readFileSync(join(botFolder(dataDir, "bot-1"), "instructions.md"), "utf8");
    expect(instructions).toBe("# Bot Two\n");
    await provisionBotFolder(dataDir, "bot-1", "Other");
    expect(readFileSync(join(botFolder(dataDir, "bot-1"), "instructions.md"), "utf8")).toBe("# Bot Two\n");
    expect(lstatSync(botFolder(dataDir, "bot-1")).mode & 0o777).toBe(0o700);

    const written = await writeBotFile(dataDir, "bot-1", "memory/facts.md", "The sky is green.", undefined);
    expect(written.path).toBe("memory/facts.md");
    expect(written.size).toBe(Buffer.byteLength("The sky is green."));
    const read = await readBotFile(dataDir, "bot-1", "memory/facts.md");
    expect(read.text).toBe("The sky is green.");
    const again = await writeBotFile(dataDir, "bot-1", "memory/facts.md", "The sky is green.", "2000-01-01T00:00:00.000Z");
    expect(again.modifiedAt).toBe(written.modifiedAt);
    await expect(
      writeBotFile(dataDir, "bot-1", "memory/facts.md", "A different fact.", "2000-01-01T00:00:00.000Z"),
    ).rejects.toMatchObject({ code: "conflict" });

    const names = (await listBotFiles(dataDir, "bot-1", "memory")).map((file) => file.path);
    expect(names).toContain("memory/facts.md");
    expect(names.some((name) => name.endsWith("/"))).toBe(false);
    await expect(deleteBotFile(dataDir, "bot-1", "memory")).rejects.toMatchObject({
      code: "invalid_params",
      message: "not a file",
    });
  });

  it("unlinks a bot-folder symlink and leaves the target", async () => {
    const dataDir = tempDir();
    const target = join(dataDir, "target");
    mkdirSync(target);
    writeFileSync(join(target, "keep.txt"), "keep");
    mkdirSync(join(dataDir, "bots"));
    symlinkSync(target, botFolder(dataDir, "bot-1"));
    await removeBotFolder(dataDir, "bot-1");
    expect(existsSync(botFolder(dataDir, "bot-1"))).toBe(false);
    expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("keep");
  });

  it("puts a facts file on the turn and reports a capped read", () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, "bots", "bot-1", "memory"), { recursive: true });
    mkdirSync(join(dataDir, "skills", "demo"), { recursive: true });
    writeFileSync(join(dataDir, "bots", "bot-1", "memory", "facts.md"), "f".repeat(256_001));
    writeFileSync(join(dataDir, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: A demo.\n---\nBODY-SENTINEL\n");
    const sources = readTurnSources(dataDir, "bot-1");
    expect(sources.facts.length).toBeLessThan(256_001);
    expect(sources.facts).not.toContain("BODY-SENTINEL");
    const system = composeSystem(sources);
    expect(system).toContain("f".repeat(100));
    expect(system).toContain("of more than");
    expect(system).toContain("# Skills\ndemo\nRead skill: to list what each one is for.");
    expect(system).not.toContain("A demo.");
    expect(system).not.toContain("BODY-SENTINEL");
  });

  it("adds the person's name to the profile section and omits it when unset", () => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, "profile.md"), "Likes short answers.\n");
    const named = readTurnSources(dataDir, "bot-1", "Test Person");
    expect(named.profile).toContain('"Test Person"');
    expect(named.profile).toContain("Likes short answers.");
    expect(composeSystem(named)).toContain("Test Person");
    expect(readTurnSources(dataDir, "bot-1").profile).toBe("Likes short answers.\n");
  });
});
