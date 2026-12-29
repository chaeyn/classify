import type { VaultTool } from "@chaeyn/classify-protocol";
import { writeAudit } from "../../approvals/audit.js";
import { callMethod } from "../../cli/client.js";
import type { Services } from "../../protocol/dispatch.js";
import { MethodError } from "../../protocol/errors.js";
import {
  filterActiveRecords,
  isActiveUnexpiredRecord,
  listMemoryForAgent,
  parseAgentListArgs,
  parseAgentReadArgs,
  parseAgentSearchArgs,
  readMemoryForAgent,
  searchMemoryForAgent,
  shapeAgentSearch,
} from "../../memory/mcp-tools.js";
import type { Caller } from "../../protocol/dispatch.js";
import { vaultHost } from "../service.js";
import { callVaultTool } from "../tools.js";

type MemoryMcpTool = "search_memory" | "list_memory" | "read_memory";

export type NotesMcpToolName = VaultTool | MemoryMcpTool;

const WRITES: ReadonlySet<VaultTool> = new Set([
  "write_document",
  "edit_document",
  "add_to_inbox",
  "daily_note",
  "move_document",
  "delete_document",
]);

const AGENT: Caller = { kind: "local" };

export interface NotesMcpSession {
  call(
    tool: NotesMcpToolName,
    args: Record<string, unknown>,
    author: string | undefined,
    bot: string | undefined,
  ): Promise<unknown>;
}

export function httpNotesSession(services: Services, auth: { readonly name: string; readonly scope: "read" | "write" }): NotesMcpSession {
  return {
    async call(tool, args) {
      if (isMemoryTool(tool)) return callMemoryTool(tool, args, services);
      const vault = await vaultHost(services).current();
      const result = await callVaultTool(vault, tool, args, {
        author: auth.name,
        bot: null,
        canWrite: auth.scope === "write",
        now: services.now,
        refusal: () => services.move.refusal(),
      });
      if (WRITES.has(tool)) {
        const path = typeof args["path"] === "string" ? args["path"] : typeof args["id"] === "string" ? args["id"] : tool;
        writeAudit(services.db, services.now().toISOString(), auth.name, "mcp.write", path);
      }
      return result;
    },
  };
}

export function socketNotesSession(socketPath: string, env?: NodeJS.ProcessEnv): NotesMcpSession {
  return {
    async call(tool, args, author, bot) {
      if (isMemoryTool(tool)) return callMemoryToolOverSocket(tool, args, socketPath, env);
      const called = await callMethod(
        socketPath,
        "vault.call",
        { tool, arguments: args, ...(author === undefined ? {} : { author }), ...(bot === undefined ? {} : { bot }) },
        undefined,
        env,
      );
      return called.result;
    },
  };
}

function isMemoryTool(tool: NotesMcpToolName): tool is MemoryMcpTool {
  return tool === "search_memory" || tool === "list_memory" || tool === "read_memory";
}

function callMemoryTool(tool: MemoryMcpTool, args: Record<string, unknown>, services: Services): unknown {
  const host = { db: services.db, dataDir: services.dataDir, now: services.now };
  if (tool === "search_memory") return searchMemoryForAgent(host, AGENT, parseAgentSearchArgs(args));
  if (tool === "list_memory") return listMemoryForAgent(host, AGENT, parseAgentListArgs(args));
  return readMemoryForAgent(host, parseAgentReadArgs(args));
}

async function callMemoryToolOverSocket(
  tool: MemoryMcpTool,
  args: Record<string, unknown>,
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
): Promise<unknown> {
  if (tool === "search_memory") {
    const parsed = parseAgentSearchArgs(args);
    const called = await callMethod(
      socketPath,
      "memory.recall",
      {
        query: parsed.query,
        ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
        ...(parsed.scopeKind === undefined ? {} : { scope: parsed.scopeKind }),
        ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      },
      undefined,
      env,
    );
    return shapeAgentSearch(called.records, called.external ?? []);
  }
  if (tool === "list_memory") {
    const parsed = parseAgentListArgs(args);
    const called = await callMethod(
      socketPath,
      "memory.list",
      {
        status: "active",
        limit: parsed.limit ?? 20,
        ...(parsed.scopeKind === undefined ? {} : { scopeKind: parsed.scopeKind }),
        ...(parsed.scopeRef === undefined ? {} : { scopeRef: parsed.scopeRef }),
        ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
        ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
      },
      undefined,
      env,
    );
    const records = filterActiveRecords(called.records, new Date().toISOString());
    return {
      records,
      hasMore: called.hasMore,
      ...(called.nextCursor === undefined ? {} : { nextCursor: called.nextCursor }),
    };
  }
  const parsed = parseAgentReadArgs(args);
  const called = await callMethod(socketPath, "memory.read", { id: parsed.id }, undefined, env);
  if (!isActiveUnexpiredRecord(called.record, new Date().toISOString())) {
    throw new MethodError("not_found", `no active memory record ${parsed.id}`);
  }
  return called.record;
}
