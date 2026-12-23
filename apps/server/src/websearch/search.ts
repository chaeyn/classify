import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { WEB_SEARCH_SUGGESTIONS_MAX } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import { wrapConnectorData } from "../tools/connector.js";
import { callProvider } from "./call.js";
import { PROVIDERS, SEARCH_COUNT_MAX, SEARCH_RECENCIES, type SearchAnswer, type SearchQuery, type SearchRecency } from "./providers.js";
import { credentialFor, listStoredProviders, recordSearch, searchCounts } from "./store.js";

export const NO_SEARCH_PROVIDER =
  "No web search provider is set up: tell the person to add one in Settings > Web search, or offer the key card with classify ask --secret \"Exa API key\" --to account:exa/exa --check exa-key \"<why>\" (brave and tavily work the same way).";

const QUERY_MAX = 400;
const DEFAULT_COUNT = 5;
const SITE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

interface WebSearchEnv {
  readonly db: DatabaseSync;
  readonly secrets?: SecretStore;
  readonly fetch?: FetchLike;
  readonly now?: () => Date;
}

interface WebSearchOutcome {
  readonly status: "done" | "failed";
  readonly summary: string;
  readonly text: string;
  readonly suggestions?: string;
}

export function parseSearchQuery(args: Readonly<Record<string, unknown>>): SearchQuery | string {
  const query = typeof args["query"] === "string" ? args["query"].trim() : "";
  if (query.length === 0 || query.length > QUERY_MAX) return `query is text of 1 to ${String(QUERY_MAX)} characters`;
  const count = args["count"] ?? DEFAULT_COUNT;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > SEARCH_COUNT_MAX) {
    return `count is a whole number from 1 to ${String(SEARCH_COUNT_MAX)}`;
  }
  const recency = args["recency"] ?? null;
  if (recency !== null && !SEARCH_RECENCIES.includes(recency as SearchRecency)) return `recency is one of ${SEARCH_RECENCIES.join(", ")}`;
  const site = args["site"] ?? null;
  if (site !== null && (typeof site !== "string" || !SITE.test(site))) return "site is a domain such as example.com";
  return { query, count, recency: recency as SearchRecency | null, site };
}

function failed(message: string): WebSearchOutcome {
  return { status: "failed", summary: message, text: message };
}

function formatAnswer(label: string, query: SearchQuery, answer: SearchAnswer, skipped: readonly string[]): string {
  const lines = [`Results from ${label} for "${query.query}".`];
  if (skipped.length > 0) lines.push(`Skipped: ${skipped.join("; ")}.`);
  if (answer.answer !== null) lines.push("", `Answer: ${answer.answer}`);
  const shown = answer.hits.slice(0, query.count);
  if (shown.length === 0) lines.push("", "No results.");
  shown.forEach((hit, index) => {
    lines.push("", `${String(index + 1)}. ${hit.title}`, `   ${hit.url}`);
    if (hit.snippet.length > 0) lines.push(`   ${hit.snippet}`);
    if (hit.text !== null && hit.text !== hit.snippet) lines.push(`   Page text: ${hit.text}`);
  });
  if (answer.queries.length > 0) lines.push("", `Search queries: ${answer.queries.join("; ")}`);
  return lines.join("\n");
}

export async function runWebSearch(env: WebSearchEnv, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<WebSearchOutcome> {
  const query = parseSearchQuery(args);
  if (typeof query === "string") return failed(query);
  const stored = listStoredProviders(env.db);
  if (stored.length === 0 || env.secrets === undefined) return failed(NO_SEARCH_PROVIDER);
  const now = env.now ?? (() => new Date());
  const fetchImpl = env.fetch ?? fetch;
  const skipped: string[] = [];
  for (const entry of stored) {
    const spec = PROVIDERS[entry.provider];
    if (spec.dailyCap !== null && searchCounts(env.db, entry.provider, now()).today >= spec.dailyCap) {
      skipped.push(`${spec.label} reached its daily cap`);
      continue;
    }
    const credential = await credentialFor(env.db, env.secrets, entry);
    if (credential === null) {
      skipped.push(`${spec.label} has no key`);
      continue;
    }
    const reply = await callProvider(entry.provider, query, credential, fetchImpl, signal);
    if (!reply.ok) {
      if (reply.failure === "cancelled") return failed("The search was stopped.");
      skipped.push(`${spec.label}: ${reply.message}`);
      continue;
    }
    recordSearch(env.db, entry.provider, now());
    const body = formatAnswer(spec.label, query, reply.answer, skipped);
    const count = Math.min(reply.answer.hits.length, query.count);
    const suggestions = reply.answer.suggestions;
    return {
      status: "done",
      summary: `${spec.label}: ${String(count)} result${count === 1 ? "" : "s"} for "${query.query}"`,
      text: wrapConnectorData(`web search (${spec.label})`, body, randomBytes(8).toString("hex")),
      ...(suggestions === null || suggestions.length > WEB_SEARCH_SUGGESTIONS_MAX ? {} : { suggestions }),
    };
  }
  return failed(`No web search provider answered. ${skipped.join("; ")}.`);
}
