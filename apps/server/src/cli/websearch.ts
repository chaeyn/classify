import { WEB_SEARCH_PROVIDERS, type WebSearchProviderName, type WebSearchState } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { readApiKey } from "./account.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type WebSearchArgs =
  | { readonly action: "ls" }
  | { readonly action: "set-key"; readonly provider: "exa" | "brave" | "tavily" }
  | { readonly action: "set-google"; readonly account: string }
  | { readonly action: "set-searxng"; readonly baseUrl: string; readonly token: boolean }
  | { readonly action: "rm"; readonly provider: WebSearchProviderName }
  | { readonly action: "order"; readonly providers: readonly WebSearchProviderName[] };

export const WEBSEARCH_USAGE = `  websearch ls                         list web search providers in the order they are tried
  websearch set exa|brave|tavily       read a search API key, test it with one search, and seal it
  websearch set google --account <id>  search through a Google API-key account
  websearch set searxng --url <url> [--token]
                                       use a SearXNG server; --token reads a token from the terminal
  websearch rm <provider>              remove a provider and its key
  websearch order <provider>...        try these providers first, in this order
`;

const SET_USAGE = "usage: classify websearch set exa|brave|tavily | set google --account <id> | set searxng --url <url> [--token]";

export function parseWebSearchArgs(argv: readonly string[]): WebSearchArgs {
  const [action, ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new UsageError("websearch ls takes no arguments");
    return { action };
  }
  if (action === "set") return parseSet(rest);
  if (action === "rm") {
    if (rest.length !== 1) throw new UsageError("usage: classify websearch rm <provider>");
    return { action, provider: providerOf(rest[0] ?? "") };
  }
  if (action === "order") {
    if (rest.length === 0) throw new UsageError("usage: classify websearch order <provider>...");
    return { action, providers: rest.map(providerOf) };
  }
  throw new UsageError("usage: classify websearch ls | set | rm | order");
}

function parseSet(argv: readonly string[]): WebSearchArgs {
  const [name, ...flags] = argv;
  const provider = providerOf(name ?? "");
  if (provider === "exa" || provider === "brave" || provider === "tavily") {
    if (flags.length > 0) throw new UsageError(`websearch set ${provider} reads the key from the terminal and takes no flags`);
    return { action: "set-key", provider };
  }
  if (provider === "google") {
    if (flags.length !== 2 || flags[0] !== "--account" || flags[1] === undefined) throw new UsageError(SET_USAGE);
    return { action: "set-google", account: flags[1] };
  }
  const url = flags.indexOf("--url");
  const baseUrl = url === -1 ? undefined : flags[url + 1];
  const token = flags.includes("--token");
  if (baseUrl === undefined || flags.length !== (token ? 3 : 2)) throw new UsageError(SET_USAGE);
  return { action: "set-searxng", baseUrl, token };
}

function providerOf(value: string): WebSearchProviderName {
  const found = WEB_SEARCH_PROVIDERS.find((item) => item === value);
  if (found === undefined) throw new UsageError(`unknown provider ${value}; use one of ${WEB_SEARCH_PROVIDERS.join(", ")}`);
  return found;
}

export async function runWebSearchCommand(args: WebSearchArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  const state = await callFor(args, socketPath, options);
  return { exitCode: 0, stdout: formatWebSearch(state), stderr: "" };
}

async function callFor(args: WebSearchArgs, socketPath: string, options: RunOptions): Promise<WebSearchState> {
  switch (args.action) {
    case "ls":
      return callMethod(socketPath, "websearch.get", {}, undefined, options.env);
    case "set-key":
      return callMethod(socketPath, "websearch.set", { provider: args.provider, apiKey: await readApiKey(options) }, undefined, options.env);
    case "set-google":
      return callMethod(socketPath, "websearch.set", { provider: "google", account: args.account }, undefined, options.env);
    case "set-searxng": {
      const token = args.token ? await readApiKey(options) : undefined;
      return callMethod(
        socketPath,
        "websearch.set",
        { provider: "searxng", baseUrl: args.baseUrl, ...(token === undefined ? {} : { token }) },
        undefined,
        options.env,
      );
    }
    case "rm":
      return callMethod(socketPath, "websearch.remove", { provider: args.provider }, undefined, options.env);
    case "order":
      return callMethod(socketPath, "websearch.order", { providers: args.providers }, undefined, options.env);
  }
}

export function formatWebSearch(state: WebSearchState): string {
  if (state.providers.length === 0) return "no web search provider; add one with classify websearch set\n";
  const lines = state.providers.map((item, index) => {
    const where = item.baseUrl ?? item.account ?? (item.last4 === undefined ? "" : `key ••••${item.last4}`);
    const free = item.free === null ? "" : ` of ${String(item.free)} free`;
    const cap = item.dailyCap === null ? "" : `, ${String(item.today)} of ${String(item.dailyCap)} today`;
    const ready = item.ready ? "" : "  (not ready)";
    return `${String(index + 1)}. ${item.provider}  ${where}  ${String(item.month)}${free} this month${cap}${ready}`.replace(/  +/g, "  ");
  });
  return `${lines.join("\n")}\n`;
}
