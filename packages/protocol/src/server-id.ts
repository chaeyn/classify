const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export const SERVER_ID_BYTES = 16;
export const SERVER_ID_LENGTH = 26;

export function base32Lower(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31] ?? "";
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? "";
  return out;
}

export function serverIdFromDigest(sha256: Uint8Array): string {
  if (sha256.length < SERVER_ID_BYTES) throw new Error("a server id needs a SHA-256 digest");
  return base32Lower(sha256.subarray(0, SERVER_ID_BYTES));
}