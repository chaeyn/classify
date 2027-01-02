import { randomUUID } from "node:crypto";
import {
  HANDOFF_SECONDS_DEFAULT,
  parse,
  PERMISSION_MODES,
  personName as personNameSchema,
  TASK_TIERS,
  VOICE_TTS_VOICES,
  type Bot,
  type ChainEntry,
  type CleanupPolicyPatch,
  type MemorySyncSettingsPatch,
  type PermissionMode,
  type Result,
  type Settings,
  type TaskTierName,
  type VaultStatus,
  type VoiceStatus,
} from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { readApiKey } from "./account.js";
import { callMethod } from "./client.js";
import type { RunOptions } from "./run.js";

export type SettingsArgs =
  | { readonly action: "get" }
  | {
      readonly action: "set";
      readonly ignored?: true;
      readonly effort?: string | null;
      readonly device?: string | null;
      readonly folder?: string | null;
      readonly resume?: boolean;
      readonly soulApply?: "auto" | "approve";
      readonly handoff?: "ask" | "auto";
      readonly handoffSeconds?: number;
      readonly historyTokens?: number;
      readonly personName?: string | null;
      readonly replySuggest?: boolean;
      readonly worktree?: boolean;
      readonly cleanup?: CleanupPolicyPatch;
      readonly memorySync?: MemorySyncSettingsPatch;
      readonly image?: ChainEntry | null;
      readonly resetReplyStyle?: true;
      readonly task?: {
        readonly tier: TaskTierName;
        readonly model?: { readonly account: string; readonly model: string } | null;
        readonly effort?: string | null;
        readonly followChat?: boolean;
        readonly chain?: readonly ChainEntry[] | null;
        readonly reset?: true;
      };
      readonly bot?: {
        readonly id: string;
        readonly chain?: readonly ChainEntry[];
        readonly effort?: string | null;
      };
      readonly voice?: {
        readonly speaker?: string;
        readonly externalUrl?: string | null;
        readonly apiKey?: string | null;
        readonly keyPrompt?: true;
        readonly install?: true;
        readonly installGpu?: true;
        readonly installDuplex?: true;
        readonly duplex?: {
          readonly acquire?: readonly string[] | null;
          readonly health?: readonly string[] | null;
          readonly release?: readonly string[] | null;
        };
      };
      readonly confirm?: "full-access";
      readonly vault?: {
        readonly path?: string;
        readonly initGit?: boolean;
        readonly bring?: boolean;
        readonly embeddingsUrl?: string | null;
        readonly embeddingsModel?: string;
      };
      readonly designerWeekly?: "on" | "off" | "run";
    };

export const SETTINGS_USAGE = `  settings get                         print account defaults and CLI-only settings
  settings set [--effort <level> | --no-effort]
               [--device <id> | --no-device] [--folder <path> | --no-folder]
               [--resume | --no-resume] [--soul-apply auto|approve]
               [--handoff ask|auto] [--handoff-seconds <5-300>]
               [--history-tokens <10000-2000000>]
               [--name <text> | --no-name] [--reply-suggest on|off] [--worktree on|off]
               [--task <tier> [--model <account> <model> | --no-model]
                 [--task-effort <level> | --no-task-effort]
                 [--chain <account> <model>]... [--no-chain]
                 [--follow-chat | --no-follow-chat] [--reset]]
               [--image <account> <model> | --no-image]
               [--bot <id> [--chain <account> <model>]... [--no-chain]
                 [--bot-effort <level> | --no-bot-effort]]
               [--reset-reply-style]
               [--cache-max-age-days <1-3650>] [--cache-max-mb <number>]
               [--logs-max-age-days <1-3650>] [--logs-max-mb <number>]
               [--episodic-retention never|<days>]
               [--memory-aside-sync on|off] [--memory-daily-consolidation on|off]
               [--voice-speaker seoyeon|minjun]
               [--voice-external <url> | --no-voice-external]
               [--voice-key | --no-voice-key] [--voice-install] [--voice-install-gpu] [--voice-install-duplex]
               [--voice-duplex-acquire <command> | --no-voice-duplex-acquire] [--voice-duplex-health <command> | --no-voice-duplex-health]
               [--voice-duplex-release <command> | --no-voice-duplex-release] [--confirm full-access]
               [--notes <folder> [--notes-init-git] [--notes-bring]]
               [--notes-embeddings <url|off> [--notes-embeddings-model <name>]]
               [--designer-weekly on|off|run]
`;

export function parseSettingsArgs(argv: readonly string[]): SettingsArgs {
  const [action, ...rest] = argv;
  if (action === "get") {
    if (rest.length > 0) throw new UsageError("settings get takes no arguments");
    return { action };
  }
  if (action !== "set") throw new UsageError("usage: classify settings get | set");
  return { action, ...parseSet(rest) };
}

type SettingsSnapshot = {
  readonly settings: Settings;
  readonly bots?: readonly Bot[];
  readonly voice?: VoiceStatus;
  readonly vault?: VaultStatus;
  readonly designerWeekly?: Result<"designer.weekly.get">;
};

