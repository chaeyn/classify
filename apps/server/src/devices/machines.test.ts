import { sign } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { eventsAfter, migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { newDeviceKey } from "../join/files.js";
import { replacementMessage, retirePreviousJoin } from "./replacement.js";
import { MethodError } from "../protocol/errors.js";
import { listMachines, recordMachineId, revokeMachine, stopMachineDaemon } from "./machines.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2026-01-03T00:00:00.000Z";
const MAC = "a".repeat(64);
const PC = "b".repeat(64);
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  dbs.push(db);
  migrate(db);
  return db;
}

function add(db: DatabaseSync, id: string, name: string, kind: string, extra: { machine?: string; seen?: string; alias?: string } = {}): void {
  db.prepare(
    "INSERT INTO devices (id, name, kind, ssh_alias, paired_at, last_seen_at, machine_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, name, kind, extra.alias ?? null, NOW, extra.seen ?? null, extra.machine ?? null);
}

const offline = (): boolean => false;

function revokedIds(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT id FROM devices WHERE revoked_at IS NOT NULL ORDER BY id")
    .all()
    .map((row) => String(row.id));
}

describe("one row per machine", () => {
  it("merges the app and the daemon that report the same machine, named after the daemon", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    add(db, "daemon-1", "mac", "joined", { machine: MAC });
    const [machine, ...rest] = listMachines(db, (id) => id === "app-1");
    expect(rest).toEqual([]);
    expect(machine).toMatchObject({
      id: MAC,
      name: "mac",
      merged: true,
      state: "online",
      app: { id: "app-1", kind: "client", state: "online" },
      daemon: { id: "daemon-1", kind: "joined", state: "offline" },
    });
  });

  it("shows the app alone as a machine with no daemon", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    expect(listMachines(db, offline)).toMatchObject([
      { id: MAC, name: "Maru (desktop)", merged: false, state: "offline", app: { id: "app-1" }, daemon: null },
    ]);
  });

  it("keeps records without a machine id apart, then merges them once both report one without a new pairing", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client");
    add(db, "daemon-1", "mac", "joined");
    const before = listMachines(db, offline);
    expect(before.map((machine) => machine.id).sort()).toEqual(["app-1", "daemon-1"]);
    expect(before.every((machine) => !machine.merged)).toBe(true);

    recordMachineId(db, "app-1", MAC, undefined, NOW);
    expect(listMachines(db, offline)).toHaveLength(2);
    recordMachineId(db, "daemon-1", MAC, "1.4.0", NOW);

    const after = listMachines(db, offline);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: MAC, merged: true, version: "1.4.0", app: { id: "app-1" }, daemon: { id: "daemon-1" } });
    expect(revokedIds(db)).toEqual([]);
  });

  it("keeps two machines apart and shows an ssh device as its own machine", () => {
    const db = open();
    add(db, "app-1", "Mac app", "client", { machine: MAC });
    add(db, "daemon-2", "pc", "joined", { machine: PC });
    add(db, "ssh-1", "box", "ssh", { alias: "test-box" });
    const machines = listMachines(db, offline);
    expect(machines.map((machine) => machine.id).sort()).toEqual([MAC, PC, "ssh-1"].sort());
    expect(machines.find((machine) => machine.id === "ssh-1")).toMatchObject({
      merged: false,
      app: null,
      daemon: { kind: "ssh", sshAlias: "test-box" },
    });
  });

  it("puts the app on the primary's machine when the main device runs here", () => {
    const db = open();
    add(db, "primary-1", "primary", "primary", { machine: MAC });
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    expect(listMachines(db, offline)).toMatchObject([
      { id: MAC, name: "primary", merged: true, state: "online", daemon: { kind: "primary" }, app: { id: "app-1" } },
    ]);
  });

  it("shows the most recently seen app and hides the older one", () => {
    const db = open();
    add(db, "app-old", "Maru (desktop)", "client", { machine: MAC, seen: NOW });
    add(db, "app-new", "Maru (desktop)", "client", { machine: MAC, seen: LATER });
    expect(listMachines(db, offline)[0]?.app?.id).toBe("app-new");
  });

  it("leaves a revoked record out of the list", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    add(db, "daemon-1", "mac", "joined", { machine: MAC });
    stopMachineDaemon(db, MAC, "person", NOW);
    expect(listMachines(db, offline)[0]).toMatchObject({ merged: false, daemon: null, app: { id: "app-1" } });
  });
});

