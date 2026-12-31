# Classify — Product definition (v0.5)

> Maintainer: @chaeyn · Version: v0.5 (2026-11-18: OpenClaw removed, Classify Server adopted)
> This document defines what Classify builds, why, and in what order. Implementation detail lives in specs (`docs/specs/`) and ADRs (`docs/adr/`); a separate `docs/architecture/` folder is planned and does not exist yet.
> For the short wedge and copy only, read [`POSITIONING.md`](POSITIONING.md) first.
> `Assumption:` marks a premise that is not yet verified or decided. Follow-up features outside the current milestones live in [`FUTURE.md`](FUTURE.md).

In this document, "home server" means the always-on machine that runs Classify Server: a home server, a VPS, or any other machine the user keeps running.

## v0.5 change summary

**Decision (2026-11-18): OpenClaw is removed completely and replaced by Classify's own server, "Classify Server" (with the `classify` CLI).** The main reason is direct control of the flow. OpenClaw features are not ported one by one. Only what Classify needs is designed again, and kept small. The reasoning and design are in [ADR 0013](adr/0013-replace-openclaw-with-classify-server.md) and [spec 0027](specs/0027-classify-server.md).

- Changed places carry a **(v0.5)** mark: §1 (layers, comparison table), §2, §3, §4.5 and §4.9, §5 (diagram, §5.1), §6, §7 (replaced in full), §9 (note on transition order), §10, §12, §13, §14, appendix.
- **The bot runtime is Classify's own agent loop.** Models are reached by subscription sign-in and by API key (BYOK). Each bot has a fallback chain, so a bot does not stop silently when a model fails (specs [0026](specs/0026-model-fallback-and-failed-turns.md) and 0027 §2.2). Agent CLIs such as Claude Code, Codex, and Cursor are Worker engines.
- **Devices are registered.** One main device holds settings and data. Other devices read the settings and cache them. Work is placed on a device by pin, then the bot's choice, then free memory and CPU (spec 0027 §2.9 and §2.12).
- **Every setting is changed through the same server API by the settings screen and by the Classify bot.** There are no hidden settings files.
- **Removed:** Discord as a chat, notification, and approval channel, and "New topic" (one bot has one session).
- **(Added 2026-11-25) Discord profile status.** The desktop app can show a fixed "using Classify" line on the local Discord profile. It is off by default, and it does not send a bot name or a message (spec [0047](specs/0047-discord-rich-presence.md)).
- **(Added 2026-11-19) Connectors and plugins.** A bot calls external services through connectors (MCP servers) instead of a browser. Plugins (bundles of connectors, skills, and settings) are installed from a catalog. A message that goes to another person stops as a draft card in every permission mode (spec [0028](specs/0028-connectors.md), §7).
- During the transition (up to spec 0027 phase 4), existing bots kept running on the OpenClaw Gateway, the earlier engine. Classify Server replaced it, and the body below describes Classify Server only.
- OpenClaw mentions in the v0.2–v0.4 summaries below are records of that time and are left as they are.

## v0.4 change summary

- Positioning fixed again: **on-premises control plane + CLI-like agent bots.** Multi-device orchestration is the **differentiator (secondary copy)**, not the category name (§1, [`POSITIONING.md`](POSITIONING.md)).
- Failure signals: cloud bot lock-in / chat with no artifact / **hand-copying context between devices**.
- Layers fixed: Skill → Classify Bot (`run`) → device worker → Classify app (orchestrator UI). The name "ulw" is not final; the behavior is `run → route → exec → artifact`.
- The comparison table gained a coding-harness column (single-machine multi-agent), and states that Classify is not a harness clone.
- Orchestration MVP scope: **two nodes, a Mac client and a home server worker**. Windows Computer Use and the like stay in FUTURE.

## v0.3 change summary

- Positioning: **open-source on-premises AI workspace.** Work that was spread over a hosted assistant bot, Claude Code, and the Workspace reference app moves into one desktop app on the user's own server (§1, comparison table).
- Open-source adoption became a **goal**. Going public is not the last step; it starts right after M1 (§9 public alpha, §14).
- The Workspace repository is a **design reference project**. Its author confirmed there is no license issue, so it does not block going public (§8, §11).
- The rule against committing personal data is explicit, and a git history scan before going public is on the checklist (§11, §13, `AGENTS.md`).

## v0.2 change summary

- Storage decision: **the home server (Linux) is the source of truth; clients hold an offline cache.** Supabase is not part of the default design.
- Notes and knowledge: **full replacement and full migration** of Notion, and of the MCP server of an Obsidian-based knowledge vault. Notes stay in an Obsidian-compatible vault of Markdown files that every bot uses (ADR 0021). Classify provides an MCP endpoint so agents keep working.
- Google: **Gmail, Calendar, and Drive**, across more than one Google account.
- **Remote work (home server terminal / Claude Code) is required** on Web and iOS.
- iOS: **native SwiftUI**, internal distribution (Xcode install or TestFlight internal testing, no App Store review).
- Milestones were reordered so that **replacing the previous assistant setup comes first**.
- License: **Apache-2.0** (changed from MIT on 2026-11-29; releases up to 0.2.1-beta.1 stay MIT).
- External access: **Cloudflare Tunnel + Access (app), Tailscale (administration)** (§5.1).
- GitHub is run at open-source quality from the start (§13).

---

## 1. One-line definition and why it exists

**Classify is an on-premises (Apache-2.0) control plane that ties together agent bots that run like CLIs across the user's machines.**

The short wedge, the copy, and the competitive frame are collected in [`POSITIONING.md`](POSITIONING.md). This section is the body of the product definition.

One line:

> Classify is the on-prem control plane for CLI-like agent bots across your machines.

### Wedge (ULW direction)

| Axis | Meaning |
| --- | --- |
| **On-premises** | Bots, memory, keys, and workers live on infrastructure the user runs. It is not a hosted assistant-bot SaaS. |
| **AI Agent Bot** | A **package that runs**, not a chat room. Standard Agent Skills (`SKILL.md`) + a Classify Bot (a bot folder: instructions, memory, working files). **(v0.5)** |
| **CLI code-tool UX** | Intent → execution in a real environment → an **artifact** (briefing, patch, file, run log). Chat is the surface, not the end. |
| **Across machines (differentiator)** | Work can be split over **several nodes**, such as the Mac app and a home server, and one control plane keeps it connected. Hand-copying context between devices is a **failure signal**. |

