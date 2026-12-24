import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { deviceAsks } from "../join/ask.js";
import { dispatch, type Caller, type Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { resumeQueuedUpdate, updateJoinedDevices } from "./update.js";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

type Answer = Promise<{ from: string; to: string }>;
type Ask = (device: string, name: string, params: { version: string }) => Answer;

function box(devices: readonly { id: string; kind?: string; version?: string; online?: boolean; revoked?: boolean; requests?: string[] }[]) {
  const db = openDatabase(tempDatabaseFile());
  databases.push(db);
  migrate(db);
  const insert = db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at, version, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  insert.run("dev-app", "Laptop", "client", "key-app", "2026-01-01T00:00:00.000Z", null, null);
  for (const device of devices) {
    insert.run(
      device.id,
      `name-${device.id}`,
      device.kind ?? "joined",
      `key-${device.id}`,
      "2026-01-01T00:00:00.000Z",
      device.version ?? null,
      device.revoked === true ? "2026-01-02T00:00:00.000Z" : null,
    );
  }
  for (const device of devices) {
    if (device.requests !== undefined) db.prepare("UPDATE devices SET device_requests = ? WHERE id = ?").run(JSON.stringify(device.requests), device.id);
  }
  const asks = deviceAsks(db);
  const online = new Set(devices.filter((device) => device.online !== false).map((device) => device.id));
  vi.spyOn(asks, "online").mockImplementation((id) => online.has(id));
  const ask = vi.fn<Ask>();
  vi.spyOn(asks, "ask").mockImplementation(((device: string, name: string, params: { version: string }) => ask(device, name, params)) as never);
  return { db, ask };
}

const ok = (to: string, from = "0.2.0"): Answer => Promise.resolve({ from, to });

describe("updateJoinedDevices", () => {
  it("asks every device that is behind at once, and one failure, a busy device, an old device, and an offline device do not stop the rest", async () => {
    const { db, ask } = box([
      { id: "dev-ok", version: "0.2.0" },
      { id: "dev-busy", version: "0.2.0" },
      { id: "dev-fail", version: "0.2.0" },
      { id: "dev-old", version: "0.2.0" },
      { id: "dev-off", version: "0.2.0", online: false, requests: ["device.update"] },
      { id: "dev-new", version: "0.3.0" },
      { id: "dev-gone", version: "0.2.0", revoked: true },
      { id: "dev-phone", kind: "client", version: "0.2.0" },
    ]);
    const settle = new Map<string, (answer: Answer) => void>();
    ask.mockImplementation((device) => new Promise((resolve) => {
        settle.set(device, (answer) => {
          resolve(answer);
        });
      }),
    );

    const running = updateJoinedDevices(db, { version: "0.3.0" });
    await vi.waitFor(() => {
      expect(settle.size).toBe(4);
    });
    expect([...settle.keys()].sort()).toEqual(["dev-busy", "dev-fail", "dev-ok", "dev-old"]);
    settle.get("dev-ok")?.(ok("0.3.0"));
    settle.get("dev-busy")?.(Promise.reject(new MethodError("conflict", "busy: 2 Workers are running here. Update after they finish.")));
    settle.get("dev-fail")?.(Promise.reject(new MethodError("unavailable", "The server update failed: no network. Classify Server keeps running 0.2.0.")));
    settle.get("dev-old")?.(Promise.reject(new MethodError("unavailable", "This needs a newer Maru on name-dev-old. Update Maru there.")));

    const { devices } = await running;
    const by = (id: string) => devices.find((device) => device.device === id);
    expect(by("dev-ok")).toMatchObject({ state: "started", name: "name-dev-ok" });
    expect(by("dev-busy")).toMatchObject({ state: "busy", workers: 2 });
    expect(by("dev-fail")).toMatchObject({ state: "failed", message: "The server update failed: no network. Classify Server keeps running 0.2.0." });
    expect(by("dev-old")).toMatchObject({ state: "old", message: "This needs a newer Maru on name-dev-old. Update Maru there." });
    expect(by("dev-off")).toMatchObject({ state: "queued" });
    expect(devices).toHaveLength(5);
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("answers current for a device that already runs the version, and retries one device by id", async () => {
    const { db, ask } = box([{ id: "dev-a", version: "0.3.0" }, { id: "dev-b", version: "0.2.0" }]);
    ask.mockImplementation((_device, _name, params) => ok(params.version));
    expect((await updateJoinedDevices(db, { version: "0.3.0", device: "dev-a" })).devices).toMatchObject([{ device: "dev-a", state: "current" }]);
    expect((await updateJoinedDevices(db, { version: "0.3.0", device: "dev-b" })).devices).toMatchObject([{ device: "dev-b", state: "started" }]);
    expect(ask).toHaveBeenCalledTimes(1);
    await expect(updateJoinedDevices(db, { version: "0.3.0", device: "dev-none" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("reports a device that answered already current", async () => {
    const { db, ask } = box([{ id: "dev-a", version: "0.2.0" }]);
    ask.mockImplementation(() => ok("0.3.0", "0.3.0"));
    expect((await updateJoinedDevices(db, { version: "0.3.0" })).devices).toMatchObject([{ state: "current" }]);
  });
});

describe("a device that was offline", () => {
  it("gets device.update on reconnect while it is behind the recorded target", async () => {
    const { db, ask } = box([{ id: "dev-off", version: "0.2.0", online: false, requests: ["device.update"] }]);
    ask.mockImplementation((_device, _name, params) => ok(params.version));
    await updateJoinedDevices(db, { version: "0.3.0" });
    expect(ask).not.toHaveBeenCalled();

    resumeQueuedUpdate(db, "dev-off");
    await vi.waitFor(() => {
      expect(ask).toHaveBeenCalledWith("dev-off", "device.update", { version: "0.3.0" });
    });
  });

  it("is not asked when it reconnects already on the target, and the target is dropped", async () => {
    const { db, ask } = box([{ id: "dev-off", version: "0.2.0", online: false, requests: ["device.update"] }]);
    await updateJoinedDevices(db, { version: "0.3.0" });
    db.prepare("UPDATE devices SET version = '0.3.0' WHERE id = 'dev-off'").run();
    resumeQueuedUpdate(db, "dev-off");
    resumeQueuedUpdate(db, "dev-off");
    expect(ask).not.toHaveBeenCalled();
    expect(db.prepare("SELECT update_target FROM devices WHERE id = 'dev-off'").get()).toEqual({ update_target: null });
  });

  it("is not asked when no target was recorded", () => {
    const { db, ask } = box([{ id: "dev-a", version: "0.2.0" }]);
    resumeQueuedUpdate(db, "dev-a");
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("an offline device that cannot update itself", () => {
  it("is answered old right away and no target is stored, whether its last list lacks device.update or only its version is known", async () => {
    const { db, ask } = box([
      { id: "dev-list", version: "0.3.0", online: false, requests: ["computer.screenshot"] },
      { id: "dev-beta", version: "0.2.5-beta.1", online: false },
      { id: "dev-new", version: "0.2.0", online: false, requests: ["device.update"] },
    ]);
    const { devices } = await updateJoinedDevices(db, { version: "0.4.0" });
    const by = (id: string) => devices.find((device) => device.device === id);
    expect(by("dev-list")).toMatchObject({ state: "old", message: "This needs a newer Classify on name-dev-list. Update Classify there." });
    expect(by("dev-beta")).toMatchObject({ state: "old" });
    expect(by("dev-new")).toMatchObject({ state: "queued" });
    expect(db.prepare("SELECT id, update_target FROM devices WHERE id LIKE 'dev-%' AND kind = 'joined' ORDER BY id").all()).toEqual([
      { id: "dev-beta", update_target: null },
      { id: "dev-list", update_target: null },
      { id: "dev-new", update_target: "0.4.0" },
    ]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("is remembered from features.report so an offline device keeps its list", async () => {
    const { db } = box([{ id: "dev-a", version: "0.3.0" }]);
    const live = { db, move: { assertAllows: () => undefined } } as unknown as Services;
    await dispatch(live, { kind: "device", id: "dev-a" }, { id: 1, method: "features.report", params: { deviceRequests: ["computer.screenshot"], version: "0.3.0" } });
    expect(db.prepare("SELECT device_requests FROM devices WHERE id = 'dev-a'").get()).toEqual({ device_requests: '["computer.screenshot"]' });
  });

  it("tells the apps when a device reconnects on a new version", async () => {
    const { db } = box([{ id: "dev-a", version: "0.3.0" }]);
    const live = { db, move: { assertAllows: () => undefined }, now: () => new Date("2026-01-03T00:00:00.000Z") } as unknown as Services;
    const deviceEvents = () => db.prepare("SELECT ref FROM events WHERE type = 'device'").all();
    const report = (version: string) => dispatch(live, { kind: "device", id: "dev-a" }, { id: 1, method: "features.report", params: { version } });
    await report("0.3.0");
    expect(deviceEvents()).toEqual([]);
    await report("0.4.0");
    expect(deviceEvents()).toEqual([{ ref: "dev-a" }]);
    await report("0.4.0");
    expect(deviceEvents()).toEqual([{ ref: "dev-a" }]);
  });
});

describe("devices.update", () => {
  const request = { id: 1, method: "devices.update" as const, params: { version: "0.3.0" } };

  it("runs for the paired app and the local CLI, and refuses a bot and a joined computer", async () => {
    const { db, ask } = box([{ id: "dev-a", version: "0.2.0" }]);
    ask.mockImplementation((_device, _name, params) => ok(params.version));
    const live = { db, move: { assertAllows: () => undefined } } as unknown as Services;
    for (const caller of [{ kind: "device", id: "dev-app" }, { kind: "local" }] as const) {
      await expect(dispatch(live, caller, request)).resolves.toMatchObject({ ok: true, result: { devices: [{ device: "dev-a", state: "started" }] } });
    }
    const bot: Caller = { kind: "bot", botId: "bot-1", conversationId: "c", turnId: "t", orchestrator: false };
    for (const caller of [bot, { kind: "device", id: "dev-a" } as const]) {
      await expect(dispatch(live, caller, request)).resolves.toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
