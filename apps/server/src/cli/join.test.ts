import { formatPairingLink } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { parseJoinArgs } from "./join.js";

describe("classify join", () => {
  it("reads a pairing link and its code", () => {
    const link = formatPairingLink({
      kind: "key",
      server: "abcdefghijklmnopqrstuvwxyz",
      publicKey: "MCowBQYDK2VwAyEA",
      relay: "https://relay.example.com",
      code: "ABCDE-FGHJK",
    });
    const parsed = parseJoinArgs([link]);
    expect(parsed.primary).toBe(link);
    expect(parsed.code).toBe("ABCDE-FGHJK");
    expect(parsed.link).toEqual({
      kind: "key",
      server: "abcdefghijklmnopqrstuvwxyz",
      publicKey: "MCowBQYDK2VwAyEA",
      relay: "https://relay.example.com",
      code: "ABCDE-FGHJK",
    });
  });

  it("still reads a URL and --code", () => {
    const parsed = parseJoinArgs(["https://classify.example.com", "--code", "ABCDE-FGHJK"]);
    expect(parsed).toEqual({ primary: "https://classify.example.com", code: "ABCDE-FGHJK" });
  });

  it("refuses a link with a missing code", () => {
    expect(() => parseJoinArgs(["maru://pair?s=abcdefghijklmnopqrstuvwxyz"])).toThrow("usage: classify join");
  });
});