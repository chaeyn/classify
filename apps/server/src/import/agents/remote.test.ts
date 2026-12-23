import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEVICE_REQUESTS, parse, type ImportSourceName } from "@chaeyn/classify-protocol";
import { callMethod } from "../../cli/client.js";
import { migrate, openDatabase } from "../../db/database.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { startJoinedDaemon, type JoinedDaemon } from "../../join/daemon.js";
import type { DeviceRequestHandler, DeviceRequestHandlers } from "../../join/requests.js";
import { deviceAsks, type DeviceAsks } from "../../join/ask.js";
import type { Services } from "../../protocol/dispatch.js";
import { systemPath } from "../../test/system-path.test-util.js";
import { agentSource, clearAgentReaders, CODEX_ALLOW, emptyPlan, SESSION_KINDS, setAgentReader } from "./registry.js";
import { IMPORT_PART_BYTES, importFilesHandler, stageFromDevice, unpackTar, unsafeTarMember } from "./remote.js";
import { listAllowlisted } from "./stage.js";

const AGENT = "00000000-0000-4000-8000-000000000001";
const AUTH = "fixture-auth-value\n";
const CREDENTIAL = "fixture-credential-value\n";
const PART_TEXT_MAX = 699_052;
const quiet = () => undefined;
const running: { close(): Promise<void> }[] = [];

