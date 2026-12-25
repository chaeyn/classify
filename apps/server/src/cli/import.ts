import { join } from "node:path";
import type { ImportSourceName, Params } from "@chaeyn/classify-protocol";
import { dataPaths } from "../daemon/paths.js";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";
import type { CliResult } from "./run.js";

const IMPORT_TIMEOUT_MS = 600_000;
const DOCUMENT_IMPORT_TIMEOUT_MS = 30_000;

const SYNTHETIC_USAGE = "usage: classify import synthetic --label <label> [--kind notion|obsidian]";
const OBSIDIAN_USAGE = "usage: classify import obsidian --label <label> --from <vault folder> [--dry-run]";
const NOTION_USAGE = "usage: classify import notion --label <label> [--inventory <export.zip>] [--dry-run] [--forget]";
const SECRET_FLAG = /^--(?:secret|token|key|api-key)(?:=|$)/;

const OPENCLAW_USAGE = "usage: classify import openclaw [--from <dir>] [--dry-run]";
const GROK_USAGE = [
  "usage: classify import grok-bot [--bundle <zip>] [--from <dir>] [--export <dir>] [--device <name>] [--dry-run]",
  "usage: classify import grok-bot --save-skill <dir>",
].join("\n");

export const IMPORT_USAGE = `  import claude-code --bot <id> [--device <name>] [--from <dir>] [--dry-run]
  import codex --bot <id> [--device <name>] [--from <dir>] [--dry-run]
  import grok-bot [--bundle <zip>] [--from <dir>] [--export <dir>] [--device <name>] [--dry-run]
  import grok-bot --save-skill <dir>
  import openclaw [--from <dir>] [--dry-run]   read an OpenClaw state directory
  import synthetic --label <label> [--kind notion|obsidian]
  import obsidian --label <label> --from <vault folder> [--dry-run]
  import notion --label <label> [--inventory <export.zip>] [--dry-run] [--forget]
`;

export type ImportArgs =
  | { readonly source: "openclaw"; readonly from?: string; readonly dryRun: boolean }
  | {
      readonly source: "claude-code" | "codex";
      readonly bot: string;
      readonly device?: string;
      readonly from?: string;
      readonly dryRun: boolean;
    }
  | { readonly source: "grok-bot"; readonly saveSkill: string }
  | {
      readonly source: "grok-bot";
      readonly device?: string;
      readonly from?: string;
      readonly exportDir?: string;
      readonly bundle?: string;
      readonly dryRun: boolean;
    }
  | { readonly source: "synthetic"; readonly label: string; readonly kind: "notion" | "obsidian" }
  | { readonly source: "obsidian"; readonly label: string; readonly from: string; readonly dryRun: boolean }
  | {
      readonly source: "notion";
      readonly label: string;
      readonly dryRun: boolean;
      readonly forget: boolean;
      readonly inventory?: string;
    };

export function parseImportArgs(argv: readonly string[]): ImportArgs {
  const source = argv[0];
  if (source === undefined) throw new UsageError(OPENCLAW_USAGE);
  if (source === "openclaw") return { source, ...parseOpenClaw(argv.slice(1)) };
  if (source === "claude-code" || source === "codex") return parseSession(source, argv.slice(1));
  if (source === "grok-bot") return parseGrok(argv.slice(1));
  if (source === "synthetic") return parseSynthetic(argv.slice(1));
  if (source === "obsidian") return parseObsidian(argv.slice(1));
  if (source === "notion") return parseNotion(argv.slice(1));
  if (source.startsWith("-")) throw new UsageError(`unknown option ${source}`);
  throw new UsageError(`unknown import source ${source}`);
}

export async function runImportCommand(
  args: ImportArgs,
  dataDir: string,
  home: string,
  now: string,
  env: NodeJS.ProcessEnv = process.env,
  stdinText?: string,
): Promise<CliResult> {
  if (args.source === "openclaw") return runOpenClaw(args, dataDir, home, now, env);
  if (args.source === "synthetic") return runSynthetic(args, dataDir, env);
  if (args.source === "obsidian") return runObsidian(args, dataDir, now, env);
  if (args.source === "notion") {
    const { runNotionImport } = await import("../documents/import/notion/command.js");
    return runNotionImport({
      label: args.label,
      dataDir,
      env,
      dryRun: args.dryRun,
      forget: args.forget,
      now,
      ...(args.inventory === undefined ? {} : { inventory: args.inventory }),
      ...(stdinText === undefined ? {} : { stdinText }),
    });
  }
  if (args.source === "grok-bot" && "saveSkill" in args) {
    const { writeGrokExportSkill } = await import("../import/agents/grok-bot-bundle.js");
    const file = await writeGrokExportSkill(args.saveSkill);
    return { exitCode: 0, stdout: `${file}\n`, stderr: "" };
  }
  const socketPath = dataPaths(dataDir).socketPath;
  const device = args.device === undefined ? undefined : await deviceIdFor(socketPath, env, args.device);
  const result = await callMethod(socketPath, "import.run", agentParams(args, device), IMPORT_TIMEOUT_MS, env);
  const report = result.report.endsWith("\n") ? result.report : `${result.report}\n`;
  return { exitCode: 0, stdout: report, stderr: "" };
}

