# 0003. Desktop toolchain

- Status: accepted
- Date: 2026-11-15
- Updated: 2026-11-25. `desktop-build` fails when the Apple signing secrets are missing, so a public release is never unsigned. Decision 7 still records the original Linux x64 AppImage. That package is no longer built. The desktop app ships macOS arm64 only. Maru Server on Linux is unchanged.

## Context

M0 needs an empty Electron app that runs on macOS arm64 and Linux, plus CI that runs typecheck, lint, test, and build (PRODUCT.md §8, §13). The reference repository uses electron-vite. The renderer must never see secrets (PRODUCT.md §4.4).

## Decision

1. **Monorepo:** npm workspaces (`apps/*`, `packages/*`) with one root `package-lock.json`. Node 24 or later.
2. **Desktop stack:** Electron (latest stable), electron-vite, React 19, TypeScript in strict mode.
3. **Quality tools:** Oxlint (type-aware where needed) with Prettier for desktop formatting, Vitest. See ADR [0012](0012-faster-ci-tooling.md) for the lint/typecheck/CI speed split from ESLint + `tsc --noEmit`.
4. **TypeScript version:** pinned to 6.0.x for emit (`tsc` / electron-vite). Typecheck uses `bun check` (ADR 0012).
5. **Renderer security baseline:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. The renderer reaches the main process only through a typed preload bridge (`window.classify`). The bridge exposes no secrets, tokens, or Node APIs.
6. **Module format:** the desktop package stays CommonJS, because a sandboxed preload script cannot be an ES module.
7. **Packaging:** electron-builder (exact version pinned) produces a macOS arm64 ZIP and DMG (the DMG without a blockmap) and a Linux x64 AppImage. `LICENSE` and `THIRD_PARTY_NOTICES.md` ship as `extraResources`. Builds run `packages/openclaw-bridge` first so the aliased workspace package is compiled before the Electron bundle. `ws` is a direct desktop dependency so the packaged main process can `require.resolve("ws/package.json")` at runtime (OpenClaw gateway-client loads it dynamically). Artifacts land in `apps/desktop/release/` (gitignored). macOS CI signs with a Developer ID Application certificate (`CSC_LINK` / `CSC_KEY_PASSWORD`) and notarizes via App Store Connect API key (`APPLE_API_KEY` path from `APPLE_API_KEY_P8`, plus `APPLE_API_KEY_ID` / `APPLE_API_ISSUER`). Team ID and certificate material stay in GitHub Actions secrets and are never committed. `APPLE_TEAM_ID` is unused for API-key notarization. When those secrets are absent, `desktop-build` fails instead of publishing an unsigned app. `desktop-beta-build` still packages unsigned so a dispatch without secrets can produce an app zip; those builds are not the public stable release. Hardened Runtime uses `build/entitlements.mac.plist` with only `com.apple.security.cs.allow-jit` (modern Electron); unsigned-executable-memory and disable-library-validation are omitted.

## Consequences

- The root scripts `typecheck`, `lint`, `test`, and `build` run in each workspace that defines them. New packages join CI when they add these scripts.
- Emit stays on TypeScript 6.0.x; typecheck uses `bun check` (ADR 0012).
- Each new capability for the renderer is a new, typed bridge method. Secrets stay in the main process.
- Signed and notarized Release/Actions builds open without a Gatekeeper bypass. Local unsigned packages still need the README bypass note.
