# 0002. Foundational decisions

- Status: accepted; decision 2 superseded by [ADR 0013](0013-replace-openclaw-with-classify-server.md) (2026-11-18)
- Date: 2026-11-15

## Context

Initial product decisions from [PRODUCT.md](../PRODUCT.md) v0.2.

## Decision

1. **Source of truth:** the Linux home server stores notes and data; clients keep an offline cache.
2. **Engine:** OpenClaw (MIT) is consumed as an upstream dependency (Gateway + `@openclaw/gateway-client` / `@openclaw/gateway-protocol` pinned exactly, plus a Maru OpenClaw plugin). No fork.
3. **Clients:** Electron desktop first (macOS arm64), then web, then native SwiftUI iOS for personal use.
4. **Remote access:** Cloudflare Tunnel + Cloudflare Access for app traffic on the owner's own domain (per-device service tokens for native clients; Gateway keeps its own token auth); Tailscale for SSH/admin only.
5. **Reference code:** code from `lkh0310kr/workspace` is copied selectively without git history and recorded in `docs/PROVENANCE.md`; its vendored proprietary bundles are never copied.
6. **License:** MIT.

## Consequences

- OpenClaw upgrades require bumping client packages together with the Gateway and running smoke tests.
- Cloudflare terminates TLS and can see plaintext; highly sensitive payloads may need app-level encryption later.
- Written permission or a license from the `workspace` author is required before open-sourcing.
