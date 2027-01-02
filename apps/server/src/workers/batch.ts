import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { METHODS, parse, type Params, type Worker } from "@chaeyn/classify-protocol";
import { withTransaction } from "../db/database.js";
import { int, json, text, type Row } from "../db/rows.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import type { WorkerHost } from "./launch.js";
import { independentTasks, originalText, serialRequest } from "./policy.js";
import { itemOutcome, requestForTurn, requirement } from "./requests.js";
import { readWorker, settleWorker, startWorker } from "./workers.js";

type Start = Params<"worker.start">;
type Launch = (host: WorkerHost, params: Start, worker: Worker) => Promise<void>;

export function enqueueBatch(host: WorkerHost, caller: Caller, params: Start): boolean {
  const { db } = host;
  const { batch, ...common } = params;
  const scheduled = withTransaction(db, () => {
    const origin = caller.kind === "bot" ? requestForTurn(db, caller.turnId) : null;
    if (batch === undefined && origin === null) return false;
    const request = origin ?? randomUUID();
    const instruction = originalText(db, request);
    const serial = serialRequest(instruction);
    const direct = caller.kind === "bot" && db.prepare("SELECT 1 FROM turns WHERE id=? AND trigger='user' AND team_post_id IS NULL")
      .get(caller.turnId) !== undefined;
    const split = batch === undefined ? independentTasks(instruction, params, direct) : [];
    const root = { title: params.title, prompt: params.prompt ?? "", after: [], resource: batch?.resource, required: batch?.required };
    const tasks = split.length > 0 ? split.map((task) => ({ ...root, ...task })) : [root, ...(batch?.tasks ?? [])];
    const ids = tasks.map((_, index) => index === 0 ? params.id : randomUUID());
    for (const [index, task] of tasks.entries()) {
      const id = ids[index];
      if (!id || task.prompt.trim() === "" || task.title.trim() === "") throw new MethodError("invalid_params", "empty batch task");
      const start = { ...common, id, title: task.title, prompt: task.prompt };
      if (batch !== undefined) start.worktree = true;
      if (index !== 0) delete start.links;
      const worker = startWorker(host, caller, { ...start, status: "queued" });
      db.prepare("INSERT OR IGNORE INTO work_requests(id,origin,reporter) VALUES(?,?,?)")
        .run(request, worker.conversation, worker.bot);
      const deps = serial
        ? db.prepare("SELECT worker FROM work_items WHERE request=?").all(request).map((row) => text(row, "worker"))
        : task.after.map((dep) => ids[dep]);
      db.prepare(`INSERT INTO work_items(worker,request,required,dependencies,resource,slots,dispatch)
        VALUES(?,?,?,?,?,?,?)`).run(id, request, requirement(db, request, worker, task.required ?? batch?.required), JSON.stringify(deps),
          task.resource ?? null, batch?.slots ?? 8, JSON.stringify(start));
    }
    return true;
  });
  if (scheduled) host.hub.flush();
  return scheduled;
}

function waiting(db: DatabaseSync, item: Row): string | null {
  const deps = db.prepare(`SELECT i.*,w.status FROM work_items i JOIN workers w ON w.id=i.worker
    WHERE i.worker IN (SELECT value FROM json_each(?))`).all(text(item, "dependencies"));
  for (const dep of deps) {
    const state = itemOutcome(dep);
    if (state === "failed" || state === "cancelled") return "Dependency failed";
    if (state !== "done") return "Waiting for dependency";
  }
  const busy = db.prepare(`SELECT count(*) AS active, max(i.resource = ?) AS locked
    FROM work_items i JOIN workers w ON w.id=i.worker
    WHERE (i.request=? OR i.resource=?) AND i.claimed IS NOT NULL
      AND w.status NOT IN ('done','cancelled','failed')`)
    .get(item.resource ?? null, text(item, "request"), item.resource ?? null);
  if (busy?.locked === 1) return "Waiting for exclusive resource";
  if (busy !== undefined && int(busy, "active") >= int(item, "slots")) return "Waiting for a Worker slot";
  return null;
}

const active = new WeakMap<DatabaseSync, Promise<void>>();

export function drainBatch(host: WorkerHost, launch: Launch, submitted = false): Promise<void> {
  const { db } = host;
  const running = active.get(db);
  if (running !== undefined) return submitted ? running.then(() => drainBatch(host, launch)) : running;
  const next = drain(host, launch).finally(() => active.delete(db));
  active.set(db, next);
  return next;
}

async function drain(host: WorkerHost, launch: Launch): Promise<void> {
  const { db } = host;
  const rows = db.prepare(`SELECT i.* FROM work_items i JOIN workers w ON w.id=i.worker
    WHERE i.dispatch IS NOT NULL AND w.status='queued' ORDER BY i.rowid`).all();
  for (const row of rows) {
    const id = text(row, "worker");
    const worker = readWorker(db, id);
    if (worker === null || worker.status !== "queued") continue;
    const wait = waiting(db, row);
    if (wait !== null) {
      if (wait === "Dependency failed") settleWorker(host, id, { status: "cancelled", progress: wait });
      else if (worker.progress !== wait) settleWorker(host, id, { progress: wait });
      continue;
    }
    const params = parse(METHODS["worker.start"].params, json(row, "dispatch"));
    if (!params.ok) {
      settleWorker(host, id, { status: "failed", progress: "Invalid queued Worker" });
      continue;
    }
    try {
      await launch(host, params.value, worker);
    } catch (error) {
      settleWorker(host, id, { status: "failed", progress: error instanceof MethodError ? error.message.slice(0, 400) : "Worker failed to start" });
    }
  }
  if (rows.length > 0) host.hub.flush();
}
