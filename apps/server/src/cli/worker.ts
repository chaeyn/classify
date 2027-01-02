import { randomUUID } from "node:crypto";
import {
  ADAPTER_NAMES,
  METHODS,
  parse,
  FeatureMissingError,
  type Params,
  type Result,
  type Worker,
  type WorkerAdapter,
  type WorkerDefault,
  type WorkerLinks,
} from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { deviceIdFor } from "./device-ref.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

const KINDS = ["terminal", "local-agent", "cloud-agent", "ci", "pr", "command", "other"] as const;
const STATUSES = ["queued", "running", "waiting", "blocked", "done", "failed", "cancelled", "stale", "needs-input"] as const;
const FINISH = ["done", "failed", "cancelled"] as const;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const NUMBER = /^[0-9]+$/;

type Kind = (typeof KINDS)[number];
type Status = (typeof STATUSES)[number];
type Finish = (typeof FINISH)[number];

export type WorkerArgs =
  | { readonly action: "ls"; readonly bot?: string; readonly team?: string; readonly finishedBefore?: string }
  | {
      readonly action: "start";
      readonly id?: string;
      readonly bot?: string;
      readonly conversation?: string;
      readonly title: string;
      readonly kind: Kind;
      readonly prompt?: string;
      readonly command?: string;
      readonly progressFile?: string;
      readonly progressEverySeconds?: number;
      readonly engine?: string;
      readonly model?: string;
      readonly folder?: string;
      readonly device?: string;
      readonly worktree?: boolean;
      readonly status?: Status;
      readonly links?: WorkerLinks;
      readonly adapter?: WorkerAdapter;
      readonly env?: readonly string[];
      readonly account?: string;
      readonly batch?: NonNullable<Params<"worker.start">["batch"]>;
      readonly withoutTeamRules?: boolean;
      readonly withoutPstack?: boolean;
    }
  | {
      readonly action: "update";
      readonly id: string;
      readonly status?: Status;
      readonly title?: string;
      readonly progress?: string;
      readonly activity?: string;
      readonly links?: WorkerLinks;
    }
  | { readonly action: "finish"; readonly id: string; readonly status: Finish }
  | { readonly action: "inbox"; readonly id: string }
  | { readonly action: "steer"; readonly id: string; readonly text: string }
  | { readonly action: "stop"; readonly id: string }
  | { readonly action: "rerun"; readonly id: string; readonly withoutPstack?: boolean }
  | { readonly action: "dismiss"; readonly id: string }
  | { readonly action: "switch"; readonly id: string; readonly account: string }
  | { readonly action: "default-ls" }
  | {
      readonly action: "default-set";
      readonly scope: WorkerDefault["scope"];
      readonly target: string;
      readonly engine?: string;
      readonly model?: string;
    }
  | { readonly action: "default-clear"; readonly scope: WorkerDefault["scope"]; readonly target: string };

const DEFAULT_SET_USAGE = "usage: classify worker default set (--bot <id> | --workspace <folder>) [--engine <name>] [--model <tier or model id>]";
const DEFAULT_CLEAR_USAGE = "usage: classify worker default clear (--bot <id> | --workspace <folder>)";

export const WORKER_USAGE = `  worker ls [--bot <id> | --team <id>] [--finished-before <iso>]
  worker start --title <title> --kind <kind> [--prompt <text>]
                                       [--id <id>] [--bot <id>] [--conversation <id>]
                                       [--engine <name>] [--model <id>] [--folder <path>] [--device <id or name>]
                                       [--worktree | --no-worktree] [--batch <json>]
                                       [--status <status>]
                                       [--env <NAME>]… [--account <id>] [--without-team-rules] [--without-pstack]
                                       [--url <url>] [--pr <url>] [--log <path>]
                                       [--adapter cursor-cloud|github] [--adapter-arg <key=value>]…
  worker start --kind local-agent --engine dsh --account <api-key account>
                                       runs DeepSeek Harness on the main device over an API key account
  worker start --kind command --title <title> --command <sh>
                                       [--progress-file <relative path>] [--progress-every <seconds>]
                                       [--folder <path>] [--device <id or name>] [--env <NAME>]…
                                       [--id <id>] [--conversation <id>] [--bot <id>] [--prompt <text>]
  worker update --id <id> [--status <status>] [--title <title>] [--progress <text>] [--activity <text>]
                                       [--url <url>] [--pr <url>] [--log <path>]
  worker finish --id <id> --status done|failed|cancelled
  worker inbox --id <id>
  worker steer --id <id> <text>
  worker stop --id <id>
  worker rerun --id <id> [--with-pstack | --without-pstack]
  worker dismiss --id <id>
  worker switch --id <id> --account <id>
  worker default ls                    list the standing Worker defaults
  worker default set (--bot <id> | --workspace <folder>) [--engine <name>] [--model <tier or model id>]
                                       set a Worker engine and model default for a bot or folder
  worker default clear (--bot <id> | --workspace <folder>)
                                       remove a standing Worker default
`;

