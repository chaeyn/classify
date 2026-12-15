# Connect path measurements, January 2027

Issues #1830, #1828, and #1829, spec [0088](../specs/0088-connect.md), [ADR 0052](../adr/0052-connect-key-reach.md). This report covers spec 0088 phase 9: the four paths (LAN direct, Tailscale or another legacy `address` reach, direct WebRTC, and the relay), the lab subset at 150 ms delay and 5% loss, and the cut-over rules in "Measurement plan (#1830)".

## Decision before running

The cut-over moves joined devices and files to the `key` reach by default only when all five cut-over rules hold. They do not hold:

1. **Rule 1 (connect on all three networks):** not run yet for the LTE hotspot and the UDP-blocking school Wi-Fi. The relay and a direct WebRTC path connect on the measured networks, including a remote Wi-Fi network.
2. **Rule 2 (direct RPC RTT near Tailscale):** fails on the measured remote Wi-Fi network. Direct RPC RTT p50 is 15.27 ms against 10.29 ms over the Tailscale address reach (+48%, over the 2 ms allowance), and p95 is 94.72 ms against 78.20 ms (+21.1%, over the 20% allowance).
3. **Rule 3 (Wi-Fi to LTE recovery):** not run yet. The harness has no network-change scenario.
4. **Rule 4 (direct 100 MB throughput and chat gap growth):** not measured for direct. The headless bench client answers `device.pull` with a 512 KiB base64 JSON chunk on channel 0, which exceeds the WebRTC data channel message limit (the direct run reports a timeout after the client drops the reply). On the measured remote Wi-Fi network, chat token gap p95 during a 10 MB Tailscale pull grew by 54.6% (24.18 ms to 37.38 ms), over the 20% allowance.
5. **Rule 5 (a heavy relay day under 50% of a self-deployed relay's limits):** passes the measured 60 s relay window: 110,842 messages per hour at 20 streamed deltas/s. Scaling that window to 8 hours gives 886,736 messages, 44,337 Durable Object requests (44.3% of the 100,000 daily limit), and 3,600 GB-s of awake duration (27.7% of the 13,000 GB-s daily limit). This is a single 60 s window and does not by itself pass the other four rules.

The cut-over therefore does not apply. `PATH_CUTOVER.joinedLinks` is `false` in `packages/protocol/src/connect/session.ts`, so a joined device that has both a legacy reach and a `key` reach keeps the legacy reach first. A device paired by link has only the `key` reach and connects by server key. Files ride the active link: over a Connect session, `device.pull` and `device.push` pieces travel on channel 3 in 64 KiB binary frames when both peers support it; on the legacy path they stay base64 JSON on channel 0.

The open gaps are tracked in [#2004](https://github.com/chaeyn/maru/issues/2004).

## Method

- **Harness.** `scripts/connect-bench.mjs` starts a built Maru Server, pairs a synthetic `test-box` device with a fresh Ed25519 and X25519 key, and drives a headless client over `--path address`, `--path relay`, or `--path direct` (`--ice host` or `--ice stun`). It prints JSON. `--local-relay` starts `wrangler dev --local`; the default relay is the public `https://relay.maru.chaeyn.com`. `--serve-session` and `--client-session` split the server and client across machines.
- **Metrics.** First connect and reconnect (ms), RPC RTT (`app.version`), time from `conversation.send` to the first `message.delta` from `apps/server/bench/fake-model.mjs`, bytes per full TUI redraw from `packages/protocol/fixtures/terminal-state/redraw.json`, 100 MB file throughput through `device.pull`, chat token gaps during the transfer, direct candidate pairs, and relay messages. Run count (`n`), p50, p95, and spread (`max - min`) are in every row. Chat-gap rows count gaps, not runs.
- **Machine.** Linux x64, 24 cores, Node v24.24.0, load average about 0.4 to 1.0. The same host runs the server and the headless client for the loopback, lab, and public-relay rows. The remote rows use this Linux host as the server and a Mac as the client, both with Tailscale connected; the Mac was on WPA2-Enterprise 802.11ax Wi-Fi (5 GHz, channel 100). Names in the report are the synthetic `test-box`.
- **Lab subset.** The spec asks for Linux network namespaces with `tc netem` at 150 ms delay and 5% loss. `unshare -rn` fails here with `write failed /proc/self/uid_map: Operation not permitted`, and `tc netem` needs `CAP_NET_ADMIN`, so the lab subset uses the harness's unprivileged frame-level netem: 150 ms delay each direction, 5% frame loss, and a 200 ms retransmit stall on reliable frames, preserving order. Loss and bursts are modelled at the frame level, not packet level, and no unordered screen frames are sent. `scripts/connect-bench-lab.mjs` adds these defaults and says why it fell back.
- **Commands.** Loopback rows: `node scripts/connect-bench.mjs --path <path> [--local-relay] --ice <host|stun> --runs 20 --rpc-calls 20 --token-runs 20 --transfer-runs 5`. Lab rows: `node scripts/connect-bench-lab.mjs ...` with the same options and `--json <file>`. Remote rows: `node scripts/connect-bench.mjs --serve-session <session> --server-out <server-result> ...`, then `maru device push`, then on the Mac `node ~/connect-bench/scripts/connect-bench.mjs --client-session ~/connect-bench/session.json --json ~/connect-bench/client.json`.
- **Missing metrics.** Keystroke-to-screen latency is not measured by this harness yet. Wi-Fi to LTE recovery needs a network switch that the harness does not script.

## Same-host loopback (Linux)

All four paths run with server and client on the same host, with no network emulation. Latency here is local process scheduling and serialization, not a network path.

### Connect and reconnect

| Path | Connect n | Connect p50 | Connect p95 | Connect spread | Reconnect n | Reconnect p50 | Reconnect p95 | Reconnect spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address (`ws://127.0.0.1`, 20 runs) | 20 | 1.03 ms | 1.44 ms | 1.72 ms | 20 | 1.43 ms | 1.84 ms | 0.77 ms | Loopback WebSocket and process scheduling |
| Relay, local `wrangler dev` (20 runs) | 20 | 11.09 ms | 19.10 ms | 19.51 ms | 20 | 15.39 ms | 30.99 ms | 21.73 ms | Local Worker hops and Noise handshake |
| Direct, host ICE (20 attempts, 19 attached) | 19 | 119.00 ms | 130.69 ms | 65.74 ms | 20 | 118.40 ms | 127.91 ms | 18.48 ms | ICE and DTLS setup; 1 of 20 attaches timed out |
| Direct, STUN ICE (5 runs) | 5 | 170.26 ms | 189.47 ms | 25.64 ms | 5 | 168.97 ms | 180.68 ms | 15.62 ms | ICE and DTLS setup; host pair selected |

Direct hole-punching: host ICE attached 19 of 20 attempts (95%, one `the direct path did not attach`, selected pair `host->host/UDP` in all 19); STUN ICE attached 5 of 5 (`host->host/UDP` in all 5; same-host candidates, so this does not measure NAT hole punching).

### RPC RTT and first token

| Path | RPC n | RPC p50 | RPC p95 | RPC spread | First token n | First token p50 | First token p95 | First token spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address | 20 | 0.06 ms | 0.38 ms | 0.37 ms | 20 | 20.35 ms | 31.74 ms | 28.54 ms | Loopback IPC and fake-model startup |
| Relay, local | 20 | 2.62 ms | 3.46 ms | 3.13 ms | 20 | 19.38 ms | 28.95 ms | 24.41 ms | Local Worker hop |
| Direct, host | 20 | 0.18 ms | 0.43 ms | 0.33 ms | 20 | 12.33 ms | 16.75 ms | 17.62 ms | Local scheduling; setup excluded |
| Direct, STUN | 20 | 0.25 ms | 0.44 ms | 0.35 ms | 5 | 10.75 ms | 30.23 ms | 25.98 ms | Local scheduling; setup excluded |

### 100 MB pull and chat gap

Transfer is one 100 MB `device.pull`, which makes 200 asks of 512 KiB base64 JSON. Chat streamed 400 deltas at 10 ms. Runs: 5 per path.

| Path | Transfer n | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps during transfer (n) | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address | 5 | 109.65 MiB/s | 112.92 MiB/s | 9.60 MiB/s | 447 | 10.08 ms | 12.81 ms | 23.00 ms | 11.57 ms | One 512 KiB ask per round trip; base64 |
| Relay, local | 5 | 29.99 MiB/s | 30.62 MiB/s | 1.73 MiB/s | 1647 | 11.64 ms | 17.36 ms | 41.33 ms | 11.38 ms | Local Worker hops plus 512 KiB asks; chat p95 grows 52.5% |
| Direct, host | 1 attempt | not measured | not measured | not measured | 0 | not measured | not measured | not measured | not measured | 512 KiB base64 JSON reply exceeds the WebRTC data channel message limit; client dropped the reply and the ask timed out |
| Direct, STUN | not run | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured | Same data channel message limit as direct host |

Elapsed p50 for 100 MB was 911.97 ms (address, spread 81.68 ms) and 3334.31 ms (relay, spread 194.54 ms). Baseline chat gap p50 was 10.32 ms (399 gaps, spread 21.78 ms) on address and 10.25 ms (399 gaps, spread 11.31 ms) on relay. Per-run chat samples during transfer were 95, 91, 91, 88, 87 on address and 342, 329, 334, 325, 322 on relay.

### Relay window (same host, public relay)

One 60.44 s window streamed chat at 20 deltas/s plus 1 RPC/s over the public relay. Run count 1, so spread is 0 and p50/p95 are the single value.

| Measure | n | Value | Spread | Limited by |
| --- | --- | --- | --- | --- |
| Messages | 1 window | 1861 (529 sent, 1332 received) | 0 | 20 deltas/s plus acks and 1 RPC/s |
| Messages per minute | 1 window | 1847.4 | 0 | Same |
| Messages per hour | 1 window | 110,842 | 0 | Same |
| Awake seconds | 1 window | 60.44 of 60.44 s | 0 | Continuous traffic keeps the relay awake |

## Public relay (same host)

Server and client both on this Linux host, client through `https://relay.maru.chaeyn.com`; the link to the relay edge is about 330 ms round trip from this host.

| Measure | Path | n | p50 | p95 | Spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- |
| Connect | relay | 3 | 1489.29 ms | 1518.69 ms | 33.25 ms | Public relay RTT and Noise handshake |
| Reconnect | relay | 3 | 1501.76 ms | 1570.98 ms | 81.31 ms | Public relay RTT |
| RPC RTT | relay | 20 | 340.25 ms | 353.08 ms | 25.57 ms | Public relay RTT |
| First token | relay | 3 | 354.01 ms | 369.72 ms | 19.79 ms | Public relay RTT |
| Transfer 10 MB | relay | 1 | 0.56 MiB/s | 0.56 MiB/s | 0 | Public relay RTT plus one 512 KiB ask per round trip |
| Chat gap during transfer | relay | 1775 | 9.42 ms | 19.94 ms | 235.09 ms | Baseline p95 19.38 ms (387 gaps, spread 74.49 ms); p95 grows 2.9% |
| Transfer elapsed, 10 MB | relay | 1 | 17840.49 ms | 17840.49 ms | 0 | One ask per round trip |

The bench exchanges 2635 relay messages in this run (280 sent, 2355 received) including setup.

## Remote client (Mac on WPA2-Enterprise Wi-Fi to Linux home server)

The Mac client reached the Linux server over Tailscale (`address` path), the public relay, and direct WebRTC. Names are the synthetic `test-box`; both machines had Tailscale active.

### Connect, reconnect, RPC, and first token

| Path | Connect n | Connect p50 | Connect p95 | Connect spread | Reconnect n | Reconnect p50 | Reconnect p95 | Reconnect spread | RPC n | RPC p50 | RPC p95 | RPC spread | First token n | First token p50 | First token p95 | First token spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 5 | 35.00 ms | 98.60 ms | 91.24 ms | 5 | 43.64 ms | 115.22 ms | 90.20 ms | 20 | 10.29 ms | 78.20 ms | 100.10 ms | 5 | 43.49 ms | 103.84 ms | 83.06 ms | Tailscale Wi-Fi path and TLS-free WebSocket |
| Public relay | 5 | 1484.21 ms | 1584.58 ms | 158.22 ms | 5 | 1582.40 ms | 1590.36 ms | 130.49 ms | 20 | 319.05 ms | 405.47 ms | 97.91 ms | 5 | 355.93 ms | 359.78 ms | 26.23 ms | Public relay RTT |
| Direct WebRTC, STUN | 5 | 2053.88 ms | 2138.79 ms | 185.46 ms | 5 | 2051.57 ms | 2292.09 ms | 436.13 ms | 20 | 15.27 ms | 94.72 ms | 143.12 ms | 5 | 48.15 ms | 116.41 ms | 88.57 ms | Relay signaling plus ICE/DTLS; selected `host->host/UDP` 5 of 5 |

Direct success rate on this network: 5 of 5 attached (`host->host/UDP`), 0 failed. The host candidate pair was selected while both machines had Tailscale active, so the candidate addresses do not show NAT hole punching through server-reflexive candidates.

**Rule 2 comparison on this network:** direct RPC p50 15.27 ms vs Tailscale 10.29 ms (difference 4.98 ms, allowance max(2 ms, 10% = 1.03 ms)); direct p95 94.72 ms vs 78.20 ms (+21.1%, allowance +20%). Rule 2 fails. Direct connect is also about 2.05 s against 35 ms over the Tailscale address reach, because it waits for relay signaling and ICE.

### 10 MB pull and chat gap

| Path | Transfer n | Elapsed p50 | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps n | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 (n) | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 1 | 3494.48 ms | 2.86 MiB/s | 2.86 MiB/s | 0 | 338 | 0.07 ms | 37.38 ms | 155.66 ms | 24.18 ms (399) | Wi-Fi/Tailscale RTT and 512 KiB ask per round trip; p95 grows 54.6% |
| Public relay | 1 | 23670.89 ms | 0.42 MiB/s | 0.42 MiB/s | 0 | 2249 | 7.44 ms | 25.49 ms | 1152.10 ms | 25.76 ms (399) | Public relay RTT and 512 KiB asks; p95 flat but max gap 1152 ms vs 169 ms baseline |

Direct transfer was not run on the Mac for the same 512 KiB data channel message limit that failed the loopback direct run.

## Lab subset (userspace netem, 150 ms each way, 5% frame loss)

Network namespaces and `tc netem` need `CAP_NET_ADMIN`; the harness uses its unprivileged frame-level model (150 ms each direction, 5% loss, 200 ms retransmit stall). Messages are delayed in order. This subset is repeatable on CI without root.

### Connect, reconnect, RPC, and first token

| Path | Connect n | Connect p50 | Connect p95 | Connect spread | Reconnect n | Reconnect p50 | Reconnect p95 | Reconnect spread | RPC n | RPC p50 | RPC p95 | RPC spread | First token n | First token p50 | First token p95 | First token spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address | 20 | 453.09 ms | 471.59 ms | 203.43 ms | 20 | 454.07 ms | 653.94 ms | 200.64 ms | 20 | 301.18 ms | 501.48 ms | 200.78 ms | 5 | 328.08 ms | 506.61 ms | 193.95 ms | 150 ms each way (450 ms handshake) plus 200 ms retransmit stalls |
| Relay, local | 20 | 924.34 ms | 1129.80 ms | 212.52 ms | 20 | 922.00 ms | 1124.74 ms | 213.06 ms | 20 | 304.95 ms | 501.01 ms | 201.40 ms | 5 | 512.65 ms | 533.84 ms | 216.05 ms | 150 ms each way over Noise handshake and relay framing |
| Direct, host | 5 | 1661.56 ms | 2022.42 ms | 447.84 ms | 5 | 1993.70 ms | 2186.33 ms | 551.21 ms | 20 | 302.49 ms | 502.30 ms | 200.96 ms | 5 | 314.99 ms | 477.17 ms | 201.73 ms | Relay signaling under netem plus ICE/DTLS |
| Direct, STUN | 3 | 1797.61 ms | 1838.34 ms | 217.90 ms | 3 | 1984.68 ms | 2348.67 ms | 792.36 ms | 20 | 302.38 ms | 302.73 ms | 2.88 ms | 5 | 314.85 ms | 385.72 ms | 86.14 ms | Relay signaling under netem plus ICE/DTLS |

Direct attached 5 of 5 (host) and 3 of 3 (STUN) with `host->host/UDP` in every run.

### 10 MB pull and chat gap

Address and relay ran one 10 MB transfer each; direct transfer was not run because of the 512 KiB JSON data channel limit.

| Path | Transfer n | Elapsed p50 | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps n | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 (n) | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address | 1 | 16051.06 ms | 0.62 MiB/s | 0.62 MiB/s | 0 | 1694 | 0 ms | 10.53 ms | 211.02 ms | 11.35 ms (362) | 150 ms each way per 512 KiB ask and 200 ms retransmit stalls; bursts give 0 ms intra-burst gaps |
| Relay, local | 1 | 14645.80 ms | 0.68 MiB/s | 0.68 MiB/s | 0 | 1388 | 0.01 ms | 13.15 ms | 211.61 ms | 25.83 ms (327) | Same; relay framing adds one hop |
| Direct, host | not run | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured | 512 KiB JSON data channel limit |
| Direct, STUN | not run | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured | Same |

During-transfer samples: 1695 on address, 1389 on relay. Chat gaps around 0 ms are bursts released together after a retransmit stall; the spread shows the 200 ms stalls.

## Terminal redraw bytes

`packages/protocol/fixtures/terminal-state/redraw.json` replayed through `ScreenEmulator` and the state diff encoder, 48 states, decoded back into a client screen:

| Fixture | States | Raw bytes | Screen frame bytes | Frame/raw | Bytes per state | Limited by |
| --- | --- | --- | --- | --- | --- | --- |
| `redraw` (120x36 full redraws) | 48 | 280,681 | 8,598 | 3.1% | 179.1 | Deterministic fixture; no sampling and spread 0 |

## Cut-over rules

| Rule | Result | Evidence |
| --- | --- | --- |
| 1. Key reach connects on all three networks; UDP-blocking network uses relay | Not met yet | Relay connects on loopback, lab, public relay, and remote Wi-Fi; direct attaches 5 of 5 on remote Wi-Fi; LTE hotspot and UDP-blocking school Wi-Fi are not run yet |
| 2. Direct RPC RTT p50 within 2 ms or 10% of Tailscale; p95 within 20% | Fails on remote Wi-Fi | p50 15.27 vs 10.29 ms (+4.98 ms); p95 94.72 vs 78.20 ms (+21.1%); lab with netem passes (302.49 vs 301.18 ms, p95 502.30 vs 501.48 ms), loopback passes |
| 3. Wi-Fi to LTE recovery p95 at most 2 s | Not run yet | No network-change scenario in the harness |
| 4. Direct 100 MB throughput at least 80% of Tailscale; chat gap p95 grows at most 20% | Fails or not measured | Direct 100 MB throughput not measured (512 KiB JSON exceeds WebRTC message limit); on remote Wi-Fi Tailscale chat gap p95 grew 54.6% (24.18 to 37.38 ms) |
| 5. 8 hours of heavy relay use under 50% of self-deployed limits | Passes measured window | 110,842 messages/hour in 60.44 s; 8 h -> 886,736 messages, 44.3% of Durable Object request limit and 27.7% of duration limit |

## Not run yet

The three target networks are not available on this host or the Mac right now: the Linux server is on Ethernet, and the Mac is on WPA2-Enterprise Wi-Fi. The remote rows above are that Wi-Fi path, not home Wi-Fi. Run these on the Mac when on each network; the server side starts the split harness, pushes the session, and the Mac runs the client:

```sh
# On the home server (Linux), for each network and path:
node scripts/connect-bench.mjs --serve-session /tmp/connect-session.json --server-out /tmp/connect-server.json \
  --path address --proxy-bind "$(tailscale ip -4)" --runs 20 --rpc-calls 20 --token-runs 20 --transfer-runs 5
maru device push <mac-device> /tmp/connect-session.json '~/connect-bench/session.json'
```

```sh
# On the Mac (with the bundle in ~/connect-bench):
node ~/connect-bench/scripts/connect-bench.mjs --client-session ~/connect-bench/session.json --json ~/connect-bench/client.json
```

Replace `--path address --proxy-bind ...` with `--path relay` for the public relay, or `--path direct --ice stun --skip-transfer` for direct. For the LTE hotspot and the UDP-blocking school Wi-Fi, run the same pair of commands with the Mac on that network. For Wi-Fi to LTE recovery, switch the Mac from Wi-Fi to the LTE hotspot while the client runs; the current harness does not yet measure the switch recovery time (tracked in #2004).

## Left open

- Wi-Fi to LTE recovery and keystroke-to-screen time are not measured by the harness yet (#2004).
- The headless bench client does not speak channel 3 binary file pieces, so direct 100 MB throughput is not measured; the joined daemon does use them (phase 10).
- Lab netem is a userspace frame model because this host does not allow unprivileged network namespaces. A root CI runner can use `tc netem` for packet-level loss and delay.