**Primary copy:** on-prem + CLI-like agent bots.  
**Secondary copy:** works across your machines — one control plane.  
**Do not use as the category name:** "multi-agent orchestration" on its own (the phrase is crowded, and it hides the on-prem and bot-run character).

The layers are not mixed.

- **Skill** = the hammer (`SKILL.md`)
- **Classify Bot** = the carpenter that can `run` (a template package)
- **Device worker** = a device Classify Server gives work to. It is a device the user registered: the main device, a device joined with `classify serve --join`, or a device reached over ssh **(v0.5)**
- **Classify app** = orchestrator UI + live observation
- **ulw** = the one-shot invoke path (name not final). Its promise: `run → route → exec → artifact`

The engine is **Classify Server**. Bots run on Classify's own agent loop (direct connection to model providers, subscription or API key, fallback). Agent CLIs the user already has (Claude Code, Codex, Grok Build, and others) run as Worker engines (§7). **(v0.5: the earlier engine was OpenClaw)**  
Desktop, Web, and iOS are thin screens over the same home server truth (§4).

The project was first named Maru (the central hall of a traditional Korean house, the space every room opens onto) and is now Classify. Bots, devices, and tools connect around Classify in the same way.

### Failures Classify removes

1. Routines and memory are tied to a cloud bot, so moving and backing up are hard.
2. Coding CLIs are strong, but calendar, mail, and routine bots live somewhere else.
3. To continue on a server or another device a task that was started on the Mac, a person has to explain the context again.
4. Subagents and background runs cannot be seen (§4.9).

### Comparison

| | Hosted assistant bot | OpenMausBot | Hermes Agent | OpenClaw | Coding harnesses (OmO, Claude Code, and others) | **Classify** |
|---|---|---|---|---|---|---|
| One line | Hosted assistant bot | Open chat app in the hosted-bot style | Powerful open agent | Open agent runtime | Single-machine multi-agent coding | **On-prem bot control plane + workspace** |
| First use | No setup | Signed installer | Works right after install | Needs Gateway and channel setup | Differs per tool | No setup (goal) |
| Openness | Closed | Open source (Apache-2.0) | Open source (MIT) | Open source (MIT) | Mixed | Open source (Apache-2.0) |
| Where agents run | Hosted service | Local + a cloud computer per bot | Self-run | Self-hosted | Usually one development machine | **The user's nodes** (Classify Server, v0.5) |
| Bot/skill package | Inside the app | Connected apps | Skills and tools | Plugins and skills | Harness-specific | **Classify Bot + standard skills** |
| Work continues across devices | Tied to the app | Chat-centered | Out of scope | Runtime only | Usually a single host | **Control plane goal** (MVP: app + home server) |
| Terminal and live runs | None | Chat-centered | Out of scope | Out of scope | Terminal-centered | Included in the app (§4.9) |

