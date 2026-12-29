import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { MEMORY_USAGE, parseMemoryArgs } from "./memory.js";

describe("classify memory consolidate arguments", () => {
  it("parses run with and without --dry-run", () => {
    expect(parseMemoryArgs(["consolidate", "run"])).toEqual({ action: "consolidate-run" });
    expect(parseMemoryArgs(["consolidate", "run", "--dry-run"])).toEqual({ action: "consolidate-run", dryRun: true });
    expect(() => parseMemoryArgs(["consolidate", "run", "--other"])).toThrow(UsageError);
  });

  it("parses status, log filters, and undo", () => {
    expect(parseMemoryArgs(["consolidate", "status"])).toEqual({ action: "consolidate-status" });
    expect(parseMemoryArgs(["consolidate", "log"])).toEqual({ action: "consolidate-log" });
    expect(parseMemoryArgs(["consolidate", "log", "--date", "2026-12-29", "--run", "mcr_0123456789abcdef"])).toEqual({
      action: "consolidate-log",
      date: "2026-12-29",
      runId: "mcr_0123456789abcdef",
    });
    expect(() => parseMemoryArgs(["consolidate", "log", "--date", "29-12-2026"])).toThrow(UsageError);
    expect(parseMemoryArgs(["consolidate", "undo", "mcr_0123456789abcdef"])).toEqual({
      action: "consolidate-undo",
      runId: "mcr_0123456789abcdef",
    });
    expect(() => parseMemoryArgs(["consolidate", "undo"])).toThrow(UsageError);
  });

  it("documents consolidate flags in the usage block", () => {
    for (const flag of ["--dry-run", "--date", "--run"]) expect(MEMORY_USAGE).toContain(flag);
    expect(MEMORY_USAGE).toContain("memory consolidate run");
    expect(MEMORY_USAGE).toContain("memory consolidate status");
    expect(MEMORY_USAGE).toContain("memory consolidate log");
    expect(MEMORY_USAGE).toContain("memory consolidate undo");
  });
});
