import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { deviceCapacity, parse } from "@chaeyn/classify-protocol";
import { eventsAfter, migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { renderEvent } from "../protocol/events.js";
import {
  CAPACITY_SCRIPT,
  PROBE_KEEP_MS,
  REPORT_INTERVAL_MS,
  REPORT_STALE_MS,
  applyReport,
  parseCapacityOutput,
  primaryCapacity,
  refreshSshCapacity,
  sweepCapacity,
  type CapacityReading,
  type SshReading,
} from "./capacity.js";
import { listDevices, readDevice, readFreeMemory } from "./devices.js";

const START = Date.parse("2026-01-02T03:04:05.000Z");
const READING: CapacityReading = { cores: 8, load: 1.5, totalMemory: 16_000, freeMemory: 9_000, workers: 2 };
const SSH_READING: SshReading = { cores: 4, load: 0.25, totalMemory: 8_000, freeMemory: 3_000 };
const MIB = 1024 ** 2;
const GPU = { name: "Test GPU", utilizationPct: 42, memoryTotalBytes: 24_576 * MIB, memoryUsedBytes: 8_192 * MIB };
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

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  const insert = db.prepare("INSERT INTO devices (id, name, kind, ssh_alias, paired_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)");
  const paired = new Date(START).toISOString();
  insert.run("dev-primary", "primary", "primary", null, paired, null);
  insert.run("dev-joined", "Laptop", "joined", null, paired, null);
  insert.run("dev-client", "Phone", "client", null, paired, null);
  insert.run("dev-gone", "Gone", "joined", null, paired, paired);
  insert.run("dev-ssh", "Box", "ssh", "test-box", paired, null);
  return db;
}

function countingProbe(answer: () => SshReading | null): { readonly calls: string[]; readonly probe: (host: string) => Promise<SshReading | null> } {
  const calls: string[] = [];
  return {
    calls,
    probe: (host) => {
      calls.push(host);
      return Promise.resolve(answer());
    },
  };
}

