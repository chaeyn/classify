# 0088. Connect: reach the main device by its key, sync terminal screens

- Status: proposed
- Milestone: public alpha (first run with no setup, PRODUCT.md §14)
- Issues: #1827 (terminal state sync), #1828 (key pairing and direct WebRTC), #1829 (encrypted relay), #1830 (measure, then move joined devices and files)
- Related: [ADR 0052](../adr/0052-connect-key-reach.md), spec [0027](0027-classify-server.md) §2.9 devices and §2.10 remote access, spec [0038](0038-main-device.md) (reach record, move), spec [0048](0048-joint-update.md) (feature lists)

## Goal

An app or a joined device reaches the main device from any network after one QR scan, with no tunnel, no port forward, and no VPS. Traffic is end-to-end encrypted on every new path. Remote terminals stay usable on slow and lossy links.

## Today

| Area | How it works | Where |
| --- | --- | --- |
| Reach | `address` (a `ws(s)` URL) or `ssh` (host and loopback port, through `ssh -L`) | `packages/protocol/src/model.ts` (`reach`), `packages/runner/src/forward.ts` |
| Server bind | Loopback only. TLS comes from a Cloudflare Tunnel or Tailscale | `apps/server/src/daemon/paths.ts` |
| Device keys | Ed25519. A joined device keeps PKCS8 PEM in `<data directory>/device.key` (0600). The desktop seals its key in the OS store | `apps/server/src/join/files.ts`, `apps/desktop/src/main/connection/device.ts` |
| Pairing | `maru device pair <name>` makes a 10-character code, valid 10 minutes. The peer posts `{ code, publicKey, name, kind }` to `/pair` | `apps/server/src/devices/pairing.ts`, `apps/server/src/join/pair.ts` |
| Auth | The server sends `challenge { nonce }`. The peer signs `maru-hello-v1:<nonce>`. The server has no key, so nothing authenticates the server | `packages/protocol/src/session.ts` |
| Joined link | Outbound WebSocket. Asks are JSON text frames. Back-off 1 s to 30 s | `apps/server/src/join/link.ts`, `apps/server/src/join/ask.ts` |
| Files | `device.pull` and `device.push` move 512 KiB base64 pieces, one ask each | `apps/server/src/devices/transfer.ts` |
| Terminal | A one-time ticket opens `/terminal/<ticket>`. Binary frames carry every pty chunk. JSON text frames carry resize and scroll. There is no resume and no backpressure | `apps/server/src/terminal/attach.ts`, `apps/server/src/terminal/tickets.ts` |
| Joined terminal | A `terminal.attach` ask with no timeout. Output comes back as base64 parts | `apps/server/src/terminal/remote.ts`, `apps/server/src/join/terminal-requests.ts` |
| Renderer | `ghostty-web` 0.4.0 in the desktop renderer | `apps/desktop/src/renderer/runs/terminal/useGhosttyTerminal.ts` |
| Features | `app.version` lists methods and events. A joined device reports `features.report { deviceRequests }` | `packages/protocol/src/features.ts`, `apps/server/src/protocol/dispatch.ts` |

No WebRTC, Noise, or terminal emulator library is in the repo today. Cloudflare Workers already live in `workers/`.

## Scope

