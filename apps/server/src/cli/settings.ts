import { randomUUID } from "node:crypto";
import { parse, PERMISSION_MODES, personName as personNameSchema, TASK_TIERS, type PermissionMode, type Settings, type TaskTierName } from "@chaeyn/maru-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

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
      readonly task?: {
        readonly tier: TaskTierName;
        readonly model?: { readonly account: string; readonly model: string } | null;
        readonly effort?: string | null;
        readonly followChat?: boolean;
        readonly reset?: boolean;
      };
    };

export const SETTINGS_USAGE = `  settings get                         print account defaults
  settings set [--effort <level> | --no-effort]
               [--device <id> | --no-device] [--folder <path> | --no-folder]
               [--resume | --no-resume] [--soul-apply auto|approve]
               [--handoff ask|auto] [--handoff-seconds <5-300>]
               [--history-tokens <10000-2000000>]
               [--name <text> | --no-name] [--reply-suggest on|off]
               [--task <tier> [--model <account> <model> | --no-model]
                 [--task-effort <level> | --no-task-effort]
                 [--follow-chat | --no-follow-chat] [--reset]]
`;

export function parseSettingsArgs(argv: readonly string[]): SettingsArgs {
  const [action, ...rest] = argv;
  if (action === "get") {
    if (rest.length > 0) throw new UsageError("settings get takes no arguments");
    return { action };
  }
  if (action !== "set") throw new UsageError("usage: maru settings get | set");
  return { action, ...parseSet(rest) };
}

export async function runSettings(args: SettingsArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "get") return formatSettings(await callMethod(socketPath, "settings.get", {}, undefined, env));
  const settings = await callMethod(
    socketPath,
    "settings.update",
    {
      key: randomUUID(),
      ...(args.effort === undefined ? {} : { effort: args.effort }),
      ...(args.device === undefined ? {} : { device: args.device }),
      ...(args.folder === undefined ? {} : { folder: args.folder }),
      ...(args.resume === undefined ? {} : { resume: args.resume }),
      ...(args.soulApply === undefined ? {} : { soulApply: args.soulApply }),
      ...(args.handoff === undefined && args.handoffSeconds === undefined
        ? {}
        : {
            handoff: {
              ...(args.handoff === undefined ? {} : { default: args.handoff }),
              ...(args.handoffSeconds === undefined ? {} : { afterSeconds: args.handoffSeconds }),
            },
          }),
      ...(args.historyTokens === undefined ? {} : { historyTokens: args.historyTokens }),
      ...(args.personName === undefined ? {} : { personName: args.personName }),
      ...(args.replySuggest === undefined ? {} : { replySuggest: args.replySuggest }),
      ...(args.task === undefined ? {} : { task: args.task }),
    },
    undefined,
    env,
  );
  return formatSettings(settings);
}

function formatSettings(settings: Settings): string {
  const head = `permission: ${settings.permission}\neffort: ${settings.effort ?? "-"}\ndevice: ${settings.device ?? "-"}\nfolder: ${settings.folder ?? "-"}\nresume: ${settings.resume === false ? "off" : "on"}\nsoul-apply: ${settings.soulApply ?? "auto"}\nhandoff: ${settings.handoff?.default ?? "ask"}\nhandoff-seconds: ${String(settings.handoff?.afterSeconds ?? 30)}\nhistory-tokens: ${String(settings.historyTokens ?? 160_000)}\nname: ${settings.personName ?? "-"}\nreply suggestions: ${settings.replySuggest === false ? "off" : "on"}\n`;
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
    return `  ${tier}: ${model} ${row.source} effort ${row.effort ?? "-"}`;
  });
  return `${head}tasks:\n${lines.join("\n")}\n`;
}