type Bag = {
  bot?: string;
  workspace?: string;
  team?: string;
  conversation?: string;
  title?: string;
  prompt?: string;
  command?: string;
  batch?: string;
  progressFile?: string;
  progressEvery?: string;
  id?: string;
  kind?: Kind;
  engine?: string;
  model?: string;
  folder?: string;
  device?: string;
  worktree?: boolean;
  status?: Status;
  progress?: string;
  activity?: string;
  finishedBefore?: string;
  url?: string;
  pr?: string;
  log?: string;
  adapter?: string;
  adapterArgs?: string[];
  env?: string[];
  account?: string;
  positionals: string[];
};

export function parseWorkerArgs(argv: readonly string[]): WorkerArgs {
  const [action, ...rest] = argv;
  if (action === "ls") return parseLs(rest);
  if (action === "start") return parseStart(rest);
  if (action === "update") return parseUpdate(rest);
  if (action === "finish") return parseFinish(rest);
  if (action === "inbox") return { action, id: onlyId(rest, "usage: classify worker inbox --id <id>") };
  if (action === "steer") return parseSteer(rest);
  if (action === "stop") return { action, id: onlyId(rest, "usage: classify worker stop --id <id>") };
  if (action === "rerun") return parseRerun(rest);
  if (action === "dismiss") return { action, id: onlyId(rest, "usage: classify worker dismiss --id <id>") };
  if (action === "switch") return parseSwitch(rest);
  if (action === "default") return parseDefault(rest);
  throw new UsageError("usage: classify worker ls | start | update | finish | inbox | steer | stop | rerun | dismiss | switch | default");
}

