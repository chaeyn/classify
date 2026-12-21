import { randomUUID } from "node:crypto";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export const MCP_USAGE = `  mcp                                  serve documents over stdio
  mcp token ls                         list agent tokens
  mcp token add <name> [--read-only]   create an agent token and show it once
  mcp token rm <id>                    revoke an agent token
`;

const ADD_USAGE = "usage: classify mcp token add <name> [--read-only]";
const RM_USAGE = "usage: classify mcp token rm <id>";

export type McpArgs =
  | { readonly action: "serve" }
  | { readonly action: "ls" }
  | { readonly action: "add"; readonly name: string; readonly readOnly: boolean }
  | { readonly action: "rm"; readonly id: string };

export function parseMcpArgs(argv: readonly string[]): McpArgs {
  if (argv.length === 0) return { action: "serve" };
  const [group, action, ...rest] = argv;
  if (group !== "token") throw new UsageError(MCP_USAGE.trim());
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("usage: classify mcp token ls");
    return { action: "ls" };
  }
  if (action === "add") return parseAdd(rest);
  if (action === "rm") {
    const id = rest[0];
    if (rest.length !== 1 || id === undefined || id.startsWith("-")) throw new UsageError(RM_USAGE);
    return { action: "rm", id };
  }
  throw new UsageError(MCP_USAGE.trim());
}

export async function runMcp(
  args: McpArgs,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string> {
  if (args.action === "serve") {
    const { serveNotesMcp } = await import("../vault/mcp/stdio.js");
    await serveNotesMcp({
      socketPath,
      ...(env === undefined ? {} : { env }),
      ...(signal === undefined ? {} : { signal }),
    });
    return "";
  }
  if (args.action === "ls") {
    const listed = await callMethod(socketPath, "mcp.token.list", {}, undefined, env);
    if (listed.tokens.length === 0) return "no tokens\n";
    return listed.tokens
      .map(
        (token) =>
          `${token.id}\t${token.name}\t${token.scope}\tcreated ${token.created}\tlast-used ${token.lastUsed ?? "never"}\trevoked ${token.revoked ?? "no"}\n`,
      )
      .join("");
  }
  if (args.action === "add") {
    const added = await callMethod(
      socketPath,
      "mcp.token.add",
      { name: args.name, key: randomUUID(), ...(args.readOnly ? { readOnly: true as const } : {}) },
      undefined,
      env,
    );
    return `token: ${added.token}\nid: ${added.record.id}\nname: ${added.record.name}\nscope: ${added.record.scope}\n`;
  }
  await callMethod(socketPath, "mcp.token.remove", { id: args.id, key: randomUUID() }, undefined, env);
  return `revoked ${args.id}\n`;
}

function parseAdd(rest: readonly string[]): McpArgs {
  let readOnly = false;
  const names: string[] = [];
  for (const arg of rest) {
    if (arg === "--read-only") {
      readOnly = true;
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(ADD_USAGE);
    names.push(arg);
  }
  const name = names[0];
  if (names.length !== 1 || name === undefined) throw new UsageError(ADD_USAGE);
  return { action: "add", name, readOnly };
}
