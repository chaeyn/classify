import type { AGENT_ENGINES, ModelInfo, PermissionMode, UsageWindow } from "@chaeyn/classify-protocol";
import type { ModelEvent, Stop, ToolCall, Usage, Wire } from "./reduce.js";

export type { ModelEvent, Stop, ToolCall, Usage, Wire };

export type CacheTtl = "5m" | "1h";

export const CACHE_TTL_MS: Readonly<Record<CacheTtl, number>> = { "5m": 5 * 60_000, "1h": 60 * 60_000 };

export type HttpAccount = {
  readonly id: string;
  readonly provider: "anthropic" | "openai" | "google" | "xai" | "openrouter" | "openai-compatible";
  readonly wire: "messages" | "responses" | "chat-completions";
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly plan?: true;
  readonly bearer?: true;
};

export type ChatEngineName = Exclude<(typeof AGENT_ENGINES)[number], "codex">;

export type AgentAccount = {
  readonly id: string;
  readonly provider: ChatEngineName;
  readonly wire: "agent";
  readonly authMethod?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly sdk?: { readonly apiKey: string; readonly baseUrl?: string; readonly bearer?: true };
};

export type ProviderAccount = HttpAccount | AgentAccount;

export function isHttpAccount(account: ProviderAccount): account is HttpAccount {
  return account.wire !== "agent";
}

export type ModelCatalog = {
  readonly models: readonly ModelInfo[];
  readonly builtIn: boolean;
};

export type ModelTool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};

export type ModelContent =
  | {
      readonly role: "user";
      readonly text: string;
      readonly turnStart?: true;
      readonly images?: readonly {
        readonly mediaType: string;
        readonly data: string;
        readonly name?: string;
        readonly path?: string;
      }[];
      readonly files?: readonly { readonly name: string; readonly type: string; readonly size: number; readonly path: string }[];
    }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly toolCalls?: readonly ToolCall[];
      readonly output?: readonly unknown[];
    }
  | { readonly role: "tool"; readonly callId: string; readonly text: string };

export type ModelRequest = {
  readonly model: string;
  readonly system?: string;
  readonly messages: readonly ModelContent[];
  readonly note?: string;
  readonly tools?: readonly ModelTool[];
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  readonly effort?: string;
  readonly cacheKey?: string;
  readonly historyLength?: number;
  readonly workNote?: { readonly position: number; readonly text: string };
  readonly botNotePosition?: number;
  readonly workerCue?: { readonly after: ModelContent; readonly cue: ModelContent };
  readonly teamAnswers?: {
    readonly labels: ReadonlyMap<ModelContent, string>;
    readonly replace?: { readonly post: ModelContent; readonly text: string };
  };
  readonly cacheTtl?: CacheTtl;
};

export type FetchLike = typeof fetch;

export type AgentToolCall = {
  readonly name: string;
  readonly arguments: unknown;
  readonly callId: string;
  readonly narration: string;
  readonly acpKind?: string;
  readonly purpose?: string;
};

export type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly data: string };

export type AgentToolResult = {
  readonly text: string;
  readonly isError: boolean;
  readonly content?: readonly ContentBlock[];
};

export type OwnToolRequest = {
  readonly toolCallId: string;
  readonly title: string;
  readonly kind: string;
  readonly arguments: unknown;
};

export type OwnToolApproval = (request: OwnToolRequest) => Promise<boolean>;

export type ProviderCallOptions = {
  readonly fetch?: FetchLike;
  readonly turnId?: string;
  readonly runTool?: (call: AgentToolCall) => Promise<AgentToolResult>;
  readonly cwd?: string;
  readonly scratchDir?: string;
  readonly conversation?: { readonly id: string; readonly bot: string };
  readonly permissionMode?: PermissionMode;
  readonly approveOwnTool?: OwnToolApproval;
  readonly onUsage?: (windows: readonly UsageWindow[]) => void;
};

export type FailureAction = "retry" | "skip" | "compact" | "stop";

export type Failure =
  | "rate_limit"
  | "overload"
  | "network"
  | "auth"
  | "quota"
  | "model_not_found"
  | "context_too_long"
  | "refusal"
  | "invalid_request"
  | "cancelled";

export type FailureClass = {
  readonly failure: Failure;
  readonly action: FailureAction;
  readonly retryAfterSeconds: number | null;
  readonly message: string;
  readonly skip?: "ten-minutes" | "until-fixed" | "none";
  readonly until?: string;
};

export class Cancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "Cancelled";
  }
}

export class BotEndedTurn extends Error {
  constructor() {
    super("the bot ended its turn");
    this.name = "BotEndedTurn";
  }
}

export function endedByBot(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason instanceof BotEndedTurn;
}

export class ProviderError extends Error {
  readonly wire: Wire;
  readonly status: number | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;

  constructor(
    wire: Wire,
    message: string,
    status: number | undefined,
    headers: Readonly<Record<string, string>>,
    body: unknown,
  ) {
    super(message);
    this.name = "ProviderError";
    this.wire = wire;
    this.status = status;
    this.headers = headers;
    this.body = body;
  }
}

export interface Provider {
  readonly wire: "messages" | "responses" | "chat-completions" | "agent";
  models(account: ProviderAccount, options?: ProviderCallOptions): Promise<ModelCatalog>;
  stream(request: ModelRequest, account: ProviderAccount, options?: ProviderCallOptions): AsyncIterable<ModelEvent>;
  classify(error: unknown): FailureClass;
}