afterEach(async () => {
  clearAgentReaders();
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

describe("unpackTar", () => {
  it("refuses a member outside the staging folder and still unpacks a safe archive", async () => {
    const { home } = tempHome();
    const parent = join(home, "parent");
    const dest = join(parent, "dest");
    const safeDest = join(parent, "safe");
    mkdirSync(dest, { recursive: true });
    mkdirSync(safeDest, { recursive: true });
    const escaped = join(parent, "escape");
    writeFileSync(escaped, "keep\n");
    const absDir = join(parent, "abs-canary");
    mkdirSync(absDir);
    const absolute = join(absDir, "escaped.txt");
    const env = { HOME: home, PATH: systemPath() };

    expect(unsafeTarMember("../escape")).toBe(true);
    expect(unsafeTarMember(absolute)).toBe(true);
    expect(unsafeTarMember("foo/../../etc/passwd")).toBe(true);
    expect(unsafeTarMember("")).toBe(true);
    expect(unsafeTarMember("./nested/file.txt")).toBe(false);
    expect(unsafeTarMember("foo/bar")).toBe(false);

    await expect(unpackTar(archive([member("ok.txt", "safe\n"), member("../escape", "nope\n")]), dest, env)).rejects.toMatchObject({
      code: "invalid_params",
      message: "the archive has a member outside the staging folder",
    });
    expect(readFileSync(escaped, "utf8")).toBe("keep\n");
    expect(readdirSync(dest)).toEqual([]);

    await expect(unpackTar(archive([member("ok.txt", "safe\n"), member(absolute, "nope\n")]), dest, env)).rejects.toMatchObject({
      code: "invalid_params",
      message: "the archive has a member outside the staging folder",
    });
    expect(existsSync(absolute)).toBe(false);
    expect(readdirSync(dest)).toEqual([]);
    expect(readdirSync(parent).filter((name) => name.startsWith(".archive-"))).toEqual([]);

    await unpackTar(archive([member("ok.txt", "safe\n")]), safeDest, env);
    expect(readFileSync(join(safeDest, "ok.txt"), "utf8")).toBe("safe\n");
    expect(readdirSync(parent).filter((name) => name.startsWith(".archive-"))).toEqual([]);
  });
});

describe("ssh staging", () => {
  it("stages exactly the allowlisted files through a dummy ssh", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "source");
    writeFixture(root);
    const bin = join(home, "bin");
    installSsh(bin);
    const db = openDatabase(join(dataDir, "stage.sqlite"));
    migrate(db);
    const cases: readonly SshCase[] = [
      { source: "claude-code", extra: { CLAUDE_CONFIG_DIR: root }, from: null, calls: 3 },
      { source: "codex", extra: { CODEX_HOME: root }, from: null, calls: 3 },
      { source: "grok-bot", extra: {}, from: root, calls: 2 },
    ];
    try {
      for (const item of cases) {
        const dest = join(dataDir, "staged", item.source);
        mkdirSync(dest, { recursive: true });
        const log = join(dataDir, `${item.source}.log`);
        writeFileSync(log, "");
        const env = sshEnv(home, bin, log, item.extra);
        const count = await stageFromDevice({
          place: { kind: "ssh", host: "test-box", from: item.from },
          source: agentSource(item.source),
          dest,
          dataDir,
          deviceId: "dev-ssh",
          db,
          env,
        });
        const expected = await listAllowlisted(root, agentSource(item.source).allow);
        const staged = await listAllowlisted(dest, agentSource(item.source).allow);
        expect(count).toBe(expected.length);
        expect(staged).toEqual(expected);
        expect(digestTree(dest, staged)).toEqual(digestTree(root, expected));
        expect(lstatSync(dest).mode & 0o777).toBe(0o700);
        const sample = expected[0];
        if (sample === undefined) throw new Error("fixture has no allowlisted file");
        expect(lstatSync(join(dest, ...sample.split("/"))).mode & 0o777).toBe(0o600);
        expect(treeText(dest)).not.toContain("fixture-auth-value");
        expect(treeText(dest)).not.toContain("fixture-credential-value");
        const text = readFileSync(log, "utf8");
        expect(text).toContain("BatchMode=yes");
        expect(text).toContain("test-box");
        expect(text).toContain("tar -cf -");
        expect(text.split("\n").filter((line) => line === "CALL")).toHaveLength(item.calls);
      }
    } finally {
      db.close();
    }
  });

  it("asks for a folder before talking to ssh when Grok Bot has no --from", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const bin = join(home, "bin");
    installSsh(bin);
    const log = join(dataDir, "grok.log");
    writeFileSync(log, "");
    const dest = join(dataDir, "staged");
    mkdirSync(dest);
    const db = openDatabase(join(dataDir, "stage.sqlite"));
    migrate(db);
    try {
      await expect(
        stageFromDevice({
          place: { kind: "ssh", host: "test-box", from: null },
          source: agentSource("grok-bot"),
          dest,
          dataDir,
          deviceId: "dev-ssh",
          db,
          env: sshEnv(home, bin, log, {}),
        }),
      ).rejects.toMatchObject({ code: "invalid_params", message: "pass --from with the Grok Bot data folder" });
      expect(readFileSync(log, "utf8")).toBe("");
      expect(readdirSync(dest)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("import list scratch", () => {
  it("writes and removes the tar list file under the data directory", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "source");
    writeFixture(root);
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    const listLog = join(home, "list.txt");
    writeFileSync(
      join(bin, "tar"),
      `#!/bin/sh
prev=""
for arg in "$@"; do
  if [ "$prev" = "-T" ]; then printf '%s\n' "$arg" > "$TAR_LOG"; fi
  prev="$arg"
done
exit 0
`,
      { mode: 0o755 },
    );
    const env = { HOME: home, PATH: `${bin}:${systemPath()}`, TAR_LOG: listLog };
    const handler = importFilesHandler(env, "linux", dataDir);
    const context = { signal: new AbortController().signal, part: () => undefined };
    const result = await handler({ source: "codex", from: root }, context);
    expect(result).toMatchObject({ files: expect.any(Number) as unknown, bytes: 0 });
    const list = readFileSync(listLog, "utf8").trim();
    expect(list.startsWith(join(dataDir, "tmp", "import"))).toBe(true);
    expect(existsSync(list)).toBe(false);
    expect(readdirSync(join(dataDir, "tmp", "import"))).toEqual([]);
  });
});

describe("joined staging", () => {
  it("streams a fixture in parts and matches a local import except the device id", async () => {
    const fixtureHome = tempHome();
    const fixture = join(fixtureHome.home, "source");
    writeFixture(fixture);
    writeFileSync(join(fixture, "memories", "big.md"), Buffer.alloc(600 * 1024, 0x61));
    const expected = await listAllowlisted(fixture, CODEX_ALLOW);
    const primary = await startPrimary();
    const deviceEnv = { HOME: fixtureHome.home, CODEX_HOME: fixture, PATH: systemPath() };
    const parts: string[] = [];
    const decoded: number[] = [];
    const handler = importFilesHandler(deviceEnv);
    const wrapped: DeviceRequestHandler<"import.files"> = async (params, context) =>
      handler(params, {
        signal: context.signal,
        part(part) {
          parts.push(part.data);
          decoded.push(Buffer.from(part.data, "base64").length);
          context.part(part);
        },
      });
    const joined = await startJoined(primary, deviceEnv, { "import.files": wrapped });
    const seen: Seen[] = [];
    setAgentReader("codex", async (input) => {
      const device = basenameOf(input.root);
      const files = await listAllowlisted(input.root, CODEX_ALLOW);
      expect(lstatSync(input.root).mode & 0o777).toBe(0o700);
      seen.push({ device, files, hashes: digestTree(input.root, files) });
      return {
        counts: SESSION_KINDS.map((kind) =>
          kind === "sessions" ? { kind, source: files.length, imported: files.length } : { kind, source: 0, imported: 0 },
        ),
        skipped: [],
        records: files.map((file) => ({
          kind: "file" as const,
          sourceId: `codex:${device}:${file}`,
          rowId: `staged/${device}/${file}`,
        })),
      };
    });
    await callMethod(primary.daemon.socketPath, "bot.create", { id: "bot-test", name: "Test Bot" });
    const local = await callMethod(
      primary.daemon.socketPath,
      "import.run",
      { source: "codex", bot: "bot-test", from: fixture },
      30_000,
    );
    const remote = await callMethod(
      primary.daemon.socketPath,
      "import.run",
      { source: "codex", bot: "bot-test", device: joined.device },
      30_000,
    );

    expect(remote.report).toBe(local.report);
    expect(remote.folder).toBe(local.folder);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.device).toBe(primary.device);
    expect(seen[1]?.device).toBe(joined.device);
    expect(seen[0]?.files).toEqual(expected);
    expect(seen[1]?.files).toEqual(expected);
    expect(seen[1]?.hashes).toEqual(seen[0]?.hashes);
    const rows = sourceRows(primary.dataDir);
    expect(pathsOf(rows, joined.device)).toEqual(pathsOf(rows, primary.device));
    expect(pathsOf(rows, primary.device)).toEqual(expected);
    expect(decoded.length).toBeGreaterThanOrEqual(2);
    expect(decoded.every((size) => size <= IMPORT_PART_BYTES)).toBe(true);
    expect(decoded[0]).toBe(IMPORT_PART_BYTES);
    expect(parts[0]?.length).toBe(PART_TEXT_MAX);
    expect(parse(DEVICE_REQUESTS["import.files"].part, { data: parts[0] }).ok).toBe(true);
    const tar = Buffer.concat(parts.map((data) => Buffer.from(data, "base64")));
    expect(tar.includes(Buffer.from("fixture-auth-value"))).toBe(false);
    expect(treeText(primary.dataDir)).not.toContain("fixture-auth-value");
    expect(readFileSync(join(fixture, "auth.json"), "utf8")).toBe(AUTH);
  }, 60_000);

  it("returns unavailable for an offline joined device and writes nothing", async () => {
    const primary = await startPrimary();
    await callMethod(primary.daemon.socketPath, "bot.create", { id: "bot-test", name: "Test Bot" });
    const db = openDatabase(join(primary.dataDir, DATABASE_FILENAME));
    db.prepare(
      "INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-offline', 'Away', 'joined', '2026-01-02T03:04:05.000Z')",
    ).run();
    db.close();
    let read = false;
    setAgentReader("codex", () => {
      read = true;
      return emptyPlan(SESSION_KINDS);
    });
    await expect(
      callMethod(primary.daemon.socketPath, "import.run", {
        source: "codex",
        bot: "bot-test",
        device: "dev-offline",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ code: "unavailable", message: "device dev-offline is offline" });
    expect(read).toBe(false);
    expect(existsSync(join(primary.dataDir, "import"))).toBe(false);
    expect(sourceRows(primary.dataDir)).toEqual([]);
    expect(auditRows(primary.dataDir)).toEqual([]);
  }, 60_000);
});

interface SshCase {
  readonly source: ImportSourceName;
  readonly extra: NodeJS.ProcessEnv;
  readonly from: string | null;
  readonly calls: number;
}

interface Seen {
  readonly device: string;
  readonly files: readonly string[];
  readonly hashes: Readonly<Record<string, string>>;
}

interface Primary {
  readonly daemon: RunningDaemon;
  readonly asks: DeviceAsks;
  readonly url: string;
  readonly home: string;
  readonly dataDir: string;
  readonly device: string;
}

function sshEnv(home: string, bin: string, log: string, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { PATH: `${bin}${delimiter}${systemPath()}`, HOME: home, SSH_LOG: log, ...extra };
}

function installSsh(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "ssh");
  writeFileSync(
    file,
    `#!/bin/sh
if [ -n "$SSH_LOG" ]; then
  printf '%s\\n' CALL >> "$SSH_LOG"
  printf '%s\\n' "$*" >> "$SSH_LOG"
fi
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-S)
      shift
      if [ $# -gt 0 ]; then shift; fi
      ;;
    --)
      shift
      break
      ;;
    -*)
      shift
      ;;
    *)
      break
      ;;
  esac
done
host=$1
shift
cmd=$1
if [ -z "$host" ] || [ -z "$cmd" ]; then
  printf '%s\\n' "dummy ssh: missing host or command" >&2
  exit 2
fi
exec /bin/sh -c "$cmd"
`,
    { mode: 0o755 },
  );
  chmodSync(file, 0o755);
}

function writeFixture(root: string): void {
  const files = [
    "CLAUDE.md",
    "AGENTS.md",
    "auth.json",
    ".credentials.json",
    "config.toml",
    "settings.json",
    "source-map.json",
    "deleted-agents.json",
    "session_index.jsonl",
    "projects/demo/session.jsonl",
    "projects/demo/session.jsonl.tmp",
    "projects/demo/memory/MEMORY.md",
    "sessions/2026/01/02/rollout-demo.jsonl",
    "sessions/2026/01/rollout-short.jsonl",
    "archived_sessions/rollout-old.jsonl",
    "memories/MEMORY.md",
    "memories/skills/name/SKILL.md",
    "skills/mine/SKILL.md",
    "skills/synced/id/SKILL.md",
    "skills/.system/vendor/SKILL.md",
    "commands/foo.md",
    "commands/group/bar.md",
    "prompts/hello.md",
    "prompts/sub/a.md",
    `agents/${AGENT}/profile.json`,
    `agents/${AGENT}/settings.json`,
    `agents/${AGENT}/store.db`,
    "workflows/demo/SKILL.md",
    "managed-skills/builtin/SKILL.md",
  ];
  for (const file of files) {
    const absolute = join(root, ...file.split("/"));
    mkdirSync(dirname(absolute), { recursive: true });
    const body = file === "auth.json" ? AUTH : file === ".credentials.json" ? CREDENTIAL : `${file}\n`;
    writeFileSync(absolute, body);
  }
  symlinkSync(join(root, "auth.json"), join(root, "prompts", "evil.md"));
  symlinkSync(join(root, "skills", "mine"), join(root, "skills", "linked"), "dir");
}

function digestTree(root: string, files: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of files) {
    out[file] = createHash("sha256")
      .update(readFileSync(join(root, ...file.split("/"))))
      .digest("hex");
  }
  return out;
}

function treeText(dir: string): string {
  if (!existsSync(dir)) return "";
  let text = "";
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      text += treeText(absolute);
      continue;
    }
    if (!entry.isFile()) continue;
    text += readFileSync(absolute).toString("utf8");
  }
  return text;
}

