import { isPlainObject, type WebSearchProviderName } from "@chaeyn/classify-protocol";

export const SEARCH_COUNT_MAX = 10;
export const SEARCH_RECENCIES = ["day", "week", "month", "year"] as const;
export type SearchRecency = (typeof SEARCH_RECENCIES)[number];

export interface SearchQuery {
  readonly query: string;
  readonly count: number;
  readonly recency: SearchRecency | null;
  readonly site: string | null;
}

export type SearchCredential =
  | { readonly kind: "key"; readonly apiKey: string }
  | { readonly kind: "url"; readonly baseUrl: string; readonly token: string | null };

interface SearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly text: string | null;
}

export interface SearchAnswer {
  readonly hits: readonly SearchHit[];
  readonly answer: string | null;
  readonly queries: readonly string[];
  readonly suggestions: string | null;
}

interface SearchRequest {
  readonly url: string;
  readonly init: RequestInit;
}

export type FailureKind = "quota" | "key" | "format" | "failed";

interface ProviderSpec {
  readonly name: WebSearchProviderName;
  readonly label: string;
  readonly credential: SearchCredential["kind"];
  readonly free: number | null;
  readonly dailyCap: number | null;
  readonly request: (query: SearchQuery, credential: SearchCredential) => SearchRequest;
  readonly parse: (body: unknown) => SearchAnswer;
  readonly failure: (status: number, body: string) => FailureKind;
}

const GOOGLE_SEARCH_MODEL = "gemini-flash-lite-latest";

const SNIPPET_MAX = 500;
const PAGE_TEXT_MAX = 3_000;

const RECENCY_DAYS: Readonly<Record<SearchRecency, number>> = { day: 1, week: 7, month: 31, year: 366 };

function keyOf(credential: SearchCredential): string {
  if (credential.kind !== "key") throw new Error("this provider takes an API key");
  return credential.apiKey;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function hit(title: unknown, url: unknown, snippet: unknown, page: unknown): SearchHit | null {
  const href = str(url);
  if (!/^https?:\/\//.test(href)) return null;
  const body = str(page);
  return {
    title: clip(str(title), 300) || href,
    url: href,
    snippet: clip(str(snippet) || body, SNIPPET_MAX),
    text: body.length > 0 ? clip(body, PAGE_TEXT_MAX) : null,
  };
}

function hits(items: readonly (SearchHit | null)[], count?: number): SearchHit[] {
  const kept = items.filter((item): item is SearchHit => item !== null);
  return count === undefined ? kept : kept.slice(0, count);
}

function plainAnswer(found: SearchHit[], answer: string | null = null): SearchAnswer {
  return { hits: found, answer, queries: [], suggestions: null };
}

function withSite(query: SearchQuery): string {
  return query.site === null ? query.query : `${query.query} site:${query.site}`;
}

function quotaFirst(status: number, extra: readonly number[] = []): FailureKind {
  if (status === 429 || status === 402 || extra.includes(status)) return "quota";
  if (status === 401 || status === 403) return "key";
  return "failed";
}

function sinceDate(recency: SearchRecency, now: Date): string {
  return new Date(now.getTime() - RECENCY_DAYS[recency] * 86_400_000).toISOString();
}

const exa: ProviderSpec = {
  name: "exa",
  label: "Exa",
  credential: "key",
  free: 2_500,
  dailyCap: null,
  request: (query, credential) => ({
    url: "https://api.exa.ai/search",
    init: {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": keyOf(credential) },
      body: JSON.stringify({
        query: query.query,
        numResults: query.count,
        type: "auto",
        contents: { text: { maxCharacters: PAGE_TEXT_MAX } },
        ...(query.site === null ? {} : { includeDomains: [query.site] }),
        ...(query.recency === null ? {} : { startPublishedDate: sinceDate(query.recency, new Date()) }),
      }),
    },
  }),
  parse: (body) => {
    const results = isPlainObject(body) ? list(body["results"]) : [];
    return plainAnswer(
      hits(
        results.map((item) =>
          isPlainObject(item) ? hit(item["title"], item["url"], list(item["highlights"]).map(str).join(" "), item["text"]) : null,
        ),
      ),
    );
  },
  failure: (status) => quotaFirst(status),
};

const BRAVE_FRESHNESS: Readonly<Record<SearchRecency, string>> = { day: "pd", week: "pw", month: "pm", year: "py" };

const brave: ProviderSpec = {
  name: "brave",
  label: "Brave",
  credential: "key",
  free: 1_000,
  dailyCap: null,
  request: (query, credential) => {
    const params = new URLSearchParams({ q: withSite(query), count: String(query.count) });
    if (query.recency !== null) params.set("freshness", BRAVE_FRESHNESS[query.recency]);
    return {
      url: `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
      init: { method: "GET", headers: { accept: "application/json", "x-subscription-token": keyOf(credential) } },
    };
  },
  parse: (body) => {
    const web = isPlainObject(body) ? body["web"] : null;
    const results = isPlainObject(web) ? list(web["results"]) : [];
    return plainAnswer(
      hits(
        results.map((item) =>
          isPlainObject(item)
            ? hit(item["title"], item["url"], item["description"], list(item["extra_snippets"]).map(str).join(" "))
            : null,
        ),
      ),
    );
  },
  failure: (status) => quotaFirst(status),
};

const tavily: ProviderSpec = {
  name: "tavily",
  label: "Tavily",
  credential: "key",
  free: 1_000,
  dailyCap: null,
  request: (query, credential) => ({
    url: "https://api.tavily.com/search",
    init: {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${keyOf(credential)}` },
      body: JSON.stringify({
        query: query.query,
        max_results: query.count,
        search_depth: "basic",
        ...(query.site === null ? {} : { include_domains: [query.site] }),
        ...(query.recency === null ? {} : { time_range: query.recency }),
      }),
    },
  }),
  parse: (body) => {
    const record = isPlainObject(body) ? body : {};
    const answer = str(record["answer"]);
    return plainAnswer(
      hits(list(record["results"]).map((item) => (isPlainObject(item) ? hit(item["title"], item["url"], item["content"], item["raw_content"]) : null))),
      answer.length > 0 ? answer : null,
    );
  },
  failure: (status) => quotaFirst(status, [432, 433]),
};

