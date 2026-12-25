import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Machine, MachinePart, MethodName, Params, Result } from "@chaeyn/classify-protocol";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { dispatch, type Services } from "../protocol/dispatch.js";
import { Hub } from "../protocol/hub.js";
import {
  PROBE_KEEP_MS,
  REPORT_STALE_MS,
  applyReport,
  primaryWorkers,
  refreshSshCapacity,
  sweepCapacity,
  type CapacityProbe,
  type CapacityReading,
  type SshReading,
} from "./capacity.js";

const START = Date.parse("2026-01-02T03:04:05.000Z");
const READING: CapacityReading = { cores: 8, load: 1.5, totalMemory: 16_000, freeMemory: 9_000, workers: 2 };
const SSH_READING: SshReading = { cores: 4, load: 0.25, totalMemory: 8_000, freeMemory: 3_000 };
const GPU = {
  name: "Test GPU",
  utilizationPct: 42,
  memoryTotalBytes: 24_576 * 1024 ** 2,
  memoryUsedBytes: 8_192 * 1024 ** 2,
};
const STORAGE = { totalBytes: 500_000_000_000, freeBytes: 200_000_000_000 };
const EXTRA = { gpus: [GPU], storage: STORAGE };
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

interface Clock {
  readonly now: () => Date;
  readonly advance: (ms: number) => void;
}

function fakeClock(): Clock {
  let time = START;
  return {
    now: () => new Date(time),
    advance: (ms) => {
      time += ms;
    },
  };
}

function open(): { readonly db: DatabaseSync; readonly dataDir: string } {
  const file = tempDatabaseFile();
  const db = openDatabase(file);
  dbs.push(db);
  migrate(db);
  const insert = db.prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)");
  const paired = new Date(START).toISOString();
  insert.run("dev-primary", "primary", "primary", null, paired, null);
  insert.run("dev-joined", "Laptop", "joined", null, paired, null);
  insert.run("dev-ssh", "Box", "ssh", "test-box", paired, null);
  return { db, dataDir: dirname(file) };
}

function services(db: DatabaseSync, dataDir: string, now: () => Date, probe?: CapacityProbe): Services {
  return {
    db,
    hub: new Hub(db),
    now,
    dataDir,
    runEnv: {},
    move: { assertAllows() {} },
    ...(probe === undefined ? {} : { probeCapacity: probe }),
  } as unknown as Services;
}

