import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addRelay, readRelays, removeRelay } from "../connect/relays.js";
import { DaemonError, UsageError } from "../daemon/errors.js";
import type { CommandRunner } from "../secrets/command.js";
import type { CliResult } from "./run.js";

export const RELAY_USAGE = `  relay [list] | add <url> | remove <url> | deploy
                                       manage the encrypted relay
`;

const RELAY_COMMAND_USAGE = "usage: classify relay [list] | classify relay add <url> | classify relay remove <url> | classify relay deploy";

export type RelayArgs =
  | { readonly action: "list" }
  | { readonly action: "add"; readonly url: string }
  | { readonly action: "remove"; readonly url: string }
  | { readonly action: "deploy" };

interface RelayDeps {
  readonly dataDir: string;
  readonly run: CommandRunner;
  readonly relayDir?: string;
}

export function parseRelayArgs(argv: readonly string[]): RelayArgs {
  const [action, value, ...extra] = argv;
  if (action === undefined || action === "list") {
    if (value !== undefined) throw new UsageError(RELAY_COMMAND_USAGE);
    return { action: "list" };
  }
  if (action === "add" || action === "remove") {
    if (value === undefined || value.startsWith("-") || extra.length > 0) throw new UsageError(RELAY_COMMAND_USAGE);
    return { action, url: value };
  }
  if (action === "deploy") {
    if (value !== undefined) throw new UsageError(RELAY_COMMAND_USAGE);
    return { action: "deploy" };
  }
  throw new UsageError(RELAY_COMMAND_USAGE);
}

const WRANGLER_VERSION = "4.173.1";

function wranglerCommand(config: string): { readonly command: string; readonly args: readonly string[] } {
  try {
    const require = createRequire(import.meta.url);
    const bin = join(dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
    return { command: process.execPath, args: [bin, "deploy", "--config", config] };
  } catch {
    return {
      command: "npm",
      args: [
        "exec",
        "--yes",
        `--package=wrangler@${WRANGLER_VERSION}`,
        "--",
        "wrangler",
        "deploy",
        "--config",
        config,
      ],
    };
  }
}

function relayWorkerDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, "..", "relay"), join(here, "..", "..", "..", "..", "workers", "relay")];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "wrangler.jsonc"))) return candidate;
  }
  throw new DaemonError("unavailable", "the relay worker files are missing from this Classify Server install");
}

function formatRelays(relays: readonly string[]): string {
  if (relays.length === 0) return "no relays\n";
  return `${relays.map((url) => `relay: ${url}`).join("\n")}\n`;
}

export async function runRelay(args: RelayArgs, deps: RelayDeps): Promise<CliResult> {
  if (args.action === "list") {
    return { exitCode: 0, stdout: formatRelays(await readRelays(deps.dataDir)), stderr: "" };
  }
  if (args.action === "add") {
    return { exitCode: 0, stdout: formatRelays(await addRelay(deps.dataDir, args.url)), stderr: "" };
  }
  if (args.action === "remove") {
    return { exitCode: 0, stdout: formatRelays(await removeRelay(deps.dataDir, args.url)), stderr: "" };
  }
  const dir = deps.relayDir ?? relayWorkerDir();
  const config = join(dir, "wrangler.jsonc");
  if (!existsSync(config)) {
    throw new DaemonError("unavailable", "the relay worker files are missing from this Classify Server install");
  }
  const wrangler = wranglerCommand(config);
  const result = await deps.run(wrangler.command, wrangler.args);
  const stderr = result.stderr.toString();
  const hint = result.status !== 0 && /not logged|authentication|unauthorized|wrangler login/i.test(stderr)
    ? "Run `wrangler login` first.\n"
    : "";
  return {
    exitCode: result.status,
    stdout: result.stdout.toString(),
    stderr: `${stderr}${hint}`,
  };
}