export async function runWorker(args: WorkerArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const env = options.env;
  switch (args.action) {
    case "ls": {
      const listed = await callMethod(
        socketPath,
        "worker.list",
        {
          ...(args.bot === undefined ? {} : { bot: args.bot }),
          ...(args.team === undefined ? {} : { team: args.team }),
          ...(args.finishedBefore === undefined ? {} : { finishedBefore: args.finishedBefore }),
        },
        undefined,
        env,
      );
      return { exitCode: 0, stdout: formatWorkers(listed.workers), stderr: "" };
    }
    case "start": {
      const device = args.device === undefined ? undefined : await deviceIdFor(socketPath, env, args.device);
      const started = await callMethod(
        socketPath,
        "worker.start",
        {
          id: args.id ?? randomUUID(),
          title: args.title,
          kind: args.kind,
          ...(args.prompt === undefined ? {} : { prompt: args.prompt }),
          ...(args.command === undefined ? {} : { command: args.command }),
          ...(args.progressFile === undefined ? {} : { progressFile: args.progressFile }),
          ...(args.progressEverySeconds === undefined ? {} : { progressEverySeconds: args.progressEverySeconds }),
          ...(args.bot === undefined ? {} : { bot: args.bot }),
          ...(args.conversation === undefined ? {} : { conversation: args.conversation }),
          ...(args.engine === undefined ? {} : { engine: args.engine }),
          ...(args.model === undefined ? {} : { model: args.model }),
          ...(args.folder === undefined ? {} : { folder: args.folder }),
          ...(device === undefined ? {} : { device }),
          ...(args.batch === undefined ? {} : { batch: args.batch }),
          ...(args.worktree === undefined ? {} : { worktree: args.worktree }),
          ...(args.status === undefined ? {} : { status: args.status }),
          ...(args.links === undefined ? {} : { links: args.links }),
          ...(args.adapter === undefined ? {} : { adapter: args.adapter }),
          ...(args.env === undefined ? {} : { env: [...args.env] }),
          ...(args.account === undefined ? {} : { account: args.account }),
          ...(args.withoutTeamRules === true ? { withoutTeamRules: true } : {}),
          ...(args.withoutPstack === true ? { withoutPstack: true } : {}),
        },
        undefined,
        env,
      );
      if (started.status === "failed" && args.status === undefined) {
        return { exitCode: 1, stdout: "", stderr: `worker ${started.id} failed to start: ${started.progress ?? "unknown reason"}\n` };
      }
      return { exitCode: 0, stdout: `started ${started.id}${pstackSuffix(started)}\n`, stderr: "" };
    }
    case "update": {
      const updated = await callMethod(
        socketPath,
        "worker.update",
        {
          id: args.id,
          key: randomUUID(),
          ...(args.status === undefined ? {} : { status: args.status }),
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.progress === undefined ? {} : { progress: args.progress }),
          ...(args.activity === undefined ? {} : { activity: args.activity }),
          ...(args.links === undefined ? {} : { links: args.links }),
        },
        undefined,
        env,
      );
      return { exitCode: 0, stdout: `updated ${updated.id}\n`, stderr: "" };
    }
    case "finish": {
      const finished = await callMethod(
        socketPath,
        "worker.finish",
        { id: args.id, key: randomUUID(), status: args.status },
        undefined,
        env,
      );
      return { exitCode: 0, stdout: `finished ${finished.id}\n`, stderr: "" };
    }
    case "inbox": {
      const inbox = await callMethod(socketPath, "worker.inbox", { id: args.id }, undefined, env);
      return { exitCode: 0, stdout: formatInbox(inbox.requests), stderr: "" };
    }
    case "steer":
      await callMethod(socketPath, "worker.steer", { id: args.id, key: randomUUID(), text: args.text }, undefined, env);
      return { exitCode: 0, stdout: `steered ${args.id}\n`, stderr: "" };
    case "stop":
      await callMethod(socketPath, "worker.stop", { id: args.id, key: randomUUID() }, undefined, env);
      return { exitCode: 0, stdout: `stopped ${args.id}\n`, stderr: "" };
    case "rerun": {
      const rerun = await callMethod(
        socketPath,
        "worker.rerun",
        { id: args.id, key: randomUUID(), ...(args.withoutPstack === undefined ? {} : { withoutPstack: args.withoutPstack }) },
        undefined,
        env,
      );
      return { exitCode: 0, stdout: `reran ${rerun.id}${pstackSuffix(rerun)}\n`, stderr: "" };
    }
    case "dismiss": {
      const dismissed = await callMethod(socketPath, "worker.dismiss", { id: args.id, key: randomUUID() }, undefined, env);
      return { exitCode: 0, stdout: `dismissed ${dismissed.id}\n`, stderr: "" };
    }
    case "switch": {
      const moved = await callMethod(socketPath, "worker.switch", { id: args.id, key: randomUUID(), account: args.account }, undefined, env);
      if (moved.status === "failed") {
        return { exitCode: 1, stdout: "", stderr: `worker ${moved.id} failed on ${args.account}: ${moved.progress ?? "unknown reason"}\n` };
      }
      return { exitCode: 0, stdout: `switched ${moved.id} to ${args.account}\n`, stderr: "" };
    }
    case "default-ls": {
      const { defaults } = await defaultCall(socketPath, "worker.default.list", {}, env);
      return { exitCode: 0, stdout: formatWorkerDefaults(defaults), stderr: "" };
    }
    case "default-set": {
      const set = await defaultCall(
        socketPath,
        "worker.default.set",
        {
          scope: args.scope,
          target: args.target,
          key: randomUUID(),
          ...(args.engine === undefined ? {} : { engine: args.engine }),
          ...(args.model === undefined ? {} : { model: args.model }),
        },
        env,
      );
      return { exitCode: 0, stdout: `set ${formatWorkerDefault(set)}\n`, stderr: "" };
    }
    case "default-clear": {
      await defaultCall(socketPath, "worker.default.clear", { scope: args.scope, target: args.target, key: randomUUID() }, env);
      return { exitCode: 0, stdout: `cleared ${args.scope}  ${args.target}\n`, stderr: "" };
    }
  }
}