describe("recordMachineId", () => {
  it("writes the id once, adds the version, and only raises an event on a change", () => {
    const db = open();
    add(db, "daemon-1", "mac", "joined");
    const start = newestSeq(db);
    expect(recordMachineId(db, "daemon-1", MAC, "1.4.0", NOW)).toBe(true);
    expect(recordMachineId(db, "daemon-1", MAC, "1.4.0", NOW)).toBe(false);
    expect(recordMachineId(db, "daemon-1", MAC, undefined, NOW)).toBe(false);
    expect(eventsAfter(db, start)).toHaveLength(1);
    expect(recordMachineId(db, "daemon-1", PC, undefined, LATER)).toBe(true);
    expect(listMachines(db, offline)[0]).toMatchObject({ id: PC, version: "1.4.0" });
  });

  it("refuses an ssh device, a revoked device, and an unknown device", () => {
    const db = open();
    add(db, "ssh-1", "box", "ssh", { alias: "test-box" });
    add(db, "daemon-1", "mac", "joined");
    stopMachineDaemon(db, "daemon-1", "person", NOW);
    expect(() => recordMachineId(db, "ssh-1", MAC, undefined, NOW)).toThrow(MethodError);
    expect(() => recordMachineId(db, "daemon-1", MAC, undefined, NOW)).toThrow(/revoked/);
    expect(() => recordMachineId(db, "nobody", MAC, undefined, NOW)).toThrow(/no device/);
  });
});

describe("revoking a machine", () => {
  it("cuts the app and the daemon together, including an older app record", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    add(db, "app-old", "Maru (desktop)", "client", { machine: MAC });
    add(db, "daemon-1", "mac", "joined", { machine: MAC });
    add(db, "daemon-2", "pc", "joined", { machine: PC });
    expect(revokeMachine(db, MAC, "person", NOW).sort()).toEqual(["app-1", "app-old", "daemon-1"]);
    expect(revokedIds(db)).toEqual(["app-1", "app-old", "daemon-1"]);
    expect(listMachines(db, offline).map((machine) => machine.id)).toEqual([PC]);
    const audit = db.prepare("SELECT action FROM audit WHERE actor = 'person' ORDER BY id").all();
    expect(audit.map((row) => row.action)).toEqual(["machine.revoke", "machine.revoke", "machine.revoke"]);
  });

  it("revokes an old record that never reported a machine by its device id", () => {
    const db = open();
    add(db, "daemon-1", "mac", "joined");
    expect(revokeMachine(db, "daemon-1", "person", NOW)).toEqual(["daemon-1"]);
  });

  it("is safe to repeat and says when the machine is unknown", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    revokeMachine(db, MAC, "person", NOW);
    expect(revokeMachine(db, MAC, "person", LATER)).toEqual([]);
    expect(() => revokeMachine(db, PC, "person", NOW)).toThrow(/no machine/);
  });

  it("refuses a machine that holds the primary and changes nothing", () => {
    const db = open();
    add(db, "primary-1", "primary", "primary", { machine: MAC });
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    expect(() => revokeMachine(db, MAC, "person", NOW)).toThrow(/main device cannot be revoked/);
    expect(revokedIds(db)).toEqual([]);
  });

  it("carries device capacity with GPUs and storage on the machine part", () => {
    const db = open();
    add(db, "daemon-1", "pc", "joined", { machine: PC });
    const gpus = [{ name: "Test GPU", utilizationPct: 40, memoryTotalBytes: 8_000_000_000, memoryUsedBytes: 1_000_000_000 }];
    const storage = { totalBytes: 500_000_000_000, freeBytes: 200_000_000_000 };
    const capacity = { cores: 8, load: 0.5, totalMemory: 16_000, freeMemory: 9_000, workers: 2, gpus, storage };
    db.prepare("UPDATE devices SET capacity = ? WHERE id = ?").run(
      JSON.stringify({ ...capacity, state: "online", reportedAt: NOW }),
      "daemon-1",
    );
    expect(listMachines(db, offline)[0]?.daemon?.capacity).toEqual({ ...capacity, reportedAt: NOW });

    const older = { cores: 4, load: 0.25, totalMemory: 8_000, freeMemory: 3_000, workers: 0, reportedAt: NOW };
    db.prepare("UPDATE devices SET capacity = ? WHERE id = ?").run(
      JSON.stringify({ ...older, state: "online" }),
      "daemon-1",
    );
    const machine = listMachines(db, offline)[0];
    expect(machine?.daemon?.capacity).toEqual(older);
    expect(machine?.daemon?.capacity).not.toHaveProperty("gpus");
    expect(machine?.daemon?.capacity).not.toHaveProperty("storage");
  });
});

