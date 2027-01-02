import { displayVersion } from "@chaeyn/classify-protocol";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { serverVersion } from "../release/version.js";
import { join } from "node:path";
import { ASK_USAGE, parseAskArgs, runAsk, type AskArgs } from "./ask.js";
import { SECRET_USAGE, parseSecretArgs, runSecret, type SecretArgs } from "./secret.js";
import { ENV_USAGE, parseEnvArgs, runEnv, type EnvArgs } from "./env.js";
import { ACCOUNT_USAGE, parseAccountArgs, runAccount, type AccountArgs } from "./account.js";
import { ARTIFACT_USAGE, parseArtifactArgs, runArtifact, type ArtifactArgs } from "./artifact.js";
import { ADAPTER_USAGE, parseAdapterArgs, runAdapter, type AdapterArgs } from "./adapter.js";
import { WEBSEARCH_USAGE, parseWebSearchArgs, runWebSearchCommand, type WebSearchArgs } from "./websearch.js";
import { WEB_USAGE, parseWebArgs, runWeb, type WebArgs } from "./web.js";
import { HISTORY_USAGE, parseHistoryArgs, runHistory, type HistoryArgs } from "./history.js";
import { MEMORY_USAGE, parseMemoryArgs, runMemory, type MemoryArgs } from "./memory.js";
import { TYPESAFE_USAGE, parseTypesafeArgs, runTypesafeCommand, type TypesafeArgs } from "./typesafe.js";
import { APPROVAL_USAGE, parseApprovalArgs, runApproval, type ApprovalArgs } from "./approval.js";
import { EVAL_USAGE, parseEvalArgs, runEval, type EvalArgs } from "./eval.js";

import { BACKUP_USAGE, parseBackupCommand, parseBackupFile, runBackupSchedule, runBackupStatus, type BackupCommand } from "./backup.js";
import { MEDIA_COMMAND_USAGE, parseMediaCommand, runMediaSize, type MediaCommand } from "./media.js";
import { parseUsageCommand, runTokenUsage, runUsage, USAGE_COMMAND_USAGE, type UsageCommand } from "./usage.js";
import { BOT_USAGE, parseBotArgs, runBot, type BotArgs } from "./bot.js";
import { IMPORT_USAGE, parseImportArgs, type ImportArgs } from "./import.js";
import { DESIGNER_USAGE, parseDesignerArgs, runDesigner, type DesignerArgs } from "./designer.js";
import { RELAY_USAGE, parseRelayArgs, type RelayArgs } from "./relay.js";
import { CONNECTOR_USAGE, parseConnectorArgs, runConnector, type ConnectorArgs } from "./connector.js";
import { CONVERSATION_USAGE, parseConversationArgs, runConversation, type ConversationArgs } from "./conversation.js";
import { INSPECT_USAGE, parseInspectArgs, runInspect, type InspectArgs } from "./inspect.js";
import { parsePluginArgs, PLUGIN_USAGE, runPlugin, type PluginArgs } from "./plugin.js";
import { fetchStatus, formatStatus } from "./client.js";
import { startBackgroundDeps, type BackgroundDepsOptions } from "../deps/background.js";
import { DESKTOP_USAGE, parseDesktopArgs, runDesktop, type DesktopArgs } from "./desktop.js";
import { COMPUTER_USAGE, parseComputerArgs, runComputer, type ComputerArgs } from "./computer.js";
import { DOC_USAGE, parseDocArgs, runDoc, type DocArgs } from "./doc.js";
import { DEVICE_USAGE, parseDeviceArgs, runDevice, type DeviceArgs } from "./device.js";
import { runDeviceExec } from "./device-exec.js";
import { AGENT_USAGE, parseAgentArgs, type AgentArgs } from "./agent-args.js";
import { parseQuickArgs, QUICK_USAGE, runQuick, type QuickArgs } from "./quick.js";
import { parseTeamArgs, runTeam, TEAM_USAGE, type TeamArgs } from "./team.js";
import { MODEL_USAGE, parseModelArgs, runModel, type ModelArgs } from "./model.js";
import { PROFILE_USAGE, parseProfileArgs, runProfile, type ProfileArgs } from "./profile.js";
import { VAULT_USAGE, parseVaultArgs, runVault, type VaultArgs } from "./vault.js";
import { COLLECTION_USAGE, parseCollectionArgs, runCollection, type CollectionArgs } from "./collection.js";