function parseOpenClaw(argv: readonly string[]): { readonly from?: string; readonly dryRun: boolean } {
  let from: string | undefined;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--from" || token.startsWith("--from=")) {
      const read = readOption(argv, index, "--from");
      from = read.value;
      index = read.index;
      continue;
    }
    if (token === "--bot" || token.startsWith("--bot=") || token === "--device" || token.startsWith("--device=") || token === "--export" || token.startsWith("--export=")) {
      throw new UsageError(OPENCLAW_USAGE);
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  return from === undefined ? { dryRun } : { from, dryRun };
}

function parseSession(source: "claude-code" | "codex", argv: readonly string[]): ImportArgs {
  const usage = sessionUsage(source);
  let bot: string | undefined;
  let device: string | undefined;
  let from: string | undefined;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--bot" || token.startsWith("--bot=")) {
      const read = readOption(argv, index, "--bot");
      bot = read.value;
      index = read.index;
      continue;
    }
    if (token === "--device" || token.startsWith("--device=")) {
      const read = readOption(argv, index, "--device");
      device = read.value;
      index = read.index;
      continue;
    }
    if (token === "--from" || token.startsWith("--from=")) {
      const read = readOption(argv, index, "--from");
      from = read.value;
      index = read.index;
      continue;
    }
    if (token === "--export" || token.startsWith("--export=")) throw new UsageError(`${usage}\nimport ${source} does not take --export`);
    if (token === "--bundle" || token.startsWith("--bundle=")) throw new UsageError(`${usage}\nimport ${source} does not take --bundle`);
    if (token === "--save-skill" || token.startsWith("--save-skill=")) {
      throw new UsageError(`${usage}\nimport ${source} does not take --save-skill`);
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  if (bot === undefined) throw new UsageError(usage);
  return { source, bot, dryRun, ...(device === undefined ? {} : { device }), ...(from === undefined ? {} : { from }) };
}

