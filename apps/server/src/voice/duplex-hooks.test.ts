import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, migrate } from "../db/database.js";
import { tempDatabaseFile } from "../db/temp-database.test-util.js";
import { gateBot } from "../approvals/gate.js";
import { readDuplexSettings, runDuplexHook, writeDuplexSettings } from "./duplex-hooks.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "classify-duplex-hooks-"));
  folders.push(path);
  return path;
}

describe("duplex hook settings", () => {
  it("stores and clears the three hook argument arrays", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      expect(readDuplexSettings(db)).toEqual({ acquire: null, health: null, release: null });
      expect(
        writeDuplexSettings(db, {
          acquire: ["/home/test/work/acquire", "--lease"],
          health: ["/home/test/work/health"],
        }),
      ).toBe(true);
      expect(readDuplexSettings(db)).toEqual({
        acquire: ["/home/test/work/acquire", "--lease"],
        health: ["/home/test/work/health"],
        release: null,
      });
      expect(writeDuplexSettings(db, { acquire: ["/home/test/work/acquire", "--lease"] })).toBe(false);
      expect(writeDuplexSettings(db, { health: null, release: ["/home/test/work/release"] })).toBe(true);
      expect(readDuplexSettings(db)).toEqual({
        acquire: ["/home/test/work/acquire", "--lease"],
        health: null,
        release: ["/home/test/work/release"],
      });
    } finally {
      db.close();
    }
  });
});

describe("duplex hook runner", () => {
  function hookScript(folderPath: string, body: string): string {
    const script = join(folderPath, "hook.mjs");
    writeFileSync(script, body);
    return script;
  }

  it("maps exit codes to ready, busy, and failed and passes a fixed environment", async () => {
    const dir = folder();
    const log = join(dir, "env.json");
    const script = hookScript(
      dir,
      `import { writeFileSync } from "node:fs";
const code = Number(process.argv[2]);
writeFileSync(${JSON.stringify(log)}, JSON.stringify({ env: process.env, argv: process.argv.slice(3) }));
if (code === 1) process.stderr.write("restore failed because of a long reason\\n");
process.exit(code);`,
    );
    const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: "/home/test", SECRET_TOKEN: "must-not-leak" };
    const base = { dataDir: dir, env, leaseId: "call-1" };
    const ready = await runDuplexHook({ ...base, kind: "health", command: [process.execPath, script, "0", "--lease"] });
    expect(ready).toMatchObject({ outcome: "ready", exitCode: 0, message: null });
    const seen = JSON.parse(readFileSync(log, "utf8")) as { env: Record<string, string>; argv: string[] };
    expect(seen.argv).toEqual(["--lease"]);
    expect(seen.env["CLASSIFY_DUPLEX_LEASE_ID"]).toBe("call-1");
    expect(seen.env["CLASSIFY_DUPLEX_DATA_DIR"]).toBe(dir);
    expect(seen.env["SECRET_TOKEN"]).toBeUndefined();
    expect(seen.env["HOME"]).toBe("/home/test");
    const busy = await runDuplexHook({ ...base, kind: "acquire", command: [process.execPath, script, "10"] });
    expect(busy).toMatchObject({ outcome: "busy", exitCode: 10 });
    const failed = await runDuplexHook({ ...base, kind: "release", command: [process.execPath, script, "1"] });
    expect(failed.outcome).toBe("failed");
    expect(failed.exitCode).toBe(1);
    expect(failed.message).toContain("exited with code 1");
    expect(failed.message).toContain("restore failed because of a long reason");
  });

  it("passes every argument literally without a shell", async () => {
    const dir = folder();
    const argvPath = join(dir, "argv.json");
    const script = hookScript(
      dir,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argvPath)}, JSON.stringify(process.argv.slice(2)));`,
    );
    const marker = join(dir, "marker");
    const result = await runDuplexHook({
      kind: "health",
      command: [process.execPath, script, `$(touch ${marker})`, "*", "two words"],
      dataDir: dir,
      env: {},
      leaseId: "call-1",
    });
    expect(result.outcome).toBe("ready");
    expect(JSON.parse(readFileSync(argvPath, "utf8"))).toEqual([`$(touch ${marker})`, "*", "two words"]);
    expect(() => readFileSync(marker)).toThrow();
  });

  it("stops a hook at its time limit and bounds the stderr tail", async () => {
    const dir = folder();
    const slow = hookScript(dir, "setTimeout(() => process.exit(0), 5000);");
    const timedOut = await runDuplexHook({
      kind: "health",
      command: [process.execPath, slow],
      dataDir: dir,
      env: {},
      leaseId: "call-1",
      timeoutMs: 100,
    });
    expect(timedOut.outcome).toBe("failed");
    expect(timedOut.message).toContain("longer than");
    const noisy = hookScript(dir, `process.stderr.write("x".repeat(200000) + "\\nlast line\\n", () => process.exit(1));`);
    const bounded = await runDuplexHook({ kind: "health", command: [process.execPath, noisy], dataDir: dir, env: {}, leaseId: "call-1" });
    expect(bounded.outcome).toBe("failed");
    expect(bounded.message).toContain("last line");
    expect((bounded.message ?? "").length).toBeLessThan(300);
  });

  it("refuses a bot turn that tries to set the hooks, even with the approval path", async () => {
    const services = { db: null } as unknown as Parameters<typeof gateBot>[0];
    const caller = { kind: "bot", botId: "bot-1", conversationId: "conv-1" } as Parameters<typeof gateBot>[1];
    await expect(
      gateBot(services, caller, "settings.update", { key: "k-1", confirm: "full-access", voiceDuplex: { acquire: ["/bin/true"] } }),
    ).rejects.toMatchObject({ code: "forbidden", message: "a bot cannot set duplex call hooks" });
  });

  it("reports a command that cannot spawn or has no arguments as failed", async () => {
    const dir = folder();
    const missing = await runDuplexHook({
      kind: "health",
      command: ["/nonexistent/duplex-hook"],
      dataDir: dir,
      env: {},
      leaseId: "call-1",
    });
    expect(missing.outcome).toBe("failed");
    expect(missing.message).toContain("could not start");
    const empty = await runDuplexHook({ kind: "health", command: [], dataDir: dir, env: {}, leaseId: "call-1" });
    expect(empty.outcome).toBe("failed");
    expect(empty.message).toContain("empty");
  });

  it("stops the whole hook process group on timeout so children cannot outlive it", async () => {
    const dir = folder();
    const marker = join(dir, "grandchild-marker");
    const pidFile = join(dir, "grandchild-pid");
    const script = join(dir, "hook-group.mjs");
    const grandchild = `const { writeFileSync } = require("node:fs"); process.on("SIGTERM", () => {}); setTimeout(() => writeFileSync(${JSON.stringify(marker)}, "alive"), 700); setInterval(() => {}, 1000);`;
    writeFileSync(
      script,
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`,
    );
    const result = await runDuplexHook({
      kind: "release",
      command: [process.execPath, script],
      dataDir: dir,
      env: {},
      leaseId: "call-1",
      timeoutMs: 150,
    });
    expect(result.outcome).toBe("failed");
    expect(result.message).toContain("longer than");
    const pid = Number(readFileSync(pidFile, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(existsSync(marker)).toBe(false);
    expect(() => {
      process.kill(pid, 0);
    }).toThrow();
  });
});
