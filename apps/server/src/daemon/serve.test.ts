import { createServer } from "node:http";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import { callMethod, fetchStatus } from "../cli/client.js";
import { openDatabase } from "../db/database.js";
import { run } from "../cli/run.js";
import { serverVersion } from "../release/version.js";
import { parseConfig } from "./config.js";
import { DEFAULT_PORT, SOCKET_MODE, permissionBits } from "./paths.js";
import { startDaemon, type RunningDaemon } from "./serve.js";
import { freePort, removeTempHomes, tempHome } from "./temp-home.test-util.js";

const running: RunningDaemon[] = [];
const quiet = () => undefined;

afterEach(async () => {
  for (const daemon of running.splice(0)) {
    await daemon.close();
  }
  removeTempHomes();
});

describe("maru serve", () => {
  it("serves health and status on one port, with a private socket", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(daemon);

    expect(daemon.port).toBeGreaterThan(0);
    expect(permissionBits((await stat(daemon.socketPath)).mode)).toBe(SOCKET_MODE);
    expect(permissionBits((await stat(dataDir)).mode) & 0o077).toBe(0);
    expect(permissionBits((await stat(join(dataDir, "config.json"))).mode) & 0o077).toBe(0);

    const config = parseConfig(await readFile(join(dataDir, "config.json"), "utf8"));
    expect(config).toEqual({ port: DEFAULT_PORT });

    const health = await fetch(`http://127.0.0.1:${String(daemon.port)}/healthz`);
    expect(await health.json()).toEqual({ ok: true, protocol: PROTOCOL_VERSION, version: serverVersion(), workers: 0 });
    expect((await fetch(`http://127.0.0.1:${String(daemon.port)}/status`)).status).toBe(404);

    const status = await fetchStatus(daemon.socketPath);
    expect(status.pid).toBe(process.pid);
    expect(status.port).toBe(daemon.port);

    const log = await readFile(join(dataDir, "logs", "daemon.log"), "utf8");
    expect(log).toContain('"event":"listening"');
    expect(log).not.toContain("/healthz");

    const socket = await openSocket(`ws://127.0.0.1:${String(daemon.port)}`);
    expect(await roundTrip(socket, { id: 1, method: "bot.list", params: {} })).toMatchObject({
      id: 1,
      ok: false,
      error: { code: "hello_required" },
    });
    expect(await roundTrip(socket, { id: 2, method: "nope", params: {} })).toMatchObject({
      id: 2,
      ok: false,
      error: { code: "unknown_method" },
    });
    expect(await roundTrip(socket, { id: 3, method: "bot.list", params: { extra: true } })).toMatchObject({
      id: 3,
      ok: false,
      error: { code: "invalid_params" },
    });
    expect(await roundTrip(socket, "{")).toMatchObject({ ok: false, error: { code: "bad_frame" } });
    socket.close();

    const still = await fetch(`http://127.0.0.1:${String(daemon.port)}/healthz`);
    expect(still.status).toBe(200);
    expect((await (await fetch(`http://127.0.0.1:${String(daemon.port)}/missing`)).json()) as { ok: boolean }).toEqual(
      expect.objectContaining({ ok: false }),
    );
  });

  it("counts the Workers that run on the primary itself on /healthz", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(daemon);
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-a", name: "bot-a" });
    const db = openDatabase(join(dataDir, "maru.db"));
    try {
      const primary = String(db.prepare("SELECT id FROM devices WHERE kind = 'primary'").get()?.id);
      const conversation = String(db.prepare("SELECT id FROM conversations WHERE bot_id = 'bot-a'").get()?.id);
      const worker = db.prepare(
        "INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, device_id, capabilities, started_at, updated_at) VALUES (?, 'bot-a', ?, 'terminal', 'p', ?, 't', ?, '[]', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z')",
      );
      worker.run("wrk-running", conversation, "running", primary);
      worker.run("wrk-waiting", conversation, "waiting", primary);
      worker.run("wrk-done", conversation, "done", primary);
      worker.run("wrk-elsewhere", conversation, "running", "dev-other");
    } finally {
      db.close();
    }

    const health = await fetch(`http://127.0.0.1:${String(daemon.port)}/healthz`);
    expect(await health.json()).toMatchObject({ ok: true, workers: 2 });
  });

  it("refuses a non-loopback bind before listening", async () => {
    const { home, dataDir } = tempHome();
    const port = await freePort();
    const target = join(dataDir, "not-created");
    await expect(startDaemon({ dataDir: target, host: "0.0.0.0", port, home, platform: "linux", stderr: quiet })).rejects.toThrow(
      /loopback/,
    );
    await expect(stat(target)).rejects.toThrow();

    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, "0.0.0.0", () => {
        resolve();
      });
    });
    await new Promise<void>((resolve, reject) => {
      probe.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });

  it("refuses a second daemon and replaces a stale socket file", async () => {
    const { home, dataDir } = tempHome();
    const first = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(first);
    await expect(startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet })).rejects.toThrow(/already running/);

    await first.close();
    running.pop();
    await writeFile(first.socketPath, "stale");
    const second = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(second);
    expect(permissionBits((await stat(second.socketPath)).mode)).toBe(SOCKET_MODE);
  });

  it("saves an explicit port and rejects an unknown config field", async () => {
    const { home, dataDir } = tempHome();
    const port = await freePort();
    const daemon = await startDaemon({ dataDir, port, home, platform: "linux", stderr: quiet });
    running.push(daemon);
    expect(parseConfig(await readFile(join(dataDir, "config.json"), "utf8"))).toEqual({ port });
    await daemon.close();
    running.pop();

    await writeFile(join(dataDir, "config.json"), `${JSON.stringify({ port, host: "127.0.0.1" })}\n`);
    await expect(startDaemon({ dataDir, home, platform: "linux", stderr: quiet })).rejects.toThrow(/unknown field/);
  });

  it("refuses a --join that is not a URL, and the OpenClaw directory", async () => {
    const { home, dataDir } = tempHome();
    await expect(startDaemon({ dataDir, join: "primary.example", home, platform: "linux", stderr: quiet })).rejects.toThrow(
      /main device's URL/,
    );
    await expect(stat(dataDir)).rejects.toThrow();
    await expect(
      startDaemon({ dataDir: join(home, ".openclaw"), home, platform: "linux", stderr: quiet }),
    ).rejects.toThrow(/OpenClaw/);
  });

  it("answers maru status and maru doctor through the socket", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const down = await run(["status"], { env, home });
    expect(down.exitCode).toBe(1);
    expect(down.stderr).toMatch(/not running/);

    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
    running.push(daemon);
    const status = await run(["status"], { env, home });
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("status: running");
    expect(status.stdout).toContain(`http: 127.0.0.1:${String(daemon.port)}`);

    const doctor = await run(["doctor"], { env, home });
    expect(doctor.exitCode).toBe(0);
    expect(doctor.stdout).toContain("ok socket: mode 0600");
    expect(doctor.stdout).toContain("ok healthz: ok");

    await chmod(daemon.socketPath, 0o666);
    const loose = await run(["doctor"], { env, home });
    expect(loose.exitCode).toBe(1);
    expect(loose.stdout).toContain("fail socket:");
  });
});

function openSocket(url: string): Promise<WebSocket> {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    socket.addEventListener(
      "message",
      () => {
        resolve(socket);
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        reject(new Error("websocket failed"));
      },
      { once: true },
    );
  });
}

function roundTrip(socket: WebSocket, payload: unknown): Promise<unknown> {
  const pending = new Promise<unknown>((resolve, reject) => {
    socket.addEventListener(
      "message",
      (event) => {
        void textOf(event.data).then(
          (text) => {
            resolve(JSON.parse(text) as unknown);
          },
          reject,
        );
      },
      { once: true },
    );
  });
  socket.send(typeof payload === "string" ? payload : JSON.stringify(payload));
  return pending;
}

async function textOf(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof Blob) return data.text();
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  throw new Error("unexpected websocket payload");
}
