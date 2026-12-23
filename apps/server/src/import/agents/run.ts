import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ImportStage, Params, Result } from "@chaeyn/classify-protocol";
import { writeAudit } from "../../approvals/audit.js";
import { newestSeq, withTransaction } from "../../db/database.js";
import { text, textOrNull } from "../../db/rows.js";
import { errorCode } from "../../daemon/errors.js";
import { FILE_MODE } from "../../daemon/paths.js";
import { readDevice, readPrimary } from "../../devices/devices.js";
import { deviceAsks } from "../../join/ask.js";
import { renderCountReport, type NamedCount } from "../model.js";
import { MethodError } from "../../protocol/errors.js";
import type { Services } from "../../protocol/dispatch.js";
import { stageFromDevice, type RemotePlace } from "./remote.js";
import { UPLOAD_BUNDLE_NAME, UPLOAD_EXPORT_DIR, uploadDevice, uploadTicketOf, type UploadImport } from "./upload.js";
import { writePlannedCopies } from "./files.js";
import { extractExportZip, writePlannedBots, writePlannedTeams } from "./grok-bot-bundle.js";
import { writePlannedProfiles, writePlannedRoutines } from "./grok-bot-memory.js";
import {
  agentReader,
  agentSource,
  chooseRoot,
  type AgentPlan,
  type AgentRecord,
  type AgentSource,
  type BundleSkip,
} from "./registry.js";
import { writeImportSessions } from "./sessions.js";
import { writePlannedSkills } from "./skills.js";
import { writeImportSignal } from "../../designer/signals.js";
import {
  copyRegularFile,
  dataPath,
  listAllowlisted,
  listExportNames,
  makePrivateDir,
  removeIfEmpty,
  removeLeftoverStaging,
} from "./stage.js";

const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const STAGE_GAP_MS = 500;
const SIGNAL_SOURCES: ReadonlySet<string> = new Set(["claude-code", "codex", "grok-bot"]);

export interface RunAgentImportInput {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: string;
  readonly actor: string;
  readonly source: AgentSource;
  readonly deviceId: string;
  readonly root: string | null;
  readonly exportDir: string | null;
  readonly bundle?: string | null;
  readonly uploadBundle?: boolean;
  readonly uploadExport?: boolean;
  readonly dryRun: boolean;
  readonly botId: string | null;
  readonly place?: { readonly kind: "local" } | RemotePlace | UploadImport;
  readonly env?: NodeJS.ProcessEnv;
  readonly emit: (stage: ImportStage, done: number, total: number) => void;
}

let held: string | null = null;

export async function runImportMethod(
  services: Services,
  actor: string,
  params: Params<"import.run">,
): Promise<Result<"import.run">> {
  const source = agentSource(params.source);
  const botId = botForImport(services.db, source, params.bot);
  if (!source.takesExport && params.export !== undefined) {
    throw new MethodError("invalid_params", `import ${source.name} does not take an export folder`);
  }
  if (params.bundle !== undefined && source.takesBundle !== true) {
    throw new MethodError("invalid_params", `import ${source.name} does not take a bundle`);
  }
  const ticket = uploadTicketOf(params.device);
  const uploadBundle = ticket !== null && params.bundle === UPLOAD_BUNDLE_NAME;
  const uploadExport = ticket !== null && params.export === UPLOAD_EXPORT_DIR;
  const exportDir = params.export === undefined || uploadExport ? null : await inspectExport(params.export);
  const bundle = params.bundle === undefined || uploadBundle ? null : await inspectBundle(params.bundle);
  const env = services.runEnv;
  const located = await placeForImport(services, source, params, ticket, bundle);
  return runAgentImport({
    db: services.db,
    dataDir: services.dataDir,
    now: services.now().toISOString(),
    actor,
    source,
    deviceId: located.deviceId,
    root: located.root,
    exportDir,
    bundle,
    ...(uploadBundle ? { uploadBundle: true } : {}),
    ...(uploadExport ? { uploadExport: true } : {}),
    dryRun: params.dryRun === true,
    botId,
    place: located.place,
    env,
    emit(stage, done, total) {
      services.hub.pass({
        event: "import",
        seq: newestSeq(services.db),
        data: { source: params.source, stage, done, total },
      });
    },
  });
}

