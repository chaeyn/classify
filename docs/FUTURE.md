# Classify — later features (FUTURE, v0.1 draft)

> Status: **draft (not approved)** · written 2026-11-15 · Maintainer: @chaeyn
> This document collects follow-up features that are **not part of** the current milestones (M0–M7, `PRODUCT.md` §9). Before work starts on one, it is added to PRODUCT.md as a milestone.
> Items marked "assumption" are premises that are not yet verified or decided.
>
> Note: parts of this document describe the earlier OpenClaw Gateway integration. Classify Server replaced it ([ADR 0013](adr/0013-replace-openclaw-with-classify-server.md)); see [spec 0027](specs/0027-classify-server.md) for the current design.

| # | Feature | Rough priority | Prerequisites |
|---|---|---|---|
| F1 | Sharing → Artifacts (documents edited together, `share.<your domain>`) | High — first follow-up after M5 (Web) | M3 notes, M5 external access |
| F2 | Computer Use (a computer dedicated to the agent) | Medium — Linux first, Windows after that | M1 approval flow, a check of the resources on the always-on machine |
| F4 | Local agent memory plugin (Codex, Claude Code, and other local agents) | Medium — optional, Desktop first | M1 memory and approvals, spec 0004 |

---

## F1. Public shared documents → Artifacts

> **(Note, 2026-11-19)** From now on, "sharing" means the **Artifacts** feature: documents that people edit together. The read-only publishing described below will be redesigned as one part of it. When work starts, this section is rewritten around Artifacts.

### Goal

Publish a Classify note or an AI-made result (HTML or a small app) read-only at a **link on the user's own domain**. The experience is the same as a public Notion page or a Claude artifact.

### User stories

- As a user, I want to send a note I have written to other people as a `share.<your domain>/<id>` link, and the people who receive it can read it without signing in.
- As a user, I want to share an HTML dashboard or small app that the assistant made as a link, and cut the link as soon as it is no longer needed.
- As a user, I want to share material with a password and an expiry date.

### Scope

- **What is published:** one note (with its child documents when needed) / an AI-generated artifact (HTML, a static app bundle)
- **How it is published:** a **snapshot** taken at publish time is the default. "Follow changes to the original automatically" is an option (assumption).
- **Access control:** public / anyone with the link (an id that cannot be guessed) / password / expiry time. Search engine indexing is blocked by default (`noindex`).
- **Withdrawal:** switch to private or delete immediately, and manage everything at a glance on a list of shares.
- **View count:** optional. To keep personal data to a minimum, raw logs such as IP addresses are not stored; only the count is (assumption).
- **Artifact sandbox:** user HTML is served from a **separate origin** (for example `*.usercontent.<your domain>`, assumption) in a `sandbox` iframe with a strict CSP. It must not be able to reach the cookies, API, or tokens of the main Classify service. Whether outbound network calls are allowed is a per-artifact setting.
- **Approval:** publishing is an action with outside effect, so it **runs only after a person approves it, and it is recorded in the audit log** (PRODUCT §4-3). The assistant can suggest publishing but does not publish by itself.

### Dependencies

- M3 notes and knowledge (the originals to publish), M5 Web (the renderer is reused)
- The external access decision in PRODUCT §5.1 — a shared page needs a **public path without sign-in**, so it must be separate from the private path used to reach Classify.
- DNS and TLS for the user's domain

### Open questions

- Whether shared pages are served directly from the user's server or the snapshot is uploaded to static hosting (R2, Pages, and so on) — that is, whether a shared link must stay alive when the server is off
- How images, attachments, and internal links (links to private documents) inside a note are handled
- How far an artifact may call external APIs and use storage (localStorage and so on)
- How to prevent brute-force attempts on password-protected shares (rate limiting)

### Rough priority

**High.** A candidate to start right after Web (M5). The scope is clear and it would be used every day.

---

## F2. Computer Use (a computer dedicated to the agent)

### Goal

The agent operates **its own computer** (browser, files, terminal) to finish web tasks, as hosted assistant products do. It does this on an **isolated, dedicated desktop**, not on the user's Mac or on the server host itself. A Linux desktop/VM comes first; a Windows VM is added later.

### User stories

- As a user, I want to hand over a task such as "download the material from this site and organize it", and the assistant does it in the browser of its dedicated computer and brings the result into a Classify note.
- When a CAPTCHA or a single sign-on login appears, the assistant stops and tells the user. The user **takes over through a remote desktop** in Classify (Desktop/Web/iOS), solves it, and hands the task back.
- As a user, I want to watch a live view of what the assistant is doing on that computer.

### Approach

