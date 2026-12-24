import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { callMethod } from "./client.js";
import { run } from "./run.js";
import { newestSeq, openDatabase } from "../db/database.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { grokBotExportSkillText } from "../import/agents/grok-bot-bundle.js";
import { clearAgentReaders, emptyPlan, SESSION_KINDS, setAgentReader } from "../import/agents/registry.js";
import { systemPath } from "../test/system-path.test-util.js";

const ZERO = `| Kind | Source | Imported |
| --- | --- | --- |
| sessions | 0 | 0 |
| messages | 0 | 0 |
| steps | 0 | 0 |
| memory files | 0 | 0 |
| skills | 0 | 0 |

Skipped:

`;

function importFrames(frames: readonly EventFrame[]): Array<EventFrame & { readonly event: "import" }> {
  return frames.filter((frame): frame is EventFrame & { readonly event: "import" } => frame.event === "import");
}

describe("classify import usage", () => {
  afterEach(() => {
    removeTempHomes();
  });

  it("rejects a session import without --bot before it talks to the daemon", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir, HOME: home };
    const codex = await run(["import", "codex", "--dry-run"], { env, home });
    expect(codex.exitCode).toBe(2);
    expect(codex.stderr).toContain("import codex");
    expect(codex.stderr).toContain("--bot");
    const claude = await run(["import", "claude-code"], { env, home });
    expect(claude.exitCode).toBe(2);
    expect(claude.stderr).toContain("--bot");
  });

  it("refuses flags the source does not take", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir, HOME: home };
    const grok = await run(["import", "grok-bot", "--bot", "bot-test"], { env, home });
    expect(grok.exitCode).toBe(2);
    expect(grok.stderr).toContain("does not take --bot");
    const exported = await run(["import", "codex", "--bot", "bot-test", "--export", "/home/test/demo"], { env, home });
    expect(exported.exitCode).toBe(2);
    expect(exported.stderr).toContain("does not take --export");
    const openclaw = await run(["import", "openclaw", "--bot", "bot-test"], { env, home });
    expect(openclaw.exitCode).toBe(2);
    expect(openclaw.stderr).toContain("import openclaw");
    const device = await run(["import", "openclaw", "--device", "primary"], { env, home });
    expect(device.exitCode).toBe(2);
    const unknown = await run(["import", "nope"], { env, home });
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("unknown import source");
    const synthetic = await run(["import", "synthetic"], { env, home });
    expect(synthetic.exitCode).toBe(2);
    expect(synthetic.stderr).toContain("--label");
  });

  it("writes the export skill without a daemon and rejects a bundle on a session import", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir, HOME: home };
    const dir = join(home, "skill-out");
    const saved = await run(["import", "grok-bot", "--save-skill", dir], { env, home });
    expect(saved.exitCode).toBe(0);
    expect(saved.stdout).toBe(`${join(dir, "SKILL.md")}\n`);
    const written = readFileSync(join(dir, "SKILL.md"), "utf8");
    expect(written).toBe(grokBotExportSkillText());
    expect(written).toContain("classify-export.json");
    const mixed = await run(["import", "grok-bot", "--save-skill", dir, "--bundle", "bundle.zip"], { env, home });
    expect(mixed.exitCode).toBe(2);
    expect(mixed.stderr).toContain("--save-skill is used on its own");
    const codex = await run(["import", "codex", "--bot", "bot-test", "--bundle", "bundle.zip"], { env, home });
    expect(codex.exitCode).toBe(2);
    expect(codex.stderr).toContain("does not take --bundle");
  });
});

