import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonError } from "./errors.js";
import { assertDataDirAllowed, assertLoopbackHost, ensureScratchDir, resolveDataDir, scratchName, scratchPath, scratchRoot } from "./paths.js";

describe("data directory", () => {
  const homes: string[] = [];
  function tempHome(): string {
    const home = mkdtempSync(join(tmpdir(), "classify-paths-test-"));
    homes.push(home);
    return home;
  }

  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  it("uses MARU_HOME when it is set, and ~/.maru otherwise", () => {
    expect(resolveDataDir({ MARU_HOME: "relative/maru" }, "/home/user")).toMatch(/relative\/maru$/);
    expect(resolveDataDir({ MARU_HOME: "  " }, "/home/user")).toBe("/home/user/.maru");
    expect(resolveDataDir({}, "/home/user")).toBe("/home/user/.maru");
  });

  it("prefers CLASSIFY_HOME over MARU_HOME and existing directories", () => {
    const home = tempHome();
    mkdirSync(join(home, ".classify"));
    mkdirSync(join(home, ".maru"));
    expect(resolveDataDir({ CLASSIFY_HOME: "relative/classify", MARU_HOME: "relative/maru" }, home)).toBe(
      resolve("relative/classify"),
    );
  });

  it("uses MARU_HOME when CLASSIFY_HOME is absent or blank", () => {
    const home = tempHome();
    mkdirSync(join(home, ".classify"));
    expect(resolveDataDir({ CLASSIFY_HOME: "  ", MARU_HOME: "relative/maru" }, home)).toBe(resolve("relative/maru"));
    expect(resolveDataDir({ MARU_HOME: "relative/maru" }, home)).toBe(resolve("relative/maru"));
  });

  it("uses an existing ~/.classify when no override is set", () => {
    const home = tempHome();
    mkdirSync(join(home, ".classify"));
    mkdirSync(join(home, ".maru"));
    expect(resolveDataDir({}, home)).toBe(join(home, ".classify"));
    expect(resolveDataDir({ MARU_HOME: "   " }, home)).toBe(join(home, ".classify"));
  });

  it("keeps ~/.maru when ~/.classify does not exist", () => {
    const home = tempHome();
    mkdirSync(join(home, ".maru"));
    expect(resolveDataDir({}, home)).toBe(join(home, ".maru"));
    expect(existsSync(join(home, ".classify"))).toBe(false);
    const fresh = tempHome();
    expect(resolveDataDir({}, fresh)).toBe(join(fresh, ".maru"));
    expect(existsSync(join(fresh, ".classify"))).toBe(false);
  });

  it("keeps scratch folders and tools under the data directory", async () => {
    const home = tempHome();
    const dataDir = join(home, "data");
    expect(scratchRoot(dataDir)).toBe(join(resolve(dataDir), "tmp"));
    expect(scratchPath(dataDir, "bots", "bot-1")).toBe(join(resolve(dataDir), "tmp", "bots", "bot-1"));
    expect(scratchName("wrk:one/two")).toBe("wrk_one_two");
    expect(scratchName("...")).toBe("_");
    expect(scratchName("")).toBe("scratch");
    const dir = await ensureScratchDir(dataDir, "bots", "bot-1");
    expect(dir).toBe(join(resolve(dataDir), "tmp", "bots", "bot-1"));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("refuses the OpenClaw directory without creating it", () => {
    const home = "/tmp/classify-home-synthetic";
    expect(() => {
      assertDataDirAllowed(join(home, ".openclaw"), home);
    }).toThrow(DaemonError);
    expect(() => {
      assertDataDirAllowed(join(home, ".openclaw", "agents"), home);
    }).toThrow(/OpenClaw/);
    expect(() => {
      assertDataDirAllowed(join(home, ".openclaw-other"), home);
    }).not.toThrow();
  });
});

describe("loopback bind", () => {
  it("allows only the loopback literals", () => {
    expect(() => {
      assertLoopbackHost("127.0.0.1");
    }).not.toThrow();
    expect(() => {
      assertLoopbackHost("::1");
    }).not.toThrow();
    for (const host of ["0.0.0.0", "::", "localhost", "192.0.2.10"]) {
      expect(() => {
        assertLoopbackHost(host);
      }).toThrow(/loopback/);
    }
  });
});