function parseSet(argv: readonly string[]): Omit<Extract<SettingsArgs, { action: "set" }>, "action"> {
  let permission: PermissionMode | undefined;
  let effort: string | undefined;
  let clearEffort = false;
  let device: string | undefined;
  let clearDevice = false;
  let folder: string | undefined;
  let clearFolder = false;
  let confirm: "full-access" | undefined;
  let task: TaskTierName | undefined;
  let modelAccount: string | undefined;
  let modelId: string | undefined;
  let clearModel = false;
  let taskEffort: string | undefined;
  let clearTaskEffort = false;
  let followChat: boolean | undefined;
  let resume: boolean | undefined;
  let soulApply: "auto" | "approve" | undefined;
  let handoff: "ask" | "auto" | undefined;
  let handoffSeconds: number | undefined;
  let historyTokens: number | undefined;
  let personName: string | null | undefined;
  let replySuggest: boolean | undefined;
  let reset = false;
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
        throw new UsageError("usage: --model <account> <model>");
      }
      if (modelAccount !== undefined) throw new UsageError("--model was given twice");
      if (clearModel) throw new UsageError("--model and --no-model cannot be combined");
      modelAccount = account;
      modelId = model;
      index += 2;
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
    if (token === "--resume" || token === "--no-resume") {
      if (resume !== undefined) throw new UsageError("--resume was given twice");
      resume = token === "--resume";
      continue;
    }
    if (token === "--soul-apply" || token.startsWith("--soul-apply=")) {
      if (soulApply !== undefined) throw new UsageError("--soul-apply was given twice");
      const read = readValue(argv, index, "--soul-apply");
      if (read.value !== "auto" && read.value !== "approve") throw new UsageError("usage: maru settings set --soul-apply auto|approve");
      soulApply = read.value;
      index = read.index;
      continue;
    }
    if (token === "--handoff" || token.startsWith("--handoff=")) {
      if (handoff !== undefined) throw new UsageError("--handoff was given twice");
      const read = readValue(argv, index, "--handoff");
      if (read.value !== "ask" && read.value !== "auto") throw new UsageError("usage: maru settings set --handoff ask|auto");
      handoff = read.value;
      index = read.index;
      continue;
    }
    if (token === "--handoff-seconds" || token.startsWith("--handoff-seconds=")) {
      if (handoffSeconds !== undefined) throw new UsageError("--handoff-seconds was given twice");
      const read = readValue(argv, index, "--handoff-seconds");
      const seconds = Number(read.value);
      if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300) {
        throw new UsageError("usage: maru settings set --handoff-seconds 5-300");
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
        throw new UsageError("usage: maru settings set --history-tokens 10000-2000000");
      }
      historyTokens = tokens;
      index = read.index;
      continue;
    }
    if (token === "--name" || token.startsWith("--name=")) {
      if (personName !== undefined) throw new UsageError("--name was given twice");
      const read = readValue(argv, index, "--name");
      if (!parse(personNameSchema, read.value).ok) throw new UsageError("usage: maru settings set --name <1-40 characters on one line>");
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
      if (read.value !== "on" && read.value !== "off") throw new UsageError("usage: maru settings set --reply-suggest on|off");
      replySuggest = read.value === "on";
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
      if (read.value !== "full-access") throw new UsageError("usage: maru settings set --confirm full-access");
      confirm = "full-access";
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  const taskFields = task !== undefined || modelAccount !== undefined || clearModel || taskEffort !== undefined || clearTaskEffort || followChat !== undefined || reset;
  if (taskFields && task === undefined) throw new UsageError("--task <tier> is required");
  const ignored = permission !== undefined || confirm !== undefined;
  if (!ignored && effort === undefined && !clearEffort && device === undefined && !clearDevice && folder === undefined && !clearFolder && resume === undefined && soulApply === undefined && handoff === undefined && handoffSeconds === undefined && historyTokens === undefined && personName === undefined && replySuggest === undefined && !taskFields) {
    throw new UsageError("usage: maru settings set needs a setting");
  }
  return {
    ...(ignored ? { ignored: true as const } : {}),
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
    ...(task === undefined
      ? {}
      : {
          task: {
            tier: task,
            ...(reset ? { reset: true } : {}),
            ...(modelAccount !== undefined && modelId !== undefined ? { model: { account: modelAccount, model: modelId } } : {}),
            ...(clearModel ? { model: null } : {}),
            ...(taskEffort !== undefined ? { effort: taskEffort } : clearTaskEffort ? { effort: null } : {}),
            ...(followChat === undefined ? {} : { followChat }),
          },
        }),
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