describe("capacity reports", () => {
  it("shows a joined device offline and the primary online before any report", () => {
    const db = open();
    expect(readDevice(db, "dev-primary")).toMatchObject({ state: "online" });
    expect(readDevice(db, "dev-joined")).toMatchObject({ state: "offline" });
    expect(readDevice(db, "dev-joined")).not.toHaveProperty("capacity");
    expect(readDevice(db, "dev-ssh")).not.toHaveProperty("state");
    expect(readDevice(db, "dev-client")).not.toHaveProperty("state");
  });

  it("sends one device event when the first report brings the device online", () => {
    const db = open();
    const clock = fakeClock();
    const before = newestSeq(db);
    expect(applyReport(db, "dev-joined", READING, clock.now())).toBe(true);
    const events = eventsAfter(db, before);
    expect(events.map((event) => [event.type, event.ref])).toEqual([["device", "dev-joined"]]);
    const [event] = events;
    if (event === undefined) throw new Error("expected a device event");
    expect(renderEvent(db, event, null)).toMatchObject({
      event: "device",
      data: { id: "dev-joined", state: "online", capacity: { ...READING, reportedAt: clock.now().toISOString() } },
    });
  });

  it("updates the row and sends no event for a plain report", () => {
    const db = open();
    const clock = fakeClock();
    applyReport(db, "dev-joined", READING, clock.now());
    const before = newestSeq(db);
    clock.advance(REPORT_INTERVAL_MS);
    const next = { ...READING, load: 3.25, freeMemory: 4_000, workers: 5 };
    expect(applyReport(db, "dev-joined", next, clock.now())).toBe(false);
    expect(eventsAfter(db, before)).toEqual([]);
    const listed = listDevices(db).find((device) => device.id === "dev-joined");
    expect(listed).toMatchObject({ state: "online", capacity: { ...next, reportedAt: clock.now().toISOString() } });
    expect(readFreeMemory(db).get("dev-joined")).toBe(4_000);
  });

  it("sends one event when the reports stop and one when they start again", () => {
    const db = open();
    const clock = fakeClock();
    applyReport(db, "dev-joined", READING, clock.now());
    const before = newestSeq(db);
    clock.advance(REPORT_STALE_MS);
    expect(sweepCapacity(db, () => true, clock.now())).toBe(0);
    expect(eventsAfter(db, before)).toEqual([]);
    clock.advance(1);
    expect(sweepCapacity(db, () => true, clock.now())).toBe(1);
    expect(sweepCapacity(db, () => true, clock.now())).toBe(0);
    expect(eventsAfter(db, before).map((event) => [event.type, event.ref])).toEqual([["device", "dev-joined"]]);
    expect(readDevice(db, "dev-joined")).toMatchObject({ state: "offline", capacity: READING });
    expect(readFreeMemory(db).has("dev-joined")).toBe(false);
    applyReport(db, "dev-joined", READING, clock.now());
    expect(eventsAfter(db, before)).toHaveLength(2);
    expect(readDevice(db, "dev-joined")).toMatchObject({ state: "online" });
  });

  it("turns a device offline when its connection is gone", () => {
    const db = open();
    const clock = fakeClock();
    applyReport(db, "dev-joined", READING, clock.now());
    const before = newestSeq(db);
    expect(sweepCapacity(db, () => false, clock.now())).toBe(1);
    expect(eventsAfter(db, before)).toHaveLength(1);
    expect(readDevice(db, "dev-joined")).toMatchObject({ state: "offline" });
  });

  it("refuses a report for a device that is not a joined device", () => {
    const db = open();
    const clock = fakeClock();
    for (const id of ["dev-primary", "dev-client", "dev-ssh", "dev-gone", "dev-none"]) {
      expect(() => applyReport(db, id, READING, clock.now())).toThrow(MethodError);
    }
    expect(eventsAfter(db, 0)).toEqual([]);
  });

  it("reads the primary capacity live with workers, GPUs, and storage", async () => {
    const db = open();
    const clock = fakeClock();
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = db.prepare(
      "INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, device_id, capabilities, started_at, updated_at) VALUES (?, 'bot-test', 'conv-test', 'terminal', 'p', ?, 't', ?, '[]', ?, ?)",
    );
    const at = clock.now().toISOString();
    insert.run("w-1", "running", "dev-primary", at, at);
    insert.run("w-2", "waiting", "dev-primary", at, at);
    insert.run("w-3", "done", "dev-primary", at, at);
    const dataDir = dirname(tempDatabaseFile());
    const first = await primaryCapacity(db, dataDir, clock.now());
    expect(first).toMatchObject({ workers: 2, reportedAt: clock.now().toISOString() });
    expect(first.cores).toBeGreaterThanOrEqual(1);
    expect(first.load).toBeGreaterThanOrEqual(0);
    expect(first.freeMemory).toBeLessThanOrEqual(first.totalMemory);
    expect(first.gpus).toEqual(expect.any(Array));
    expect(first.storage?.totalBytes).toBeGreaterThan(0);
    clock.advance(REPORT_STALE_MS + 1);
    expect(await primaryCapacity(db, dataDir, clock.now())).toMatchObject({ workers: 2, reportedAt: clock.now().toISOString() });
  });

  it("keeps the last known capacity with GPUs and storage when joined and ssh devices go offline", async () => {
    const db = open();
    const clock = fakeClock();
    const full: CapacityReading = { ...READING, ...EXTRA };
    applyReport(db, "dev-joined", full, clock.now());
    const joinedAt = clock.now().toISOString();
    clock.advance(REPORT_STALE_MS + 1);
    expect(sweepCapacity(db, () => true, clock.now())).toBe(1);
    expect(readDevice(db, "dev-joined")).toMatchObject({
      state: "offline",
      capacity: { ...full, reportedAt: joinedAt },
    });

    const reading = { ...SSH_READING, ...EXTRA };
    await refreshSshCapacity(db, clock.now, () => Promise.resolve(reading));
    const sshAt = clock.now().toISOString();
    clock.advance(PROBE_KEEP_MS + 1);
    await refreshSshCapacity(db, clock.now, () => Promise.resolve(null));
    expect(readDevice(db, "dev-ssh")).toMatchObject({
      state: "offline",
      capacity: { ...reading, workers: 0, reportedAt: sshAt },
    });
  });

  it("stores and exposes GPUs and storage, and reads an older capacity without them", () => {
    const db = open();
    const clock = fakeClock();
    const full: CapacityReading = { ...READING, ...EXTRA };
    applyReport(db, "dev-joined", full, clock.now());
    const reported = readDevice(db, "dev-joined");
    expect(reported).toMatchObject({
      state: "online",
      capacity: { ...full, reportedAt: clock.now().toISOString() },
    });
    if (reported === null || reported.capacity === undefined) throw new Error("expected capacity");
    expect(parse(deviceCapacity, reported.capacity).ok).toBe(true);
    db.prepare("UPDATE devices SET capacity = ? WHERE id = 'dev-joined'").run(
      JSON.stringify({ ...READING, state: "online", reportedAt: clock.now().toISOString() }),
    );
    const older = readDevice(db, "dev-joined");
    expect(older).toMatchObject({ state: "online", capacity: READING });
    if (older === null || older.capacity === undefined) throw new Error("expected capacity");
    expect(older.capacity).not.toHaveProperty("gpus");
    expect(older.capacity).not.toHaveProperty("storage");
  });
});

