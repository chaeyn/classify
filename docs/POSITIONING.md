# Classify positioning

> Status: **draft direction (2026-11-15)** · product lock lives in [PRODUCT.md](PRODUCT.md) §1  
> This page is the short statement of what Classify is and how it differs. Implementation detail stays in specs and ADRs.  
> Update 2026-11-18: the engine moved from OpenClaw to Classify Server ([ADR 0013](adr/0013-replace-openclaw-with-classify-server.md), [spec 0027](specs/0027-classify-server.md)). Read "OpenClaw template" below as a Classify Bot folder and "OpenClaw gateway nodes" as machines Classify Server runs work on. The positioning does not change.

## One line

**Classify is the on-prem control plane for CLI-like agent bots across your machines.**

In one sentence: **Classify is an on-premises control plane that ties together agent bots that run like a CLI on your own machines.**

## What Classify is

| Layer | Meaning |
| --- | --- |
| **On-premises** | Data, keys, memory, and workers stay on infrastructure you run (your own server / your machines). Not a hosted bot SaaS. |
| **AI Agent Bot** | A package you *run* (skills + template), not only a chat thread. Standard Agent Skills (`SKILL.md`); Classify Bot = OpenClaw template package. |
| **CLI code-tool UX** | Intent in → execute in a real environment → leave an artifact (file, briefing, patch, run log). Chat is the surface, not the finish line. |
| **Multi-device orchestration (differentiator, not category name)** | One control plane routes work across nodes (e.g. a Mac + an always-on server; later optional workers). Hand-carrying context between devices is a **failure signal**. |

**Described first as:** on-prem + CLI-like agent bots.  
**Described second as:** works across your machines — one control plane.  
“Multi-agent orchestration” alone is not the description: the phrase is widely used and leaves out on-prem and the bot run UX.

## Failure we remove

| Failure | Classify response |
| --- | --- |
| Cloud bot lock-in / hard export | On-prem bots + portable skills |
| Coding CLI is strong but day-life bots live elsewhere | Same plane: CLI-like bots + workspace clients |
| Multi-agent work is opaque | Live runs in the app |
| Same job dies when you change device | Control plane routes steps; artifacts land in one sink |

A lesson reused from coding harnesses such as OmO: *human intervention mid-run is a failure signal.*  
Classify translation: *re-explaining context while hopping machines is a failure signal.*

## Layers (do not collapse)

```text
ulw / run trigger
    → Classify (orchestrator + UI)
        → Classify Bot(s)          # CLI-like unit of work
            → Skills (SKILL.md)
        → device workers       # OpenClaw gateway nodes, etc.
            → on-prem data/tools
```

- **Skill** = hammer.  
- **Classify Bot** = carpenter you can `run`.  
- **Device worker** = where it executes.  
- **Classify app** = control plane + live observation.  
- **ulw** = the one-shot invoke path (name TBD; behavior first: `run → route → exec → artifact`).

## Competitive frame

| Peer | Usual scope | Classify gap |
| --- | --- | --- |
| Coding harnesses (e.g. OmO, Claude Code, Codex) | Strong **single-machine** agent loops | Personal multi-device + on-prem day-life bots |
| Hosted assistant bots | Easy bots, cloud home | Your server, exportable skills/bots |
| Open agent runtimes (e.g. OpenClaw) | Runtime / gateway | Productized bots, UI, routing promise |
| Chat-only OSS bot apps | Conversation first | CLI-like completion + workspace + multi-node path |

Closest open chat-bot app: OpenMausBot — see PRODUCT.md comparison table.  
Classify is **not** trying to be a clone of an existing coding harness. Measures of success: daily real use in place of hosted bots, a five-minute install path, portable bot/skill packs, then multi-node demos.

## Hero copy

**Two lines**

```text
Classify — on-prem agent bots, orchestrated across your machines.
Coding-CLI UX. Your data stays home.
```

**One line**

```text
Classify: agent bots that run like a coding CLI on your own machines — several machines, one place.
```

## Not the hero line

- Full “Notion + second brain + calendar + everything” replacement (that is a **result of daily use**, not the core positioning).
- “Multi-device multi-agent orchestration” as the only sentence.
- Model leaderboard claims.
- Unshipped mesh diagrams before a two-node demo exists.

## MVP orchestration scope

Start with **two nodes** (a local Mac client + a worker on an always-on server).  
Windows computer-use and large device meshes stay in [FUTURE.md](FUTURE.md) until the control-plane contract is real.

## Related

- [PRODUCT.md](PRODUCT.md) §1 — product definition  
- [adr/0004-skills-first-and-classify-bots.md](adr/0004-skills-first-and-classify-bots.md)  
- [specs/0006-classify-bots-and-skills.md](specs/0006-classify-bots-and-skills.md)  
- [FUTURE.md](FUTURE.md) — Windows computer-use, later workers  
