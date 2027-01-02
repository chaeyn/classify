import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { dshHomePath, dshSessionDirectoryName } from "../engines/dsh.js";
import { dshSessionLogPath, readDshUsageRecords } from "./dsh-session.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(files: Readonly<Record<string, string | Buffer>>): string {
  const root = mkdtempSync(join(tmpdir(), "dsh-session-"));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
  return root;
}

function line(entry: unknown): string {
  return `${JSON.stringify(entry)}\n`;
}

function sessionLog(sessionId: string): string {
  return (
    line({ type: "session", version: 4, id: sessionId, createdAt: 1, isSeeded: false, delegationDepth: 0 })
    + line({ type: "request/context", seq: 1, time: 1, data: { provider: "classify-acct", model: "deepseek-v4-test" } })
    + line({
      type: "assistant/attempt",
      seq: 2,
      time: 2,
      data: {
        turn: 1,
        step: 1,
        stream: [
          { type: "chunk", time: 1, chunk: { type: "usage", usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 1 } } },
        ],
      },
    })
    + line({
      type: "assistant/message",
      seq: 3,
      time: 3,
      data: {
        turn: 1,
        step: 2,
        message: { source: { provider: "classify-acct", model: "deepseek-v4-test" } },
        stream: [],
        usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 7, cacheWriteTokens: 2 },
      },
    })
    + line({
      type: "assistant/message",
      seq: 4,
      time: 4,
      data: {
        turn: 1,
        step: 3,
        message: { source: { provider: "classify-acct", model: "deepseek-v4-eco" } },
        stream: [{ type: "chunk", time: 1, chunk: { type: "usage", usage: { inputTokens: 4, outputTokens: 1 } } }],
      },
    })
  );
}

describe("DeepSeek Harness session usage", () => {
  it("reads assistant/message and assistant/attempt usage once per event from the newest generation", () => {
    const sessionId = "dsh-session-1";
    const home = dshHomePath("/data");
    const relative = join(home.slice(1), "sessions", "--project--", dshSessionDirectoryName(sessionId));
    const root = fixture({
      [`${relative}/session.v3.jsonl`]: line({ type: "session", version: 3, id: sessionId, createdAt: 1, isSeeded: false, delegationDepth: 0 }),
      [`${relative}/session.v4.jsonl`]: sessionLog(sessionId),
    });
    const dataDir = join(root, "data");
    expect(dshSessionLogPath(dataDir, sessionId)).toBe(join(root, relative, "session.v4.jsonl"));
    const records = readDshUsageRecords(dataDir, sessionId, "fallback");
    expect(records).toEqual([
      { seq: 2, model: "deepseek-v4-test", provider: "classify-acct", input: 16, cacheRead: 5, cacheWrite: 1, output: 2 },
      { seq: 3, model: "deepseek-v4-test", provider: "classify-acct", input: 29, cacheRead: 7, cacheWrite: 2, output: 3 },
      { seq: 4, model: "deepseek-v4-eco", provider: "classify-acct", input: 4, cacheRead: 0, cacheWrite: 0, output: 1 },
    ]);
  });

  it("reads a zstd session log and falls back to a matching header id", () => {
    const sessionId = "dsh-session-2";
    const compressed = zstdCompressSync(Buffer.from(sessionLog(sessionId)));
    const root = fixture({
      "data/agents/dsh/0.4.0-rc.2/home/sessions/--other--/random-name/session.v4.jsonl.zstd": compressed,
    });
    const dataDir = join(root, "data");
    expect(readDshUsageRecords(dataDir, sessionId, "fallback")).toHaveLength(3);
  });

  it("reports no usage when the log is missing or unreadable", () => {
    const root = fixture({});
    expect(readDshUsageRecords(join(root, "missing"), "dsh-session-1", "fallback")).toBeNull();
    const corrupt = fixture({
      "data/agents/dsh/0.4.0-rc.2/home/sessions/--project--/dsh-session-3/session.v4.jsonl.zstd": Buffer.from("not zstd"),
    });
    expect(readDshUsageRecords(join(corrupt, "data"), "dsh-session-3", "fallback")).toBeNull();
    const junk = fixture({
      "data/agents/dsh/0.4.0-rc.2/home/sessions/--project--/dsh-session-4/session.v4.jsonl": "{bad json\n[]\n",
    });
    expect(readDshUsageRecords(join(junk, "data"), "dsh-session-4", "fallback")).toEqual([]);
  });
});
