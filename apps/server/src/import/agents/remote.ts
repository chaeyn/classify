import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ImportSourceName } from "@chaeyn/classify-protocol";
import { describeSshFailure, shellJoin, shellQuote, sshOptions } from "@chaeyn/classify-runner";
import { errorCode } from "../../daemon/errors.js";
import { DIRECTORY_MODE, FILE_MODE, ensureScratchDir } from "../../daemon/paths.js";
import { ASK_TIMEOUT_MS, deviceAsks } from "../../join/ask.js";
import type { DeviceRequestHandler } from "../../join/requests.js";
import { isInsideDirectory } from "../model.js";
import { MethodError } from "../../protocol/errors.js";
import { agentSource, chooseRoot, matchesAllowlist, type AgentSource, type AllowRule } from "./registry.js";
import { listAllowlisted } from "./stage.js";

export const IMPORT_PART_BYTES = 512 * 1024;

export type RemotePlace =
  | { readonly kind: "ssh"; readonly host: string; readonly from: string | null }
  | { readonly kind: "joined"; readonly from: string | null };

const PRINTENV_COMMAND =
  'printf \'%s\\n\' "$(printenv CLAUDE_CONFIG_DIR || true)" "$(printenv CODEX_HOME || true)" "$(printenv HOME || true)"';

export async function stageFromDevice(input: {
  readonly place: RemotePlace;
  readonly source: AgentSource;
  readonly dest: string;
  readonly dataDir: string;
  readonly deviceId: string;
  readonly db: DatabaseSync;
  readonly env: NodeJS.ProcessEnv;
}): Promise<number> {
  const bytes =
    input.place.kind === "ssh"
      ? await readSshTar(input.place.host, input.dataDir, input.env, input.source, input.place.from)
      : await readJoinedTar(input.db, input.deviceId, input.source, input.place.from);
  if (bytes.length === 0) return 0;
  await unpackTar(bytes, input.dest, input.env);
  await retainAllowlist(input.dest, input.source.allow);
  await chmodTree(input.dest);
  return (await listAllowlisted(input.dest, input.source.allow)).length;
}

export function importFilesHandler(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  dataDir?: string,
): DeviceRequestHandler<"import.files"> {
  return async (params, context) => {
    const source = agentSource(params.source);
    const chosen = await chooseRoot(source, params.from, env, homeOf(env), platform);
    if (chosen === null) throw new MethodError("invalid_params", "pass --from with the Grok Bot data folder");
    const root = await directoryOrMissing(chosen);
    if (root === null) return { files: 0, bytes: 0 };
    const files = await listAllowlisted(root, source.allow);
    if (context.signal.aborted) throw new MethodError("unavailable", "the ask was cancelled");
    if (files.length === 0) return { files: 0, bytes: 0 };
    const scratch = dataDir === undefined ? undefined : await ensureScratchDir(dataDir, "import");
    const bytes = await streamTar(root, files, env, context.signal, (chunk) => {
      context.part({ data: chunk.toString("base64") });
    }, scratch);
    return { files: files.length, bytes };
  };
}

