import type { Readable, Writable } from "node:stream";
import { mcpServer, mcpServerStdio } from "../../lazy/mcp.js";
import { socketNotesSession } from "./session.js";
import { notesMcpServer } from "./tools.js";

export async function serveNotesMcp(options: {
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
  const session = socketNotesSession(options.socketPath, options.env);
  const handle = serveStdio(() => notesMcpServer(serverModule, session, { trustAuthorMeta: true }), { transport });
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
