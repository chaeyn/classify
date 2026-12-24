import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse, workerAdapter, type AdapterName, type Worker, type WorkerAdapter } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV } from "../approvals/token.js";
import { dataPaths } from "../daemon/paths.js";
import { json, text } from "../db/rows.js";
import type { Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { skillFolder } from "../skills/skills.js";
import { readWorker, updateWorker } from "./workers.js";

const ENDED = new Set(["done", "failed", "cancelled", "stale"]);

const LOCAL = { kind: "local" } as const;

interface Spec {
  readonly script: string;
  readonly keyEnv: string;
  readonly args: (adapter: WorkerAdapter) => string[];
}

const SPECS: { readonly [K in AdapterName]: Spec } = {
  "cursor-cloud": {
    script: "cursor-cloud.mjs",
    keyEnv: "CURSOR_API_KEY",
    args: (adapter) => ["--agent-id", agentIdOf(adapter), ...everyArgs(adapter)],
  },
  github: {
    script: "github.mjs",
    keyEnv: "GH_TOKEN",
    args: (adapter) => ["--repo", repoOf(adapter), ...targetArgs(adapter), ...everyArgs(adapter)],
  },
};

const childrenByDb = new WeakMap<DatabaseSync, Map<string, ChildProcess>>();
const queueByDb = new WeakMap<DatabaseSync, Promise<void>>();
const stopped = new WeakSet<ChildProcess>();

function children(db: DatabaseSync): Map<string, ChildProcess> {
  const found = childrenByDb.get(db);
  if (found !== undefined) return found;
  const created = new Map<string, ChildProcess>();
  childrenByDb.set(db, created);
  return created;
}

function serialized(db: DatabaseSync, run: () => Promise<void>): Promise<void> {
  const previous = queueByDb.get(db) ?? Promise.resolve();
  const next = previous.then(run, run);
  queueByDb.set(db, next.then(() => undefined, () => undefined));
  return next;
}

function adapterSecretId(name: AdapterName): string {
  return `adapter:${name}`;
}

function requireAdapter(adapter: WorkerAdapter): WorkerAdapter {
  if (adapter.name === "github" && (adapter.runId === undefined) === (adapter.pr === undefined)) {
    throw new MethodError("invalid_params", "a github adapter needs exactly one of runId or pr");
  }
  return adapter;
}

export async function setAdapterKey(
  services: Services,
  name: AdapterName,
  apiKey: string | null,
): Promise<{ readonly name: AdapterName; readonly configured: boolean }> {
  if (apiKey === null) await services.secrets.delete(adapterSecretId(name));
  else await services.secrets.put(adapterSecretId(name), apiKey);
  await syncAdapters(services);
  return { name, configured: apiKey !== null };
}

export async function armAdapter(services: Services, id: string, adapter: WorkerAdapter): Promise<Worker> {
  const spec = requireAdapter(adapter);
  services.db.prepare("UPDATE workers SET adapter = ? WHERE id = ?").run(JSON.stringify(spec), id);
  const worker = readWorker(services.db, id);
  if (worker === null) throw new MethodError("not_found", `no worker ${id}`);
  await syncAdapters(services);
  return readWorker(services.db, id) ?? worker;
}

export function syncAdapters(services: Services): Promise<void> {
  return serialized(services.db, async () => {
    const rows = services.db.prepare("SELECT id, adapter, status FROM workers WHERE adapter IS NOT NULL").all();
    for (const row of rows) {
      const id = text(row, "id");
      if (ENDED.has(text(row, "status"))) {
        stopChild(services.db, id);
        continue;
      }
      if (children(services.db).has(id)) continue;
      const parsed = parse(workerAdapter, json(row, "adapter"));
      if (!parsed.ok) continue;
      const key = await sealedKey(services, parsed.value.name);
      if (key === null) needsInput(services, id, parsed.value.name);
      else start(services, id, parsed.value, key);
    }
  });
}

export function stopAdapters(db: DatabaseSync): void {
  for (const id of [...children(db).keys()]) stopChild(db, id);
}

function start(services: Services, id: string, adapter: WorkerAdapter, key: string): void {
  const spec = SPECS[adapter.name];
  const script = join(skillFolder(services.dataDir, "jobs"), "adapters", spec.script);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(services.runEnv)) {
    if (name === TURN_TOKEN_ENV) continue;
    env[name] = value;
  }
  env["MARU_HOME"] = services.dataDir;
  env["CLASSIFY_SOCKET"] = dataPaths(services.dataDir).socketPath;
  env["MARU_SOCKET"] = dataPaths(services.dataDir).socketPath;
  env[spec.keyEnv] = key;
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [script, "watch", "--id", id, ...spec.args(adapter)], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    fail(services, id, "adapter could not start");
    return;
  }
  children(services.db).set(id, child);
  child.stdout?.resume();
  child.stderr?.resume();
  child.once("error", () => {
    children(services.db).delete(id);
    if (stopped.has(child)) return;
    fail(services, id, "adapter could not start");
  });
  child.once("exit", (code) => {
    children(services.db).delete(id);
    if (stopped.has(child) || code === 0) return;
    fail(services, id, `adapter exited with code ${String(code ?? 1)}`);
  });
}

function stopChild(db: DatabaseSync, id: string): void {
  const child = children(db).get(id);
  if (child === undefined) return;
  children(db).delete(id);
  stopped.add(child);
  child.kill("SIGTERM");
}

function fail(services: Services, id: string, progress: string): void {
  const worker = readWorker(services.db, id);
  if (worker === null || ENDED.has(worker.status)) return;
  updateWorker(services, LOCAL, { id, key: randomUUID(), status: "failed", progress });
}

function needsInput(services: Services, id: string, name: AdapterName): void {
  const worker = readWorker(services.db, id);
  if (worker === null || ENDED.has(worker.status)) return;
  updateWorker(services, LOCAL, {
    id,
    key: randomUUID(),
    status: "needs-input",
    progress: `adapter key missing: classify adapter key set ${name}`,
  });
}

async function sealedKey(services: Services, name: AdapterName): Promise<string | null> {
  if (services.secrets.locked()) return null;
  try {
    return await services.secrets.get(adapterSecretId(name));
  } catch {
    return null;
  }
}

function agentIdOf(adapter: WorkerAdapter): string {
  if (adapter.name !== "cursor-cloud") throw new MethodError("invalid_params", "not a cursor-cloud adapter");
  return adapter.agentId;
}

function repoOf(adapter: WorkerAdapter): string {
  if (adapter.name !== "github") throw new MethodError("invalid_params", "not a github adapter");
  return adapter.repo;
}

function targetArgs(adapter: WorkerAdapter): string[] {
  if (adapter.name !== "github") return [];
  if (adapter.runId !== undefined) return ["--run-id", adapter.runId];
  if (adapter.pr !== undefined) return ["--pr", adapter.pr];
  throw new MethodError("invalid_params", "a github adapter needs exactly one of runId or pr");
}

function everyArgs(adapter: WorkerAdapter): string[] {
  if (adapter.everySeconds === undefined) return [];
  return ["--every", String(adapter.everySeconds)];
}
