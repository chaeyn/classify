import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../cli/run.js";
import { migrate, openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { readPlugin } from "../plugins/read.js";
import {
  ATLAS,
  BEACON,
  CLIENT_SECRET,
  IMPORT_FOLDER,
  JOBS,
  LINES,
  MCP_SECRET,
  MEDIA_BODY,
  NOW,
  OAUTH_TOKEN,
  OUTSIDE_BODY,
  SECRET,
  SYMLINK_SECRET,
  writeOpenClawFixture,
} from "./fixture.js";
import { SQLITE_JOBS, SQLITE_LINES, STORE_SECRET, writeOpenClawSqliteFixture } from "./sqlite-fixture.js";

const LATER = "2030-02-02T00:00:00.000Z";

afterEach(() => {
  removeTempHomes();
});

describe("maru import openclaw", () => {
  it("imports bots, files, and source ids", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawFixture(home);
    const sourceBefore = hashTree(stateDir);
    seedAccount(dataDir);
    const result = await run(["import", "openclaw", "--from", stateDir], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(SECRET);
    expect(result.stderr).not.toContain(SECRET);
    expect(hashTree(stateDir)).toBe(sourceBefore);
    expect(treeContains(dataDir, SECRET)).toBe(false);
    for (const secret of [MCP_SECRET, OAUTH_TOKEN, CLIENT_SECRET, SYMLINK_SECRET]) {
      expect(result.stdout).not.toContain(secret);
      expect(result.stderr).not.toContain(secret);
      expect(treeContains(dataDir, secret)).toBe(false);
    }
    expect(treeContains(dataDir, LINES.helloAtlas)).toBe(true);
    expect(treeContains(dataDir, LINES.replyAtlas)).toBe(true);
    expect(treeContains(dataDir, LINES.cardAtlas)).toBe(true);
    expect(treeContains(dataDir, LINES.helloBeacon)).toBe(true);
    expect(treeContains(dataDir, OUTSIDE_BODY)).toBe(false);
    expect(existsSync(join(dataDir, "bots", "atlas", "link"))).toBe(false);
    expect(existsSync(join(dataDir, "bots", "atlas", "media", "pic.bin"))).toBe(false);

    const db = openImmutable(join(dataDir, DATABASE_FILENAME));
    try {
      expect(rows(db, "SELECT id, name, fallback_chain FROM bots ORDER BY id")).toEqual([
        { id: "atlas", name: "Atlas", fallback_chain: '[{"account":"acct-anthropic","model":"claude-sonnet-4-5"}]' },
        { id: "beacon", name: "Beacon", fallback_chain: "[]" },
      ]);
      const conversations = rows(db, "SELECT id, bot_id, kind, title FROM conversations ORDER BY bot_id, kind");
      expect(conversations.map((row) => ({ bot_id: row.bot_id, kind: row.kind, title: row.title }))).toEqual([
        { bot_id: "atlas", kind: "main", title: null },
        { bot_id: "atlas", kind: "team", title: "desk" },
        { bot_id: "atlas", kind: "worker", title: "1" },
        { bot_id: "beacon", kind: "main", title: null },
      ]);
      const atlasMain = conversations.find((row) => row.bot_id === "atlas" && row.kind === "main")?.id;
      const beaconMain = conversations.find((row) => row.bot_id === "beacon" && row.kind === "main")?.id;
      expect(typeof atlasMain).toBe("string");
      expect(typeof beaconMain).toBe("string");
      const sources = rows(db, "SELECT kind, source_id, row_id FROM import_sources ORDER BY kind, source_id");
      expect(sources).toEqual(
        expect.arrayContaining([
          { kind: "bot", source_id: "atlas", row_id: "atlas" },
          { kind: "bot", source_id: "beacon", row_id: "beacon" },
          { kind: "conversation", source_id: "agent:atlas:main", row_id: atlasMain },
          { kind: "conversation", source_id: "agent:beacon:main", row_id: beaconMain },
        ]),
      );
      const fileRows = sources.filter((row) => row.kind === "file");
      const expectedFiles = [
        "bots/atlas/instructions.md",
        `${IMPORT_FOLDER}/atlas/AGENTS.md`,
        `${IMPORT_FOLDER}/atlas/SOUL.md`,
        "bots/atlas/memory/SOUL.md",
        `${IMPORT_FOLDER}/atlas/IDENTITY.md`,
        "bots/atlas/memory/facts.md",
        "bots/atlas/memory/episodic/2030-01-02.md",
        "bots/atlas/work/notes.txt",
        "bots/atlas/work/jobs/job-1.json",
        "bots/beacon/work/jobs/job-2.json",
        "bots/atlas/extra/readme.txt",
        "profile.md",
        "bots/beacon/instructions.md",
        `${IMPORT_FOLDER}/beacon/AGENTS.md`,
        `${IMPORT_FOLDER}/beacon/USER.md`,
        `${IMPORT_FOLDER}/report.md`,
      ];
      const byText = (left: string | null | undefined, right: string | null | undefined): number => {
        const a = left ?? "";
        const b = right ?? "";
        return a < b ? -1 : a > b ? 1 : 0;
      };
      expect(fileRows.map((row) => row.row_id).sort(byText)).toEqual([...expectedFiles].sort(byText));
      const report = fileRows.find((row) => row.row_id === `${IMPORT_FOLDER}/report.md`);
      expect(report).toEqual({ kind: "file", source_id: "report", row_id: `${IMPORT_FOLDER}/report.md` });
      expect(sources).toEqual(
        expect.arrayContaining([
          { kind: "connector", source_id: "mcp:notion", row_id: "notion" },
          { kind: "connector", source_id: "mcp:local-docs", row_id: "local-docs" },
          { kind: "connection", source_id: "mcp-connection:notion", row_id: "mcp-notion" },
        ]),
      );
      const connectors = rows(
        db,
        `SELECT id, plugin_id, transport, auth, CAST(enabled AS TEXT) AS enabled, url, command, args, cwd, key_fields, tool_rules, default_connection_id
         FROM connectors ORDER BY id`,
      );
      expect(connectors.map((row) => row.id)).toEqual(["filtered", "legacy", "local-docs", "mtls", "notion", "off"]);
      const byId = new Map(connectors.map((row) => [row.id, row]));
      expect(byId.get("notion")).toMatchObject({
        plugin_id: "notion",
        transport: "http",
        auth: "oauth",
        enabled: "1",
        url: "https://mcp.notion.com/mcp",
        key_fields: "[]",
        default_connection_id: "mcp-notion",
      });
      const importedNotionRules: unknown = JSON.parse(byId.get("notion")?.tool_rules ?? "null");
      expect(importedNotionRules).toEqual(
        [...notionCatalogRules()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
      );
      expect(importedNotionRules).toEqual(
        expect.arrayContaining([{ name: "notion-search", effect: "read" }]),
      );
      expect(byId.get("legacy")).toMatchObject({
        plugin_id: null,
        transport: "http",
        auth: "none",
        enabled: "0",
        url: "https://mcp.example.com/sse",
        key_fields: "[]",
      });
      expect(byId.get("off")).toMatchObject({
        plugin_id: null,
        transport: "http",
        auth: "none",
        enabled: "0",
        url: "https://mcp.example.com/off",
        key_fields: "[]",
      });
      const local = byId.get("local-docs");
      expect(local).toMatchObject({
        plugin_id: null,
        transport: "stdio",
        auth: "key",
        enabled: "0",
        command: "npx",
        args: '["-y","@example/docs"]',
        url: null,
      });
      expect(local?.cwd?.endsWith("/tools")).toBe(true);
      expect(JSON.parse(local?.key_fields ?? "null")).toEqual([
        { id: "api-token", label: "API_TOKEN", where: "env", name: "API_TOKEN", secret: true },
      ]);
      expect(JSON.parse(byId.get("filtered")?.tool_rules ?? "null")).toEqual([
        { name: "delete_page", effect: "irreversible", hidden: true },
      ]);
      expect(byId.get("filtered")).toMatchObject({ auth: "none", enabled: "1", url: "https://mcp.example.com/tools" });
      expect(JSON.parse(byId.get("mtls")?.key_fields ?? "null")).toEqual([
        { id: "clientcert", label: "clientCert", where: "env", name: "clientCert", secret: true },
        { id: "clientkey", label: "clientKey", where: "env", name: "clientKey", secret: true },
      ]);
      expect(byId.get("mtls")).toMatchObject({ auth: "key", enabled: "1" });
      expect(rows(db, "SELECT id, connector_id, label, state, issuer, client_id, settings FROM connections ORDER BY id")).toEqual([
        {
          id: "mcp-notion",
          connector_id: "notion",
          label: "notion",
          state: "needs_auth",
          issuer: null,
          client_id: null,
          settings: "[]",
        },
      ]);
      expect(rows(db, "SELECT id FROM plugins ORDER BY id")).toEqual([{ id: "notion" }]);
      expect(
        rows(db, "SELECT id, bot_id, schedule, CAST(enabled AS TEXT) AS enabled, next_run_at FROM routines ORDER BY id"),
      ).toEqual([
        {
          id: JOBS.unsupported,
          bot_id: "atlas",
          schedule: JSON.stringify({ kind: "once", at: NOW }),
          enabled: "0",
          next_run_at: null,
        },
        { id: JOBS.hourly, bot_id: "beacon", schedule: JSON.stringify({ kind: "every", minutes: 60 }), enabled: "0", next_run_at: null },
        {
          id: JOBS.morning,
          bot_id: "atlas",
          schedule: JSON.stringify({ kind: "weekly", days: [1, 2, 3, 4, 5], times: [{ hour: 7, minute: 30 }], tz: "Asia/Seoul" }),
          enabled: "1",
          next_run_at: "2030-01-02T22:30:00.000Z",
        },
        {
          id: JOBS.soon,
          bot_id: "atlas",
          schedule: JSON.stringify({ kind: "once", at: "2030-03-04T05:06:07.000Z" }),
          enabled: "1",
          next_run_at: "2030-03-04T05:06:07.000Z",
        },
      ]);
      expect(rows(db, "SELECT id, bot_id, conversation_id, kind, status, title FROM workers ORDER BY id")).toEqual([
        {
          id: "atlas:agent:atlas:subagent:1",
          bot_id: "atlas",
          conversation_id: atlasMain,
          kind: "local-agent",
          status: "done",
          title: "1",
        },
        { id: "atlas:job-1", bot_id: "atlas", conversation_id: atlasMain, kind: "local-agent", status: "done", title: "Refresh the deck" },
        { id: "beacon:job-2", bot_id: "beacon", conversation_id: beaconMain, kind: "ci", status: "failed", title: "Nightly build" },
      ]);
      expect(rows(db, "SELECT conversation_id, name, type, CAST(size AS TEXT) AS size FROM media")).toEqual([
        { conversation_id: atlasMain, name: "shot-1.png", type: "image/png", size: String(MEDIA_BODY.length) },
      ]);
    } finally {
      db.close();
    }

    const instructions = readFileSync(join(dataDir, "bots", "atlas", "instructions.md"), "utf8");
    expect(instructions).toContain("# AGENTS.md");
    expect(instructions).toContain(ATLAS.agents);
    expect(instructions).not.toContain("# SOUL.md");
    expect(instructions).not.toContain(ATLAS.soul);
    expect(readFileSync(join(dataDir, "bots", "atlas", "memory", "SOUL.md"))).toEqual(readFileSync(join(stateDir, "workspace", "SOUL.md")));
    expect(instructions).toContain("# IDENTITY.md");
    expect(instructions).toContain(ATLAS.identity);
    expect(readFileSync(join(dataDir, IMPORT_FOLDER, "atlas", "AGENTS.md"))).toEqual(readFileSync(join(stateDir, "workspace", "AGENTS.md")));
    expect(readFileSync(join(dataDir, IMPORT_FOLDER, "atlas", "SOUL.md"))).toEqual(readFileSync(join(stateDir, "workspace", "SOUL.md")));
    expect(readFileSync(join(dataDir, IMPORT_FOLDER, "atlas", "IDENTITY.md"))).toEqual(
      readFileSync(join(stateDir, "workspace", "IDENTITY.md")),
    );
    expect(readFileSync(join(dataDir, "bots", "atlas", "memory", "facts.md"))).toEqual(readFileSync(join(stateDir, "workspace", "MEMORY.md")));
    expect(readFileSync(join(dataDir, "bots", "atlas", "memory", "episodic", "2030-01-02.md"))).toEqual(
      readFileSync(join(stateDir, "workspace", "memory", "2030-01-02.md")),
    );
    expect(readFileSync(join(dataDir, "bots", "atlas", "work", "notes.txt"), "utf8")).toBe(ATLAS.note);
    expect(readFileSync(join(dataDir, "bots", "atlas", "extra", "readme.txt"), "utf8")).toBe(ATLAS.extra);
    expect(readFileSync(join(dataDir, "bots", "atlas", "work", "jobs", "job-1.json"), "utf8")).toBe(ATLAS.job);
    expect(readFileSync(join(dataDir, "profile.md"), "utf8")).toBe(ATLAS.user);
    expect(readFileSync(join(dataDir, IMPORT_FOLDER, "beacon", "USER.md"), "utf8")).toBe(BEACON.user);
    expect(existsSync(join(dataDir, "bots", "beacon", "USER.md"))).toBe(false);
    expect(readFileSync(join(dataDir, "bots", "beacon", "instructions.md"), "utf8")).toContain(BEACON.agents);

    expect(result.stdout).toContain("| bots | 2 | 2 |");
    expect(result.stdout).toContain("| messages | 10 | 9 |");
    expect(result.stdout).toContain("| cards | 2 | 1 |");
    expect(result.stdout).toContain("| routines | 5 | 4 |");
    expect(result.stdout).toContain("| files | 12 | 12 |");
    expect(result.stdout).toContain("| media | 2 | 1 |");
    expect(result.stdout).toContain("| connectors | 8 | 6 |");
    expect(result.stdout).toContain("sign in again");
    expect(result.stdout).toContain("sse imported disabled");
    expect(result.stdout).toContain("command disabled until confirmed");
    expect(result.stdout).toContain("plugin server not imported");
    expect(result.stdout).toContain("tool filter include search; other tools stay visible");
    expect(result.stdout).toContain("tool filter pattern not applied");
    expect(result.stdout).toContain("catalog field not added");
    expect(result.stdout).toContain("openai/gpt-missing");
    expect(result.stdout).toContain("agents/atlas/agent/auth-profiles.json");
    expect(result.stdout).toContain("heartbeat");
    expect(result.stdout).toContain("system job left out");
    expect(result.stdout).toContain("daily-note");
    expect(result.stdout).toContain('imported disabled; the schedule "*/5 * * * *" is not supported');
    expect(result.stdout).toContain("media/pic.bin");
    expect(result.stdout).toContain("media/inbound/unused.png: media not referenced");
    expect(result.stdout).toContain("beacon/USER.md");
    expect(result.stdout).not.toContain("anthropic/claude-sonnet-4-5");
  });

  it("dry-runs a seeded database without writing", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawFixture(home);
    seedAccount(dataDir);
    const dataBefore = hashTree(dataDir);
    const sourceBefore = hashTree(stateDir);
    const result = await run(["import", "openclaw", "--from", stateDir, "--dry-run"], {
      env: { MARU_HOME: dataDir },
      home,
      now: NOW,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("| bots | 2 | 2 |");
    expect(result.stdout).toContain("| messages | 10 | 9 |");
    expect(result.stdout).toContain("| cards | 2 | 1 |");
    expect(result.stdout).toContain("| routines | 5 | 4 |");
    expect(result.stdout).toContain("| files | 12 | 12 |");
    expect(result.stdout).toContain("| media | 2 | 1 |");
    expect(result.stdout).toContain("| connectors | 8 | 6 |");
    expect(result.stdout).not.toContain(SECRET);
    expect(result.stdout).not.toContain(MCP_SECRET);
    expect(result.stdout).not.toContain(OAUTH_TOKEN);
    expect(result.stdout).not.toContain(CLIENT_SECRET);
    expect(result.stdout).not.toContain(SYMLINK_SECRET);
    expect(result.stdout).not.toContain("anthropic/claude-sonnet-4-5");
    expect(hashTree(dataDir)).toBe(dataBefore);
    expect(hashTree(stateDir)).toBe(sourceBefore);
  });

  it("leaves a second run and the source tree unchanged", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawFixture(home);
    const sourceBefore = hashTree(stateDir);
    seedAccount(dataDir);
    const first = await run(["import", "openclaw", "--from", stateDir], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(first.exitCode).toBe(0);
    expect(hashTree(stateDir)).toBe(sourceBefore);
    const dataAfter = hashTree(dataDir);
    const rowsAfter = countRows(join(dataDir, DATABASE_FILENAME));
    const second = await run(["import", "openclaw", "--from", stateDir], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(second.exitCode).toBe(0);
    expect(second.stderr).toBe("");
    expect(second.stdout).toBe(first.stdout);
    expect(hashTree(dataDir)).toBe(dataAfter);
    expect(countRows(join(dataDir, DATABASE_FILENAME))).toBe(rowsAfter);
    const later = await run(["import", "openclaw", "--from", stateDir], { env: { MARU_HOME: dataDir }, home, now: LATER });
    expect(later.exitCode).toBe(0);
    expect(later.stdout).toBe(first.stdout);
    expect(existsSync(join(dataDir, "import", "openclaw-2030-02-02"))).toBe(false);
    expect(hashTree(dataDir)).toBe(dataAfter);
    expect(countRows(join(dataDir, DATABASE_FILENAME))).toBe(rowsAfter);
  });

  it("does not create a database when the dry run has none", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawFixture(home);
    const result = await run(["import", "openclaw", "--from", stateDir, "--dry-run"], {
      env: { MARU_HOME: dataDir },
      home,
      now: NOW,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(SECRET);
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(join(dataDir, DATABASE_FILENAME))).toBe(false);
  });

  it("reads OPENCLAW_STATE_DIR when --from is omitted", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawFixture(home);
    const dry = await run(["import", "openclaw", "--dry-run"], {
      env: { MARU_HOME: dataDir, OPENCLAW_STATE_DIR: stateDir },
      home,
      now: NOW,
    });
    expect(dry.exitCode).toBe(0);
    expect(dry.stderr).toBe("");
    expect(dry.stdout).toContain("| connectors | 8 | 6 |");
    expect(dry.stdout).not.toContain(MCP_SECRET);
    expect(existsSync(join(dataDir, DATABASE_FILENAME))).toBe(false);

    const empty = await run(["import", "openclaw", "--dry-run"], {
      env: { MARU_HOME: dataDir, OPENCLAW_STATE_DIR: "" },
      home,
      now: NOW,
    });
    expect(empty.exitCode).toBe(1);
    expect(empty.stderr).toBe("classify: no OpenClaw state directory\n");

    const forced = await run(["import", "openclaw", "--from", stateDir, "--dry-run"], {
      env: { MARU_HOME: dataDir, OPENCLAW_STATE_DIR: join(home, "missing") },
      home,
      now: NOW,
    });
    expect(forced.exitCode).toBe(0);
    expect(forced.stdout).toContain("| bots | 2 | 2 |");
  });

  it("fails closed on a missing directory or bad config", async () => {
    const { home, dataDir } = tempHome();
    const missing = await run(["import", "openclaw", "--from", join(home, "missing")], {
      env: { MARU_HOME: dataDir },
      home,
      now: NOW,
    });
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toBe("classify: no OpenClaw state directory\n");

    const empty = join(home, "empty-state");
    mkdirSync(empty);
    const noConfig = await run(["import", "openclaw", "--from", empty], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(noConfig.exitCode).toBe(1);
    expect(noConfig.stderr).toBe("classify: openclaw.json is missing\n");

    const broken = join(home, "broken-state");
    mkdirSync(broken);
    writeBroken(broken);
    const badJson = await run(["import", "openclaw", "--from", broken], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(badJson.exitCode).toBe(1);
    expect(badJson.stdout).toBe("");
    expect(badJson.stderr).toBe("classify: openclaw.json is not JSON\n");
    expect(badJson.stderr).not.toContain(SECRET);

    const usage = await run(["import"], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr).toContain("import openclaw");
  });
});

describe("maru import openclaw from 2026.11.3 SQLite state", () => {
  it("dry-runs messages, routines, and teams from the databases", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawSqliteFixture(home);
    const sourceBefore = hashTree(stateDir);
    const result = await run(["import", "openclaw", "--from", stateDir, "--dry-run"], {
      env: { MARU_HOME: dataDir },
      home,
      now: NOW,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("| bots | 2 | 2 |");
    expect(result.stdout).toContain("| messages | 2 | 2 |");
    expect(result.stdout).toContain("| routines | 2 | 2 |");
    expect(result.stdout).toContain("| teams | 1 | 1 |");
    expect(result.stdout).toContain("| files | 2 | 2 |");
    expect(result.stdout).not.toContain("workspace is missing");
    expect(result.stdout).not.toContain(STORE_SECRET);
    expect(hashTree(stateDir)).toBe(sourceBefore);
    expect(existsSync(dataDir)).toBe(false);
  });

  it("writes messages, routines, and the team without the stored secret", async () => {
    const { home, dataDir } = tempHome();
    const { stateDir } = writeOpenClawSqliteFixture(home);
    const sourceBefore = hashTree(stateDir);
    seedAccount(dataDir);
    const result = await run(["import", "openclaw", "--from", stateDir], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(STORE_SECRET);
    expect(hashTree(stateDir)).toBe(sourceBefore);
    expect(treeContains(dataDir, STORE_SECRET)).toBe(false);
    expect(treeContains(dataDir, SQLITE_LINES.hello)).toBe(true);
    expect(treeContains(dataDir, SQLITE_LINES.reply)).toBe(true);
    expect(readFileSync(join(dataDir, "bots", "atlas", "instructions.md"), "utf8")).toContain("atlas rules");

    const db = openImmutable(join(dataDir, DATABASE_FILENAME));
    try {
      const bodies = rows(
        db,
        "SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.bot_id = 'atlas' ORDER BY m.seq",
      );
      expect(bodies.map((row) => row.text)).toEqual([SQLITE_LINES.hello, SQLITE_LINES.reply]);
      expect(rows(db, "SELECT id, bot_id, name, prompt FROM routines ORDER BY id")).toEqual([
        { id: SQLITE_JOBS.hourly, bot_id: "beacon", name: "Hourly check", prompt: "check the queue" },
        { id: SQLITE_JOBS.morning, bot_id: "atlas", name: "Morning brief", prompt: "write the morning brief" },
      ]);
      expect(rows(db, "SELECT id, bot_id, title FROM conversations WHERE kind = 'team'")).toEqual([
        { id: "agent:atlas:group-desk", bot_id: "atlas", title: "Desk crew" },
      ]);
      expect(rows(db, "SELECT bot_id, role FROM team_members ORDER BY bot_id")).toEqual([
        { bot_id: "atlas", role: "leader" },
        { bot_id: "beacon", role: "member" },
      ]);
    } finally {
      db.close();
    }

    const again = await run(["import", "openclaw", "--from", stateDir], { env: { MARU_HOME: dataDir }, home, now: NOW });
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toBe(result.stdout);
  });
});

function writeBroken(dir: string): void {
  writeFileSync(join(dir, "openclaw.json"), `{"token":"${SECRET}"`);
}

function seedAccount(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    migrate(db);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error,
        client_id, subject, model_list_builtin
      ) VALUES ('acct-anthropic', 'anthropic', 'api-key', 'Anthropic', NULL, 'unknown', NULL, 'fresh', NULL, NULL, NULL, NULL, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO models (account_id, model_id, name, effort_levels, context_size, fetched_at)
       VALUES ('acct-anthropic', 'claude-sonnet-4-5', 'Claude', '[]', NULL, '2030-01-02T00:00:00.000Z')`,
    ).run();
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}

function hashTree(root: string): string {
  const lines: string[] = [];
  walk(root, "");
  lines.sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");

  function walk(dir: string, prefix: string): void {
    for (const name of readdirSync(dir)) {
      const relativePath = prefix.length === 0 ? name : `${prefix}/${name}`;
      const absolute = join(dir, name);
      const info = lstatSync(absolute);
      if (info.isSymbolicLink()) {
        lines.push(`link ${relativePath} ${readlinkSync(absolute)}`);
        continue;
      }
      if (info.isDirectory()) {
        walk(absolute, relativePath);
        continue;
      }
      if (!info.isFile()) continue;
      const digest = createHash("sha256").update(readFileSync(absolute)).digest("hex");
      lines.push(`file ${relativePath} ${digest}`);
    }
  }
}

function treeContains(root: string, needle: string): boolean {
  if (!existsSync(root)) return false;
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    const info = lstatSync(current);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      for (const name of readdirSync(current)) pending.push(join(current, name));
      continue;
    }
    if (!info.isFile()) continue;
    if (readFileSync(current).includes(needle)) return true;
  }
  return false;
}

function countRows(dbPath: string): number {
  const db = openImmutable(dbPath);
  try {
    let total = 0;
    for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
      const name = row.name;
      if (typeof name !== "string" || !/^[A-Za-z0-9_]+$/.test(name)) continue;
      const counted = db.prepare(`SELECT count(*) AS n FROM ${name}`).get();
      const value = counted?.n;
      if (typeof value === "number") total += value;
    }
    return total;
  } finally {
    db.close();
  }
}

function openImmutable(dbPath: string): DatabaseSync {
  const url = pathToFileURL(dbPath);
  url.searchParams.set("mode", "ro");
  url.searchParams.set("immutable", "1");
  return new DatabaseSync(url.href, { readOnly: true });
}

function rows(db: DatabaseSync, sql: string): Record<string, string | null>[] {
  return db.prepare(sql).all().map((row) => {
    const out: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === "string" || value === null) out[key] = value;
      else throw new Error(`unexpected ${key}`);
    }
    return out;
  });
}

function notionCatalogRules(): { readonly name: string; readonly effect: string }[] {
  const root = shippedCatalogRoot();
  if (root === null) throw new Error("shipped catalog missing");
  const entry = loadCatalog(root).find((item) => item.id === "notion");
  if (entry === undefined) throw new Error("missing catalog plugin notion");
  const connector = readPlugin(entry.dir).connectors.find((item) => item.id === "notion");
  if (connector === undefined) throw new Error("missing catalog connector notion");
  return connector.toolRules.map((rule) => ({ name: rule.name, effect: rule.effect }));
}