function basenameOf(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

function member(name: string, body: string): Buffer {
  const data = Buffer.from(body, "utf8");
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header(name, data.length), data, Buffer.alloc(pad)]);
}

function archive(members: readonly Buffer[]): Buffer {
  return Buffer.concat([...members, Buffer.alloc(1024)]);
}

function header(name: string, size: number): Buffer {
  let fileName = name;
  let prefix = "";
  if (name.length > 100) {
    const slash = name.lastIndexOf("/");
    prefix = slash > 0 ? name.slice(0, slash) : "";
    fileName = slash > 0 ? name.slice(slash + 1) : name;
  }
  if (fileName.length > 100 || prefix.length > 155) throw new Error("tar name is too long");
  const block = Buffer.alloc(512, 0);
  block.write(fileName, 0, "ascii");
  writeOctal(block, 100, 8, 0o644);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, size);
  writeOctal(block, 136, 12, 0);
  block.fill(0x20, 148, 156);
  block.write("0", 156, "ascii");
  block.write("ustar", 257, "ascii");
  block.write("00", 263, "ascii");
  if (prefix.length > 0) block.write(prefix, 345, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, "0"), 148, "ascii");
  block[154] = 0;
  block[155] = 0x20;
  return block;
}

function writeOctal(block: Buffer, offset: number, length: number, value: number): void {
  block.write(value.toString(8).padStart(length - 1, "0"), offset, "ascii");
  block[offset + length - 1] = 0;
}

