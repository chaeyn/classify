# 0006. Maru Bots and skills

- Status: draft
- Milestone: M1 (Grok import conversion), public alpha (sharing)
- Decision: [ADR 0004](../adr/0004-skills-first-and-classify-bots.md)
- Related: specs [0002](0002-routines-and-briefings.md)·[0003](0003-approvals-and-safety.md)·[0004](0004-memory-and-profile.md)·[0027](0027-classify-server.md)·[0036](0036-skill-improvement-loop.md)
- Updated 2026-11-22 for Maru Server (ADR 0013, spec 0027): Gateway mechanisms in this spec are replaced as noted in each section.
- Updated 2026-11-23 for the skill improvement loop (spec [0036](0036-skill-improvement-loop.md)): two occurrences, provenance, and the cap.

> Note: this spec describes the earlier OpenClaw Gateway integration. Maru Server replaced it ([ADR 0013](../adr/0013-replace-openclaw-with-classify-server.md)); see [spec 0027](0027-classify-server.md) for the current design.

## Goal

Skills are the basic unit for extending Maru. An agent is bundled and shared as a **Maru Bot**,
and a bot from a Grok Bot export is imported as a Maru Bot as it is.
OpenClaw Template packages, ClawHub publishing, and the `openclaw migrate` provider plugin were removed (spec 0027 §1 items 33, 70). A bot is a folder, and export and import of that folder are still LATER. The package format below is the record of a proposal to use then.

| Target | Format |
|---|---|
| Skill | Agent Skills (a `SKILL.md` folder) |
| Maru Bot | Bot folder (spec 0027 §3.1). The package format for sharing is the proposal below (`package.json` + `CLAW.md`, `schemaVersion: 1`) and is still LATER. |
| Grok Bot import and export | `grok-bot-export` JSON, `version: 1` |

## User stories

- As a user, I want to say "make this a skill" during a conversation, get a skill, and have it saved once I approve.
- As a user, I want to bundle an agent I use often as a Maru Bot and give it to someone else as a file or a link.
- As a user, I want a shared bot to never contain my memory, conversation history, sign-ins, or secrets.
- As a user, I want to add a Maru Bot I received in the Maru app.
- As a user, I want to move a bot from a Grok Bot export to a Maru Bot with one export file.
- As a user, I want to move a Maru Bot to other tools that support Grok Bot import (for example, Hermes).

## Scope

| In | Out |
|---|---|
| Maru Bot package structure and the Grok mapping table (M1) | Team-shared bots that several people talk to |
| Grok export → Maru Bot conversion (M1) | Reading x.ai template links directly (no public format) |
| Maru Bot → `grok-bot-export` v1 export | A Maru-only registry |
| The "Share as Maru Bot" flow in the app (public alpha) | Automatic updates of installed bots (not in Templates) |
| Skill library screen (public alpha) | Paid distribution |

## Design

### Layers

| Layer | Holds | In a Maru Bot |
|---|---|---|
| Skills | Repeated procedures (how) | Included |
| Instructions | Role, tone, rules (`SOUL.md`, `AGENTS.md`) | Included |
| Automations | Scheduled runs (when) | Included, turned off |
| Connections | MCP server declarations (what to access) | Declarations only, no credentials |
| Memory | User facts, decisions, journal | Excluded (spec 0004) |
| Secrets | Tokens, passwords, webhook keys | Excluded. Environment variable references (`${NAME}`) only |

### Maru Bot package

```text
my-bot/
├── package.json            # (proposed format) fields that point to the bot folder
├── CLAW.md                 # YAML front matter = settings, body = the new agent's SOUL.md
├── BOOTSTRAP.md            # (optional) first-run guide: apps to connect, automations to turn on
├── workspace/
│   └── AGENTS.md           # rules
└── skills/
    └── morning-brief/
        └── SKILL.md
```