async function placeForImport(
  services: Services,
  source: AgentSource,
  params: Params<"import.run">,
  ticket: string | null,
  bundle: string | null,
): Promise<{
  readonly deviceId: string;
  readonly root: string | null;
  readonly place: { readonly kind: "local" } | RemotePlace | UploadImport;
}> {
  if (ticket !== null) {
    const uploads = services.uploads;
    if (uploads === undefined) throw new MethodError("unavailable", "import upload is not available");
    const ready = await uploads.staged(ticket, params.source);
    return {
      deviceId: uploadDevice(ticket),
      root: ready.dir,
      place: {
        kind: "upload",
        relativeDir: ready.relativeDir,
        begin() {
          uploads.beginRead(ticket);
        },
        finish() {
          return uploads.finish(ticket);
        },
      },
    };
  }
  const device = deviceForImport(services.db, params.device);
  if (device.kind === "joined" && !deviceAsks(services.db).online(device.id)) {
    throw new MethodError("unavailable", `device ${device.id} is offline`);
  }
  const located = await locateSource(source, device, params.from, services.runEnv, bundle);
  return { deviceId: device.id, root: located.root, place: located.place };
}

export async function runAgentImport(input: RunAgentImportInput): Promise<{ report: string; folder: string }> {
  if (held !== null) throw new MethodError("conflict", `${held} import is already running`);
  held = input.source.name;
  try {
    return await perform(input);
  } finally {
    held = null;
  }
}