**The closest open chat alternative is OpenMausBot** ([milind-soni/OpenMausBot](https://github.com/milind-soni/OpenMausBot)). Classify differs in these ways:

1. **On-premises:** bots run on the user's Classify Server and workers, with no cloud computer per bot.
2. **CLI-like bot unit:** one run ends with an artifact, not with the end of a chat.
3. **Workspace + multi-node path:** terminal, live runs, and (as a goal) device routing.

Classify does not try to be **first in the same ring** as coding harnesses (OmO, Claude Code, Codex, and others). Those tools do the repository coding loop well. Classify puts **personal bots, approvals, skills, and device workers** on one plane.

OpenMausBot code is Apache-2.0, so it can be read and copied. Copied code is recorded under the rules of `docs/PROVENANCE.md` and `THIRD_PARTY_NOTICES.md`.

### Orchestration MVP scope

- **The minimum that can be claimed now:** **two nodes**, a Mac client and a home server worker, one place for artifacts, live run observation.
- **Later (`FUTURE.md`):** Windows Computer Use, a mesh of any N machines, a team mode with other people's devices, and so on.
- No oversized diagrams and no "orchestration OS" marketing before it is implemented.

### Why build it

- Hosted assistant bots, coding CLIs, notes, and calendars are scattered, so the same context is explained again and again.
- **What can be replaced is replaced by Classify bots and skills.** What does not need replacing is connected inside Classify.
- Classify is **open source (Apache-2.0)**, so that anyone with a home server can run the same plane (§14).
- Assumed success measures: sustained real use without a hosted bot, a five-minute install path, portable bot and skill packs, and later a two-node demo. Star count is not a goal.

---

## 2. Target users

| When | User | Meaning |
|---|---|---|
| Now (M0–M1) | The maintainer, as the single first user | Decisions follow one real workflow and are made fast. A general-purpose settings UI is deferred. |
| From the public alpha (right after M1) | Open-source users: developers who can run their own server | They need a one-line install, a first run with no setup, and personal settings kept separate (§14). |

Assumption: early open-source users are developers who can run Classify Server themselves on a home server or a VPS **(v0.5)**. A hosted service for non-developers is out of scope.

---

## 3. Policy per tool

| Tool | Policy | How it appears in Classify |
|---|---|---|
| Previous hosted assistant bot | **Replace** | A Classify bot (AI assistant), shown in Classify's assistant panel (M1). The engine moved to Classify Server (v0.5) |
| Notion | **Full replacement + full migration** | Notes, documents, and database features. After migration the Notion connection becomes read-only and is then removed (M3) |
| Obsidian vault with an MCP server (knowledge base) | **Replace the MCP server, keep the vault** | The vault folder stays the notes store and Classify reads and writes it (ADR 0021). **Classify provides the MCP endpoint** for agents, so existing agents keep working (M3) |
| Google (more than one account) | **Use fully** | Gmail, Calendar, and Drive on each connected account. In M1 the bot uses them through CLIs and skill scripts on the home server (v0.5). The Classify calendar UI comes in M4 |
| Calendar | **Replace (view)** | Classify's own calendar view + two-way sync with Google Calendar (M4) |
| Figma | **Integrate** | Link previews, embeds, Figma MCP |
| Discord | **No chat channel (v0.5). Optional profile status.** | Discord is not a notification or approval channel. The desktop app can show "using Classify" on the local Discord profile, off by default, with no bot name or message (spec [0047](specs/0047-discord-rich-presence.md)) |
| System default browser | **Integrate (keep using)** | Links open in the system default browser. A browser that offers a local MCP server or CLI is connected that way |
| Claude Code | **Integrate** | Runs in the desktop terminal pane. Web and iOS run it through the home server's remote terminal |
| flow (collaboration tool) and other MCP servers (for example Cloudflare) | **Keep** | Connected as MCP servers registered in Settings. The assistant uses them as tools (v0.5). Flow is in the built-in catalog and signs in with one click (#986) |

---

## 4. Design principles

1. **The home server is the source of truth.** Notes, knowledge, memory, to-dos, calendar, events, and the audit log are stored and served by the Linux home server. Clients hold only an **offline cache**. (Decided 2026-11-15)
2. **Clients are thin.** Desktop, Web, and iOS are screens over the server API (v0.5: Discord removed). Business rules are not duplicated per client.
3. **High-impact actions go through approval + audit.** Sending mail, creating or changing important events, changing files, publishing externally, and paying run only after a person approves, and are recorded. Approvals for unattended runs have an **expiry time**.
4. **Secrets are not exposed to the model.** Tokens and OAuth grants are held only by the server (or the Desktop main process). The model and the renderer receive handles only.
5. **Classify Server holds the flow directly, and the server stays small.** Replies, Workers, routines, approvals, and read state exist once, on the server. Clients only draw. The bot's agent loop is also Classify's own, so it does not follow one vendor's CLI, and a turn ends with a reply or a visible error. Every setting is changed through the same API by the settings screen and by the Classify bot. Features that are not needed are not added. (§7, ADR 0013) **(v0.5: the earlier principle was "ride on OpenClaw without patching it")**
6. **States are not mixed.** "Saved to local cache", "saved on the server", and "backed up externally" are shown as different states. (An invariant taken from the reference repository)
7. **Spec first, then docs + AGENTS.md.** AI agents write code alongside people, so boundaries and rules are fixed in documents first.
8. **Work happens on the home server; the screen is anywhere.** Always-on execution and remote work (terminal, Claude Code) stay on the home server. The Mac, the web, and the iPhone are screens that connect to it.
9. **Everything that is running is visible in Classify in real time and can be steered.** Everything the assistant starts appears in Classify: chat runs (Working-for trace + tool steps), Workers (row → Worker pane, with an input for follow-up instructions), and Claude Code background runs (live terminal). The user looks only at Classify, so important work must not run where it cannot be seen. (Decided 2026-11-15; specs [0001](specs/0001-assistant-panel.md), live work view, and [0005](specs/0005-background-runs.md))
10. **People do not carry context between devices.** Even with agents and bots on several nodes (the Mac, the home server, later workers), Classify's control plane carries the intent, state, and artifacts of one task. Copy-paste and re-explaining are treated as a failure signal, not as a collaboration feature. The MVP is two nodes (app + home server). (Decided 2026-11-15, [`POSITIONING.md`](POSITIONING.md))

---

## 5. System structure

```mermaid
flowchart LR
  subgraph Clients["Classify clients (thin screens + offline cache)"]
    D["Desktop (Electron, macOS first)<br/>panes: editor, terminal, browser, assistant"]
    W["Web"]
    I["iOS (SwiftUI)"]
  end

  subgraph Home["Linux home server (source of truth)"]
    MS["Classify Server (main device: one daemon + classify CLI)<br/>bots, agent loop, conversations, Worker placement, routines, approvals, devices"]
    TM["tmux<br/>Workers (agent CLIs), terminals"]
    ST[("SQLite + files<br/>bot folders, media, runs")]
    API["Notes and knowledge (M3, a module of Classify Server)<br/>notes, collections, MCP endpoint, sync (Yjs)"]
  end

  DV["Other registered devices<br/>classify serve --join or ssh<br/>Workers, terminals, settings cache"]

  subgraph Ext["External services"]
    MP["Model providers<br/>subscription or API key, fallback"]
    GG["Google accounts<br/>Gmail, Calendar, Drive"]
    FG["Figma MCP"]
    FL["Flow (catalog connector)"]
  end

  EDGE{{"Cloudflare Tunnel + Access<br/>the user's domain (§5.1)"}}

  D -- "WebSocket + HTTP (Classify protocol)" --> MS
  W & I --> EDGE --> MS & API
  MS -- "HTTPS" --> MP
  MS --> TM
  MS --- ST
  DV -- "device connects to the primary (same protocol)" --> MS
  MS --> GG & FL & FG
  D -- "local MCP" --> AS["Local browser (on the Mac)"]
  D -- "local node-pty, tmux" --> LT["Terminals on this computer"]
  API -- "MCP endpoint" --> AG["External agents (Claude Code and others)"]
```

**(v0.5)** The OpenClaw Gateway and the Classify OpenClaw plugin left the diagram, and Classify Server took their place. The detailed design is [spec 0027](specs/0027-classify-server.md).

- **Classify app ↔ Classify Server:** one WebSocket (requests, responses, events) and HTTP (media, pairing, terminals). Events are numbered, so after a disconnect the client resumes from the last number it saw. One reply is one message.
- **Classify Server ↔ model:** one bot turn is an agent loop inside the server. The server assembles instructions and memory, calls the model provider directly, and decides permission before it runs a tool. When a model fails, the server retries and then moves down the bot's fallback chain. If everything fails, the conversation shows an error row with a retry action. A bot uses server features (send a file, Workers, routines, bot-to-bot messages, settings) through the `classify` CLI. Routine and briefing results enter that bot's chat as a collapsible card, and the user can reply right below it. There is no separate briefing tab, and a run with nothing new to report leaves nothing in the chat. Routines use the computer's time zone by default.
- **Devices:** one main device holds settings, data, and secrets. Other devices connect to the primary and cache the settings (readable offline, resumed on reconnect), and run Workers and terminals. Where work runs is decided by pin → the bot's choice → free memory and CPU.
- **Workers and terminals:** the daemon on a device starts agent CLIs directly in tmux and watches them. Terminals on registered devices are attached from Web, iOS, and Desktop through the server. Sessions stay on the server, so they survive a dropped connection. Desktop also opens terminals on "this computer" with its own process.
- **Storage:** structured data is one SQLite file. What people edit (instructions, profile, memory, working files) is files in the bot folder.
- **Notes and knowledge (M3, decided 2026-11-24):** a module of Classify Server, not a separate service. It runs in the same process and stores notes in the same SQLite file through `node:sqlite`, so backup, the move of the main device, and event resume cover it. Each note is a Yjs document with a Markdown body (the **Yjs sync concept** of the reference repository's PKMS). Classify Server also serves the **MCP endpoint** for agents, replacing a separate knowledge-base MCP server. Design: spec [0040](specs/0040-documents-and-knowledge.md), ADR [0016](adr/0016-documents-in-classify-server.md). Calendar data (M4) is designed in its own spec.
- **Google:** the bot connects Gmail, Calendar, Drive, Docs, Sheets, and Slides through Google's own Workspace MCP servers (`GOOGLE_MCP_ENABLED = true`, spec [0046](specs/0046-google-mcp-gateway.md), spec [0131](specs/0131-google-workspace-connectors.md)). The Gmail, Calendar, and Drive gateway connectors keep working beside them only until 2027-02-01. It uses, only to send an approved mail draft, Google's Workspace CLI `gwscli`. From 2027-02-01 it never calls Google's REST APIs, and it keeps data from Workspace for at most 30 days (spec [0046](specs/0046-google-mcp-gateway.md), from Google's Workspace AI Tools Addendum of 2027-02-01). Tokens stay on the home server.

### 5.1 External access — Cloudflare Tunnel + Access, Tailscale for administration

**Decision (2026-11-15):** app traffic goes through **Cloudflare Tunnel + Cloudflare Access**; SSH and administration screens go through **Tailscale**. These are the reference setup. A user may put a different tunnel or VPN in front of the server.

- **Why:** with Tunnel, the server opens an outbound connection to Cloudflare (port 7844), and clients connect to an ordinary HTTPS address. It **keeps working when Tailscale is off on the client or the server**. The official documentation of the two tools describes no conflict between them.
- **Subdomains (assumption):** `classify.<your domain>` (app web, API, and Classify Server; the earlier `gateway.` subdomain was dropped in v0.5) and `ssh.<your domain>` (an optional emergency SSH path for when Tailscale is down).
- **Authentication:** browsers use Access email sign-in. iOS and Desktop use a per-device **service token** (kept only in the Keychain or the Electron main process, and revoked one by one if a device is lost). Access's strict service token mode is on. The server verifies the `Cf-Access-Jwt-Assertion` JWT, and **Classify Server's device-signature authentication stays on as well** (a double lock; v0.5: a public key per device instead of a shared token).
- **Server-side rules:** Classify Server binds only to `127.0.0.1` and a Unix socket, and is exposed only through the Tunnel. The server does not use an exit node. Funnel is not used. One WAF/rate-limit rule on the server host name.
- **Remote terminal:** opened only as a WebSocket behind Access, and every session start is written to the audit log.
- **Known limits:** Cloudflare terminates TLS at its edge, so it can see traffic in plain text. Responses time out after 125 seconds of waiting (streaming is fine as long as bytes keep flowing). Request bodies are limited to 100 MB. WebSockets are kept alive with a ping every 20–30 seconds, and reconnect is implemented. The number of free Zero Trust seats must be checked in the dashboard (assumption: 50).
- **Sources:** the official documentation for Cloudflare Tunnel, Access, service tokens, and connection limits, and the Tailscale documentation on exit nodes, Linux DNS, and Funnel (as read on 2026-11-15).

---

## 6. Feature areas and platform support

Legend: ● supported · ◐ reduced support · ○ not supported · (Mn) milestone that introduces it

| Area | Core features | Desktop | Web | iOS |
|---|---|---|---|---|
| AI assistant panel | Bot chat, approval prompts, session history, morning briefing, routines (skill → scheduled run), memory and profile, subagents | ● (M1) | ● (M5) | ● + voice (M6) |
| Google integration | Gmail, Calendar, and Drive on more than one account (through assistant tools) | ● (M1) | ● (M5) | ● (M6) |
| Workspace shell | Tiled panes (own split tree, [ADR 0010](adr/0010-tiled-pane-layout.md)), saved layouts, command palette | ◐ single window (M1) → ● (M2) | ◐ single/two-way split (M5) | ◐ tab switching (M6) |
| Developer tools | Terminal (sessions kept), Claude Code runs, built-in browser pane | ● local + remote terminal (M2) | ● remote terminal (M5) | ● remote terminal (M6) |
| Notes and knowledge | Markdown editing (CodeMirror + live preview), links/backlinks, search, database-style collections, sync (Yjs), MCP. Stored in Classify Server's SQLite (spec [0040](specs/0040-documents-and-knowledge.md)) | ● (M3) | ● (M5) | ◐ reading and quick notes (M6) |
| Calendar | Day/week/month views, Google Calendar sync, event suggestions from the assistant (applied after approval) | ● (M4) | ● (M5) | ● (M6) |
| Integrations | Figma preview/MCP, local browser MCP, Flow as an assistant tool (catalog connector) (v0.5: Discord removed) | ● | ◐ no local browser | ◐ mostly notifications |

### Done criteria per area (summary)

- **Assistant:** what the previous assistant setup did (briefings, questions, delegation, checking mail and calendar) can be done in the Classify panel, and approval requests arrive in the panel (v0.5: Discord removed).
- **Shell:** after an app restart, the pane layout, open documents, and terminal sessions are restored.
- **Developer tools:** a Claude Code session on the home server can be opened from Web or an iPhone away from home, and the session continues after a disconnect and reconnect.
- **Notes and knowledge:** a document written on Desktop appears on Web within 5 seconds, offline edits merge after reconnect, and agents can search, read, and write through MCP.
- **Calendar:** Google Calendar changes show up in Classify, and events the assistant creates stay in a "suggested" state until approved.

---

## 7. Classify Server and the agent runtime

**(v0.5: this section was replaced in full.)** The earlier text described "consume OpenClaw as an upstream dependency without forking it". The 2026-11-18 decision removed OpenClaw and moved to Classify's own server ([ADR 0013](adr/0013-replace-openclaw-with-classify-server.md)). The record of the earlier approach remains in [ADR 0002](adr/0002-foundational-decisions.md). The compatibility document that pinned the OpenClaw version was deleted with the move to Classify Server.

### Composition

| Layer | Approach |
|---|---|
| Server | Classify Server: one daemon + the `classify` CLI. Built in this repository in TypeScript. One SQLite file and bot folders |
| Bot runtime | Classify's own agent loop. Model provider adapters make every provider work the same way: API keys use one of three HTTP formats, and a subscription is reached by connecting that vendor's agent CLI over ACP and using it as a model. The tool set is kept small |
| Worker engines | Agent CLIs the user installed and signed in to (Claude Code, Codex, and Grok Build first; later other CLIs that speak ACP). They run in tmux on any registered device |
| Devices | One main device (settings and data) + registered devices (`classify serve --join` or ssh). Other devices cache the settings read-only |
| Model accounts | Both subscriptions (the sign-in of that vendor's agent CLI is used as it is; Classify does not store subscription tokens) and API keys (BYOK). An ordered fallback chain per bot. The model list is fetched live per account and cached. Secrets live only in the sealed store on the main device. If there is no way to seal, saving is refused (no plain-text storage) |
| Client connection | Classify protocol (WebSocket + HTTP), with public-key pairing per device |
| Notes and knowledge | A module of the same daemon (M3): notes as Yjs documents in the same SQLite file, FTS5 search, and the MCP endpoint for outside agents (spec [0040](specs/0040-documents-and-knowledge.md), ADR [0016](adr/0016-documents-in-classify-server.md)) |
| Extensions | Standard Agent Skills (`SKILL.md`) and a **plugin system**. A plugin is an install unit that bundles connectors (one external service = one MCP server), skills, and settings. Plugins are found in a catalog, installed, and signed in to. A connector is attached to an account and shared by every bot, and one service can have several accounts (one default). A plugin does not run code inside the server and does not hook into the loop (spec [0028](specs/0028-connectors.md)). The built-in skills are `classify`, `jobs`, and `visualize`. The briefing and mail-send skills are optional plugins in this repository (`plugins/brief/`, `plugins/mail-send/`), installed with `classify plugin install --folder <path>` |

### Principles

1. **Hold the flow directly.** Message delivery, scheduling, Workers, approvals, and read state are decided in one place, on the server.
2. **Stay small.** Things OpenClaw had but Classify does not use (channels, plugins that run code inside the server, templates, scopes) are not built. A Classify plugin is a bundle of connectors, skills, and settings (spec 0028). The list and the reasons are in spec 0027 §1; the comparison with other systems is in §7 of that spec.
3. **A person always sends a message that goes to another person.** Mail, messages, and comments stop as a draft card even under Full access, and leave only when the user presses send (spec 0028 §7, decided 2026-11-19).
4. **A turn does not end silently.** When a model fails, the order is retry → fallback → a visible error with a retry action. Changes in providers and CLIs are absorbed in one place, the adapter.
5. **OpenClaw code is not copied.** Existing data is moved once, read-only, with the importer (`classify import openclaw`).

### Transition

Each phase ships a working app (spec 0027 §5): 0 server skeleton, CLI, protocol → 1 chat with one bot (own loop; API key → subscription account → model list, with fallback; then connectors and plugins) → 2 Workers and agent engines → 3 routines and briefings → 4 import, switch-over, and deletion of OpenClaw code → 5 device joining and automatic placement. Until phase 4, existing bots stayed on the OpenClaw Gateway, the earlier engine, and OpenClaw was used unmodified during that time. Phase 4 replaced the Gateway with Classify Server and deleted the OpenClaw code.

---

## 8. Workspace repository (lkh0310kr/workspace) — design reference project

The Workspace repository is a **design reference project**. Classify is built from scratch in a new repository (`github.com/chaeyn/classify`) and takes structure and concepts from Workspace. Only when code has to be copied is it selected, copied **without git history**, and modified, and the copied code is recorded in [`PROVENANCE.md`](PROVENANCE.md).

What is taken as reference:

| Taken (concept/code) | Notes |
|---|---|
| Electron shell + tiled panes (flexlayout-react) | electron-vite structure as reference |
| CodeMirror 6 editor + Markdown live preview | |
| Terminal structure: renderer terminal + main node-pty, sessions kept | The engine is **Ghostty (`ghostty-web`, MIT, pinned version)** instead of xterm.js. It is the only approved exception to the UI principle (own components on Radix). The rest of the terminal UI is own code. It is also the base of the home server's remote terminal service (decided 2026-11-15; spec [0005](specs/0005-background-runs.md), terminal engine) |
| Built-in browser pane (Electron `<webview>`) | |
| PKMS: **Yjs CRDT sync concept**, web client, SwiftUI iOS structure | Storage and the server **run on the home server**. Parts that depend on Supabase / Cloudflare Workers are not taken, or are rewritten for the home server |
| MCP endpoint | Replaces a separate knowledge-base MCP server |
| Spec-first document structure + AGENTS.md process | Tables of auth and data boundaries, a list of invariants |

| Not taken | Why |
|---|---|
| Vendored Claude Code bundle | **Proprietary software**. The user's own install runs in the terminal |
| World engine, vector tool, SRS/hanja, EPUB, CAD/3D | Out of scope |
| Legacy iOS code | Rewritten for the new iOS client |
| git history | A clean start in a new repository |

License: the author confirmed that Classify's use raises no license issue (2026-11-15). It does not block going public. Copied code is still recorded with its source in [`PROVENANCE.md`](PROVENANCE.md).

Code with a compatible license (MIT, Apache-2.0; for example shadcn/ui and Vercel AI Elements) may be copied when it saves work. The source goes in `PROVENANCE.md` and the license notice is kept. Libraries are not piled up. The default is Radix, and a dependency is added only for a part that is proven and hard to build. (Decided 2026-11-15)

---

## 9. Milestones

Order: **replace the previous assistant setup → public alpha → desktop workspace → notes migration → calendar UI → Web → iOS → 1.0 release cleanup.**
The assistant comes first because it has the largest effect on daily use, so the first milestone covers assistant features only. Notes and the Notion migration follow.
Going public is not the last step. The public alpha (P) ships right after M1, and later milestones proceed in public (§14).

| Stage | Goal | Done criteria | Target date |
|---|---|---|---|
| **M0 Foundation** | Repository and connection check | The `chaeyn/classify` repository with PRODUCT.md, AGENTS.md, and an architecture overview / **the §13 development process is set up** (templates, labels, CI, main protection, LICENSE) / an empty Electron app runs on macOS arm64 / gateway-client pairs with the home server Gateway and completes one chat | 2026-11-18 (assumption) |
| **M1 Assistant replacement** | The previous assistant setup is no longer needed | Desktop assistant panel (connected to the OpenClaw Gateway: chat, session history) / **morning briefing + scheduled routines** work / the assistant reads and drafts in **Gmail, Calendar, and Drive on more than one account** through OpenClaw tools / **approval requests arrive in both the panel and Discord**, and the outcome is in the audit log / **memory and profile** can be viewed and edited / **running work (chat runs, subagents, background runs) is seen live in the panel and can be stopped or steered** (§4.9) | — |
| **P Public alpha** | Public repository, first outside users | The public-blocking items of the §11 checklist are done (including the **git history personal-data scan**) / a one-line install + a first run with no setup reaches the assistant panel / Korean and English README + a demo GIF of the live work view / first public `0.x` release | Right after M1 (assumption) |
| **M2 Desktop workspace** | The app opened every day | Tiled panes + pane pop-out windows + layout restore / terminal panes (local + home server remote) run Claude Code and keep sessions / browser pane / command palette / daily terminal and agent work can be done in Classify alone (spec [0013](specs/0013-m2-workspace-shell.md)) | 2026-12-31 |
| **M3 Notes and knowledge + migration** | Full replacement of Notion and the Obsidian-based knowledge vault | Home server storage + Yjs sync + offline cache / Markdown editing, links, search, database-style collections / existing agents read and write through the MCP endpoint / **full migration of the Notion workspaces and the knowledge vault** + a report that checks for missing items / the Notion and knowledge-vault connections are removed | — |
| **M4 Calendar UI** | Replace the calendar app | Day/week/month views / two-way Google Calendar sync on more than one account / assistant event suggestion → approval → applied | — |
| **M5 Web** | Access from anywhere | The assistant panel, notes, and calendar work on the web / **Claude Code on the home server through the remote terminal** / authenticated external access by the path decided in §5.1 (including with Tailscale off) | — |
| **M6 iOS (SwiftUI)** | Mobile | Assistant (with voice) and approval notifications / quick notes and reading / calendar / **Claude Code through the remote terminal** / Xcode install or TestFlight internal distribution | — |
| **M7 1.0 release cleanup** | Ready for a 1.0 release | The whole §11 checklist is done, install documentation is in order, personal settings are separated, trademark and name are final | — |

**(Added in v0.5)** The Classify Server transition (spec 0027 phases 0–5) runs apart from the milestones above. Its order against M2 is covered in §12-9. "OpenClaw Gateway" in the M0 and M1 rows of the table is the done criterion of that time and is left as it is.

**(Added 2026-11-19) Roadmap note:** from here on, "sharing" means the **Artifacts** feature to be built later (documents edited together). It is separate from pressing an external service's share button through a connector ([`FUTURE.md`](FUTURE.md) F1).

Assumption: if the M1 schedule is at risk, features are cut (for example, Drive is read-only) before the milestone is delayed. Dates after M2 are set once M1 is done.

---

## 10. Non-goals

- **(v0.5)** Porting OpenClaw features one by one, forking or copying OpenClaw code, and compatibility with OpenClaw protocols, plugins, or templates (earlier wording: "maintaining an OpenClaw fork or core patches")
- **(Added in v0.5)** Growing the agent loop into a general framework (plugins and hooks for the loop, a provider framework, a sandbox). The loop is built only as far as Classify bots need (§7)
- **(Added in v0.5)** General agent-platform features: chat channels (including Discord), plugins that run code inside the server, multi-user permissions (scopes). The plugin system that bundles connectors, skills, and settings is built (§7, decided 2026-11-19)
- Rebuilding Figma, Discord, the browser, or Claude Code themselves
- A multi-user collaboration SaaS, team permission management (single-user use comes first)
- Running a hosted service for non-developers
- Official support for Windows/Linux desktop apps (macOS only until M6)
- Public distribution on the iOS App Store (internal distribution for now)
- Redistributing proprietary binaries such as a vendored Claude Code
- Out-of-scope features of the reference repository (world engine, SRS, EPUB, CAD/3D, and so on)
- Automation that sends mail, changes important events, or publishes externally without approval
- Follow-up features such as sharing (from here on Artifacts, documents edited together), Computer Use, and a local agent memory plugin (optional import from local tools such as Codex or Claude Code) → [`FUTURE.md`](FUTURE.md)

---

## 11. Open-source readiness

| Item | Status | To do |
|---|---|---|
| Classify license | **Decided: Apache-2.0** (MIT until 2026-11-29) | LICENSE and NOTICE in the repository |
| Use of reference repository code | **Resolved** | The Workspace repository is a design reference project. Its author confirmed there is no license issue (§8) |
| Provenance record | In operation | [`PROVENANCE.md`](PROVENANCE.md) records copied and modified files and their original location |
| Third-party licenses | Not checked | Generate the dependency license list and confirm that no proprietary bundle is included |
| Secrets and personal data (current tree) | First scan done (2026-11-15) | Real names and personal host names in the documents were replaced with generic wording. Personal settings are split into example files |
| Secrets and personal data (git history) | Scanned by pattern search (2026-11-22) | No keys or tokens were found. The history is kept as it is and is not rewritten. A `gitleaks` run over the whole history is still to do |
| Name collisions | Checked | `maru`, `maru-app`, `getmaru`, `maruhq`, and `maru-os` on GitHub are taken. Candidates for the public repository and npm package names have to be chosen separately (for example, keep `chaeyn/classify` + packages `@chaeyn/classify-*`; assumption) |
| Trademark | Not checked | A simple trademark search before going public |

---

## 12. Open questions and decisions

The v0.1 questions on storage, local versus server source of truth, the external access method, migration scope, the iOS approach, Google scope, remote work on Web and iOS, the license, and the timing of the assistant switch-over are **decided** and written into the body.

| # | Question | Options | Proposal (assumption) | Decide by |
|---|---|---|---|---|
| 1 | Details of external access subdomains and the Access policy | As proposed in §5.1 / change | The method is **decided** (Tunnel + Access, Tailscale for administration). Only the subdomain names and whether to use the emergency SSH path remain | M1 (before remote use starts) |
| 2 | Migration tools and method | Notion API export → conversion script / Notion Markdown export / a mix · the Obsidian vault is imported directly | **Proposed (2026-11-24), owner confirmation needed:** Notion through its API, with the workspace export as the inventory; the vault imported directly from its folder; properties, relations, attachments, internal links, duplicates, the missing-items report and its pass criteria, and the removal of both connections after 14 read-only days and a final re-import, as in spec [0040](specs/0040-documents-and-knowledge.md) §7 | Before M3 starts |
| 3 | Home server database engine and backup | Postgres / SQLite · external backup location (R2 and the like) | **Decided (2026-11-24):** SQLite through `node:sqlite`, the engine of Classify Server, in the same file (ADR [0016](adr/0016-documents-in-classify-server.md)). Backup: a daily scheduled `classify backup` into a folder on another disk (spec [0040](specs/0040-documents-and-knowledge.md) §4.1). Encrypted off-site backup stays open | Decided |
| 4 | Where memory and profile are stored | ~~Keep OpenClaw memory files as they are / move to the Classify database~~ | **Decided (v0.5):** Markdown files in the Classify Server data folder (a shared profile + per-bot memory, laid out as in spec 0020). Existing files are moved by the importer (spec 0027 §3) | Done |
| 5 | Public name and package names | Keep `classify` + scoped packages / a different public name | See §11. Needed before the server and protocol packages are published (§14) (v0.5) | Public alpha (P) |
| 6 | How performance is measured against comparable agent runtimes | Public benchmark / a set of real task scenarios / both | Assumption: a set of real task scenarios (briefing, mail, delegated coding) + a recorded success rate | Public alpha (P) |
| 7 | Copyright holder line in `LICENSE` | Keep the real name / GitHub handle only / "Classify contributors" | **Decided:** the name is kept, as it is in `LICENSE` | Decided |
| 8 | One-line install method | Install script / npm / package manager | **Decided (desktop):** `scripts/install.sh` is served as `classify.chaeyn.com/install.sh`, and downloads come from the public R2 bucket `releases.classify.chaeyn.com` (spec [0007](specs/0007-one-line-installer.md), ADR [0011](adr/0011-desktop-auto-update.md)). The repository is public (Apache-2.0). The server side and `INSTALL_FOR_AGENTS.md` (planned, not in the repository yet) continue in the public alpha | Public alpha (P) |
| 9 | **(Added in v0.5)** Order of the Classify Server transition and M2 | Transition first / finish M2 on the Gateway, then transition / in parallel | **Decided (2026-11-18):** phases 0–1 start at once, in parallel with M2 bug fixes. No new feature that depends on the Gateway is built. The device phase (5) comes after the switch-over (4) (spec 0027 §8, question 3) | Decided |
| 10 | **(Added in v0.5)** The remaining questions of the Classify Server design | Spec [0027 §8](specs/0027-classify-server.md#8-owner-decisions) | **Decided (2026-11-19):** question 1a: a Claude or ChatGPT subscription may be used from the bot loop through the vendor's own sign-in, and every subscription entry in a chain has an API-key entry or another vendor's entry behind it. Users are responsible for the terms of their provider. Question 1b: a ChatGPT subscription does not go through the Codex CLI; Classify signs in directly with the "Sign in with ChatGPT" token sharing that OpenAI publishes for open-source and local apps, and a Claude subscription keeps using Claude Code over ACP. (Decided before that: own loop, all providers, no Discord, no "New topic", reactions kept, edit and resend kept, a Claude subscription connects the agent CLI over ACP, the main device is the always-on home server, the sealing key comes from a systemd credential, the Keychain, or `classify unlock`, and the fallback chain also stands behind a model picked in the composer) | Decided |
| 11 | **(Added 2026-11-19)** Connectors and plugins (spec [0028](specs/0028-connectors.md) §12) | — | **Decided (2026-11-19):** two fixed tools (`connector_search`, `connector_call`); a default account per service (the first one attached, changeable); a message that goes to another person is always a draft card, even under Full access; the OAuth client metadata document is at `/oauth/client-metadata.json` on the project site; the plugin system is built now; Slack, Gmail, Google Calendar, Google Drive, and Figma are required in v1 (no X; if needed, the user enters the client id of their own developer app). Built inside Classify Server phase 1 (1d). **Decided (2026-11-25, #847, spec [0046](specs/0046-google-mcp-gateway.md)):** Gmail, Google Calendar, and Google Drive are served by Classify's own gateway, so those three need no typed client id. Slack still uses the user's own app; Figma uses its access-token bridge until Figma approves Classify for one-click OAuth (#1973). | Decided |

---

## 13. Development process (open-source quality, from the start)

The project is run **as a public project** from the first commit, so that nothing has to be cleaned up at the moment of going public.

| Area | Rule |
|---|---|
| Commits | [Conventional Commits](https://www.conventionalcommits.org/) (`feat(scope): …`, `fix:`, `docs:`, `chore:` …). One commit = one logical change |
| Branches | `main` is protected (no direct push; PR + passing CI required). Work branches are named `type/short-description` |
| Issues | Three templates (bug, feature, task) + labels (`type:*`, `area:*`, `priority:*`, linked `milestone`). Every PR links to an issue |
| PRs | PR template (what, why, verification, screenshots), **merge commit** (the branch commits stay on main as they are; no squash or rebase), PR title in Conventional Commit form |
| CI | Pull requests, forks included, run `PR checks` (`npm run check` with changed tests, or the full suite when `.github/`, a `package.json`, or a Vitest config changes) on a GitHub-hosted runner. The full `check` (shellcheck, actionlint, markdownlint, notices, lint, typecheck, full tests, build) runs on a GitHub-hosted runner on pushes to `main` and tags. Contributors also paste their local `npm run check` result in the PR |
| Releases | release-please automates CHANGELOG, version, and tag |
| Dependencies | Dependabot (npm, GitHub Actions) weekly updates. Manual bumps of the OpenClaw packages ended with the transition (v0.5, §7)           |
| Documents | `docs/specs/` (feature spec first), `docs/adr/` (decision records; decisions in this document are moved into ADRs), `AGENTS.md` (rules for AI coding agents) |
| Personal data | Never commit real names, emails, phone numbers, addresses, account IDs, tokens/keys, IPs or host names of personal machines, chat or assistant exports, memory/profile files, or screenshots of the real app in use. Private material stays in a private folder outside the repository, and tests use synthetic data only. The detailed rules are in `AGENTS.md` |
| Community files | `LICENSE` (Apache-2.0), `NOTICE`, `README`, `CONTRIBUTING`, `CODE_OF_CONDUCT` (Contributor Covenant), `SECURITY`, `CODEOWNERS` |
| Secrets | No secrets in the repository. Only `.env.example` is committed, and GitHub secret scanning and push protection are on |

### 13.1 Build and distribution

| Target | Build and signing | Distribution |
|---|---|---|
| **Desktop (Electron) development and testing** | `npm run dist:mac:dev`: empties `out/`, compiles again (with a build stamp) → Developer ID **signing only**, no notarization (`-c.mac.notarize=false`). An install fetched with `curl \| sh` has no quarantine attribute, so Gatekeeper does not ask for notarization. Signing keeps the Keychain identity used by `safeStorage` and device pairing stable. A non-notarized zip downloaded with a browser is blocked by Gatekeeper | `apps/desktop/release/Classify-<version>-arm64-mac.zip` and `Classify-<version>-arm64.dmg` (local or shared) |
| **Desktop tagged release** | `npm run dist:mac` / GitHub Actions (`desktop-build`): also compiles clean first, then builds the macOS arm64 ZIP and one DMG. **Signing + notarization**. The workflow fails if the Apple secrets are missing | The same assets are attached to the GitHub Release and uploaded to the public R2 bucket: the ZIP, its blockmap, the DMG, `latest-mac.yml`, `support.json`, and the server source once in `releases.classify.chaeyn.com/desktop/<tag>/`; `desktop/0/latest/` gets only `latest-mac.yml` (pointing at `../../<tag>/`), `support.json`, and the server source (specs [0007](specs/0007-one-line-installer.md), [0014](specs/0014-desktop-auto-update.md), and [0045](specs/0045-shared-release.md), ADR [0011](adr/0011-desktop-auto-update.md)). The one-line installer and in-app updates read from R2 |
| **Desktop Beta channel** | GitHub Actions (`desktop-beta-build`, manual dispatch on main or a release branch): mac arm64. The version is `<base>-beta.<n>`: base is the next minor, or the next patch if Stable already shipped that base. n starts at 1 per base version and is the feed's value + 1. With the Apple secrets present, signing + notarization | Updates only R2 `desktop/0/beta/` (small files) and `desktop/<version>/` (the ZIP). Beta opt-in in Settings; `MARU_CHANNEL=beta`. Never downgrades to a version lower than Stable. Stable and Beta are the only desktop channels; a saved Nightly or Development choice moves to Beta |
| **iOS (M6, SwiftUI)** | **Xcode Cloud** (App Store Connect) | **TestFlight** internal distribution |

Xcode Cloud is not used for the Electron desktop app. Xcode Cloud is for Xcode projects and the App Store / TestFlight path, and does not fit the distribution of an app signed with Developer ID outside the App Store.

---

## 14. Open source and ecosystem

**Goal: open-source users install Classify, use it, and extend it.** Going public is a product goal, not "something to tidy up and upload later". So nothing that blocks going public (personal data, manual setup) is built in the first place.

| Lever | What | When |
|---|---|---|
| One-line install | One command installs the server side (Classify Server, v0.5) and the desktop app. An `INSTALL_FOR_AGENTS.md` that an agent can read to carry out the install is also provided (planned) | Public alpha (P) |
| First run with no setup | On first run, finding Classify Server, pairing, and the default assistant all complete automatically (v0.5). Settings files are kept in a human-readable format so they can be read and edited later | Public alpha (P) |
| Skill and routine packs (v0.5) | Assistant presets (morning briefing, mail and calendar triage, and so on) are standard Agent Skills (`SKILL.md`) folders, so an agent CLI that reads skills can use them without Classify. The built-in skills are `classify`, `jobs`, and `visualize`; the briefing and mail-send skills are the optional plugins `plugins/brief/` and `plugins/mail-send/`, installed with `classify plugin install --folder <path>`. The plan to publish on ClawHub was dropped | After M1 |
| Server and protocol packages (v0.5) | Classify Server (the `classify` CLI) and the protocol type package are published so other clients can connect (names: §12-5). The plan to publish `packages/openclaw-bridge` was dropped, and the package was removed in transition phase 4 | Public alpha (P) |
| Korean + English README | The front-page document is kept in both languages | Public alpha (P) |
| Demo GIF | A short GIF in the README shows the live work view (Working-for trace, subagents, live terminal). It is recorded with synthetic data; no real account or conversation is used | Public alpha (P) |
| Frequent public releases | Small, frequent releases on the release-please `0.x` line (assumption: at least once a week) | From the public alpha onward |

Assumption: the first outside users are developers who run their own server (§2). Hosting for non-developers stays out of scope (§10).

---

## Appendix: References

- Reference repository README and overall structure: `lkh0310kr/workspace` — its `README.md` and `docs/architecture/01-overview.md` (Electron + flexlayout + xterm/node-pty + CodeMirror 6 + `<webview>`, PKMS Server = Supabase/R2/GitHub, Home Server = D1)
- (v0.5: record from before the transition) OpenClaw documentation: `gateway/clients.md` (gateway-client/protocol packages, exact version pinning, testing the client and Gateway together), `plugins/building-plugins.md` (the plugin API is experimental; pin the host version)
- Follow-up features: [`FUTURE.md`](FUTURE.md) (sharing = Artifacts, Computer Use)