function parseLs(argv: readonly string[]): WorkerArgs {
  const bag = parseFlags(argv);
  if (bag.positionals.length > 0 || extra(bag, ["bot", "team", "finishedBefore"])) {
    throw new UsageError("worker ls takes only --bot, --team, and --finished-before");
  }
  if (bag.bot !== undefined && bag.team !== undefined) {
    throw new UsageError("worker ls takes --bot or --team, not both");
  }
  return {
    action: "ls",
    ...(bag.bot === undefined ? {} : { bot: bag.bot }),
    ...(bag.team === undefined ? {} : { team: bag.team }),
    ...(bag.finishedBefore === undefined ? {} : { finishedBefore: bag.finishedBefore }),
  };
}

function parseStart(argv: readonly string[]): WorkerArgs {
  let withoutTeamRules = false;
  let withoutPstack = false;
  const flags: string[] = [];
  for (const token of argv) {
    if (token === "--without-team-rules") {
      if (withoutTeamRules) throw new UsageError("repeat --without-team-rules");
      withoutTeamRules = true;
    } else if (token === "--without-pstack") {
      if (withoutPstack) throw new UsageError("repeat --without-pstack");
      withoutPstack = true;
    } else {
      flags.push(token);
    }
  }
  const bag = parseFlags(flags);
  if (bag.positionals.length > 0 || extra(bag, ["id", "title", "kind", "prompt", "command", "progressFile", "progressEvery", "bot", "conversation", "engine", "model", "folder", "device", "worktree", "status", "url", "pr", "log", "adapter", "adapterArgs", "env", "account", "batch"])) {
    throw new UsageError("worker start takes no positional arguments");
  }
  if (bag.title === undefined || bag.kind === undefined) {
    throw new UsageError("worker start needs --title, --kind, and --prompt");
  }
  if (bag.batch !== undefined && bag.kind !== "local-agent") throw new UsageError("--batch requires --kind local-agent");
  if (bag.kind === "command") {
    if (bag.prompt !== undefined && bag.prompt.length === 0) throw new UsageError("missing value for --prompt");
    if (bag.command === undefined) throw new UsageError("a command Worker needs --command");
    for (const [flag, value] of [
      ["--engine", bag.engine],
      ["--model", bag.model],
      ["--account", bag.account],
      ["--worktree", bag.worktree],
    ] as const) {
      if (value !== undefined) throw new UsageError(`${flag} cannot be used with --kind command`);
    }
    if (bag.adapter !== undefined || bag.adapterArgs !== undefined) {
      throw new UsageError("--adapter cannot be used with --kind command");
    }
    const links = linksOf(bag);
    return {
      action: "start",
      title: bag.title,
      kind: bag.kind,
      command: bag.command,
      ...(bag.prompt === undefined ? {} : { prompt: bag.prompt }),
      ...(bag.progressFile === undefined ? {} : { progressFile: bag.progressFile }),
      ...(bag.progressEvery === undefined ? {} : { progressEverySeconds: progressEveryOf(bag.progressEvery) }),
      ...(bag.id === undefined ? {} : { id: bag.id }),
      ...(bag.bot === undefined ? {} : { bot: bag.bot }),
      ...(bag.conversation === undefined ? {} : { conversation: bag.conversation }),
      ...(bag.folder === undefined ? {} : { folder: bag.folder }),
      ...(bag.device === undefined ? {} : { device: bag.device }),
      ...(bag.status === undefined ? {} : { status: bag.status }),
      ...(links === undefined ? {} : { links }),
      ...(bag.env === undefined ? {} : { env: bag.env }),
      ...(withoutTeamRules ? { withoutTeamRules: true } : {}),
      ...(withoutPstack ? { withoutPstack: true } : {}),
    };
  }
  if (bag.command !== undefined || bag.progressFile !== undefined || bag.progressEvery !== undefined) {
    throw new UsageError("--command, --progress-file, and --progress-every go only to --kind command");
  }
  if (bag.prompt === undefined) {
    throw new UsageError("worker start needs --title, --kind, and --prompt");
  }
  if (bag.adapter === undefined && bag.adapterArgs !== undefined) {
    throw new UsageError("--adapter-arg needs --adapter");
  }
  const links = linksOf(bag);
  return {
    action: "start",
    title: bag.title,
    kind: bag.kind,
    prompt: bag.prompt,
    ...(bag.id === undefined ? {} : { id: bag.id }),
    ...(bag.bot === undefined ? {} : { bot: bag.bot }),
    ...(bag.conversation === undefined ? {} : { conversation: bag.conversation }),
    ...(bag.engine === undefined ? {} : { engine: bag.engine }),
    ...(bag.model === undefined ? {} : { model: bag.model }),
    ...(bag.folder === undefined ? {} : { folder: bag.folder }),
    ...(bag.device === undefined ? {} : { device: bag.device }),
    ...(bag.batch === undefined ? {} : { batch: batchOf(bag.batch) }),
    ...(bag.worktree === undefined ? {} : { worktree: bag.worktree }),
    ...(bag.status === undefined ? {} : { status: bag.status }),
    ...(links === undefined ? {} : { links }),
    ...(bag.adapter === undefined ? {} : { adapter: adapterOf(bag) }),
    ...(bag.env === undefined ? {} : { env: bag.env }),
    ...(bag.account === undefined ? {} : { account: bag.account }),
    ...(withoutTeamRules ? { withoutTeamRules: true } : {}),
    ...(withoutPstack ? { withoutPstack: true } : {}),
  };
}