import { MCP_USAGE, parseMcpArgs, runMcp, type McpArgs } from "./mcp.js";
import { parseReactArgs, REACT_USAGE, runReact, type ReactArgs } from "./react.js";
import { parseRoutineArgs, ROUTINE_USAGE, runRoutine, type RoutineArgs } from "./routine.js";
import { HOOK_USAGE, parseHookArgs, runHook, type HookArgs } from "./hook.js";
import { LATER_USAGE, parseLaterArgs, runLater, type LaterArgs } from "./later.js";
import { TODO_USAGE, parseTodoArgs, runTodo, type TodoArgs } from "./todo.js";
import { parseSoulArgs, runSoul, SOUL_USAGE, type SoulArgs } from "./soul.js";
import { HANDOFF_USAGE, parseHandoffArgs, runHandoff, type HandoffArgs } from "./handoff.js";
import { parseWorkerArgs, runWorker, WORKER_USAGE, type WorkerArgs } from "./worker.js";
import { parsePrimaryArgs, PRIMARY_USAGE, runPrimary, type PrimaryArgs } from "./primary.js";
import { parseRunArgs, RUN_USAGE, runRuns, type RunArgs } from "./runs.js";
import { JOIN_USAGE, parseJoinArgs, type JoinArgs } from "./join.js";
import { parseSendArgs, runSend, SEND_USAGE, type SendArgs } from "./send.js";
import { parseTerminalArgs, runTerminal, TERMINAL_USAGE, type TerminalArgs } from "./terminal.js";
import { permissionNotice } from "./permission-notice.js";
import { parseSettingsArgs, runSettings, SETTINGS_USAGE, type SettingsArgs } from "./settings.js";
import { parsePrefsArgs, PREFS_USAGE, runPrefs, type PrefsArgs } from "./prefs.js";
import { parseSkillArgs, runSkill, SKILL_USAGE, type SkillArgs } from "./skill.js";
import { DaemonError, errorCode, UsageError } from "../daemon/errors.js";
import { assertDataDirAllowed, dataPaths, resolveDataDir } from "../daemon/paths.js";
import type { Keychain } from "../secrets/keychain.js";
import { SECRETS_FILENAME } from "../secrets/names.js";
import type { CommandRunner } from "../secrets/command.js";
import { SEMI_SPACE_FLAG, hasSemiSpaceFlag } from "../node-flags.js";

export const COMMANDS = {
  serve: "daemon",
  status: "client",
  doctor: "client",
  usage: "client",
  media: "client",
  device: "client",
  agent: "client",
  team: "client",
  quick: "client",
  account: "client",
  adapter: "client",
  websearch: "client",
  web: "client",
  history: "client",
  memory: "client",
  typesafe: "client",
  connector: "client",
  plugin: "client",
  model: "client",
  send: "client",
  ask: "client",
  react: "client",
  routine: "client",
  hook: "client",
  later: "client",
  todo: "client",
  soul: "client",
  handoff: "client",
  worker: "client",
  primary: "client",
  run: "client",
  terminal: "client",
  settings: "client",
  prefs: "client",
  bot: "client",
  desktop: "client",
  computer: "client",
  profile: "client",
  vault: "client",
  mcp: "client",
  collection: "client",
  skill: "client",
  approval: "client",
  eval: "client",
  secret: "client",
  env: "client",
  conversation: "client",
  inspect: "client",
  artifact: "client",
  unlock: "client",
  service: "local",
  join: "local",
  backup: "local",
  restore: "local",
  import: "local",
  doc: "local",
  designer: "client",
  relay: "local",
} as const;

const SERVE_USAGE = `  serve [--port <n>] [--host <addr>]   start the daemon
  serve --join <primary> [--code <c>]  run as a joined device; --code on the first start
`;
const STATUS_USAGE = "  status                               print daemon status\n";
const DOCTOR_USAGE = "  doctor                               check the local daemon\n";
const UNLOCK_USAGE = "  unlock                               give the fallback passphrase\n";
const SERVICE_USAGE = "  service install                      install the user service\n";
const RESTORE_USAGE = "  restore <file>                       replace the data directory from a file\n";

const COMMAND_USAGE: Readonly<Record<keyof typeof COMMANDS, string>> = {
  serve: SERVE_USAGE,
  status: STATUS_USAGE,
  doctor: DOCTOR_USAGE,
  usage: USAGE_COMMAND_USAGE,
  media: MEDIA_COMMAND_USAGE,
  device: DEVICE_USAGE,
  agent: AGENT_USAGE,
  team: TEAM_USAGE,
  quick: QUICK_USAGE,
  account: ACCOUNT_USAGE,
  adapter: ADAPTER_USAGE,
  websearch: WEBSEARCH_USAGE,
  web: WEB_USAGE,
  history: HISTORY_USAGE,
  memory: MEMORY_USAGE,
  typesafe: TYPESAFE_USAGE,
  connector: CONNECTOR_USAGE,
  plugin: PLUGIN_USAGE,
  model: MODEL_USAGE,
  send: SEND_USAGE,
  ask: ASK_USAGE,
  react: REACT_USAGE,
  routine: ROUTINE_USAGE,
  hook: HOOK_USAGE,
  later: LATER_USAGE,
  todo: TODO_USAGE,
  soul: SOUL_USAGE,
  handoff: HANDOFF_USAGE,
  worker: WORKER_USAGE,
  primary: PRIMARY_USAGE,
  run: RUN_USAGE,
  terminal: TERMINAL_USAGE,
  settings: SETTINGS_USAGE,
  prefs: PREFS_USAGE,
  bot: BOT_USAGE,
  desktop: DESKTOP_USAGE,
  computer: COMPUTER_USAGE,
  profile: PROFILE_USAGE,
  vault: VAULT_USAGE,
  mcp: MCP_USAGE,
  collection: COLLECTION_USAGE,
  skill: SKILL_USAGE,
  approval: APPROVAL_USAGE,
  eval: EVAL_USAGE,
  secret: SECRET_USAGE,
  env: ENV_USAGE,
  conversation: CONVERSATION_USAGE,
  inspect: INSPECT_USAGE,
  artifact: ARTIFACT_USAGE,
  unlock: UNLOCK_USAGE,
  service: SERVICE_USAGE,
  join: JOIN_USAGE,
  backup: BACKUP_USAGE,
  restore: RESTORE_USAGE,
  import: IMPORT_USAGE,
  doc: DOC_USAGE,
  designer: DESIGNER_USAGE,
  relay: RELAY_USAGE,
};

