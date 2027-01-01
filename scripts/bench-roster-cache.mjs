#!/usr/bin/env node
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !context.parentURL ||
      !(specifier.startsWith("./") || specifier.startsWith("../"))
    ) {
      return nextResolve(specifier, context);
    }
    const base = path.resolve(
      path.dirname(fileURLToPath(context.parentURL)),
      specifier,
    );
    const stem = specifier.endsWith(".js") ? base.slice(0, -3) : base;
    const candidates = [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, base];
    for (const candidate of candidates) {
      if (existsSync(candidate))
        return nextResolve(pathToFileURL(candidate).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = path.join(root, "apps", "desktop", "src", "main", "server");
const load = (name) =>
  import(pathToFileURL(path.join(modules, `${name}.ts`)).href);

const { FakeClassifyServer } = await load("fake-server");
const { createClassifyServerService } = await load("service");
const { classifyServerPrefsSource, createServerPrefsService } =
  await load("prefs");
const { cachedServerIndex, serverIndex } = await load("roster");
const { createRosterCache, fileRosterCache, rosterCacheFileName } =
  await load("roster-cache");
const { testDevice } = await load("test-device");

const BOT_LIST_MS = 250;
const PREFS_GET_MS = 450;
const TRIALS = Number(process.env.TRIALS ?? 7);

function memoryFile(text = null) {
  return {
    read: () => text,
    write: (next) => {
      text = next;
    },
  };
}

function memoryAppearance() {
  return {
    load: async () => ({}),
    set: async () => ({}),
  };
}

function buildIndex(service, prefs) {
  const cached = service.cachedRoster();
  if (cached)
    return cachedServerIndex(
      cached.roster,
      service.view().status,
      cached.dataId,
    ).index;
  return serverIndex(
    service.roster(),
    service.view().status,
    [],
    service.hello()?.dataId,
    new Set(prefs.snapshot().hidden ?? []),
  ).index;
}

function openService({ file, keys, cache }) {
  const service = createClassifyServerService({
    file,
    identity: { publicKey: keys.publicKey, sign: keys.sign },
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: "Maru (desktop)",
    log: () => undefined,
    client: { delay: () => 5 },
    ...(cache ? { rosterCache: cache } : {}),
  });
  const prefs = createServerPrefsService({
    source: classifyServerPrefsSource(service),
    markers: memoryFile(),
    local: memoryAppearance(),
    ...(cache ? { cache } : {}),
  });
  prefs.offerLocal({ pins: [], teams: [], hidden: [] });
  return { service, prefs };
}

async function setup() {
  const server = await FakeClassifyServer.start();
  server.createBot("lead", "Leader");
  server.createBot("ada", "Ada");
  server.createTeam("desk", "Desk", "lead", ["ada"]);
  server.setPins(["ada", "lead"]);
  const keys = testDevice();
  const file = memoryFile();
  const cache = createRosterCache({
    io: {
      read: async () => null,
      write: async () => undefined,
      remove: async () => undefined,
      clear: async () => undefined,
    },
  });
  const { service, prefs } = openService({ file, keys, cache });
  const paired = await service.pair({
    url: server.url,
    code: server.issueCode(),
  });
  if (!paired.ok) throw new Error(paired.error);
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (service.roster().bots.length === 2 && prefs.snapshot().synced) {
        clearInterval(timer);
        resolve();
      }
    }, 1);
  });
  const scope = service.paired();
  service.stop();
  prefs.stop();
  return { server, keys, pairedFile: file.read(), scope };
}

async function measure({ server, keys, pairedFile, scope, seed, useCache }) {
  const dir = mkdtempSync(path.join(tmpdir(), "classify-roster-cache-bench-"));
  if (seed)
    writeFileSync(path.join(dir, rosterCacheFileName(scope)), seed, {
      mode: 0o600,
    });
  const file = memoryFile(pairedFile);
  const cache = useCache
    ? createRosterCache({ io: fileRosterCache(dir) })
    : undefined;
  server.hold("bot.list");
  server.hold("prefs.get");
  const started = performance.now();
  const { service, prefs } = openService({ file, keys, cache });
  let firstVisible = null;
  let fullSync = null;
  const check = () => {
    const at = performance.now() - started;
    if (firstVisible === null && buildIndex(service, prefs).agents.length > 0)
      firstVisible = at;
    if (
      fullSync === null &&
      service.view().status.kind === "connected" &&
      service.roster().bots.length > 0 &&
      prefs.snapshot().synced &&
      !prefs.snapshot().cached
    )
      fullSync = at;
  };
  const off = [
    service.onRoster(check),
    service.onCachedRoster(check),
    service.onView(check),
    prefs.onChange(check),
    ...(cache ? [cache.onChange(check)] : []),
  ];
  setTimeout(() => server.release("bot.list"), BOT_LIST_MS);
  setTimeout(() => server.release("prefs.get"), PREFS_GET_MS);
  await new Promise((resolve, reject) => {
    const poll = setInterval(() => {
      check();
      if (firstVisible === null || fullSync === null) return;
      clearInterval(poll);
      clearTimeout(deadline);
      resolve();
    }, 1);
    const deadline = setTimeout(() => {
      clearInterval(poll);
      reject(new Error("timed out waiting for roster and sync"));
    }, 5000);
  });
  for (const stop of off) stop();
  const result = { firstVisible, fullSync };
  service.stop();
  prefs.stop();
  await cache?.flush();
  rmSync(dir, { recursive: true, force: true });
  return result;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

const seeded = await setup();
let seed = null;
{
  const cache = createRosterCache({
    io: {
      read: async () => null,
      write: async (_name, text) => {
        seed = text;
      },
      remove: async () => undefined,
      clear: async () => undefined,
    },
  });
  const { service, prefs } = openService({
    file: memoryFile(seeded.pairedFile),
    keys: seeded.keys,
    cache,
  });
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (prefs.snapshot().synced && service.roster().bots.length === 2) {
        clearInterval(timer);
        resolve();
      }
    }, 1);
  });
  service.stop();
  prefs.stop();
  await cache.flush();
}
if (!seed) throw new Error("could not seed the roster cache");

const results = { before: [], after: [] };
for (const useCache of [false, true]) {
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const measured = await measure({
      server: seeded.server,
      keys: seeded.keys,
      pairedFile: seeded.pairedFile,
      scope: seeded.scope,
      seed,
      useCache,
    });
    results[useCache ? "after" : "before"].push(measured);
  }
}
await seeded.server.close();

const rows = [
  {
    label: "First visible roster",
    key: "firstVisible",
  },
  { label: "Full server sync", key: "fullSync" },
];
console.log(
  `Roster cache benchmark (${TRIALS} trials, simulated bot.list ${BOT_LIST_MS} ms and prefs.get ${PREFS_GET_MS} ms, main-process service + index only; not a real Mac measurement)`,
);
console.log("");
console.log("Area                 Before median   After median");
for (const row of rows) {
  const before = median(results.before.map((item) => item[row.key]));
  const after = median(results.after.map((item) => item[row.key]));
  console.log(
    `${row.label.padEnd(20)} ${String(before.toFixed(1)).padStart(8)} ms   ${String(after.toFixed(1)).padStart(8)} ms`,
  );
}
console.log("");
console.log("Before first visible, full sync (ms):");
for (const item of results.before)
  console.log(`  ${item.firstVisible.toFixed(1)}, ${item.fullSync.toFixed(1)}`);
console.log("After first visible, full sync (ms):");
for (const item of results.after)
  console.log(`  ${item.firstVisible.toFixed(1)}, ${item.fullSync.toFixed(1)}`);
