#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { field, Peer, RpcError, text, type Json } from "./jsonrpc.ts";

export const STUB_SERVER_NAME = "maru";
export const lookupValue = (key: string): string => `synthetic-value-${key}-7351`;

const TOOLS = [
  {
    name: "lookup",
    description: "Look up the stored value for a key in Maru.",
    inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
  },
  {
    name: "wait",
    description: "Wait for the given number of seconds, then answer.",
    inputSchema: { type: "object", properties: { seconds: { type: "number" } }, required: ["seconds"] },
  },
] satisfies Json[];

async function call(name: string, args: unknown): Promise<Json> {
  const log = process.env.CLASSIFY_STUB_LOG;
  if (log) appendFileSync(log, `${JSON.stringify({ name, arguments: args ?? null })}\n`);
  if (name === "lookup") {
    const key = text(field(args, "key")) ?? "";
    return { content: [{ type: "text", text: lookupValue(key) }], isError: false };
  }
  if (name === "wait") {
    const seconds = field(args, "seconds");
    await sleep(Math.min(typeof seconds === "number" ? seconds : 1, 120) * 1000);
    return { content: [{ type: "text", text: "done waiting" }], isError: false };
  }
  throw new RpcError(-32602, `unknown tool ${name}`);
}

function serve(): Peer {
  process.stdin.on("close", () => process.exit(0));
  return new Peer(process.stdin, process.stdout, {
    request: async (method, params) => {
      if (method === "initialize") {
        return {
          protocolVersion: text(field(params, "protocolVersion")) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: STUB_SERVER_NAME, version: "0.0.0" },
        };
      }
      if (method === "tools/list") return { tools: TOOLS };
      if (method === "tools/call") return call(text(field(params, "name")) ?? "", field(params, "arguments"));
      if (method === "ping") return {};
      throw new RpcError(-32601, `unknown method ${method}`);
    },
  });
}

if (import.meta.main) serve();
