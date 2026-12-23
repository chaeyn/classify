import { FeatureMissingError, type DesignAnswers, type Params } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const DESIGNER_TIMEOUT_MS = 60_000;

export const DESIGNER_USAGE = `usage: classify designer ensure
       classify designer sources
       classify designer forget [--source <s>] [--device <d>]
       classify designer recommend [--origin onboarding|import|chat] [--pack <source>/<device>]… [--answers <json>]
       classify designer apply <message> [--proposal <id> | --all]
       classify designer skip <message> [--proposal <id>]
       classify designer weekly [on|off|run]
`;

export type DesignerArgs =
  | { readonly action: "ensure" }
  | { readonly action: "sources" }
  | { readonly action: "forget"; readonly source?: string; readonly device?: string }
  | {
      readonly action: "recommend";
      readonly origin: "onboarding" | "import" | "chat";
      readonly packs: readonly { readonly source: string; readonly device: string }[];
      readonly answers?: DesignAnswers;
    }
  | {
      readonly action: "apply";
      readonly message: string;
      readonly proposal?: string;
      readonly all?: boolean;
    }
  | { readonly action: "skip"; readonly message: string; readonly proposal?: string }
  | { readonly action: "weekly"; readonly mode: "get" | "on" | "off" | "run" };

export function parseDesignerArgs(argv: readonly string[]): DesignerArgs {
  const action = argv[0];
  if (action === undefined) throw new UsageError(DESIGNER_USAGE);
  const rest = argv.slice(1);
  if (action === "ensure") {
    if (rest.length > 0) throw new UsageError("designer ensure takes no arguments");
    return { action };
  }
  if (action === "sources") {
    if (rest.length > 0) throw new UsageError("designer sources takes no arguments");
    return { action };
  }
  if (action === "forget") return parseForget(rest);
  if (action === "recommend") return parseRecommend(rest);
  if (action === "apply") return parseApply(rest);
  if (action === "skip") return parseSkip(rest);
  if (action === "weekly") {
    if (rest.length > 1) throw new UsageError("designer weekly takes on, off, or run");
    const mode = rest[0] ?? "get";
    if (mode !== "get" && mode !== "on" && mode !== "off" && mode !== "run") {
      throw new UsageError("designer weekly takes on, off, or run");
    }
    return { action, mode };
  }
  if (action.startsWith("-")) throw new UsageError(`unknown option ${action}`);
  throw new UsageError(`unknown designer command ${action}`);
}

export async function runDesigner(
  args: DesignerArgs,
  socketPath: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (args.action === "ensure") {
    const result = await callMethod(socketPath, "designer.ensure", {}, DESIGNER_TIMEOUT_MS, env).catch(
      (error: unknown) => {
        throw missing(error, "designer.ensure");
      },
    );
    return `${result.created ? "created" : "opened"} ${result.bot.name} (${result.bot.id})\n`;
  }
  if (args.action === "recommend") {
    const params: Params<"designer.recommend"> = {
      origin: args.origin,
      key: cliKey(),
      ...(args.packs.length === 0 ? {} : { packs: [...args.packs] }),
      ...(args.answers === undefined ? {} : { answers: args.answers }),
    };
    const result = await callMethod(socketPath, "designer.recommend", params, DESIGNER_TIMEOUT_MS, env).catch(
      (error: unknown) => {
        throw missing(error, "designer.recommend");
      },
    );
    if (result.status === "empty" || result.message === undefined) return "no proposals\n";
    const body = result.message.kind === "assistant" ? result.message.text : "";
    return `${body}\n`;
  }
  if (args.action === "apply") {
    const params: Params<"designer.apply"> = {
      message: args.message,
      key: cliKey(),
      ...(args.proposal === undefined ? {} : { proposal: args.proposal }),
      ...(args.all === true ? { all: true } : {}),
    };
    const result = await callMethod(socketPath, "designer.apply", params, DESIGNER_TIMEOUT_MS, env).catch(
      (error: unknown) => {
        throw missing(error, "designer.apply");
      },
    );
    const lines = result.design.proposals.map(
      (proposal) => `${proposal.name}: ${proposal.state}${proposal.error === undefined ? "" : ` (${proposal.error})`}`,
    );
    for (const error of result.errors) lines.push(`error ${error.proposal}: ${error.error}`);
    return `${lines.join("\n")}\n`;
  }
  if (args.action === "skip") {
    const params: Params<"designer.dismiss"> = {
      message: args.message,
      key: cliKey(),
      ...(args.proposal === undefined ? {} : { proposal: args.proposal }),
    };
    const result = await callMethod(socketPath, "designer.dismiss", params, DESIGNER_TIMEOUT_MS, env).catch(
      (error: unknown) => {
        throw missing(error, "designer.dismiss");
      },
    );
    return `${result.design.proposals.map((proposal) => `${proposal.name}: ${proposal.state}`).join("\n")}\n`;
  }
  if (args.action === "sources") {
    const result = await callMethod(socketPath, "designer.sources", {}, DESIGNER_TIMEOUT_MS, env).catch((error: unknown) => {
      throw missing(error, "designer.sources");
    });
    if (result.packs.length === 0) return "no signal packs\n";
    const lines: string[] = [];
    for (const pack of result.packs) {
      lines.push(`${pack.source}/${pack.device} ${String(pack.projects.length)} project(s) imported ${pack.importedAt}`);
      for (const project of pack.projects) {
        lines.push(`  ${project.name}: ${String(project.sessions)} session(s)`);
      }
    }
    return `${lines.join("\n")}\n`;
  }
  if (args.action === "weekly") {
    const current = await callMethod(socketPath, "designer.weekly.get", {}, DESIGNER_TIMEOUT_MS, env).catch(
      (error: unknown) => {
        throw missing(error, "designer.weekly.get");
      },
    );
    if (args.mode === "get") return weeklyText(current);
    const result = await callMethod(
      socketPath,
      "designer.weekly.set",
      {
        enabled: args.mode === "on" ? true : args.mode === "off" ? false : current.enabled,
        ...(args.mode === "run" ? { run: true } : {}),
        key: cliKey(),
      },
      DESIGNER_TIMEOUT_MS,
      env,
    ).catch((error: unknown) => {
      throw missing(error, "designer.weekly.set");
    });
    return `${weeklyText(result)}${result.ran === undefined ? "" : `run: ${result.ran}\n`}`;
  }
  const params: Params<"designer.forget"> = {
    ...(args.source === undefined ? {} : { source: args.source }),
    ...(args.device === undefined ? {} : { device: args.device }),
  };
  const result = await callMethod(socketPath, "designer.forget", params, DESIGNER_TIMEOUT_MS, env).catch((error: unknown) => {
    throw missing(error, "designer.forget");
  });
  return `removed ${String(result.removed)} pack(s)\n`;
}

