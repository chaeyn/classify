import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface DuplexLease {
  readonly callId: string;
  readonly deviceId: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly notice?: string;
}

export function duplexLeasePath(dataDir: string): string {
  return join(dataDir, "voice", "duplex-lease.json");
}

function leaseOf(value: unknown): DuplexLease | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const callId = typeof record["callId"] === "string" ? record["callId"] : "";
  const deviceId = typeof record["deviceId"] === "string" ? record["deviceId"] : "";
  const pid = typeof record["pid"] === "number" && Number.isInteger(record["pid"]) ? record["pid"] : 0;
  const startedAt = typeof record["startedAt"] === "string" ? record["startedAt"] : "";
  const notice = typeof record["notice"] === "string" && record["notice"].length > 0 ? record["notice"] : undefined;
  return { callId, deviceId, pid, startedAt, ...(notice === undefined ? {} : { notice }) };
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
  await writeFile(next, JSON.stringify(lease));
  await rename(next, path);
}

export async function removeDuplexLease(dataDir: string): Promise<void> {
  await rm(duplexLeasePath(dataDir), { force: true });
}