async function call<M extends MethodName>(services: Services, method: M, params: Params<M>): Promise<Result<M>> {
  const frame = await dispatch(services, { kind: "local" }, { id: 1, method, params } as Parameters<typeof dispatch>[2]);
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function partOf(machines: readonly Machine[], id: string): MachinePart | undefined {
  return machines.flatMap((machine) => (machine.daemon === null ? [] : [machine.daemon])).find((part) => part.id === id);
}

function primaryPart(machines: readonly Machine[]): MachinePart | undefined {
  return machines.flatMap((machine) => (machine.daemon === null ? [] : [machine.daemon])).find((part) => part.kind === "primary");
}

describe("machine capacity lists", () => {
  it("reports the primary online with live capacity, GPUs, and storage in device.list and machine.list", async () => {
    const { db, dataDir } = open();
    const clock = fakeClock();
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = db.prepare(
      "INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, device_id, capabilities, started_at, updated_at) VALUES (?, 'bot-test', 'conv-test', 'terminal', 'p', ?, 't', ?, '[]', ?, ?)",
    );
    const at = clock.now().toISOString();
    insert.run("w-1", "running", "dev-primary", at, at);
    insert.run("w-2", "waiting", "dev-primary", at, at);
    insert.run("w-3", "done", "dev-primary", at, at);
    const live = services(db, dataDir, clock.now);

    const listed = await call(live, "device.list", {});
    const primary = listed.devices.find((device) => device.kind === "primary");
    expect(primary).toMatchObject({ state: "online", capacity: { workers: 2, reportedAt: clock.now().toISOString() } });
    if (primary === undefined || primary.capacity === undefined) throw new Error("expected primary capacity");
    expect(primaryWorkers(db)).toBe(2);
    expect(primary.capacity.cores).toBeGreaterThanOrEqual(1);
    expect(primary.capacity.gpus).toEqual(expect.any(Array));
    expect(primary.capacity.storage?.totalBytes).toBeGreaterThan(0);

    clock.advance(REPORT_STALE_MS + 1);
    const machines = await call(live, "machine.list", {});
    const part = primaryPart(machines.machines);
    expect(part).toMatchObject({ state: "online", capacity: { workers: 2, reportedAt: clock.now().toISOString() } });
    if (part?.capacity === undefined) throw new Error("expected primary machine capacity");
    expect(part.capacity.gpus).toEqual(expect.any(Array));
    expect(part.capacity.storage?.totalBytes).toBeGreaterThan(0);
    expect(clock.now().getTime() - Date.parse(part.capacity.reportedAt)).toBe(0);

    clock.advance(REPORT_STALE_MS + 1);
    const again = await call(live, "device.list", {});
    const next = again.devices.find((device) => device.kind === "primary");
    expect(next?.capacity?.reportedAt).toBe(clock.now().toISOString());
    expect(clock.now().getTime() - Date.parse(next?.capacity?.reportedAt ?? "")).toBe(0);
  });

  it("keeps last known GPUs and storage for stale joined and offline ssh devices", async () => {
    const { db, dataDir } = open();
    const clock = fakeClock();
    const live = services(db, dataDir, clock.now);
    const full: CapacityReading = { ...READING, ...EXTRA };
    applyReport(db, "dev-joined", full, clock.now());
    const joinedAt = clock.now().toISOString();
    clock.advance(REPORT_STALE_MS + 1);
    expect(sweepCapacity(db, () => true, clock.now())).toBe(1);

    const sshReading = { ...SSH_READING, ...EXTRA };
    await refreshSshCapacity(db, clock.now, () => Promise.resolve(sshReading));
    const sshAt = clock.now().toISOString();
    clock.advance(PROBE_KEEP_MS + 1);
    await refreshSshCapacity(db, clock.now, () => Promise.resolve(null));

    const machines = await call(live, "machine.list", {});
    expect(partOf(machines.machines, "dev-joined")).toMatchObject({
      state: "offline",
      capacity: { ...full, reportedAt: joinedAt },
    });
    expect(partOf(machines.machines, "dev-ssh")).toMatchObject({
      state: "offline",
      capacity: { ...sshReading, workers: 0, reportedAt: sshAt },
    });

    const listed = await call(live, "device.list", {});
    expect(listed.devices.find((device) => device.id === "dev-joined")).toMatchObject({
      state: "offline",
      capacity: { ...full, gpus: [GPU], storage: STORAGE, reportedAt: joinedAt },
    });
    expect(listed.devices.find((device) => device.id === "dev-ssh")).toMatchObject({
      state: "offline",
      capacity: { ...sshReading, gpus: [GPU], storage: STORAGE, reportedAt: sshAt },
    });
  });

  it("re-reads primary and forces ssh probes only when machine.list asks for refresh", async () => {
    const { db, dataDir } = open();
    const clock = fakeClock();
    const calls: string[] = [];
    let answer: SshReading | null = { ...SSH_READING, ...EXTRA };
    const probe: CapacityProbe = (host) => {
      calls.push(host);
      return Promise.resolve(answer);
    };
    const live = services(db, dataDir, clock.now, probe);

    const plain = await call(live, "machine.list", {});
    expect(calls).toEqual([]);
    expect(partOf(plain.machines, "dev-ssh")).not.toHaveProperty("capacity");

    const first = await call(live, "machine.list", { refresh: true });
    expect(calls).toEqual(["test-box"]);
    expect(partOf(first.machines, "dev-ssh")).toMatchObject({
      state: "online",
      capacity: { ...SSH_READING, workers: 0, reportedAt: clock.now().toISOString(), gpus: [GPU], storage: STORAGE },
    });
    const firstAt = clock.now().toISOString();

    clock.advance(1_000);
    const unasked = await call(live, "machine.list", {});
    expect(calls).toHaveLength(1);
    expect(partOf(unasked.machines, "dev-ssh")?.capacity?.reportedAt).toBe(firstAt);

    clock.advance(1_000);
    answer = { ...SSH_READING, load: 0.75 };
    const second = await call(live, "machine.list", { refresh: true });
    expect(calls).toEqual(["test-box", "test-box"]);
    expect(partOf(second.machines, "dev-ssh")).toMatchObject({
      state: "online",
      capacity: { load: 0.75, workers: 0, reportedAt: clock.now().toISOString() },
    });
    expect(primaryPart(second.machines)?.capacity?.reportedAt).toBe(clock.now().toISOString());
  });

  it("leaves a connected joined device reporting on its 30-second interval during refresh", async () => {
    const { db, dataDir } = open();
    const clock = fakeClock();
    const joined: CapacityReading = { ...READING, ...EXTRA };
    applyReport(db, "dev-joined", joined, clock.now());
    const joinedAt = clock.now().toISOString();
    clock.advance(15_000);
    const live = services(db, dataDir, clock.now, () => Promise.resolve(SSH_READING));

    const refreshed = await call(live, "machine.list", { refresh: true });
    expect(partOf(refreshed.machines, "dev-joined")).toMatchObject({
      state: "online",
      capacity: { ...joined, reportedAt: joinedAt },
    });
    expect(partOf(refreshed.machines, "dev-joined")?.capacity?.reportedAt).toBe(joinedAt);
    expect(primaryPart(refreshed.machines)?.capacity?.reportedAt).toBe(clock.now().toISOString());
  });
});