export async function unpackTar(bytes: Buffer, dest: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const temp = join(dirname(dest), `.archive-${randomUUID()}.tar`);
  await writeFile(temp, bytes, { mode: FILE_MODE });
  await chmod(temp, FILE_MODE);
  try {
    await unpackTarFile(temp, dest, env);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function unpackTarFile(file: string, dest: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const names = await listTarMembers(file, env);
  if (names.some(unsafeTarMember)) {
    throw new MethodError("invalid_params", "the archive has a member outside the staging folder");
  }
  await runChecked("tar", ["-x", "--no-same-owner", "--no-same-permissions", "-C", dest, "-f", file], env);
}

export function unsafeTarMember(name: string): boolean {
  if (name.length === 0 || name.includes("\0")) return true;
  const slash = name.replaceAll("\\", "/");
  if (slash.startsWith("/") || /^[A-Za-z]:\//.test(slash)) return true;
  return slash.split("/").some((part) => part === "..");
}

async function readSshTar(
  host: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
  source: AgentSource,
  from: string | null,
): Promise<Buffer> {
  const root = await resolveSshRoot(host, dataDir, env, source, from);
  if (root === null) return Buffer.alloc(0);
  const listed = await listRemote(host, dataDir, env, root, source.allow);
  if (listed.length === 0) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  for (const command of tarCommands(root, listed)) {
    parts.push(await sshStdout(host, dataDir, env, command));
  }
  return Buffer.concat(parts);
}

async function resolveSshRoot(
  host: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
  source: AgentSource,
  from: string | null,
): Promise<string | null> {
  if (from !== null) return remotePath(from);
  if (source.defaultRoot === undefined) {
    throw new MethodError("invalid_params", "pass --from with the Grok Bot data folder");
  }
  const text = (await sshStdout(host, dataDir, env, PRINTENV_COMMAND)).toString("utf8");
  const lines = text.replace(/\n$/, "").split("\n");
  if (lines.length !== 3) throw new MethodError("unavailable", "the device did not report its home");
  const claude = lines[0] ?? "";
  const codex = lines[1] ?? "";
  const home = lines[2] ?? "";
  const picked = pickedRoot(source.name, claude, codex, home);
  if (picked === null) throw new MethodError("unavailable", "the device did not report its home");
  return remotePath(picked);
}

function pickedRoot(name: string, claude: string, codex: string, home: string): string | null {
  if (name === "claude-code") {
    if (claude.length > 0) return claude;
    if (home.length > 0) return posix.join(home, ".claude");
  }
  if (name === "codex") {
    if (codex.length > 0) return codex;
    if (home.length > 0) return posix.join(home, ".codex");
  }
  return null;
}

async function listRemote(
  host: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
  root: string,
  rules: readonly AllowRule[],
): Promise<string[]> {
  const stdout = await sshStdout(host, dataDir, env, listCommand(root, rules));
  const text = stdout.toString("utf8");
  const newline = text.indexOf("\n");
  const status = newline === -1 ? text : text.slice(0, newline);
  const rest = newline === -1 ? "" : text.slice(newline + 1);
  if (status === "missing") return [];
  if (status === "notdir") throw new MethodError("invalid_params", "import source is not a directory");
  if (status !== "ok") throw new MethodError("unavailable", "the device could not list its files");
  return rest
    .split("\0")
    .filter((path) => path.length > 0 && !unsafeTarMember(path) && matchesAllowlist(path, rules));
}

function listCommand(root: string, rules: readonly AllowRule[]): string {
  const quoted = shellQuote(root);
  return [
    `if [ ! -e ${quoted} ]; then printf '%s\\n' missing; exit 0; fi`,
    `if [ -L ${quoted} ] || [ ! -d ${quoted} ]; then printf '%s\\n' notdir; exit 0; fi`,
    `cd -- ${quoted} || exit 1`,
    "printf '%s\\n' ok",
    `find . -type f -print0 | awk ${shellQuote(awkProgram(rules))}`,
  ].join("\n");
}

function awkProgram(rules: readonly AllowRule[]): string {
  const checks = rules.map((rule) => {
    const include = `glob(${awkString(rule.include)}, path)`;
    const exclude = rule.exclude ?? [];
    if (exclude.length === 0) return `  if (${include}) return 1`;
    const blocked = exclude.map((pattern) => `glob(${awkString(pattern)}, path)`).join(" || ");
    return `  if (${include} && !(${blocked})) return 1`;
  });
  return `${AWK_FUNCTIONS}
function allowed(path) {
${checks.join("\n")}
  return 0
}
{
  rel = $0
  sub(/^\\.\\//, "", rel)
  if (rel == "" || rel ~ /\\// && rel ~ /(^|\\/)\\.\\.(\\/|$)/) next
  if (allowed(rel)) printf "%s%c", rel, 0
}
`;
}

function awkString(value: string): string {
  return JSON.stringify(value);
}

async function readJoinedTar(
  db: DatabaseSync,
  deviceId: string,
  source: AgentSource,
  from: string | null,
): Promise<Buffer> {
  const name = importSourceOf(source.name);
  const chunks: Buffer[] = [];
  const result = await deviceAsks(db).ask(
    deviceId,
    "import.files",
    from === null ? { source: name } : { source: name, from },
    {
      onPart(part) {
        chunks.push(decodePart(part.data));
      },
    },
  );
  const tar = Buffer.concat(chunks);
  if (tar.length !== result.bytes || (result.files === 0 && tar.length !== 0)) {
    throw new MethodError("unavailable", "the device sent an incomplete archive");
  }
  return tar;
}

function decodePart(data: string): Buffer {
  if (data.length === 0 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new MethodError("unavailable", "the device sent a part this build cannot read");
  }
  const raw = Buffer.from(data, "base64");
  if (raw.toString("base64") !== data || raw.length > IMPORT_PART_BYTES) {
    throw new MethodError("unavailable", "the device sent a part this build cannot read");
  }
  return raw;
}

function importSourceOf(name: string): ImportSourceName {
  if (name === "claude-code" || name === "codex" || name === "grok-bot") return name;
  throw new MethodError("invalid_params", "import source is not valid");
}

async function streamTar(
  root: string,
  files: readonly string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  emit: (chunk: Buffer) => void,
  scratch?: string,
): Promise<number> {
  const list = join(scratch ?? tmpdir(), `classify-import-${randomUUID()}`);
  await writeFile(list, Buffer.concat(files.map((file) => Buffer.from(`${file}\0`))), { mode: FILE_MODE });
  await chmod(list, FILE_MODE);
  try {
    return await readTarStdout(root, list, env, signal, emit);
  } finally {
    await rm(list, { force: true });
  }
}

function readTarStdout(
  root: string,
  list: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  emit: (chunk: Buffer) => void,
): Promise<number> {
  if (signal.aborted) return Promise.reject(new MethodError("unavailable", "the ask was cancelled"));
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-cf", "-", "-C", root, "--null", "-T", list], {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    let settled = false;
    let bytes = 0;
    let pending = Buffer.alloc(0);
    const stop = (error: Error): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      child.kill("SIGKILL");
      reject(error);
    };
    const onAbort = (): void => {
      stop(new MethodError("unavailable", "the ask was cancelled"));
    };
    const flush = (force: boolean): void => {
      while (pending.length >= IMPORT_PART_BYTES) {
        const part = pending.subarray(0, IMPORT_PART_BYTES);
        pending = Buffer.from(pending.subarray(IMPORT_PART_BYTES));
        emit(Buffer.from(part));
      }
      if (force && pending.length > 0) {
        emit(Buffer.from(pending));
        pending = Buffer.alloc(0);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      pending = Buffer.concat([pending, chunk]);
      try {
        flush(false);
      } catch (error) {
        stop(error instanceof Error ? error : new MethodError("unavailable", "the archive could not be sent"));
      }
    });
    child.on("error", (error) => {
      stop(new MethodError("unavailable", "Could not start tar.", { cause: error }));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (code !== 0) {
        reject(new MethodError("unavailable", "tar could not read the source files"));
        return;
      }
      try {
        flush(true);
      } catch (error) {
        reject(error instanceof Error ? error : new MethodError("unavailable", "the archive could not be sent"));
        return;
      }
      resolve(bytes);
    });
  });
}

