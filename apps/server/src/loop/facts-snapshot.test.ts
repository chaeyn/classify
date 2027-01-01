import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { provisionBotFolder, writeMemoryText } from "../bots/files.js";
import { migrate, openDatabase } from "../db/database.js";
import { botMemoryFolder, teamMemoryFolder } from "../permissions/paths.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { insertMemoryRecord, updateMemoryRecord } from "../memory/records.js";
import { BOT, openWorld, WORLD_NOW, writeFacts, type World } from "../memory/world.test-util.js";
import { composeSystem, VAULT_READ_RULES } from "./context.js";
import { MEMORY_DELTA_CAP, MEMORY_DELTA_HEADER, memoryDeltaNote, sessionNotePosition, sessionSources, teamMemoryNote } from "./facts-snapshot.js";

const homes: string[] = [];

afterEach(() => {
  removeTempDirs();
  for (const folder of homes.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function system(world: World): string {
  return composeSystem(sessionSources(world.db, world.dataDir, BOT, world.main));
}

describe("sessionSources", () => {
  it("resets the work position after an edit, removal or compaction", async () => {
    const world = await openWorld();
    system(world);
    function position(work: string, ...texts: string[]) {
      return sessionNotePosition(world.db, world.main, "work", work, texts.map((text) => ({ role: "user", text })));
    }
    expect(position("Draft", "one")).toBe(1);
    expect(position("Draft", "one", "two")).toBe(1);
    expect(position("Draft", "edited", "two")).toBe(2);
    expect(position("", "edited", "two")).toBeUndefined();
    expect(position("Draft", "edited", "two", "three")).toBe(3);
    world.db.prepare("UPDATE conversations SET summarized_through_seq = 1 WHERE id = ?").run(world.main);
    system(world);
    expect(position("Draft", "edited", "two", "three", "four")).toBe(4);
  });

  it("resets a bot reminder independently of ongoing work and checks its anchor", async () => {
    const world = await openWorld();
    system(world);
    const position = (kind: "work" | "botReply", note: string, ...texts: string[]) =>
      sessionNotePosition(world.db, world.main, kind, note, texts.map((text) => ({ role: "user", text })));
    expect(position("work", "Draft", "one")).toBe(1);
    expect(position("botReply", "Reply", "one", "two")).toBe(2);
    expect(position("botReply", "Reply", "one", "two", "three")).toBe(2);
    expect(position("botReply", "Reply", "one", "edited", "three")).toBe(3);
    expect(position("botReply", "", "one", "edited", "three")).toBeUndefined();
    expect(position("work", "Draft", "one", "edited", "three")).toBe(1);
    expect(position("botReply", "Reply", "one", "edited", "three", "four")).toBe(4);
  });

  it("keeps the Facts section of one session the same after the file changes", async () => {
    const world = await openWorld();
    writeFacts(world, "Uses tea (as of 2026-11-01)\n");
    const first = system(world);
    expect(first).toContain("Uses tea");
    writeFacts(world, "Uses tea (as of 2026-11-01)\nLikes hiking (as of 2026-12-01)\n");
    expect(system(world)).toBe(first);
    expect(system(world)).not.toContain("hiking");
  });

  it("shows the new file after compaction moves the session on", async () => {
    const world = await openWorld();
    writeFacts(world, "Uses tea (as of 2026-11-01)\n");
    system(world);
    writeFacts(world, "Uses tea (as of 2026-11-01)\nLikes hiking (as of 2026-12-01)\n");
    world.db.prepare("UPDATE conversations SET summarized_through_seq = 4 WHERE id = ?").run(world.main);
    expect(system(world)).toContain("Likes hiking");
  });

  it("keeps a separate snapshot for each conversation", async () => {
    const world = await openWorld();
    writeFacts(world, "Uses tea (as of 2026-11-01)\n");
    system(world);
    writeFacts(world, "Uses coffee (as of 2026-12-01)\n");
    const other = composeSystem(sessionSources(world.db, world.dataDir, BOT, "another-conversation"));
    expect(other).toContain("Uses coffee");
  });

  it("adds the over-cap line, never cuts the file, and keeps the line for the whole session", async () => {
    const world = await openWorld();
    const lines = Array.from({ length: 400 }, (_, index) => `Fact number ${String(index).padStart(3, "0")} of the long list (as of 2026-11-01)`);
    const text = `${lines.join("\n")}\n`;
    expect(text.length).toBeGreaterThan(12_000);
    expect(writeMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md", text)).toBe(true);
    const first = system(world);
    expect(first).toContain("facts.md is over its cap; consolidate it.");
    writeFacts(world, "Short (as of 2026-12-01)\n");
    expect(system(world)).toBe(first);
  });
});

describe("structured memory snapshot and delta note", () => {
  it("snapshots pinned and newest bot/global records, keeps the system prompt stable, and notes new records in the delta", async () => {
    const world = await openWorld();
    insertMemoryRecord(world.db, {
      id: "mem_0000000000000001",
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Uses tea.",
      pinned: true,
      admission: "auto_safe",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    });
    insertMemoryRecord(world.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "preference",
      summary: "Owner-wide release cadence is weekly.",
      createdAt: "2026-11-02T00:00:00.000Z",
      updatedAt: "2026-11-02T00:00:00.000Z",
    });
    const first = system(world);
    expect(first).toContain("Uses tea.");
    expect(first).toContain("Owner-wide release cadence is weekly.");
    expect(memoryDeltaNote(world.db, world.main)).toBe("");

    const added = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Likes hiking.",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(system(world)).toBe(first);
    const delta = memoryDeltaNote(world.db, world.main);
    expect(delta).toBe(`${MEMORY_DELTA_HEADER}\n+ added [${added.id}] Likes hiking.`);
    expect(system(world)).toBe(first);

    const later = composeSystem(sessionSources(world.db, world.dataDir, BOT, world.main));
    expect(later).toBe(first);
    expect(memoryDeltaNote(world.db, world.main)).toBe(delta);

    world.db.prepare("UPDATE conversations SET summarized_through_seq = 4 WHERE id = ?").run(world.main);
    expect(system(world)).toContain("Likes hiking.");
    expect(memoryDeltaNote(world.db, world.main)).toBe("");
  });

  it("marks corrected and retired records and stays within the 400-character cap", async () => {
    const world = await openWorld();
    const old = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      summary: "Staging host is heron-box.",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    });
    const retired = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Old vendor is Blue Fern.",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    });
    system(world);
    const corrected = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      summary: "Staging host is otter-box.",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    updateMemoryRecord(world.db, old.id, {
      status: "superseded",
      supersededBy: corrected.id,
      retireReason: "superseded",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    updateMemoryRecord(world.db, retired.id, {
      status: "retired",
      retireReason: "user_asked",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const delta = memoryDeltaNote(world.db, world.main);
    expect(delta).toContain(`~ corrected [${corrected.id}] Staging host is otter-box.`);
    expect(delta).toContain(`- retired [${retired.id}] Old vendor is Blue Fern.`);
    expect(delta).not.toContain(old.id);

    const fresh = await openWorld();
    for (let index = 0; index < 20; index += 1) {
      insertMemoryRecord(fresh.db, {
        scopeKind: "bot",
        scopeRef: BOT,
        botId: BOT,
        kind: "fact",
        summary: `Record ${String(index)} ${"long summary ".repeat(12)}`,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      });
    }
    system(fresh);
    for (let index = 20; index < 40; index += 1) {
      insertMemoryRecord(fresh.db, {
        scopeKind: "bot",
        scopeRef: BOT,
        botId: BOT,
        kind: "fact",
        summary: `Record ${String(index)} ${"added line ".repeat(14)}`,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      });
    }
    const capped = memoryDeltaNote(fresh.db, fresh.main);
    expect(capped.startsWith(MEMORY_DELTA_HEADER)).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(MEMORY_DELTA_CAP);
    expect(capped.split("\n").length).toBeGreaterThan(1);
  });

  it("falls back to legacy facts.md with no records and keeps pinned records above newest ones", async () => {
    const world = await openWorld();
    writeFacts(world, "Legacy fact stays (as of 2026-11-01)\n");
    expect(system(world)).toContain("Legacy fact stays");
    const pinned = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "procedure",
      summary: "Pinned rule applies to every deploy.",
      pinned: true,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    });
    for (let index = 0; index < 40; index += 1) {
      insertMemoryRecord(world.db, {
        scopeKind: "bot",
        scopeRef: BOT,
        botId: BOT,
        kind: "fact",
        summary: `${String(index).padStart(2, "0")} ${"filler detail ".repeat(18)}`,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: `2026-11-${String((index % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      });
    }
    const snapshot = composeSystem(sessionSources(world.db, world.dataDir, BOT, "another-conversation"));
    expect(snapshot).toContain(pinned.summary);
    expect(snapshot).toContain("19 filler detail");
    expect(snapshot).not.toContain("00 filler detail");
    expect(snapshot).not.toContain("Legacy fact stays");
  });

  it("takes a fresh snapshot after a restart", async () => {
    const file = tempDatabaseFile();
    const dataDir = dirname(file);
    const first = openDatabase(file);
    migrate(first);
    createBot(first, { id: BOT, name: "Scout" }, WORLD_NOW);
    await provisionBotFolder(dataDir, BOT, "Scout");
    const main = listBots(first).conversations.find((item) => item.bot === BOT && item.kind === "main")?.id;
    if (main === undefined) throw new Error("no conversation");
    composeSystem(sessionSources(first, dataDir, BOT, main));
    const added = insertMemoryRecord(first, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Saved before restart.",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(memoryDeltaNote(first, main)).toContain(`+ added [${added.id}] Saved before restart.`);
    first.close();

    const second = openDatabase(file);
    const restarted = composeSystem(sessionSources(second, dataDir, BOT, main));
    expect(restarted).toContain("Saved before restart.");
    expect(memoryDeltaNote(second, main)).toBe("");
    second.close();
  });
});

describe("the Vault section", () => {
  function withNotes(world: World): void {
    world.db.prepare("INSERT INTO connectors (id, title, transport, url, auth) VALUES ('documents', 'Documents', 'http', 'http://example.com/mcp', 'none')").run();
    world.db.prepare("INSERT INTO connections (id, connector_id, label, state, created_at) VALUES ('documents-main', 'documents', 'main', 'connected', '2026-12-01T09:00:00.000Z')").run();
  }

  function homeAt(world: World, text: string | null): void {
    withNotes(world);
    const root = mkdtempSync(join(tmpdir(), "classify-home-"));
    homes.push(root);
    if (text !== null) writeFileSync(join(root, "Home.md"), text);
    world.db.prepare("INSERT INTO settings (key, value) VALUES ('vault.path', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(root));
  }

  function editHome(world: World, text: string): void {
    const row = world.db.prepare("SELECT value FROM settings WHERE key = 'vault.path'").get() as { value: string };
    writeFileSync(join(JSON.parse(row.value) as string, "Home.md"), text);
  }

  it("holds Home.md and the read rules, and stays the same for the session after Home.md changes", async () => {
    const world = await openWorld();
    homeAt(world, "# Home\nActive: Launch plan\n");
    const first = system(world);
    expect(first).toContain("# Vault\n# Home\nActive: Launch plan");
    expect(first).toContain(VAULT_READ_RULES);
    editHome(world, "# Home\nActive: Garden\n");
    expect(system(world)).toBe(first);
  });

  it("shows the new Home.md after compaction moves the session on", async () => {
    const world = await openWorld();
    homeAt(world, "Active: Launch plan\n");
    system(world);
    editHome(world, "Active: Garden\n");
    world.db.prepare("UPDATE conversations SET summarized_through_seq = 4 WHERE id = ?").run(world.main);
    expect(system(world)).toContain("Active: Garden");
  });

  it("cuts Home.md at 2 000 characters", async () => {
    const world = await openWorld();
    homeAt(world, `${"a".repeat(2_000)} ${"ZQX".repeat(40)}`);
    const text = system(world);
    expect(text).toContain("a".repeat(2_000));
    expect(text).not.toContain("ZQX");
  });

  it("leaves the front matter of a Home.md the tidy job wrote out of the section", async () => {
    const world = await openWorld();
    homeAt(world, "---\nmaru: tidy\n---\nActive: Launch plan\n");
    const text = system(world);
    expect(text).toContain("# Vault\nActive: Launch plan");
    expect(text).not.toContain("maru: tidy");
  });

  it("keeps the rules but omits an empty Home.md", async () => {
    const world = await openWorld();
    homeAt(world, "");
    const text = system(world);
    expect(text).toContain(VAULT_READ_RULES);
    expect(text).not.toContain("# Vault");
  });

  it("gives a bot with no notes connector neither the section nor the rules", async () => {
    const world = await openWorld();
    const root = mkdtempSync(join(tmpdir(), "classify-home-"));
    homes.push(root);
    writeFileSync(join(root, "Home.md"), "Active: Launch plan\n");
    world.db.prepare("INSERT INTO settings (key, value) VALUES ('vault.path', ?)").run(JSON.stringify(root));
    const text = system(world);
    expect(text).not.toContain("# Vault");
    expect(text).not.toContain(VAULT_READ_RULES);
  });

  it("never reads a Home.md that is a link to another file", async () => {
    const world = await openWorld();
    const root = mkdtempSync(join(tmpdir(), "classify-home-"));
    homes.push(root);
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "outside secret");
    mkdirSync(join(root, "vault"));
    symlinkSync(outside, join(root, "vault", "Home.md"));
    world.db.prepare("INSERT INTO settings (key, value) VALUES ('vault.path', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(join(root, "vault")));
    expect(system(world)).not.toContain("outside secret");
  });
});

describe("the Team memory section", () => {
  function writeRules(world: World, text: string): void {
    expect(writeMemoryText(teamMemoryFolder(world.dataDir, "team-1"), "facts.md", text)).toBe(true);
  }

  function systemOf(world: World, conversationId: string, botId = BOT): string {
    return composeSystem(sessionSources(world.db, world.dataDir, botId, conversationId));
  }

  const RULES_INTRO =
    "Rules the person set for this team. Follow them. When rules conflict, the order is Instructions, these rules, Soul, Facts. When the person sets, changes, or drops a rule for the team, run classify team memory add, edit, or rm. Keep these rules out of files, commits, and messages outside the team.";

  it("appears in a team conversation and its seat, and never in a 1:1 or quick chat", async () => {
    const world = await openWorld();
    writeRules(world, "- Keep standup notes to one line (as of 2026-11-20)\n");
    world.db
      .prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES ('quick-1', ?, 'quick', ?)")
      .run(BOT, "2026-12-01T09:00:00.000Z");
    const team = systemOf(world, "team-1", "lead");
    const seat = systemOf(world, world.seat);
    const main = systemOf(world, world.main);
    const quick = systemOf(world, "quick-1");
    for (const text of [team, seat]) {
      expect(text).toContain(`# Team memory\n${RULES_INTRO}\n\n- Keep standup notes to one line (as of 2026-11-20)`);
      expect(text.indexOf("# Connectors")).toBeGreaterThan(-1);
      expect(text.indexOf("# Connectors")).toBeLessThan(text.indexOf("# Team memory"));
    }
    for (const text of [main, quick]) {
      expect(text).not.toContain("# Team memory");
      expect(text).not.toContain("Keep standup notes to one line");
      expect(text).not.toContain(RULES_INTRO);
    }
  });

  it("tells a team with no rules how to add one", async () => {
    const world = await openWorld();
    expect(systemOf(world, "team-1", "lead")).toContain(
      "# Team memory\nNo rules yet. When the person sets a rule for the team, run classify team memory add.",
    );
  });

  it("keeps the system prompt the same when a rule changes, notes the change, and takes a new snapshot after compaction", async () => {
    const world = await openWorld();
    writeRules(world, "- Keep standup notes to one line (as of 2026-11-20)\n");
    const first = systemOf(world, world.seat);
    expect(first).toContain("Keep standup notes to one line");
    expect(teamMemoryNote(world.db, world.dataDir, world.seat)).toBe("");
    writeRules(world, "- Keep standup notes to three lines (as of 2026-12-01)\n");
    expect(systemOf(world, world.seat)).toBe(first);
    const note = teamMemoryNote(world.db, world.dataDir, world.seat);
    expect(note).toContain("# Team memory, changed");
    expect(note).toContain("Removed:\n- Keep standup notes to one line (as of 2026-11-20)");
    expect(note).toContain("Added:\n- Keep standup notes to three lines (as of 2026-12-01)");
    world.db.prepare("UPDATE conversations SET summarized_through_seq = 4 WHERE id = ?").run(world.seat);
    const next = systemOf(world, world.seat);
    expect(next).toContain("Keep standup notes to three lines");
    expect(next).not.toContain("Keep standup notes to one line");
    expect(teamMemoryNote(world.db, world.dataDir, world.seat)).toBe("");
  });

  it("carries the section instead of a diff longer than it", async () => {
    const world = await openWorld();
    const rules = Array.from(
      { length: 12 },
      (_unused, index) => `- Team rule ${String(index + 1)} keeps the weekly notes short and dated (as of 2026-11-${String(index + 1).padStart(2, "0")})`,
    ).join("\n");
    writeRules(world, `${rules}\n`);
    systemOf(world, world.seat);
    writeRules(world, "");
    const note = teamMemoryNote(world.db, world.dataDir, world.seat);
    expect(note).toContain("# Team memory, changed");
    expect(note).toContain("No rules yet. When the person sets a rule for the team, run classify team memory add.");
    expect(note).not.toContain("Removed:");
  });

  it("uses the newest rules that fit when the file is over the cap and says so", async () => {
    const world = await openWorld();
    const rules = Array.from({ length: 40 }, (_unused, index) => {
      const day = new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10);
      return `- Keep the team ${"note ".repeat(10)}${String(index + 1)} short (as of ${day})`;
    });
    writeRules(world, `${rules.join("\n")}\n`);
    const text = systemOf(world, "team-1", "lead");
    expect(text).toContain("Team memory is over its 600-token cap");
    expect(text).toContain("40 short (as of 2026-02-09)");
    expect(text).not.toContain("1 short (as of 2026-01-01)");
    expect(text.indexOf("20 short (")).toBeGreaterThan(-1);
    expect(text.indexOf("20 short (")).toBeLessThan(text.indexOf("40 short ("));
  });
});