export const USAGE = `usage: classify <command>

  --version, -v                        print the release version

commands:
${SERVE_USAGE}${JOIN_USAGE}${STATUS_USAGE}${DOCTOR_USAGE}${USAGE_COMMAND_USAGE}${MEDIA_COMMAND_USAGE}${UNLOCK_USAGE}${SERVICE_USAGE}${BACKUP_USAGE}${RESTORE_USAGE}${IMPORT_USAGE}${DESIGNER_USAGE}${RELAY_USAGE}${ACCOUNT_USAGE}${ADAPTER_USAGE}${WEBSEARCH_USAGE}${WEB_USAGE}${HISTORY_USAGE}${MEMORY_USAGE}${TYPESAFE_USAGE}${CONNECTOR_USAGE}${PLUGIN_USAGE}${MODEL_USAGE}${DEVICE_USAGE}${AGENT_USAGE}${RUN_USAGE}${TERMINAL_USAGE}${TEAM_USAGE}${QUICK_USAGE}${SEND_USAGE}${ASK_USAGE}${REACT_USAGE}${ROUTINE_USAGE}${HOOK_USAGE}${LATER_USAGE}${TODO_USAGE}${SOUL_USAGE}${HANDOFF_USAGE}${WORKER_USAGE}${SETTINGS_USAGE}${PREFS_USAGE}${BOT_USAGE}${DESKTOP_USAGE}${COMPUTER_USAGE}${PROFILE_USAGE}${VAULT_USAGE}${MCP_USAGE}${COLLECTION_USAGE}${SKILL_USAGE}${APPROVAL_USAGE}${EVAL_USAGE}${SECRET_USAGE}${ENV_USAGE}${CONVERSATION_USAGE}${INSPECT_USAGE}${ARTIFACT_USAGE}${PRIMARY_USAGE}${DOC_USAGE}
The data directory is ~/.maru, or MARU_HOME when that is set.
The OpenClaw state directory is OPENCLAW_STATE_DIR, or ~/.openclaw. --from overrides both.
Claude Code reads CLAUDE_CONFIG_DIR or ~/.claude, and Codex reads CODEX_HOME or ~/.codex. --from overrides both. Grok Bot asks for --from unless exactly one app-data folder qualifies.
The daemon listens on loopback only: 127.0.0.1, or ::1.
A joined device stores no secrets: classify unlock and classify account add run on the primary.
A sealing key comes from a systemd credential, the Keychain, or classify unlock.
`;

export interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly stderr?: (line: string) => void;
  readonly stdinText?: string;
  readonly platform?: NodeJS.Platform;
  readonly keychain?: Keychain;
  readonly uid?: number;
  readonly runCommand?: CommandRunner;
  readonly program?: { readonly execPath: string; readonly scriptPath: string };
  readonly exitProcess?: boolean;
  readonly backgroundDeps?: Omit<BackgroundDepsOptions, "dataDir" | "log">;
  readonly open?: (authorizeUrl: string) => boolean | Promise<boolean>;
  readonly readPaste?: () => string | Promise<string>;
  readonly signInTimeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly now?: string;
  readonly execve?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => void;
  readonly execArgv?: readonly string[];
}

type ServeArgs = {
  readonly command: "serve";
  readonly port?: number;
  readonly host?: string;
  readonly join?: string;
  readonly code?: string;
};