describe("ssh capacity probe", () => {
  it("does not probe again for a second placement within a minute", async () => {
    const db = open();
    const clock = fakeClock();
    const probe = countingProbe(() => SSH_READING);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(probe.calls).toEqual(["test-box"]);
    const first = clock.now().toISOString();
    expect(readDevice(db, "dev-ssh")).toMatchObject({ state: "online", capacity: { ...SSH_READING, workers: 0, reportedAt: first } });
    expect(readFreeMemory(db).get("dev-ssh")).toBe(3_000);
    clock.advance(PROBE_KEEP_MS - 1);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(probe.calls).toHaveLength(1);
    expect(readDevice(db, "dev-ssh")).toMatchObject({ capacity: { reportedAt: first } });
    clock.advance(1);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(probe.calls).toHaveLength(2);
    expect(readDevice(db, "dev-ssh")).toMatchObject({ capacity: { reportedAt: clock.now().toISOString() } });
  });

  it("probes again when a refresh forces it inside the kept-probe window", async () => {
    const db = open();
    const clock = fakeClock();
    const probe = countingProbe(() => SSH_READING);
    await refreshSshCapacity(db, clock.now, probe.probe);
    const first = clock.now().toISOString();
    clock.advance(1);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(probe.calls).toHaveLength(1);
    expect(readDevice(db, "dev-ssh")).toMatchObject({ capacity: { reportedAt: first } });
    await refreshSshCapacity(db, clock.now, probe.probe, { force: true });
    expect(probe.calls).toHaveLength(2);
    expect(readDevice(db, "dev-ssh")).toMatchObject({ capacity: { reportedAt: clock.now().toISOString() } });
  });

  it("shares one probe between placements that overlap", async () => {
    const db = open();
    const clock = fakeClock();
    const probe = countingProbe(() => SSH_READING);
    await Promise.all([refreshSshCapacity(db, clock.now, probe.probe), refreshSshCapacity(db, clock.now, probe.probe)]);
    expect(probe.calls).toHaveLength(1);
  });

  it("sends a device event only when the probe changes the state", async () => {
    const db = open();
    const clock = fakeClock();
    let answer: SshReading | null = SSH_READING;
    const probe = countingProbe(() => answer);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(eventsAfter(db, 0).map((event) => event.ref)).toEqual(["dev-ssh"]);
    clock.advance(PROBE_KEEP_MS);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(eventsAfter(db, 0)).toHaveLength(1);
    answer = null;
    clock.advance(PROBE_KEEP_MS);
    await refreshSshCapacity(db, clock.now, probe.probe);
    expect(eventsAfter(db, 0)).toHaveLength(2);
    expect(readDevice(db, "dev-ssh")).toMatchObject({ state: "offline", capacity: SSH_READING });
    expect(readFreeMemory(db).has("dev-ssh")).toBe(false);
  });

  it("treats a probe that throws as an unreachable device", async () => {
    const db = open();
    const clock = fakeClock();
    await refreshSshCapacity(db, clock.now, () => Promise.reject(new Error("no route")));
    expect(readDevice(db, "dev-ssh")).toMatchObject({ state: "offline" });
    expect(readDevice(db, "dev-ssh")).not.toHaveProperty("capacity");
  });

  it("counts the Workers the primary runs on the ssh device", async () => {
    const db = open();
    const clock = fakeClock();
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = db.prepare(
      "INSERT INTO workers (id, bot_id, conversation_id, kind, prompt, status, title, device_id, capabilities, started_at, updated_at) VALUES (?, 'bot-test', 'conv-test', 'terminal', 'p', ?, 't', ?, '[]', ?, ?)",
    );
    const at = clock.now().toISOString();
    insert.run("w-1", "running", "dev-ssh", at, at);
    insert.run("w-2", "waiting", "dev-ssh", at, at);
    insert.run("w-3", "done", "dev-ssh", at, at);
    insert.run("w-4", "running", "dev-primary", at, at);
    await refreshSshCapacity(db, clock.now, () => Promise.resolve(SSH_READING));
    expect(readDevice(db, "dev-ssh")).toMatchObject({ capacity: { workers: 2 } });
  });

  it("runs the probe script in a local shell", () => {
    const ran = spawnSync("sh", ["-s"], { input: CAPACITY_SCRIPT, encoding: "utf8" });
    expect(ran.status).toBe(0);
    const reading = parseCapacityOutput(ran.stdout);
    expect(reading).not.toBeNull();
    expect(reading?.cores).toBeGreaterThan(0);
    expect(reading?.totalMemory).toBeGreaterThanOrEqual(reading?.freeMemory ?? 0);
    expect(reading?.gpus).toEqual(expect.any(Array));
    expect(reading?.gpus?.length).toBeLessThanOrEqual(8);
    expect(reading?.storage?.totalBytes).toBeGreaterThan(0);
    expect(reading?.storage?.freeBytes).toBeLessThanOrEqual(reading?.storage?.totalBytes ?? 0);
  });

  it("collects GPUs from nvidia-smi and reports an empty list when it fails", () => {
    const bin = dirname(tempDatabaseFile());
    writeFileSync(join(bin, "nvidia-smi"), "#!/bin/sh\nprintf 'Test GPU, 37, 24576, 8192\\nSecond GPU, 0, 8192, 1024\\n'\n", { mode: 0o755 });
    const withGpu = runScript(bin);
    expect(withGpu.status).toBe(0);
    const reading = parseCapacityOutput(withGpu.stdout);
    expect(reading?.gpus).toEqual([
      { name: "Test GPU", utilizationPct: 37, memoryTotalBytes: 24_576 * MIB, memoryUsedBytes: 8_192 * MIB },
      { name: "Second GPU", utilizationPct: 0, memoryTotalBytes: 8_192 * MIB, memoryUsedBytes: 1_024 * MIB },
    ]);
    expect(reading?.storage?.totalBytes).toBeGreaterThan(0);

    writeFileSync(join(bin, "nvidia-smi"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const withoutGpu = runScript(bin);
    expect(withoutGpu.status).toBe(0);
    const empty = parseCapacityOutput(withoutGpu.stdout);
    expect(empty?.gpus).toEqual([]);
    expect(empty?.cores).toBeGreaterThan(0);
  });

  it("reads the probe script's answer", () => {
    expect(parseCapacityOutput("maru-capacity 1\n8\n0.52\n16000000000\n9000000000\n")).toEqual({
      cores: 8,
      load: 0.52,
      totalMemory: 16_000_000_000,
      freeMemory: 9_000_000_000,
    });
    expect(parseCapacityOutput("maru-runs 1\n8\n0.52\n1\n1\n")).toBeNull();
    expect(parseCapacityOutput("maru-capacity 1\n8\n0.52\n")).toBeNull();
    expect(parseCapacityOutput("maru-capacity 1\n8\nbusy\n1\n1\n")).toBeNull();
    expect(parseCapacityOutput("maru-capacity 1\n0\n0.5\n1\n1\n")).toBeNull();
  });

  it("reads GPUs and storage from the extended probe output", () => {
    const base = "maru-capacity 1\n8\n0.52\n16000000000\n9000000000\n";
    const core = { cores: 8, load: 0.52, totalMemory: 16_000_000_000, freeMemory: 9_000_000_000 };
    expect(
      parseCapacityOutput(
        `${base}maru-gpus 2\nTest GPU, 42, 24576, 8192\nOther GPU, 0, 8192, 1024\nmaru-storage 500000000000 200000000000\n`,
      ),
    ).toEqual({
      ...core,
      gpus: [GPU, { name: "Other GPU", utilizationPct: 0, memoryTotalBytes: 8_192 * MIB, memoryUsedBytes: 1_024 * MIB }],
      storage: STORAGE,
    });
    expect(parseCapacityOutput(`${base}maru-gpus 0\nmaru-storage 500000000000 200000000000\n`)).toEqual({
      ...core,
      gpus: [],
      storage: STORAGE,
    });
    expect(parseCapacityOutput(`${base}maru-gpus 0\n`)).toEqual({ ...core, gpus: [] });
  });

  it("drops only an invalid GPU or storage field and keeps the rest of the report", () => {
    const base = "maru-capacity 1\n8\n0.52\n16000000000\n9000000000\n";
    const core = { cores: 8, load: 0.52, totalMemory: 16_000_000_000, freeMemory: 9_000_000_000 };
    expect(parseCapacityOutput(`${base}maru-gpus 1\nTest GPU, 101, 1000, 500\nmaru-storage 500 200\n`)).toEqual({
      ...core,
      storage: { totalBytes: 500, freeBytes: 200 },
    });
    expect(parseCapacityOutput(`${base}maru-gpus 1\nTest GPU, N/A, 1000, 500\n`)).toEqual(core);
    expect(parseCapacityOutput(`${base}maru-gpus 2\nTest GPU, 10, 1000, 500\n`)).toEqual(core);
    expect(parseCapacityOutput(`${base}maru-gpus 0\nmaru-storage 100 200\n`)).toEqual({ ...core, gpus: [] });
    expect(parseCapacityOutput(`${base}maru-gpus 0\nmaru-storage abc 200\n`)).toEqual({ ...core, gpus: [] });
    expect(parseCapacityOutput(`${base}maru-gpus 0\nmaru-storage 0 0\n`)).toEqual({ ...core, gpus: [] });
    expect(parseCapacityOutput(`${base}maru-gpus many\nmaru-storage 500 200\n`)).toEqual({
      ...core,
      storage: { totalBytes: 500, freeBytes: 200 },
    });
    expect(parseCapacityOutput("maru-capacity 1\n8\nbusy\n1\n1\nmaru-gpus 0\n")).toBeNull();
  });

  it("caps the extended GPU list at eight", () => {
    const lines = ["maru-capacity 1", "8", "0.3", "16000000000", "9000000000", "maru-gpus 10"];
    for (let index = 0; index < 10; index += 1) lines.push(`GPU ${String(index)}, 10, 1024, 512`);
    lines.push("maru-storage 500000000000 200000000000");
    const reading = parseCapacityOutput(lines.join("\n"));
    expect(reading?.gpus).toHaveLength(8);
    expect(reading?.gpus?.[7]?.name).toBe("GPU 7");
    expect(reading?.storage).toEqual(STORAGE);
  });

  it("keeps GPUs and storage from the ssh probe in the device capacity", async () => {
    const db = open();
    const clock = fakeClock();
    const reading = { ...SSH_READING, ...EXTRA };
    await refreshSshCapacity(db, clock.now, () => Promise.resolve(reading));
    expect(readDevice(db, "dev-ssh")).toMatchObject({
      state: "online",
      capacity: { ...reading, workers: 0, reportedAt: clock.now().toISOString() },
    });
  });
});

function runScript(bin: string): SpawnSyncReturns<string> {
  return spawnSync("sh", ["-s"], {
    input: CAPACITY_SCRIPT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
  });
}