async function perform(input: RunAgentImportInput): Promise<{ report: string; folder: string }> {
  const source = sourceName(input.source.name);
  const folder = storedReportFolder(input.db, source) ?? datedFolder(source, input.now);
  const place = input.place ?? { kind: "local" };
  const upload = place.kind === "upload" ? place : null;
  const stagingRelative = upload !== null ? upload.relativeDir : `${folder}/staging/${deviceSegment(input.deviceId)}`;
  const stagingAbs = dataPath(input.dataDir, stagingRelative);
  let claimed = false;
  try {
    if (upload !== null) {
      upload.begin();
      claimed = true;
    }
    await removeLeftoverStaging(input.dataDir, source);
    await makePrivateDir(input.dataDir, stagingRelative);
    const exportAlreadyStaged = upload !== null && input.uploadExport === true;
    const exportDir = exportAlreadyStaged ? join(stagingAbs, UPLOAD_EXPORT_DIR) : input.exportDir;
    if (exportAlreadyStaged && exportDir !== null) await inspectExport(exportDir);
    const bundleFile =
      upload !== null && input.uploadBundle === true
        ? await inspectBundle(join(stagingAbs, UPLOAD_BUNDLE_NAME))
        : (input.bundle ?? null);
    const exportNames = exportDir === null ? [] : await listExportNames(exportDir);
    let remoteCount = 0;
    let files: string[] = [];
    if (place.kind === "ssh" || place.kind === "joined") {
      remoteCount = await stageFromDevice({
        place,
        source: input.source,
        dest: stagingAbs,
        dataDir: input.dataDir,
        deviceId: input.deviceId,
        db: input.db,
        env: input.env ?? process.env,
      });
    } else if (place.kind === "local" && input.root !== null) {
      files = await listAllowlisted(input.root, input.source.allow);
    } else if (place.kind === "upload") {
      files = await listAllowlisted(stagingAbs, input.source.allow);
    }
    const tickStage = track(files.length + remoteCount + exportNames.length, (done, total) => {
      input.emit("staging", done, total);
    });
    let staged = 0;
    if (place.kind === "local" && input.root !== null) {
      for (const file of files) {
        await copyRegularFile(join(input.root, ...file.split("/")), join(stagingAbs, ...file.split("/")), stagingAbs);
        staged += 1;
        tickStage(staged);
      }
    } else if ((place.kind === "upload" && files.length > 0) || remoteCount > 0) {
      staged = place.kind === "upload" ? files.length : remoteCount;
      tickStage(staged);
    }
    let stagedExport: string | null = null;
    if (exportDir !== null) {
      if (exportAlreadyStaged) {
        stagedExport = exportDir;
        staged += exportNames.length;
        tickStage(staged);
      } else {
        stagedExport = await makePrivateDir(input.dataDir, `${stagingRelative}/export`);
        for (const name of exportNames) {
          await copyRegularFile(join(exportDir, name), join(stagedExport, name), stagingAbs);
          staged += 1;
          tickStage(staged);
        }
      }
    }
    const bundle = await stageBundle(input, stagingRelative, bundleFile);
    const tickRead = track(1, (done, total) => {
      input.emit("reading", done, total);
    });
    const plan = await agentReader(input.source)({
      root: stagingAbs,
      exportDir: stagedExport,
      botId: input.botId,
      dataDir: input.dataDir,
      deviceId: input.deviceId,
      folder,
      db: input.db,
      now: input.now,
      bundleDir: bundle.dir,
      bundleSkips: bundle.skips,
    });
    tickRead(1);
    const counts = fillCounts(input.source.kinds, plan.counts);
    const report = renderCountReport(counts, plan.skipped);
    if (!input.dryRun) {
      await writePlannedBots(input.db, input.dataDir, input.now, plan.botWrites ?? []);
      await writePlannedCopies(input.dataDir, plan.copies ?? []);
      await writePlannedProfiles(input.dataDir, plan.profileWrites ?? []);
      writePlannedRoutines(input.db, input.now, plan.routineWrites ?? []);
      writePlannedSkills(input.dataDir, plan.skillWrites ?? []);
      const botId = input.botId;
      if (botId !== null) {
        writeImportSessions({
          db: input.db,
          botId,
          deviceId: input.deviceId,
          now: input.now,
          sessions: plan.sessions ?? [],
        });
      }
      writePlannedTeams(input.db, input.now, plan.teamWrites ?? []);
      await commitImport(input, folder, counts, plan, report);
      if (SIGNAL_SOURCES.has(input.source.name)) {
        writeImportSignal(input.db, {
          source: input.source.name,
          device: input.deviceId,
          now: input.now,
          plan,
          botId: input.botId,
        });
      }
    }
    return { report, folder };
  } finally {
    if (upload !== null) {
      if (claimed) await upload.finish();
    } else {
      await rm(stagingAbs, { recursive: true, force: true });
      await removeIfEmpty(dirname(stagingAbs));
    }
    await removeIfEmpty(dataPath(input.dataDir, folder));
    await removeIfEmpty(dataPath(input.dataDir, "import"));
  }
}

async function commitImport(
  input: RunAgentImportInput,
  folder: string,
  counts: readonly NamedCount[],
  plan: AgentPlan,
  report: string,
): Promise<void> {
  const reportRow = `${folder}/report.md`;
  const reportSource = `${sourceName(input.source.name)}:report`;
  const bytes = Buffer.from(report, "utf8");
  const writeFileNeeded = !(await sameBytes(dataPath(input.dataDir, reportRow), bytes));
  const rows = newRows(input.db, plan.records, reportSource);
  const tick = track(rows + (writeFileNeeded ? 1 : 0), (done, total) => {
    input.emit("writing", done, total);
  });
  insertRows(input.db, plan.records, reportSource, reportRow);
  if (writeFileNeeded) await writeReportFile(input.dataDir, reportRow, bytes);
  tick(rows + (writeFileNeeded ? 1 : 0));
  writeAudit(input.db, input.now, input.actor, "import.run", auditTarget(input, counts));
}

function newRows(db: DatabaseSync, records: readonly AgentRecord[], reportSource: string): number {
  const has = db.prepare("SELECT 1 AS ok FROM import_sources WHERE kind = ? AND source_id = ?");
  let rows = 0;
  for (const record of records) {
    if (has.get(record.kind, record.sourceId) === undefined) rows += 1;
  }
  if (has.get("file", reportSource) === undefined) rows += 1;
  return rows;
}

