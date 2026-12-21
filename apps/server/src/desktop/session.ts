import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { McpClient } from "../connectors/connectors.js";
import type { CommandRunner } from "./runner.js";

type DesktopNetwork = "open" | "restricted";
type DesktopState = "running" | "stopped";

export type TaskRecord = {
  readonly task: string;
  readonly success: boolean;
  readonly costUsd: number;
};

export type DesktopRecord = {
  readonly bot: string;
  readonly device: string | null;
  readonly state: DesktopState;
  readonly container: string;
  readonly backend?: "linux" | "mac" | "remote";
  readonly takenOver: boolean;
  readonly network: DesktopNetwork;
  readonly idleMinutes: number;
  readonly startedAt: string;
  readonly lastUsedAt: string;
  readonly viewHost: string;
  readonly viewPort: number;
  readonly viewToken: string;
  readonly fallback: Readonly<Record<string, number>>;
  readonly records: readonly TaskRecord[];
};

export type PublicDesktop = {
  readonly bot: string;
  readonly device: string | null;
  readonly state: DesktopState;
  readonly container: string;
  readonly takenOver: boolean;
  readonly network: DesktopNetwork;
  readonly idleMinutes: number;
  readonly startedAt: string;
  readonly lastUsedAt: string;
  readonly viewHost: string;
  readonly viewPort: number;
};

export type DesktopContext = {
  readonly dataDir: string;
  readonly now: () => Date;
  readonly run: CommandRunner;
  readonly db?: DatabaseSync;
  readonly platform?: NodeJS.Platform;
  readonly mcp?: McpClient;
  readonly remote?: RemoteDesktop;
  readonly keepImage?: (imageBase64: string) => void;
};

type RemoteReply = { readonly ok: boolean; readonly text: string; readonly imageBase64?: string };

export interface RemoteDesktop {
  joined(device: string): string | null;
  online(device: string): boolean;
  call(device: string, bot: string, name: string, args: Record<string, unknown>): Promise<RemoteReply>;
  stop(device: string, bot: string, remove: boolean): Promise<void>;
}

export function isHostless(record: Pick<DesktopRecord, "backend">): boolean {
  return record.backend === "mac" || record.backend === "remote";
}

function sessionsPath(dataDir: string): string {
  return join(dataDir, "desktop", "sessions.json");
}

export function publicSession(record: DesktopRecord): PublicDesktop {
  return {
    bot: record.bot,
    device: record.device,
    state: record.state,
    container: record.container,
    takenOver: record.takenOver,
    network: record.network,
    idleMinutes: record.idleMinutes,
    startedAt: record.startedAt,
    lastUsedAt: record.lastUsedAt,
    viewHost: record.viewHost,
    viewPort: record.viewPort,
  };
}

export function freshToken(): string {
  return randomBytes(24).toString("hex");
}

export async function readSessions(dataDir: string): Promise<DesktopRecord[]> {
  try {
    const raw = await readFile(sessionsPath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const sessions: DesktopRecord[] = [];
    for (const entry of parsed) {
      const record = readRecord(entry);
      if (record !== null) sessions.push(record);
    }
    return sessions;
  } catch {
    return [];
  }
}

export async function writeSessions(dataDir: string, sessions: readonly DesktopRecord[]): Promise<void> {
  const dir = join(dataDir, "desktop");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = sessionsPath(dataDir);
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(sessions), { mode: 0o600 });
  await rename(temp, path);
}

let tail: Promise<void> = Promise.resolve();

export function withSessions<T>(work: () => Promise<T>): Promise<T> {
  const run = tail.then(work, work);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function readRecord(value: unknown): DesktopRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.bot !== "string" || row.bot.length === 0) return null;
  if (row.state !== "running" && row.state !== "stopped") return null;
  if (typeof row.container !== "string" || row.container.length === 0) return null;
  if (typeof row.viewToken !== "string" || row.viewToken.length === 0) return null;
  const startedAt = typeof row.startedAt === "string" ? row.startedAt : "1970-01-01T00:00:00.000Z";
  const lastUsedAt = typeof row.lastUsedAt === "string" ? row.lastUsedAt : startedAt;
  const idle = typeof row.idleMinutes === "number" && Number.isInteger(row.idleMinutes) ? row.idleMinutes : 30;
  const port = typeof row.viewPort === "number" && Number.isInteger(row.viewPort) ? row.viewPort : 0;
  return {
    bot: row.bot,
    device: typeof row.device === "string" ? row.device : null,
    state: row.state,
    container: row.container,
    takenOver: row.takenOver === true,
    network: row.network === "restricted" ? "restricted" : "open",
    idleMinutes: Math.min(1440, Math.max(1, idle)),
    startedAt,
    lastUsedAt,
    viewHost: typeof row.viewHost === "string" && row.viewHost.length > 0 ? row.viewHost : "127.0.0.1",
    viewPort: Math.min(65535, Math.max(0, port)),
    viewToken: row.viewToken,
    fallback: countMap(row.fallback),
    records: taskList(row.records),
    ...(row.backend === "mac" ? { backend: "mac" as const } : {}),
    ...(row.backend === "remote" && typeof row.device === "string" ? { backend: "remote" as const } : {}),
  };
}

function countMap(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const counts: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "number" && Number.isInteger(entry) && entry >= 0) counts[key] = entry;
  }
  return counts;
}

function taskList(value: unknown): TaskRecord[] {
  if (!Array.isArray(value)) return [];
  const tasks: TaskRecord[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.task !== "string" || typeof row.costUsd !== "number" || !Number.isFinite(row.costUsd)) continue;
    tasks.push({ task: row.task, success: row.success === true, costUsd: row.costUsd });
  }
  return tasks;
}
