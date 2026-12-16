import type { DatabaseSync } from "node:sqlite";
import { providerAccountFor } from "../accounts/accounts.js";
import type { ProviderSource } from "../loop/engine.js";
import { backgroundTarget } from "../models/tasks.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import { meteredStream } from "../usage/model-usage.js";
import type { IngestModel } from "./ingest.js";

interface TaskModelLimits {
  readonly timeoutMs: number;
  readonly maxTokens: number;
}

const TIDY_LIMITS: TaskModelLimits = { timeoutMs: 60_000, maxTokens: 4000 };
export const SEARCH_LIMITS: TaskModelLimits = { timeoutMs: 3000, maxTokens: 300 };

interface TaskModelHost {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
  readonly fetch: FetchLike;
  readonly now: () => Date;
  readonly loadProvider?: ProviderSource;
}

export function vaultTaskModel(host: TaskModelHost, limits: TaskModelLimits = TIDY_LIMITS): IngestModel | null {
  const target = backgroundTarget(host.db);
  if (target === null) return null;
  return async (system, prompt, bot) => {
    const load = host.loadProvider ?? ((db, secrets, account) => providerAccountFor(db, secrets, account, { fetch: host.fetch, now: host.now() }));
    const loaded = await load(host.db, host.secrets, target.account);
    const signal = AbortSignal.timeout(limits.timeoutMs);
    let text = "";
    let inputTokens = 0;
    let outputTokens = 0;
    for await (const event of meteredStream(
      { kind: "vault-tidy", bot, conversation: null, db: host.db, now: host.now },
      loaded,
      {
        model: target.model,
        system,
        messages: [{ role: "user", text: prompt }],
        maxTokens: limits.maxTokens,
        cacheTtl: "5m",
        signal,
        ...(target.effort === null || target.effort.length === 0 ? {} : { effort: target.effort }),
      },
      { fetch: host.fetch },
    )) {
      if (event.type === "text") text += event.text;
      if (event.type === "text_taken") text = "";
      if (event.type === "usage") {
        inputTokens += event.input;
        outputTokens += event.output;
      }
      if (event.type === "done" && event.stop !== "end" && event.stop !== "max_tokens") {
        throw new Error(event.error?.message ?? `the model stopped with ${event.stop}`);
      }
    }
    if (signal.aborted) throw new Error("the model timed out");
    return { text, inputTokens, outputTokens };
  };
}
