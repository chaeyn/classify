import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NoiseHandshake, noiseKeypairFromPrivate } from "./noise.js";

interface VectorMessage {
  readonly payload: string;
  readonly ciphertext: string;
}

interface Vector {
  readonly name: string;
  readonly pattern: string;
  readonly dh: string;
  readonly cipher: string;
  readonly hash: string;
  readonly init_prologue: string;
  readonly init_static: string;
  readonly init_ephemeral: string;
  readonly resp_prologue: string;
  readonly resp_static: string;
  readonly resp_ephemeral: string;
  readonly handshake_hash: string | null;
  readonly messages: readonly VectorMessage[];
}

const file = JSON.parse(
  readFileSync(new URL("./vectors/noise-xx-25519-chachapoly-sha256.json", import.meta.url), "utf8"),
) as { readonly vectors: readonly Vector[] };

function hex(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "hex"));
}

function hexOf(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

const EMPTY = new Uint8Array(0);

describe("Noise_XX_25519_ChaChaPoly_SHA256 vectors", () => {
  for (const [index, vector] of file.vectors.entries()) {
    it(`matches published vector ${String(index + 1)}`, () => {
      expect(vector.name).toBe("Noise_XX_25519_ChaChaPoly_SHA256");
      expect(vector.pattern).toBe("XX");
      const initiator = new NoiseHandshake({
        initiator: true,
        prologue: hex(vector.init_prologue),
        staticKey: noiseKeypairFromPrivate(hex(vector.init_static)),
        ephemeralKey: noiseKeypairFromPrivate(hex(vector.init_ephemeral)),
      });
      const responder = new NoiseHandshake({
        initiator: false,
        prologue: hex(vector.resp_prologue),
        staticKey: noiseKeypairFromPrivate(hex(vector.resp_static)),
        ephemeralKey: noiseKeypairFromPrivate(hex(vector.resp_ephemeral)),
      });

      const handshakeMessages = 3;
      for (let at = 0; at < handshakeMessages; at += 1) {
        const message = vector.messages[at];
        if (message === undefined) throw new Error("vector is missing a handshake message");
        const payload = hex(message.payload);
        if (at % 2 === 0) {
          const ciphertext = initiator.writeMessage(payload);
          expect(hexOf(ciphertext)).toBe(message.ciphertext);
          expect(hexOf(responder.readMessage(ciphertext))).toBe(message.payload);
        } else {
          const ciphertext = responder.writeMessage(payload);
          expect(hexOf(ciphertext)).toBe(message.ciphertext);
          expect(hexOf(initiator.readMessage(ciphertext))).toBe(message.payload);
        }
      }
      expect(initiator.complete).toBe(true);
      expect(responder.complete).toBe(true);
      if (vector.handshake_hash !== null) {
        expect(hexOf(initiator.handshakeHash)).toBe(vector.handshake_hash);
        expect(hexOf(responder.handshakeHash)).toBe(vector.handshake_hash);
      }

      const [initiatorSend, initiatorReceive] = initiator.split();
      const [responderReceive, responderSend] = responder.split();
      for (let at = handshakeMessages; at < vector.messages.length; at += 1) {
        const message = vector.messages[at];
        if (message === undefined) throw new Error("vector is missing a transport message");
        const payload = hex(message.payload);
        const fromInitiator = (at - handshakeMessages) % 2 === 1;
        const sender = fromInitiator ? initiatorSend : responderSend;
        const receiver = fromInitiator ? responderReceive : initiatorReceive;
        const ciphertext = sender.encrypt(EMPTY, payload);
        expect(hexOf(ciphertext)).toBe(message.ciphertext);
        expect(hexOf(receiver.decrypt(EMPTY, ciphertext))).toBe(message.payload);
      }
    });
  }
});

describe("noise key handling", () => {
  it("derives the same public key for a raw X25519 private key", () => {
    const key = noiseKeypairFromPrivate(hex("e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1"));
    expect(key.publicKey).toHaveLength(32);
    expect(hexOf(key.publicKey)).not.toBe(hexOf(new Uint8Array(32)));
  });

  it("refuses a private key of the wrong length", () => {
    expect(() => noiseKeypairFromPrivate(new Uint8Array(31))).toThrow("32 bytes");
  });

  it("fails a handshake whose prologue names another server", () => {
    const initiator = new NoiseHandshake({
      initiator: true,
      prologue: new TextEncoder().encode("maru-connect-v1aaaaaaaaaaaaaaaaaaaaaaaaaa"),
      staticKey: noiseKeypairFromPrivate(hex(file.vectors[0]?.init_static ?? "")),
      ephemeralKey: noiseKeypairFromPrivate(hex(file.vectors[0]?.init_ephemeral ?? "")),
    });
    const responder = new NoiseHandshake({
      initiator: false,
      prologue: new TextEncoder().encode("maru-connect-v1bbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
      staticKey: noiseKeypairFromPrivate(hex(file.vectors[0]?.resp_static ?? "")),
      ephemeralKey: noiseKeypairFromPrivate(hex(file.vectors[0]?.resp_ephemeral ?? "")),
    });
    const first = initiator.writeMessage(new Uint8Array(0));
    responder.readMessage(first);
    const second = responder.writeMessage(new Uint8Array(0));
    expect(() => initiator.readMessage(second)).toThrow();
  });
});