- **Build on OpenClaw features.** OpenClaw already has `computer` and `browser` tools and node desktop control. Classify does not build a new engine. It pairs the dedicated VM as an OpenClaw **node** and uses it as the target of these tools. (PRODUCT §7 principle)
- **Phase 1, Linux:** an **always-kept sandbox VM/container** on the always-on machine (desktop environment + browser + file system + terminal; assumption: KVM or a container + VNC/noVNC). The browser profile and files persist between tasks.
- **Takeover:** the Classify panel shows a remote desktop view and offers "take control / give control back". While the user has control, agent input is paused.
- **Phase 2, Windows Computer Use (a later idea):** the **control channel** (screen and input) matters more than the OS. The assistant itself stays on Linux (host or container). Only when Windows is needed, a **KVM Windows VM** is started and attached through the same computer-use interface (RDP/VNC/Spice, or CDP to a browser inside the guest). Example uses: websites and programs that only work on Windows. The recommendation is to **keep the agent's Windows VM separate from any other Windows VM on the host** (for example a GPU-passthrough VM), to avoid session conflicts. If needed, tool routing can use Linux by default and Windows only for work marked `needs_windows`. Licensing, RAM (8 GB+), update reboots, a dedicated account, and snapshots are checked at design time. This is outside the scope of M1 and Linux phase 1, and low priority.

### Safety

- **Approval gate:** actions such as submitting, paying, sending mail, changing account settings, and uploading files to outside services need a person's approval in the panel right before they run. The list of actions that need approval follows the same standard as PRODUCT §4-3.
- **Credential vault:** passwords, cookies, and OTP seeds are kept in a **vault the model cannot see**, and a tool fills them in by handle. Secret values are masked so they do not remain in screen captures or logs. (PRODUCT §4-4)
- **Isolation:** the VM cannot reach the server host, the Classify DB, or the user's Mac. The network allows the internet only (the internal network is blocked, assumption). Files leave the VM only from a designated folder into Classify.
- **Audit:** a session recording (or step-by-step screenshots) and an action log are kept. The retention period is undecided.
- **Undo:** a VM snapshot restores the state from before the task.

### Resources needed on the host (assumption, needs research)

- One Linux VM: 2–4 vCPU, 4–8 GB RAM, 30–60 GB disk
- If a Windows VM is added: 4 vCPU, 8 GB+ RAM, 60 GB+ disk, a license
- Virtualization support (KVM), and bandwidth for remote screen streaming (for takeover from outside)

### Scope

- Included: a dedicated Linux desktop, live screen view, takeover, approval gate, credential vault, audit log
- Excluded (phase 1): Windows Computer Use, several VMs running at once, direct control of the user's Mac screen (already possible through an OpenClaw node, but off by default). Windows stays only as the phase 2 idea above and is added to the PRODUCT milestones when work starts.

### Dependencies

- M1 approval flow (panel), M2 remote terminal/session infrastructure, PRODUCT §5.1 external access (takeover from outside)
- A check that the host has spare resources
- A check of what OpenClaw's `computer`/`browser`/node features currently support (documentation, pinned version)

### Open questions

- VM style: a full KVM/QEMU VM vs a container desktop — a choice between isolation level and resources
- Remote screen protocol (noVNC / RDP / WebRTC) and how usable it is from iOS
- Whether the credential vault is an OpenClaw feature or something separate (for example a password manager integration)
- Whether using an organization's SSO and two-factor authentication on the agent computer is allowed by that organization's policy
- Retention period and storage location for session recordings
- Windows phase 2: sharing an existing Windows VM vs a dedicated agent VM; RDP vs noVNC vs browser-only CDP

### Rough priority

**Medium.** M1 (replacing the previous assistant setup) goes ahead without this feature. After M2, Linux phase 1 is considered as a separate milestone. Windows is low.

## F3. Docker status for the always-on server

### Goal

See the state of the Docker containers running on the user's always-on server at a glance inside Classify, and have the assistant report problems first.

### User stories

- See the container list, state (running, stopped, restart loop), uptime, CPU and memory use, ports, and image versions on one screen.
- When a container dies, keeps restarting, or the disk is running out, the assistant sends an alert and summarizes the recent logs.
- When asked "why did that container die?", it answers from the logs and events.

### Scope

- Phase 1: read-only (list, state, resources, log tail, alerts on anomalies).
- Phase 2: operations such as restart, stop, and image update happen only through the approval gate.

### Dependencies

- A way to expose the server's Docker API read-only (a socket proxy or similar), the Classify data service, OpenClaw automation (periodic checks), and the approval flow.

### Open questions

- The scope of Docker socket access and how privileges are separated
- Whether this overlaps with existing monitoring tools

### Rough priority

**Medium.** Considered after M2.

## F4. Local agent memory plugin (optional)

### Goal

Classify **selectively** reads the **records that coding and browser agents on the Mac leave as sessions and memory** (Codex, Claude Code, a local browser agent, and comparable agent runtimes when needed), and promotes only the chosen items into OpenClaw memory (spec 0004). It does not replace Classify's core storage. **Installing and enabling it is an optional plugin.**

### User stories

- As a user, I want the Classify assistant to search and use project decisions and context that exist only in a local agent's memory. I do not want everything copied automatically.
- As a user, I want to pick only the decisions settled in a Claude Code / Codex session and put them into Classify's `MEMORY.md` or the daily log.
- As a user, I want to turn each source on or off, and to exclude sensitive sessions from scanning entirely.
- As a user, I want Classify to keep working unchanged without the plugin when no local agent tools are available (web or iPhone only).

