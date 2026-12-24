import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeMemoryText } from "../bots/files.js";
import { botMemoryFolder, teamMemoryFolder } from "../permissions/paths.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { BOT, openWorld, writeFacts, type World } from "../memory/world.test-util.js";
import { composeSystem, VAULT_READ_RULES } from "./context.js";
import { sessionSources, teamMemoryNote } from "./facts-snapshot.js";

const homes: string[] = [];

afterEach(() => {
  removeTempDirs();
  for (const folder of homes.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function system(world: World): string {
  return composeSystem(sessionSources(world.db, world.dataDir, BOT, world.main));
}

describe("sessionSources", () => {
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
