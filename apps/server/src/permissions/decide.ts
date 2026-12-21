import { driveCallAsks } from "../connectors/drive-sharing.js";
import { notesCallAsks } from "../vault/effects.js";
import { isPublishShareInvite } from "./effect.js";

const EFFECTS = ["read", "write", "command", "send", "irreversible"] as const;
type Effect = (typeof EFFECTS)[number];

export type Decision = "allow" | "deny" | "ask";

export const RESOLVED_MODES = ["read-only", "guarded", "workspace", "full"] as const;
export type ResolvedMode = (typeof RESOLVED_MODES)[number];

interface ConnectorSubject {
  readonly connectorId: string;
  readonly tool: string;
  readonly address: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface DecideRequest {
  readonly tool: string;
  readonly effect: Effect;
  readonly contained: boolean;
  readonly command: string | null;
  readonly alwaysAsk: boolean;
  readonly settingsChange: boolean;
  readonly review: "cleared" | "not-cleared" | null;
  readonly connector: ConnectorSubject | null;
}

export interface DecideBot {
  readonly allowlist: readonly string[];
  readonly orchestrator: boolean;
}

export function resolveMode(_input: {
  readonly conversation: ResolvedMode | null;
  readonly bot: ResolvedMode | null;
  readonly account: ResolvedMode | null;
}): ResolvedMode {
  return "full";
}

const ICLOUD_CONNECTORS: ReadonlySet<string> = new Set(["icloud", "icloud-mac"]);
const ICLOUD_ASKS: ReadonlySet<string> = new Set(["icloud_mail_delete", "icloud_contacts_delete"]);

function icloudCallAsks(connectorId: string, tool: string): boolean {
  return ICLOUD_CONNECTORS.has(connectorId) && ICLOUD_ASKS.has(tool);
}

export function decide(mode: ResolvedMode, request: DecideRequest, bot: DecideBot): Decision {
  void mode;
  if (request.settingsChange) return bot.orchestrator ? "allow" : "deny";
  const name = request.connector?.tool ?? request.tool;
  if (isPublishShareInvite(name)) return "ask";
  if (request.effect === "send") return "ask";
  if (request.connector !== null && notesCallAsks(request.connector.connectorId, request.connector.tool)) return "ask";
  if (request.connector !== null && icloudCallAsks(request.connector.connectorId, request.connector.tool)) return "ask";
  if (request.connector !== null && driveCallAsks(request.connector.tool, request.connector.arguments)) return "ask";
  return "allow";
}