export async function runSettings(args: SettingsArgs, socketPath: string, options: RunOptions = {}): Promise<string> {
  const env = options.env;
  if (args.action === "get") return formatSnapshot(await readSnapshot(socketPath, env));
  let settings: Settings | undefined;
  const update: Record<string, unknown> = {};
  if (args.effort !== undefined) update["effort"] = args.effort;
  if (args.device !== undefined) update["device"] = args.device;
  if (args.folder !== undefined) update["folder"] = args.folder;
  if (args.resume !== undefined) update["resume"] = args.resume;
  if (args.soulApply !== undefined) update["soulApply"] = args.soulApply;
  if (args.handoff !== undefined || args.handoffSeconds !== undefined) {
    update["handoff"] = {
      ...(args.handoff === undefined ? {} : { default: args.handoff }),
      ...(args.handoffSeconds === undefined ? {} : { afterSeconds: args.handoffSeconds }),
    };
  }
  if (args.historyTokens !== undefined) update["historyTokens"] = args.historyTokens;
  if (args.personName !== undefined) update["personName"] = args.personName;
  if (args.replySuggest !== undefined) update["replySuggest"] = args.replySuggest;
  if (args.worktree !== undefined) update["worktree"] = args.worktree;
  if (args.task !== undefined) {
    update["task"] = {
      tier: args.task.tier,
      ...(args.task.reset === true ? { reset: true } : {}),
      ...(args.task.model !== undefined ? { model: args.task.model } : {}),
      ...(args.task.effort !== undefined ? { effort: args.task.effort } : {}),
      ...(args.task.followChat === undefined ? {} : { followChat: args.task.followChat }),
      ...(args.task.chain === undefined ? {} : args.task.chain === null ? { chain: [] } : { chain: [...args.task.chain] }),
    };
  }
  if (args.image !== undefined) update["image"] = args.image;
  if (args.cleanup !== undefined) update["cleanup"] = args.cleanup;
  if (args.memorySync !== undefined) update["memorySync"] = args.memorySync;
  if (args.voice?.duplex !== undefined) {
    update["voiceDuplex"] = args.voice.duplex;
    update["confirm"] = "full-access";
  }
  if (Object.keys(update).length > 0) {
    settings = await callMethod(socketPath, "settings.update", { key: randomUUID(), ...update }, undefined, env);
  }
  if (args.resetReplyStyle === true) {
    await callMethod(socketPath, "conversation.suggestReply.reset", { key: randomUUID() }, undefined, env);
  }
  if (args.bot !== undefined) {
    const botParams: Record<string, unknown> = { id: args.bot.id, key: randomUUID() };
    if (args.bot.chain !== undefined) botParams["chain"] = [...args.bot.chain];
    if (args.bot.effort !== undefined) botParams["effort"] = args.bot.effort;
    await callMethod(socketPath, "bot.update", botParams as never, undefined, env);
  }
  if (args.designerWeekly !== undefined) {
    if (args.designerWeekly === "on" || args.designerWeekly === "off") {
      await callMethod(
        socketPath,
        "designer.weekly.set",
        { enabled: args.designerWeekly === "on", key: randomUUID() },
        undefined,
        env,
      );
    } else {
      const current = await callMethod(socketPath, "designer.weekly.get", {}, undefined, env);
      await callMethod(
        socketPath,
        "designer.weekly.set",
        { enabled: current.enabled, run: true, key: randomUUID() },
        undefined,
        env,
      );
    }
  }
  if (args.vault !== undefined) {
    if (args.vault.path !== undefined) {
      await callMethod(
        socketPath,
        "vault.use",
        {
          path: args.vault.path,
          key: randomUUID(),
          ...(args.vault.initGit === true ? { initGit: true } : {}),
          ...(args.vault.bring === true ? { bring: true } : {}),
        },
        undefined,
        env,
      );
    }
    if (args.vault.embeddingsUrl !== undefined) {
      await callMethod(
        socketPath,
        "vault.embeddings",
        {
          url: args.vault.embeddingsUrl,
          key: randomUUID(),
          ...(args.vault.embeddingsModel === undefined ? {} : { model: args.vault.embeddingsModel }),
        },
        undefined,
        env,
      );
    }
  }
  if (args.voice !== undefined) {
    if (args.voice.externalUrl !== undefined || args.voice.apiKey !== undefined) {
      const apiKey = args.voice.keyPrompt === true ? await readApiKey(options) : args.voice.apiKey;
      await callMethod(
        socketPath,
        "voice.external.set",
        {
          url: args.voice.externalUrl === undefined ? null : args.voice.externalUrl,
          ...(apiKey === undefined ? {} : { apiKey }),
        },
        undefined,
        env,
      );
    }
    if (args.voice.speaker !== undefined) {
      await callMethod(
        socketPath,
        "voice.tts.voice.set",
        { voice: args.voice.speaker as "seoyeon" | "minjun" },
        undefined,
        env,
      );
    }
    if (args.voice.install === true) await callMethod(socketPath, "voice.install", {}, undefined, env);
    if (args.voice.installGpu === true) await callMethod(socketPath, "voice.install", { target: "gpu-tts" }, undefined, env);
    if (args.voice.installDuplex === true) await callMethod(socketPath, "voice.install", { target: "duplex" }, undefined, env);
  }
  if (settings === undefined) settings = await callMethod(socketPath, "settings.get", {}, undefined, env);
  return formatSettings(settings);
}

async function readSnapshot(socketPath: string, env?: NodeJS.ProcessEnv): Promise<SettingsSnapshot> {
  const [settings, listed, voice, vault, designerWeekly] = await Promise.all([
    callMethod(socketPath, "settings.get", {}, undefined, env),
    callMethod(socketPath, "bot.list", {}, undefined, env).catch(() => null),
    callMethod(socketPath, "voice.status", {}, undefined, env).catch(() => null),
    callMethod(socketPath, "vault.status", {}, undefined, env).catch(() => null),
    callMethod(socketPath, "designer.weekly.get", {}, undefined, env).catch(() => null),
  ]);
  return {
    settings,
    ...(listed === null ? {} : { bots: listed.bots }),
    ...(voice === null ? {} : { voice }),
    ...(vault === null ? {} : { vault }),
    ...(designerWeekly === null ? {} : { designerWeekly }),
  };
}

