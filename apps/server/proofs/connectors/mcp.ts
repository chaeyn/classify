import { Client, StreamableHTTPClientTransport, type Tool, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import { createMcpClient } from "../../src/connectors/client.ts";

export const MODERN_REVISION = "2026-07-28";

export type Listing = {
  readonly protocolVersion: string;
  readonly sessionId: string | null;
  readonly server: string;
  readonly tools: readonly Tool[];
};

export type ToolSizes = {
  readonly count: number;
  readonly totalBytes: number;
  readonly largest: { readonly name: string; readonly bytes: number } | null;
  readonly descriptionBytes: number;
};

export const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

export async function listWith(url: string, accessToken: string, mode: VersionNegotiationMode): Promise<Listing> {
  const client = new Client({ name: "maru-proof", version: "0.0.0" }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  try {
    await client.connect(transport);
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor === undefined ? {} : { cursor });
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    const info = client.getServerVersion();
    return {
      protocolVersion: client.getNegotiatedProtocolVersion() ?? transport.protocolVersion ?? "unknown",
      sessionId: transport.sessionId ?? null,
      server: info === undefined ? "unknown" : `${info.name}@${info.version}`,
      tools,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}

export function toolSizes(tools: readonly Tool[]): ToolSizes {
  let totalBytes = 0;
  let descriptionBytes = 0;
  let largest: { name: string; bytes: number } | null = null;
  for (const tool of tools) {
    const bytes = Buffer.byteLength(JSON.stringify(tool));
    totalBytes += bytes;
    descriptionBytes += Buffer.byteLength(tool.description ?? "");
    if (largest === null || bytes > largest.bytes) largest = { name: tool.name, bytes };
  }
  return { count: tools.length, totalBytes, largest, descriptionBytes };
}

export function annotationCounts(tools: readonly Tool[]): { readonly hints: Record<string, number>; readonly none: number; readonly other: string[] } {
  const hints: Record<string, number> = {};
  const other = new Set<string>();
  let none = 0;
  for (const tool of tools) {
    const annotations = tool.annotations ?? {};
    const keys = Object.keys(annotations);
    if (keys.length === 0) none += 1;
    for (const key of keys) {
      if ((HINTS as readonly string[]).includes(key)) hints[key] = (hints[key] ?? 0) + 1;
      else other.add(key);
    }
  }
  return { hints, none, other: [...other].sort() };
}

export async function callThroughClassify(
  url: string,
  accessToken: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<string> {
  const client = createMcpClient();
  try {
    const listed = await client.listTools({
      target: { transport: "http", url },
      auth: "key",
      headers: { authorization: `Bearer ${accessToken}` },
      env: {},
    });
    if (!listed.ok) throw new Error("unavailable" in listed ? "the connection is unavailable" : listed.error);
    if (client.callTool === undefined) throw new Error("the client has no callTool");
    const called = await client.callTool({
      target: { transport: "http", url },
      auth: "key",
      headers: { authorization: `Bearer ${accessToken}` },
      env: {},
      name: tool,
      arguments: args,
    });
    if (!called.ok) throw new Error(called.error);
    return `${String(listed.tools.length)} tools through Maru's client; ${tool} returned ${textLength(called.result)} characters of text`;
  } finally {
    await client.close?.();
  }
}

function textLength(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "0";
  let length = 0;
  for (const block of content) {
    const text = (block as { type?: unknown; text?: unknown }).text;
    if (typeof text === "string") length += text.length;
  }
  return String(length);
}