async function startPrimary(): Promise<Primary> {
  const { home, dataDir } = tempHome();
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    runEnv: { HOME: home, PATH: systemPath() },
    stderr: quiet,
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the primary did not start");
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  let device = "";
  try {
    const row = db.prepare("SELECT id FROM devices WHERE kind = 'primary' AND revoked_at IS NULL").get();
    if (row === undefined) throw new Error("no primary");
    device = String(row.id);
  } finally {
    db.close();
  }
  return { daemon, asks: deviceAsks(held.services.db), url: `http://127.0.0.1:${String(daemon.port)}`, home, dataDir, device };
}

async function startJoined(
  primary: Primary,
  runEnv: NodeJS.ProcessEnv,
  deviceRequests: DeviceRequestHandlers,
): Promise<JoinedDaemon & { device: string }> {
  const { home, dataDir } = tempHome();
  const issued = await callMethod(primary.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    home,
    port: 0,
    join: primary.url,
    code: issued.code,
    retryMs: 20,
    stderr: quiet,
    runEnv,
    deviceRequests,
  });
  running.push(daemon);
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  await until(() => primary.asks.online(device), "the joined device to connect");
  return { ...daemon, device };
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function sourceRows(dataDir: string): { kind: string; sourceId: string }[] {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return db
      .prepare("SELECT kind, source_id FROM import_sources ORDER BY source_id")
      .all()
      .map((row) => ({ kind: String(row.kind), sourceId: String(row.source_id) }));
  } finally {
    db.close();
  }
}

function auditRows(dataDir: string): string[] {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return db
      .prepare("SELECT target FROM audit WHERE action = 'import.run' ORDER BY id")
      .all()
      .map((row) => String(row.target));
  } finally {
    db.close();
  }
}

function pathsOf(rows: readonly { sourceId: string }[], deviceId: string): string[] {
  const prefix = `codex:${deviceId}:`;
  return rows
    .filter((row) => row.sourceId.startsWith(prefix))
    .map((row) => row.sourceId.slice(prefix.length))
    .sort();
}
