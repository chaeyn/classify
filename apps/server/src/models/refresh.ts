import type { DatabaseSync } from "node:sqlite";
import type { ModelInfo } from "@chaeyn/classify-protocol";
import type { Hub } from "../protocol/hub.js";
import { MethodError } from "../protocol/errors.js";
import { listAccountModels, providerAccountFor } from "../accounts/accounts.js";
import { prepareClaudeAdapter } from "../providers/agent/adapter.js";
import { chatEngineName } from "../providers/agent/index.js";
import {
  wireForProvider,
  type FetchLike,
  type Provider,
} from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { shippedModels } from "./catalog.js";
import { syncTaskModels } from "./tasks.js";
import {
  EMPTY_LIST_ERROR,
  MODEL_LIST_MAX_AGE_MS,
  NO_ENDPOINT_ERROR,
  TIMEOUT_ERROR,
  catalogNewerThanList,
  commitModelList,
  lastModelEventAt,
  latestFetchedAt,
  normalizeModels,
  readHeader,
  refreshInFlight,
  setRefreshInFlight,
  type ListHeader,
} from "./store.js";

const DEFAULT_MODEL_REFRESH_TIMEOUT_MS = 20_000;

const KEY_LIMIT = 256;

export type ModelDeps = {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly now: () => Date;
  readonly hub: Pick<Hub, "flush">;
  readonly timeoutMs?: number;
};

type Session = {
  readonly keys: Map<string, Promise<void>>;
  readonly inflight: Map<string, Promise<void>>;
  timer: ReturnType<typeof setInterval> | undefined;
  kick: ReturnType<typeof setTimeout> | undefined;
  stopped: boolean;
  due: Promise<void> | null;
};

const sessions = new WeakMap<DatabaseSync, Session>();

function sessionFor(db: DatabaseSync): Session {
  const existing = sessions.get(db);
  if (existing !== undefined) return existing;
  const created: Session = { keys: new Map(), inflight: new Map(), timer: undefined, kick: undefined, stopped: false, due: null };
  sessions.set(db, created);
  return created;
}

export async function refreshModels(deps: ModelDeps, key: string, account?: string): Promise<Record<string, never>> {
  const session = sessionFor(deps.db);
  const previous = session.keys.get(key);
  if (previous !== undefined) {
    await previous;
    return {};
  }
  const run = (account === undefined ? refreshAll(deps) : refreshOne(deps, account)).then(() => undefined);
  remember(session, key, run);
  await run;
  return {};
}

export async function refreshModelListsDue(deps: ModelDeps): Promise<void> {
  for (const id of dueAccountIds(deps.db, deps.now())) {
    if (sessionFor(deps.db).stopped) return;
    try {
      await refreshOne(deps, id);
    } catch (error) {
      if (error instanceof MethodError) continue;
      throw error;
    }
  }
}

export function noteSecretsUnlocked(deps: ModelDeps): void {
  enqueueDue(deps);
}

function prepareChatEngine(db: DatabaseSync, account?: string): void {
  const rows = db.prepare("SELECT kind, provider FROM accounts WHERE ? IS NULL OR id = ?").all(account ?? null, account ?? null);
  for (const { kind, provider } of rows) {
    if (typeof kind === "string" && typeof provider === "string") prepareClaudeAdapter({ kind, provider });
  }
}

export function noteAccountAdded(deps: ModelDeps, id: string): void {
  if (sessionFor(deps.db).stopped) return;
  prepareChatEngine(deps.db, id);
  if (!isDue(deps.db, id, deps.now())) return;
  const run = refreshOne(deps, id).then(
    () => undefined,
    () => undefined,
  );
  void run;
}

export function noteAccountSignedIn(deps: ModelDeps, id: string): void {
  if (sessionFor(deps.db).stopped) return;
  const run = refreshOne(deps, id).then(
    () => undefined,
    () => undefined,
  );
  void run;
}

export function startModelMaintenance(deps: ModelDeps): { stop(): void } {
  const session = sessionFor(deps.db);
  session.stopped = false;
  if (session.timer !== undefined || session.kick !== undefined) {
    return { stop: () => { stopMaintenance(session); } };
  }
  const run = (): void => {
    enqueueDue(deps);
  };
  prepareChatEngine(deps.db);
  session.kick = setTimeout(run, 0);
  session.kick.unref();
  session.timer = setInterval(run, MODEL_LIST_MAX_AGE_MS);
  session.timer.unref();
  return { stop: () => { stopMaintenance(session); } };
}

