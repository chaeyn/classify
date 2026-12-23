import { describe, expect, it } from "vitest";
import { parse, usageWindow, type UsageWindow } from "@chaeyn/classify-protocol";
import { ProviderError, responsesProvider, type FetchLike, type HttpAccount, type ModelEvent, type ModelRequest } from "./index.js";
import { clampPercent, planUsageFromHeaders, resetFromEpochSeconds, windowLabel } from "./usage.js";

const NOW = new Date("2026-01-02T03:04:05.000Z");
const IN_AN_HOUR = Math.floor(NOW.getTime() / 1000) + 3600;
const IN_AN_HOUR_ISO = new Date(IN_AN_HOUR * 1000).toISOString();
const IN_SIX_DAYS = Math.floor(NOW.getTime() / 1000) + 6 * 24 * 3600;
const TOKEN = "test-plan-token-canary-000000000000";

const request: ModelRequest = { model: "test-model", messages: [{ role: "user", text: "hi" }] };

function headers(values: Record<string, string>): Headers {
  return new Headers(values);
}

describe("plan usage headers", () => {
  const cases: readonly { name: string; headers: Record<string, string>; windows: UsageWindow[] }[] = [
    {
      name: "both windows",
      headers: {
        "x-codex-primary-used-percent": "12.5",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-at": String(IN_AN_HOUR),
        "x-codex-secondary-used-percent": "80",
        "x-codex-secondary-window-minutes": "10080",
        "x-codex-secondary-reset-at": String(IN_SIX_DAYS),
      },
      windows: [
        { id: "primary", label: "5-hour limit", usedPercent: 12.5, resetsAt: IN_AN_HOUR_ISO },
        { id: "secondary", label: "Weekly limit", usedPercent: 80, resetsAt: new Date(IN_SIX_DAYS * 1000).toISOString() },
      ],
    },
    { name: "no headers", headers: { "content-type": "text/event-stream" }, windows: [] },
    {
      name: "one window with no length and no reset",
      headers: { "x-codex-primary-used-percent": "42" },
      windows: [{ id: "primary", label: "Primary limit", usedPercent: 42, resetsAt: null }],
    },
    {
      name: "a secondary window alone",
      headers: { "x-codex-secondary-used-percent": "7", "x-codex-secondary-window-minutes": "1440" },
      windows: [{ id: "secondary", label: "Daily limit", usedPercent: 7, resetsAt: null }],
    },
    {
      name: "a percent that is not a number",
      headers: { "x-codex-primary-used-percent": "lots", "x-codex-primary-window-minutes": "300" },
      windows: [],
    },
    { name: "an empty percent", headers: { "x-codex-primary-used-percent": " " }, windows: [] },
    { name: "a percent that is not finite", headers: { "x-codex-primary-used-percent": "Infinity" }, windows: [] },
    {
      name: "a percent over 100",
      headers: { "x-codex-primary-used-percent": "140.2", "x-codex-primary-window-minutes": "300" },
      windows: [{ id: "primary", label: "5-hour limit", usedPercent: 100, resetsAt: null }],
    },
    {
      name: "a percent under 0",
      headers: { "x-codex-primary-used-percent": "-3", "x-codex-primary-window-minutes": "300" },
      windows: [{ id: "primary", label: "5-hour limit", usedPercent: 0, resetsAt: null }],
    },
    {
      name: "a reset in the past",
      headers: {
        "x-codex-primary-used-percent": "55",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-at": String(IN_AN_HOUR - 7200),
      },
      windows: [{ id: "primary", label: "5-hour limit", usedPercent: 55, resetsAt: null }],
    },
    {
      name: "a reset that is not a whole number",
      headers: { "x-codex-primary-used-percent": "55", "x-codex-primary-reset-at": "tomorrow" },
      windows: [{ id: "primary", label: "Primary limit", usedPercent: 55, resetsAt: null }],
    },
    {
      name: "a reset further out than any plan window",
      headers: { "x-codex-primary-used-percent": "55", "x-codex-primary-reset-at": String(IN_AN_HOUR * 1000) },
      windows: [{ id: "primary", label: "Primary limit", usedPercent: 55, resetsAt: null }],
    },
    {
      name: "a placeholder window that reports nothing",
      headers: { "x-codex-primary-used-percent": "0", "x-codex-primary-window-minutes": "0" },
      windows: [],
    },
    {
      name: "an unused window that has a length",
      headers: { "x-codex-primary-used-percent": "0.0", "x-codex-primary-window-minutes": "300" },
      windows: [{ id: "primary", label: "5-hour limit", usedPercent: 0, resetsAt: null }],
    },
    {
      name: "header names in another case",
      headers: { "X-Codex-Primary-Used-Percent": "9", "X-CODEX-PRIMARY-WINDOW-MINUTES": "60" },
      windows: [{ id: "primary", label: "1-hour limit", usedPercent: 9, resetsAt: null }],
    },
  ];

  it.each(cases)("reads $name", ({ headers: values, windows }) => {
    const read = planUsageFromHeaders(headers(values), NOW);
    expect(read).toEqual(windows);
    for (const window of read) expect(parse(usageWindow, window).ok).toBe(true);
  });

  it("names a window by its length", () => {
    expect(windowLabel("primary", 300)).toBe("5-hour limit");
    expect(windowLabel("secondary", 10_080)).toBe("Weekly limit");
    expect(windowLabel("secondary", 20_160)).toBe("2-week limit");
    expect(windowLabel("primary", 1_440)).toBe("Daily limit");
    expect(windowLabel("primary", 4_320)).toBe("3-day limit");
    expect(windowLabel("primary", 45)).toBe("45-minute limit");
    expect(windowLabel("primary", null)).toBe("Primary limit");
    expect(windowLabel("secondary", null)).toBe("Secondary limit");
  });

  it("keeps a percent between 0 and 100 and a reset between now and sixty days", () => {
    expect(clampPercent(-1)).toBe(0);
    expect(clampPercent(33.3)).toBe(33.3);
    expect(clampPercent(250)).toBe(100);
    expect(resetFromEpochSeconds(IN_AN_HOUR, NOW)).toBe(IN_AN_HOUR_ISO);
    expect(resetFromEpochSeconds(IN_AN_HOUR + 0.9, NOW)).toBe(IN_AN_HOUR_ISO);
    expect(resetFromEpochSeconds(Math.floor(NOW.getTime() / 1000), NOW)).toBeNull();
    expect(resetFromEpochSeconds(0, NOW)).toBeNull();
    expect(resetFromEpochSeconds(Number.NaN, NOW)).toBeNull();
    expect(resetFromEpochSeconds(IN_AN_HOUR + 61 * 24 * 3600, NOW)).toBeNull();
  });
});

