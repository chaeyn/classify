# 0013. Replace OpenClaw with Maru Server

- Status: accepted (decided 2026-11-18; implementation follows spec 0027 in phases)
- Date: 2026-11-18
- Issue: #323
- Related: spec [0027](../specs/0027-classify-server.md), [PRODUCT.md](../PRODUCT.md) §4·§5·§7·§10·§12
- Supersedes: decision 2 of [ADR 0002](0002-foundational-decisions.md) (engine = OpenClaw as an upstream dependency)
- Amends: [ADR 0004](0004-skills-first-and-classify-bots.md) (a Maru Bot is no longer an OpenClaw template), [ADR 0006](0006-gateway-token-storage.md) (the Gateway token goes away; sealed device identity stays), [ADR 0008](0008-workspace-locations.md) decision 7 (node status)

## Context

Maru was built on the OpenClaw Gateway as an unmodified upstream dependency (ADR 0002, PRODUCT.md §7). Two weeks of building on it showed the cost of that choice:

1. **Maru does not control the flow.** One reply can reach the client up to four times (live tool result, delivery-mirror row, chat final, history reload), so the desktop app carries a de-duplication layer and a notification settle window to hide it. Scheduler prompts, heartbeat markers, and silent-reply tokens arrive as transcript rows that Maru has to recognize and strip.
2. **The Gateway refuses things Maru's features need.** Workspace files outside an allowlist cannot be created, written, or deleted over RPC, so Workers use file records with a compare-and-swap inbox, memory "delete" writes an empty file, and group membership lives in one device's local storage. Spec 0020 and spec 0021 each carry a "Gateway gaps" list.
3. **Maru uses a small part of a large system.** The app calls 46 Gateway methods and subscribes to 9 events. Channels, nodes, plugins, templates, scopes, the config RPC, and the login wizard are either unused or used only to work around something.
4. **Every upgrade is a joint upgrade** of pinned client packages and the Gateway, with a compatibility table to maintain.

The decision on 2026-11-18 was to remove OpenClaw entirely and run Maru on its own server. The main reason is direct control of the flow. The goal is also not a feature-for-feature port: the replacement is designed around what Maru needs.

The replacement must: work with agent CLIs (Claude Code, Codex, and others) on several devices, serve subscription and API-key users of any provider equally, never leave a bot silent when a model fails, and let both Settings and the Maru bot change every setting.

## Decision