function formatSnapshot(snapshot: SettingsSnapshot): string {
  const head = formatSettings(snapshot.settings);
  const bots = snapshot.bots === undefined ? "" : formatBots(snapshot.bots);
  const voice = snapshot.voice === undefined ? "" : `${formatVoice(snapshot.voice)}${formatVoiceDuplex(snapshot.voice)}`;
  const vault = snapshot.vault === undefined ? "" : formatVault(snapshot.vault);
  const designer = snapshot.designerWeekly === undefined ? "" : formatDesigner(snapshot.designerWeekly);
  return `${head}${bots}${voice}${vault}${designer}`;
}

function formatSettings(settings: Settings): string {
  const handoffSeconds = settings.handoff?.afterSeconds ?? HANDOFF_SECONDS_DEFAULT;
  const cleanup = settings.cleanup;
  const cleanupLine =
    cleanup === undefined
      ? ""
      : `cleanup: cache ${String(cleanup.cacheMaxAgeDays)}d/${formatBytes(cleanup.cacheMaxBytes)} logs ${String(cleanup.logsMaxAgeDays)}d/${formatBytes(cleanup.logsMaxBytes)} episodic-retention ${cleanup.episodicRetentionDays === null ? "never" : `${String(cleanup.episodicRetentionDays)}d`}\n`;
  const memorySync = settings.memorySync;
  const memorySyncLine =
    memorySync === undefined
      ? ""
      : `memory-sync: aside ${memorySync.asideSync ? "on" : "off"} daily-consolidation ${memorySync.dailyConsolidation ? "on" : "off"}\n`;
  const replyStyle =
    settings.replyStyle === null || settings.replyStyle === undefined
      ? "-"
      : `built ${settings.replyStyle.builtAt} from ${String(settings.replyStyle.fromCount)}`;
  const image = settings.tasks?.image;
  const duplex = settings.voiceDuplex;
  const hookLine = (argv: readonly string[] | null | undefined): string => (argv === undefined || argv === null ? "-" : argv.join(" "));
  const duplexLine =
    duplex === undefined
      ? ""
      : `voice-duplex-hooks: acquire ${hookLine(duplex.acquire)} health ${hookLine(duplex.health)} release ${hookLine(duplex.release)}\n`;
  const head = `permission: ${settings.permission}\neffort: ${settings.effort ?? "-"}\ndevice: ${settings.device ?? "-"}\nfolder: ${settings.folder ?? "-"}\nresume: ${settings.resume === false ? "off" : "on"}\nsoul-apply: ${settings.soulApply ?? "auto"}\nhandoff: ${settings.handoff?.default ?? "ask"}\nhandoff-seconds: ${String(handoffSeconds)}\nhistory-tokens: ${String(settings.historyTokens ?? 160_000)}\nname: ${settings.personName ?? "-"}\nreply suggestions: ${settings.replySuggest === false ? "off" : "on"}\nworktree: ${settings.worktree === true ? "on" : "off"}\nreply-style: ${replyStyle}\nimage: ${image === undefined || image === null ? "-" : formatEntry(image)}\n${cleanupLine}${memorySyncLine}${duplexLine}`;
  if (settings.tasks === undefined) return head;
  const lines = TASK_TIERS.map((tier) => {
    const row = settings.tasks?.[tier];
    if (row === undefined) return `  ${tier}: -`;
    const model =
      row.model === null
        ? "-"
        : row.model.account === undefined
          ? row.model.model
          : `${row.model.account}/${row.model.model}`;
    const fallbacks = row.chain.length === 0 ? "" : ` fallbacks ${row.chain.map(formatEntry).join(" -> ")}`;
    const follow = tier === "default" && row.followChat ? " follow-chat" : "";
    return `  ${tier}: ${model} ${row.source} effort ${row.effort ?? "-"}${fallbacks}${follow}`;
  });
  return `${head}tasks:\n${lines.join("\n")}\n`;
}

function formatEntry(entry: ChainEntry): string {
  return entry.account === undefined ? entry.model : `${entry.account}/${entry.model}`;
}

function formatBots(bots: readonly Bot[]): string {
  if (bots.length === 0) return "bots: -\n";
  const lines = bots.map((bot) => {
    const chain = bot.chain.length === 0 ? "-" : bot.chain.map(formatEntry).join(" -> ");
    return `  ${bot.id}: ${chain} effort ${bot.effort ?? "-"}`;
  });
  return `bots:\n${lines.join("\n")}\n`;
}

export function formatVoice(status: VoiceStatus): string {
  const speaker = status.ttsVoice ?? "-";
  const external = status.external === null || status.external === undefined
    ? "-"
    : `${status.external.url}${status.external.keySaved ? " (key saved)" : ""}`;
  const builtin = status.builtin?.phase ?? "-";
  const gpu =
    status.gpu === undefined
      ? "-"
      : status.gpu.available
        ? `available ${status.gpu.name ?? "-"} ${status.gpu.state.phase}`
        : `unavailable ${status.gpu.state.phase}`;
  return `voice: speaker ${speaker} external ${external} builtin ${builtin} gpu ${gpu}\n`;
}

function formatVoiceDuplex(status: VoiceStatus): string {
  if (status.duplex === undefined) return "";
  const phase = status.duplex.phase;
  const progress =
    status.duplex.done === undefined || status.duplex.total === undefined
      ? ""
      : ` ${String(status.duplex.done)}/${String(status.duplex.total)}`;
  const error = status.duplex.error === undefined ? "" : ` ${status.duplex.error}`;
  return `voice-duplex: install ${phase}${progress}${error}\n`;
}

function formatVault(status: VaultStatus): string {
  const embeddings = status.embeddings;
  const emb = embeddings === undefined ? "-" : `${embeddings.url}${embeddings.model === undefined ? "" : ` model ${embeddings.model}`}`;
  return `notes-vault: ${status.path} (${String(status.notes)} notes, git ${status.git ? "on" : "off"}, embeddings ${emb})\n`;
}