function enqueueDue(deps: ModelDeps): void {
  const session = sessionFor(deps.db);
  if (session.stopped) return;
  const previous = session.due ?? Promise.resolve();
  const job = previous
    .then(() => {
      if (session.stopped) return undefined;
      return refreshModelListsDue(deps);
    })
    .then(
      () => undefined,
      () => undefined,
    );
  session.due = job;
  void job.finally(() => {
    if (session.due === job) session.due = null;
  });
}

function stopMaintenance(session: Session): void {
  session.stopped = true;
  if (session.kick !== undefined) clearTimeout(session.kick);
  if (session.timer !== undefined) clearInterval(session.timer);
  session.kick = undefined;
  session.timer = undefined;
}

async function refreshAll(deps: ModelDeps): Promise<void> {
  const ids = deps.db
    .prepare("SELECT id FROM accounts ORDER BY label, id")
    .all()
    .map((row) => {
      const id = row.id;
      return typeof id === "string" ? id : "";
    })
    .filter((id) => id.length > 0);
  let refused: MethodError | undefined;
  let completed = 0;
  for (const id of ids) {
    if (sessionFor(deps.db).stopped) return;
    try {
      await refreshOne(deps, id);
      completed += 1;
    } catch (error) {
      if (error instanceof MethodError) {
        if (error.code === "no_key_source") throw error;
        refused ??= error;
        continue;
      }
      throw error;
    }
  }
  if (completed === 0 && refused !== undefined) throw refused;
}

async function refreshOne(deps: ModelDeps, id: string): Promise<void> {
  const session = sessionFor(deps.db);
  if (session.stopped) return;
  const existing = session.inflight.get(id);
  if (existing !== undefined) {
    await existing;
    return;
  }
  const flight = deferred();
  session.inflight.set(id, flight.promise);
  void perform(deps, id).then(
    () => {
      flight.resolve();
    },
    (error: unknown) => {
      flight.reject(error);
    },
  );
  try {
    await flight.promise;
  } finally {
    if (session.inflight.get(id) === flight.promise) session.inflight.delete(id);
  }
}

async function perform(deps: ModelDeps, id: string): Promise<void> {
  if (!alive(deps)) return;
  const header = readHeader(deps.db, id);
  if (header === undefined) throw new MethodError("not_found", `no account ${id}`);
  if (header.kind === "agent") {
    const blocked = agentListBlocked(header.accountStatus);
    if (blocked !== null || chatEngineName(header.provider) === null) {
      writeFailed(deps, id, blocked ?? "this account has no adapter yet", "replace");
      return;
    }
  } else if (wireForProvider(header.provider) === undefined) {
    const shipped = shippedModels(header.provider);
    if (shipped !== null && shipped.length > 0) writeFresh(deps, id, shipped);
    else writeFailed(deps, id, NO_ENDPOINT_ERROR, "replace");
    return;
  }
  if (header.kind !== "agent" && deps.secrets.locked()) throw lockedError(deps.secrets);
  const loaded = await providerAccountFor(deps.db, deps.secrets, id, { fetch: deps.fetch, now: deps.now() });
  if (!alive(deps)) return;
  const marked = commitModelList(
    deps.db,
    id,
    { state: "refreshing", error: header.error, models: "keep" },
    deps.now().toISOString(),
  );
  setRefreshInFlight(deps.db, id, true);
  if (marked && alive(deps)) deps.hub.flush();
  try {
    const pending = listAccountModels(deps.db, loaded, deps.fetch);
    settle(pending);
    const catalog = await withTimeout(pending, timeoutOf(deps));
    if (!alive(deps)) return;
    if (normalizeModels(catalog.models, deps.now().toISOString()).length === 0) writeFailed(deps, id, EMPTY_LIST_ERROR, "replace");
    else writeFresh(deps, id, catalog.models, catalog.builtIn);
  } catch (error) {
    if (!alive(deps)) return;
    writeFailed(deps, id, failureMessage(loaded.provider, error), "keep");
  } finally {
    setRefreshInFlight(deps.db, id, false);
  }
}