function tarCommands(root: string, files: readonly string[]): string[] {
  const commands: string[] = [];
  let batch: string[] = [];
  let size = 0;
  const push = (): void => {
    if (batch.length === 0) return;
    commands.push(shellJoin(["tar", "-cf", "-", "-C", root, "--", ...batch]));
    batch = [];
    size = 0;
  };
  for (const file of files) {
    const added = shellQuote(file).length + 1;
    if (batch.length > 0 && size + added > 50_000) push();
    batch.push(file);
    size += added;
  }
  push();
  return commands;
}

async function sshStdout(host: string, dataDir: string, env: NodeJS.ProcessEnv, command: string): Promise<Buffer> {
  const socketDir = join(dataDir, "ssh");
  await mkdir(socketDir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(socketDir, DIRECTORY_MODE);
  let ran: Ran;
  try {
    ran = await runProcess("ssh", [...sshOptions({ host, socketDir }), host, command], env, ASK_TIMEOUT_MS);
  } catch (error) {
    throw new MethodError("unavailable", "Could not start ssh.", { cause: error });
  }
  if (ran.code !== 0) throw new MethodError("unavailable", describeSshFailure(host, ran.code, ran.stderr.toString("utf8")));
  return ran.stdout;
}

async function listTarMembers(file: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const ran = await runChecked("tar", ["-t", "-P", "-f", file], env);
  return ran.stdout.toString("utf8").split("\n").filter((name) => name.length > 0);
}

async function runChecked(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<Ran> {
  let ran: Ran;
  try {
    ran = await runProcess(file, args, env, ASK_TIMEOUT_MS);
  } catch (error) {
    throw new MethodError("unavailable", `Could not start ${file}.`, { cause: error });
  }
  if (ran.code !== 0) throw new MethodError("unavailable", `${file} could not read the archive`);
  return ran;
}

interface Ran {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

function runProcess(file: string, args: readonly string[], env: NodeJS.ProcessEnv, idleMs: number): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { stdio: ["ignore", "pipe", "pipe"], env });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    let timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, idleMs);
    timer.unref();
    const touch = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        child.kill("SIGKILL");
      }, idleMs);
      timer.unref();
    };
    const finish = (result: Ran): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      touch();
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err.push(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      finish({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    });
  });
}

