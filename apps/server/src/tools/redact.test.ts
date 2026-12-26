import { describe, expect, it } from "vitest";
import { redactStoredText } from "./redact.js";

describe("redactStoredText", () => {
  it("replaces one line of each secret pattern and leaves the neighbors", () => {
    const input = [
      "keep-before",
      "Bearer abc.DEF-123_xyz",
      "keep-after-bearer",
      "ghp_abcdefghijklmnopqrst",
      "keep-after-ghp",
      "github_pat_abcdefghijklmnopqrst",
      "keep-after-pat",
      "xoxb-1234567890abcd",
      "keep-after-slack",
      "-----BEGIN PRIVATE KEY-----",
      "keep-after-key",
      "token=abcsecretvalue",
      "CF-Access-Client-Id: synthetic-id.access",
      "CF-Access-Client-Secret: synthetic-secret",
      "CLASSIFY_CF_ACCESS_CLIENT_SECRET=synthetic-secret",
      "Installing deps",
    ].join("\n");
    expect(redactStoredText(input)).toBe(
      [
        "keep-before",
        "[redacted]",
        "keep-after-bearer",
        "[redacted]",
        "keep-after-ghp",
        "[redacted]",
        "keep-after-pat",
        "[redacted]",
        "keep-after-slack",
        "[redacted]",
        "keep-after-key",
        "[redacted]",
        "[redacted]",
        "[redacted]",
        "[redacted]",
        "Installing deps",
      ].join("\n"),
    );
  });
});