type Parsed =
  | { readonly command: "help"; readonly usage?: string }
  | { readonly command: "version" }
  | ServeArgs
  | { readonly command: "status" }
  | { readonly command: "doctor" }
  | { readonly command: "device"; readonly device: DeviceArgs }
  | { readonly command: "agent"; readonly agent: AgentArgs }
  | { readonly command: "team"; readonly team: TeamArgs }
  | { readonly command: "quick"; readonly quick: QuickArgs }
  | { readonly command: "account"; readonly account: AccountArgs }
  | { readonly command: "adapter"; readonly adapter: AdapterArgs }
  | { readonly command: "websearch"; readonly websearch: WebSearchArgs }
  | { readonly command: "web"; readonly web: WebArgs }
  | { readonly command: "history"; readonly history: HistoryArgs }
  | { readonly command: "memory"; readonly memory: MemoryArgs }
  | { readonly command: "typesafe"; readonly typesafe: TypesafeArgs }
  | { readonly command: "connector"; readonly connector: ConnectorArgs }
  | { readonly command: "plugin"; readonly plugin: PluginArgs }
  | { readonly command: "model"; readonly model: ModelArgs }
  | { readonly command: "send"; readonly send: SendArgs }
  | { readonly command: "ask"; readonly ask: AskArgs }
  | { readonly command: "react"; readonly react: ReactArgs }
  | { readonly command: "routine"; readonly routine: RoutineArgs }
  | { readonly command: "hook"; readonly hook: HookArgs }
  | { readonly command: "later"; readonly later: LaterArgs }
  | { readonly command: "todo"; readonly todo: TodoArgs }
  | { readonly command: "soul"; readonly soul: SoulArgs }
  | { readonly command: "handoff"; readonly handoff: HandoffArgs }
  | { readonly command: "worker"; readonly worker: WorkerArgs }
  | { readonly command: "primary"; readonly primary: PrimaryArgs }
  | { readonly command: "run"; readonly run: RunArgs }
  | { readonly command: "terminal"; readonly terminal: TerminalArgs }
  | { readonly command: "settings"; readonly settings: SettingsArgs }
  | { readonly command: "prefs"; readonly prefs: PrefsArgs }
  | { readonly command: "bot"; readonly bot: BotArgs }
  | { readonly command: "desktop"; readonly desktop: DesktopArgs }
  | { readonly command: "computer"; readonly computer: ComputerArgs }
  | { readonly command: "profile"; readonly profile: ProfileArgs }
  | { readonly command: "vault"; readonly vault: VaultArgs }
  | { readonly command: "mcp"; readonly mcp: McpArgs }
  | { readonly command: "collection"; readonly collection: CollectionArgs }
  | { readonly command: "skill"; readonly skill: SkillArgs }
  | { readonly command: "approval"; readonly approval: ApprovalArgs }
  | { readonly command: "eval"; readonly eval: EvalArgs }
  | { readonly command: "secret"; readonly secret: SecretArgs }
  | { readonly command: "env"; readonly env: EnvArgs }
  | { readonly command: "conversation"; readonly conversation: ConversationArgs }
  | { readonly command: "inspect"; readonly inspect: InspectArgs }
  | { readonly command: "artifact"; readonly artifact: ArtifactArgs }
  | { readonly command: "doc"; readonly doc: DocArgs }
  | { readonly command: "unlock" }
  | { readonly command: "service-install"; readonly update?: true }
  | { readonly command: "join"; readonly join: JoinArgs }
  | BackupCommand
  | UsageCommand
  | MediaCommand
  | { readonly command: "restore"; readonly file: string }
  | { readonly command: "import"; readonly importArgs: ImportArgs }
  | { readonly command: "designer"; readonly designer: DesignerArgs }
  | { readonly command: "relay"; readonly relay: RelayArgs };

export function parseArgs(argv: readonly string[]): Parsed {
  const command = argv[0];
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    if (argv.length > 1) throw new UsageError("unexpected argument");
    return { command: "help" };
  }
  if (command === "--version" || command === "-v") {
    if (argv.length > 1) throw new UsageError("unexpected argument");
    return { command: "version" };
  }
  if (!isCommand(command)) throw new UsageError(`unknown command ${command}`);
  if (wantsHelp(argv.slice(1))) return { command: "help", usage: COMMAND_USAGE[command] };
  if (command === "device") return { command, device: parseDeviceArgs(argv.slice(1)) };
  if (command === "agent") return { command, agent: parseAgentArgs(argv.slice(1)) };
  if (command === "team") return { command, team: parseTeamArgs(argv.slice(1)) };
  if (command === "quick") return { command, quick: parseQuickArgs(argv.slice(1)) };
  if (command === "account") return { command, account: parseAccountArgs(argv.slice(1)) };
  if (command === "adapter") return { command, adapter: parseAdapterArgs(argv.slice(1)) };
  if (command === "websearch") return { command, websearch: parseWebSearchArgs(argv.slice(1)) };
  if (command === "web") return { command, web: parseWebArgs(argv.slice(1)) };
  if (command === "history") return { command, history: parseHistoryArgs(argv.slice(1)) };
  if (command === "memory") return { command, memory: parseMemoryArgs(argv.slice(1)) };
  if (command === "typesafe") return { command, typesafe: parseTypesafeArgs(argv.slice(1)) };
  if (command === "connector") return { command, connector: parseConnectorArgs(argv.slice(1)) };
  if (command === "plugin") return { command, plugin: parsePluginArgs(argv.slice(1)) };
  if (command === "model") return { command, model: parseModelArgs(argv.slice(1)) };
  if (command === "send") return { command, send: parseSendArgs(argv.slice(1)) };
  if (command === "ask") return { command, ask: parseAskArgs(argv.slice(1)) };
  if (command === "react") return { command, react: parseReactArgs(argv.slice(1)) };
  if (command === "routine") return { command, routine: parseRoutineArgs(argv.slice(1)) };
  if (command === "hook") return { command, hook: parseHookArgs(argv.slice(1)) };
  if (command === "later") return { command, later: parseLaterArgs(argv.slice(1)) };
  if (command === "todo") return { command, todo: parseTodoArgs(argv.slice(1)) };
  if (command === "soul") return { command, soul: parseSoulArgs(argv.slice(1)) };
  if (command === "handoff") return { command, handoff: parseHandoffArgs(argv.slice(1)) };
  if (command === "worker") return { command, worker: parseWorkerArgs(argv.slice(1)) };
  if (command === "primary") return { command, primary: parsePrimaryArgs(argv.slice(1)) };
  if (command === "run") return { command, run: parseRunArgs(argv.slice(1)) };
  if (command === "terminal") return { command, terminal: parseTerminalArgs(argv.slice(1)) };
  if (command === "settings") return { command, settings: parseSettingsArgs(argv.slice(1)) };
  if (command === "prefs") return { command, prefs: parsePrefsArgs(argv.slice(1)) };
  if (command === "bot") return { command, bot: parseBotArgs(argv.slice(1)) };
  if (command === "desktop") return { command, desktop: parseDesktopArgs(argv.slice(1)) };
  if (command === "computer") return { command, computer: parseComputerArgs(argv.slice(1)) };
  if (command === "profile") return { command, profile: parseProfileArgs(argv.slice(1)) };
  if (command === "vault") return { command, vault: parseVaultArgs(argv.slice(1)) };
  if (command === "mcp") return { command, mcp: parseMcpArgs(argv.slice(1)) };
  if (command === "collection") return { command, collection: parseCollectionArgs(argv.slice(1)) };
  if (command === "skill") return { command, skill: parseSkillArgs(argv.slice(1)) };
  if (command === "approval") return { command, approval: parseApprovalArgs(argv.slice(1)) };
  if (command === "eval") return { command, eval: parseEvalArgs(argv.slice(1)) };
  if (command === "secret") return { command, secret: parseSecretArgs(argv.slice(1)) };
  if (command === "env") return { command, env: parseEnvArgs(argv.slice(1)) };
  if (command === "conversation") return { command, conversation: parseConversationArgs(argv.slice(1)) };
  if (command === "inspect") return { command, inspect: parseInspectArgs(argv.slice(1)) };
  if (command === "artifact") return { command, artifact: parseArtifactArgs(argv.slice(1)) };
  if (command === "doc") return { command, doc: parseDocArgs(argv.slice(1)) };
  if (command === "service") return parseService(argv.slice(1));
  if (command === "join") return { command, join: parseJoinArgs(argv.slice(1)) };
  if (command === "backup") return parseBackupCommand(argv.slice(1));
  if (command === "usage") return parseUsageCommand(argv.slice(1));
  if (command === "media") return parseMediaCommand(argv.slice(1));
  if (command === "restore") return { command, file: parseBackupFile(argv.slice(1), "restore") };
  if (command === "import") return { command: "import", importArgs: parseImportArgs(argv.slice(1)) };
  if (command === "designer") return { command: "designer", designer: parseDesignerArgs(argv.slice(1)) };
  if (command === "relay") return { command, relay: parseRelayArgs(argv.slice(1)) };
  if (command === "unlock") {
    if (argv.length > 1) {
      throw new UsageError("unlock reads a passphrase from the terminal, not from an argument");
    }
    return { command: "unlock" };
  }
  if (COMMANDS[command] === "client") {
    if (argv.length > 1) throw new UsageError(`${command} takes no arguments`);
    if (command === "status" || command === "doctor") return { command };
  }
  return parseServe(argv.slice(1));
}