function parseRecommend(argv: readonly string[]): DesignerArgs {
  let origin: "onboarding" | "import" | "chat" = "chat";
  const packs: { source: string; device: string }[] = [];
  let answers: DesignAnswers | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--origin" || token.startsWith("--origin=")) {
      const read = readOption(argv, index, "--origin");
      if (read.value !== "onboarding" && read.value !== "import" && read.value !== "chat") {
        throw new UsageError("--origin must be onboarding, import, or chat");
      }
      origin = read.value;
      index = read.index;
      continue;
    }
    if (token === "--pack" || token.startsWith("--pack=")) {
      const read = readOption(argv, index, "--pack");
      const slash = read.value.indexOf("/");
      if (slash <= 0 || slash === read.value.length - 1) throw new UsageError("--pack must be <source>/<device>");
      packs.push({ source: read.value.slice(0, slash), device: read.value.slice(slash + 1) });
      index = read.index;
      continue;
    }
    if (token === "--answers" || token.startsWith("--answers=")) {
      const read = readOption(argv, index, "--answers");
      try {
        const parsed = JSON.parse(read.value) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
        answers = parsed;
      } catch {
        throw new UsageError("--answers must be a JSON object");
      }
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  return {
    action: "recommend",
    origin,
    packs,
    ...(answers === undefined ? {} : { answers }),
  };
}

function parseApply(argv: readonly string[]): DesignerArgs {
  const message = argv[0];
  if (message === undefined || message.startsWith("-")) throw new UsageError("designer apply needs a message id");
  let proposal: string | undefined;
  let all = false;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--all") {
      all = true;
      continue;
    }
    if (token === "--proposal" || token.startsWith("--proposal=")) {
      const read = readOption(argv, index, "--proposal");
      proposal = read.value;
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  if (all && proposal !== undefined) throw new UsageError("use --proposal or --all, not both");
  return {
    action: "apply",
    message,
    ...(proposal === undefined ? {} : { proposal }),
    ...(all ? { all: true } : {}),
  };
}

function parseSkip(argv: readonly string[]): DesignerArgs {
  const message = argv[0];
  if (message === undefined || message.startsWith("-")) throw new UsageError("designer skip needs a message id");
  let proposal: string | undefined;
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--proposal" || token.startsWith("--proposal=")) {
      const read = readOption(argv, index, "--proposal");
      proposal = read.value;
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  return { action: "skip", message, ...(proposal === undefined ? {} : { proposal }) };
}

function cliKey(): string {
  return `cli-${String(Date.now())}-${Math.random().toString(36).slice(2)}`;
}

function parseForget(argv: readonly string[]): DesignerArgs {
  let source: string | undefined;
  let device: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--source" || token.startsWith("--source=")) {
      const read = readOption(argv, index, "--source");
      source = read.value;
      index = read.index;
      continue;
    }
    if (token === "--device" || token.startsWith("--device=")) {
      const read = readOption(argv, index, "--device");
      device = read.value;
      index = read.index;
      continue;
    }
    throw new UsageError(`unknown option ${token}`);
  }
  return { action: "forget", ...(source === undefined ? {} : { source }), ...(device === undefined ? {} : { device }) };
}

function readOption(
  argv: readonly string[],
  index: number,
  name: string,
): { readonly value: string; readonly index: number } {
  const token = argv[index] ?? "";
  if (token.startsWith(`${name}=`)) return { value: token.slice(name.length + 1), index };
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) throw new UsageError(`${name} needs a value`);
  return { value, index: index + 1 };
}

function missing(error: unknown, feature: string): unknown {
  if (error instanceof DaemonError && error.code === "unknown_method") {
    return new FeatureMissingError({ side: "server", feature });
  }
  return error;
}
function weeklyText(state: {
  readonly enabled: boolean;
  readonly lastRunAt: string | null;
  readonly nextRunAt: string | null;
}): string {
  const parts = [`weekly ${state.enabled ? "on" : "off"}`];
  if (state.lastRunAt !== null) parts.push(`last ${state.lastRunAt}`);
  if (state.nextRunAt !== null) parts.push(`next ${state.nextRunAt}`);
  return `${parts.join(" ")}\n`;
}
