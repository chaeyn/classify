import { describe, expect, it } from "vitest";
import { parse } from "./schema.js";
import { formatPairingLink, parsePairingLink } from "./pairing-link.js";
import { reach } from "./model.js";

const LINK = {
  server: "abcdefghijklmnopqrstuvwxyz",
  publicKey: "MCowBQYDK2VwAyEA",
  relay: "https://relay.example.com",
  code: "ABCDE-FGHJK",
};

describe("pairing links", () => {
  it("round-trips a pairing link", () => {
    const text = formatPairingLink(LINK);
    expect(text.startsWith("maru://pair?")).toBe(true);
    expect(parsePairingLink(text)).toEqual(LINK);
  });

  it("accepts classify:// pairing links", () => {
    const text = formatPairingLink(LINK).replace("maru://", "classify://");
    expect(parsePairingLink(text)).toEqual(LINK);
    expect(parsePairingLink(` ${text} `)).toEqual(LINK);
  });

  it("refuses a link with a missing or invalid part", () => {
    expect(parsePairingLink("https://pair?s=abcdefghijklmnopqrstuvwxyz")).toBeNull();
    expect(parsePairingLink("maru://pair?s=short&k=MCowBQYDK2VwAyEA&r=https://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("classify://pair?s=short&k=MCowBQYDK2VwAyEA&r=https://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=http://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https://relay.example.com")).toBeNull();
    expect(parsePairingLink("classify://other?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https://relay.example.com&c=ABCDE-FGHJK")).toBeNull();
    expect(parsePairingLink("not a link")).toBeNull();
  });
});

describe("key reach", () => {
  it("parses a key reach with relays", () => {
    const parsed = parse(reach, {
      kind: "key",
      server: "abcdefghijklmnopqrstuvwxyz",
      publicKey: "MCowBQYDK2VwAyEA",
      relays: ["https://relay.example.com"],
    });
    expect(parsed.ok).toBe(true);
  });

  it("refuses a key reach with a bad server id or relay", () => {
    expect(
      parse(reach, {
        kind: "key",
        server: "short",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: [],
      }).ok,
    ).toBe(false);
    expect(
      parse(reach, {
        kind: "key",
        server: "abcdefghijklmnopqrstuvwxyz",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: ["http://relay.example.com"],
      }).ok,
    ).toBe(false);
  });
});