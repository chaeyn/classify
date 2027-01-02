import { array, string } from "./schema.js";

export const featureList = array(string({ min: 1, max: 100 }), { max: 2000 });

export type Features = readonly string[] | null;

export type FeatureMissing =
  | { readonly side: "server"; readonly feature: string }
  | { readonly side: "app"; readonly feature: string }
  | { readonly side: "device"; readonly feature: string; readonly deviceName: string };

export function supports(features: Features, feature: string): boolean {
  return features === null || features.includes(feature);
}

export function featureMissingText(missing: FeatureMissing): string {
  switch (missing.side) {
    case "server":
      return "This needs a newer Classify Server. Update Classify Server.";
    case "app":
      return "This needs a newer Classify app. Update Classify.";
    case "device":
      return `This needs a newer Classify on ${missing.deviceName}. Update Classify there.`;
  }
}

export class FeatureMissingError extends Error {
  readonly missing: FeatureMissing;

  constructor(missing: FeatureMissing) {
    super(featureMissingText(missing));
    this.name = "FeatureMissingError";
    this.missing = missing;
  }
}

export const MODEL_ONLY_CHAIN_FEATURE = "model-only-chain";

export const MODEL_METADATA_FEATURE = "model-metadata";

export const ANTIGRAVITY_ACCOUNTS_FEATURE = "antigravity-accounts";

export const TEAM_BOT_RECORD_FEATURE = "team-bot-record";

export const MEMORY_EXTERNAL_SYNC_FEATURE = "memory-external-sync";

export const MEMORY_CONSOLIDATION_FEATURE = "memory-consolidation";

export const MESSAGE_COMMENTS_FEATURE = "message-comments";

export const MEMORY_SOURCE_KINDS_FEATURE = "memory-source-kinds";

export const MEMORY_DOCUMENTS_FEATURE = "memory-documents";

export const MEMORY_HISTORY_FEATURE = "memory-history";

export const MEMORY_AGENT_MCP_FEATURE = "memory-agent-mcp";

export const MODEL_APPLY_FEATURE = "model-apply";

export const TERMINAL_APP_ONLY_FEATURE = "terminal-app-only";

export function supportsAppOnlyTerminal(features: Features | undefined): boolean {
  return features?.includes(TERMINAL_APP_ONLY_FEATURE) === true;
}

export const SEND_LATENCY_FEATURE = "send-latency";

export const SEND_LATENCY_EVENT = "send.latency";

export const WORKER_PSTACK_FEATURE = "worker-pstack";

export const BOT_TURN_EVAL_FEATURE = "bot-turn-eval";

export const DSH_WORKER_FEATURE = "dsh-worker";
export const VOICE_CALL_FEATURE = "voice-call";
export const VOICE_CALL_TEAM_FEATURE = "voice-call-team";
export const VOICE_CALL_DUPLEX_FEATURE = "voice-call-duplex";

export const WORKER_PSTACK_ENGINES = ["claude", "claude-code", "claude-sdk", "dsh"] as const;

export function supportsWorkerPstackEngine(engine: string): boolean {
  return (WORKER_PSTACK_ENGINES as readonly string[]).includes(engine);
}