describe("import.run", () => {
  let daemon: RunningDaemon;
  let home: string;
  let dataDir: string;
  let frames: EventFrame[];
  let releaseGate = (): void => undefined;

  beforeAll(async () => {
    const booted = tempHome();
    home = booted.home;
    dataDir = booted.dataDir;
    frames = [];
    daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      env: {},
      stderr: () => undefined,
      runEnv: { HOME: home, PATH: systemPath() },
      ready(services) {
        services.hub.add({
          device: "listener",
          sentSeq: newestSeq(services.db),
          send(frame) {
            if (frame.event === "import") frames.push(frame);
          },
          close() {
            return undefined;
          },
        });
      },
    });
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-test", name: "Test Bot" });
  });

  afterEach(() => {
    releaseGate();
    clearAgentReaders();
  });

  afterAll(async () => {
    clearAgentReaders();
    await daemon.close();
    removeTempHomes();
  });

  it("rejects an unknown, missing, or archived bot and a bot on grok-bot", async () => {
    await expect(callMethod(daemon.socketPath, "import.run", { source: "codex", dryRun: true })).rejects.toMatchObject({
      code: "invalid_params",
      message: "import codex needs a bot",
    });
    await expect(callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "missing-bot", dryRun: true })).rejects.toMatchObject({
      code: "invalid_params",
      message: "no bot missing-bot",
    });
    const cli = await run(["import", "codex", "--bot", "missing-bot", "--dry-run"], { env: envOf(), home });
    expect(cli.exitCode).toBe(1);
    expect(cli.stderr).toContain("no bot missing-bot");
    await expect(callMethod(daemon.socketPath, "import.run", { source: "grok-bot", bot: "bot-test", dryRun: true })).rejects.toMatchObject({
      code: "invalid_params",
      message: "import grok-bot does not take a bot",
    });
    await expect(
      callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", export: "/home/test/demo", dryRun: true }),
    ).rejects.toMatchObject({ code: "invalid_params" });
  });

  it("asks for --from when Grok Bot has no single folder, and prints zeros when --from is missing", async () => {
    await expect(callMethod(daemon.socketPath, "import.run", { source: "grok-bot", dryRun: true })).rejects.toMatchObject({
      code: "invalid_params",
      message: "pass --from with the Grok Bot data folder",
    });
    const asked = await run(["import", "grok-bot", "--dry-run"], { env: envOf(), home });
    expect(asked.exitCode).toBe(1);
    expect(asked.stderr).toContain("pass --from");
    const missing = await run(["import", "grok-bot", "--from", join(home, "missing-grok"), "--dry-run"], { env: envOf(), home });
    expect(missing.exitCode).toBe(0);
    expect(missing.stdout).toContain("| bots | 0 | 0 |");
    expect(missing.stdout).toContain("| skills | 0 | 0 |");
    const skill = await callMethod(daemon.socketPath, "import.exportSkill", {});
    expect(skill.text).toBe(grokBotExportSkillText());
    expect(skill.text).toContain("classify-export.json");
  });

  it("prints a zero Codex report from the socket and writes it once", async () => {
    frames.length = 0;
    const dry = await run(["import", "codex", "--bot", "bot-test", "--dry-run"], { env: envOf(), home });
    expect(dry.exitCode).toBe(0);
    expect(dry.stderr).toBe("");
    expect(dry.stdout).toBe(ZERO);
    expect(importFrames(frames).some((frame) => frame.data.stage === "writing")).toBe(false);
    expect(existsSync(join(dataDir, "import"))).toBe(false);

    frames.length = 0;
    const real = await callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test" }, 30_000);
    expect(real.report).toBe(ZERO);
    expect(real.folder.startsWith("import/codex-")).toBe(true);
    const stages = importFrames(frames).map((frame) => frame.data.stage);
    expect(stages[0]).toBe("staging");
    expect(stages).toContain("reading");
    expect(stages).toContain("writing");
    for (const stage of ["staging", "reading", "writing"] as const) {
      const matched = importFrames(frames).filter((frame) => frame.data.stage === stage);
      const last = matched.at(-1);
      expect(last?.data.done).toBe(last?.data.total);
    }
    const again = await callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test" }, 30_000);
    expect(again.report).toBe(real.report);
    expect(again.folder).toBe(real.folder);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    try {
      const rows = db.prepare("SELECT source_id FROM import_sources").all();
      expect(rows).toEqual([{ source_id: "codex:report" }]);
    } finally {
      db.close();
    }
  });

  it("returns conflict while another source is running", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    releaseGate = release;
    let opened = (): void => undefined;
    const entered = new Promise<void>((resolve) => {
      opened = resolve;
    });
    setAgentReader("codex", async () => {
      opened();
      await gate;
      return emptyPlan(SESSION_KINDS);
    });
    const first = callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", dryRun: true }, 30_000);
    try {
      await entered;
      const error = await callMethod(daemon.socketPath, "import.run", {
        source: "claude-code",
        bot: "bot-test",
        dryRun: true,
      }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(DaemonError);
      if (!(error instanceof DaemonError)) return;
      expect(error.code).toBe("conflict");
      expect(error.message).toContain("codex");
    } finally {
      release();
      await first;
    }
  });

  it("refuses a file, a symlink, or another device, and an archived bot", async () => {
    const file = join(home, "not-a-dir");
    writeFileSync(file, "x\n");
    const missing = await run(["import", "codex", "--bot", "bot-test", "--from", join(home, "missing-codex"), "--dry-run"], {
      env: envOf(),
      home,
    });
    expect(missing.exitCode).toBe(0);
    expect(missing.stdout).toBe(ZERO);
    const asFile = await run(["import", "codex", "--bot", "bot-test", "--from", file, "--dry-run"], { env: envOf(), home });
    expect(asFile.exitCode).toBe(1);
    expect(asFile.stderr).toContain("not a directory");
    const target = join(home, "linked-target");
    mkdirSync(target);
    const link = join(home, "linked-source");
    symlinkSync(target, link);
    await expect(
      callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", from: link, dryRun: true }),
    ).rejects.toMatchObject({ code: "invalid_params", message: "import source is not a directory" });

    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    db.prepare(
      "INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-other', 'Other', 'client', '2026-01-02T03:04:05.000Z')",
    ).run();
    db.prepare(
      "INSERT INTO devices (id, name, kind, paired_at, revoked_at) VALUES ('dev-revoked', 'Old', 'client', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z')",
    ).run();
    db.close();
    await expect(
      callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", device: "dev-other", dryRun: true }),
    ).rejects.toMatchObject({ code: "invalid_params", message: "device dev-other cannot be read" });
    await expect(
      callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", device: "dev-revoked", dryRun: true }),
    ).rejects.toMatchObject({ code: "invalid_params", message: "device dev-revoked is revoked" });
    await expect(
      callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", device: "dev-missing", dryRun: true }),
    ).rejects.toMatchObject({ code: "invalid_params", message: "no device dev-missing" });

    await callMethod(daemon.socketPath, "bot.delete", { id: "bot-test", key: "k-import-1" });
    await expect(callMethod(daemon.socketPath, "import.run", { source: "codex", bot: "bot-test", dryRun: true })).rejects.toMatchObject({
      code: "invalid_params",
      message: "bot bot-test is archived",
    });
    const archived = await run(["import", "claude-code", "--bot", "bot-test", "--dry-run"], { env: envOf(), home });
    expect(archived.exitCode).toBe(1);
    expect(archived.stderr).toContain("bot bot-test is archived");
  });

  function envOf(): NodeJS.ProcessEnv {
    return { MARU_HOME: dataDir, HOME: home, PATH: systemPath() };
  }
});