function parseGrok(argv: readonly string[]): ImportArgs {
  const skillAt = argv.findIndex((token) => token === "--save-skill" || token.startsWith("--save-skill="));
  if (skillAt !== -1) {
    const read = readOption(argv, skillAt, "--save-skill");
    const consumed = read.index === skillAt ? 1 : 2;
    if (argv.length !== consumed) throw new UsageError(`${GROK_USAGE}\n--save-skill is used on its own`);
    return { source: "grok-bot", saveSkill: read.value };
  }
  let device: string | undefined;
  let from: string | undefined;
  let exportDir: string | undefined;
  let bundle: string | undefined;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--bot" || token.startsWith("--bot=")) throw new UsageError(`${GROK_USAGE}\nimport grok-bot does not take --bot`);
    if (token === "--device" || token.startsWith("--device=")) {
      const read = readOption(argv, index, "--device");
      device = read.value;
      index = read.index;
      continue;
    }
    if (token === "--from" || token.startsWith("--from=")) {
      const read = readOption(argv, index, "--from");
      from = read.value;
      index = read.index;
      continue;
    }
    if (token === "--export" || token.startsWith("--export=")) {
      const read = readOption(argv, index, "--export");
      exportDir = read.value;
      index = read.index;
      continue;
    }
    if (token === "--bundle" || token.startsWith("--bundle=")) {
      const read = readOption(argv, index, "--bundle");
      bundle = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  return {
    source: "grok-bot",
    dryRun,
    ...(device === undefined ? {} : { device }),
    ...(from === undefined ? {} : { from }),
    ...(exportDir === undefined ? {} : { exportDir }),
    ...(bundle === undefined ? {} : { bundle }),
  };
}

function agentParams(
  args: Exclude<
    ImportArgs,
    { source: "openclaw" } | { source: "synthetic" } | { source: "obsidian" } | { source: "notion" } | { saveSkill: string }
  >,
  device: string | undefined,
): Params<"import.run"> {
  const source: ImportSourceName = args.source;
  const bot = "bot" in args ? args.bot : undefined;
  const from = args.from;
  const exportDir = "exportDir" in args ? args.exportDir : undefined;
  const bundle = "bundle" in args ? args.bundle : undefined;
  return {
    source,
    ...(args.dryRun ? { dryRun: true } : {}),
    ...(bot === undefined ? {} : { bot }),
    ...(device === undefined ? {} : { device }),
    ...(from === undefined ? {} : { from }),
    ...(exportDir === undefined ? {} : { export: exportDir }),
    ...(bundle === undefined ? {} : { bundle }),
  };
}

async function runOpenClaw(
  args: Extract<ImportArgs, { source: "openclaw" }>,
  dataDir: string,
  home: string,
  now: string,
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  const configured = env.OPENCLAW_STATE_DIR;
  const fromEnv = typeof configured === "string" && configured.length > 0 ? configured : undefined;
  const { runImport } = await import("../import/run.js");
  const report = await runImport({
    stateDir: args.from ?? fromEnv ?? join(home, ".openclaw"),
    dataDir,
    now,
    dryRun: args.dryRun,
    home,
  });
  return { exitCode: 0, stdout: report, stderr: "" };
}

function parseNotion(argv: readonly string[]): ImportArgs {
  let label: string | undefined;
  let inventory: string | undefined;
  let dryRun = false;
  let forget = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (SECRET_FLAG.test(token)) {
      throw new UsageError("the integration secret is read from the terminal, not from an argument");
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--forget") {
      forget = true;
      continue;
    }
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token === "--inventory" || token.startsWith("--inventory=")) {
      const read = readOption(argv, index, "--inventory");
      inventory = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token.split("=")[0] ?? token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  if (label === undefined || !notionLabel(label) || (dryRun && forget) || (forget && inventory !== undefined)) {
    throw new UsageError(NOTION_USAGE);
  }
  return inventory === undefined ? { source: "notion", label, dryRun, forget } : { source: "notion", label, dryRun, forget, inventory };
}

function notionLabel(label: string): boolean {
  return label.length >= 1 && label.length <= 200 && !label.includes("\0") && !label.includes("\n") && !label.includes("\r");
}

function parseSynthetic(argv: readonly string[]): ImportArgs {
  let label: string | undefined;
  let kind: "notion" | "obsidian" = "notion";
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token === "--kind" || token.startsWith("--kind=")) {
      const read = readOption(argv, index, "--kind");
      if (read.value !== "notion" && read.value !== "obsidian") throw new UsageError(SYNTHETIC_USAGE);
      kind = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  if (label === undefined || label.length === 0) throw new UsageError(SYNTHETIC_USAGE);
  return { source: "synthetic", label, kind };
}

async function runSynthetic(
  args: Extract<ImportArgs, { source: "synthetic" }>,
  dataDir: string,
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  const socketPath = dataPaths(dataDir).socketPath;
  const [{ runDocumentImport }, { syntheticReader }] = await Promise.all([
    import("../documents/import/core.js"),
    import("../documents/import/synthetic.js"),
  ]);
  const result = await runDocumentImport(
    syntheticReader({ label: args.label, kind: args.kind }),
    (params) => callMethod(socketPath, "document.import", params, DOCUMENT_IMPORT_TIMEOUT_MS, env),
  );
  const text = result.report ?? "";
  const pass = result.pass ?? "";
  const gap = text.length === 0 || text.endsWith("\n") ? "" : "\n";
  return { exitCode: pass === "PASS" ? 0 : 1, stdout: `${text}${gap}${pass}\n`, stderr: "" };
}

function parseObsidian(argv: readonly string[]): ImportArgs {
  let label: string | undefined;
  let from: string | undefined;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--label" || token.startsWith("--label=")) {
      const read = readOption(argv, index, "--label");
      label = read.value;
      index = read.index;
      continue;
    }
    if (token === "--from" || token.startsWith("--from=")) {
      const read = readOption(argv, index, "--from");
      from = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  if (label === undefined || label.length === 0 || label.length > 200 || from === undefined || from.length === 0) {
    throw new UsageError(OBSIDIAN_USAGE);
  }
  return { source: "obsidian", label, from, dryRun };
}

async function runObsidian(
  args: Extract<ImportArgs, { source: "obsidian" }>,
  dataDir: string,
  now: string,
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  const { stat } = await import("node:fs/promises");
  let info;
  try {
    info = await stat(args.from);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "ENOENT") throw new UsageError(`${OBSIDIAN_USAGE}\nvault folder is missing`);
    throw error;
  }
  if (!info.isDirectory()) throw new UsageError(`${OBSIDIAN_USAGE}\nimport obsidian --from must be a vault folder`);
  const [{ runDocumentImport }, { formatObsidianDryRun, readObsidianVault, storeVaultMedia }] = await Promise.all([
    import("../documents/import/core.js"),
    import("../documents/import/obsidian.js"),
  ]);
  const loaded = await readObsidianVault(args.from, args.label);
  if (args.dryRun) return { exitCode: 0, stdout: `${formatObsidianDryRun(loaded.reader)}\n`, stderr: "" };
  await storeVaultMedia(dataDir, loaded.media, now);
  const socketPath = dataPaths(dataDir).socketPath;
  const result = await runDocumentImport(loaded.reader, (params) =>
    callMethod(socketPath, "document.import", params, DOCUMENT_IMPORT_TIMEOUT_MS, env),
  );
  const text = result.report ?? "";
  const pass = result.pass ?? "";
  const gap = text.length === 0 || text.endsWith("\n") ? "" : "\n";
  return { exitCode: pass === "PASS" ? 0 : 1, stdout: `${text}${gap}${pass}\n`, stderr: "" };
}

function sessionUsage(source: string): string {
  return `usage: classify import ${source} --bot <id> [--device <name>] [--from <dir>] [--dry-run]`;
}

function readOption(
  argv: readonly string[],
  index: number,
  flag: string,
): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`missing value for ${flag}`);
  const prefix = `${flag}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}