async function retainAllowlist(root: string, rules: readonly AllowRule[]): Promise<void> {
  const drop: string[] = [];
  await walk(root, root, (absolute, relativePath, kind) => {
    if (kind === "link" || (kind === "file" && !matchesAllowlist(relativePath, rules))) drop.push(absolute);
  });
  for (const absolute of drop) await rm(absolute, { force: true });
}

async function chmodTree(root: string): Promise<void> {
  await chmod(root, DIRECTORY_MODE);
  await walk(root, root, async (absolute, _relativePath, kind) => {
    if (kind === "dir") await chmod(absolute, DIRECTORY_MODE);
    else if (kind === "file") await chmod(absolute, FILE_MODE);
  });
}

async function walk(
  root: string,
  dir: string,
  visit: (absolute: string, relativePath: string, kind: "dir" | "file" | "link") => void | Promise<void>,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      await visit(absolute, relativePosix(root, absolute) ?? entry.name, "link");
      continue;
    }
    if (entry.isDirectory()) {
      const relativePath = relativePosix(root, absolute);
      if (relativePath !== null) await visit(absolute, relativePath, "dir");
      await walk(root, absolute, visit);
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await lstat(absolute);
    if (info.isSymbolicLink() || !info.isFile()) continue;
    const relativePath = relativePosix(root, absolute);
    if (relativePath === null) continue;
    await visit(absolute, relativePath, "file");
  }
}

function relativePosix(root: string, target: string): string | null {
  if (!isInsideDirectory(root, target)) return null;
  const rel = relative(root, target);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

async function directoryOrMissing(path: string): Promise<string | null> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new MethodError("invalid_params", "import source is not a directory");
    }
    return path;
  } catch (error) {
    if (error instanceof MethodError) throw error;
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

function remotePath(value: string): string {
  if (value.length === 0 || value.length > 4096 || value.includes("\0") || /[\r\n]/.test(value) || value.startsWith("-")) {
    throw new MethodError("invalid_params", "import source path is not valid");
  }
  return value;
}

function homeOf(env: NodeJS.ProcessEnv): string {
  const home = env.HOME;
  if (typeof home === "string" && home.length > 0) return home;
  return homedir();
}

const AWK_FUNCTIONS = `
function seg(pat, text,    i, n, c, re) {
  re = "^"
  n = length(pat)
  for (i = 1; i <= n; i++) {
    c = substr(pat, i, 1)
    if (c == "*") re = re ".*"
    else if (index("\\\\.+^$" "{}()|[]", c) > 0) re = re "\\\\" c
    else re = re c
  }
  re = re "$"
  return text ~ re
}
function mp(pi, pn, vi, vn,    head) {
  if (pi > pn) return vi > vn
  head = P[pi]
  if (head == "**") {
    if (mp(pi + 1, pn, vi, vn)) return 1
    if (vi > vn) return 0
    return mp(pi, pn, vi + 1, vn)
  }
  if (vi > vn) return 0
  if (seg(head, V[vi]) == 0) return 0
  return mp(pi + 1, pn, vi + 1, vn)
}
function glob(pattern, path,    npat, nval) {
  npat = split(pattern, P, "/")
  nval = split(path, V, "/")
  return mp(1, npat, 1, nval)
}
BEGIN { RS = "\\0"; ORS = "\\0" }
`.trim();
