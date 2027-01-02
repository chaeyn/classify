import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface DuplexLease {
  readonly callId: string;
  readonly deviceId: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly release?: readonly string[] | null;
  readonly workerPid?: number;
  readonly workerStart?: string;
  readonly notice?: string;
  readonly notified?: boolean;
}

export function duplexLeasePath(dataDir: string): string {
  return join(dataDir, "voice", "duplex-lease.json");
}

function argvOf(value: unknown): readonly string[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0 || value.length > 64) return undefined;
  const parts: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 1024) return undefined;
    parts.push(entry);
  }
  return parts;
}

function leaseOf(value: unknown): DuplexLease | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const callId = typeof record["callId"] === "string" ? record["callId"] : "";
  const deviceId = typeof record["deviceId"] === "string" ? record["deviceId"] : "";
  const pid = typeof record["pid"] === "number" && Number.isInteger(record["pid"]) ? record["pid"] : 0;
  const startedAt = typeof record["startedAt"] === "string" ? record["startedAt"] : "";
  const release = argvOf(record["release"]);
  const workerPid =
    typeof record["workerPid"] === "number" && Number.isInteger(record["workerPid"]) && record["workerPid"] > 0
      ? record["workerPid"]
      : undefined;
  const workerStart = typeof record["workerStart"] === "string" && record["workerStart"].length > 0 ? record["workerStart"] : undefined;
  const notice = typeof record["notice"] === "string" && record["notice"].length > 0 ? record["notice"] : undefined;
  const notified = record["notified"] === true ? true : undefined;
  return {
    callId,
    deviceId,
    pid,
    startedAt,
    ...(release === undefined ? {} : { release }),
    ...(workerPid === undefined ? {} : { workerPid }),
    ...(workerStart === undefined ? {} : { workerStart }),
    ...(notice === undefined ? {} : { notice }),
    ...(notified === undefined ? {} : { notified }),
  };
}

export async function readDuplexLease(dataDir: string): Promise<DuplexLease | null> {
  try {
    const raw = await readFile(duplexLeasePath(dataDir), "utf8");
    const parsed: unknown = JSON.parse(raw);
    return leaseOf(parsed) ?? { callId: "", deviceId: "", pid: 0, startedAt: "" };
  } catch {
    return null;
  }
}

export async function writeDuplexLease(dataDir: string, lease: DuplexLease): Promise<void> {
  const path = duplexLeasePath(dataDir);
  await mkdir(dirname(path), { recursive: true });
  const next = `${path}.next`;
  await writeFile(next, JSON.stringify(lease), { mode: 0o600 });
  await chmod(next, 0o600);
  await rename(next, path);
}

export async function removeDuplexLease(dataDir: string): Promise<void> {
  await rm(duplexLeasePath(dataDir), { force: true });
}
