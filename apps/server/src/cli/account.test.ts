import { describe, expect, it } from "vitest";
import type { Account, UsageWindow } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { formatAccounts, parseAccountArgs, usagePhrase } from "./account.js";

describe("classify account add", () => {
  it("reads an API-key account", () => {
    expect(parseAccountArgs(["add", "acct-key", "--provider", "anthropic", "--label", "Work"])).toEqual({
      action: "add",
      id: "acct-key",
      provider: "anthropic",
      label: "Work",
    });
  });

  it("reads a Claude subscription with --engine and no key", () => {
    expect(parseAccountArgs(["add", "acct-plan", "--engine", "claude", "--label", "Plan"])).toEqual({
      action: "add-subscription",
      id: "acct-plan",
      engine: "claude",
      label: "Plan",
    });
  });

  it("derives the provider name when --label is omitted", () => {
    expect(parseAccountArgs(["add", "acct-key", "--provider", "anthropic"])).toEqual({
      action: "add",
      id: "acct-key",
      provider: "anthropic",
      label: "Anthropic",
    });
    expect(parseAccountArgs(["add", "acct-plan", "--engine", "claude"])).toEqual({
      action: "add-subscription",
      id: "acct-plan",
      engine: "claude",
      label: "Claude",
    });
    expect(parseAccountArgs(["signin", "acct"])).toEqual({ action: "signin-claude", id: "acct" });
  });

  it("refuses --engine with a provider, a base URL, or an unknown engine", () => {
    const bad = [
      ["add", "acct-plan", "--engine", "claude", "--label", "Plan", "--provider", "anthropic"],
      ["add", "acct-plan", "--engine", "claude", "--label", "Plan", "--base-url", "https://example.com/v1"],
      ["add", "acct-plan", "--engine", "cursor", "--label", "Plan"],
    ];
    for (const argv of bad) expect(() => parseAccountArgs(argv)).toThrow(UsageError);
  });

  it("reads an Antigravity account id and the implicit shared id", () => {
    expect(parseAccountArgs(["add", "--engine", "antigravity"])).toEqual({
      action: "add-subscription",
      id: "engine:antigravity",
      engine: "antigravity",
      label: "Antigravity",
      implicit: true,
    });
    expect(parseAccountArgs(["add", "antigravity-2", "--engine", "antigravity", "--label", "Antigravity 2"])).toEqual({
      action: "add-subscription",
      id: "antigravity-2",
      engine: "antigravity",
      label: "Antigravity 2",
    });
  });

  it("reads an Antigravity sign-in and cancel account target", () => {
    expect(parseAccountArgs(["signin", "primary", "--engine", "antigravity"])).toEqual({
      action: "signin-engine",
      id: "primary",
      engine: "antigravity",
      apiKey: false,
    });
    expect(parseAccountArgs(["signin", "primary", "--engine", "antigravity", "--account", "antigravity-2"])).toEqual({
      action: "signin-engine",
      id: "primary",
      engine: "antigravity",
      apiKey: false,
      account: "antigravity-2",
    });
    expect(parseAccountArgs(["signin", "primary", "--engine", "antigravity", "--account=antigravity-2", "--cancel"])).toEqual({
      action: "signin-cancel",
      id: "primary",
      engine: "antigravity",
      account: "antigravity-2",
    });
    expect(parseAccountArgs(["signin", "primary", "--engine", "antigravity", "--cancel"])).toEqual({
      action: "signin-cancel",
      id: "primary",
      engine: "antigravity",
    });
  });

  it("refuses --account without --engine antigravity or with a missing value", () => {
    for (const argv of [
      ["signin", "primary", "--account", "antigravity-2"],
      ["signin", "primary", "--engine", "codex", "--account", "antigravity-2"],
      ["signin", "primary", "--engine", "codex", "--account", "antigravity-2", "--cancel"],
      ["signin", "primary", "--engine", "antigravity", "--account"],
    ]) {
      expect(() => parseAccountArgs(argv)).toThrow(UsageError);
    }
  });
});

const NOW = new Date(2026, 0, 2, 9, 30);
const TODAY_14 = new Date(2026, 0, 2, 14, 0).toISOString();
const LATER = new Date(2026, 0, 5, 8, 5).toISOString();
const EARLIER = new Date(2026, 0, 2, 9, 0).toISOString();

function plan(windows: readonly UsageWindow[] | null | undefined): Extract<Account, { kind: "chatgpt" }> {
  return {
    kind: "chatgpt",
    id: "plan",
    label: "Test plan",
    status: "signed-in",
    skipUntil: null,
    error: null,
    clientId: "oaiapp_example",
    ...(windows === undefined ? {} : { usage: windows === null ? null : { windows, updatedAt: NOW.toISOString() } }),
  };
}

function window(id: string, usedPercent: number, resetsAt: string | null): UsageWindow {
  return { id, label: id, usedPercent, resetsAt };
}

describe("classify account ls usage", () => {
  it("prints the fullest window with its reset in this computer's time zone", () => {
    expect(usagePhrase(plan([window("primary", 41.6, TODAY_14), window("secondary", 12, LATER)]), NOW)).toBe("used 42% · resets 14:00");
    expect(usagePhrase(plan([window("primary", 5, TODAY_14), window("secondary", 88, LATER)]), NOW)).toBe("used 88% · resets Jan 5 08:05");
    expect(usagePhrase(plan([window("primary", 100, null)]), NOW)).toBe("used 100%");
  });

  it("prints nothing when the usage is not known or every window has reset", () => {
    expect(usagePhrase(plan(undefined), NOW)).toBeNull();
    expect(usagePhrase(plan(null), NOW)).toBeNull();
    expect(usagePhrase(plan([window("primary", 90, EARLIER)]), NOW)).toBeNull();
    expect(usagePhrase(plan([window("primary", 90, EARLIER), window("secondary", 10, LATER)]), NOW)).toBe("used 10% · resets Jan 5 08:05");
  });

  it("puts the usage after the status and before the error", () => {
    const limited: Account = { ...plan([window("primary", 100, TODAY_14)]), status: "usage-limit-reached", error: "limit" };
    const key: Account = { kind: "api-key", id: "key", label: "Key", status: "ok", skipUntil: null, error: null, provider: "openai", baseUrl: null };
    expect(formatAccounts([plan([window("primary", 42, TODAY_14)]), limited, plan(undefined), key], NOW)).toBe(
      [
        "plan  chatgpt  oaiapp_example  Test plan  signed in  used 42% · resets 14:00",
        "plan  chatgpt  oaiapp_example  Test plan  usage limit reached  used 100% · resets 14:00  limit",
        "plan  chatgpt  oaiapp_example  Test plan  signed in",
        "key  api-key  openai  Key  ok",
        "",
      ].join("\n"),
    );
    expect(formatAccounts([], NOW)).toBe("no accounts\n");
  });
});

describe("classify account rename", () => {
  it("reads an id and a trimmed label", () => {
    expect(parseAccountArgs(["rename", "acct-plan", "  Work plan "])).toEqual({ action: "rename", id: "acct-plan", label: "Work plan" });
  });

  it("refuses a missing or blank label", () => {
    expect(() => parseAccountArgs(["rename", "acct-plan"])).toThrow(UsageError);
    expect(() => parseAccountArgs(["rename", "acct-plan", "   "])).toThrow(UsageError);
    expect(() => parseAccountArgs(["rename", "acct-plan", "a", "b"])).toThrow(UsageError);
  });
});
