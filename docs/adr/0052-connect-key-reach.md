# 0052. Devices reach the main device by its key, over WebRTC or a Cloudflare relay that sees only ciphertext

- Status: proposed
- Date: 2026-12-15
- Issues: #1827, #1828, #1829, #1830
- Related: spec [0088](../specs/0088-connect.md) (Connect), spec [0027](../specs/0027-classify-server.md) §2.9 and §2.10, spec [0038](../specs/0038-main-device.md), spec [0048](../specs/0048-joint-update.md)

## Context

An app or a joined device reaches Maru Server only by a `ws(s)` address or an ssh port forward (`reach` in `packages/protocol/src/model.ts`). Away from home that needs Tailscale, a Cloudflare Tunnel, or an open port. Maru is open source and must work for anyone with no setup and no VPS (decision 2026-12-14).

Spec 0027 §7 listed "a cloud account, relay, and WebRTC to link one person's devices" as something Maru Server avoids. Spec 0038 left "a server identity key" out of scope. Today the server is not authenticated by any key. The device signs a hello nonce, and the tunnel's TLS is the only check on the server.

The remote terminal streams every pty byte (`apps/server/src/terminal/attach.ts`) over TCP, so one lost segment stalls the screen and a slow link queues stale redraws.

## Decision

1. **The main device has an identity key.** Maru Server makes an Ed25519 key at `<data directory>/server.key` (mode 0600) on first start. The server id is the first 16 bytes of the SHA-256 of the public key, in lowercase base32. The private key never leaves the machine.
2. **A new reach kind, `key`.** `{ kind: "key", server, publicKey, relays }`. It is paired by a QR code or a link that carries the key, the relays, and a pairing code. `address` and `ssh` stay.
3. **One secure session over every new path.** Peers run `Noise_XX_25519_ChaChaPoly_SHA256`. Each side binds its Noise static key to its existing Ed25519 device key with a signature in the handshake payload, as libp2p's Noise handshake does. Every frame is encrypted end to end, whatever carries it. The crypto uses `node:crypto` only, with no new crypto dependency.
4. **The relay and the signaling are one Cloudflare Worker.** One Durable Object per server id pairs the server's outbound WebSocket with client WebSockets on port 443 and forwards ciphertext. WebRTC offers, answers, and ICE candidates travel inside the secure session over the relay. The relay never sees them. It runs on the Cloudflare free plan, as a public relay from the project and as a relay anyone can deploy with `maru relay deploy`.
5. **Path order.** Direct WebRTC first, the relay second, the stored `address` or `ssh` reach last. A session moves between paths without a new handshake and without losing reliable frames.
6. **WebRTC in Node through `node-datachannel`**, in Maru Server, the joined daemon, and the desktop main process. Mobile (#1639) uses `react-native-webrtc` later.
7. **The terminal syncs screen state, not bytes.** The server keeps a headless emulator per attached viewer and sends diffs against the last state the client acknowledged, mosh style. The client keeps the same screen model, draws it into `ghostty-web`, and predicts local echo.
8. **Devices still never route to each other.** The primary relays between devices, as spec 0027 §2.9 says. ssh devices keep ssh.

## Consequences

- A person pairs a phone or a laptop by scanning one QR and needs no tunnel, no port forward, and no VPS.
- The relay operator (Cloudflare, the project, or the person) sees the server id, IP addresses, timing, and sizes. It cannot read or change content, and it cannot pose as a server or a device. A malicious relay can drop traffic.
- The public relay shares one free-plan quota among all users. It carries signaling and short relayed sessions. Heavy relayed use needs a person's own relay. Spec 0088 gives the numbers.
- The repo gains a native dependency (`node-datachannel`) in the server and the desktop app, a relay under `workers/relay`, and a Noise implementation that must pass the published Noise test vectors.
- The spec 0027 §7 line about avoiding a relay and WebRTC and the spec 0038 non-goal about a server identity key are reversed by this ADR.
- An app or a joined device that is already paired learns the key over its current path. That gives the key the same trust as the path it came over, which is the trust it has today.