describe("stopping only the daemon", () => {
  it("revokes the daemon and keeps the app paired", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    add(db, "daemon-1", "mac", "joined", { machine: MAC });
    expect(stopMachineDaemon(db, MAC, "person", NOW)).toEqual(["daemon-1"]);
    expect(revokedIds(db)).toEqual(["daemon-1"]);
    expect(stopMachineDaemon(db, MAC, "person", LATER)).toEqual([]);
  });

  it("does nothing on an app-only machine", () => {
    const db = open();
    add(db, "app-1", "Maru (desktop)", "client", { machine: MAC });
    expect(stopMachineDaemon(db, MAC, "person", NOW)).toEqual([]);
    expect(revokedIds(db)).toEqual([]);
  });

  it("refuses the primary and an ssh device", () => {
    const db = open();
    add(db, "primary-1", "primary", "primary", { machine: MAC });
    add(db, "ssh-1", "box", "ssh", { alias: "test-box" });
    expect(() => stopMachineDaemon(db, MAC, "person", NOW)).toThrow(/main device/);
    expect(() => stopMachineDaemon(db, "ssh-1", "person", NOW)).toThrow(/ssh device has no daemon/);
  });
});

describe("joined daemon replacement", () => {
  it("requires the previous key and a matching offline joined record, then audits once", () => {
    const db = open();
    const old = newDeviceKey();
    const current = newDeviceKey();
    const other = newDeviceKey();
    const insert = db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, machine_id, paired_at) VALUES (?, 'test-box', ?, ?, ?, ?)",
    );
    insert.run("old", "joined", old.publicKey, MAC, NOW);
    insert.run("other", "joined", other.publicKey, MAC, NOW);
    insert.run("new", "joined", current.publicKey, PC, LATER);
    const signature = sign(null, replacementMessage("new", current.publicKey), old.privateKey).toString("base64url");
    const retire = (proof: string, connected = offline) => {
      retirePreviousJoin(db, "new", proof, connected, "new", LATER);
    };
    retire(signature);
    expect(revokedIds(db)).toEqual([]);
    db.prepare("UPDATE devices SET machine_id = ? WHERE id = 'new'").run(MAC);
    retire(signature, () => true);
    retire(sign(null, replacementMessage("other", current.publicKey), old.privateKey).toString("base64url"));
    retire(sign(null, replacementMessage("new", other.publicKey), old.privateKey).toString("base64url"));
    db.prepare("UPDATE devices SET kind = 'client' WHERE id = 'old'").run();
    retire(signature);
    expect(revokedIds(db)).toEqual([]);
    db.prepare("UPDATE devices SET kind = 'joined' WHERE id = 'old'").run();
    retire(signature);
    retire(signature);
    expect(revokedIds(db)).toEqual(["old"]);
    expect(db.prepare("SELECT actor, target FROM audit WHERE action = 'device.revoke'").all()).toEqual([{ actor: "new", target: "old" }]);
  });
});