function googlePrompt(query: SearchQuery): string {
  const parts = [`Search the web for: ${query.query}`];
  if (query.site !== null) parts.push(`Only use pages from ${query.site}.`);
  if (query.recency !== null) parts.push(`Only use pages from the past ${query.recency}.`);
  parts.push(`Answer briefly and cite up to ${String(query.count)} sources.`);
  return parts.join(" ");
}

const google: ProviderSpec = {
  name: "google",
  label: "Google",
  credential: "key",
  free: 5_000,
  dailyCap: 1_500,
  request: (query, credential) => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${GOOGLE_SEARCH_MODEL}:generateContent`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": keyOf(credential) },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: googlePrompt(query) }] }],
        tools: [{ google_search: {} }],
      }),
    },
  }),
  parse: (body) => {
    const candidate = isPlainObject(body) ? list(body["candidates"])[0] : undefined;
    if (!isPlainObject(candidate)) return plainAnswer([]);
    const content = candidate["content"];
    const answer = (isPlainObject(content) ? list(content["parts"]) : [])
      .map((part) => (isPlainObject(part) ? str(part["text"]) : ""))
      .join("")
      .trim();
    const meta = isPlainObject(candidate["groundingMetadata"]) ? candidate["groundingMetadata"] : {};
    const entry = meta["searchEntryPoint"];
    const rendered = isPlainObject(entry) ? str(entry["renderedContent"]) : "";
    const found = hits(
      list(meta["groundingChunks"]).map((chunk) => {
        const web = isPlainObject(chunk) ? chunk["web"] : null;
        return isPlainObject(web) ? hit(web["title"], web["uri"], web["domain"] ?? web["title"], null) : null;
      }),
    );
    return {
      hits: found,
      answer: answer.length > 0 ? answer : null,
      queries: list(meta["webSearchQueries"]).map(str).filter((item) => item.length > 0),
      suggestions: rendered.length > 0 ? rendered : null,
    };
  },
  failure: (status) => quotaFirst(status),
};

function searxngUrl(baseUrl: string, params: URLSearchParams): string {
  return `${baseUrl.replace(/\/+$/, "")}/search?${params.toString()}`;
}

const searxng: ProviderSpec = {
  name: "searxng",
  label: "SearXNG",
  credential: "url",
  free: null,
  dailyCap: null,
  request: (query, credential) => {
    if (credential.kind !== "url") throw new Error("SearXNG takes a base URL");
    const params = new URLSearchParams({ q: withSite(query), format: "json", pageno: "1" });
    if (query.recency !== null) params.set("time_range", query.recency);
    const headers: Record<string, string> = { accept: "application/json" };
    if (credential.token !== null) headers["authorization"] = `Bearer ${credential.token}`;
    return { url: searxngUrl(credential.baseUrl, params), init: { method: "GET", headers } };
  },
  parse: (body) => {
    const results = isPlainObject(body) ? list(body["results"]) : [];
    return plainAnswer(hits(results.map((item) => (isPlainObject(item) ? hit(item["title"], item["url"], item["content"], null) : null))));
  },
  failure: (status) => (status === 403 ? "format" : quotaFirst(status)),
};

export const PROVIDERS: Readonly<Record<WebSearchProviderName, ProviderSpec>> = { exa, brave, tavily, google, searxng };