1. **Maru Server replaces the OpenClaw Gateway.** It is one daemon plus a `maru` CLI, in this repository, in TypeScript on the Node version the repo already requires. Spec 0027 is the design.
2. **Maru Server runs its own agent loop for bots.** The loop calls model providers through small adapters (three HTTP wire formats for API keys, plus the vendor's own agent CLI used as a model, over the Agent Client Protocol, for a subscription). Accounts are subscriptions or API keys, and each bot has an ordered fallback chain, so a failed model ends in another model's reply or a visible error with Retry (spec 0026 for what the user sees, spec 0027 §2.2 for the mechanism).
3. **Agent CLIs are Worker engines, not the bot runtime.** Claude Code, Codex, Cursor, and other agent CLIs run as Workers in tmux on any registered device. Maru does not follow one vendor's CLI.
4. **The server owns everything between the client and the model:** bots, the one conversation per bot (one session; no "New topic"), Workers, routines, approvals and the five permission modes, unread state, reactions, media. Each has one owner and one representation, so the client stops reconstructing state.
5. **One primary device holds the settings and the data.** The user registers the devices they can reach. Other devices run the same daemon in a joined role or are reached over ssh; they cache the settings read-only and sync on reconnect. A Worker is placed by pin, then by the bot's choice, then by free capacity (spec 0027 §2.9, §2.12).
6. **Every setting is a typed server method** that Settings and the `maru` CLI both call, so the orchestrator bot can add a device, connect an agent, or pick a model. Changes that affect who can act need the user's approval.
7. **No OpenClaw code is copied or forked.** The protocol, storage, and names are Maru's own. Import reads OpenClaw's data once, read-only.
8. **Migration is phased and every phase ships a working app** (spec 0027 §5). Until the switch-over phase, existing bots keep running on the Gateway and the existing rule "do not patch OpenClaw" stays in force. That phase deletes `packages/openclaw-bridge` and every OpenClaw code path.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| **Keep OpenClaw as one backend** behind a backend interface, with Maru Server as a second | Maru would keep the de-duplication, envelope stripping, scope fallback, and gap workarounds forever, and every feature would be built for the weaker backend. It is the "bolted-on" shape the owner wants to leave. A two-backend period exists only during migration and ends with a deletion. |
| **Fork OpenClaw** and change the flow inside it | Gives control, but Maru would own a large codebase of which it uses a small part, and would have to merge upstream changes into the parts it changed. PRODUCT.md §7 already ranked a fork as the last resort. |
| **Stay on upstream and contribute fixes** | The right default, and it was the plan. It does not fix the main problem: the flow (delivery, scheduling, sessions) is OpenClaw's design, not a bug to patch. |
| **Adopt another agent server** (for example run opencode's server under Maru) | Trades one foreign flow for another: its sessions, permissions, and storage would again sit between Maru and the reply, and it has no model fallback. Spec 0027 §7 compares four systems. |
| **Agent CLIs as the bot runtime** (no loop in the server, one adapter per CLI) | The conversation would live in each CLI's own session, so a fallback to another vendor loses the context, permission modes differ per CLI, and Maru follows one vendor's release schedule. A user whose subscription is ChatGPT would be second-class. The one system studied that works this way maintains a dozen CLI adapters with pinned versions. |

## Consequences

Good:

- One reply is one message. The de-duplication, mirror handling, and marker stripping in the desktop main process are deleted (about 1,400 lines in `chatDisplay.ts` and `parse.ts` alone).
- The Gateway gaps in specs 0020 and 0021 close: workspace files, Worker records, memory deletion, and group membership are server data with ordinary create, update, and delete.
- Web and iOS get a protocol designed for them, including terminal attach over the server.
- No pinned external client packages, no compatibility table, no joint upgrades.
- A bot answers from any provider the user has, and a model failure is visible and recoverable.
- Work can run on any registered device, and the reason for the choice is shown.
- The server's surface is small enough to read in a sitting.

Costs and risks:

- Maru now owns a server: its security, its data durability, and its upgrades. Spec 0027 §6 lists the risks.
- Maru now owns an agent loop: tools, context limits, retries, provider differences. This is the largest new cost. Spec 0027 keeps it small by rule (six tools, three wire formats, a size limit checked per phase) and §7 records what the large systems cost.
- Subscription use depends on each vendor's terms. Maru runs a vendor's sign-in itself only where the vendor publishes it for third-party or local apps, which today is ChatGPT token sharing; that token is sealed on the primary. Otherwise a subscription is reached through the vendor's own agent CLI and its sign-in, which today is Claude Code, and Maru holds no token for it. API keys always work (spec 0027 §8, questions 1a and 1b; revised 2026-11-19).
- Features OpenClaw had and Maru drops are gone: chat channels (Discord is dropped entirely, with no notifier), plugins, templates, dreaming, "New topic". Each is listed with a reason in spec 0027 §1.
- Workers depend on vendor CLIs whose flags and output formats change. One description per engine absorbs this, with a contract test against the installed CLI.
- Bot and skill packages are no longer installable into OpenClaw as they are. Skills stay standard Agent Skills (`SKILL.md`), which keeps them portable.
- The M1 date in PRODUCT.md §9 is not moved by this ADR. Migration phases 0 and 1 run beside the remaining M2 bug fixes, and nothing new is built on the Gateway (decided, spec 0027 §8, question 3).

## Follow-up

- PRODUCT.md §1, §4, §5, §7, §10, §12 and §14 are updated in the same PR as this ADR.
- `docs/openclaw-compat.md` and the OpenClaw rule in `AGENTS.md` are removed in phase 4.
- Spec 0026 (fallback chains and failed turns on the Gateway) stays the definition of what the user sees; its Gateway mechanism is replaced in phase 1 for Maru Server bots and deleted in phase 4.
- DESIGN.md and spec 0018 lose "New topic" and topic dividers in phase 4.
- Specs 0001–0006, 0008, 0009, 0018–0021, 0024, and 0025 describe behavior in Gateway terms. Each is updated by the phase that moves its feature, not in this PR.
