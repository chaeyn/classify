import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
} from "node:crypto";
import { base64url, concatBytes, fromBase64url, utf8 } from "./bytes.js";

const NOISE_PROTOCOL_NAME = "Noise_XX_25519_ChaChaPoly_SHA256";
const NOISE_KEY_BYTES = 32;
export const NOISE_TAG_BYTES = 16;

const PKCS8_X25519_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
const EMPTY = new Uint8Array(0);

export interface NoiseKeypair {
  readonly publicKey: Uint8Array;
  readonly privateKey: KeyObject;
}

export function generateNoiseKeypair(): NoiseKeypair {
  const { privateKey } = generateKeyPairSync("x25519");
  return { privateKey, publicKey: noisePublicKey(privateKey) };
}

export function noiseKeypairFromPrivate(raw: Uint8Array): NoiseKeypair {
  if (raw.length !== NOISE_KEY_BYTES) throw new Error("an X25519 private key is 32 bytes");
  const privateKey = createPrivateKey({
    key: concatBytes(PKCS8_X25519_PREFIX, raw),
    format: "der",
    type: "pkcs8",
  });
  return { privateKey, publicKey: noisePublicKey(privateKey) };
}

function noisePublicKey(privateKey: KeyObject): Uint8Array {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("the X25519 key has no public part");
  return fromBase64url(jwk.x);
}

function noiseDh(privateKey: KeyObject, publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== NOISE_KEY_BYTES) throw new Error("an X25519 public key is 32 bytes");
  const peer = createPublicKey({
    key: { kty: "OKP", crv: "X25519", x: base64url(publicKey) },
    format: "jwk",
  });
  return new Uint8Array(diffieHellman({ privateKey, publicKey: peer }));
}

function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(data).digest());
}

function hkdf(chainingKey: Uint8Array, input: Uint8Array, outputs: 2 | 3): readonly Uint8Array[] {
  const expanded = new Uint8Array(hkdfSync("sha256", input, chainingKey, EMPTY, outputs * NOISE_KEY_BYTES));
  const keys: Uint8Array[] = [];
  for (let index = 0; index < outputs; index += 1) {
    keys.push(expanded.subarray(index * NOISE_KEY_BYTES, (index + 1) * NOISE_KEY_BYTES));
  }
  return keys;
}

function nonceBytes(nonce: bigint): Uint8Array {
  const out = new Uint8Array(12);
  new DataView(out.buffer).setBigUint64(4, nonce, true);
  return out;
}

function seal(key: Uint8Array, nonce: bigint, associatedData: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const cipher = createCipheriv("chacha20-poly1305", key, nonceBytes(nonce), { authTagLength: NOISE_TAG_BYTES });
  cipher.setAAD(associatedData, { plaintextLength: plaintext.length });
  return concatBytes(cipher.update(plaintext), cipher.final(), cipher.getAuthTag());
}

function open(key: Uint8Array, nonce: bigint, associatedData: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  if (ciphertext.length < NOISE_TAG_BYTES) throw new Error("noise: a ciphertext is shorter than its tag");
  const body = ciphertext.subarray(0, ciphertext.length - NOISE_TAG_BYTES);
  const decipher = createDecipheriv("chacha20-poly1305", key, nonceBytes(nonce), { authTagLength: NOISE_TAG_BYTES });
  decipher.setAAD(associatedData, { plaintextLength: body.length });
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - NOISE_TAG_BYTES));
  try {
    return concatBytes(decipher.update(body), decipher.final());
  } catch {
    throw new Error("noise: authentication failed");
  }
}

class NoiseCipherState {
  #key: Uint8Array | null;
  #nonce: bigint;

  constructor(key: Uint8Array | null = null) {
    this.#key = key;
    this.#nonce = 0n;
  }

  get hasKey(): boolean {
    return this.#key !== null;
  }

  get nonce(): bigint {
    return this.#nonce;
  }