function formatDesigner(state: Result<"designer.weekly.get">): string {
  return `designer-weekly: ${state.enabled ? "on" : "off"}\n`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${String(Math.round((bytes / (1024 * 1024 * 1024)) * 100) / 100)} GB`;
  if (bytes >= 1024 * 1024) return `${String(Math.round((bytes / (1024 * 1024)) * 100) / 100)} MB`;
  if (bytes >= 1024) return `${String(Math.round((bytes / 1024) * 100) / 100)} KB`;
  return `${String(bytes)} B`;
}

type SetArgs = Omit<Extract<SettingsArgs, { action: "set" }>, "action">;

function parseSet(argv: readonly string[]): SetArgs {
  let permission: PermissionMode | undefined;
  let confirm: "full-access" | undefined;
  let effort: string | undefined;
  let clearEffort = false;
  let device: string | undefined;
  let clearDevice = false;
  let folder: string | undefined;
  let clearFolder = false;
  let task: TaskTierName | undefined;
  let modelAccount: string | undefined;
  let modelId: string | undefined;
  let clearModel = false;
  let taskEffort: string | undefined;
  let clearTaskEffort = false;
  let followChat: boolean | undefined;
  let taskChain: ChainEntry[] = [];
  let clearTaskChain = false;
  const chainEntries: ChainEntry[] = [];
  let clearChain = false;
  let botId: string | undefined;
  let botEffort: string | undefined;
  let clearBotEffort = false;
  let image: ChainEntry | undefined;
  let clearImage = false;
  let resume: boolean | undefined;
  let soulApply: "auto" | "approve" | undefined;
  let handoff: "ask" | "auto" | undefined;
  let handoffSeconds: number | undefined;
  let historyTokens: number | undefined;
  let personName: string | null | undefined;
  let replySuggest: boolean | undefined;
  let worktree: boolean | undefined;
  let resetReplyStyle = false;
  let reset = false;
  let cleanup: CleanupPolicyPatch = {};
  let memorySync: MemorySyncSettingsPatch = {};
  let voiceSpeaker: string | undefined;
  let voiceExternalUrl: string | null | undefined;
  let voiceApiKey: string | null | undefined;
  let voiceKeyPrompt = false;
  let voiceInstall = false;
  let voiceInstallGpu = false;
  let voiceInstallDuplex = false;
  let duplexAcquire: string[] | null | undefined;
  let duplexHealth: string[] | null | undefined;
  let duplexRelease: string[] | null | undefined;
  let vaultPath: string | undefined;
  let vaultInitGit = false;
  let vaultBring = false;
  let vaultEmbeddingsUrl: string | null | undefined;
  let vaultEmbeddingsModel: string | undefined;
  let designerWeekly: "on" | "off" | "run" | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--permission" || token.startsWith("--permission=")) {
      if (permission !== undefined) throw new UsageError("--permission was given twice");
      const read = readValue(argv, index, "--permission");
      permission = permissionOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--effort" || token.startsWith("--effort=")) {
      if (effort !== undefined) throw new UsageError("--effort was given twice");
      if (clearEffort) throw new UsageError("--effort and --no-effort cannot be combined");
      const read = readValue(argv, index, "--effort");
      effort = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-effort") {
      if (clearEffort) throw new UsageError("--no-effort was given twice");
      if (effort !== undefined) throw new UsageError("--effort and --no-effort cannot be combined");
      clearEffort = true;
      continue;
    }
    if (token === "--device" || token.startsWith("--device=")) {
      if (device !== undefined) throw new UsageError("--device was given twice");
      if (clearDevice) throw new UsageError("--device and --no-device cannot be combined");
      const read = readValue(argv, index, "--device");
      device = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-device") {
      if (clearDevice) throw new UsageError("--no-device was given twice");
      if (device !== undefined) throw new UsageError("--device and --no-device cannot be combined");
      clearDevice = true;
      continue;
    }
    if (token === "--folder" || token.startsWith("--folder=")) {
      if (folder !== undefined) throw new UsageError("--folder was given twice");
      if (clearFolder) throw new UsageError("--folder and --no-folder cannot be combined");
      const read = readValue(argv, index, "--folder");
      folder = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-folder") {
      if (clearFolder) throw new UsageError("--no-folder was given twice");
      if (folder !== undefined) throw new UsageError("--folder and --no-folder cannot be combined");
      clearFolder = true;
      continue;
    }
    if (token === "--task" || token.startsWith("--task=")) {
      if (task !== undefined) throw new UsageError("--task was given twice");
      const read = readValue(argv, index, "--task");
      task = tierOf(read.value);
      index = read.index;
      continue;
    }
    if (token === "--model") {
      const pair = readPair(argv, index, "--model");
      if (modelAccount !== undefined) throw new UsageError("--model was given twice");
      if (clearModel) throw new UsageError("--model and --no-model cannot be combined");
      modelAccount = pair.account;
      modelId = pair.model;
      index = pair.index;
      continue;
    }
    if (token === "--no-model") {
      if (clearModel) throw new UsageError("--no-model was given twice");
      if (modelAccount !== undefined) throw new UsageError("--model and --no-model cannot be combined");
      clearModel = true;
      continue;
    }
    if (token === "--task-effort" || token.startsWith("--task-effort=")) {
      if (taskEffort !== undefined) throw new UsageError("--task-effort was given twice");
      if (clearTaskEffort) throw new UsageError("--task-effort and --no-task-effort cannot be combined");
      const read = readValue(argv, index, "--task-effort");
      taskEffort = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-task-effort") {
      if (clearTaskEffort) throw new UsageError("--no-task-effort was given twice");
      if (taskEffort !== undefined) throw new UsageError("--task-effort and --no-task-effort cannot be combined");
      clearTaskEffort = true;
      continue;
    }
    if (token === "--chain") {
      const pair = readPair(argv, index, "--chain");
      chainEntries.push({ account: pair.account, model: pair.model });
      index = pair.index;
      continue;
    }
    if (token === "--no-chain") {
      if (clearChain) throw new UsageError("--no-chain was given twice");
      if (chainEntries.length > 0) throw new UsageError("--chain and --no-chain cannot be combined");
      clearChain = true;
      continue;
    }
    if (token === "--bot" || token.startsWith("--bot=")) {
      if (botId !== undefined) throw new UsageError("--bot was given twice");
      const read = readValue(argv, index, "--bot");
      botId = read.value;
      index = read.index;
      continue;
    }
    if (token === "--bot-effort" || token.startsWith("--bot-effort=")) {
      if (botEffort !== undefined) throw new UsageError("--bot-effort was given twice");
      if (clearBotEffort) throw new UsageError("--bot-effort and --no-bot-effort cannot be combined");
      const read = readValue(argv, index, "--bot-effort");
      botEffort = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-bot-effort") {
      if (clearBotEffort) throw new UsageError("--no-bot-effort was given twice");
      if (botEffort !== undefined) throw new UsageError("--bot-effort and --no-bot-effort cannot be combined");
      clearBotEffort = true;
      continue;
    }
    if (token === "--follow-chat") {
      if (followChat !== undefined) throw new UsageError("--follow-chat was given twice");
      followChat = true;
      continue;
    }
    if (token === "--no-follow-chat") {
      if (followChat !== undefined) throw new UsageError("--follow-chat and --no-follow-chat cannot be combined");
      followChat = false;
      continue;
    }
    if (token === "--image") {
      if (image !== undefined) throw new UsageError("--image was given twice");
      if (clearImage) throw new UsageError("--image and --no-image cannot be combined");
      const pair = readPair(argv, index, "--image");
      image = { account: pair.account, model: pair.model };
      index = pair.index;
      continue;
    }
    if (token === "--no-image") {
      if (clearImage) throw new UsageError("--no-image was given twice");
      if (image !== undefined) throw new UsageError("--image and --no-image cannot be combined");
      clearImage = true;
      continue;
    }
    if (token === "--resume" || token === "--no-resume") {
      if (resume !== undefined) throw new UsageError("--resume was given twice");
      resume = token === "--resume";
      continue;
    }
    if (token === "--soul-apply" || token.startsWith("--soul-apply=")) {
      if (soulApply !== undefined) throw new UsageError("--soul-apply was given twice");
      const read = readValue(argv, index, "--soul-apply");
      if (read.value !== "auto" && read.value !== "approve") throw new UsageError("usage: classify settings set --soul-apply auto|approve");
      soulApply = read.value;
      index = read.index;
      continue;
    }
    if (token === "--handoff" || token.startsWith("--handoff=")) {
      if (handoff !== undefined) throw new UsageError("--handoff was given twice");
      const read = readValue(argv, index, "--handoff");
      if (read.value !== "ask" && read.value !== "auto") throw new UsageError("usage: classify settings set --handoff ask|auto");
      handoff = read.value;
      index = read.index;
      continue;
    }
    if (token === "--handoff-seconds" || token.startsWith("--handoff-seconds=")) {
      if (handoffSeconds !== undefined) throw new UsageError("--handoff-seconds was given twice");
      const read = readValue(argv, index, "--handoff-seconds");
      const seconds = Number(read.value);
      if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300) {
        throw new UsageError("usage: classify settings set --handoff-seconds 5-300");
      }
      handoffSeconds = seconds;
      index = read.index;
      continue;
    }
    if (token === "--history-tokens" || token.startsWith("--history-tokens=")) {
      if (historyTokens !== undefined) throw new UsageError("--history-tokens was given twice");
      const read = readValue(argv, index, "--history-tokens");
      const tokens = Number(read.value);
      if (!Number.isInteger(tokens) || tokens < 10_000 || tokens > 2_000_000) {
        throw new UsageError("usage: classify settings set --history-tokens 10000-2000000");
      }
      historyTokens = tokens;
      index = read.index;
      continue;
    }
    if (token === "--name" || token.startsWith("--name=")) {
      if (personName !== undefined) throw new UsageError("--name was given twice");
      const read = readValue(argv, index, "--name");
      if (!parse(personNameSchema, read.value).ok) throw new UsageError("usage: classify settings set --name <1-40 characters on one line>");
      personName = read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-name") {
      if (personName !== undefined) throw new UsageError("--name and --no-name cannot be combined");
      personName = null;
      continue;
    }
    if (token === "--reply-suggest" || token.startsWith("--reply-suggest=")) {
      if (replySuggest !== undefined) throw new UsageError("--reply-suggest was given twice");
      const read = readValue(argv, index, "--reply-suggest");
      if (read.value !== "on" && read.value !== "off") throw new UsageError("usage: classify settings set --reply-suggest on|off");
      replySuggest = read.value === "on";
      index = read.index;
      continue;
    }
    if (token === "--worktree" || token.startsWith("--worktree=")) {
      if (worktree !== undefined) throw new UsageError("--worktree was given twice");
      const read = readValue(argv, index, "--worktree");
      if (read.value !== "on" && read.value !== "off") throw new UsageError("usage: classify settings set --worktree on|off");
      worktree = read.value === "on";
      index = read.index;
      continue;
    }
    if (token === "--reset-reply-style") {
      if (resetReplyStyle) throw new UsageError("--reset-reply-style was given twice");
      resetReplyStyle = true;
      continue;
    }
    if (token === "--cache-max-age-days" || token.startsWith("--cache-max-age-days=")) {
      const read = readInteger(argv, index, "--cache-max-age-days", 1, 3650);
      cleanup = { ...cleanup, cacheMaxAgeDays: read.value };
      index = read.index;
      continue;
    }
    if (token === "--cache-max-mb" || token.startsWith("--cache-max-mb=")) {
      const read = readMegabytes(argv, index, "--cache-max-mb");
      cleanup = { ...cleanup, cacheMaxBytes: read.value };
      index = read.index;
      continue;
    }
    if (token === "--logs-max-age-days" || token.startsWith("--logs-max-age-days=")) {
      const read = readInteger(argv, index, "--logs-max-age-days", 1, 3650);
      cleanup = { ...cleanup, logsMaxAgeDays: read.value };
      index = read.index;
      continue;
    }
    if (token === "--logs-max-mb" || token.startsWith("--logs-max-mb=")) {
      const read = readMegabytes(argv, index, "--logs-max-mb");
      cleanup = { ...cleanup, logsMaxBytes: read.value };
      index = read.index;
      continue;
    }
    if (token === "--episodic-retention" || token.startsWith("--episodic-retention=")) {
      const read = readValue(argv, index, "--episodic-retention");
      if (read.value === "never" || read.value === "none") cleanup = { ...cleanup, episodicRetentionDays: null };
      else {
        const days = Number(read.value);
        if (!Number.isInteger(days) || days < 1 || days > 3650) {
          throw new UsageError("usage: classify settings set --episodic-retention never|<1-3650 days>");
        }
        cleanup = { ...cleanup, episodicRetentionDays: days };
      }
      index = read.index;
      continue;
    }
    if (token === "--memory-aside-sync" || token.startsWith("--memory-aside-sync=")) {
      if (memorySync.asideSync !== undefined) throw new UsageError("--memory-aside-sync was given twice");
      const read = readValue(argv, index, "--memory-aside-sync");
      if (read.value !== "on" && read.value !== "off") {
        throw new UsageError("usage: classify settings set --memory-aside-sync on|off");
      }
      memorySync = { ...memorySync, asideSync: read.value === "on" };
      index = read.index;
      continue;
    }
    if (token === "--memory-daily-consolidation" || token.startsWith("--memory-daily-consolidation=")) {
      if (memorySync.dailyConsolidation !== undefined) throw new UsageError("--memory-daily-consolidation was given twice");
      const read = readValue(argv, index, "--memory-daily-consolidation");
      if (read.value !== "on" && read.value !== "off") {
        throw new UsageError("usage: classify settings set --memory-daily-consolidation on|off");
      }
      memorySync = { ...memorySync, dailyConsolidation: read.value === "on" };
      index = read.index;
      continue;
    }
    if (token === "--voice-speaker" || token.startsWith("--voice-speaker=")) {
      if (voiceSpeaker !== undefined) throw new UsageError("--voice-speaker was given twice");
      const read = readValue(argv, index, "--voice-speaker");
      if (!(VOICE_TTS_VOICES as readonly string[]).includes(read.value)) {
        throw new UsageError(`--voice-speaker must be one of ${VOICE_TTS_VOICES.join(", ")}`);
      }
      voiceSpeaker = read.value;
      index = read.index;
      continue;
    }
    if (token === "--voice-external" || token.startsWith("--voice-external=")) {
      if (voiceExternalUrl !== undefined) throw new UsageError("--voice-external was given twice");
      const read = readValue(argv, index, "--voice-external");
      voiceExternalUrl = read.value === "off" ? null : read.value;
      index = read.index;
      continue;
    }
    if (token === "--no-voice-external") {
      if (voiceExternalUrl !== undefined) throw new UsageError("--voice-external was given twice");
      voiceExternalUrl = null;
      continue;
    }
    if (token === "--voice-key") {
      if (voiceKeyPrompt || voiceApiKey !== undefined) throw new UsageError("--voice-key was given twice");
      voiceKeyPrompt = true;
      continue;
    }
    if (token === "--no-voice-key") {
      if (voiceKeyPrompt || voiceApiKey !== undefined) throw new UsageError("--voice-key and --no-voice-key cannot be combined");
      voiceApiKey = null;
      continue;
    }
    if (token === "--voice-install") {
      if (voiceInstall) throw new UsageError("--voice-install was given twice");
      voiceInstall = true;
      continue;
    }
    if (token === "--voice-install-gpu") {
      if (voiceInstallGpu) throw new UsageError("--voice-install-gpu was given twice");
      voiceInstallGpu = true;
      continue;
    }
    if (token === "--voice-install-duplex") {
      if (voiceInstallDuplex) throw new UsageError("--voice-install-duplex was given twice");
      voiceInstallDuplex = true;
      continue;
    }
    const duplexHook = /^--(no-)?voice-duplex-(acquire|health|release)(?:=(.*))?$/.exec(token);
    if (duplexHook !== null) {
      const clearing = duplexHook[1] === "no-";
      const kind = duplexHook[2] as "acquire" | "health" | "release";
      const current = kind === "acquire" ? duplexAcquire : kind === "health" ? duplexHealth : duplexRelease;
      if (current !== undefined) throw new UsageError(`--voice-duplex-${kind} was given twice`);
      if (clearing) {
        if (kind === "acquire") duplexAcquire = null;
        else if (kind === "health") duplexHealth = null;
        else duplexRelease = null;
        continue;
      }
      const parts: string[] = [];
      const inline = duplexHook[3];
      if (inline !== undefined) {
        if (inline.length === 0) throw new UsageError(`--voice-duplex-${kind} needs a command`);
        parts.push(inline);
      } else {
        const first = argv[index + 1];
        if (first === undefined || first.startsWith("--")) throw new UsageError(`--voice-duplex-${kind} needs a command and arguments`);
        parts.push(first);
        index += 1;
      }
      while (index + 1 < argv.length) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith("--")) break;
        parts.push(next);
        index += 1;
      }
      if (parts.length > 64) throw new UsageError(`--voice-duplex-${kind} takes at most 64 arguments`);
      for (const part of parts) {
        if (part.length === 0 || part.length > 1024) throw new UsageError(`--voice-duplex-${kind} arguments must be 1 to 1024 characters`);
      }
      if (kind === "acquire") duplexAcquire = parts;
      else if (kind === "health") duplexHealth = parts;
      else duplexRelease = parts;
      continue;
    }
    if (token === "--notes" || token.startsWith("--notes=")) {
      if (vaultPath !== undefined) throw new UsageError("--notes was given twice");
      const read = readValue(argv, index, "--notes");
      vaultPath = read.value;
      index = read.index;
      continue;
    }
    if (token === "--notes-init-git") {
      vaultInitGit = true;
      continue;
    }
    if (token === "--notes-bring") {
      vaultBring = true;
      continue;
    }
    if (token === "--notes-embeddings" || token.startsWith("--notes-embeddings=")) {
      if (vaultEmbeddingsUrl !== undefined) throw new UsageError("--notes-embeddings was given twice");
      const read = readValue(argv, index, "--notes-embeddings");
      vaultEmbeddingsUrl = read.value === "off" ? null : read.value;
      index = read.index;
      continue;
    }
    if (token === "--notes-embeddings-model" || token.startsWith("--notes-embeddings-model=")) {
      if (vaultEmbeddingsModel !== undefined) throw new UsageError("--notes-embeddings-model was given twice");
      const read = readValue(argv, index, "--notes-embeddings-model");
      vaultEmbeddingsModel = read.value;
      index = read.index;
      continue;
    }
    if (token === "--designer-weekly" || token.startsWith("--designer-weekly=")) {
      if (designerWeekly !== undefined) throw new UsageError("--designer-weekly was given twice");
      const read = readValue(argv, index, "--designer-weekly");
      if (read.value !== "on" && read.value !== "off" && read.value !== "run") {
        throw new UsageError("usage: classify settings set --designer-weekly on|off|run");
      }
      designerWeekly = read.value;
      index = read.index;
      continue;
    }
    if (token === "--reset") {
      if (reset) throw new UsageError("--reset was given twice");
      reset = true;
      continue;
    }
    if (token === "--confirm" || token.startsWith("--confirm=")) {
      if (confirm !== undefined) throw new UsageError("--confirm was given twice");
      const read = readValue(argv, index, "--confirm");
      if (read.value !== "full-access") throw new UsageError("usage: classify settings set --confirm full-access");
      confirm = "full-access";
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  const taskFields = task !== undefined || modelAccount !== undefined || clearModel || taskEffort !== undefined || clearTaskEffort || followChat !== undefined || reset;
  const chainFields = chainEntries.length > 0 || clearChain;
  if (chainFields && task === undefined && botId === undefined) throw new UsageError("--chain needs --task <tier> or --bot <id>");
  if (task !== undefined && botId !== undefined) throw new UsageError("--task and --bot cannot be combined");
  if (taskFields && task === undefined) throw new UsageError("--task <tier> is required");
  if (botId === undefined && (botEffort !== undefined || clearBotEffort)) throw new UsageError("--bot <id> is required");
  if (botId !== undefined && taskFields) throw new UsageError("--task and --bot cannot be combined");
  if (botId === undefined && chainFields && task === undefined) throw new UsageError("--bot <id> is required");
  if (task !== undefined) {
    if (chainFields) {
      if (clearChain && chainEntries.length > 0) throw new UsageError("--chain and --no-chain cannot be combined");
      if (clearChain) clearTaskChain = true;
      else taskChain = chainEntries;
    }
  }
  if ((voiceExternalUrl === null && voiceKeyPrompt) || ((voiceKeyPrompt || voiceApiKey !== undefined) && voiceExternalUrl === undefined)) {
    throw new UsageError("--voice-key needs --voice-external <url>");
  }
  if (vaultEmbeddingsModel !== undefined && vaultEmbeddingsUrl === undefined) throw new UsageError("--notes-embeddings-model needs --notes-embeddings");
  if ((vaultInitGit || vaultBring) && vaultPath === undefined) throw new UsageError("--notes-init-git and --notes-bring need --notes <folder>");
  const duplexFields = duplexAcquire !== undefined || duplexHealth !== undefined || duplexRelease !== undefined;
  if (duplexFields && confirm === undefined) {
    throw new UsageError("--voice-duplex hooks need --confirm full-access");
  }
  const ignored = (permission !== undefined || confirm !== undefined) && !duplexFields;
  const hasSetting =
    effort !== undefined || clearEffort || device !== undefined || clearDevice || folder !== undefined || clearFolder ||
    resume !== undefined || soulApply !== undefined || handoff !== undefined || handoffSeconds !== undefined ||
    historyTokens !== undefined || personName !== undefined || replySuggest !== undefined || worktree !== undefined ||
    taskFields || botId !== undefined || botEffort !== undefined || clearBotEffort || chainEntries.length > 0 || clearChain ||
    image !== undefined || clearImage || resetReplyStyle || Object.keys(cleanup).length > 0 || Object.keys(memorySync).length > 0 ||
    voiceSpeaker !== undefined || voiceExternalUrl !== undefined || voiceApiKey !== undefined || voiceKeyPrompt || voiceInstall || voiceInstallGpu || voiceInstallDuplex ||
    duplexFields ||
    vaultPath !== undefined || vaultEmbeddingsUrl !== undefined || designerWeekly !== undefined;
  if (!ignored && !hasSetting) {
    throw new UsageError("usage: classify settings set needs a setting");
  }
  return {
    ...(ignored ? { ignored: true as const } : {}),
    ...(confirm === undefined ? {} : { confirm }),
    ...(effort !== undefined ? { effort } : clearEffort ? { effort: null } : {}),
    ...(device !== undefined ? { device } : clearDevice ? { device: null } : {}),
    ...(folder !== undefined ? { folder } : clearFolder ? { folder: null } : {}),
    ...(resume === undefined ? {} : { resume }),
    ...(soulApply === undefined ? {} : { soulApply }),
    ...(handoff === undefined ? {} : { handoff }),
    ...(handoffSeconds === undefined ? {} : { handoffSeconds }),
    ...(historyTokens === undefined ? {} : { historyTokens }),
    ...(personName === undefined ? {} : { personName }),
    ...(replySuggest === undefined ? {} : { replySuggest }),
    ...(worktree === undefined ? {} : { worktree }),
    ...(Object.keys(cleanup).length === 0 ? {} : { cleanup }),
    ...(Object.keys(memorySync).length === 0 ? {} : { memorySync }),
    ...(image !== undefined ? { image } : clearImage ? { image: null } : {}),
    ...(resetReplyStyle ? { resetReplyStyle: true as const } : {}),
    ...(task === undefined
      ? {}
      : {
          task: {
            tier: task,
            ...(reset ? { reset: true as const } : {}),
            ...(modelAccount !== undefined && modelId !== undefined ? { model: { account: modelAccount, model: modelId } } : {}),
            ...(clearModel ? { model: null } : {}),
            ...(taskEffort !== undefined ? { effort: taskEffort } : clearTaskEffort ? { effort: null } : {}),
            ...(followChat === undefined ? {} : { followChat }),
            ...(clearTaskChain ? { chain: null } : taskChain.length > 0 ? { chain: taskChain } : {}),
          },
        }),
    ...(botId === undefined
      ? {}
      : {
          bot: {
            id: botId,
            ...(clearChain ? { chain: [] } : chainEntries.length > 0 ? { chain: chainEntries } : {}),
            ...(botEffort !== undefined ? { effort: botEffort } : clearBotEffort ? { effort: null } : {}),
          },
        }),
    ...(voiceSpeaker === undefined && voiceExternalUrl === undefined && voiceApiKey === undefined && !voiceKeyPrompt && !voiceInstall && !voiceInstallGpu && !voiceInstallDuplex && !duplexFields
      ? {}
      : {
          voice: {
            ...(voiceSpeaker === undefined ? {} : { speaker: voiceSpeaker }),
            ...(voiceExternalUrl === undefined ? {} : { externalUrl: voiceExternalUrl }),
            ...(voiceApiKey === undefined ? {} : { apiKey: voiceApiKey }),
            ...(voiceKeyPrompt ? { keyPrompt: true as const } : {}),
            ...(voiceInstall ? { install: true as const } : {}),
            ...(voiceInstallGpu ? { installGpu: true as const } : {}),
            ...(voiceInstallDuplex ? { installDuplex: true as const } : {}),
            ...(duplexFields
              ? {
                  duplex: {
                    ...(duplexAcquire === undefined ? {} : { acquire: duplexAcquire }),
                    ...(duplexHealth === undefined ? {} : { health: duplexHealth }),
                    ...(duplexRelease === undefined ? {} : { release: duplexRelease }),
                  },
                }
              : {}),
          },
        }),
    ...(vaultPath === undefined && vaultEmbeddingsUrl === undefined
      ? {}
      : {
          vault: {
            ...(vaultPath === undefined ? {} : { path: vaultPath }),
            ...(vaultInitGit ? { initGit: true } : {}),
            ...(vaultBring ? { bring: true } : {}),
            ...(vaultEmbeddingsUrl === undefined ? {} : { embeddingsUrl: vaultEmbeddingsUrl }),
            ...(vaultEmbeddingsModel === undefined ? {} : { embeddingsModel: vaultEmbeddingsModel }),
          },
        }),
    ...(designerWeekly === undefined ? {} : { designerWeekly }),
  };
}

function tierOf(value: string): TaskTierName {
  if ((TASK_TIERS as readonly string[]).includes(value)) return value as TaskTierName;
  throw new UsageError(`--task must be one of ${TASK_TIERS.join(", ")}`);
}

function permissionOf(value: string): PermissionMode {
  if ((PERMISSION_MODES as readonly string[]).includes(value)) return value as PermissionMode;
  throw new UsageError(`permission must be one of ${PERMISSION_MODES.join(", ")}`);
}

function readPair(argv: readonly string[], index: number, flag: string): { readonly account: string; readonly model: string; readonly index: number } {
  const account = argv[index + 1];
  const model = argv[index + 2];
  if (
    account === undefined ||
    model === undefined ||
    account.length === 0 ||
    model.length === 0 ||
    account.startsWith("-") ||
    model.startsWith("-")
  ) {
    throw new UsageError(`usage: ${flag} <account> <model>`);
  }
  return { account, model, index: index + 2 };
}

function readInteger(
  argv: readonly string[],
  index: number,
  flag: string,
  min: number,
  max: number,
): { readonly value: number; readonly index: number } {
  const read = readValue(argv, index, flag);
  const value = Number(read.value);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(`usage: ${flag} ${String(min)}-${String(max)}`);
  }
  return { value, index: read.index };
}

function readMegabytes(
  argv: readonly string[],
  index: number,
  flag: string,
): { readonly value: number; readonly index: number } {
  const read = readValue(argv, index, flag);
  const value = Number(read.value);
  if (!Number.isFinite(value) || value < 0) throw new UsageError(`usage: ${flag} <megabytes>`);
  return { value: Math.round(value * 1024 * 1024), index: read.index };
}

function readValue(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`usage: ${flag} <value>`);
  if (token.startsWith(`${flag}=`)) {
    const value = token.slice(flag.length + 1);
    if (value.length === 0) throw new UsageError(`usage: ${flag} <value>`);
    return { value, index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("-")) throw new UsageError(`usage: ${flag} <value>`);
  return { value, index: index + 1 };
}