function insertRows(db: DatabaseSync, records: readonly AgentRecord[], reportSource: string, reportRow: string): void {
  withTransaction(db, () => {
    const has = db.prepare("SELECT 1 AS ok FROM import_sources WHERE kind = ? AND source_id = ?");
    const insert = db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES (?, ?, ?)");
    for (const record of records) {
      if (has.get(record.kind, record.sourceId) !== undefined) continue;
      insert.run(record.kind, record.sourceId, record.rowId);
    }
    if (has.get("file", reportSource) === undefined) insert.run("file", reportSource, reportRow);
  });
}

function auditTarget(input: RunAgentImportInput, counts: readonly NamedCount[]): string {
  const countsText = counts.map((count) => `${count.kind}=${String(count.imported)}/${String(count.source)}`);
  return [input.source.name, input.deviceId, ...countsText].join(" ");
}

function fillCounts(kinds: readonly string[], counts: readonly NamedCount[]): NamedCount[] {
  return kinds.map((kind) => counts.find((count) => count.kind === kind) ?? { kind, source: 0, imported: 0 });
}

function track(total: number, emit: (done: number, total: number) => void): (done: number) => void {
  let lastAt = Number.NEGATIVE_INFINITY;
  let sent = -1;
  const send = (done: number): void => {
    const boundary = done === 0 || done === total;
    const at = Date.now();
    if (!boundary && at - lastAt < STAGE_GAP_MS) return;
    if (done === sent) return;
    emit(done, total);
    lastAt = at;
    sent = done;
  };
  send(0);
  return send;
}

function botForImport(db: DatabaseSync, source: AgentSource, botId: string | undefined): string | null {
  if (source.bot === "refused") {
    if (botId !== undefined) throw new MethodError("invalid_params", `import ${source.name} does not take a bot`);
    return null;
  }
  if (botId === undefined) throw new MethodError("invalid_params", `import ${source.name} needs a bot`);
  const row = db.prepare("SELECT archived_at FROM bots WHERE id = ?").get(botId);
  if (row === undefined) throw new MethodError("invalid_params", `no bot ${botId}`);
  if (textOrNull(row, "archived_at") !== null) throw new MethodError("invalid_params", `bot ${botId} is archived`);
  return botId;
}

function deviceForImport(db: DatabaseSync, requested: string | undefined): Exclude<ReturnType<typeof readDevice>, null> {
  const primary = readPrimary(db);
  const deviceId = requested ?? primary;
  if (deviceId === null) throw new MethodError("invalid_params", "no main device");
  const device = readDevice(db, deviceId);
  if (device === null) throw new MethodError("invalid_params", `no device ${deviceId}`);
  if (device.revoked) throw new MethodError("invalid_params", `device ${deviceId} is revoked`);
  if (device.kind !== "primary" && device.kind !== "ssh" && device.kind !== "joined") {
    throw new MethodError("invalid_params", `device ${deviceId} cannot be read`);
  }
  return device;
}

async function locateSource(
  source: AgentSource,
  device: Exclude<ReturnType<typeof readDevice>, null>,
  from: string | undefined,
  env: NodeJS.ProcessEnv,
  bundle: string | null,
): Promise<{ readonly root: string | null; readonly place: { readonly kind: "local" } | RemotePlace }> {
  if (device.kind === "ssh") {
    if (from === undefined && source.defaultRoot === undefined && bundle === null) {
      throw new MethodError("invalid_params", "pass --from with the Grok Bot data folder");
    }
    return { root: null, place: { kind: "ssh", host: device.sshAlias, from: from ?? null } };
  }
  if (device.kind === "joined") return { root: null, place: { kind: "joined", from: from ?? null } };
  if (device.kind !== "primary") throw new MethodError("invalid_params", `device ${device.id} cannot be read`);
  const chosen = await chooseRoot(source, from, env, homeOf(env), process.platform);
  if (chosen === null && bundle === null) throw new MethodError("invalid_params", "pass --from with the Grok Bot data folder");
  return { root: chosen === null ? null : await inspectRoot(chosen), place: { kind: "local" } };
}

