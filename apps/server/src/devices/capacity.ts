import type { DatabaseSync } from "node:sqlite";
import {
  deviceCapacity,
  deviceReading,
  isPlainObject,
  MAX_CAPACITY_GPUS,
  parse,
  type DeviceCapacity,
  type DeviceGpu,
  type DeviceState,
  type DeviceStorage,
} from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { parseGpuCsv, readLocalCapacity, storageReading, type CapacityReading } from "./capacity-reading.js";
import { runSshScript } from "./ssh.js";

export { readLocalCapacity, type CapacityReading };

export const REPORT_INTERVAL_MS = 30_000;
export const REPORT_STALE_MS = 90_000;
export const PROBE_KEEP_MS = 60_000;


const CAPACITY_HEADER = "maru-capacity 1";
const GPU_COUNT_MARKER = "maru-gpus ";
const STORAGE_MARKER = "maru-storage ";

export const CAPACITY_SCRIPT = [
  `echo '${CAPACITY_HEADER}'`,
  "getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1",
  "if [ -r /proc/loadavg ]; then cut -d' ' -f1 /proc/loadavg; else sysctl -n vm.loadavg | awk '{print $2}'; fi",
  "if [ -r /proc/meminfo ]; then",
  "  awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{printf \"%.0f\\n%.0f\\n\", t*1024, a*1024}' /proc/meminfo",
  "else",
  "  sysctl -n hw.memsize",
  "  vm_stat | awk '/page size of/{s=$8} /^Pages (free|inactive|purgeable|speculative):/{p+=$NF} END{printf \"%.0f\\n\", p*s}'",
  "fi",
  "gpus=''",
  "if command -v nvidia-smi >/dev/null 2>&1; then",
  "  gpus=$(nvidia-smi --query-gpu=name,utilization.gpu,memory.total,memory.used --format=csv,noheader,nounits 2>/dev/null | head -n 8)",
  "fi",
  "printf '%s\\n' \"$gpus\" | awk 'NF { n++; line[n]=$0 } END { print \"maru-gpus \" (n + 0); for (i = 1; i <= n; i++) print line[i] }'",
  "storage_path=\"${HOME:-/}\"",
  "if [ -n \"${HOME:-}\" ] && [ -d \"$HOME/.maru\" ]; then storage_path=\"$HOME/.maru\"; fi",
  "df -Pk \"$storage_path\" 2>/dev/null | awk 'NR == 2 && $2 ~ /^[0-9]+$/ && $4 ~ /^[0-9]+$/ { printf \"maru-storage %.0f %.0f\\n\", $2 * 1024, $4 * 1024 }'",
  "",
].join("\n");

export type SshReading = Omit<CapacityReading, "workers">;
export type CapacityProbe = (host: string) => Promise<SshReading | null>;

interface DeviceStatus {
  readonly state?: DeviceState;
  readonly capacity?: DeviceCapacity;
}

interface SweepHost {
  readonly db: DatabaseSync;
  readonly hub: { connected(device: string): boolean; flush(): void };
  readonly now: () => Date;
}

interface KeptProbe {
  readonly at: number;
  readonly done: Promise<void>;
}

const keptProbes = new WeakMap<DatabaseSync, Map<string, KeptProbe>>();

export function statusOf(kind: string, stored: unknown): DeviceStatus {
  const state = stateOf(kind, stored);
  const capacity = capacityOf(stored);
  return { ...(state === null ? {} : { state }), ...(capacity === null ? {} : { capacity }) };
}

export function applyReport(db: DatabaseSync, deviceId: string, reading: CapacityReading, now: Date): boolean {
  return withTransaction(db, () => {
    const row = db.prepare("SELECT id, kind, capacity, revoked_at FROM devices WHERE id = ?").get(deviceId);
    if (row === undefined || text(row, "kind") !== "joined" || textOrNull(row, "revoked_at") !== null) {
      throw new MethodError("forbidden", "only a joined device reports its own capacity");
    }
    return store(db, row, { ...reading, state: "online", reportedAt: now.toISOString() }, now);
  });
}

