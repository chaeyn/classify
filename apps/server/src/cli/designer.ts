import { FeatureMissingError, type Params } from "@chaeyn/maru-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const DESIGNER_TIMEOUT_MS = 60_000;

export const DESIGNER_USAGE = `usage: maru designer sources
       maru designer forget [--source <s>] [--device <d>]
`;

export type DesignerArgs =
  | { readonly action: "sources" }
  | { readonly action: "forget"; readonly source?: string; readonly device?: string };

export function parseDesignerArgs(argv: readonly string[]): DesignerArgs {
  const action = argv[0];
  if (action === undefined) throw new UsageError(DESIGNER_USAGE);
  const rest = argv.slice(1);
  if (action === "sources") {
    if (rest.length > 0) throw new UsageError("designer sources takes no arguments");
    return { action };
  }
  if (action === "forget") return parseForget(rest);
  if (action.startsWith("-")) throw new UsageError(`unknown option ${action}`);
  throw new UsageError(`unknown designer command ${action}`);
}

export async function runDesigner(
  args: DesignerArgs,
  socketPath: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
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
  const params: Params<"designer.forget"> = {
    ...(args.source === undefined ? {} : { source: args.source }),
    ...(args.device === undefined ? {} : { device: args.device }),
  };
  const result = await callMethod(socketPath, "designer.forget", params, DESIGNER_TIMEOUT_MS, env).catch((error: unknown) => {
    throw missing(error, "designer.forget");
  });
  return `removed ${String(result.removed)} pack(s)\n`;
}

function missing(error: unknown, feature: "designer.sources" | "designer.forget"): unknown {
  if (error instanceof DaemonError && error.code === "unknown_method") {
    return new FeatureMissingError({ side: "server", feature });
  }
  return error;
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