function batchOf(raw: string): NonNullable<Params<"worker.start">["batch"]> {
  let batch: unknown;
  try {
    batch = JSON.parse(raw) as unknown;
  } catch {
    throw new UsageError("--batch needs JSON");
  }
  const parsed = parse(METHODS["worker.start"].params, {
    id: "batch", title: "batch", prompt: "batch", kind: "local-agent", folder: ".", engine: "claude", batch,
  });
  if (!parsed.ok || parsed.value.batch === undefined) throw new UsageError("invalid Worker batch, check task dependencies");
  return parsed.value.batch;
}

function progressEveryOf(raw: string): number {
  if (!NUMBER.test(raw)) throw new UsageError("--progress-every must be 1 to 300 seconds");
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 300) throw new UsageError("--progress-every must be 1 to 300 seconds");
  return value;
}

function parseUpdate(argv: readonly string[]): WorkerArgs {
  const bag = parseFlags(argv);
  if (bag.positionals.length > 0 || bag.bot !== undefined || bag.workspace !== undefined || bag.team !== undefined || bag.conversation !== undefined || bag.prompt !== undefined || bag.command !== undefined || bag.progressFile !== undefined || bag.progressEvery !== undefined || bag.kind !== undefined || bag.engine !== undefined || bag.model !== undefined || bag.folder !== undefined || bag.device !== undefined || bag.worktree !== undefined || bag.finishedBefore !== undefined || bag.adapter !== undefined || bag.adapterArgs !== undefined || bag.env !== undefined || bag.account !== undefined || bag.batch !== undefined) {
    throw new UsageError("usage: classify worker update --id <id>");
  }
  if (bag.id === undefined) throw new UsageError("usage: classify worker update --id <id>");
  const links = linksOf(bag);
  return {
    action: "update",
    id: bag.id,
    ...(bag.status === undefined ? {} : { status: bag.status }),
    ...(bag.title === undefined ? {} : { title: bag.title }),
    ...(bag.progress === undefined ? {} : { progress: bag.progress }),
    ...(bag.activity === undefined ? {} : { activity: bag.activity }),
    ...(links === undefined ? {} : { links }),
  };
}

function parseFinish(argv: readonly string[]): WorkerArgs {
  const bag = parseFlags(argv);
  if (bag.positionals.length > 0 || extra(bag, ["id", "status"])) throw new UsageError("usage: classify worker finish --id <id> --status done|failed|cancelled");
  if (bag.id === undefined || bag.status === undefined) throw new UsageError("usage: classify worker finish --id <id> --status done|failed|cancelled");
  const status = FINISH.find((item) => item === bag.status);
  if (status === undefined) throw new UsageError("--status must be done, failed, or cancelled");
  return { action: "finish", id: bag.id, status };
}

function parseRerun(argv: readonly string[]): WorkerArgs {
  let withoutPstack: boolean | undefined;
  const flags: string[] = [];
  for (const token of argv) {
    if (token === "--with-pstack" || token === "--without-pstack") {
      const value = token === "--without-pstack";
      if (withoutPstack !== undefined) {
        throw new UsageError(withoutPstack === value ? `repeat ${token}` : "--with-pstack and --without-pstack cannot be combined");
      }
      withoutPstack = value;
    } else {
      flags.push(token);
    }
  }
  const bag = parseFlags(flags);
  if (bag.positionals.length > 0 || extra(bag, ["id"]) || bag.id === undefined) {
    throw new UsageError("usage: classify worker rerun --id <id> [--with-pstack | --without-pstack]");
  }
  return { action: "rerun", id: bag.id, ...(withoutPstack === undefined ? {} : { withoutPstack }) };
}

