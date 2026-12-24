import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { insertMessage } from "../conversations/messages.js";
import { composeSystem } from "../loop/context.js";
import { readTurnSources } from "../bots/files.js";
import type { StoredToolCall } from "../loop/engine.js";
import { runTool } from "../tools/run.js";
import { applySkillChange, ensureShippedSkills, listSkills, readSkill, shippedSkillsRoot } from "./skills.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dirs: string[] = [];
const dbs: { close(): void }[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-skills-"));
  dirs.push(dir);
  return dir;
}

describe("skills", () => {
  it("lists a description and reads the body only when asked", async () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, "skills", "demo"), { recursive: true });
    writeFileSync(
      join(dataDir, "skills", "demo", "SKILL.md"),
      "---\nname: demo\ndescription: A short demo.\n---\nBODY-SENTINEL stays in the body.\n",
    );
    const listed = listSkills(dataDir);
    expect(listed).toEqual([{ name: "demo", description: "A short demo." }]);
    expect(listed[0]?.description).not.toContain("BODY-SENTINEL");
    const system = composeSystem({ ...readTurnSources(dataDir, "bot-1"), brief: "", decisions: "" });
    expect(system).toContain("# Skills\ndemo\nRead skill: to list what each one is for.");
    expect(system).not.toContain("A short demo.");
    expect(system).not.toContain("BODY-SENTINEL");
    expect(readSkill(dataDir, "demo")).toContain("BODY-SENTINEL");

    const database = join(dataDir, "maru.db");
    const db = openDatabase(database);
    dbs.push(db);
    migrate(db);
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const turnId = randomUUID();
    const messageId = randomUUID();
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    ).run(turnId, conversation.id, NOW);
    insertMessage(db, {
      id: messageId,
      conversationId: conversation.id,
      kind: "step",
      authorBotId: "bot-1",
      turnId,
      text: "",
      data: {
        tool: "read",
        status: "running",
        summary: "",
        narration: null,
        callId: "call-1",
        arguments: JSON.stringify({ path: "skill:demo" }),
        batch: "batch-1",
      },
      createdAt: NOW,
      unread: false,
    });
    const call: StoredToolCall = {
      id: "call-1",
      name: "read",
      arguments: JSON.stringify({ path: "skill:demo" }),
      botId: "bot-1",
      conversationId: conversation.id,
      turnId,
      messageId,
      signal: new AbortController().signal,
    };
    const used = await runTool({ db, dataDir }, call);
    expect(used.status).toBe("done");
    expect(used.text).toContain("BODY-SENTINEL");

    const plainId = randomUUID();
    insertMessage(db, {
      id: plainId,
      conversationId: conversation.id,
      kind: "step",
      authorBotId: "bot-1",
      turnId,
      text: "",
      data: {
        tool: "read",
        status: "running",
        summary: "",
        narration: null,
        callId: "call-2",
        arguments: JSON.stringify({ path: "instructions.md" }),
        batch: "batch-1",
      },
      createdAt: NOW,
      unread: false,
    });
    mkdirSync(join(dataDir, "bots", "bot-1"), { recursive: true });
    writeFileSync(join(dataDir, "bots", "bot-1", "instructions.md"), "Be brief.\n");
    const plain = await runTool(
      { db, dataDir },
      { ...call, id: "call-2", arguments: JSON.stringify({ path: "instructions.md" }), messageId: plainId },
    );
    expect(plain.text).toBe("Be brief.");
    expect(plain.text).not.toContain("BODY-SENTINEL");
  });

  it("lists every skill with its full description in name order for read skill:", async () => {
    const dataDir = tempDir();
    const long = `Prepare the ${"weekly ".repeat(40)}notes.`.replace(/\s+/gu, " ").trim();
    mkdirSync(join(dataDir, "skills", "zeta"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "zeta", "SKILL.md"), "---\nname: zeta\ndescription: Uses zeta.\n---\nZETA-BODY\n");
    mkdirSync(join(dataDir, "skills", "alpha"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "alpha", "SKILL.md"), `---\nname: alpha\ndescription: ${long}\n---\nALPHA-BODY\n`);
    const db = openDatabase(join(dataDir, "maru.db"));
    dbs.push(db);
    migrate(db);
    createBot(db, { id: "bot-1", name: "Bot" }, NOW);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const turnId = randomUUID();
    const messageId = randomUUID();
    db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
       VALUES (?, ?, 'user', 'running', ?, '[]')`,
    ).run(turnId, conversation.id, NOW);
    const args = JSON.stringify({ path: "skill:" });
    insertMessage(db, {
      id: messageId,
      conversationId: conversation.id,
      kind: "step",
      authorBotId: "bot-1",
      turnId,
      text: "",
      data: {
        tool: "read",
        status: "running",
        summary: "",
        narration: null,
        callId: "call-1",
        arguments: args,
        batch: "batch-1",
      },
      createdAt: NOW,
      unread: false,
    });
    const listed = await runTool(
      { db, dataDir },
      {
        id: "call-1",
        name: "read",
        arguments: args,
        botId: "bot-1",
        conversationId: conversation.id,
        turnId,
        messageId,
        signal: new AbortController().signal,
      },
    );
    expect(listed.status).toBe("done");
    expect(listed.text).toBe(`\`alpha\`: ${long}\n\`zeta\`: Uses zeta.`);
    expect(listed.text).not.toContain("ALPHA-BODY");
  });

  it("links shipped skills without replacing a skill the data directory already has", () => {
    expect(shippedSkillsRoot()).not.toBeNull();
    const dataDir = tempDir();
    mkdirSync(join(dataDir, "skills", "mine"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: Custom copy.\n---\nCUSTOM-BODY\n");
    ensureShippedSkills(dataDir);
    expect(listSkills(dataDir).find((skill) => skill.name === "mine")?.description).toBe("Custom copy.");
    expect(readSkill(dataDir, "mine")).toContain("CUSTOM-BODY");
    expect(listSkills(dataDir).some((skill) => skill.name === "classify")).toBe(true);
    expect(readSkill(dataDir, "classify")).toContain("name: classify");
    expect(listSkills(dataDir).some((skill) => skill.name === "maru")).toBe(false);
    expect(readSkill(dataDir, "maru")).toContain("name: classify");
    expect(listSkills(dataDir).some((skill) => skill.name === "jobs")).toBe(true);
    expect(readSkill(dataDir, "jobs")).toContain("name: jobs");
    expect(listSkills(dataDir).some((skill) => skill.name === "maru-jobs")).toBe(false);
    expect(readSkill(dataDir, "maru-jobs")).toContain("name: jobs");
    expect(listSkills(dataDir).some((skill) => skill.name === "visualize")).toBe(true);
    expect(readSkill(dataDir, "visualize")).toContain("name: visualize");
    expect(listSkills(dataDir).some((skill) => skill.name === "maru-brief")).toBe(false);
  });

  it("links the visualize skill into a fresh data directory without replacing a user's own copy", () => {
    const fresh = tempDir();
    ensureShippedSkills(fresh);
    expect(listSkills(fresh).some((skill) => skill.name === "visualize")).toBe(true);
    expect(readSkill(fresh, "visualize")).toContain("name: visualize");
    const own = tempDir();
    mkdirSync(join(own, "skills", "visualize"), { recursive: true });
    writeFileSync(
      join(own, "skills", "visualize", "SKILL.md"),
      "---\nname: visualize\ndescription: Custom copy.\n---\nCUSTOM-VISUALIZE\n",
    );
    ensureShippedSkills(own);
    expect(listSkills(own).find((skill) => skill.name === "visualize")?.description).toBe("Custom copy.");
    expect(readSkill(own, "visualize")).toContain("CUSTOM-VISUALIZE");
  });

  it("resolves old plugin skill names to the new names and falls back to literal old folders", () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, "skills", "brief"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "brief", "SKILL.md"), "---\nname: brief\n---\nBRIEF-BODY\n");
    mkdirSync(join(dataDir, "skills", "maru-mail-send"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "maru-mail-send", "SKILL.md"), "---\nname: maru-mail-send\n---\nOLD-BODY\n");
    expect(readSkill(dataDir, "maru-brief")).toContain("BRIEF-BODY");
    expect(readSkill(dataDir, "maru-mail-send")).toContain("OLD-BODY");
    mkdirSync(join(dataDir, "skills", "mail-send"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "mail-send", "SKILL.md"), "---\nname: mail-send\n---\nMAIL-BODY\n");
    expect(readSkill(dataDir, "maru-mail-send")).toContain("MAIL-BODY");
    expect(listSkills(dataDir).map((skill) => skill.name)).toEqual(["brief", "mail-send"]);
  });

  it("falls back to a literal maru skill only when classify is missing", () => {
    const dataDir = tempDir();
    mkdirSync(join(dataDir, "skills", "maru"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "maru", "SKILL.md"), "---\nname: maru\n---\nCUSTOM-MARU\n");
    expect(readSkill(dataDir, "maru")).toContain("CUSTOM-MARU");
  });

  it("removes a link to a skill that is no longer shipped and keeps other links", () => {
    const shipped = shippedSkillsRoot();
    if (shipped === null) throw new Error("shipped skills missing");
    const dataDir = tempDir();
    const elsewhere = tempDir();
    mkdirSync(join(dataDir, "skills"), { recursive: true });
    symlinkSync(join(shipped, "no-longer-shipped"), join(dataDir, "skills", "no-longer-shipped"));
    symlinkSync(join(elsewhere, "gone"), join(dataDir, "skills", "own-link"));
    ensureShippedSkills(dataDir);
    expect(() => lstatSync(join(dataDir, "skills", "no-longer-shipped"))).toThrow();
    expect(lstatSync(join(dataDir, "skills", "own-link")).isSymbolicLink()).toBe(true);
  });
});