| In | Out |
| --- | --- |
| A server identity key and the `key` reach | ssh devices. They keep ssh and ACP over ssh |
| Pairing by QR or link | Device-to-device routes. The primary still relays |
| A secure session (Noise) over WebRTC and over the relay | TURN servers, UPnP and NAT-PMP port mapping (open question 2) |
| Signaling and relay on one Cloudflare Worker, public and self-deployed | Mobile WebRTC (#1639 adds it on the same protocol) |
| Moving a session between paths | Inline images (sixel, kitty) and OSC 8 links in synced terminals |
| Terminal state sync with local echo prediction | Moving the main device while keeping key reaches (follow-up, rule in [Main device move](#main-device-move)) |
| Measurements and the cut-over of joined devices and files | Changing `minServer` |

## Threat model

**Assets.** Message content, terminal input and output, files, secrets sent to Workers on joined devices, and device private keys.

| Party | Can see | Cannot do |
| --- | --- | --- |
| Relay operator (Cloudflare, the project, or the person) | Server id, peer IP addresses, connect times, frame sizes, and timing | Read or change frames, pose as a server or a device, read SDP or ICE candidates |
| Network attacker (café Wi-Fi) | The same as the relay, plus which path is used | Read, change, or replay frames |
| STUN servers | Public IP addresses and ports | Anything else |
| Someone who sees the pairing QR within 10 minutes | Enough to pair a device, as with a code today | Pair after the code is used or expired |
| A stolen device | What that device holds | Keep access after **Revoke** |

A malicious relay can drop or delay traffic. The legacy path then still works when one is stored.

**Keys never leave a device.**

- `server.key` stays on the main device (0600). It is never sent, never in a backup archive, and never logged.
- Device keys stay where they are today.
- Noise static keys are X25519 keys made next to the Ed25519 key, with the same storage rules. Each peer signs `maru-connect-v1:<noise static public key>` with its Ed25519 key and sends the signature in the handshake payload.
- Ephemeral keys live for one handshake, so a stolen long-term key does not decrypt recorded sessions.

**Server authentication.** A peer paired by QR knows the server key from the QR. A peer that was paired before Connect learns the key from `connect.info` over its current path. That trust equals the trust the path has today. A key that differs from the stored one is a hard failure with "The key of `<server>` changed. Pair again." There is no silent fallback to another path.

## Design

### Layers

| Layer | What it is | New code |
| --- | --- | --- |
| 5. Protocol | Today's session, RPC, events, asks, and terminal frames. Unchanged except the terminal | `packages/protocol/src/session.ts` (unchanged), terminal frames (new) |
| 4. Streams | `ConnectStream`, a socket-like object (`send`, `close`, `onmessage`, `onclose`). `session.ts`, `attach.ts`, and `link.ts` accept it in place of a `ws` socket | `packages/protocol/src/connect/stream.ts` |
| 3. Channels | Five channels with priorities, multiplexed over one path | `packages/protocol/src/connect/mux.ts` |
| 2. Secure session | Noise XX handshake, per-channel keys, counters, and moving between paths | `packages/protocol/src/connect/noise.ts`, `session.ts` |
| 1. Paths | WebRTC data channels, the relay WebSocket, or the legacy reach | `apps/server/src/connect/`, `apps/desktop/src/main/connect/` |

The legacy `address` and `ssh` paths keep today's plain WebSocket and skip layers 2 and 3. Maru Server still binds loopback only. A new in-process component, `connect`, keeps the outbound relay sockets and the WebRTC peers, and hands each decrypted stream to the same handlers a loopback socket reaches.

### Identity and the `key` reach

- Maru Server makes `server.key` and its X25519 Noise key on first start, if they are missing. Making them again is a no-op.
- Server id: lowercase base32 of the first 16 bytes of SHA-256 of the Ed25519 public key (26 characters).
- `reach` gains `key: { server, publicKey, relays: string[] }`. `relays` holds `https` URLs, one or more.
- The app's stored file becomes version 3: `{ server: { reaches: Reach[], device, previous } }`. A version 2 file reads as `reaches: [reach]`. `join.json` gains `reaches` the same way.
- New method `connect.info` returns `{ server, publicKey, relays }`. A peer on a legacy path that sees `connect.info` in the feature list calls it once and adds the `key` reach to its stored reaches. The legacy reach stays as the last fallback.

### Pairing by key

1. `maru device pair <name>` and **Pair a phone** in Settings → Devices make the code as today. They also show a QR and a link: `maru://pair?s=<server>&k=<publicKey>&r=<relay>&c=<code>`. The app and CLI accept `classify://pair` with the same parts. Pair links also have an address shape, `classify://pair?u=<ws or wss URL>&c=<code>`, which pairs over a server address instead of a Connect key. Both shapes accept an optional `n=<device name>` and reject mixed shapes, credentials, fragments, and non-`ws`/`wss` addresses. `maru://pair` is accepted as an alias for both shapes. The desktop **Pair a phone** card asks for a device name (default `iPhone`, 1–64 characters) and an optional server address, prefilled when this app reaches the server by address. With an address it shows an address link and QR; empty, it reads `connect.info` and shows a Connect key link, noting that current phone builds need an address QR or a newer phone build. It draws the QR locally as SVG with `uqr` ([ADR 0062](../adr/0062-uqr-for-pairing-qr.md)), shows a live expiry countdown, and **New code** issues a fresh code. Codes and links are never logged.
2. The phone scans the QR. The desktop takes a clicked link from the OS or the pasted link, in Settings → Connection, Settings → Devices, and the **A computer that already runs Maru** card of first run (specs 0038 and 0087). A joined device runs `maru join <link>`.
3. The peer opens a relay session (below) and checks the server's identity against `k`.
4. Inside the session, before `hello`, the peer sends the body of today's `POST /pair` as a `pair` frame on the control channel. The server checks the code as `/pair` does. The session accepts nothing else until `pair` or `hello` succeeds.
5. The peer saves the `key` reach after its first `hello` succeeds, as spec 0038 does for the other kinds.

### Secure session

- **Handshake.** `Noise_XX_25519_ChaChaPoly_SHA256`. The prologue is `maru-connect-v1` plus the server id, so a handshake meant for one server fails on another. The client starts it. Each handshake payload carries the Ed25519 public key and the binding signature. The server accepts an unknown client key only for a `pair` frame. Otherwise the key must be an unrevoked device.
- **Keys per channel.** After the handshake both sides derive one key per channel and direction with HKDF-SHA256 from the final chaining key, with the info `maru-connect-v1 <c2s|s2c> <channel>`.
- **Frame.** `channel (1 byte) | counter (8 bytes, big-endian) | ChaCha20-Poly1305 ciphertext and tag`. The nonce is 4 zero bytes plus the counter. The channel byte is the associated data.
- **Replay.** Reliable channels accept only the next counter and drop lower ones as duplicates. The unordered channel accepts a counter once, inside a window of 1024.
- **Session id.** 16 random bytes from the server after the handshake. A new path attaches to a session by sending the id and an encrypted `attach` frame. The receiver accepts the path only when that frame decrypts.
- **Resend.** Each side keeps its unacknowledged reliable frames, up to 8 MiB. The receiver sends a cumulative ack every 100 ms or every 64 frames. When the session moves to another path, the sender resends everything unacknowledged on the new path. When the buffer passes 8 MiB, the session resets and the peer reconnects with a new `hello`, as a `reset` does today.
- **Rekey.** A session reconnects with a new handshake after 24 hours or 2^32 frames on any channel.
- The handshake runs inside the WebRTC data channels too, so the DTLS fingerprint needs no separate binding. SDP only ever travels inside an established session.

### Channels

| Id | Name | Delivery | Carries | Priority |
| --- | --- | --- | --- | --- |
| 0 | control | reliable, ordered | `pair`, `hello`, RPC, events, asks, acks | 1 (highest) |
| 1 | terminal | reliable, ordered | Terminal open, input, resize, scroll, screen acks, screen frames over 16 KiB, OSC 52 and bell events | 2 |
| 2 | screen | unordered, no resend | Screen diffs of 16 KiB or less | 2 |
| 3 | files | reliable, ordered | `device.pull` and `device.push` pieces of 64 KiB, binary | 3 (lowest) |
| 4 | signal | reliable, ordered | SDP and ICE candidates | 1 |

- On WebRTC each channel is its own data channel, opened with `negotiated: true` and the id above, so opening one costs no round trip. `screen` uses `ordered: false, maxRetransmits: 0`. The sender waits for the file data channel's buffered amount to drain before sending the next `files` piece, so control frames are not queued behind a file burst.
- On the relay all channels share one WebSocket. The sender writes by priority. For each terminal, `screen` keeps only the newest pending frame and drops older ones. `files` yields after every piece, so chat and terminals go first.
- Each terminal open on channel 1 names a stream number. Frames on channels 1 and 2 carry it.

### Relay and signaling

`workers/relay` is one Cloudflare Worker with one Durable Object class, `Rendezvous`, keyed by server id.

- **Server socket.** The `connect` component keeps one outbound WebSocket to every relay in `relays`. On connect the Durable Object sends a nonce. The server signs it with `server.key`, and the Durable Object checks that the key hashes to the server id. Then it accepts the socket. Only the key holder can register as a server.
- **Client sockets.** A client connects to `/s/<server>`. The Durable Object forwards each binary message between the client and the server's socket, tagged with a 4-byte client number. It never parses the payload.
- **Hibernation.** The Durable Object uses the WebSocket Hibernation API and `setWebSocketAutoResponse` for keepalive, so idle sockets cost no duration.
- **Signaling.** WebRTC offers, answers, and ICE candidates go on channel 4 of a relay session. The relay sees only ciphertext.
- **Limits.** The relay closes a socket with code `4429` when Cloudflare refuses work for the daily limit, with the reset time in the reason. On the public relay it caps relayed traffic per server id at 60 minutes of awake time a day. Handshakes and signaling do not count toward that cap.
- **Self-deploy.** `maru relay deploy` runs the pinned `wrangler` from the server install on the person's Cloudflare account (`wrangler login` first). It prints the URL. `maru relay add <url>` and `maru relay remove <url>` edit `relays`. The server registers with every listed relay, and peers learn the list from `connect.info`. To switch relays, add the new one, wait until peers have it, and then remove the old one. A self-deployed relay can set `ALLOWED_SERVERS` to accept only listed server ids.
- The public relay is `relay.maru.chaeyn.com`. It is the default in `relays` for a new install.

### Cloudflare free-plan limits

Numbers are from the Cloudflare docs read on 2026-12-15 ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)). Phase 4 checks them again against a real account.

| Limit | Free plan | What it means for the relay |
| --- | --- | --- |
| Worker requests | 100,000 a day | Each WebSocket upgrade is one request. Messages are not |
| Worker CPU | 10 ms per invocation | The Worker only routes the upgrade to the Durable Object |
| Durable Object requests | 100,000 a day, WebSocket messages included | Incoming messages count 20 to 1, so about 2,000,000 incoming messages a day. Outgoing messages and protocol pings are free |
| Durable Object duration | 13,000 GB-s a day, billed at 128 MB | About 104,000 s, or 28.9 hours, of awake object time a day for the whole account. A hibernated object costs nothing |
| Message size | 32 MiB received | Never reached. Frames stay at 64 KiB or less |
| Storage | 5 GB, SQLite-backed objects only | The relay stores nothing |
| Reset | 00:00 UTC | Over a limit, calls fail until the reset |

Budget for one relayed session:

- A terminal on the relay sends at most 20 screen frames a second, batched with chat events, so at most 72,000 messages and 3,600 requests an hour.
- One hour awake costs 3,600 s × 0.125 GB = 450 GB-s.
- The duration limit therefore binds first, at about 28.9 relayed hours a day for each Cloudflare account.
- A person's own relay covers a full day of one person's relayed use.
- The public relay is shared by everyone. It is sized for handshakes, signaling, and short fallback sessions. That sizing is the reason for the 60-minute cap per server id.

### Path order

At connect a peer starts all of these at once:

1. A relay session to every relay in the `key` reach. The first session to finish its handshake wins, and the others close.
2. The legacy reach, when one is stored.
3. After the relay session is up, WebRTC: an offer over channel 4, ICE with host candidates (LAN) and server-reflexive candidates from `stun:stun.cloudflare.com:3478` and `stun:stun.l.google.com:19302`.

The order is direct WebRTC (rank 1), then relay (rank 2), then legacy (rank 3). Traffic uses the best-ranked path that is up. When a better path finishes one ping, the session moves to it and resends unacknowledged frames there. Phase 7 may change the ranks from measurements, in one constant.

The client keeps the relay socket open while direct is in use. It hibernates and costs nothing, and ICE restart needs it.

### Failure and fallback

| Event | Behavior |
| --- | --- |
| Hole punching fails | Stay on the relay. Retry ICE after a network change or every 5 minutes |
| A path goes away (transport closes, a write fails, a ping times out, or an interface changes) | Both peers ping the active path every second. A path drops when no pong returns within max(3 × smoothed RTT, 300 ms), or max(3 × smoothed RTT, 1,500 ms) on a relay path. A relay path is stale after two missed pings and stays usable while it is the only path, up to a 30 s stale limit; a stalled path with a better alternative drops at once. An interface change probes the active path at once and also attaches a new relay path to the existing session while ICE restarts, so traffic and signaling use the new relay path without waiting for the probe timeout. Drop a lost path, tell the peer over a remaining path to drop the matching path too, resend unacknowledged frames, and move to the best remaining path. The server keeps a session for 30 s after its last path drops so a relay path can attach, and closes it if no path returns. A relay link tombstones closed client ids for 60 s so late frames do not open a new stream, and sends one close frame for late frames. A key reach with no relay path redials every relay in parallel at once with a 3 s open timeout; a key handshake times out after 5 s. Failed opens retry with back-off (200 ms doubling to 1 s while a network watch run is active, otherwise up to 30 s, 20% jitter). The network signature ignores internal and link-local addresses and coalesces bursts with a 250 ms debounce. A network change cancels an in-flight dial, handshake, or relay attach and starts a new one, and resets the retry count. Target: traffic again within 1 s |
| Relay unreachable | Use the legacy reach when one is stored. Otherwise retry with today's back-off (1 s doubling to 30 s, 20% jitter) and show "Can't reach the relay" in the connection status |
| Relay closes with `4429` | Keep a direct path that is up. With no other path, show the `showToast` notice "The relay reached its daily free limit. It resets at `<local time>`." with **Use my own relay**, which shows `maru relay deploy` |
| The server key differs | Stop. Show "The key of `<server>` changed. Pair again." Try no other path |
| Device revoked or unknown | The server closes the session with `4403`, as today |
| The Durable Object restarts | Both ends reconnect with back-off and attach to their session again. Unacknowledged frames are resent |
| Resend buffer over 8 MiB | Reset the session. The peer sends a new `hello` and the server sends a `reset`, as today |

### Terminal state sync

**Server.** Each attached viewer gets an `@xterm/headless` terminal with the client's size and no scrollback. tmux keeps the scrollback. The pty output that `attach.ts` sends today goes into the emulator instead. A state is the grid, cursor, modes, and title, numbered 1, 2, 3, and so on.

**Frames.** Binary, version 1:

- `screen { stream, state, base, echoAck, ops }`. `base` is the state the client acknowledged, or 0 for a full frame. Ops: `size`, `cursor` (position, visibility, shape), `modes` (alternate screen, application cursor keys, bracketed paste, mouse tracking and encoding, focus events), `title`, `rows` (a row index and runs of cells with attributes), `scroll` (shift a region by n rows, so a scroll sends one new row), and `bell`. A frame over 256 bytes is compressed with deflate-raw.
- `ack { stream, state }` from the client.
- `input { stream, seq, bytes }` from the client.

**Rules.**

- The server keeps the last acknowledged grid and diffs the current grid against it by row hash. An ack older than the kept grid gets a full frame.
- The server sends only the newest state. The interval is the smoothed RTT ÷ 2, clamped to 16 ms through 250 ms, and never under 50 ms on the relay. A frame is sent when the state changed and the interval has passed.
- A lost diff is not resent. When no ack comes within 2 × smoothed RTT + 50 ms, the server sends the newest state against the last ack again.
- `echoAck` is the highest input `seq` written to the pty at least 50 ms before the state was taken.

**Client.** The desktop main process keeps the same screen model. It applies frames, acknowledges them, and writes the changed rows and modes to `ghostty-web` as VT sequences. The renderer is unchanged.

**Local echo prediction**, after mosh:

- Typed printable characters are drawn at once at the predicted cursor.
- Predictions show only while the smoothed RTT is over 30 ms. They stop below 20 ms.
- Unconfirmed predictions are underlined while the smoothed RTT is over 80 ms. Underlining stops below 50 ms.
- An epoch starts at attach, after Enter, after a control or cursor key, and after a wrong prediction. The predictions of an epoch show only after the server confirms one of them. A password prompt never echoes, so its characters never show.
- A prediction whose `seq` is at or below `echoAck` and that does not match the server cell is wrong. The client drops all predictions and draws the server state.

**Paths.** On today's terminal WebSocket the same frames are binary messages. The client opens state mode with the new method `terminal.openState`, which returns a ticket like `terminal.open`. Over Connect, terminals use state mode only. Diffs go on channel 2, and the rest goes on channel 1.

**Joined devices.** The joined device keeps sending pty output to the primary over its link. The primary runs the emulator. The slow hop is usually the one from the app to the primary. Running the emulator on the joined device is a later step.

### Main device move

A `key` reach names the server key, so a moved main device (spec 0038) has a new key. The rule for the follow-up: the target makes its own `server.key` at `maru primary prepare`. At hand-over the source signs `maru-server-move-v1:<new public key>`. Online peers get it with `primary.moved`. The retired daemon answers on the old server id with the signed record until `keepUntil`. A peer accepts the new key only with a valid signature from the old one. Until that follow-up ships, a move shows "Pair this device again after the move" for each peer whose only reach is `key`.

## Compatibility

Nothing raises `minServer` or `minDesktop`. Each new piece is a feature in the lists of spec 0048.

| Peers | Result |
| --- | --- |
| New app, old server | No `connect.info` or `terminal.openState` in the list. The app uses `address` or `ssh` and the raw terminal. **Add device by QR** shows the `UpdateNeeded` notice |
| Old app, new server | The loopback WebSocket, `/pair`, and the raw terminal work as today |
| New primary, old joined daemon | The link stays on its legacy reach. Asks, pull, and push work as today |
| Old primary, new joined daemon | No `connect.info`. The daemon keeps its legacy reach |
| New peers paired before Connect | They add the `key` reach from `connect.info` and keep the legacy reach last. No new pairing |
| A server with no reachable relay | Peers use the legacy reach |

A joined device reaches new device requests only through `deviceAsks`, as today. Over Connect the link carries the same asks on channel 0.

## Measurement plan (#1830)

Write down the decision before running. The decision is whether joined devices and files move to the `key` reach by default.

- **Harness.** `scripts/connect-bench.mjs` drives a built server and a headless client over a chosen path and prints JSON. It reruns the same scenarios from a script, so anyone can repeat a run.
- **Paths.** LAN direct (WebRTC host candidates), Tailscale (today's `address` reach), direct WebRTC (server-reflexive candidates), and the relay.
- **Networks.** Home Wi-Fi, an LTE hotspot, and a network that blocks UDP (school Wi-Fi). The machines are synthetic `test-box` names in the report.
- **Metrics.** First connect, reconnect, RPC RTT p50 and p95, time to the first streamed token on a fake model, keystroke-to-screen time, bytes per full TUI redraw (fixture below), 100 MB file throughput, chat token gap p95 during a 100 MB transfer, Wi-Fi to LTE recovery, hole-punching success rate per network, and relay messages and awake seconds per hour of use.
- **Runs.** 20 runs per path and network, with p50, p95, and the spread. Each number keeps its run count, its spread, and what limited it, per the benchmark checklist.
- **Lab subset.** The same harness runs on Linux network namespaces with `tc netem` (150 ms delay, 5% loss), so CI-style numbers repeat without real networks.
- **Report.** `docs/perf/2027-01-connect.md`, with the key numbers added to the perf baselines (#1655).

**Cut-over rules.** Joined devices and file transfer use the `key` reach first when all of these hold:

1. A `key` reach connects on all three networks. The UDP-blocking network uses the relay.
2. Direct RPC RTT p50 is within 2 ms or 10% of Tailscale on the same network, whichever is larger. p95 is at most 20% worse.
3. Wi-Fi to LTE recovery p95 is 2 s or less.
4. Direct 100 MB throughput is at least 80% of Tailscale. The chat token gap p95 during the transfer grows by 20% or less.
5. A day of one heavy user (8 hours of terminal and chat on the relay) uses under 50% of a self-deployed relay's daily limits.

A rule that fails keeps the legacy reach first for that device kind, and the report links an issue for the gap. The legacy reach is never removed. It stays the fallback and the path for old peers.

## Test plan

- **Noise.** The handshake passes the published Noise test vectors for `Noise_XX_25519_ChaChaPoly_SHA256`. The vectors file is vendored with a `docs/PROVENANCE.md` row. Tests cover a binding signature from the wrong key, a wrong server id in the prologue, a replayed frame, a reordered frame on a reliable channel, and a window miss on the unordered channel.
- **Session.** An in-memory pair of paths with drop and delay. Tests move a session mid-transfer with no lost or duplicated reliable frame, reset past 8 MiB, and refuse an `attach` with the wrong key.
- **Relay.** Tests run against `wrangler dev` (local workerd). They cover server registration with a good key and a bad key, client forwarding, the `4429` close, hibernation keepalive, and a logging relay that records every byte, with a check that no marker string from the plaintext appears.
- **Pairing.** A pairing link pairs a joined device and an app through a local relay. A wrong `k` fails, an expired code fails, and a used code fails.
- **WebRTC.** Two `node-datachannel` peers in network namespaces. Tests cover direct takeover from the relay, ICE restart after an address change, and UDP blocked staying on the relay.
- **Terminal.** A generator script, `scripts/terminal-fixture.mjs`, writes synthetic full-screen redraw and scroll recordings. Tests replay them through the emulator and the client model and check that the screens match at every acknowledged state. Other tests cover frame skipping, resend after no ack, 5% loss with no stall over 500 ms, prediction confirm and correct, the password epoch, and an old client on the raw stream.
- **Old peers.** Each row of [Compatibility](#compatibility) has a test with the feature removed from the list.
- **End to end.** `npm run e2e:terminal` in raw mode and state mode. `npm run e2e:get-started` pairs by link through a local relay.
- **UI.** `npm run ui:audit` with the device row path states and the relay limit notice added to `STATES`.

## Phases

One PR per phase, in this order. Each phase lands on its own and ends in a check. A Worker takes the next phase only after the previous PR is merged. Phases 1 to 3 do not depend on phases 4 to 8, so two Workers can run the two lines in parallel.

| # | Issue | Depends on | Change | Done when |
| --- | --- | --- | --- | --- |
| 1 | #1827 | none | The terminal state library in `packages/protocol/src/terminal-state/`: screen model, diff, apply, binary encoding, and `scripts/terminal-fixture.mjs` with its recordings | Replaying both fixtures gives the same screen on both sides at every state. A test prints raw bytes and frame bytes, and frame bytes are at most 20% of raw for the redraw fixture |
| 2 | #1827 | 1 | `terminal.openState`, a headless emulator per viewer, acks, pacing, and resend, over today's terminal WebSocket. The desktop renders the model into `ghostty-web` | `npm run e2e:terminal` passes in both modes. With 5% loss and 150 ms delay, the screen never stalls over 500 ms and matches the server within 1 s after output stops. An old client gets the raw stream |
| 3 | #1827 | 2 | Local echo prediction with epochs and underlines | At 150 ms delay a typed character shows within one frame at a shell prompt. A wrong prediction is corrected. A password prompt shows nothing |
| 4 | #1828, #1829 | none | `server.key` and the Noise key, `connect.info`, Noise XX with identity binding, per-channel keys, frames, resend, and the channel mux, over in-memory paths only | Noise test vectors pass. The session tests in the test plan pass. `connect.info` is in the feature list, and an old client ignores it |
| 5 | #1829 | 4 | `workers/relay` with `Rendezvous`, server registration, forwarding, hibernation, the `4429` close, the public relay config, and `maru relay deploy`, `add`, and `remove`. The server keeps its relay sockets | Relay tests pass on `wrangler dev`. The logging relay test finds no plaintext. `maru relay deploy` works on a fresh free account (manual, noted in the PR) |
| 6 | #1828 | 5 | The `key` reach, version 3 stored files, pairing by QR and link, `maru join <link>`, and the app and the joined daemon connecting through a relay session with today's protocol on channel 0 | `npm run e2e:get-started` pairs by link through a local relay with no URL typed. A peer paired before Connect adds the `key` reach from `connect.info` |
| 7 | #1828 | 6 | `node-datachannel` in the server, the joined daemon, and the desktop main process. WebRTC over channel 4, the path race and ranks, ICE restart, and channels 2 and 3 on data channels. Start with a prototype commit that checks the packaged mac app loads `node-datachannel`. Stop and report if it fails | The WebRTC tests pass. The packaged mac app connects directly. A 100 MB pull does not slow a streamed chat in the session test |
| 8 | #1829 | 7 | The device row shows the active path and RTT ("Direct, 12 ms", "Relay, 48 ms", "Tailscale address, 20 ms"). The relay limit notice. `docs/design/components-settings-terminals.md` updated | `npm run ui:audit` reviewed with the new states. The notice uses `showToast` |
| 9 | #1830 | 8 | `scripts/connect-bench.mjs`, the lab subset, and the report on three networks | `docs/perf/2027-01-connect.md` has all four paths on three networks, with run counts and spreads |
| 10 | #1830 | 9 | Joined links over Connect, `device.pull` and `device.push` on channel 3 in binary pieces, and the ranks from the report | The cut-over rules hold in the report, or the report names the failed rule and the legacy reach stays first. A joined device paired by link connects by server key with no URL |

## Open questions

1. A Tailscale user sits on the relay for about a second before direct comes up, even when Tailscale is faster. Phase 9 numbers decide whether the legacy path should outrank the relay when its RTT is lower.
2. Some strict NATs fail both hole punching and UDP. They then depend on the relay quota. UPnP and NAT-PMP mapping on the server, or Cloudflare Realtime TURN ($0.05 per GB, no free allowance found), are candidates after phase 9.
3. Whether the public relay's 60-minute cap per server id is right. Phase 9 measures real awake time per user.
4. Running the terminal emulator on the joined device, so the primary relays diffs instead of bytes.
