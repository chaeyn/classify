import { afterEach, describe, expect, it, vi } from "vitest";
import { startDaemon, type RunningDaemon } from "./serve.js";
import { memoryFields, startMemoryLog, writeMemoryLine, type MemoryCounts } from "./memory-log.js";
import { removeTempHomes, tempHome } from "./temp-home.test-util.js";

const COUNTS: MemoryCounts = {
  liveConversations: 2,
  terminalEmulators: 3,
  connectSessions: 4,
  openDocuments: 5,
  poolEntries: 6,
  parseCacheEntries: 7,
  parseCacheBytes: 9,
  sdkSessions: 8,
};

const running: RunningDaemon[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("memory line", () => {
  it("carries the heap spaces, external bytes, array buffers and map counts", () => {
    const fields = memoryFields(
      COUNTS,
      { rss: 100, heapTotal: 80, heapUsed: 60, external: 12, arrayBuffers: 4 },
      [{ space_name: "new_space", space_size: 10, space_used_size: 4, physical_space_size: 8 }],
    );
    expect(fields).toMatchObject({
      external: 12,
      arrayBuffers: 4,
      rss: 100,
      heapUsed: 60,
      heapTotal: 80,
      liveConversations: 2,
      terminalEmulators: 3,
      connectSessions: 4,
      openDocuments: 5,
      poolEntries: 6,
      parseCacheEntries: 7,
      parseCacheBytes: 9,
      sdkSessions: 8,
    });
    expect(JSON.parse(String(fields["heapSpaces"]))).toEqual([{ name: "new_space", size: 10, used: 4, physical: 8 }]);
  });

  it("writes one memory event with the expected fields", () => {
    const lines: { level: string; event: string; fields: Record<string, string | number> | undefined }[] = [];
    writeMemoryLine(
      {
        write(level, event, fields) {
          lines.push({ level, event, fields });
        },
      },
      COUNTS,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]?.level).toBe("info");
    expect(lines[0]?.event).toBe("memory");
    const fields = lines[0]?.fields ?? {};
    const spaces = JSON.parse(String(fields["heapSpaces"])) as { name: string; size: number; used: number; physical: number }[];
    expect(spaces.some((space) => space.name === "new_space")).toBe(true);
    expect(typeof fields["external"]).toBe("number");
    expect(typeof fields["arrayBuffers"]).toBe("number");
    for (const key of ["liveConversations", "terminalEmulators", "connectSessions", "openDocuments", "poolEntries", "parseCacheEntries", "parseCacheBytes", "sdkSessions"]) {
      expect(typeof fields[key]).toBe("number");
    }
  });

  it("logs every interval and stops when stopped", () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const log = startMemoryLog({
      log: {
        write(_level, event) {
          lines.push(event);
        },
      },
      counts: () => COUNTS,
      intervalMs: 600_000,
    });
    log.start();
    vi.advanceTimersByTime(599_999);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lines).toEqual(["memory"]);
    vi.advanceTimersByTime(600_000);
    expect(lines).toEqual(["memory", "memory"]);
    log.stop();
    vi.advanceTimersByTime(1_800_000);
    expect(lines).toEqual(["memory", "memory"]);
  });

  it("stops logging when the daemon stops", async () => {
    const { home, dataDir } = tempHome();
    const lines: string[] = [];
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: (line) => {
        lines.push(line);
      },
      memoryLogMs: 10,
    });
    running.push(daemon);
    const deadline = Date.now() + 5_000;
    while (!lines.some((line) => line.includes('"event":"memory"')) && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 5));
    }
    expect(lines.some((line) => line.includes('"event":"memory"'))).toBe(true);
    await daemon.close();
    running.pop();
    const stopped = lines.filter((line) => line.includes('"event":"memory"')).length;
    await new Promise((done) => setTimeout(done, 60));
    expect(lines.filter((line) => line.includes('"event":"memory"')).length).toBe(stopped);
  });
});
