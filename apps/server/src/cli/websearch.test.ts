import { describe, expect, it } from "vitest";
import { formatWebSearch, parseWebSearchArgs } from "./websearch.js";

describe("classify websearch", () => {
  it("parses each action and never takes a key as an argument", () => {
    expect(parseWebSearchArgs(["ls"])).toEqual({ action: "ls" });
    expect(parseWebSearchArgs(["set", "exa"])).toEqual({ action: "set-key", provider: "exa" });
    expect(() => parseWebSearchArgs(["set", "exa", "test-key"])).toThrow(/reads the key from the terminal/);
    expect(parseWebSearchArgs(["set", "google", "--account", "acct-google"])).toEqual({ action: "set-google", account: "acct-google" });
    expect(parseWebSearchArgs(["set", "searxng", "--url", "https://search.example.com"])).toEqual({
      action: "set-searxng",
      baseUrl: "https://search.example.com",
      token: false,
    });
    expect(parseWebSearchArgs(["set", "searxng", "--url", "https://search.example.com", "--token"])).toMatchObject({ token: true });
    expect(parseWebSearchArgs(["rm", "brave"])).toEqual({ action: "rm", provider: "brave" });
    expect(parseWebSearchArgs(["order", "google", "exa"])).toEqual({ action: "order", providers: ["google", "exa"] });
    expect(() => parseWebSearchArgs(["set", "bing"])).toThrow(/unknown provider bing/);
  });

  it("prints providers in try order with their counts", () => {
    expect(formatWebSearch({ providers: [] })).toMatch(/no web search provider/);
    expect(
      formatWebSearch({
        providers: [
          { provider: "google", ready: false, month: 3, today: 1, free: 5000, dailyCap: 1500, account: "acct-google" },
          { provider: "exa", ready: true, month: 12, today: 0, free: 2500, dailyCap: null, last4: "abcd" },
        ],
      }),
    ).toBe(
      "1. google  acct-google  3 of 5000 free this month, 1 of 1500 today  (not ready)\n2. exa  key ••••abcd  12 of 2500 free this month\n",
    );
  });
});
