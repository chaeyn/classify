import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DaemonError } from "../daemon/errors.js";
import { KEY_BYTES, SALT_BYTES, openSealed, readSealedHeader, sealBytes } from "./format.js";

const secret = Buffer.from("sk-test-canary-7f3a9c2e1b84d0aa91", "utf8");

describe("secrets.enc", () => {
  it("seals and opens with AES-256-GCM", () => {
    const key = randomBytes(KEY_BYTES);
    const salt = randomBytes(SALT_BYTES);
    const sealed = sealBytes(secret, key, "raw", salt, 0);
    expect(readSealedHeader(sealed)).toMatchObject({ kdf: "raw", iterations: 0 });
    expect(openSealed(sealed, key).equals(secret)).toBe(true);
    expect(sealed.includes(secret)).toBe(false);
    expect(sealed.includes(key)).toBe(false);
  });

  it("rejects a wrong key and a tampered byte", () => {
    const key = randomBytes(KEY_BYTES);
    const sealed = sealBytes(secret, key, "pbkdf2", randomBytes(SALT_BYTES), 600_000);
    const wrong = randomBytes(KEY_BYTES);
    expect(() => openSealed(sealed, wrong)).toThrow(DaemonError);
    try {
      openSealed(sealed, wrong);
    } catch (error) {
      expect(error).toMatchObject({ code: "wrong-key" });
      expect(error instanceof Error ? error.message : "").not.toContain(secret.toString("utf8"));
      expect(error instanceof Error ? error.message : "").not.toContain(wrong.toString("base64"));
    }

    const flipped = Buffer.from(sealed);
    const index = flipped.length - 1;
    const byte = flipped[index] ?? 0;
    flipped[index] = byte ^ 0xff;
    expect(() => openSealed(flipped, key)).toThrow(/does not open/);

    const header = Buffer.from(sealed);
    const version = header[4] ?? 0;
    header[4] = version ^ 0xff;
    expect(() => openSealed(header, key)).toThrow(/not a Classify sealed store/);
    expect(() => openSealed(sealed.subarray(0, 8), key)).toThrow(/not a Classify sealed store/);
    expect(() => sealBytes(secret, Buffer.alloc(16), "raw", randomBytes(SALT_BYTES), 0)).toThrow(/32 bytes/);
  });
});