function skillFile(name: string, steps = "Steps.\n"): string {
  return `---\nname: ${name}\ndescription: Use when testing.\n---\n${steps}`;
}

describe("skill write path", () => {
  it("refuses links, user skills, and changed files", () => {
    const f = { dataDir: tempDir() };
    mkdirSync(join(f.dataDir, "skills", "mine"), { recursive: true });
    writeFileSync(join(f.dataDir, "skills", "mine", "SKILL.md"), skillFile("mine"));
    const target = tempDir();
    writeFileSync(join(target, "SKILL.md"), skillFile("linked"));
    symlinkSync(target, join(f.dataDir, "skills", "linked"));

    expect(applySkillChange(f.dataDir, { kind: "update", name: "linked", content: "x", baseHash: "" }, { version: 1, hash: "" }, 2)).toEqual({
      ok: false,
      reason: "link",
    });
    expect(applySkillChange(f.dataDir, { kind: "update", name: "mine", content: "x", baseHash: "" }, null, 1)).toEqual({
      ok: false,
      reason: "not-owned",
    });
    expect(applySkillChange(f.dataDir, { kind: "create", name: "mine", content: "x" }, null, 1)).toEqual({ ok: false, reason: "exists" });
    const made = applySkillChange(f.dataDir, { kind: "create", name: "fresh", content: skillFile("fresh") }, null, 1);
    if (!made.ok) throw new Error("create failed");
    expect(
      applySkillChange(f.dataDir, { kind: "update", name: "fresh", content: "y", baseHash: "other" }, { version: 1, hash: made.hash }, 2),
    ).toEqual({ ok: false, reason: "changed" });
    const updated = applySkillChange(
      f.dataDir,
      { kind: "update", name: "fresh", content: skillFile("fresh", "v2\n"), baseHash: made.hash },
      { version: 1, hash: made.hash },
      2,
    );
    expect(updated.ok).toBe(true);
    expect(readFileSync(join(f.dataDir, "skill-versions", "fresh", "1.md"), "utf8")).toBe(skillFile("fresh"));
    expect(readFileSync(join(f.dataDir, "skill-versions", "fresh", "2.md"), "utf8")).toBe(skillFile("fresh", "v2\n"));
    expect(readFileSync(join(target, "SKILL.md"), "utf8")).toBe(skillFile("linked"));
  });
});
