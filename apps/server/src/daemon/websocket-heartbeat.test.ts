import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startDaemon, type RunningDaemon } from "./serve.js";
import { removeTempHomes, tempHome } from "./temp-home.test-util.js";

const running: RunningDaemon[] = [];
const clients: WebSocket[] = [];
const quiet = () => undefined;

const PRIMARY_FIELDS = [
  "maxBufferedBytes",
  "maxEventLoopDelayMs",
  "maxOutstandingMs",
  "maxPingIntervalMs",
  "maxPongTurnaroundMs",
  "missing",
  "pings",
  "pongs",
  "side",
  "trigger",
  "windowMs",
];

afterEach(async () => {
  for (const socket of clients.splice(0)) socket.terminate();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function logOf(dataDir: string): Promise<string> {
  return readFile(join(dataDir, "logs", "daemon.log"), "utf8").catch(() => "");
}

describe("primary heartbeat diagnostics wiring", () => {
  it("stays silent on healthy automatic pongs", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet, pingIntervalMs: 500 });
    running.push(daemon);
    const socket = new WebSocket(`ws://localhost:${String(daemon.port)}/`);
    clients.push(socket);
    socket.on("error", () => undefined);
    let pings = 0;
    socket.on("ping", () => {
      pings += 1;
    });
    await until(() => pings >= 2, "two primary pings");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(await logOf(dataDir)).not.toContain('"event":"heartbeat-anomaly"');
  });

  it("records a missing pong with allowlisted local fields", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet, pingIntervalMs: 500 });
    running.push(daemon);
    const socket = new WebSocket(`ws://localhost:${String(daemon.port)}/`, { autoPong: false });
    clients.push(socket);
    socket.on("error", () => undefined);
    let pings = 0;
    let closed = false;
    socket.on("ping", () => {
      pings += 1;
    });
    socket.on("close", () => {
      closed = true;
    });
    await until(async () => (await logOf(dataDir)).includes('"event":"heartbeat-anomaly"'), "the primary summary");
    expect(pings).toBeGreaterThanOrEqual(1);
    await until(() => closed, "the unanswered socket to close");
    const line = (await logOf(dataDir))
      .split("\n")
      .find((entry) => entry.includes('"event":"heartbeat-anomaly"'));
    expect(line).toBeDefined();
    const parsed = JSON.parse(line ?? "{}") as Record<string, unknown>;
    expect(parsed.level).toBe("warn");
    expect(parsed.event).toBe("heartbeat-anomaly");
    expect(parsed.side).toBe("primary");
    expect(parsed.trigger).toBe("missing-pong");
    expect(parsed.pings).toBe(1);
    expect(parsed.pongs).toBe(0);
    expect(parsed.missing).toBe(1);
    expect(parsed.maxOutstandingMs).toBeGreaterThanOrEqual(30);
    expect(parsed.windowMs).toBeGreaterThanOrEqual(30);
    const keys = Object.keys(parsed)
      .filter((key) => key !== "ts" && key !== "level" && key !== "event")
      .sort();
    expect(keys).toEqual(PRIMARY_FIELDS);
    for (const [key, value] of Object.entries(parsed)) {
      if (key === "ts" || key === "level" || key === "event" || key === "side" || key === "trigger") continue;
      expect(typeof value).toBe("number");
      expect(Number.isSafeInteger(value)).toBe(true);
      expect(value as number).toBeGreaterThanOrEqual(0);
    }
  });
});
