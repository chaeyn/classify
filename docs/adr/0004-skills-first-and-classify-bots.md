# 0004. Skills first, and Maru Bots as OpenClaw Templates

- Status: proposed
- Date: 2026-11-15
- Spec: [0006 Maru Bots and skills](../specs/0006-classify-bots-and-skills.md)

## Context

Maru replaces Grok Bot (M1) and wants to grow as an open-source project. Two things carry most of the value
people build in assistant bots:

- **Skills.** Reusable procedures. The Grok Bot setups we migrate are mostly skills and routines.
- **Shareable bots.** Grok Bot lets an owner share a Bot as a template link. The receiver gets their own copy
  with the Bot's identity, description, skills and routines, but never the owner's computer, logins or
  conversation history.

Maru should support both without inventing new file formats. Established formats already exist:

| Need | Established format | Who uses it |
|---|---|---|
| Skill | Agent Skills: a folder with `SKILL.md` (YAML frontmatter + Markdown) | OpenClaw, Claude Code, Codex, Hermes |
| Shareable agent setup | OpenClaw Template: `package.json` with `openclaw.template` pointing to `CLAW.md` (`schemaVersion: 1`) | OpenClaw roles, ClawHub |
| Tool and plugin bundles | Agent Plugins `plugin.json`, `.claude-plugin/`, `.codex-plugin/` bundles | OpenClaw plugin bundles |
| Grok Bot export | `grok-bot-export` JSON, `version: 1` (written by each Bot from the Hermes export prompt) | Hermes `import-agent grok-bot`, `packages/memory-import` |

## Decision

1. **Skills are the main unit of extension.** New behavior is added as an Agent Skills folder before anything
   else (plugin code, app features). Maru never defines its own skill format. Maru-specific data goes into the
   standard `metadata` frontmatter field.
2. **A Maru Bot is an OpenClaw Template package.** "Maru Bot" is the product name. On disk it is a normal
   Template package (`package.json` + `CLAW.md` + bundled skill folders and workspace files). Any OpenClaw
   install can add it with `openclaw templates add`, with or without the Maru app.
3. **Sharing copies, like Grok Bot templates.** A shared Maru Bot contains identity, description, instructions,
   skills, automations and MCP server declarations. It never contains memories, user facts, conversation
   history, logins or secrets. Live multi-user bots are out of scope.
4. **Distribution uses existing channels:** a deterministic `.tgz` file, a Git repository, or a ClawHub
   release (`@publisher/slug`). Maru adds no registry of its own.
5. **Grok Bot compatibility uses the `grok-bot-export` v1 JSON in both directions.**
   - Import: a Grok Bot export becomes a Maru Bot package (shareable part) and private memory files
     (spec 0004).
   - Export: a Maru Bot can be written as `grok-bot-export` v1 JSON, so tools that already import Grok Bot
     (such as Hermes) can read it.
6. **Layers stay separate:** skills (how), memory (facts about the user), automations (when), connectors and MCP
   (access). Secrets live only in SecretRefs or environment references.

## Consequences

- Maru Bots work in the wider OpenClaw ecosystem, which helps adoption.
- OpenClaw 2026.11.3 (pinned in a compatibility note that was removed when Maru Server replaced OpenClaw, [ADR 0013](0013-replace-openclaw-with-classify-server.md)) ships the `CLAW.md` role templates
  but not the `openclaw templates` CLI or the `create-template` skill. Those are on upstream `main` behind the
  **Templates** Labs flag. Until a release includes them, Maru writes and checks packages itself against the
  published schema, then switches to the upstream commands after a Gateway upgrade.
- A Template cannot set a model, provider, credentials or named delegate agents, and has no update lifecycle:
  a new release is added as a new agent. Maru Bots inherit both limits.
- Grok Bot template links on x.ai have no public file format. Maru imports Grok Bots only from the export JSON.
- Public skill registries have had malicious-skill campaigns. Third-party skills stay off by default and need
  explicit trust consent (spec 0006, spec 0003).