async function inspectRoot(from: string): Promise<string | null> {
  try {
    const info = await lstat(from);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new MethodError("invalid_params", "import source is not a directory");
    }
    return from;
  } catch (error) {
    if (error instanceof MethodError) throw error;
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function stageBundle(
  input: RunAgentImportInput,
  stagingRelative: string,
  bundle: string | null,
): Promise<{ readonly dir: string | null; readonly skips: readonly BundleSkip[] }> {
  if (bundle === null) return { dir: null, skips: [] };
  if (input.source.takesBundle !== true) {
    throw new MethodError("invalid_params", `import ${input.source.name} does not take a bundle`);
  }
  const dir = await makePrivateDir(input.dataDir, `${stagingRelative}/bundle`);
  return { dir, skips: extractExportZip(bundle, dir) };
}

async function inspectBundle(file: string): Promise<string> {
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile()) throw new MethodError("invalid_params", "the bundle is not a zip file");
    return file;
  } catch (error) {
    if (error instanceof MethodError) throw error;
    if (errorCode(error) === "ENOENT") throw new MethodError("invalid_params", "the bundle is not a zip file");
    throw error;
  }
}

async function inspectExport(dir: string): Promise<string> {
  try {
    const info = await lstat(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new MethodError("invalid_params", "export folder is not a directory");
    }
    return dir;
  } catch (error) {
    if (error instanceof MethodError) throw error;
    if (errorCode(error) === "ENOENT") throw new MethodError("invalid_params", "export folder is not a directory");
    throw error;
  }
}

function homeOf(env: NodeJS.ProcessEnv): string {
  const home = env.HOME;
  if (typeof home === "string" && home.length > 0) return home;
  return homedir();
}

function sourceName(name: string): string {
  if (name.length === 0 || name.includes("/") || name.includes("\\") || name.includes("..")) {
    throw new Error("import source name is not valid");
  }
  return name;
}

function deviceSegment(deviceId: string): string {
  if (deviceId.length > 128 || !DEVICE_ID.test(deviceId)) throw new MethodError("invalid_params", "device id is not valid");
  return deviceId;
}

function datedFolder(source: string, now: string): string {
  const parsed = new Date(now);
  if (Number.isNaN(parsed.getTime())) throw new Error("now is not a time");
  return `import/${source}-${parsed.toISOString().slice(0, 10)}`;
}

function storedReportFolder(db: DatabaseSync, source: string): string | null {
  const row = db.prepare("SELECT row_id FROM import_sources WHERE kind = 'file' AND source_id = ?").get(`${source}:report`);
  if (row === undefined) return null;
  const rowId = text(row, "row_id");
  const suffix = "/report.md";
  if (!rowId.endsWith(suffix)) return null;
  const folder = rowId.slice(0, -suffix.length);
  if (!folder.startsWith(`import/${source}-`)) return null;
  if (folder.startsWith("/") || folder.split("/").includes("..")) return null;
  return folder;
}

async function sameBytes(absolute: string, bytes: Buffer): Promise<boolean> {
  try {
    return (await readFile(absolute)).equals(bytes);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function writeReportFile(dataDir: string, relativePath: string, bytes: Buffer): Promise<void> {
  const absolute = dataPath(dataDir, relativePath);
  if (await sameBytes(absolute, bytes)) return;
  const slash = relativePath.lastIndexOf("/");
  if (slash <= 0) throw new Error("refusing a file path outside the data directory");
  await makePrivateDir(dataDir, relativePath.slice(0, slash));
  const temporary = join(dirname(absolute), `.${basename(absolute)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { mode: FILE_MODE });
    await chmod(temporary, FILE_MODE);
    await rename(temporary, absolute);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await chmod(absolute, FILE_MODE);
}