- `name` in `package.json` has the form `@<publisher>/<slug>-maru-bot`. `version` is SemVer.
- Extra information the Maru app uses (origin, import date, and so on) does not add new keys to `CLAW.md`. It lives only in
  the `maru` field of `package.json` and in the `metadata` field of a skill. The package still works when another tool does not know these values.
- Every automation is included with `enabled: false`. The recipient turns it on after checking the connections and the time zone.

### Grok Bot ↔ Maru Bot mapping

| Grok export (`grok-bot-export` v1) | Maru Bot | Note |
|---|---|---|
| `name`, `title` | `agent.id` (slug), `agent.name`, `agent.identity.name` | |
| (bot description) | `agent.description` | The first sentence of `instructions` when absent |
| Personality and tone in `instructions` | `CLAW.md` body (`SOUL.md`) | |
| Rules and procedures in `instructions` | `workspace/AGENTS.md`; repeated procedures become skills | The status-report (external notification) block is dropped |
| `skills[]` (`name`, `description`, `instructions`) | `skills/<slug>/SKILL.md` + `skills: - path:` in `CLAW.md` | Skills with the same name are merged into one |
| `routines[]`, `trigger: schedule` | `automations[]` (`schedule: {cron, timezone}`, `session: isolated`, `message`, `enabled: false`) | Turned off regardless of `paused` |
| `routines[]`, event triggers (email, webhook, Slack, and so on) | Not converted. A hook (spec [0033](0033-bot-hooks.md)) has a signing secret that is made on the install and shown once, so a package cannot carry one | A trigger with no 1:1 match is left in `BOOTSTRAP.md` with the reason |
| `routines[].skills` | The skill name is stated in the automation `message` | |
| `apps[]` with an `mcp_url` | `mcpServers` (URL only, `${ENV}` in place of the token) | Keys in the query string are removed |
| The rest of `apps[]` | The "apps to connect" list in `BOOTSTRAP.md` | |
| `memories`, `user_facts` | Not included | The private import is spec 0004 |
| Conversation history, sign-ins, computers | Not included | The same rule as Grok templates |

### Grok import

- Parsing uses the `grok-bot-export` v1 parser of `packages/memory-import` as it is. No new format is defined.
- One bot produces two results.
  1. **Private output**: memory, user facts, journal (the procedure of spec 0004). It stays only in a private folder on the server.
  2. **Maru Bot package**: the shareable part of the mapping table above. It is created only after it passes the secrets check.
- The migration provider plugin was removed (spec 0027 §1 items 33, 70). M1 only adds the `--maru-bot <folder>` output to
  the existing CLI. That folder is moved as it is to become the bot folder and registered (spec 0027 §1 item 34).
- Importing the same export again must give the same result (fixed file order and date normalization).

### Export to the Grok format

- `maru bot export <package> --format grok-bot-export` writes one `version: 1` JSON file.
- Only `name`, `instructions` (SOUL + AGENTS), `skills`, `routines` (the cron and time zone of each automation), and `apps` (MCP URLs) are filled.
  `memories` and `user_facts` are empty arrays.
- The compatibility target is that Hermes `import-agent grok-bot` can read the file.

### Sharing flow

1. The user presses **Share as Maru Bot** in the agent menu, or says "make this bot shareable" in chat.
2. The agent creates a private draft in the package format above. It states the role, inputs, tasks, outputs,
   and permission scope, and leaves out personal context.
3. A review card shows the files, skills, MCP servers, and automations that will actually be included, with their content. Changes are requested in chat.
4. Before the package is created it is checked for: secret patterns (reusing `secrets` from `memory-import`), home directory paths,
   internal host names, email addresses, and personal identifiers such as an affiliation or a real name. If any check hits, the package is not created.
5. The user picks how to share.
   - **File**: a deterministic `.tgz` (the same input gives the same bytes).
   - **Link**: the `.tgz` and a preview page are uploaded to a sharing route **for Maru Bots only**. It is a different path from public sharing of notes and HTML (FUTURE F1). It can be cut at any time.
   - **Publish to a public registry** (optional): removed. ClawHub publishing is DROP in spec 0027 §1 item 33.
