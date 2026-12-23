import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { isPlainObject } from "@chaeyn/classify-protocol";
import type { McpServer, JsonSchemaType } from "@modelcontextprotocol/server";
import { mcpServer, mcpServerStdio, type McpServerModule } from "../lazy/mcp.js";
import { callMethod } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";

type Args = Record<string, unknown>;

const TOOLS: readonly { readonly name: string; readonly call: string; readonly title: string; readonly description: string; readonly fields: readonly string[] }[] = [
  { name: "desktop_snapshot", call: "snapshot", title: "Desktop snapshot", description: "Accessibility tree with refs. Use skeleton for a dense app.", fields: ["bot", "skeleton", "root", "app", "url"] },
  { name: "desktop_act", call: "act", title: "Desktop act", description: "Click, type, set-value, or select by ref. Text is sent on stdin.", fields: ["bot", "action", "ref", "text", "value", "app", "url"] },
  { name: "desktop_screenshot", call: "screenshot", title: "Desktop screenshot", description: "Coordinate fallback. Capture a scaled display image.", fields: ["bot", "app"] },
  { name: "desktop_click", call: "click", title: "Desktop click", description: "Coordinate fallback. Click x, y.", fields: ["bot", "x", "y", "app"] },
  { name: "desktop_drag", call: "drag", title: "Desktop drag", description: "Coordinate fallback. Drag from x, y to x2, y2.", fields: ["bot", "x", "y", "x2", "y2", "app"] },
  { name: "desktop_type", call: "type", title: "Desktop type", description: "Coordinate fallback. Type text, including Hangul, via stdin.", fields: ["bot", "text", "app"] },
  { name: "desktop_key", call: "key", title: "Desktop key", description: "Coordinate fallback. Press a key.", fields: ["bot", "key", "app"] },
  { name: "desktop_scroll", call: "scroll", title: "Desktop scroll", description: "Coordinate fallback. Scroll at x, y.", fields: ["bot", "x", "y", "dy", "app"] },
  { name: "desktop_shell", call: "shell", title: "Desktop shell", description: "Run a command inside the desktop container.", fields: ["bot", "command"] },
  { name: "desktop_file_put", call: "file_put", title: "Desktop file put", description: "Copy a file from the bot folder into the container.", fields: ["bot", "hostPath", "containerPath"] },
  { name: "desktop_file_get", call: "file_get", title: "Desktop file get", description: "Copy a file from the container into the bot folder.", fields: ["bot", "hostPath", "containerPath"] },
  { name: "desktop_task", call: "task", title: "Desktop task", description: "Hand a browser task in plain words to Aside on the Mac and get its report. Use it for work in the person's signed-in browser. Send, publish, and pay still need approval.", fields: ["bot", "task", "url"] },
  { name: "desktop_fallback", call: "fallback", title: "Desktop fallback counts", description: "How often each app used the coordinate fallback.", fields: ["bot"] },
];

function desktopMcpServer(module: McpServerModule, socketPath: string, env?: NodeJS.ProcessEnv): McpServer {
  const server = new module.McpServer({ name: "maru-desktop", version: "1.0.0" });
  for (const tool of TOOLS) {
    register(server, module, socketPath, env, tool.name, tool.call, tool.title, tool.description, schema(tool.fields));
  }
  return server;
}

export async function serveDesktopMcp(options: {
  readonly socketPath: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const [{ serveStdio, StdioServerTransport }, serverModule] = await Promise.all([mcpServerStdio(), mcpServer()]);
  const transport = options.stdin === undefined && options.stdout === undefined
    ? new StdioServerTransport()
    : new StdioServerTransport(options.stdin, options.stdout);
  const handle = serveStdio(() => desktopMcpServer(serverModule, options.socketPath, options.env), { transport });
  const done = new Promise<void>((resolve) => {
    const prior = transport.onclose;
    transport.onclose = () => {
      prior?.();
      resolve();
    };
  });
  const onAbort = (): void => {
    void handle.close();
  };
  if (options.signal?.aborted === true) onAbort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  return done.finally(() => {
    options.signal?.removeEventListener("abort", onAbort);
  });
}

function register(
  server: McpServer,
  module: McpServerModule,
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
  name: string,
  call: string,
  title: string,
  description: string,
  input: JsonSchemaType,
): void {
  server.registerTool(name, { title, description, inputSchema: module.fromJsonSchema(input) }, (raw: unknown) =>
    runTool(async () => {
      const args = asArgs(raw);
      const bot = args["bot"];
      if (typeof bot !== "string" || bot.length === 0) throw new MethodError("invalid_params", "bot is required");
      const forwarded: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(args)) {
        if (field !== "bot") forwarded[field] = value;
      }
      return callMethod(
        socketPath,
        "desktop.call",
        { bot, name: call, key: randomUUID(), arguments: forwarded },
        desktopCallWaitMs(call),
        env,
      );
    }),
  );
}

function desktopCallWaitMs(name: string): number {
  return name === "task" ? 630_000 : 90_000;
}

function schema(fields: readonly string[]): JsonSchemaType {
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    properties[field] = field === "bot" || field === "skeleton" ? { type: field === "skeleton" ? "boolean" : "string" } : { type: ["string", "number", "boolean"] };
  }
  return {
    type: "object",
    properties,
    required: ["bot"],
    additionalProperties: false,
  } as unknown as JsonSchemaType;
}

function asArgs(value: unknown): Args {
  return isPlainObject(value) ? value : {};
}

async function runTool(work: () => Promise<unknown>): Promise<{ content: [{ type: "text"; text: string }]; isError?: true }> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await work()) }] };
  } catch (error) {
    const message = error instanceof MethodError || error instanceof DaemonError ? error.message : "the tool failed";
    return { content: [{ type: "text", text: message }], isError: true };
  }
}