function parseSteer(argv: readonly string[]): WorkerArgs {
  const bag = parseFlags(argv);
  if (extra(bag, ["id"])) throw new UsageError("usage: classify worker steer --id <id> <text>");
  const text = bag.positionals.join(" ");
  if (bag.id === undefined || text.length === 0) throw new UsageError("usage: classify worker steer --id <id> <text>");
  return { action: "steer", id: bag.id, text };
}

function parseSwitch(argv: readonly string[]): WorkerArgs {
  const bag = parseFlags(argv);
  const usage = "usage: classify worker switch --id <id> --account <id>";
  if (bag.positionals.length > 0 || extra(bag, ["id", "account"]) || bag.id === undefined || bag.account === undefined) {
    throw new UsageError(usage);
  }
  return { action: "switch", id: bag.id, account: bag.account };
}

function onlyId(argv: readonly string[], usage: string): string {
  const bag = parseFlags(argv);
  if (bag.positionals.length > 0 || extra(bag, ["id"]) || bag.id === undefined) throw new UsageError(usage);
  return bag.id;
}

function parseDefault(argv: readonly string[]): WorkerArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("worker default ls takes no arguments");
    return { action: "default-ls" };
  }
  if (action === "set") {
    const bag = parseFlags(rest);
    if (bag.positionals.length > 0 || extra(bag, ["bot", "workspace", "engine", "model"])) {
      throw new UsageError(DEFAULT_SET_USAGE);
    }
    const target = defaultTarget(bag, DEFAULT_SET_USAGE);
    if (bag.engine === undefined && bag.model === undefined) throw new UsageError(DEFAULT_SET_USAGE);
    return {
      action: "default-set",
      scope: target.scope,
      target: target.target,
      ...(bag.engine === undefined ? {} : { engine: bag.engine }),
      ...(bag.model === undefined ? {} : { model: bag.model }),
    };
  }
  if (action === "clear") {
    const bag = parseFlags(rest);
    if (bag.positionals.length > 0 || extra(bag, ["bot", "workspace"])) throw new UsageError(DEFAULT_CLEAR_USAGE);
    return { action: "default-clear", ...defaultTarget(bag, DEFAULT_CLEAR_USAGE) };
  }
  throw new UsageError("usage: classify worker default ls | set | clear");
}

function defaultTarget(bag: Bag, usage: string): { readonly scope: WorkerDefault["scope"]; readonly target: string } {
  if (bag.bot !== undefined && bag.workspace === undefined) return { scope: "bot", target: bag.bot };
  if (bag.workspace !== undefined && bag.bot === undefined) return { scope: "workspace", target: bag.workspace };
  throw new UsageError(usage);
}

async function defaultCall<M extends "worker.default.list" | "worker.default.set" | "worker.default.clear">(
  socketPath: string,
  method: M,
  params: Params<M>,
  env: NodeJS.ProcessEnv | undefined,
): Promise<Result<M>> {
  try {
    return await callMethod(socketPath, method, params, undefined, env);
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: method });
    }
    throw error;
  }
}

function extra(bag: Bag, allowed: readonly (keyof Bag)[]): boolean {
  const keys: (keyof Bag)[] = [
    "bot",
    "workspace",
    "team",
    "conversation",
    "title",
    "prompt",
    "command",
    "progressFile",
    "progressEvery",
    "id",
    "kind",
    "engine",
    "model",
    "folder",
    "device",
    "worktree",
    "status",
    "progress",
    "activity",
    "finishedBefore",
    "url",
    "pr",
    "log",
    "adapter",
    "adapterArgs",
    "env",
    "account",
    "batch",
  ];
  return keys.some((key) => !allowed.includes(key) && bag[key] !== undefined);
}