function writeFresh(deps: ModelDeps, id: string, models: readonly ModelInfo[], builtIn = false): void {
  if (!alive(deps)) return;
  const fetchedAt = deps.now().toISOString();
  const stored = normalizeModels(models, fetchedAt);
  if (stored.length === 0) {
    writeFailed(deps, id, EMPTY_LIST_ERROR, "replace");
    return;
  }
  const changed = commitModelList(deps.db, id, { state: "fresh", error: null, models: stored, builtIn }, fetchedAt);
  const tasksChanged = syncTaskModels(deps.db, fetchedAt);
  if (changed || tasksChanged) deps.hub.flush();
}

function writeFailed(deps: ModelDeps, id: string, error: string, models: "keep" | "replace"): void {
  if (!alive(deps)) return;
  const now = deps.now().toISOString();
  const changed = commitModelList(
    deps.db,
    id,
    { state: "failed", error: clip(error), models: models === "keep" ? "keep" : [] },
    now,
  );
  const tasksChanged = syncTaskModels(deps.db, now);
  if (changed || tasksChanged) deps.hub.flush();
}

function dueAccountIds(db: DatabaseSync, now: Date): string[] {
  const rows = db.prepare("SELECT id FROM accounts ORDER BY label, id").all();
  const due: string[] = [];
  for (const row of rows) {
    const id = row.id;
    if (typeof id === "string" && isDue(db, id, now)) due.push(id);
  }
  return due;
}

function isDue(db: DatabaseSync, id: string, now: Date): boolean {
  const header = readHeader(db, id);
  if (header === undefined) return false;
  if (header.state === "refreshing") return !refreshInFlight(db, id);
  if (header.state === "stale") return true;
  if (header.state === "failed") return readyAfterSignedOut(header) || older(lastModelEventAt(db, id), now);
  const fetchedAt = latestFetchedAt(db, id);
  return older(fetchedAt, now) || catalogNewerThanList(header, fetchedAt);
}

function readyAfterSignedOut(header: ListHeader): boolean {
  if (agentListBlocked(header.accountStatus) !== null) return false;
  return header.error === "signed out" || header.error === "needs sign-in";
}

function older(iso: string | null, now: Date): boolean {
  if (iso === null) return true;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return true;
  return now.getTime() - then >= MODEL_LIST_MAX_AGE_MS;
}

function agentListBlocked(status: string): string | null {
  if (status === "signed-in" || status === "ok" || status === "usage-limit-reached") return null;
  if (status === "needs-sign-in") return "needs sign-in";
  return "signed out";
}

function alive(deps: ModelDeps): boolean {
  return !sessionFor(deps.db).stopped;
}

function remember(session: Session, key: string, run: Promise<void>): void {
  if (session.keys.size >= KEY_LIMIT) {
    const oldest = session.keys.keys().next().value;
    if (oldest !== undefined) session.keys.delete(oldest);
  }
  session.keys.set(key, run);
}

function timeoutOf(deps: ModelDeps): number {
  return deps.timeoutMs ?? DEFAULT_MODEL_REFRESH_TIMEOUT_MS;
}

function failureMessage(provider: Provider, error: unknown): string {
  if (error instanceof RefreshTimeout) return TIMEOUT_ERROR;
  const failure = provider.classify(error);
  const message = failure.message.trim();
  return message.length > 0 ? message : "the provider request failed";
}

function lockedError(secrets: SecretStore): MethodError {
  const reason = secrets.reason();
  const mismatch = reason.includes("does not open") || reason.includes("will not overwrite");
  return new MethodError(mismatch ? "unavailable" : "no_key_source", clip(reason.length > 0 ? reason : "no sealing key"));
}

function clip(message: string): string {
  return message.length > 2000 ? message.slice(0, 2000) : message;
}

class RefreshTimeout extends Error {
  constructor() {
    super(TIMEOUT_ERROR);
    this.name = "RefreshTimeout";
  }
}

function settle(work: Promise<unknown>): void {
  void work.then(
    () => undefined,
    () => undefined,
  );
}

function deferred(): { readonly promise: Promise<void>; resolve(): void; reject(error: unknown): void } {
  let resolvePromise: () => void = () => undefined;
  let rejectPromise: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve() {
      resolvePromise();
    },
    reject(error: unknown) {
      rejectPromise(error);
    },
  };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RefreshTimeout());
    }, ms);
    timer.unref();
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
