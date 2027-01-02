# NOTICE

This bundle is a DeepSeek Harness port of **pstack** from [cursor/plugins](https://github.com/cursor/plugins/tree/main/pstack), with three skills taken from **cursor-team-kit** in the same repository.

## Upstream

- pstack version: 0.15.51; author: Lauren Tan; license: MIT (see `LICENSE`, retained verbatim)
- cursor-team-kit version: 1.2.0; author: Eric Zakariasson; license: MIT (see `LICENSE-cursor-team-kit`, retained verbatim)
- Source revision: the `cursor/plugins` repository cloned on 2027-01-02 for this port

## Copied from pstack

- All 60 skill folders under `skills/` (references, scripts, playbooks, and worker.md included), with the adaptations listed below
- `docs/guide/`, with DSH edits to the pages that gave Cursor-only instructions
- `docs/harness/claude-code.md` (reference only; not used in DSH)
- `docs/harness/agent-prompts/comment-sicko.md`
- `README.md`, with DSH edits
- `LICENSE`

## Copied from cursor-team-kit

- `skills/deslop/SKILL.md`
- `skills/control-ui/SKILL.md`
- `skills/control-cli/SKILL.md`
- `LICENSE-cursor-team-kit`

These are the three `cursor-team-kit` skills that `poteto-mode` depends on. The other cursor-team-kit skills (such as `pr-review-canvas`, `weekly-review`, and `workflow-from-chats`) are not part of pstack and are not bundled.

## Added for DeepSeek Harness

- `index.js`, `catalog.json`, `cordis.patch.yml`, `package.json`, `locale/*.json`, `icon.png`: ship the skills as a DSH bundle. The provider injects a short DSH port note at the top of every loaded skill, pointing at the adapter.
- `docs/harness/dsh.md`: the full Cursor-to-DSH adapter.
- `scripts/dsh-sessions.mjs`: reads DSH's compressed session transcripts (`$DSH_HOME/sessions/.../session.v4.jsonl.zstd`) for `list`, `show`, and `search`. It uses the `zstd` CLI for multi-frame live files and node:zlib as a single-frame fallback.
- `skills/create-skill/SKILL.md`: a DSH-native replacement for Cursor's built-in `create-skill`.
- `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/preview.svg`: plugin detail page.
- The upstream pstack logo (`assets/logo.png`, MIT) was downscaled to 256x256 for `icon.png`. The Cursor layout (`pstack/.cursor-plugin/plugin.json`, `assets/`) is not part of this bundle.

## Skill changes made for DSH

- `skills/setup-pstack/SKILL.md`: rewritten for `list_subagent_models` and `$DSH_HOME/pstack-models.md`; defaults keep the panel fan-out with repeated `inherit-parent` entries.
- `skills/poteto-mode/SKILL.md` and `skills/poteto-mode/playbooks/*`: `Task`/`subagent_type`/model slugs replaced by `subagent`, `wait_agent`, `docs/harness/dsh.md` kickoffs, and `$DSH_HOME/pstack-models.md`; `/loop` replaced by persisted goals (`create_goal`) and scheduled tasks (`schedule_create`); cloud agents replaced by subagents in git worktrees; `cursor-team-kit` references now point at the bundled `deslop`, `control-ui`, and `control-cli`; session and eval transcripts use the session helper; Bugbot triage applies to review bots generally via `gh`/`origin pr`.
- `skills/make-bot-ui/SKILL.md`: rewritten for a local server plus durable queue drained by a DSH scheduled task, replacing Cursor Automations webhook routines.
- `skills/automate-me/SKILL.md`, `skills/recall/SKILL.md`, `skills/reflect/SKILL.md`, `skills/show-me-your-work/SKILL.md`: DSH skill paths and session helper.
- `skills/create-verification-skill/SKILL.md`, `skills/maintain-verification-skill/SKILL.md`, `skills/no-prose/SKILL.md`: `.dsh/skills` paths and DSH-relevant scope.
- `skills/swarm/SKILL.md`, `skills/arena/SKILL.md`, `skills/interrogate/SKILL.md`, `skills/how/SKILL.md`, `skills/no-comments/SKILL.md`: Cursor subagent fields, model slugs, and model-rule paths replaced by DSH tools and routes.
- `skills/poteto-help/SKILL.md` and its references: DSH answers, bundled-skill list, DSH goal/schedule guidance, and failure-mode fixes.
- `skills/poteto-mode/worker.md`, `docs/harness/agent-prompts/comment-sicko.md`: copied unchanged.
- `docs/harness/agent-prompts/poteto-agent.md`: rewritten to remove Cursor plugin paths and Cursor model metadata.
- `skills/poteto-mode/scripts/worktree-audit.sh`: transcript scan reads the DSH session store through the helper instead of `~/.cursor/projects/.../agent-transcripts`; `~/Library/Application Support/Cursor` cleanup guidance removed.
- `docs/guide/*`: install, model-file, custom-mode, cloud-agent, transcript, and `/loop` instructions adapted for DSH.

## Not included

- `automations/benny/` (a dormant Cursor Automations + Slack pack; it depends on hosted Cursor Automations and Slack tooling that this port does not provide)
- The Cursor `.cursor-plugin/plugin.json` manifest
- Cursor agent frontmatter such as `model: claude-opus-5-5-xhigh-fast` and `is_background: true`; role prompts ship under `docs/harness/agent-prompts/` and are spawned with the DSH `subagent` tool.
- Cursor-only hosted capabilities: Cursor Automations, Cursor cloud-agent VMs, Cursor Canvas, Cursor Plan Mode, Cursor Custom Modes, and the Cursor model picker. The DSH adapter maps each to a DSH mechanism or documents the gap.

The MIT license and copyright notices cover the copied and adapted upstream material. This port is unofficial and is not published by Cursor.
