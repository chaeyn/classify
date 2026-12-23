import type { VaultTool } from "@chaeyn/classify-protocol";
import { writeAudit } from "../../approvals/audit.js";
import { callMethod } from "../../cli/client.js";
import type { Services } from "../../protocol/dispatch.js";
import { vaultHost } from "../service.js";
import { callVaultTool } from "../tools.js";

const WRITES: ReadonlySet<VaultTool> = new Set([
  "write_document",
  "edit_document",
  "add_to_inbox",
  "daily_note",
  "move_document",
  "delete_document",
]);

export interface NotesMcpSession {
  call(tool: VaultTool, args: Record<string, unknown>, author: string | undefined, bot: string | undefined): Promise<unknown>;
}

export function httpNotesSession(services: Services, auth: { readonly name: string; readonly scope: "read" | "write" }): NotesMcpSession {
  return {
    async call(tool, args) {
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