### Approach

- **Form:** an **optional plugin** for Classify's OpenClaw (working name `local-agent-memory`, or a small adapter per source plus a shared core). It can be bundled with Desktop, and is off by default or active "only when a source exists on the Mac" (assumption).
- **Source of truth:** each tool's local files or API. Classify does not keep a mirror DB in sync.
- **Default behavior = lookup:** tools only search and read, and can place results only in the context of the current conversation. Nothing is **written automatically** to OpenClaw `USER.md` / `MEMORY.md`.
- **Promotion = selection + approval:** the user picks items in the panel, reviews the diff, and the write goes only through the same path as spec 0004 (`agents.files.set`). The audit log records the origin (source, path, time).
- **No two-way live sync.** Nothing is pushed back into the source tools (non-goal).
- **Separate from the one-time Grok Bot export import (spec 0004):** that import is a one-time, server-side migration. This plugin is for persistent sources local to the Mac.
- If the **Import Memory** feature of the OpenClaw Control UI (Codex / Claude Code / Hermes) uses a defined format, **reusing it as an adapter** is considered first. If not, a reader per source lives inside the plugin. Converted results and caches stay outside the repository.

### Source adapters (draft)

| Source | What is read (assumption; paths are fixed at implementation time) | Candidates brought in by default | Excluded by default |
|---|---|---|---|
| **Local browser agent** | Its local memory folder — the top-level `USER.md` and `MEMORY.md`, the Current section of semantic notes under `projects/`, `sites/`, and similar, and `episodic/YYYY-MM-DD` summaries | Project Current sections, stable profile candidates | A full dump of History, secrets and tokens, whole raw sessions |
| **Claude Code** | The local records of the user's own installation (for example project, history, and memory files under `~/.claude`). Vendoring the binary is not allowed (PRODUCT §10) | Decisions and summaries from projects the user picked | Indiscriminate collection of the whole `history.jsonl`, API keys |
| **Codex** | Codex's local session/memory directory | Summaries and decisions from selected sessions | Full text of sessions that were not selected |
| **Other agent runtimes (Hermes and others)** | That path, if OpenClaw Import Memory supports it | Same pattern | Same |

Shared pipeline: **discover → filter (source, period, project) → normalize (candidate cards) → (optional) promotion mapping**.

Promotion mapping:

| Candidate kind | OpenClaw / Classify destination |
|---|---|
| Shared preferences, how to address the user | Shared `USER.md` (confirmed by a person) |
| Project and domain facts | The agent's `MEMORY.md` or (M3) a note |
| Per-day work summary | The `memory/YYYY-MM-DD.md` daily log |
| Repeated procedure | A skill / `AGENTS.md` (a rule, not memory) |

Each item is tagged `(source: browser-agent|codex|claude-code, as-of date)`.

### Tools and UI (draft)

- `local_memory_sources` — installation, paths, and which sources are active
- `local_memory_search` — filter by source, query, and period
- `local_memory_get` — the body (or only Current) by id/path
- `local_memory_promote_preview` — a draft diff for a promotion (before writing)
- Panel "Memory" tab: source toggles, search, promotion checklist, "exclude this source"

### Safety

- Plugin settings (paths, allowlist) live outside the repository with permission 0600.
- Patterns for secrets, tokens, recovery keys, cookies, and OTPs are removed from promotion candidates, and a promotion is applied only after a grep check (same as 0004).
- Other people's personal data is kept to a minimum. Sessions from different contexts (for example work) must be separable with a source/path allowlist.
- iOS and Web on their own do not access local files on the Mac directly. If needed, this goes through a Desktop node (assumption) or the UI shows that lookup is unavailable.
- If a source already has a **local MCP server, it is reused**. If not, only a file-reader adapter is added.

### Scope

- Included: optional plugin, source on/off, search and read, selected promotion + approval, origin audit, Desktop first
- Excluded: a required core dependency, two-way sync, automatic loading of full history, reimplementing the source apps, distributing a vendored Claude Code

### Dependencies

- Spec 0004 memory and profile, 0003 approvals and audit, the M1 panel Memory tab
- The PRODUCT §7 plugin principle; the source tools are **integrations, not things Classify replaces**
- Research into each source's real on-disk format (to verify the assumptions)

### Open questions

- One plugin with adapters vs one plugin per source
- How far the official Claude Code / Codex export and Import Memory formats can be reused
- Whether lookup should work without Desktop when only the Gateway on the server is in use (default: no)
- Whether the default promotion target is the assistant's shared memory or per-agent memory
- Whether episodic notes and full session text go into vector search, or only promoted summaries

### Rough priority

**Medium.** For M1, the one-time Grok Bot export import and OpenClaw memory are enough. After Desktop (M2), the recommended order is plugin v0 (lookup) → v1 (selected promotion).
