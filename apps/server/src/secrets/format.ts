import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DaemonError } from "../daemon/errors.js";

export const KEY_BYTES = 32;
export const SALT_BYTES = 16;
export const PBKDF2_ITERATIONS = 600_000;

const MAGIC = Buffer.from("MRSE");
const VERSION = 1;
const KDF_RAW = 1;
const KDF_PBKDF2 = 2;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 4 + 1 + 1 + 4 + SALT_BYTES;
const MIN_ITERATIONS = 1;
const MAX_ITERATIONS = 2_000_000;

export type SealKdf = "raw" | "pbkdf2";

export interface SealedHeader {
  readonly kdf: SealKdf;
  readonly iterations: number;
  readonly salt: Buffer;
}

interface ParsedSealed {
  readonly header: Buffer;
  readonly fields: SealedHeader;
  readonly nonce: Buffer;
  readonly tag: Buffer;
  readonly ciphertext: Buffer;
}

export function sealBytes(
  plaintext: Buffer,
  key: Buffer,
  kdf: SealKdf,
  salt: Buffer,
  iterations: number,
): Buffer {
  assertKey(key);
  if (salt.length !== SALT_BYTES) {
    throw new DaemonError("malformed", "the sealing salt must be 16 bytes");
  }
  const header = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(header, 0);
  header.writeUInt8(VERSION, 4);
  header.writeUInt8(kdf === "raw" ? KDF_RAW : KDF_PBKDF2, 5);
  header.writeUInt32BE(iterations, 6);
  salt.copy(header, 10);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, nonce, tag, ciphertext]);
}

export function readSealedHeader(blob: Buffer): SealedHeader {
  return parseSealed(blob).fields;
}

export function openSealed(blob: Buffer, key: Buffer): Buffer {
  const parsed = parseSealed(blob);
  assertKey(key);
  const decipher = createDecipheriv("aes-256-gcm", key, parsed.nonce);
  decipher.setAAD(parsed.header);
  decipher.setAuthTag(parsed.tag);
  try {
    return Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()]);
  } catch (error) {
    throw new DaemonError("wrong-key", "the sealing key does not open secrets.enc", { cause: error });
  }
}

function parseSealed(blob: Buffer): ParsedSealed {
  if (blob.length < HEADER_BYTES + NONCE_BYTES + TAG_BYTES) {
    throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
  }
  const header = blob.subarray(0, HEADER_BYTES);
  if (!header.subarray(0, 4).equals(MAGIC) || header.readUInt8(4) !== VERSION) {
    throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
  }
  const kdfByte = header.readUInt8(5);
  const iterations = header.readUInt32BE(6);
  const kdf = kdfOf(kdfByte, iterations);
  const salt = Buffer.from(header.subarray(10, 10 + SALT_BYTES));
  const nonceStart = HEADER_BYTES;
  const tagStart = nonceStart + NONCE_BYTES;
  const bodyStart = tagStart + TAG_BYTES;
  return {
    header,
    fields: { kdf, iterations, salt },
    nonce: blob.subarray(nonceStart, tagStart),
    tag: blob.subarray(tagStart, bodyStart),
    ciphertext: blob.subarray(bodyStart),
  };
}

function kdfOf(kdfByte: number, iterations: number): SealKdf {
  if (kdfByte === KDF_RAW && iterations === 0) return "raw";
  if (kdfByte === KDF_PBKDF2 && iterations >= MIN_ITERATIONS && iterations <= MAX_ITERATIONS) {
    return "pbkdf2";
  }
  throw new DaemonError("malformed", "secrets.enc is not a Classify sealed store");
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new DaemonError("malformed", "a sealing key must be 32 bytes");
  }
}