function parseService(argv: readonly string[]): { readonly command: "service-install"; readonly update?: true } {
  if (argv[0] !== "install") throw new UsageError("usage: classify service install");
  if (argv.length === 1) return { command: "service-install" };
  if (argv.length === 2 && argv[1] === "--update") return { command: "service-install", update: true };
  throw new UsageError("service install takes no arguments");
}

function isCommand(command: string): command is keyof typeof COMMANDS {
  return Object.hasOwn(COMMANDS, command);
}

function wantsHelp(argv: readonly string[]): boolean {
  for (const token of argv) {
    if (token === "--") return false;
    if (token === "--help" || token === "-h") return true;
  }
  return false;
}

function usageText(block: string): string {
  return block.endsWith("\n") ? block : `${block}\n`;
}

export async function run(argv: readonly string[], options: RunOptions = {}): Promise<CliResult> {
  try {
    const parsed = parseArgs(argv);
    if (parsed.command === "help") {
      return { exitCode: 0, stdout: parsed.usage === undefined ? USAGE : usageText(parsed.usage), stderr: "" };
    }
    if (parsed.command === "version") return { exitCode: 0, stdout: `${displayVersion(serverVersion())}\n`, stderr: "" };
    if (parsed.command === "doc") return await runDoc(parsed.doc, options.cwd ?? process.cwd());
    const env = options.env ?? process.env;
    if (parsed.command === "serve") reexecServe(argv, options, env);
    const home = options.home ?? homedir();
    const dataDir = resolveDataDir(env, home);
    if (parsed.command === "status") return await statusCommand(dataDir);
    if (parsed.command === "doctor") return await doctorCommand(dataDir);
    if (parsed.command === "device") {
      if (parsed.device.action === "exec") return await runDeviceExec(parsed.device, dataPaths(dataDir).socketPath, env);
      const io = { cwd: options.cwd ?? process.cwd(), ...(options.signal === undefined ? {} : { signal: options.signal }) };
      return { exitCode: 0, stdout: await runDevice(parsed.device, dataPaths(dataDir).socketPath, env, io), stderr: "" };
    }
    if (parsed.command === "agent") {
      const { runAgent } = await import("./agent.js");
      return { exitCode: 0, stdout: await runAgent(parsed.agent, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "quick") {
      return { exitCode: 0, stdout: await runQuick(parsed.quick, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "team") {
      return { exitCode: 0, stdout: await runTeam(parsed.team, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "account") {
      return await runAccount(parsed.account, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "adapter") {
      return await runAdapter(parsed.adapter, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "websearch") {
      return await runWebSearchCommand(parsed.websearch, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "web") {
      return await runWeb(parsed.web, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "history") {
      return await runHistory(parsed.history, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "memory") {
      return await runMemory(parsed.memory, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "typesafe") {
      return await runTypesafeCommand(parsed.typesafe, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "connector") {
      return await runConnector(parsed.connector, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "plugin") {
      return await runPlugin(parsed.plugin, dataPaths(dataDir).socketPath, { ...options, env }, dataDir);
    }
    if (parsed.command === "model") {
      return await runModel(parsed.model, dataPaths(dataDir).socketPath, env);
    }
    if (parsed.command === "send") {
      return await runSend(parsed.send, dataPaths(dataDir).socketPath, env, options.cwd ?? process.cwd(), options.stdinText);
    }
    if (parsed.command === "ask") {
      return await runAsk(parsed.ask, dataPaths(dataDir).socketPath, env);
    }
    if (parsed.command === "react") {
      return await runReact(parsed.react, dataPaths(dataDir).socketPath, env);
    }
    if (parsed.command === "routine") {
      return await runRoutine(parsed.routine, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "hook") {
      return await runHook(parsed.hook, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "later") {
      return await runLater(parsed.later, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "todo") {
      return await runTodo(parsed.todo, dataPaths(dataDir).socketPath, env);
    }
    if (parsed.command === "soul") {
      return await runSoul(parsed.soul, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "handoff") {
      return await runHandoff(parsed.handoff, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "worker") {
      return await runWorker(parsed.worker, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "primary") {
      const primary = parsed.primary;
      if (primary.action === "prepare" || primary.action === "receive" || primary.action === "retire" || primary.action === "follow" || primary.action === "back" || primary.action === "forget") {
        const { runPrimaryHost } = await import("./primary-host.js");
        const host = await runPrimaryHost(primary, {
          dataDir,
          home,
          env,
          platform: options.platform ?? process.platform,
          ...(options.stdinText === undefined ? {} : { stdinText: options.stdinText }),
          ...(options.runCommand === undefined ? {} : { run: options.runCommand }),
          ...(options.uid === undefined ? {} : { uid: options.uid }),
          installService: async () => (await serviceInstallCommand(dataDir, home, env, options)).warnings,
        });
        return { ...host, stderr: "" };
      }
      return { ...(await runPrimary(primary, dataPaths(dataDir).socketPath, env)), stderr: "" };
    }
    if (parsed.command === "run") {
      return { exitCode: 0, stdout: await runRuns(parsed.run, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "terminal") {
      return { exitCode: 0, stdout: await runTerminal(parsed.terminal, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "settings") {
      const notice = parsed.settings.action === "set" ? permissionNotice(parsed.settings.ignored) : "";
      return { exitCode: 0, stdout: await runSettings(parsed.settings, dataPaths(dataDir).socketPath, { ...options, env }), stderr: notice };
    }
    if (parsed.command === "prefs") {
      return { exitCode: 0, stdout: await runPrefs(parsed.prefs, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "bot") {
      const notice = parsed.bot.action === "add" || parsed.bot.action === "set" ? permissionNotice(parsed.bot.ignored) : "";
      return { exitCode: 0, stdout: await runBot(parsed.bot, dataPaths(dataDir).socketPath, env), stderr: notice };
    }
    if (parsed.command === "desktop") {
      return {
        exitCode: 0,
        stdout: await runDesktop(parsed.desktop, dataPaths(dataDir).socketPath, env, options.signal),
        stderr: "",
      };
    }
    if (parsed.command === "computer") {
      return { exitCode: 0, stdout: await runComputer(parsed.computer, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "profile") {
      return { exitCode: 0, stdout: await runProfile(parsed.profile, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "vault") {
      return { exitCode: 0, stdout: await runVault(parsed.vault, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "mcp") {
      return {
        exitCode: 0,
        stdout: await runMcp(parsed.mcp, dataPaths(dataDir).socketPath, env, options.signal),
        stderr: "",
      };
    }
    if (parsed.command === "collection") {
      return { exitCode: 0, stdout: await runCollection(parsed.collection, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "skill") {
      return { exitCode: 0, stdout: await runSkill(parsed.skill, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "approval") {
      return { exitCode: 0, stdout: await runApproval(parsed.approval, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "eval") {
      return { exitCode: 0, stdout: await runEval(parsed.eval, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "secret") {
      return await runSecret(parsed.secret, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "env") {
      return await runEnv(parsed.env, dataPaths(dataDir).socketPath, env);
    }
    if (parsed.command === "conversation") {
      const notice = parsed.conversation.action === "settings" ? permissionNotice(parsed.conversation.ignored) : "";
      return { exitCode: 0, stdout: await runConversation(parsed.conversation, dataPaths(dataDir).socketPath, env), stderr: notice };
    }
    if (parsed.command === "inspect") {
      return { exitCode: 0, stdout: await runInspect(parsed.inspect, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "artifact") {
      return await runArtifact(parsed.artifact, dataPaths(dataDir).socketPath, { ...options, env });
    }
    if (parsed.command === "unlock") return await unlockCommand(dataDir, options);
    if (parsed.command === "service-install") return await serviceInstallCommand(dataDir, home, env, options, parsed.update === true);
    if (parsed.command === "join") return await joinCommand(parsed.join, dataDir, home, env, options);
    if (parsed.command === "relay") {
      const { runRelay } = await import("./relay.js");
      const { runCommand } = await import("../secrets/command.js");
      return await runRelay(parsed.relay, { dataDir, run: options.runCommand ?? runCommand });
    }
    if (parsed.command === "backup") {
      const { backupData } = await import("../backup/backup.js");
      await backupData({ dataDir, file: parsed.file });
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (parsed.command === "usage") {
      return { exitCode: 0, stdout: await runUsage(parsed.refresh, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "usage-tokens") {
      return { exitCode: 0, stdout: await runTokenUsage(parsed.days, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "media") {
      return { exitCode: 0, stdout: await runMediaSize(dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "backup-status") {
      return { exitCode: 0, stdout: await runBackupStatus(dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    if (parsed.command === "backup-schedule") {
      return {
        exitCode: 0,
        stdout: await runBackupSchedule(
          {
            ...(parsed.folder === undefined ? {} : { folder: parsed.folder }),
            ...(parsed.at === undefined ? {} : { at: parsed.at }),
            ...(parsed.keep === undefined ? {} : { keep: parsed.keep }),
            ...(parsed.off === undefined ? {} : { off: parsed.off }),
          },
          dataPaths(dataDir).socketPath,
          env,
        ),
        stderr: "",
      };
    }
    if (parsed.command === "restore") {
      const { restoreData } = await import("../backup/backup.js");
      await restoreData({ dataDir, file: parsed.file });
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (parsed.command === "import") {
      const { runImportCommand } = await import("./import.js");
      return await runImportCommand(
        parsed.importArgs,
        dataDir,
        home,
        options.now ?? new Date().toISOString(),
        env,
        options.stdinText,
      );
    }
    if (parsed.command === "designer") {
      return { exitCode: 0, stdout: await runDesigner(parsed.designer, dataPaths(dataDir).socketPath, env), stderr: "" };
    }
    return await serveCommand(parsed, dataDir, home, options);
  } catch (error) {
    if (error instanceof UsageError) {
      return { exitCode: 2, stdout: "", stderr: `classify: ${error.message}\n${USAGE}` };
    }
    const message = error instanceof Error ? error.message : "unknown error";
    return { exitCode: 1, stdout: "", stderr: `classify: ${message}\n` };
  }
}

function semiSpaceReexecArgs(
  argv: readonly string[],
  program: { readonly execPath: string; readonly scriptPath: string },
  execArgv: readonly string[],
): readonly string[] | null {
  if (hasSemiSpaceFlag(execArgv)) return null;
  return [program.execPath, SEMI_SPACE_FLAG, ...execArgv, program.scriptPath, ...argv];
}

function reexecServe(argv: readonly string[], options: RunOptions, env: NodeJS.ProcessEnv): void {
  if (options.execve === undefined) return;
  const program = options.program ?? { execPath: process.execPath, scriptPath: process.argv[1] ?? "" };
  if (program.scriptPath.length === 0) return;
  const args = semiSpaceReexecArgs(argv, program, options.execArgv ?? process.execArgv);
  if (args === null) return;
  try {
    options.execve(program.execPath, args, env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const line = `classify: serve could not re-exec with ${SEMI_SPACE_FLAG}: ${message}\n`;
    if (options.stderr !== undefined) options.stderr(line);
    else process.stderr.write(line);
  }
}

async function statusCommand(dataDir: string): Promise<CliResult> {
  const status = await fetchStatus(dataPaths(dataDir).socketPath);
  return { exitCode: 0, stdout: formatStatus(status), stderr: "" };
}

async function doctorCommand(dataDir: string): Promise<CliResult> {
  const { doctorExitCode, formatDoctor, runDoctor } = await import("./doctor.js");
  const checks = await runDoctor(dataDir);
  return { exitCode: doctorExitCode(checks), stdout: formatDoctor(checks), stderr: "" };
}

async function unlockCommand(dataDir: string, options: RunOptions): Promise<CliResult> {
  const passphrase = await readUnlockPassphrase(dataDir, options);
  if (passphrase.length < 8 || passphrase.length > 256) {
    return { exitCode: 1, stdout: "", stderr: "classify: a passphrase must be 8 to 256 characters\n" };
  }
  const { postUnlock } = await import("../secrets/socket.js");
  await postUnlock(dataPaths(dataDir).socketPath, passphrase);
  return { exitCode: 0, stdout: "unlocked\n", stderr: "" };
}

async function readUnlockPassphrase(dataDir: string, options: RunOptions): Promise<string> {
  const { passphraseFromText, promptPassphrase, readStdin } = await import("../secrets/passphrase.js");
  if (options.stdinText !== undefined) return passphraseFromText(options.stdinText);
  const creating = !(await fileExists(join(dataDir, SECRETS_FILENAME)));
  if (process.stdin.isTTY) {
    const first = await promptPassphrase("Passphrase: ");
    if (!creating) return first;
    const second = await promptPassphrase("Repeat passphrase: ");
    if (second !== first) throw new DaemonError("invalid-params", "the passphrases did not match");
    return first;
  }
  return passphraseFromText(await readStdin());
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function serviceInstallCommand(
  dataDir: string,
  home: string,
  env: NodeJS.ProcessEnv,
  options: RunOptions,
  update = false,
): Promise<CliResult & { readonly warnings: readonly string[] }> {
  const program = options.program ?? { execPath: process.execPath, scriptPath: process.argv[1] ?? "" };
  if (program.scriptPath.length === 0) {
    throw new DaemonError("internal", "cannot find the classify program path");
  }
  const { readJoin } = await import("../join/files.js");
  const { installService } = await import("../service/install.js");
  const { stableNodePath } = await import("../service/node-path.js");
  const joined = await readJoin(dataDir);
  const installed = await installService({
    platform: options.platform ?? process.platform,
    home,
    dataDir,
    execPath: await stableNodePath(program.execPath, env.PATH),
    scriptPath: program.scriptPath,
    env,
    ...(joined === null ? {} : { join: joined.primary }),
    ...(options.uid === undefined ? {} : { uid: options.uid }),
    ...(options.runCommand === undefined ? {} : { run: options.runCommand }),
    ...(update ? { update: true } : {}),
  });
  return { exitCode: 0, stdout: `${installed.summary}\n`, stderr: "", warnings: installed.warnings };
}

async function joinCommand(
  args: JoinArgs,
  dataDir: string,
  home: string,
  env: NodeJS.ProcessEnv,
  options: RunOptions,
): Promise<CliResult> {
  const { enterJoined } = await import("../join/enrol.js");
  assertDataDirAllowed(dataDir, home);
  const entered = await enterJoined({
    dataDir,
    join: args.primary,
    code: args.code,
    now: options.now ?? new Date().toISOString(),
    fetch: options.fetch ?? globalThis.fetch,
    env,
    ...(args.link === undefined ? {} : { link: args.link }),
  });
  const moved = entered.movedTo === null ? "" : `moved the previous data to ${entered.movedTo}\n`;
  return {
    exitCode: 0,
    stdout: `${moved}joined ${entered.record.primary} as device ${entered.record.device}\nnext: classify service install, and restart the service if it already runs\n`,
    stderr: "",
  };
}

async function serveCommand(
  parsed: ServeArgs,
  dataDir: string,
  home: string,
  options: RunOptions,
): Promise<CliResult> {
  const { startDaemon } = await import("../daemon/serve.js");
  const running = await startDaemon({
    dataDir,
    home,
    ...(parsed.host === undefined ? {} : { host: parsed.host }),
    ...(parsed.port === undefined ? {} : { port: parsed.port }),
    ...(parsed.join === undefined ? {} : { join: parsed.join }),
    ...(parsed.code === undefined ? {} : { code: parsed.code }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
    ...(options.exitProcess === true ? { exitProcess: true } : {}),
  });
  const deps = options.backgroundDeps === undefined ? null : await startDeps(dataDir, options, options.backgroundDeps);
  try {
    await untilAbort(options.signal);
  } finally {
    await running.close();
    await deps?.();
  }
  return { exitCode: 0, stdout: "", stderr: "" };
}

const CUA_RECHECK_MS = 30_000;

async function startDeps(
  dataDir: string,
  options: RunOptions,
  deps: NonNullable<RunOptions["backgroundDeps"]>,
): Promise<() => Promise<void>> {
  const { createLogger } = await import("../daemon/log.js");
  const { writeStderr } = await import("../daemon/listen.js");
  const logger = await createLogger(dataPaths(dataDir).logFile, options.stderr ?? writeStderr);
  const stop = new AbortController();
  const done = startBackgroundDeps({
    env: options.env ?? process.env,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    recheckMs: CUA_RECHECK_MS,
    ...deps,
    dataDir,
    signal: stop.signal,
    log: (level, event, fields) => {
      logger.write(level, event, fields);
    },
  });
  return async () => {
    stop.abort();
    await done.catch(() => undefined);
    await logger.close();
  };
}

function parseServe(argv: readonly string[]): ServeArgs {
  let port: number | undefined;
  let host: string | undefined;
  let join: string | undefined;
  let code: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--port" || token.startsWith("--port=")) {
      const read = readOption(argv, index, "--port");
      port = parsePort(read.value);
      index = read.index;
      continue;
    }
    if (token === "--host" || token.startsWith("--host=")) {
      const read = readOption(argv, index, "--host");
      host = read.value;
      index = read.index;
      continue;
    }
    if (token === "--join" || token.startsWith("--join=")) {
      const read = readOption(argv, index, "--join");
      join = read.value;
      index = read.index;
      continue;
    }
    if (token === "--code" || token.startsWith("--code=")) {
      const read = readOption(argv, index, "--code");
      code = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    throw new UsageError(`unexpected argument ${token}`);
  }
  if (code !== undefined && join === undefined) throw new UsageError("--code needs --join <primary>");
  const serve: { command: "serve"; port?: number; host?: string; join?: string; code?: string } = { command: "serve" };
  if (port !== undefined) serve.port = port;
  if (host !== undefined) serve.host = host;
  if (join !== undefined) serve.join = join;
  if (code !== undefined) serve.code = code;
  return serve;
}

function readOption(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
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

function parsePort(value: string): number {
  if (!/^[0-9]+$/.test(value)) throw new UsageError("port must be an integer from 1 to 65535");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new UsageError("port must be an integer from 1 to 65535");
  }
  return port;
}

function untilAbort(signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) {
    throw new DaemonError("internal", "classify serve needs a stop signal");
  }
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => {
      resolve();
    }, { once: true });
  });
}