  set nonce(value: bigint) {
    this.#nonce = value;
  }

  encrypt(associatedData: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (this.#key === null) return plaintext;
    const ciphertext = seal(this.#key, this.#nonce, associatedData, plaintext);
    this.#nonce += 1n;
    return ciphertext;
  }

  decrypt(associatedData: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (this.#key === null) return ciphertext;
    const plaintext = open(this.#key, this.#nonce, associatedData, ciphertext);
    this.#nonce += 1n;
    return plaintext;
  }

  rekey(): void {
    if (this.#key === null) return;
    this.#key = seal(this.#key, 0xffff_ffff_ffff_ffffn, EMPTY, new Uint8Array(NOISE_KEY_BYTES)).subarray(0, NOISE_KEY_BYTES);
  }
}

class NoiseSymmetricState {
  #chainingKey: Uint8Array;
  #hash: Uint8Array;
  #cipher = new NoiseCipherState();

  constructor(protocolName: Uint8Array) {
    const initial = protocolName.length <= 32
      ? concatBytes(protocolName, new Uint8Array(32 - protocolName.length))
      : sha256(protocolName);
    this.#chainingKey = initial;
    this.#hash = initial;
  }

  get chainingKey(): Uint8Array {
    return this.#chainingKey;
  }

  get handshakeHash(): Uint8Array {
    return this.#hash;
  }

  get hasKey(): boolean {
    return this.#cipher.hasKey;
  }

  mixHash(data: Uint8Array): void {
    this.#hash = sha256(concatBytes(this.#hash, data));
  }

  mixKey(input: Uint8Array): void {
    const keys = hkdf(this.#chainingKey, input, 2);
    const chainingKey = keys[0];
    const cipherKey = keys[1];
    if (chainingKey === undefined || cipherKey === undefined) throw new Error("noise: HKDF failed");
    this.#chainingKey = chainingKey;
    this.#cipher = new NoiseCipherState(cipherKey);
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ciphertext = this.#cipher.encrypt(this.#hash, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const plaintext = this.#cipher.decrypt(this.#hash, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split(): readonly [NoiseCipherState, NoiseCipherState] {
    const keys = hkdf(this.#chainingKey, EMPTY, 2);
    const first = keys[0];
    const second = keys[1];
    if (first === undefined || second === undefined) throw new Error("noise: HKDF failed");
    return [new NoiseCipherState(first), new NoiseCipherState(second)];
  }
}

type Token = "e" | "s" | "ee" | "es" | "se";

const XX_PATTERN: readonly (readonly Token[])[] = [
  ["e"],
  ["e", "ee", "s", "es"],
  ["s", "se"],
];

interface NoiseHandshakeOptions {
  readonly initiator: boolean;
  readonly prologue: Uint8Array;
  readonly staticKey: NoiseKeypair;
  readonly ephemeralKey?: NoiseKeypair;
}

export class NoiseHandshake {
  readonly #initiator: boolean;
  readonly #symmetric: NoiseSymmetricState;
  readonly #static: NoiseKeypair;
  readonly #ephemeralFactory: () => NoiseKeypair;
  #ephemeral: NoiseKeypair | null = null;
  #remoteStatic: Uint8Array | null = null;
  #remoteEphemeral: Uint8Array | null = null;
  #message = 0;
  #complete = false;

  constructor(options: NoiseHandshakeOptions) {
    this.#initiator = options.initiator;
    this.#static = options.staticKey;
    this.#symmetric = new NoiseSymmetricState(utf8(NOISE_PROTOCOL_NAME));
    this.#symmetric.mixHash(options.prologue);
    const fixed = options.ephemeralKey;
    this.#ephemeralFactory = fixed === undefined ? generateNoiseKeypair : () => fixed;
  }

  get complete(): boolean {
    return this.#complete;
  }

  get remoteStatic(): Uint8Array | null {
    return this.#remoteStatic;
  }

  get handshakeHash(): Uint8Array {
    return this.#symmetric.handshakeHash;
  }

  get chainingKey(): Uint8Array {
    return this.#symmetric.chainingKey;
  }

  writeMessage(payload: Uint8Array): Uint8Array {
    const pattern = XX_PATTERN[this.#message];
    if (pattern === undefined || this.#complete) throw new Error("noise: the handshake has no message to write");
    const parts: Uint8Array[] = [];
    for (const token of pattern) {
      switch (token) {
        case "e": {
          const ephemeral = this.#ephemeralFactory();
          this.#ephemeral = ephemeral;
          parts.push(ephemeral.publicKey);
          this.#symmetric.mixHash(ephemeral.publicKey);
          break;
        }
        case "s":
          parts.push(this.#symmetric.encryptAndHash(this.#static.publicKey));
          break;
        case "ee":
          this.#symmetric.mixKey(this.#dh(this.#ephemeral, this.#remoteEphemeral));
          break;
        case "es":
          this.#symmetric.mixKey(
            this.#initiator
              ? this.#dh(this.#ephemeral, this.#remoteStatic)
              : this.#dh(this.#static, this.#remoteEphemeral),
          );
          break;
        case "se":
          this.#symmetric.mixKey(
            this.#initiator
              ? this.#dh(this.#static, this.#remoteEphemeral)
              : this.#dh(this.#ephemeral, this.#remoteStatic),
          );
          break;
      }
    }
    parts.push(this.#symmetric.encryptAndHash(payload));
    this.#advance();
    return concatBytes(...parts);
  }

  readMessage(message: Uint8Array): Uint8Array {
    const pattern = XX_PATTERN[this.#message];
    if (pattern === undefined || this.#complete) throw new Error("noise: the handshake has no message to read");
    let offset = 0;
    const take = (length: number): Uint8Array => {
      if (offset + length > message.length) throw new Error("noise: a handshake message is truncated");
      const part = message.subarray(offset, offset + length);
      offset += length;
      return part;
    };
    for (const token of pattern) {
      switch (token) {
        case "e": {
          const ephemeral = take(NOISE_KEY_BYTES);
          this.#remoteEphemeral = ephemeral;
          this.#symmetric.mixHash(ephemeral);
          break;
        }
        case "s": {
          const length = this.#symmetric.hasKey ? NOISE_KEY_BYTES + NOISE_TAG_BYTES : NOISE_KEY_BYTES;
          this.#remoteStatic = this.#symmetric.decryptAndHash(take(length));
          break;
        }
        case "ee":
          this.#symmetric.mixKey(this.#dh(this.#ephemeral, this.#remoteEphemeral));
          break;
        case "es":
          this.#symmetric.mixKey(
            this.#initiator
              ? this.#dh(this.#ephemeral, this.#remoteStatic)
              : this.#dh(this.#static, this.#remoteEphemeral),
          );
          break;
        case "se":
          this.#symmetric.mixKey(
            this.#initiator
              ? this.#dh(this.#static, this.#remoteEphemeral)
              : this.#dh(this.#ephemeral, this.#remoteStatic),
          );
          break;
      }
    }
    const payload = this.#symmetric.decryptAndHash(message.subarray(offset));
    this.#advance();
    return payload;
  }

  split(): readonly [NoiseCipherState, NoiseCipherState] {
    if (!this.#complete) throw new Error("noise: the handshake is not complete");
    return this.#symmetric.split();
  }

  #advance(): void {
    this.#message += 1;
    if (this.#message === XX_PATTERN.length) this.#complete = true;
  }

  #dh(privateKey: NoiseKeypair | null, publicKey: Uint8Array | null): Uint8Array {
    if (privateKey === null || publicKey === null) throw new Error("noise: a DH key is missing");
    return noiseDh(privateKey.privateKey, publicKey);
  }
}