function adapterOf(bag: Bag): WorkerAdapter {
  const name = ADAPTER_NAMES.find((item) => item === bag.adapter);
  if (name === undefined) throw new UsageError(`--adapter must be ${ADAPTER_NAMES.join(" or ")}`);
  const args = adapterArgs(bag.adapterArgs ?? []);
  if (name === "cursor-cloud") {
    const agentId = args.get("agent-id");
    if (agentId === undefined) throw new UsageError("a cursor-cloud adapter needs --adapter-arg agent-id=<id>");
    return withEvery({ name, agentId }, args);
  }
  const repo = args.get("repo");
  const runId = args.get("run-id");
  const pr = args.get("pr");
  if (repo === undefined || !REPO.test(repo)) {
    throw new UsageError("a github adapter needs --adapter-arg repo=owner/name");
  }
  if ((runId === undefined) === (pr === undefined)) {
    throw new UsageError("a github adapter needs --adapter-arg run-id=<id> or --adapter-arg pr=<number>");
  }
  if (runId !== undefined && !NUMBER.test(runId)) throw new UsageError("run-id must be a number");
  if (pr !== undefined && !NUMBER.test(pr)) throw new UsageError("pr must be a number");
  return withEvery({ name, repo, ...(runId === undefined ? {} : { runId }), ...(pr === undefined ? {} : { pr }) }, args);
}

function withEvery(
  adapter:
    | { readonly name: "cursor-cloud"; readonly agentId: string }
    | { readonly name: "github"; readonly repo: string; readonly runId?: string; readonly pr?: string },
  args: ReadonlyMap<string, string>,
): WorkerAdapter {
  const raw = args.get("every");
  if (raw === undefined) return adapter;
  if (!NUMBER.test(raw) || Number(raw) < 1 || Number(raw) > 3600) {
    throw new UsageError("--adapter-arg every=<seconds> must be 1 to 3600");
  }
  return { ...adapter, everySeconds: Number(raw) };
}

function adapterArgs(pairs: readonly string[]): Map<string, string> {
  const known = new Set(["agent-id", "repo", "run-id", "pr", "every"]);
  const found = new Map<string, string>();
  for (const pair of pairs) {
    const split = pair.indexOf("=");
    if (split <= 0) throw new UsageError("--adapter-arg takes key=value");
    const key = pair.slice(0, split);
    const value = pair.slice(split + 1);
    if (!known.has(key)) throw new UsageError(`unknown adapter argument ${key}`);
    if (value.length === 0) throw new UsageError(`--adapter-arg ${key} needs a value`);
    if (found.has(key)) throw new UsageError(`repeat --adapter-arg ${key}`);
    found.set(key, value);
  }
  return found;
}

function linksOf(bag: Bag): WorkerLinks | undefined {
  if (bag.url === undefined && bag.pr === undefined && bag.log === undefined) return undefined;
  return {
    ...(bag.url === undefined ? {} : { url: bag.url }),
    ...(bag.pr === undefined ? {} : { prUrl: bag.pr }),
    ...(bag.log === undefined ? {} : { logPath: bag.log }),
  };
}

function parseFlags(argv: readonly string[]): Bag {
  const bag: Bag = { positionals: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--worktree" || token === "--no-worktree") {
      const value = token === "--worktree";
      if (bag.worktree !== undefined) {
        throw new UsageError(bag.worktree === value ? "repeat --worktree" : "--worktree and --no-worktree cannot be combined");
      }
      bag.worktree = value;
      continue;
    }
    const read = flagValue(token);
    if (read === null) {
      if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
      bag.positionals.push(token);
      continue;
    }
    const value = take(argv, index, read.flag, read.inline);
    index = value.index;
    assign(bag, read.flag, value.value);
  }
  return bag;
}

function flagValue(token: string): { flag: string; inline: string | null } | null {
  const known = ["--bot", "--workspace", "--team", "--conversation", "--title", "--prompt", "--command", "--progress-file", "--progress-every", "--id", "--kind", "--engine", "--model", "--folder", "--device", "--status", "--progress", "--activity", "--finished-before", "--url", "--pr", "--log", "--adapter", "--adapter-arg", "--env", "--account", "--batch"];
  for (const flag of known) {
    if (token === flag) return { flag, inline: null };
    const prefix = `${flag}=`;
    if (token.startsWith(prefix)) return { flag, inline: token.slice(prefix.length) };
  }
  return null;
}