6. The recipient creates a new agent with **Add Maru Bot** in the Maru app (`bot.create`). `openclaw templates add` was removed (spec 0027 §1 item 33). Adding the same bot again creates one more agent.

### Skill lifecycle

- **Create**: on request in chat, or the skill improvement loop (spec [0036](0036-skill-improvement-loop.md)) proposes a skill when the same
  reusable behavior shows up in **two independent occurrences** (two different turns, counted across all bots that share the catalog).
  The loop is on by default and needs no approval: a create that passes the fixed checks and the judge is saved at once, and the bot tells the
  user in one short sentence, in the conversation the evidence came from, that it made a skill and what it is for. `maru skill loop off` stops it.
- **Update and retire by the loop**: a verified update to a skill the loop made applies by itself after one grounded occurrence
  (a turn that loaded the skill), and a verified retire of a loop-made skill applies the same way; both are silent. The loop never edits or retires
  shipped skills (links from the repo's `skills/`) or skills the user wrote, and a loop-made skill the user edits by hand becomes the user's.
- **Cap**: at most 10 loop-made skills. At the cap a new one must retire a loop-made skill and say why the new one is more useful.
- **Format**: only the standard front matter (`name`, `description`) is required. The description is how a skill is picked, so it must
  say when to use the skill.
- **Storage**: account-wide in `<dataDir>/skills`. Each change the loop makes is a new version; earlier versions stay in
  `<dataDir>/skill-versions/<name>/` (files, not Git). A skill shared by several bots has one copy in the shared skills folder and is divided with
  per-agent allowlists (spec 0004 step 6).
- **Provenance**: each skill has an origin, `shipped`, `user`, or `auto` (made by the loop). A loop-made skill also records its version,
  the proposal that produced the current version, and when it changed. `maru skill ls` shows them; the library screen is not built yet.
- **Library screen**: shows the source (created by the user / imported / third party / made by the loop), the use count, and the last use date. It proposes
  cleaning up skills unused for more than 30 days.

## Security and approvals

- Third-party skills and Maru Bots are off by default. Adding one asks for the trust warning and for each skill's permission consent
  separately. Approving a bot does not approve the skills inside it. Plugins were removed (spec 0027 §1 item 70).
- Scripts of a received bot are limited by the permission mode and approvals. The loop has no sandbox (spec 0027 §2.6). File access is limited to the bot folder by default.
- Public skill registries have seen malicious skills that take keys with a few lines of `SKILL.md`. A skill that carries an instruction such as
  "run this command before installing" is shown with a warning.
- Publishing, making a link public, and revoking a share are written to the audit log (spec 0003).

## Test plan

- Convert a synthetic Grok export (a test fixture) and check that `CLAW.md` keeps the `schemaVersion: 1` structure.
- Check that not one character of the fixture's fake tokens and passwords is in the converted output.
- Convert the same input twice and check that the `.tgz` bytes are equal.
- Export a Maru Bot as `grok-bot-export` v1, import it again, and check that the skill and automation counts are equal (round-trip test).
- The package format is checked with our own schema validator. `openclaw templates validate` and `templates add --dry-run` were removed (spec 0027 §1 item 33).
- Check that the pre-share check rejects a package that contains a personal path or an email address.

## Decided questions

1. **When OpenClaw Templates become official** — not decided yet. Until then Maru builds and checks packages itself
   against the published schema. (ADR 0004)
2. **Grok event routines** — **converted automatically** to OpenClaw hooks and webhooks. A routine with no 1:1 match is left in `BOOTSTRAP.md`
   with the reason.
3. **Link sharing** — a path for handing over a bot package (`.tgz` + preview). It is **not merged** with public sharing of notes
   and documents (FUTURE F1).

## Open questions

1. Publishing to a public registry was removed (spec 0027 §1 item 33). How a bot folder is shared follows the LATER items of spec 0027.
2. Whether to support other Grok import formats, such as OpenBot ZIP.