describe("plan usage on the responses wire", () => {
  const soon = Math.floor(Date.now() / 1000) + 3600;
  const usageHeaders = {
    "x-codex-primary-used-percent": "42",
    "x-codex-primary-window-minutes": "300",
    "x-codex-primary-reset-at": String(soon),
  };

  it("reports the windows of a plan response and sends nothing but the turn", async () => {
    const seen: UsageWindow[][] = [];
    const calls: { url: string; headers: Headers }[] = [];
    const events = await collect(
      responsesProvider.stream(request, planAccount(), {
        fetch: fetchOf(calls, () => new Response('data: {"type":"ping"}\n\n', { status: 200, headers: usageHeaders })),
        onUsage: (windows) => seen.push([...windows]),
      }),
    );
    expect(events).toEqual([]);
    expect(seen).toEqual([[{ id: "primary", label: "5-hour limit", usedPercent: 42, resetsAt: new Date(soon * 1000).toISOString() }]]);
    expect(calls.map((call) => call.url)).toEqual(["https://api.openai.com/v1/responses"]);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.headers.has("user-agent")).toBe(false);
    expect(calls[0]?.headers.has("originator")).toBe(false);
  });

  it("reports the windows that come with a refused plan request", async () => {
    const seen: UsageWindow[][] = [];
    const body = JSON.stringify({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } });
    const failed = collect(
      responsesProvider.stream(request, planAccount(), {
        fetch: fetchOf([], () => new Response(body, { status: 429, headers: { ...usageHeaders, "x-codex-primary-used-percent": "100" } })),
        onUsage: (windows) => seen.push([...windows]),
      }),
    );
    await expect(failed).rejects.toBeInstanceOf(ProviderError);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toMatchObject({ id: "primary", usedPercent: 100 });
  });

  it("reports nothing when the response has no usage headers", async () => {
    const seen: UsageWindow[][] = [];
    await collect(
      responsesProvider.stream(request, planAccount(), {
        fetch: fetchOf([], () => new Response('data: {"type":"ping"}\n\n', { status: 200 })),
        onUsage: (windows) => seen.push([...windows]),
      }),
    );
    expect(seen).toEqual([]);
  });

  it("does not read the headers of an API-key response", async () => {
    const seen: UsageWindow[][] = [];
    const { plan: _plan, ...keyAccount } = planAccount();
    await collect(
      responsesProvider.stream(request, keyAccount, {
        fetch: fetchOf([], () => new Response('data: {"type":"ping"}\n\n', { status: 200, headers: usageHeaders })),
        onUsage: (windows) => seen.push([...windows]),
      }),
    );
    expect(seen).toEqual([]);
  });
});

function planAccount(): HttpAccount & { readonly plan: true } {
  return { id: "plan", provider: "openai", wire: "responses", baseUrl: "https://api.openai.com/v1", apiKey: TOKEN, plan: true };
}

function fetchOf(calls: { url: string; headers: Headers }[], respond: () => Response): FetchLike {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers) });
    return Promise.resolve(respond());
  };
}

async function collect(stream: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}
