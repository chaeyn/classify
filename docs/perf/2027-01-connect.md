# Connect path measurements, January 2027

Issues #1830, #1828, and #1829, spec [0088](../specs/0088-connect.md), [ADR 0052](../adr/0052-connect-key-reach.md). This report covers spec 0088 phase 9: the four paths (LAN direct, Tailscale or another legacy `address` reach, direct WebRTC, and the relay), the lab subset at 150 ms delay and 5% loss, and the cut-over rules in "Measurement plan (#1830)". Follow-up measurements from [#2004](https://github.com/chaeyn/maru/issues/2004) add channel 3 binary file pieces in the bench client, the network-change recovery scenario, the Rule 2 RPC RTT profile, and the school Wi-Fi rows.

## Decision before running

The cut-over moves joined devices and files to the `key` reach by default only when all five cut-over rules hold. They do not hold:

1. **Rule 1 (connect on all three networks):** met on the LTE hotspot too (2026-12-17): Tailscale, relay and direct each connected 5 of 5, direct `host->host/UDP` with Tailscale active. The relay and a direct WebRTC path connect on the measured networks, including the remote WPA2-Enterprise Wi-Fi, the home 2.4 GHz WPA2 Wi-Fi, and the school Wi-Fi. On the school Wi-Fi, the Tailscale address and public relay paths connected 5 of 5, and direct attached 5 of 5 on both host and STUN ICE (`host->host/UDP`) with both machines' Tailscale active; direct did not fall back to the relay. With Tailscale off on the Mac, direct STUN attached 5 of 5 through `srflx->srflx/UDP` and the relay connected 5 of 5, so this network does not block UDP. Direct attached 5 of 5 on the remote WPA2-Enterprise network and the home Wi-Fi.
2. **Rule 2 (direct RPC RTT near Tailscale):** passes on the measured home Wi-Fi with the small `features.report` RPC probe: direct p50 4.86 ms against Tailscale 5.49 ms (difference -0.63 ms; allowance 2 ms), and p95 8.12 ms against 22.68 ms. The earlier failure on the remote WPA2-Enterprise network (direct 15.27 ms against Tailscale 10.29 ms) used `app.version`, whose response is 4,332 bytes of feature and event names. Interleaved 5-run pairs on home Wi-Fi with `app.version` also stay inside the allowance: direct p50 8.56 ms against 7.73 ms (+0.83 ms), p95 13.33 ms against 12.29 ms (+8.5%). On the school Wi-Fi, the 5-run `features.report` medians also pass: direct host p50 8.17 ms against Tailscale 7.83 ms (+0.34 ms), p95 27.40 ms against 33.70 ms; direct STUN p50 8.12 ms against 7.83 ms (+0.29 ms), p95 18.06 ms against 33.70 ms. The remote WPA2-Enterprise network was not repeated with the new probe, so Rule 2 is not verified on all networks.
3. **Rule 3 (Wi-Fi to LTE recovery):** the harness has a network-change scenario that drops the active direct path, starts an ICE restart, and waits for traffic, and a `--network-watch` mode that watches the client's OS network interfaces every second, prompts the person to switch networks, restarts ICE, reattaches a dropped relay path, and records recovery to the first answered RPC per run. In the lab path-drop scenario (150 ms each way, 5% loss, local relay, 5 runs) recovery p95 is 1372.22 ms (p50 1224.70 ms, spread 402.09 ms; reattach p50 871.74 ms). The real Wi-Fi to LTE switch ran on the Mac client on 2026-12-18 (split mode, `--path direct --ice stun --network-watch --network-runs 5`, Tailscale active): all 5 runs recovered on direct with 1 ICE restart and 0 relay reconnects, recovery 3896.56, 7781.84, 18518.99, 735.34, and 4905.98 ms (p50 4905.98 ms, p95 16371.56 ms, spread 17783.65 ms), over the 2 s limit. After the [Rule 3 fallback fix](#rule-3-network-change-fallback-fix-2026-12-18), 5 interleaved silent-switch runs recover over the relay while the direct path restarts: loopback recovery p50 11.50 ms, p95 16.72 ms (before 109.76 and 109.97 ms); lab p50 306.54 ms, p95 473.57 ms (before 1403.23 and 1404.20 ms). On 2026-12-19 with `d1fb2651` (the active-path probe and relay redial fix): all 5 runs recovered on the relay with 1 relay reconnect and 2 to 3 ICE restarts each; recovery was 5523.41, 5356.38, 3008.54, 4994.43, and 2999.65 ms (p50 4994.43 ms, p95 5490 ms, spread 2523.76 ms), still over the 2 s limit. After the [relay reattach fix](#rule-3-relay-reattach-fix-2026-12-19), 5 interleaved loopback runs recover at p50 41.93 ms, p95 53.02 ms and lab runs at p50 822.53 ms, p95 1460.69 ms, with direct attached again in 5 of 5 runs on both (p50 143.84 ms and 1235.23 ms). The real switch has not been rerun after this fix; the Mac commands are in [Re-run the Wi-Fi to LTE switch](#re-run-the-wi-fi-to-lte-switch). After the [session survival and flap fix](#rule-3-session-survival-and-flap-fix-2026-12-21), 20 loopback flap runs (6 interface changes 300 ms apart per run, relay stalled 3 s, first relay reopen hung) had 0 failures, recovery p50 308.14 ms, p95 315.99 ms, and no new `connect-peer` event. The real Mac switch has still not been rerun from this home server.
4. **Rule 4 (direct 100 MB throughput and chat gap growth):** direct 100 MB throughput is now measured with channel 3 binary pieces. On home Wi-Fi (5 runs), direct throughput p50 is 3.62 MiB/s (spread 0.12) against Tailscale 3.73 MiB/s (spread 0.62), 97.1% of Tailscale, which passes the 80% threshold. Direct chat token gap p95 grew 93.8% during the transfer (13.04 ms to 25.27 ms), over the 20% allowance, and Tailscale grew 324.1% (15.00 ms to 63.62 ms). In loopback with a local relay, direct host throughput is 74.8% of address (59.23 against 79.15 MiB/s); in the 10 MB lab run it is 75.4% (0.49 against 0.65 MiB/s). Rule 4 still fails on chat gap growth and on some throughput comparisons. On the earlier remote WPA2-Enterprise network, chat gap p95 during a 10 MB Tailscale pull grew by 54.6% (24.18 ms to 37.38 ms). On the school Wi-Fi (5 runs), direct host throughput is 4.59 MiB/s against Tailscale 4.50 MiB/s (102.0%) and direct STUN is 4.34 MiB/s (96.4%); direct STUN chat gap p95 grew 46.0% (15.98 ms to 23.33 ms), over the 20% allowance, and direct host p95 fell from a bursty 34.02 ms baseline to 19.49 ms. After the [Rule 4 file backpressure fix](#rule-4-file-backpressure-fix-2026-12-18), 5 interleaved loopback runs give direct host 85.74 MiB/s against 90.58 MiB/s address (94.7%), with chat gap p95 median 11.57 ms against baseline 11.03 ms (per-run median growth 4.4%), and 5 interleaved 10 MB lab runs give direct 0.32 MiB/s against 0.26 MiB/s address (123%) with median chat gap p95 growth 5.6% under the 5% frame-loss model (the per-run spread comes from loss draws). The real-network rows above predate the [Rule 4 send scheduling fix](#rule-4-send-scheduling-fix-2026-12-17) and the file backpressure fix; the split-client commands to rerun them are in [Re-run the home Wi-Fi row](#re-run-the-home-wi-fi-row).
5. **Rule 5 (a heavy relay day under 50% of a self-deployed relay's limits):** passes the measured 60 s relay window: 110,842 messages per hour at 20 streamed deltas/s. Scaling that window to 8 hours gives 886,736 messages, 44,337 Durable Object requests (44.3% of the 100,000 daily limit), and 3,600 GB-s of awake duration (27.7% of the 13,000 GB-s daily limit). This is a single 60 s window and does not by itself pass the other four rules.

The cut-over therefore does not apply. `PATH_CUTOVER.joinedLinks` is `false` in `packages/protocol/src/connect/session.ts`, so a joined device that has both a legacy reach and a `key` reach keeps the legacy reach first. A device paired by link has only the `key` reach and connects by server key. Files ride the active link: over a Connect session, `device.pull` and `device.push` pieces travel on channel 3 in 64 KiB binary frames when both peers support it; on the legacy path they stay base64 JSON on channel 0. The headless bench client now answers with the same channel 3 pieces on Connect links.

The open gaps are tracked in [#2004](https://github.com/chaeyn/maru/issues/2004).

## Method

- **Harness.** `scripts/connect-bench.mjs` starts a built Maru Server, pairs a synthetic `test-box` device with a fresh Ed25519 and X25519 key, and drives a headless client over `--path address`, `--path relay`, or `--path direct` (`--ice host` or `--ice stun`). It prints JSON. `--local-relay` starts `wrangler dev --local`; the default relay is the public `https://relay.maru.chaeyn.com`. `--serve-session` and `--client-session` split the server and client across machines. On Connect links the headless client advertises `device.files.binary` and answers `device.pull` and `device.push` with 64 KiB channel 3 frames; the address path keeps base64 JSON on channel 0. `--network-runs N` (direct path only) drops the active direct path, starts an ICE restart, and reports reattach, recovery, and probe times. `--network-watch` (direct path only, including `--client-session`) watches the OS network interfaces every second with the same `watchNetwork` helper as the desktop app, prints `switch network now` on stderr for each of `N` runs, starts an ICE restart and attaches a new relay path to the existing session at once on an interface change, reattaches a dropped relay path, waits up to `--network-direct-timeout-ms` (default 5 s) for direct to return, and records `changeWaitMs`, `recoveryMs` (from the detected change to the first answered `app.version` RPC), `directReattachMs`, and `pathAfterDirect`. `--network-timeout-ms` sets the per-run timeout (default 60 s in watch mode, 30 s for the synthetic drop); a timeout or error writes the result JSON and exits non-zero. `--network-watch-simulate` runs the same watch flow in loopback or lab without a manual switch: at each run prompt it silently stops the current direct peer and relay socket without closing them and flips a synthetic interface signature, so each run drops direct and relay together and checks that both recover. `--network-watch-flap N` adds a flap per run: it fires `N` interface changes 300 ms apart, stalls the relay socket for 3 s without closing it, and makes the first relay reopen hang; the run passes when there are 0 failures, recovery p95 is at most 2 s, and the server keeps the session with no new `connect-peer` event. The per-run detail also records `pathBefore`, `pathAfter`, `interfaceChanges`, `relayReconnects`, `iceRestarts`, `rpcAttempts`, `relayOpenMs`, `attachCode`, `sessionRecreated`, `fullRedials`, `lastStage`, and `newConnectPeers`. The result records `sessionKept` and `passed` for the flap scenario. Addresses, interface names, and host names are not written to the detail.
- **Metrics.** First connect and reconnect (ms), RPC RTT (`features.report` with empty params and an empty result), `app.version` RPC RTT (4,332-byte response) as a separate value, time from `conversation.send` to the first `message.delta` from `apps/server/bench/fake-model.mjs`, bytes per full TUI redraw from `packages/protocol/fixtures/terminal-state/redraw.json`, 100 MB file throughput through `device.pull`, chat token gaps during the transfer, direct candidate pairs, relay messages, and network-watch change and recovery times. Run count (`n`), p50, p95, and spread (`max - min`) are in every row. Chat-gap rows count gaps, not runs.
- **Machine.** Linux x64, 24 cores, Node v24.24.0. The first-pass rows ran with load average about 0.4 to 1.0; the follow-up #2004 loopback and lab runs ran on the same shared host with the load averages noted in each section (loopback 6.08 to 13.37 before and 3.26 to 3.63 after; lab 4.03 to 480.89 before and 3.18 to 3.93 after). The same host runs the server and the headless client for the loopback, lab, and public-relay rows. The remote rows use this Linux host as the server and a Mac as the client, both with Tailscale connected. The first-pass remote rows ran with the Mac on WPA2-Enterprise 802.11ax Wi-Fi (5 GHz, channel 100); the new home Wi-Fi rows use the same Mac (MacBook Pro Mac16,1, Apple M4, 10 cores, macOS 26.7.1, Node v24.19.0) on 2.4 GHz 802.11n Wi-Fi (channel 6, 20 MHz, WPA2 Personal, signal -61 dBm) on the same LAN as the Linux home server. The school Wi-Fi rows use the same Mac and Linux host with the Mac on the school Wi-Fi (5 GHz 802.11ax, channel 149, 80 MHz, WPA2 Enterprise, signal -67 dBm, transmit rate 286); both machines had Tailscale active, and Mac load average was 2.47 to 3.94 for the five-run path rows. Names in the report are the synthetic `test-box`.
- **Lab subset.** The spec asks for Linux network namespaces with `tc netem` at 150 ms delay and 5% loss. `unshare -rn` fails here with `write failed /proc/self/uid_map: Operation not permitted`, and `tc netem` needs `CAP_NET_ADMIN`, so the lab subset uses the harness's unprivileged frame-level netem: 150 ms delay each direction, 5% frame loss, and a 200 ms retransmit stall on reliable frames, preserving order. Loss and bursts are modelled at the frame level, not packet level, and no unordered screen frames are sent. `scripts/connect-bench-lab.mjs` adds these defaults and says why it fell back. The lab network-change runs pass `--local-relay` so signaling uses the same frame-level netem.
- **Commands.** Loopback rows: `node scripts/connect-bench.mjs --path <path> [--local-relay] --ice <host|stun> --runs 20 --rpc-calls 20 --token-runs 20 --transfer-runs 5 [--network-runs 5] --json <file>`. Lab rows: `node scripts/connect-bench-lab.mjs ...` with the same options and `--json <file>`, using `--transfer-bytes 10485760` for the 10 MB lab pull and `--local-relay` for direct network-change runs. Remote rows: `node scripts/connect-bench.mjs --serve-session <session> --server-out <server-result> ...`, then `maru device push`, then on the Mac `node ~/Maru/connect-bench/scripts/connect-bench.mjs --client-session ~/Maru/connect-bench/session.json --json ~/Maru/connect-bench/client.json`. The school rows used the same split commands; only the public relay path used `--transfer-bytes 10485760`, and the other three paths used the default 100 MB.
- **Missing metrics.** Keystroke-to-screen latency is not measured by this harness yet. The real Wi-Fi to LTE switch ran once with `--network-watch` on the Mac client (see Rule 3); the fallback fix is measured in loopback and lab, and the Mac rerun commands are in [Re-run the Wi-Fi to LTE switch](#re-run-the-wi-fi-to-lte-switch).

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

Transfer is one 100 MB `device.pull`, which makes 200 asks of 512 KiB. Chat streamed 400 deltas at 10 ms. Runs: 5 per path. The follow-up rows below use the channel 3 binary bench client on Connect paths; the relay row is from the first pass with base64 JSON on channel 0.

| Path | Transfer n | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps during transfer (n) | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address | 5 | 79.15 MiB/s | 82.01 MiB/s | 5.10 MiB/s | 608 | 10.18 ms | 13.43 ms | 27.58 ms | 11.09 ms | One 512 KiB ask per round trip; base64; chat p95 grows 21.1% |
| Relay, local (first pass) | 5 | 29.99 MiB/s | 30.62 MiB/s | 1.73 MiB/s | 1647 | 11.64 ms | 17.36 ms | 41.33 ms | 11.38 ms | Local Worker hops plus 512 KiB asks; chat p95 grows 52.5% |
| Direct, host | 5 | 59.23 MiB/s | 65.21 MiB/s | 13.78 MiB/s | 821 | 10.32 ms | 14.48 ms | 26.33 ms | 11.39 ms | 512 KiB asks over channel 3 pieces; chat p95 grows 27.1% |
| Direct, STUN | 5 | 34.80 MiB/s | 35.68 MiB/s | 6.52 MiB/s | 1397 | 10.45 ms | 15.67 ms | 27.95 ms | 13.09 ms | Same; direct attached 5 of 5; chat p95 grows 19.7% |

Elapsed p50 for 100 MB was 1263.44 ms (address, spread 80.24 ms), 1688.36 ms (direct host, spread 398.37 ms), and 2873.88 ms (direct STUN, spread 622.30 ms). Baseline chat gap p50 was 10.08 ms (399 gaps, spread 4.02 ms) on address, 10.11 ms (399 gaps, spread 17.76 ms) on direct host, and 10.25 ms (399 gaps, spread 136.53 ms) on direct STUN. Per-run chat samples during transfer were 127, 122, 123, 120, 121 on address; 161, 157, 183, 177, 148 on direct host; and 316, 275, 268, 276, 267 on direct STUN. The loopback direct rows used `--local-relay`; host load average was 6.6 to 7.5 during these runs. The first-pass address row was 109.65 MiB/s and 911.97 ms elapsed. The direct host throughput is 74.8% of address and direct STUN is 44.0%.

### Network change (loopback)

Five runs on direct host with `--local-relay --network-runs 5`. Each run drops the active direct path, starts an ICE restart, waits for a new direct path id, and then completes one RPC. Host load average was 8.0.

| Measure | n | p50 | p95 | Spread | Limited by |
| --- | --- | --- | --- | --- | --- |
| Reattach to a new direct path | 5 | 115.74 ms | 117.97 ms | 4.08 ms | ICE and DTLS setup plus path attach |
| Recovery to an RPC on direct | 5 | 116.29 ms | 118.62 ms | 4.25 ms | Same plus one `app.version` RPC (p50 0.52 ms) |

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

The Mac client reached the Linux server over Tailscale (`address` path), the public relay, and direct WebRTC. Names are the synthetic `test-box`; both machines had Tailscale active. These first-pass rows used the base64 JSON bench client and the `app.version` RPC probe; the home Wi-Fi rows below repeat the file transfer and RPC comparisons on the current network.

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

## Home Wi-Fi client (Mac on 2.4 GHz WPA2 Personal Wi-Fi to Linux home server)

The Mac was on home 2.4 GHz 802.11n Wi-Fi (channel 6, 20 MHz, WPA2 Personal, signal -61 dBm, transmit rate 144) and the Linux home server was on Ethernet. Machine: MacBook Pro Mac16,1, Apple M4, 10 cores, macOS 26.7.1, Node v24.19.0; Mac load average 3.5 to 4.2. The file rows used the channel 3 binary bench client on direct and the base64 bench client on the Tailscale address reach; 5 runs each.

### Connect, reconnect, RPC, and first token

The RPC and first token columns in this table used `app.version` before the small probe change. The Rule 2 section below has the 5-run small-probe comparison.

| Path | Connect n | Connect p50 | Connect p95 | Connect spread | Reconnect n | Reconnect p50 | Reconnect p95 | Reconnect spread | RPC n | RPC p50 | RPC p95 | RPC spread | First token n | First token p50 | First token p95 | First token spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 5 | 11.31 ms | 25.25 ms | 18.58 ms | 5 | 27.06 ms | 34.81 ms | 10.62 ms | 20 | 7.28 ms | 18.44 ms | 40.98 ms | 5 | 64.47 ms | 78.75 ms | 38.12 ms | Home Wi-Fi and Tailscale path |
| Direct WebRTC, STUN | 5 | 1702.34 ms | 1862.64 ms | 306.00 ms | 5 | 1579.10 ms | 1648.23 ms | 148.59 ms | 20 | 8.41 ms | 9.73 ms | 6.34 ms | 5 | 44.30 ms | 66.52 ms | 28.67 ms | Relay signaling plus ICE and DTLS; selected `host->host/UDP` 5 of 5 |

### 100 MB pull and chat gap

| Path | Transfer n | Elapsed p50 | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps n | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 (n) | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 5 | 26828.74 ms | 3.73 MiB/s | 4.13 MiB/s | 0.62 MiB/s | 13168 | 0.01 ms | 63.62 ms | 153.60 ms | 15.00 ms (399) | Wi-Fi and Tailscale path plus one 512 KiB base64 ask per round trip; p95 grows 324.1% |
| Direct WebRTC, STUN | 5 | 27619.20 ms | 3.62 MiB/s | 3.67 MiB/s | 0.12 MiB/s | 13598 | 9.41 ms | 25.27 ms | 69.77 ms | 13.04 ms (399) | Channel 3 binary pieces; p95 grows 93.8%; throughput is 97.1% of Tailscale |

Direct attached 5 of 5 (`host->host/UDP`) with 0 failures. Direct throughput meets the 80% Rule 4 threshold at 97.1% of Tailscale. Chat gap p95 during the transfer grows 93.8% on direct and 324.1% on Tailscale, over the 20% allowance. The Tailscale row has a bursty gap distribution (p50 0.01 ms, p95 63.62 ms) and the direct row has p50 9.41 ms. Baseline gap p50 was 10.07 ms (spread 29.25 ms) on Tailscale and 10.22 ms (spread 12.42 ms) on direct. Per-run transfer chat samples were 13169 on Tailscale and 13599 on direct; pull asks were 1000 on each path.

## School Wi-Fi client (Mac on 5 GHz WPA2-Enterprise school Wi-Fi to Linux home server)

The Mac was on the school Wi-Fi named in #2004 (5 GHz 802.11ax, channel 149, 80 MHz, WPA2 Enterprise, signal -67 dBm, transmit rate 286) and the Linux home server was on Ethernet. Machine: MacBook Pro Mac16,1, Apple M4, 10 cores, macOS 26.7.1, Node v24.19.0; Mac load average 2.47 to 3.94 for the five-run path rows. Both machines had Tailscale active. The rows used the channel 3 binary bench client on the direct paths, the base64 bench client on the Tailscale address reach, and the `features.report` RPC probe; 5 runs each. The Tailscale address, direct host, and direct STUN pulls were 100 MB; the public relay pull was 10 MB, the same size as the earlier relay rows, to keep the run on the Mac short.

### Connect, reconnect, RPC, and first token

| Path | Connect n | Connect p50 | Connect p95 | Connect spread | Reconnect n | Reconnect p50 | Reconnect p95 | Reconnect spread | RPC n | RPC p50 | RPC p95 | RPC spread | First token n | First token p50 | First token p95 | First token spread | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 5 | 15.87 ms | 18.99 ms | 5.60 ms | 5 | 44.72 ms | 55.27 ms | 13.84 ms | 20 | 8.36 ms | 22.14 ms | 36.25 ms | 5 | 42.81 ms | 55.63 ms | 21.94 ms | School Wi-Fi path and Tailscale tunnel |
| Public relay | 5 | 1572.02 ms | 1633.70 ms | 138.69 ms | 5 | 1611.33 ms | 1624.62 ms | 108.90 ms | 20 | 351.88 ms | 370.19 ms | 34.43 ms | 5 | 401.61 ms | 472.48 ms | 108.70 ms | Public relay RTT |
| Direct WebRTC, host | 5 | 1767.33 ms | 1896.70 ms | 188.16 ms | 5 | 1758.07 ms | 1803.24 ms | 116.02 ms | 20 | 8.68 ms | 25.26 ms | 22.34 ms | 5 | 47.55 ms | 61.45 ms | 29.22 ms | Relay signaling plus ICE and DTLS; selected `host->host/UDP` 5 of 5 |
| Direct WebRTC, STUN | 5 | 1615.62 ms | 1656.80 ms | 63.61 ms | 5 | 1624.25 ms | 1637.36 ms | 37.51 ms | 20 | 8.08 ms | 20.69 ms | 16.13 ms | 5 | 46.96 ms | 59.65 ms | 23.48 ms | Relay signaling plus ICE and DTLS; selected `host->host/UDP` 5 of 5 |

Direct WebRTC attached 5 of 5 on host ICE and 5 of 5 on STUN ICE (`host->host/UDP` in all 10 runs), with 0 failures. Direct did not fall back to the relay on this network. The public relay path connected 5 of 5. Both machines had Tailscale active, and Tailscale reported a direct link between them, so the selected host candidate pair does not show a server-reflexive NAT hole punch through the school network.

### Without Tailscale on the Mac (2026-12-17)

The same school Wi-Fi, with Tailscale turned off on the Mac only (the home server kept it). The Mac found the server through the public relay. Server and client ran split as in [Not run yet](#not-run-yet), 5 runs each, `--skip-transfer`, RPC probe `features.report`.

| Path | Connect p50 | Connect p95 | Reconnect p50 | Reconnect p95 | RPC p50 | RPC p95 | `app.version` p50 | First token p50 | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Public relay | 1638.92 ms | 1760.84 ms | 1552.97 ms | 1694.20 ms | 343.51 ms | 357.14 ms | 356.68 ms | 400.07 ms | Public relay RTT |
| Direct WebRTC, STUN | 1787.54 ms | 1976.88 ms | 1714.82 ms | 1887.94 ms | 6.77 ms | 20.81 ms | 9.42 ms | 45.26 ms | Relay signaling plus ICE and DTLS; selected `srflx->srflx/UDP` 5 of 5 |

Connect and reconnect had 0 failures on both paths. Direct attached 5 of 5 through server-reflexive candidates on both ends (`srflx->srflx/UDP`), so NAT hole punching works on this school Wi-Fi and it does not block UDP for WebRTC. Direct did not fall back to the relay.

### 100 MB pull and chat gap

| Path | Transfer n | Elapsed p50 | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps n | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 (n) | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 5 | 22241.35 ms | 4.50 MiB/s | 4.82 MiB/s | 0.47 MiB/s | 10914 | 9.98 ms | 24.11 ms | 114.27 ms | 16.91 ms (399) | School Wi-Fi and Tailscale path plus one 512 KiB base64 ask per round trip; p95 grows 42.6% |
| Direct WebRTC, host | 5 | 21768.95 ms | 4.59 MiB/s | 4.87 MiB/s | 0.51 MiB/s | 10772 | 9.79 ms | 19.49 ms | 149.63 ms | 34.02 ms (399) | Channel 3 binary pieces; p95 falls 42.7% from a bursty baseline (p50 0.15 ms, spread 170.88 ms); throughput is 102.0% of Tailscale |
| Direct WebRTC, STUN | 5 | 23050.87 ms | 4.34 MiB/s | 4.58 MiB/s | 0.49 MiB/s | 11446 | 9.63 ms | 23.33 ms | 109.91 ms | 15.98 ms (399) | Channel 3 binary pieces; p95 grows 46.0%; throughput is 96.4% of Tailscale |

Elapsed p50/p95/spread for 100 MB was 22241.35/22744.98/2223.34 ms on Tailscale, 21768.95/22570.45/2354.45 ms on direct host, and 23050.87/24103.88/2559.94 ms on direct STUN. Baseline gap p50 was 9.60 ms (spread 56.21 ms) on Tailscale, 0.15 ms (spread 170.88 ms) on direct host, and 10.02 ms (spread 98.10 ms) on direct STUN. During-transfer chat samples were 10915 on Tailscale, 10773 on direct host, and 11447 on direct STUN; pull asks were 1000 on each path. Direct host throughput is 102.0% of Tailscale and direct STUN is 96.4%, both above the 80% Rule 4 threshold. Direct STUN chat gap p95 grows 46.0%, over the 20% allowance; direct host p95 does not grow against its bursty baseline.

### Public relay 10 MB pull and chat gap

| Path | Transfer n | Elapsed p50 | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps n | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 (n) | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Public relay | 5 | 17334.10 ms | 0.58 MiB/s | 0.62 MiB/s | 0.11 MiB/s | 8661 | 8.70 ms | 22.63 ms | 291.18 ms | 20.37 ms (399) | Public relay RTT and 512 KiB asks; p95 grows 11.1%; max gap 291.22 ms vs 41.21 ms baseline |

Elapsed p50/p95/spread for 10 MB was 17334.10/19219.83/3518.18 ms. Baseline gap p50 was 9.80 ms (spread 41.16 ms); during-transfer chat samples were 8662; pull asks were 100.

### RPC RTT (5 runs of 20 calls)

Five runs of 20 `features.report` calls each, interleaved address, direct host, direct STUN, then public relay in each round; Mac load average at run start was 2.47 to 9.11 across these runs. Median and spread (max - min) of the per-run p50 and p95:

| Path | Runs | RPC calls per run | p50 | Spread | p95 | Spread | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 5 | 20 | 7.83 ms | 1.19 ms | 33.70 ms | 30.60 ms | Baseline |
| Direct host | 5 | 20 | 8.17 ms | 1.42 ms | 27.40 ms | 27.74 ms | +0.34 ms p50; p95 -18.7%; passes Rule 2 |
| Direct STUN | 5 | 20 | 8.12 ms | 0.89 ms | 18.06 ms | 42.16 ms | +0.29 ms p50; p95 -46.4%; passes Rule 2 |
| Public relay | 5 | 20 | 348.68 ms | 71.96 ms | 355.79 ms | 52.67 ms | Public relay RTT |

The Rule 2 p50 allowance is max(2 ms, 10% of 7.83 ms = 0.78 ms) = 2 ms; the p95 allowance is +20%. Direct host and direct STUN both pass on the 5-run medians. The single 20-call RPC row in the connect table also passes: direct host p50 8.68 ms against Tailscale 8.36 ms (+0.32 ms), p95 25.26 ms against 22.14 ms (+14.1%); direct STUN p50 8.08 ms against 8.36 ms (-0.28 ms), p95 20.69 ms against 22.14 ms (-6.5%). The same profile recorded `app.version` p50/p95 medians of 9.31/32.52 ms on Tailscale, 10.14/21.15 ms on direct host, 10.28/29.26 ms on direct STUN, and 353.11/366.01 ms on the public relay.

## LTE hotspot client (Mac on a phone hotspot to Linux home server, 2026-12-17)

The Mac was on a phone's LTE hotspot over Wi-Fi (WPA2) with the Tailscale exit node off and Tailscale itself active; the Linux home server was on Ethernet. Split runs as in [Not run yet](#not-run-yet), 5 runs each, `--skip-transfer` to save hotspot data, RPC probe `features.report`, current `main` (`ba81bf23`).

| Path | Connect p50 | Connect p95 | Reconnect p50 | Reconnect p95 | RPC p50 | RPC p95 | `app.version` p50 | First token p50 | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tailscale address | 98.46 ms | 112.92 ms | 244.17 ms | 266.45 ms | 42.36 ms | 55.35 ms | 50.41 ms | 97.69 ms | LTE RTT through the Tailscale tunnel |
| Public relay | 1699.60 ms | 2164.39 ms | 1633.68 ms | 2134.35 ms | 397.81 ms | 412.23 ms | 398.75 ms | 439.45 ms | Public relay RTT over LTE |
| Direct WebRTC, STUN | 2177.79 ms | 2311.73 ms | 2068.51 ms | 2270.56 ms | 50.77 ms | 67.90 ms | 53.87 ms | 88.85 ms | Relay signaling plus ICE and DTLS; selected `host->host/UDP` 5 of 5 |

All three paths connected 5 of 5 with 0 failures; direct did not fall back to the relay. With Tailscale active the selected pair was `host->host/UDP`, so direct likely ran over the Tailscale interface (a tunnel inside a tunnel), as on the first school Wi-Fi run. Rule 2 does not hold on this run: direct RPC p50 is 8.41 ms above Tailscale (allowance 4.24 ms) and p95 is 22.7% above (allowance 20%). A run with Tailscale off on the Mac is needed to tell whether a server-reflexive LTE path meets Rule 2.

### Without Tailscale on the Mac (LTE, 2026-12-17)

The same LTE hotspot with Tailscale off on the Mac only. Split runs, 5 runs each, `--skip-transfer`.

| Path | Connect p50 | Connect p95 | Reconnect p50 | Reconnect p95 | RPC p50 | RPC p95 | `app.version` p50 | First token p50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Public relay | 1678.52 ms | 2210.08 ms | 1720.83 ms | 1871.38 ms | 375.14 ms | 415.95 ms | 384.95 ms | 422.04 ms |
| Direct WebRTC, STUN | failed | | | | | | | |

The relay connected 5 of 5 with 0 failures. Direct STUN did not attach on its first run (`the direct path did not attach` after 20 s), so no direct rows exist: on this LTE network a server-reflexive pair does not form without Tailscale (likely carrier NAT), and only the relay carries the session. After the error the split client process did not exit and had to be stopped by hand (#2186).

## Rule 2 profile (RPC RTT probe)

`app.version` returns 224 method names and 35 event names: a 94-byte request gets a 4,332-byte response. On Wi-Fi that payload dominates the RTT measurement. The follow-up profiled the listed causes on the same Mac on home Wi-Fi (100 pings per raw echo run) and changed the bench RPC probe to `features.report` with empty params, which returns an empty object and writes nothing. The old measurement is kept in the bench result as `appVersionRpc`.

| Probe | Payload | p50 | p95 | Runs | Result |
| --- | --- | --- | --- | --- | --- |
| WebSocket echo over Tailscale | 64 B | 5.00 to 5.74 ms | 8.84 to 12.58 ms | 5 | Wi-Fi RTT baseline |
| WebRTC data channel echo | 64 B | 4.95 to 6.46 ms | 9.66 to 11.98 ms | 5 | Matches WebSocket; ordering and reliability settings are not the cause |
| WebSocket echo over Tailscale | 4,400 B | 8.48 to 8.88 ms | 17.00 to 18.22 ms | 2 | Payload adds about 3 ms |
| WebRTC data channel echo | 4,400 B | 9.39 to 9.99 ms | 14.91 to 23.69 ms | 4 | Payload adds about 4.4 ms; p50 was 9.39 ms default, 9.42 ms with `delayedSackTime` 0, and 9.59 ms with `initialCongestionWindow` 32, `maxBurst` 0, and `delayedSackTime` 0 |

The p50 across the 64 B runs was 5.0 to 5.7 ms on both transports; the 4,400 B runs were 8.5 to 10.0 ms. `delayedSackTime` changed the 64 B p50 by at most 0.17 ms (5.12 ms default, 4.95 ms at 5, 5.07 ms at 0). Channel 0 is reliable and ordered as the protocol requires. RPC calls are sequential, one request and one response, so batching does not apply. Sealing one frame with ChaCha20-Poly1305 took 0.0147 ms on the Mac; JSON encoding and frame overhead are below 0.2 ms on loopback. The bytes in the response, not JSON versus binary framing, set the Wi-Fi time.

Five runs of 20 RPC calls each, interleaved address then direct (the school runs interleaved address, direct host, direct STUN, then public relay), median (spread) of the per-run p50 and p95:

| Network | Probe | Path | p50 | Spread | p95 | Spread | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Home Wi-Fi, before | `app.version` | Tailscale address | 8.58 ms | 1.90 ms | 21.59 ms | 23.44 ms | Baseline |
| Home Wi-Fi, before | `app.version` | Direct STUN | 8.65 ms | 1.68 ms | 17.84 ms | 9.03 ms | +0.07 ms p50; historical +48% not reproduced |
| Home Wi-Fi, after | `app.version` | Tailscale address | 7.73 ms | 1.29 ms | 12.29 ms | 5.73 ms | Still measured as `appVersionRpc` |
| Home Wi-Fi, after | `app.version` | Direct STUN | 8.56 ms | 0.49 ms | 13.33 ms | 4.07 ms | +0.83 ms p50 (+10.7%), +8.5% p95; inside both allowances |
| Home Wi-Fi, after | `features.report` | Tailscale address | 5.49 ms | 2.24 ms | 22.68 ms | 27.03 ms | RTT probe |
| Home Wi-Fi, after | `features.report` | Direct STUN | 4.86 ms | 1.69 ms | 8.12 ms | 15.70 ms | -0.63 ms p50; passes Rule 2 |
| School Wi-Fi, after | `app.version` | Tailscale address | 9.31 ms | 1.28 ms | 32.52 ms | 24.18 ms | Still measured as `appVersionRpc` |
| School Wi-Fi, after | `app.version` | Direct host | 10.14 ms | 2.07 ms | 21.15 ms | 19.03 ms | +0.83 ms p50 (+8.9%), -35.0% p95 |
| School Wi-Fi, after | `app.version` | Direct STUN | 10.28 ms | 1.28 ms | 29.26 ms | 23.59 ms | +0.97 ms p50 (+10.4%), -10.0% p95 |
| School Wi-Fi, after | `app.version` | Public relay | 353.11 ms | 67.58 ms | 366.01 ms | 63.34 ms | Public relay RTT |
| School Wi-Fi, after | `features.report` | Tailscale address | 7.83 ms | 1.19 ms | 33.70 ms | 30.60 ms | RTT probe |
| School Wi-Fi, after | `features.report` | Direct host | 8.17 ms | 1.42 ms | 27.40 ms | 27.74 ms | +0.34 ms p50; p95 -18.7%; passes Rule 2 |
| School Wi-Fi, after | `features.report` | Direct STUN | 8.12 ms | 0.89 ms | 18.06 ms | 42.16 ms | +0.29 ms p50; p95 -46.4%; passes Rule 2 |
| School Wi-Fi, after | `features.report` | Public relay | 348.68 ms | 71.96 ms | 355.79 ms | 52.67 ms | Public relay RTT |
| Loopback, after | `features.report` | Address | 0.06 ms | 0.10 ms | 0.34 ms | 0.53 ms | Local scheduling |
| Loopback, after | `features.report` | Direct host, local relay | 0.14 ms | 0.05 ms | 0.39 ms | 0.13 ms | Local scheduling |
| Loopback, after | `app.version` | Address | 0.07 ms | 0.10 ms | 0.16 ms | 0.04 ms | Local scheduling |
| Loopback, after | `app.version` | Direct host, local relay | 0.22 ms | 0.08 ms | 0.31 ms | 0.07 ms | Local scheduling |
| Lab netem, after | `features.report` | Address | 301.35 ms | 0.79 ms | 314.67 ms | 198.03 ms | 150 ms each way; frame netem does not charge per byte |
| Lab netem, after | `features.report` | Direct host, local relay | 302.43 ms | 0.64 ms | 315.44 ms | 199.64 ms | Same; p50 difference +1.08 ms passes |
| Lab netem, after | `app.version` | Address | 301.21 ms | 0.81 ms | 311.78 ms | 199.87 ms | Same |
| Lab netem, after | `app.version` | Direct host, local relay | 302.40 ms | 1.09 ms | 501.98 ms | 198.04 ms | Same; p50 difference +1.19 ms passes |

The single-run before values on loopback (n=20 calls) were 0.07 ms on address and 0.33 ms on direct host for `app.version`; the lab values were 301.26 ms and 302.35 ms. On home Wi-Fi the pre-fix direct p50 was equal to Tailscale within noise, so the earlier WPA2-Enterprise gap did not reproduce on this network. On the school Wi-Fi the small probe passes Rule 2 on both direct host and direct STUN; the relay path measures the public relay RTT. The five-run profile runs started at Mac load average 2.47 to 9.11. The small probe removes the payload limiter and keeps the full `app.version` path visible for payload comparisons. No protocol or server transport change was needed.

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

### 10 MB pull and chat gap (follow-up, channel 3)

Five runs each on address and direct host with the channel 3 binary bench client. Lab address and direct runs were not interleaved; host load average was 7.5 for address and 20.1 for direct host, and the direct spread reflects that shared-host load.

| Path | Transfer n | Elapsed p50 | Throughput p50 | Throughput p95 | Throughput spread | Chat gaps n | Gap p50 | Gap p95 | Gap spread | Baseline gap p95 (n) | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Address | 5 | 15339.88 ms | 0.65 MiB/s | 0.82 MiB/s | 0.55 MiB/s | 8985 | 0 ms | 198.63 ms | 211.90 ms | 11.37 ms (374) | 150 ms each way per 512 KiB ask and 200 ms retransmit stalls; p95 grows 1647% |
| Direct, host | 5 | 20550.96 ms | 0.49 MiB/s | 0.58 MiB/s | 0.41 MiB/s | 13900 | 0.01 ms | 198.85 ms | 408.51 ms | 199.49 ms (267) | 150 ms each way, 5% loss, and 200 ms retransmit stalls on channel 3 pieces; throughput is 75.4% of address; baseline already hit 200 ms stalls |

Elapsed spread was 25012.51 ms on address (min 12222.02 ms, max 37234.53 ms) and 38280.54 ms on direct host (min 16981.18 ms, max 55261.72 ms). During-transfer chat samples were 1518, 3346, 1234, 1702, 1190 on address and 3735, 4778, 1628, 1983, 1781 on direct host.

### Rule 4 send scheduling fix (2026-12-17)

The phase 7 scheduler in `ConnectMux` (channel 0 and 4 before 1 and 2, channel 3 yielding one piece per event-loop turn, and a 4 MiB in-flight cap) was not used by the real paths. `apps/server/src/connect/accept.ts`, `apps/server/src/connect/bridge.ts` and `scripts/connect-bench.mjs` called `session.send` directly for channel 0 and channel 3, so a 512 KiB pull answer left as eight 64 KiB frames in one synchronous burst and the scheduler's test stayed green only because it drove `ConnectMux` with memory streams.

A loopback profile before the fix showed the server's `message.delta` send gaps matched the client receive gaps, server channel 3 frame processing was 0.02 ms p50 and 0.35 ms p95, and client channel 3 send calls were 0.11 ms p50 and 0.36 ms p95; no sender-side scheduler sat between the chat and file channels. The fix routes channel 0 and channel 3 sends through `ConnectMux` in those three paths. `ConnectMux.onmessage` now sets `session.onmessage` only when a handler is assigned, so messages queued before a mux or subscriber is created (such as the session challenge during WebRTC attach) are not dropped.

Loopback, 5 transfer runs of 100 MB per path with `--local-relay --ice host` on direct and the default address path. The host load averages were 0.84 to 2.83 before and 3.84 to 4.97 after (a shared host running other builds and browsers).

| State | Path | Transfer n | Throughput p50 | Throughput spread | Elapsed p50 | Chat gaps n | Gap p50 | Gap p95 | Baseline gap p95 | Gap p95 growth | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | Address | 5 | 99.48 MiB/s | 8.80 MiB/s | 1005.21 ms | 492 | 10.04 ms | 12.61 ms | 10.84 ms | 16.3% | Baseline |
| Before | Direct host | 5 | 90.72 MiB/s | 8.51 MiB/s | 1102.32 ms | 533 | 10.14 ms | 12.02 ms | 11.03 ms | 9.0% | 91.2% of address; passes on this load |
| After | Address | 5 | 115.51 MiB/s | 8.31 MiB/s | 865.75 ms | 428 | 10.11 ms | 12.69 ms | 10.83 ms | 17.2% | Baseline |
| After | Direct host | 5 | 97.16 MiB/s | 6.87 MiB/s | 1029.25 ms | 504 | 10.01 ms | 11.32 ms | 10.83 ms | 4.5% | 84.1% of address; passes |

Lab, 5 transfer runs of 10 MB per path with `--local-relay --ice host` on direct and the default address path, 150 ms delay and 5% frame loss each way. Host load averages were 2.23 to 3.02 before and 2.65 to 3.13 after. The 5% frame-loss model creates 200 ms retransmit stalls that dominate the medians and baseline gap p95, so the lab throughput and chat-gap growth vary with the loss draws.

| State | Path | Transfer n | Throughput p50 | Throughput spread | Elapsed p50 | Chat gaps n | Gap p50 | Gap p95 | Baseline gap p95 | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | Address | 5 | 0.46 MiB/s | 0.84 MiB/s | 21662.40 ms | 12313 | 0 ms | 199.26 ms | 11.35 ms | Loss stalls on both sides |
| Before | Direct host | 5 | 0.53 MiB/s | 0.79 MiB/s | 18972.48 ms | 16794 | 0.01 ms | 198.42 ms | 199.04 ms | 115% of address; baseline stalled |
| After | Address | 5 | 0.67 MiB/s | 0.54 MiB/s | 14901.20 ms | 10894 | 0 ms | 10.73 ms | 199.03 ms | Baseline stalled |
| After | Direct host | 5 | 0.33 MiB/s | 0.21 MiB/s | 30249.05 ms | 17418 | 0.01 ms | 198.97 ms | 11.41 ms | Loss stalls on both sides |

A loss-free lab check (5 MB, 3 runs, `--delay-ms 150 --loss-pct 0`) gave the same throughput for direct sends with and without `ConnectMux`: 1.62 against 1.63 MiB/s, and 3077.18 against 3075.01 ms p50 elapsed, with gap p95 11.43 against 11.09 ms. The scheduling change therefore adds no pacing cost; the 5% frame-loss stalls explain the lab median spread.

### Rule 4 file backpressure fix (2026-12-18)

The scheduler still left the shared SCTP send queue unguarded. `WebRtcTransport` opens channel 0 and channel 3 as negotiated data channels on one `PeerConnection`, so they share one SCTP association and congestion queue. `ConnectMux` yielded one channel 3 piece per event-loop turn and capped total unacknowledged bytes at 4 MiB, but `WebRtcTransport` sent every channel 3 frame immediately and never asked the channel's `bufferedAmount` to drain. A 512 KiB pull answer could therefore leave eight 64 KiB channel 3 messages in the send queue before the next channel 0 frame. File pieces stay 64 KiB; the sender now checks the channel 3 `bufferedAmount()` before handing off a piece and waits for the data channel's `onBufferedAmountLow` callback before sending the next one, while channel 0 and 4 still drain first in `ConnectMux`. The hooks flow through `ConnectStream`, `ConnectSession`, the server and desktop native channel adapters, and the bench client.

Loopback, 5 interleaved 100 MB `device.pull` runs per path, address then direct host with `--local-relay --ice host`, one transfer per run. Machine: Linux x64, 24 cores, Node v24.24.0; shared host load average 1m was 6.08 to 13.37 before and 3.26 to 3.63 after. Values are the median of the 5 per-run values with the spread (max - min) in parentheses; chat gaps n is the total across the 5 runs.

| State | Path | Runs | Throughput p50 (spread) | Elapsed p50 (spread) | Chat gaps n | Gap p95 (spread) | Baseline gap p95 (spread) | Gap p95 growth median (range) | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | Address | 5 | 86.59 MiB/s (8.36) | 1154.89 ms (115.41) | 570 | 13.12 ms (0.63) | 10.98 ms (0.11) | 18.7% (16.2% to 22.9%) | Baseline |
| Before | Direct host | 5 | 83.21 MiB/s (12.66) | 1201.71 ms (210.72) | 611 | 11.55 ms (0.86) | 11.06 ms (0.24) | 5.0% (1.6% to 10.5%) | 96.1% of address; passes |
| After | Address | 5 | 90.58 MiB/s (6.66) | 1104.04 ms (80.74) | 537 | 12.98 ms (0.84) | 10.96 ms (0.14) | 18.6% (16.6% to 23.3%) | Baseline |
| After | Direct host | 5 | 85.74 MiB/s (5.05) | 1166.25 ms (71.12) | 577 | 11.57 ms (0.35) | 11.03 ms (0.24) | 4.4% (2.3% to 6.9%) | 94.7% of address; passes |

The loopback runs are bound by loopback IPC and process scheduling on the shared host.

Lab, 5 interleaved 10 MB `device.pull` runs per path with `scripts/connect-bench-lab.mjs`, 150 ms delay and 5% frame loss each way, address then direct host with `--local-relay --ice host`. The shared host load average 1m was 4.03 to 480.89 before (with one direct attempt timing out at 300 s under the load spike and rerun) and 3.18 to 3.93 after. Values are the median of the 5 per-run values with the spread (max - min) in parentheses; chat gaps n is the total across the 5 runs.

| State | Path | Runs | Throughput p50 (spread) | Elapsed p50 (spread) | Chat gaps n | Gap p95 (spread) | Baseline gap p95 (spread) | Gap p95 growth median (range) | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | Address | 5 | 0.69 MiB/s (0.66) | 14448.41 ms (20207.03) | 8237 | 11.36 ms (188.19) | 11.73 ms (169.03) | 0.5% (-93.9% to 1604.7%) | Loss stalls on both sides |
| Before | Direct host | 5 | 0.40 MiB/s (0.45) | 25061.08 ms (53489.01) | 16594 | 198.86 ms (187.97) | 11.66 ms (188.25) | 8.9% (-94.4% to 1629.8%) | 58% of address; loss stalls |
| After | Address | 5 | 0.26 MiB/s (0.24) | 38504.78 ms (40528.69) | 19245 | 11.53 ms (199.19) | 11.57 ms (188.69) | -0.4% (-99.9% to 1723.7%) | Loss stalls on both sides |
| After | Direct host | 5 | 0.32 MiB/s (0.41) | 31078.72 ms (28133.09) | 13565 | 12.09 ms (188.36) | 11.45 ms (0.40) | 5.6% (-5.7% to 1685.5%) | 123% of address; passes on this load |

The lab netem sits in front of the bench client's data channels, so it does not make the native channel's `bufferedAmount` non-zero; these rows show the loss model and scheduler behaviour and the loss draws dominate both throughput and gap p95 (some runs have p95 near 199 ms and others near 11 ms). The loopback rows and the home Wi-Fi rerun below exercise the native channel buffer.

#### Re-run the home Wi-Fi row

Update the Mac client bundle in `~/Maru/connect-bench` with `scripts/connect-bench.mjs` and `packages/protocol/dist`, then build the server and run each path on the Linux home server and the Mac on home Wi-Fi. Each path needs its own server process, session copy, and Mac client run.

```sh
# On the Linux home server, build the updated protocol and server, then run the Tailscale address path:
npm run build:deps && npm run build -w @chaeyn/classify-server
node scripts/connect-bench.mjs --serve-session /tmp/connect-session-address.json \
  --server-out /tmp/connect-server-address.json --path address --proxy-bind "$(tailscale ip -4)" \
  --runs 5 --rpc-calls 20 --token-runs 5 --transfer-runs 5 --transfer-bytes 104857600
maru device push <mac-device> /tmp/connect-session-address.json '~/Maru/connect-bench/session.json'
```

```sh
# On the Linux home server, run the direct WebRTC path with STUN:
node scripts/connect-bench.mjs --serve-session /tmp/connect-session-direct.json \
  --server-out /tmp/connect-server-direct.json --path direct --ice stun \
  --runs 5 --rpc-calls 20 --token-runs 5 --transfer-runs 5 --transfer-bytes 104857600
maru device push <mac-device> /tmp/connect-session-direct.json '~/Maru/connect-bench/session.json'
```

```sh
# On the Mac connected to home Wi-Fi, once for each copied session file:
node ~/Maru/connect-bench/scripts/connect-bench.mjs --client-session ~/Maru/connect-bench/session.json \
  --json ~/Maru/connect-bench/client.json
```

Copy the matching session to `~/Maru/connect-bench/session.json` before each Mac command and keep a separate `--json` name for each path. The server command writes the server side to `--server-out`.

### Network change

Five runs on direct host with `--local-relay --network-runs 5`, userspace netem 150 ms each way and 5% loss, host load average 9.79. Each run drops the active direct path, starts an ICE restart over the relay, waits for a new direct path id, and confirms traffic with one `app.version` RPC. Path ids incremented 2 to 3 through 6 to 7.

| Measure | n | p50 | p95 | Spread | Limited by |
| --- | --- | --- | --- | --- | --- |
| Reattach to a new direct path | 5 | 871.74 ms | 1070.60 ms | 401.86 ms | Relay signaling and ICE/DTLS under 150 ms each way and 5% loss |
| Recovery to an RPC on direct | 5 | 1224.70 ms | 1372.22 ms | 402.09 ms | Same plus the probe RPC (p50 301.51 ms) |
| Probe RPC on the new path | 5 | 301.51 ms | 461.00 ms | 199.68 ms | 300 ms round trip plus occasional 200 ms retransmit stalls |

Recovery p95 is 1372.22 ms, under the 2 s Rule 3 target in this lab path-drop model. The relay session stays up during the drop, and the scenario does not include the one-second interface watch or a relay reconnect.

### Rule 3 network-change fallback fix (2026-12-18)

The real Wi-Fi to LTE switch ran on the Mac client on 2026-12-18 in split mode with `--path direct --ice stun --network-watch --network-runs 5` and Tailscale active on the Mac. All 5 runs recovered on direct with 1 ICE restart and 0 relay reconnects. Odd runs switched Wi-Fi to the LTE hotspot and even runs switched back. Recovery from the detected interface change to the first answered `app.version` RPC was:

| Measure | n | p50 | p95 | Spread | Per-run values | Limited by |
| --- | --- | --- | --- | --- | --- | --- |
| Recovery (real switch, before fix) | 5 | 4905.98 ms | 16371.56 ms | 17783.65 ms | 3896.56, 7781.84, 18518.99, 735.34, 4905.98 ms | Dead direct path kept active on both peers during ICE restart; interface watcher stopped after the first change |

Rule 3 requires p95 at most 2 s, so this row fails.

Code trace before the fix: `attachWebRtc.restart()` created a fresh peer and sent a restart offer, but left the old direct path in `ConnectSession` and active on both peers. Traffic kept writing into the dead direct path until the new direct path attached. The peer also kept sending on the dead path because it was not told to move. `measureNetworkWatch` stopped `watchNetwork` after the first signature change, so a later change during the switch (for example the new interface appearing) could not start another ICE restart with the new interface's candidates. RPC retries (100 ms apart, 1 s timeout) queued unacknowledged frames on the dead direct path. The lab path-drop scenario hid the problem because it removed the local direct path before restarting and waited for a new direct path id before the RPC.

The fix adds `ConnectSession.abandonPaths(kind)`. It removes paths of that kind, resends unacknowledged frames on the best remaining path (the relay), and sends an encrypted internal fallback notice over the relay carrying the path's attach token. The peer drops the matching path and resends its unacknowledged frames over the relay. `attachWebRtc.restart()` calls `abandonPaths("direct")` before it creates the fresh peer, so traffic uses the relay at once while ICE restarts, and the new direct path takes over when it attaches. `measureNetworkWatch` keeps the interface watcher running through recovery and starts another restart on each change.

Machine: Linux x64, 24 cores, Node v24.24.0; the shared host ran the server, relay, and client. Command: `node scripts/connect-bench.mjs --path direct --local-relay --ice host --network-watch-simulate --network-runs 1 --skip-transfer --skip-chat --skip-token --json <file>` (loopback) and `node scripts/connect-bench-lab.mjs` with the same flags (lab, 150 ms delay and 5% frame loss each way). Five runs each, alternating before and after builds per round. Host 1m load average at run start was 4.18 to 4.71 before and 4.35 to 4.74 after on loopback, and 4.19 to 6.10 before and 4.35 to 4.97 after in the lab.

| State | Environment | Runs | Recovery p50 | Recovery p95 | Spread | Path at first RPC | Limited by |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before | Loopback | 5 | 109.76 ms | 109.97 ms | 1.97 ms | direct | ICE/DTLS restart and path attach |
| After | Loopback | 5 | 11.50 ms | 16.72 ms | 7.47 ms | relay | Loopback relay RPC and retry |
| Before | Lab | 5 | 1403.23 ms | 1404.20 ms | 2.44 ms | direct | Relay signaling and ICE/DTLS restart under 150 ms each way and 5% loss |
| After | Lab | 5 | 306.54 ms | 473.57 ms | 208.88 ms | relay | One relay RPC under 150 ms each way and occasional 200 ms retransmit stalls |

`--network-watch-simulate` silently stops the current direct peer and relay socket (without closing them) and flips a synthetic interface signature at each prompt, then measures from the detected change to the first answered `app.version` RPC. In the before rows the first answered RPC waited for the new direct path; in the after rows it answered over the relay while the new direct path restarted. The existing path-drop scenario still measures recovery p50 112.80 ms, p95 123.03 ms in loopback and p50 1163.91 ms, p95 1483.41 ms in the lab after the fix (5 runs each; 1m load average 3.75 and 3.70 at run start). These rows used the earlier simulation, which stopped only the direct peer; the simulation now also stops the relay socket (see below).

The real switch was not rerun after the fix. The Mac split-client commands are in [Re-run the Wi-Fi to LTE switch](#re-run-the-wi-fi-to-lte-switch).

The real switch ran again on 2026-12-19 on a build with the fallback fix and failed on run 1: 2 interface changes and 2 ICE restarts were recorded, 0 relay reconnects, and 37 `app.version` RPC attempts each timed out after about 1.2 s until the 60 s limit. When the direct path went away on the client (transport close, write failure, or ping timeout), the local path was removed without telling the server over the relay; the server stayed on its dead direct path and wrote every answer there, while the client was already on the relay and the later restarts found no direct path to announce. Before the fix, the 2026-12-18 run stayed on the dead direct path on both peers until the single ICE restart attached a new direct path, which took over and resent the queued frames. A locally dropped path now sends the encrypted fallback notice over a remaining path, so the peer drops its matching path and answers on the relay. The `--network-watch-simulate` rows above did not catch this because they drop frames without closing the client peer, leaving the direct path in the session for `abandonPaths` to announce. The loopback and lab silent-switch rows above were measured before this fix.

### Rule 3 real switch after the fallback fix (2026-12-19)

After #2239 and #2244, the real Wi-Fi to LTE switch ran on the Mac client on 2026-12-19 (split mode, `--path direct --ice stun --network-watch --network-timeout-ms 180000`, Tailscale active, exit node off, 5 runs). Every run recovered, but slowly:

| Run | Recovery | ICE restarts | Relay reconnects | Interface changes | RPC attempts | Path before -> after |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 124176.72 ms | 7 | 0 | 7 | 113 | direct -> relay |
| 2 | 51110.59 ms | 2 | 1 | 1 | 46 | relay -> relay |
| 3 | 56436.38 ms | 3 | 1 | 2 | 51 | relay -> relay |
| 4 | 38033.27 ms | 2 | 1 | 1 | 34 | relay -> relay |
| 5 | 35532.58 ms | 3 | 1 | 2 | 32 | relay -> relay |
| Summary (n = 5) | p50 51110.59 ms, p95 110628.65 ms, spread 88644.14 ms | | | | | |

Recovery is measured from the detected interface change to the first answered `app.version` RPC. Each RPC attempt takes 1 s plus the 100 ms retry pause, so the attempt counts match the whole wait. Rule 3 requires p95 at most 2 s, so this row fails.

Code trace: #2239 abandons the direct path on each interface change and moves traffic and ICE signaling to the relay path. The relay WebSocket was opened on the old local address, so it dies silently on the switch. `ConnectSession` had no liveness probe for an active path: it kept the dead relay path active and wrote every RPC and every ICE signal into it until the OS TCP timeout closed the socket 35 to 124 s later. Signaling ran on the dead relay path, so the ICE restarts could not attach a new direct path, and later interface changes only started more restarts over the same dead path. When the socket finally closed, the bench watchdog reconnected the relay (by watcher normally, so run 1 recorded 0 reconnects from the measurement loop) and the next RPC was answered. On 2026-12-18 the direct path stayed active during the single ICE restart, so traffic returned on direct without every RPC depending on a live relay; #2239 made the relay the active path while the restart was pending, which exposed the missing probe.

The fix adds an active-path probe to `ConnectSession`: the session pings the active path on activation and on every interface change (through `attachWebRtc.restart()`), and every second while it is active, and drops the path when no pong returns within max(3 × smoothed RTT, 300 ms). A dropped path is announced to the peer and unacknowledged frames resend on the next path. The desktop key reach redials the key session when its relay path is lost, backing off 1 to 30 s on failed attempts; the bench reconnects the relay session when its path drops. The network-watch timeout error now prints the configured timeout instead of the remaining time at the deadline, and client relay streams map the reserved close code 1006 to 1000 before closing the WebSocket.

`--network-watch-simulate` now also silently stops the relay socket, matching the real-switch sequence. Machine: Linux x64, 24 cores, Node v24.24.0; 1m load average 3.55 to 3.94 before and 3.70 to 3.85 after on loopback, 3.94 before and 3.70 after in the lab. Commands: `node scripts/connect-bench.mjs --path direct --local-relay --ice host --network-watch-simulate --network-runs 5 --skip-transfer --skip-chat --skip-token --json <file>` and `node scripts/connect-bench-lab.mjs` with the same flags. Five runs each:

| State | Environment | Runs | Recovery p50 | Recovery p95 | Spread | Path at first RPC | Limited by |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| After | Loopback | 5 | 320.08 ms | 392.47 ms | 95.56 ms | relay | Active-path probe timeout (300 ms) and relay reconnect |
| After | Lab | 5 | 1692.15 ms | 2264.06 ms | 864.88 ms | relay | Probe timeout (3 × smoothed RTT) and a fresh relay session handshake under 150 ms each way and 5% loss |

Per-run loopback recovery was 408.51, 328.35, 320.08, 312.95, and 319.65 ms; lab was 2358.28, 1887.18, 1493.40, 1692.15, and 1687.37 ms. Both had 2 RPC attempts per run (one timeout during the probe, one answer after reconnect), 2 ICE restarts, and 1 interface change. The lab row exceeds 2 s because the frame-level netem adds 150 ms in each direction to the reconnect handshake; the real switch uses the public relay and was not rerun on the Mac after this fix.

### Rule 3 relay reattach fix (2026-12-19)

The real switch ran again on 2026-12-19 on a Mac client with `d1fb2651`, which includes the fallback fix, the active-path probe, and the silent relay redial. The command was `--path direct --ice stun --network-watch --network-runs 5 --network-timeout-ms 180000` in split mode. Every run recorded 1 relay reconnect and 2 to 3 ICE restarts. Run 1 went direct to relay; runs 2 to 5 started and ended the recorded window on relay.

| Measure | n | p50 | p95 | Spread | Per-run values | Limited by |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Recovery (real switch, `d1fb2651`) | 5 | 4994.43 ms | 5490 ms | 2523.76 ms | 5523.41, 5356.38, 3008.54, 4994.43, 2999.65 ms | Probe timeout of about 1 s on the relay, then a full relay session redial and 1 s RPC retries into the dead path |

Code trace before the fix: `attachWebRtc.restart()` abandoned the direct path and sent the ICE offer and candidates into the old relay socket, which dies on the interface change. Nothing redialed the relay until the active-path probe timed out at max(3 x smoothed RTT, 300 ms), about 1 s on the relay from the measured RTT. After the probe dropped the relay path, the desktop key reach and the bench client dialed a whole new key session: a new WebSocket, a new Noise handshake, and a new protocol hello, which added about 2 to 4 s on the LTE and public relay path. The bench loop retried the RPC every 1 s into the dead path while it waited; the 3.0 s and 5.0 to 5.5 s clusters match the probe timeout plus two values of the full session redial. The bench also created the new session's direct link without starting it, restarted ICE only from the measurement loop after the session swap, and sampled `pathAfter` at the first RPC before the direct restart could attach. Direct did attach when it was given time; the old result did not record it.

The fix redials the relay path on the interface change in parallel with ICE restart, without waiting for the probe timeout. `startDirectPath` calls `onNetworkChange` from the interface watcher, and `measureNetworkWatch` calls `connection.networkChanged()` in the same change callback as the ICE restart. The new relay WebSocket attaches a relay path to the existing `ConnectSession` instead of creating a new session; a newer interface change cancels a stale attempt, and the first redial has no backoff. Failed opens retry with 1 to 30 s backoff, and a refused attach falls back to the full key session redial. `acceptConnect` now accepts an attach frame for an existing session and closes an attach frame for an unknown session with 4404 instead of starting a Noise handshake. The server keeps a session for 1 s after its last path drops so a relay path can reattach. `ConnectSession` resolves `INTERNAL_ATTACHED` when its channel 0 counter is ahead of frames missing from the old path, so the attach does not wait for old-path resend. Unacknowledged frames, including the fallback notice and the ICE offer, resend on the new relay path when it activates. The bench now waits up to `--network-direct-timeout-ms` (default 5 s) for direct and reports `directReattachMs` and `pathAfterDirect`.

Machine: Linux x64, 24 cores, Node v24.24.0; the shared host ran the server, relay, and client. Commands: `node scripts/connect-bench.mjs --path direct --local-relay --ice host --network-watch-simulate --network-runs 1 --skip-transfer --skip-chat --skip-token --json <file>` (loopback) and `node scripts/connect-bench-lab.mjs` with the same flags (lab, 150 ms delay and 5% frame loss each way). Five runs each side, alternating the baseline build at `d1fb2651` and the fixed build per round. Host 1m load average at run start was 3.36 to 4.06 before and 3.37 to 4.12 after on loopback, and 3.18 to 3.81 before and 2.95 to 3.55 after in the lab.

| State | Environment | Runs | Recovery p50 | Recovery p95 | Spread | Direct reattach p50 (p95, spread) | Path at first RPC | Limited by |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Before | Loopback | 5 | 411.86 ms | 414.42 ms | 5.06 ms | not measured | relay 5 of 5 | Probe timeout and full session redial on loopback |
| After | Loopback | 5 | 41.93 ms | 53.02 ms | 15.41 ms | 143.84 ms (152.96, 17.49) | relay 5 of 5; direct 5 of 5 | New relay attach and one RPC; direct ICE and DTLS restart |
| Before | Lab | 5 | 2160.61 ms | 2523.57 ms | 412.21 ms | not measured | relay 5 of 5 | Probe timeout and full session redial under 150 ms each way and 5% loss |
| After | Lab | 5 | 822.53 ms | 1460.69 ms | 953.07 ms | 1235.23 ms (1541.49, 395.26) | relay 4 of 5; direct 1 of 5; direct 5 of 5 | Relay attach and one RPC under netem and 200 ms retransmit stalls; direct ICE and DTLS restart |

The loopback after runs had `pathBefore` direct on all 5 runs, `relayReconnects` 1, `iceRestarts` 1, and `rpcAttempts` 1. The lab after runs had one run with `pathAfter` direct and 2 RPC attempts (1576.84 ms); the other 4 answered on relay with 1 attempt. Both after rows return to direct in 5 of 5 runs. Before rows recorded 0 relay reconnects on loopback (the reconnect happened in the watch path) and 1 on lab, with 2 ICE restarts and 2 RPC attempts each. The fix changes only how a relay path attaches to an existing session and how the session handles an interface change; direct WebRTC, relay framing, and file transfer are unchanged, so the Rule 1, Rule 2, and Rule 4 measurements above were not rerun.

### Rule 3 session survival and flap fix (2026-12-21)

The Wi-Fi to LTE switch still ran slowly and once hung for 180 s on "the connection has no session" after the relay reattach fix. The trace behind that run follows. On the server, a single unanswered ping on the only relay path dropped the path and `ConnectSession` closed the session 1 s later, so a client attach got `4404 no session`. Late client frames for a closed relay client id were treated as a new client stream, so the hub logged many `relay-client` lines and sent close frames that tore down the client socket. On the client, the bench discarded its state before the new session was ready and then kept rejecting with "the connection has no session" forever; the desktop did not cancel an in-flight dial on an interface change, had no handshake timeout, and opened relays one at a time with a 15 s timeout. `networkSignature` also counted link-local and tunnel addresses, so one switch caused several restarts.

The fix keeps the only relay path stale through a stall and drops it at the 30 s stale limit (or after two missed 1.5 s ping timeouts), raises the server resume window to 30 s, tombstones closed relay client ids for 60 s with one close frame, keeps the old bench state until a full redial is ready and retries with backoff capped at 1 s during network watch, opens relays in parallel with a 3 s redial open timeout and a 5 s handshake timeout, cancels and restarts an in-flight dial or attach on a network change, ignores internal and link-local addresses, and coalesces changes with a 250 ms debounce. Per-run bench detail records `relayOpenMs`, `attachCode`, `sessionRecreated`, `fullRedials`, `lastStage`, and `newConnectPeers`.

Machine: Linux x64, 24 cores, Node v24.24.0; the shared host ran the server, local relay, and client, with 1m load average 1.32 at the start of the network-watch run. Command: `node scripts/connect-bench.mjs --path direct --local-relay --ice host --network-watch-simulate --network-watch-flap 6 --network-runs 20 --runs 1 --skip-transfer --skip-token --skip-chat --json <file>`. Twenty runs:

| Measure | n | p50 | p95 | Spread | Limited by |
| --- | ---: | ---: | ---: | ---: | --- |
| Recovery to an RPC on the new relay path | 20 | 308.14 ms | 315.99 ms | 14.89 ms | 250 ms debounce plus relay attach and one loopback RPC |
| Relay open time during the run | 20 | 319.10 ms | 327.79 ms | 17.44 ms | First reopen hung and was cancelled by the next interface change; the next open attached |

All 20 runs passed: 0 failures, every run recorded 6 interface changes, 1 relay reconnect, `pathAfter` relay, 0 full redials, and `sessionRecreated` false. The server emitted 0 new `connect-peer` events (`newConnectPeers` 0, `sessionKept` true, `passed` true). The first relay reopen hung and the next interface change cancelled it before the 3 s open timeout; the old stalled relay path stayed stale without dropping the server session. `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test scripts/connect-bench.test.mjs` passes 32 tests, including the full redial retry and flap detail cases. The real Mac Wi-Fi to LTE and LTE to Wi-Fi runs cannot be run from this home server and remain pending; the commands are in [Re-run the Wi-Fi to LTE switch](#re-run-the-wi-fi-to-lte-switch).

## Rule 4 direct send queue fix (2027-01-02)

Issue #2802. Base measured: `244e1cdad036d2402bdde15d8f5295ce3eee0ac8` (the Connect files touched here are unchanged from release `093a1f4ec95ec7c5d12126d9fc7cc9035648cfe5`). This section is same-host loopback and synthetic link-model evidence, not a field run and not the frame-level lab netem.

### Decision before running

The claim being tested is that node-datachannel returns `false` from `sendMessageBinary` when libdatachannel queues a message in its send queue, so the server and desktop native adapters must treat a refused-looking send as queued while the channel is open instead of a write failure. A second claim is that the existing loopback harness will stay inside Rule 4 after the change: direct 100 MiB throughput at least 80% of the sequential address row, concurrent chat gap p95 growth at most 20%, and RPC, first token, connect, and reconnect not worse. Loopback spread is the noise floor; a loopback difference smaller than the run-to-run spread is not treated as an improvement.

### Measured bottleneck

`node-datachannel` 0.33.7 returns `false` from `sendMessageBinary` when `SctpTransport::send` pushes the message into libdatachannel's send queue because the usrsctp send buffer is full. The message is still delivered. A loopback probe opening two host-candidate peers and sending 64 synchronous 64 KiB messages, 5 runs: 45 false returns per run median (range 43 to 46), first false at message 19 median (range 18 to 21), maximum `bufferedAmount` 2.50 MiB median (range 1.81 to 2.56 MiB), and 64 of 64 messages delivered in all 5 runs. The median send loop took 6.8 ms (range 4.5 to 9.7 ms) and the median delivery time 25.2 ms (range 22.9 to 32.1 ms).

The server and desktop adapters treated `false` as a failed send. `ConnectSession.#sendOn` catches that write failure, removes the direct path, announces the abandoned path, resends unacknowledged frames on the remaining path, and the caller sees no exception. A loopback probe using the real server `createWebRtcPeer`, `ConnectSession`, and `attachWebRtc` over host ICE, sending 64 synchronous 64 KiB channel 3 messages through a direct path, 5 runs per side:

| State | Runs | Path after burst | Direct path dropped | Pieces received at send end | Pieces after resend wait | Burst send p50 |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Before | 5 | relay 5 of 5 | 5 of 5 | 0 of 64 (5 of 5 runs) | 64 of 64 (5 of 5 runs, over relay) | 6.4 ms |
| After | 5 | direct 5 of 5 | 0 of 5 | 0 of 64 (5 of 5 runs) | 64 of 64 (5 of 5 runs, over direct) | 10.8 ms |

The before row's burst returns quickly because the first refused write drops the path; its 64 pieces arrive on the relay resend. The after row keeps the direct path and delivers all 64 pieces on it; median delivery time 30.9 ms (range 22.1 to 32.7 ms), not a throughput comparison. This is the measured root cause of a direct path falling to the relay under normal SCTP backpressure.

### Fix and scope

The server and desktop `NativeWebRtcChannel.send` now accept `sendMessageBinary` returning `false` while the channel is open and throw only when the channel is closed. Server and desktop need the same change because both are WebRTC peers and either can be the bulk sender; changing only the server would leave the desktop main-process peer able to drop direct. The wire format, Noise encryption, permissions, file framing, and `PATH_CUTOVER.joinedLinks = false` are unchanged. The bench `BenchChannel` already ignored the return value, which is why the existing harness did not expose this production-adapter failure.

Regression coverage: a deterministic server adapter test and a desktop adapter test use a fake native channel whose `sendMessageBinary` returns `false` and whose channel is open; both fail on the old adapter and pass now. A server integration test sends a 64-piece, 64 KiB burst over real node-datachannel on loopback and asserts the direct path remains direct and all 64 pieces arrive; it also fails on the old adapter (`expected "relay" to be "direct"`).

### Matched loopback harness

Commands, 5 runs per path, 20 RPC calls, 5 token runs, 5 transfers of 100 MiB (`104857600` bytes), concurrent 400-delta chat at 10 ms, run address then direct sequentially with a short `TMPDIR`:

```sh
TMPDIR=/tmp/cb node scripts/connect-bench.mjs --path address --runs 5 --rpc-calls 20 --token-runs 5 --transfer-runs 5 --transfer-bytes 104857600 --json address.json
TMPDIR=/tmp/cb node scripts/connect-bench.mjs --path direct --local-relay --ice host --runs 5 --rpc-calls 20 --token-runs 5 --transfer-runs 5 --transfer-bytes 104857600 --json direct.json
```

Synthetic loopback with Node v24.24.0.

| Path | State | Transfer n | Throughput p50 (spread) | Elapsed p50 | Chat gaps n | Gap p50 | Gap p95 | Baseline p95 (n) | Gap p95 growth | RPC p50/p95 | First token p50/p95 | Connect p50/p95 | Reconnect p50/p95 |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | --- | ---: | --- | --- | --- | --- |
| Address | Before | 5 | 101.26 MiB/s (8.41) | 987.58 ms | 490 | 10.01 ms | 13.07 ms | 10.91 ms (399) | 19.8% | 0.05/0.30 ms | 6.60/19.14 ms | 0.73/1.71 ms | 1.25/1.62 ms |
| Direct host | Before | 5 | 84.39 MiB/s (13.61) | 1185.00 ms | 576 | 10.05 ms | 11.59 ms | 10.77 ms (399) | 7.6% | 0.14/0.26 ms | 6.72/19.51 ms | 117.68/139.39 ms | 120.78/130.48 ms |
| Address | After | 5 | 105.85 MiB/s (6.50) | 944.71 ms | 458 | 10.14 ms | 12.98 ms | 11.56 ms (399) | 12.3% | 0.04/0.29 ms | 6.61/17.80 ms | 0.75/1.81 ms | 1.72/3.16 ms |
| Direct host | After | 5 | 94.76 MiB/s (7.07) | 1055.34 ms | 513 | 10.01 ms | 11.42 ms | 10.97 ms (399) | 4.1% | 0.15/0.26 ms | 8.32/21.55 ms | 113.16/131.68 ms | 116.20/125.02 ms |

Sequential direct/address throughput ratio was 83.3% before and 89.5% after; both are above 80% on loopback. Chat gap p95 growth stayed under 20% in both direct rows (7.6% before, 4.1% after); the address row was 19.8% before and 12.3% after. A second matched direct-only run with 20 runs, 20 RPC calls, and 20 token runs (`--skip-transfer --skip-chat`) had connect p50/p95 143.75/294.29 ms before and 121.63/140.36 ms after, reconnect 174.64/504.01 ms before and 125.55/135.02 ms after, RPC 0.16/0.35 ms before and 0.09/0.16 ms after, and first token 9.52/17.41 ms before and 8.12/11.95 ms after; all 20 of 20 direct attempts attached in both. The shared-host load rose to 5.96 at the end of that command, so these rows are evidence of no regression within a noisy shared host, not a speedup claim.

The loopback 100 MiB harness does not fill the native SCTP send buffer because loopback drains faster than the sequential 512 KiB pull asks; that is why the direct-path drop must be reproduced by the burst probe and regression test, and why the loopback table alone did not expose the field failure.

### Upstream T3 Code comparison

Pinned upstream commit `40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b` (`pingdotgg/t3code`):

- Remote connection routes are HTTP/WebSocket and SSH brokers plus a T3 Connect relay: [resolver.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/connection/resolver.ts#L84-L117) (primary/direct), [resolver.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/connection/resolver.ts#L119-L186) (bearer and relay), and [resolver.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/connection/resolver.ts#L188-L256) (SSH). Route head starts and checks are in [driver.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/connection/driver.ts#L86-L113), and socket open/sync is at [driver.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/connection/driver.ts#L688-L713). T3 Connect is a managed Cloudflare Tunnel ([CloudLink.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/cloud/CloudLink.ts#L915-L951), [ConnectReachability.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/cloud/ConnectReachability.ts#L39-L41)).
- Large file attachments use a separate streaming HTTP upload route, not the RPC socket: [AttachmentUpload.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/assets/AttachmentUpload.ts#L39) defines `/api/attachments/upload`, [AttachmentUpload.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/assets/AttachmentUpload.ts#L211-L275) streams the body to disk while checking declared size, and the client limits uploads per environment to 3 ([attachmentUploads.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/state/attachmentUploads.ts#L77-L103)); file-size caps are in [chatAttachment.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/contracts/src/chatAttachment.ts#L14-L22) and the upload URL RPC is [ws.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/ws.ts#L4824-L4825).
- Over the RPC WebSocket, large string frames split into 48 KiB parts and rejoin on the client ([socketFrameParts.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/shared/src/socketFrameParts.ts#L15-L19), [socketFrameParts.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/shared/src/socketFrameParts.ts#L108-L147)); frames queue and send through `ws` callbacks with backpressure in [rpcFrameSocket.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/rpcFrameSocket.ts#L22-L104), wired at [ws.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/ws.ts#L5250-L5274). Interactive terminal output uses adaptive byte/count ack windows capped at 64 chunks and 1 MiB with a 60 ms link queue budget ([OutputProtocol.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/terminal/OutputProtocol.ts#L14-L30), [OutputProtocol.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/terminal/OutputProtocol.ts#L75-L107), [OutputProtocol.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/terminal/OutputProtocol.ts#L181-L215)) and coalesces output in 10 ms windows ([OutputProtocol.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/terminal/OutputProtocol.ts#L217-L220), [OutputProtocol.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/src/terminal/OutputProtocol.ts#L279-L389)).
- WebRTC in T3 Code is for remote device screen streaming ([stream.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/device/stream.ts#L66-L92), [stream.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/packages/client-runtime/src/device/stream.ts#L460-L465)), not the remote connection or file transfer path. Its transfer benchmarks count HTTP/WebSocket wire bytes for thread snapshots and RPC ([TransferBudgetReport.integration.ts](https://github.com/pingdotgg/t3code/blob/40ddb7aa7eea89f6e4aefa4dae6ba2f19d9dbc2b/apps/server/benchmarks/TransferBudgetReport.integration.ts#L23-L31)), not WebRTC data-channel bulk throughput.

The non-equivalence is the point: T3 Code has no negotiated SCTP data-channel multiplex with a reliable ordered file channel and a separate control channel, no Noise layer over each path, and no node-datachannel boolean send contract. Its bounded windows, frame splitting, and batching are conceptual parallels for keeping interactive streams responsive, not an implementation to copy, and its benchmark harness cannot validate Classify's direct WebRTC path.

### Limitations and retest plan

- No field or remote benchmark was run here.
- Same-host loopback is not the frame-level lab netem and not field. The committed harness paths run sequentially; a simultaneous two-path control is measured with temporary paired harness copies in [Concurrent paired loopback control](#concurrent-paired-loopback-control-2027-01-02), not in the committed harness. The loopback harness passes Rule 4 before and after because loopback does not fill the native SCTP send queue; the burst probe and regression test reproduce that failure path.
- Retest on loopback: `npm test -w @chaeyn/classify-server -- src/connect/webrtc.test.ts`, `npm test -w @chaeyn/classify-desktop -- src/main/connect/webrtc.test.ts`, and the two harness commands above with a short `TMPDIR`.
- Retest in the field (Release coordinates; no field changes here): use the split-client commands in [Re-run the home Wi-Fi row](#re-run-the-home-wi-fi-row), with `--path direct --ice stun`, 5 runs, 20 RPC calls, 5 token runs, 5 transfer runs of `104857600` bytes, plus the address path run separately. Report the first attempt's failures or timeouts separately from the completed run, record chat gap p50 and p95 and baseline, check for batching, and run the direct and address rows under the same load conditions. A simultaneous two-path control run needs a separate coordinated setup and is not provided by the committed harness; the loopback paired version is in [Concurrent paired loopback control](#concurrent-paired-loopback-control-2027-01-02).

## Concurrent paired loopback control (2027-01-02)

Issue #2802 follow-up. Base `244e1cdad036d2402bdde15d8f5295ce3eee0ac8` against patched Connect sources equivalent to `d94a334fc` on the same host, with synthetic isolated processes only. No production code was changed for this measurement and the committed harness and scripts are unchanged.

### Decision before running

The claim under test is that under a concurrent 100 MiB address pull and a direct host WebRTC pull on the same host, the patched send queue handling does not regress direct throughput against the same-time address control, interactive chat gap growth, RPC RTT, or first token against base, and the direct transfer stays on direct. The paired spread sets the noise floor: a direct or patched difference smaller than the spread is not treated as a regression or a speedup.

### Method

- **Temporary builds.** Two temporary build roots hold the base and patched revisions from `git archive`; `packages/protocol`, `runner`, `sign-in`, and `memory-import` are identical between the revisions, and their built `dist` folders were copied from the repository. Each root built its server with `tsc -p apps/server/tsconfig.build.json`, copied `catalog/` (the model manifest the server reads), and linked the repository `node_modules` and built `workers/relay`. The base server rejects a `false` return from `sendMessageBinary`; the patched server accepts it while the channel is open and also allows a native module injection for the adapter test.
- **Temporary harness copies.** `scripts/connect-bench.mjs` was copied into each temporary root and extended there only (not committed) with `--pair-dir` and `--pair-id`. The copy adds a ready/go file barrier, monotonic cross-process timestamps from `process.hrtime.bigint()`, per-transfer path and candidate-pair sampling before, after each of the 200 pull asks, and after the transfer, relay message counter deltas, raw RPC and first-token sample arrays, and a `path()` method for the address connection so both paths can be queried the same way.
- **Paired barrier.** A driver started one address bench process and one direct bench process for a revision together. Each process ran one connect, one reconnect, 20 `features.report` RPC calls, 30 first-token turns, and a 400-delta baseline chat, then wrote `<role>.ready.json` with its `hrtime` timestamp and waited for `<pair-dir>/go.json`. The driver wrote `go.json` only after both ready files existed. On seeing it, each process started the concurrent chat turn, waited 50 ms, recorded `transferStartHrtimeMs` immediately before the first of 200 512 KiB `device.pull` asks, transferred 100 MiB (`104857600` bytes), and recorded `transferEndHrtimeMs` after the last ask. Overlap is `min(end) - max(start)` and the overlap fraction is that interval divided by the shorter transfer.
- **Path confirmation.** The result records the active path kind and id before, after each ask, and after the transfer, the selected WebRTC candidate pair, and relay WebSocket message counter deltas over the transfer. A direct run counts as direct only when every sample reports `direct`, the candidate pair is `host->host/UDP` before and after, and the relay delta is 0 sent and 0 received. An address run must report only `address`.
- **Order and counts.** Twelve pairs ran in an ABBA order over the two revisions: base, patched, patched, base, base, patched, patched, base, base, patched, patched, base. Six paired transfers ran per revision (12 paired transfers total), each with 20 RPC calls and 30 first-token turns per path. All 12 pairs succeeded on attempt 1; an earlier trial run had one direct local relay startup timeout before the barrier and its data is not used. Synthetic loopback with Node v24.24.0.
- **Command.** In the temporary workspace (`$WORK`), with `TMPDIR="$WORK/t"`: `node "$WORK/harness/pair-runner.mjs" --out "$WORK/results/paired" --pairs 6 --rpc 20 --tokens 30 --transfer-bytes 104857600`. The driver invoked each address process with `--path address` and each direct process with `--path direct --local-relay --ice host`, both with `--runs 1 --rpc-calls 20 --token-runs 30 --transfer-runs 1 --transfer-bytes 104857600`. The committed `scripts/connect-bench.mjs` has no barrier or paired mode.

### Barrier and path checks

| Revision | Paired transfers | Transfer overlap p50 (spread) | Start skew p50 (max) | Barrier observed skew p50 (max) | Direct path during transfer | Direct candidate pair | Relay delta during transfer | Address path during transfer |
| --- | ---: | --- | --- | --- | --- | --- | --- | --- |
| Base | 6 | 1070.21 ms (54.42 ms; min 1041.12, max 1095.54) | 1.29 ms (1.77 ms) | 0.10 ms (0.27 ms) | `direct` in 6 of 6, all 200 ask samples, path id 2 | `host->host/UDP` 6 of 6 before and after | 0 sent, 0 received in 6 of 6 | `address` in 6 of 6, path id 0 |
| Patched | 6 | 1077.05 ms (90.10 ms; min 1058.42, max 1148.52) | 0.86 ms (1.71 ms) | 0.71 ms (0.81 ms) | `direct` in 6 of 6, all 200 ask samples, path id 2 | `host->host/UDP` 6 of 6 before and after | 0 sent, 0 received in 6 of 6 | `address` in 6 of 6, path id 0 |

All 12 transfers overlapped for 0.998 to 1.000 of the shorter transfer (overall overlap p50 1073.91 ms, spread 107.40 ms; start skew max 1.77 ms; barrier observed skew max 0.81 ms). Chat began a median 52.83 ms (address) and 53.90 ms (direct) before transfer start after the barrier; chat overlap with the transfer interval had p50 1127.63 ms (spread 105.14 ms).

### 100 MiB throughput and interactive gaps

Throughput and elapsed are the median of the six per-run values with the spread (max - min) in parentheses. Direct versus address is the per-pair ratio of direct throughput to the address throughput measured at the same time, with the ratio of the two medians in parentheses. Chat gap values are medians of the per-run p50 and p95 with the spread across runs in parentheses; growth is the median per-run change from that run's 399-gap baseline p95 to the during-transfer gap p95, with the range in parentheses.

| Revision | Path | Runs | Throughput p50 (spread) | Elapsed p50 (spread) | Direct vs same-time address |
| --- | --- | ---: | --- | --- | --- |
| Base | Address | 6 | 93.33 MiB/s (4.61) | 1071.46 ms (52.71) | Baseline |
| Base | Direct host | 6 | 90.33 MiB/s (5.90) | 1107.07 ms (73.45) | 96.84% p50 (94.35% to 97.67%; p50 medians 96.79%) |
| Patched | Address | 6 | 92.74 MiB/s (7.40) | 1078.33 ms (89.98) | Baseline |
| Patched | Direct host | 6 | 89.69 MiB/s (7.97) | 1114.96 ms (102.64) | 96.63% p50 (95.12% to 99.19%; p50 medians 96.71%) |

Patched minus base throughput p50 was -0.71% on direct (+7.89 ms elapsed) and -0.63% on address (+6.87 ms elapsed), inside the paired spread; the median per-pair direct-to-address ratio changed from 96.84% to 96.63% (ratio of medians 96.79% to 96.71%).

| Revision | Path | Runs | During-transfer chat samples | Gaps n | Gap p50 (spread) | Gap p95 (spread) | Baseline gap p95 (spread) | Gap p95 growth |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | --- |
| Base | Address | 6 | 628 | 622 | 10.17 ms (0.27) | 13.17 ms (1.47) | 11.18 ms (0.82) | +16.69% (14.63% to 21.07%) |
| Base | Direct host | 6 | 660 | 654 | 10.07 ms (0.19) | 11.65 ms (0.52) | 11.38 ms (0.55) | +2.23% (-1.41% to 4.02%) |
| Patched | Address | 6 | 637 | 631 | 10.14 ms (0.26) | 12.60 ms (1.21) | 11.32 ms (0.52) | +12.42% (4.97% to 14.67%) |
| Patched | Direct host | 6 | 668 | 662 | 10.02 ms (0.10) | 11.64 ms (0.72) | 11.37 ms (0.57) | +1.88% (-0.77% to 8.17%) |

Each baseline row has 399 gaps per run (2,394 gaps over 6 runs). Direct gap p95 growth stayed under the 20% Rule 4 allowance in all 12 direct runs; one base address run reached 21.07% and the patched address maximum was 14.67%. Patched minus base median growth was -0.35 percentage points on direct and -4.27 points on address, within the per-run spread.

### RPC and first token

RPC is 20 `features.report` calls per process across 6 processes per path and revision (120 samples per row); first token is 30 sequential turns per process across the same 6 processes (180 samples per row). Per-run columns are the median of the six per-run p50 or p95 values with the spread across runs in parentheses. Samples are pooled for the p50, p95, min, max, and spread columns.

| Revision | Path | RPC n | RPC p50 | RPC p95 | RPC spread | RPC per-run p50 (spread) | First token n | First token p50 | First token p95 | First token spread | First token per-run p50 (spread) |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |
| Base | Address | 120 | 0.059 ms | 0.383 ms | 1.984 ms | 0.050 ms (0.034) | 180 | 8.231 ms | 15.531 ms | 16.737 ms | 8.282 ms (0.439) |
| Base | Direct host | 120 | 0.137 ms | 0.288 ms | 0.564 ms | 0.136 ms (0.113) | 180 | 13.733 ms | 17.847 ms | 15.771 ms | 13.735 ms (1.188) |
| Patched | Address | 120 | 0.083 ms | 0.381 ms | 0.580 ms | 0.073 ms (0.066) | 180 | 8.569 ms | 15.309 ms | 16.199 ms | 8.410 ms (0.716) |
| Patched | Direct host | 120 | 0.143 ms | 0.283 ms | 0.630 ms | 0.122 ms (0.115) | 180 | 13.788 ms | 16.921 ms | 14.907 ms | 13.599 ms (0.795) |

Patched minus base RPC p50 was +0.024 ms on address and +0.006 ms on direct; p95 changed by -0.002 ms and -0.005 ms, all inside the spreads. Patched minus base first token p50 was +0.338 ms on address and +0.054 ms on direct; p95 changed by -0.222 ms and -0.926 ms, also inside the spreads.

The first-token sample distribution has a strong position effect in this harness. Across the six runs, the median at position 1 was 20.3 ms (base) and 19.8 ms (patched) on address and 18.3 ms and 18.1 ms on direct; direct positions 6 to 25 were mostly 13 to 15 ms, while positions 26 to 30 fell to 7 to 8 ms. The first-five-tokens-per-process subset (n = 30 per path and revision) gave direct p50 13.677 ms (base, spread 14.452 ms) and 8.631 ms (patched, spread 12.127 ms), and address p50 10.019 ms and 9.764 ms. The sequential table above (5 token runs per path) reported direct first token p50 6.72 ms before and 8.32 ms after, a +1.60 ms shift. That shift did not reproduce as a 180-sample direct shift (+0.054 ms p50, -0.926 ms p95) and is inside the per-run spread of the 30-sample distribution; because the 5-run p50 samples only the warm-up part of the sequence, the two numbers are not directly comparable. These paired loopback data do not support a first-token regression from the change and do not establish an improvement.

### Limits

- This is same-host loopback with synthetic processes, not a network, remote, or lossy-link measurement. Throughput, gaps, RPC, and first token here are bounded by local process scheduling, loopback IPC, and the fake model, and Rule 4 cut-over decisions still need the network rows.
- The paired barrier, timestamp recording, path sampling, and raw sample arrays exist only in temporary harness copies; no production or committed harness code was changed. The barrier uses files on one host and a shared monotonic clock, which would need clock synchronization across hosts.
- First-token latency depends on position in the sequential sample sequence (position 1 is roughly 18 to 20 ms and direct positions 26 to 30 are roughly 7 to 8 ms), so a 5-sample p50 is not comparable to the 30-sample p50 reported here.
- The direct candidate pair on loopback is `host->host/UDP` and the path id was 2 in all 12 pairs; this does not measure NAT hole punching or fallback under packet loss. Relay fallback would show as a non-`direct` path sample or a non-zero relay delta; neither occurred.
- The reported run completed all 12 pairs on attempt 1; an earlier trial run was discarded after one direct process hit the 60 s local relay startup timeout before the barrier, leaving no transfer data.

## Terminal redraw bytes

`packages/protocol/fixtures/terminal-state/redraw.json` replayed through `ScreenEmulator` and the state diff encoder, 48 states, decoded back into a client screen:

| Fixture | States | Raw bytes | Screen frame bytes | Frame/raw | Bytes per state | Limited by |
| --- | --- | --- | --- | --- | --- | --- |
| `redraw` (120x36 full redraws) | 48 | 280,681 | 8,598 | 3.1% | 179.1 | Deterministic fixture; no sampling and spread 0 |

## Cut-over rules

| Rule | Result | Evidence |
| --- | --- | --- |
| 1. Key reach connects on all three networks; UDP-blocking network uses relay | Met on the three networks | Relay and direct connect on loopback, lab, public relay, remote WPA2-Enterprise Wi-Fi, home Wi-Fi, and school Wi-Fi. School Wi-Fi, 5 runs each: Tailscale address 5/5, public relay 5/5, direct host 5/5 and direct STUN 5/5 attached (`host->host/UDP`) with Tailscale active; direct did not fall back to the relay. With Tailscale off on the Mac: relay 5/5, direct STUN 5/5 (`srflx->srflx/UDP`). LTE hotspot, 5 runs each: Tailscale 5/5, relay 5/5, direct STUN 5/5 (`host->host/UDP`, Tailscale active) |
| 2. Direct RPC RTT p50 within 2 ms or 10% of Tailscale; p95 within 20% | Passes measured networks; remote WPA2-Enterprise not rerun | Home Wi-Fi, 5 runs: small probe direct p50 4.86 vs 5.49 ms, p95 8.12 vs 22.68 ms; `app.version` direct p50 8.56 vs 7.73 ms (+0.83 ms), p95 13.33 vs 12.29 ms (+8.5%). School Wi-Fi, 5 runs: small probe direct host p50 8.17 vs 7.83 ms (+0.34 ms), p95 27.40 vs 33.70 ms; direct STUN p50 8.12 vs 7.83 ms (+0.29 ms), p95 18.06 vs 33.70 ms. Loopback and lab pass. The earlier remote WPA2-Enterprise failure (15.27 vs 10.29 ms) used `app.version` and was not repeated. LTE hotspot (Tailscale active, direct over the Tailscale interface): direct p50 50.77 vs 42.36 ms (+8.41 ms), p95 67.90 vs 55.35 ms (+22.7%), fails; rerun with Tailscale off |
| 3. Wi-Fi to LTE recovery p95 at most 2 s | Real switch fails; flap and relay reattach fixes measured in loopback and lab | Real switch (2026-12-18, Mac client, split, `--path direct --ice stun --network-watch --network-runs 5`, Tailscale active, 5 runs): all 5 recovered on direct with 1 ICE restart and 0 relay reconnects; recovery 3896.56, 7781.84, 18518.99, 735.34, 4905.98 ms -> p50 4905.98 ms, p95 16371.56 ms, spread 17783.65 ms. After the [Rule 3 fallback fix](#rule-3-network-change-fallback-fix-2026-12-18), 5 interleaved silent-switch runs: loopback recovery p50 11.50 ms, p95 16.72 ms (before 109.76, 109.97 ms); lab p50 306.54 ms, p95 473.57 ms (before 1403.23, 1404.20 ms), first RPC over the relay while direct restarts. Real switch (2026-12-19 `d1fb2651`, same setup with `--network-timeout-ms 180000`, 5 runs): all 5 recovered on the relay, 1 relay reconnect and 2 to 3 ICE restarts each; recovery 5523.41, 5356.38, 3008.54, 4994.43, 2999.65 ms -> p50 4994.43 ms, p95 5490 ms, spread 2523.76 ms; see [Rule 3 real switch after the fallback fix](#rule-3-real-switch-after-the-fallback-fix-2026-12-19). After the [relay reattach fix](#rule-3-relay-reattach-fix-2026-12-19), 5 interleaved silent-switch runs each side (direct peer and relay socket stopped): loopback recovery p50 41.93 ms, p95 53.02 ms (before 411.86, 414.42 ms; direct reattach p50 143.84 ms); lab p50 822.53 ms, p95 1460.69 ms (before 2160.61, 2523.57 ms; direct reattach p50 1235.23 ms); direct returned 5 of 5 in both. After the [session survival and flap fix](#rule-3-session-survival-and-flap-fix-2026-12-21), 20 loopback flap runs with 6 interface changes 300 ms apart, a 3 s relay stall, and a hung first relay reopen: 0 failures, recovery p50 308.14 ms, p95 315.99 ms, spread 14.89 ms, all 20 on relay with 1 relay reconnect and 0 new `connect-peer` events. Lab path-drop scenario still passes (p50 1224.70 ms, p95 1372.22 ms; post-fix recheck p50 1163.91 ms, p95 1483.41 ms). Real switch rerun pending; commands in [Re-run the Wi-Fi to LTE switch](#re-run-the-wi-fi-to-lte-switch) |
| 4. Direct 100 MB throughput at least 80% of Tailscale; chat gap p95 grows at most 20% | Loopback and lab pass; real rows pre-fix and rerun pending | Pre-fix real-network rows: home Wi-Fi direct throughput 3.62 vs 3.73 MiB/s (97.1%), chat gap p95 grew 93.8% (13.04 to 25.27 ms); school Wi-Fi direct host 4.59 vs 4.50 MiB/s (102.0%) and direct STUN 4.34 vs 4.50 MiB/s (96.4%) with chat gap p95 growth 46.0% (15.98 to 23.33 ms). After the [Rule 4 file backpressure fix](#rule-4-file-backpressure-fix-2026-12-18), 5 interleaved loopback runs give direct host 85.74 vs 90.58 MiB/s address (94.7%) with chat gap p95 median growth 4.4% (11.03 to 11.57 ms) against the 20% allowance; 5 interleaved lab 10 MB runs give direct 0.32 vs 0.26 MiB/s address (123%) with median gap p95 growth 5.6% under the 5% frame-loss model (wide loss-draw spread). Real-network rows predate both fixes; the split-client commands are in [Re-run the home Wi-Fi row](#re-run-the-home-wi-fi-row) |
| 5. 8 hours of heavy relay use under 50% of self-deployed limits | Passes measured window | 110,842 messages/hour in 60.44 s; 8 h -> 886,736 messages, 44.3% of Durable Object request limit and 27.7% of duration limit |

## Not run yet

The LTE hotspot rows (connect, RPC, first token) are in [LTE hotspot client](#lte-hotspot-client-mac-on-a-phone-hotspot-to-linux-home-server-2026-12-17); with Tailscale off on the Mac, direct did not attach and the relay carried the session; the 100 MB pull is not run yet. The school Wi-Fi rows above are not a substitute for the LTE hotspot. When the Mac is on the LTE hotspot, update the client bundle in `~/Maru/connect-bench` with the current `scripts/connect-bench.mjs` and `packages/protocol/dist`, then run the server side on the Linux home server, copy the session, and run the client on the Mac for each path:

```sh
# On the Linux home server, for each path:
#   Tailscale:   --path address --proxy-bind "$(tailscale ip -4)"
#   Relay:       --path relay
#   Direct:      --path direct --ice stun
node scripts/connect-bench.mjs --serve-session /tmp/connect-session.json --server-out /tmp/connect-server.json \
  --path direct --ice stun --runs 5 --rpc-calls 20 --token-runs 5 --transfer-runs 5 --transfer-bytes 104857600
maru device push <mac-device> /tmp/connect-session.json '~/Maru/connect-bench/session.json'
```

```sh
# On the Mac, connected to the LTE hotspot:
node ~/Maru/connect-bench/scripts/connect-bench.mjs --client-session ~/Maru/connect-bench/session.json --json ~/Maru/connect-bench/client.json
```

Use the address command with `--proxy-bind "$(tailscale ip -4)"`, the relay command for the public relay, and the direct command with `--ice stun` for direct WebRTC. Each path needs its own server process, session copy, and client run. On the school Wi-Fi above, direct attached 5 of 5 on both ICE modes; the relay path separately connected 5 of 5. On a network where direct does not attach, the split direct mode in `scripts/connect-bench.mjs` expects direct to attach and rejects after 20 s per attempt; the client writes the error and the `results.direct.failed` and `results.direct.attempts` counts to `--json`, posts an error marker so the server ends, closes its links, and exits non-zero. The relay path remains the connect check.

The Wi-Fi to LTE switch ran on the Mac client on 2026-12-18 and failed Rule 3 before the fallback fix (see [Rule 3 network-change fallback fix](#rule-3-network-change-fallback-fix-2026-12-18)). The lab scenario drops the direct path inside the harness and does not observe an OS interface change or reconnect the relay; `--network-watch-simulate` runs the fallback path without a manual switch. The Mac client runs the real switch with `--network-watch`; it watches the OS interfaces every second with the desktop app's `watchNetwork` helper, prompts `switch network now` on stderr for each of `N` runs, drops the active direct path to the relay and starts an ICE restart on the change, restarts ICE again on each further interface change, reconnects the relay session when the relay socket drops, and records `changeWaitMs` and `recoveryMs` from the detected change to the first answered `app.version` RPC (`interfaceChanges` and `rpcAttempts` in the per-run detail). `--network-timeout-ms` sets the timeout for each run (default 60 s). A timeout or error writes the result JSON to `--json`, posts the error marker to the server, and exits non-zero.

### Re-run the Wi-Fi to LTE switch

Update the client bundle in `~/Maru/connect-bench` with the current `scripts/connect-bench.mjs` and `packages/protocol/dist`, build the protocol and server on the Linux home server, start the server side, and copy the session to the Mac:

```sh
# On the Linux home server:
npm run build:deps && npm run build -w @chaeyn/classify-server
node scripts/connect-bench.mjs --serve-session /tmp/connect-session.json --server-out /tmp/connect-server.json \
  --path direct --ice stun --network-runs 5 --network-watch --skip-transfer --skip-chat
maru device push <mac-device> /tmp/connect-session.json '~/Maru/connect-bench/session.json'
```

```sh
# On the Mac, starting on Wi-Fi and switching to the LTE hotspot when prompted:
node ~/Maru/connect-bench/scripts/connect-bench.mjs --client-session ~/Maru/connect-bench/session.json \
  --network-watch --network-runs 5 --network-timeout-ms 60000 --json ~/Maru/connect-bench/client-rule3.json
```

The client prints `network watch: run 1 of 5 switch network now (timeout 60.0 s)` on stderr when it is waiting. Switch the Mac to the LTE hotspot then, and switch back for the next run. The result JSON has `results.networkWatch` with `recoveryMs` (p50, p95, spread) and per-run `detail` entries. The server command includes `--skip-transfer --skip-chat` to save hotspot data; the synthetic path-drop scenario remains available with `--network-runs 5` and no `--network-watch`.

## Left open

- The real-network Rule 4 rows (home and school Wi-Fi) have not been rerun after the ConnectMux send scheduling and file backpressure fixes (#2004); the home Wi-Fi split-client commands are in [Re-run the home Wi-Fi row](#re-run-the-home-wi-fi-row).
- The real Wi-Fi to LTE switch measured on 2026-12-18 recovered with p95 16371.56 ms, on 2026-12-19 with p95 110628.65 ms, and on 2026-12-19 with `d1fb2651` at p95 5490 ms; the relay reattach fix is measured in loopback (p95 53.02 ms) and lab (p95 1460.69 ms), and the [session survival and flap fix](#rule-3-session-survival-and-flap-fix-2026-12-21) is measured in loopback (p95 315.99 ms over 20 flap runs). The real Mac Wi-Fi to LTE and LTE to Wi-Fi runs cannot be run from this home server and are pending (#2004).
- Keystroke-to-screen time is not measured by the harness yet (#2004).
- The Rule 4 field rerun after the 2027-01-02 direct send queue fix is pending. The loopback paired control is in [Concurrent paired loopback control](#concurrent-paired-loopback-control-2027-01-02); a remote or lossy-link simultaneous control still does not exist.
- The LTE hotspot rows are still not run (#2004).
- The remote WPA2-Enterprise network (channel 100) has not been rerun with the small `features.report` RPC probe (#2004).
- Direct WebRTC on the school Wi-Fi attached on `host->host/UDP` with both machines' Tailscale active; raw UDP hole punching through the school network is not shown.
- Lab netem is a userspace frame model because this host does not allow unprivileged network namespaces. A root CI runner can use `tc netem` for packet-level loss and delay.