function take(
  argv: readonly string[],
  index: number,
  flag: string,
  inline: string | null,
): { value: string; index: number } {
  if (inline !== null) {
    if (inline.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value: inline, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}

function assign(bag: Bag, flag: string, value: string): void {
  if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
  if (flag === "--bot") bag.bot = single(bag.bot, flag, value);
  else if (flag === "--workspace") bag.workspace = single(bag.workspace, flag, value);
  else if (flag === "--team") bag.team = single(bag.team, flag, value);
  else if (flag === "--conversation") bag.conversation = single(bag.conversation, flag, value);
  else if (flag === "--title") bag.title = single(bag.title, flag, value);
  else if (flag === "--prompt") bag.prompt = single(bag.prompt, flag, value);
  else if (flag === "--command") bag.command = single(bag.command, flag, value);
  else if (flag === "--progress-file") bag.progressFile = single(bag.progressFile, flag, value);
  else if (flag === "--progress-every") bag.progressEvery = single(bag.progressEvery, flag, value);
  else if (flag === "--id") bag.id = single(bag.id, flag, value);
  else if (flag === "--kind") {
    if (bag.kind !== undefined) throw new UsageError("repeat --kind");
    bag.kind = oneOf(KINDS, value, "--kind must be terminal, local-agent, cloud-agent, ci, pr, command, or other");
  } else if (flag === "--engine") bag.engine = single(bag.engine, flag, value);
  else if (flag === "--model") bag.model = single(bag.model, flag, value);
  else if (flag === "--folder") bag.folder = single(bag.folder, flag, value);
  else if (flag === "--device") bag.device = single(bag.device, flag, value);
  else if (flag === "--status") {
    if (bag.status !== undefined) throw new UsageError("repeat --status");
    bag.status = oneOf(STATUSES, value, "--status must be a worker status");
  } else if (flag === "--progress") bag.progress = single(bag.progress, flag, value);
  else if (flag === "--activity") bag.activity = single(bag.activity, flag, value);
  else if (flag === "--finished-before") {
    if (bag.finishedBefore !== undefined) throw new UsageError("repeat --finished-before");
    if (!TIMESTAMP.test(value)) throw new UsageError("--finished-before must be an ISO 8601 date and time");
    bag.finishedBefore = value;
  } else if (flag === "--url") bag.url = single(bag.url, flag, value);
  else if (flag === "--pr") bag.pr = single(bag.pr, flag, value);
  else if (flag === "--log") bag.log = single(bag.log, flag, value);
  else if (flag === "--adapter") bag.adapter = single(bag.adapter, flag, value);
  else if (flag === "--adapter-arg") bag.adapterArgs = [...(bag.adapterArgs ?? []), value];
  else if (flag === "--env") bag.env = [...(bag.env ?? []), value];
  else if (flag === "--batch") bag.batch = single(bag.batch, flag, value);
  else if (flag === "--account") bag.account = single(bag.account, flag, value);
  else throw new UsageError(`unknown option ${flag}`);
}

function single(current: string | undefined, flag: string, value: string): string {
  if (current !== undefined) throw new UsageError(`repeat ${flag}`);
  return value;
}

function oneOf<T extends string>(allowed: readonly T[], value: string, message: string): T {
  const found = allowed.find((item) => item === value);
  if (found === undefined) throw new UsageError(message);
  return found;
}

function formatWorkerDefaults(defaults: readonly WorkerDefault[]): string {
  if (defaults.length === 0) return "no Worker defaults\n";
  return defaults.map((entry) => `${formatWorkerDefault(entry)}\n`).join("");
}

function formatWorkerDefault(entry: WorkerDefault): string {
  return `${entry.scope}  ${entry.target}  engine ${entry.engine ?? "-"}  model ${entry.model ?? "-"}`;
}

function formatWorkers(workers: readonly Worker[]): string {
  if (workers.length === 0) return "";
  return `${workers.map((worker) => `${worker.id}  ${worker.status}  ${worker.bot}  ${worker.title}${pstackSuffix(worker)}`).join("\n")}\n`;
}

function pstackSuffix(worker: Worker): string {
  if (worker.pstack === undefined) return "";
  const pstack = worker.pstack;
  if (pstack.state === "active" || pstack.state === "loaded") {
    const version = pstack.version === undefined ? "" : ` ${pstack.version}`;
    const entry = pstack.entry === undefined ? "" : ` ${pstack.entry}`;
    return `  pstack ${pstack.state}${version}${entry}`;
  }
  return `  pstack ${pstack.state}${pstack.reason === undefined ? "" : `: ${pstack.reason}`}`;
}

function formatInbox(requests: readonly { readonly kind: string; readonly text?: string }[]): string {
  if (requests.length === 0) return "";
  return `${requests.map((request) => (request.kind === "steer" ? `steer ${request.text ?? ""}` : request.kind)).join("\n")}\n`;
}