export function sweepCapacity(db: DatabaseSync, connected: (device: string) => boolean, now: Date): number {
  return withTransaction(db, () => {
    const rows = db
      .prepare("SELECT id, kind, capacity FROM devices WHERE kind = 'joined' AND json_extract(capacity, '$.state') = 'online'")
      .all();
    let changed = 0;
    for (const row of rows) {
      if (connected(text(row, "id")) && !isStale(jsonOrNull(row, "capacity"), now)) continue;
      if (store(db, row, { ...storedOf(row), state: "offline" }, now)) changed += 1;
    }
    return changed;
  });
}

export function startCapacitySweep(host: SweepHost, intervalMs = REPORT_INTERVAL_MS): () => void {
  const timer = setInterval(() => {
    if (sweepCapacity(host.db, (device) => host.hub.connected(device), host.now()) > 0) host.hub.flush();
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}

export async function refreshSshCapacity(
  db: DatabaseSync,
  now: () => Date,
  probe: CapacityProbe,
  options: { readonly force?: boolean } = {},
): Promise<void> {
  const kept = keptProbesOf(db);
  const rows = db.prepare("SELECT id, ssh_alias FROM devices WHERE kind = 'ssh' AND revoked_at IS NULL").all();
  await Promise.all(
    rows.map((row) => {
      const id = text(row, "id");
      const at = now().getTime();
      const last = kept.get(id);
      if (options.force !== true && last !== undefined && at >= last.at && at - last.at < PROBE_KEEP_MS) return last.done;
      const done = probe(text(row, "ssh_alias"))
        .catch(() => null)
        .then((reading) => {
          applyProbe(db, id, reading, now());
        });
      kept.set(id, { at, done });
      return done;
    }),
  );
}

export function sshCapacityProbe(dataDir: string, env: NodeJS.ProcessEnv): CapacityProbe {
  return async (host) => {
    const result = await runSshScript(host, dataDir, env, CAPACITY_SCRIPT);
    return result.ok ? parseCapacityOutput(result.stdout) : null;
  };
}

export function parseCapacityOutput(stdout: string): SshReading | null {
  const [header, ...lines] = stdout.split("\n").map((line) => line.trim());
  if (header !== CAPACITY_HEADER) return null;
  const values = lines.slice(0, 4);
  if (values.length < 4 || values.includes("")) return null;
  const [cores, load, totalMemory, freeMemory] = values.map(Number);
  const base = parse(deviceReading, { cores, load, totalMemory, freeMemory });
  if (!base.ok) return null;
  const extra = lines.slice(4);
  const gpus = parseGpuLines(extra);
  const storage = parseStorageLine(extra);
  const parsed = parse(deviceReading, {
    ...base.value,
    ...(gpus === undefined ? {} : { gpus }),
    ...(storage === undefined ? {} : { storage }),
  });
  return parsed.ok ? parsed.value : null;
}

function parseGpuLines(lines: readonly string[]): DeviceGpu[] | undefined {
  const marker = lines.findIndex((line) => line.startsWith(GPU_COUNT_MARKER));
  const markerLine = marker === -1 ? undefined : lines[marker];
  if (markerLine === undefined) return undefined;
  const rawCount = markerLine.slice(GPU_COUNT_MARKER.length);
  if (!/^\d+$/.test(rawCount)) return undefined;
  const count = Number(rawCount);
  const entries = lines.slice(marker + 1, marker + 1 + count);
  if (entries.length < count) return undefined;
  const gpus: DeviceGpu[] = [];
  for (const entry of entries.slice(0, MAX_CAPACITY_GPUS)) {
    const gpu = parseGpuCsv(entry);
    if (gpu === null) return undefined;
    gpus.push(gpu);
  }
  return gpus;
}

function parseStorageLine(lines: readonly string[]): DeviceStorage | undefined {
  const line = lines.find((entry) => entry.startsWith(STORAGE_MARKER));
  if (line === undefined) return undefined;
  const parts = line
    .slice(STORAGE_MARKER.length)
    .split(/\s+/)
    .filter((part) => part.length > 0);
  const [rawTotal, rawFree] = parts;
  if (parts.length !== 2 || rawTotal === undefined || rawFree === undefined) return undefined;
  if (!/^\d+$/.test(rawTotal) || !/^\d+$/.test(rawFree)) return undefined;
  return storageReading(Number(rawTotal), Number(rawFree)) ?? undefined;
}

function applyProbe(db: DatabaseSync, deviceId: string, reading: SshReading | null, now: Date): void {
  withTransaction(db, () => {
    const row = db.prepare("SELECT id, kind, capacity FROM devices WHERE id = ? AND kind = 'ssh'").get(deviceId);
    if (row === undefined) return;
    if (reading === null) {
      store(db, row, { ...storedOf(row), state: "offline" }, now);
      return;
    }
    const workers = runningWorkers(db, deviceId);
    store(db, row, { ...reading, workers, state: "online", reportedAt: now.toISOString() }, now);
  });
}

function store(db: DatabaseSync, row: Row, next: Record<string, unknown> & { readonly state: DeviceState }, now: Date): boolean {
  const id = text(row, "id");
  const changed = stateOf(text(row, "kind"), jsonOrNull(row, "capacity")) !== next.state;
  db.prepare("UPDATE devices SET capacity = ? WHERE id = ?").run(JSON.stringify(next), id);
  if (changed) appendEvent(db, { type: "device", ref: id, createdAt: now.toISOString() });
  return changed;
}

function storedOf(row: Row): Record<string, unknown> {
  const stored = jsonOrNull(row, "capacity");
  return isPlainObject(stored) ? stored : {};
}

function stateOf(kind: string, stored: unknown): DeviceState | null {
  if (kind === "primary") return "online";
  if (isPlainObject(stored) && (stored.state === "online" || stored.state === "offline")) return stored.state;
  return kind === "joined" ? "offline" : null;
}

function capacityOf(stored: unknown): DeviceCapacity | null {
  if (!isPlainObject(stored)) return null;
  const parsed = parse(deviceCapacity, {
    cores: stored.cores,
    load: stored.load,
    totalMemory: stored.totalMemory,
    freeMemory: stored.freeMemory,
    workers: stored.workers,
    ...(stored.gpus === undefined ? {} : { gpus: stored.gpus }),
    ...(stored.storage === undefined ? {} : { storage: stored.storage }),
    reportedAt: stored.reportedAt,
  });
  return parsed.ok ? parsed.value : null;
}

function isStale(stored: unknown, now: Date): boolean {
  const capacity = capacityOf(stored);
  if (capacity === null) return true;
  const age = now.getTime() - Date.parse(capacity.reportedAt);
  return !(age <= REPORT_STALE_MS);
}

export function primaryWorkers(db: DatabaseSync): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS running FROM workers WHERE device_id = (SELECT id FROM devices WHERE kind = 'primary' AND revoked_at IS NULL) AND status IN ('running', 'waiting', 'blocked')",
    )
    .get();
  return row === undefined ? 0 : int(row, "running");
}

export async function primaryCapacity(db: DatabaseSync, dataDir: string, now: Date): Promise<DeviceCapacity> {
  return { ...(await readLocalCapacity(primaryWorkers(db), { dataDir })), reportedAt: now.toISOString() };
}

function runningWorkers(db: DatabaseSync, deviceId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS running FROM workers WHERE device_id = ? AND status IN ('running', 'waiting', 'blocked')")
    .get(deviceId);
  return row === undefined ? 0 : int(row, "running");
}

function keptProbesOf(db: DatabaseSync): Map<string, KeptProbe> {
  const known = keptProbes.get(db);
  if (known !== undefined) return known;
  const fresh = new Map<string, KeptProbe>();
  keptProbes.set(db, fresh);
  return fresh;
}
