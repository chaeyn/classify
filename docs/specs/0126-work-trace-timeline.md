# 0126. Work trace timeline: live activity, step purposes, inline output, and thumbnails

- Status: accepted
- Date: 2026-12-29
- Issues: [#2606](https://github.com/chaeyn/classify/issues/2606) (protocol, server, engines), [#2607](https://github.com/chaeyn/classify/issues/2607) (desktop UI)
- Related: spec [0001](0001-assistant-panel.md) (assistant panel), spec [0112](0112-chat-find.md) (chat find and CSS highlights), spec [0117](0117-inline-visualizations.md) (inline visualizations)

## Problem

The work trace under a turn answers "what did the bot do", but it is hard to read at a glance. The header shows a time and a chevron, tool rows use a small set of inferred icons and argument-derived labels, shell steps often show the raw first command line, and the expanded detail dumps raw JSON arguments and result text without a terminal-like frame. Failed steps are only tinted, with no clear badge.

The stored step data is also inconsistent across providers. A step `tool` may be a classify tool (`shell`, `read`), a provider-native name (`Bash`, `Edit`, `read_file`, `File <path>`), or a skill tool. The stored `summary` is an outcome snippet (often the first line of output) or clipped raw JSON, and worker transcripts and imports keep only such a clipped summary while dropping tool arguments and tool output. Tool outcomes that contain images (screenshots, connector previews, image file reads) are sent to the model as content blocks and never stored, so no surface can show a preview.

## Goal

Make the turn work trace read like an activity timeline:

- While running, the header shows `Working for 3s` with live elapsed time, and one current-activity line right beneath it (`Thinking`, or the tool icon and a short purpose with activity bars).
- When finished, the trace folds to `Worked for 9s`. Expanding it shows an activity summary line, then a vertical timeline of steps connected by a thin rail.
- Each step row has a clear icon per tool kind and a short human-readable purpose label instead of raw commands or JSON; failed steps carry a compact `Error` badge and denied steps a `Denied` badge.
- Clicking a step row opens an inline dark code/terminal box with the command or code and the output or error.
- Steps that produced a screenshot or preview show small rounded thumbnails inline under the row, and clicking one opens the image viewer.

The data needed for this is produced server-side once, the same way for every provider, and carried as optional fields on the protocol step message. The desktop app falls back to today's labels when an older server sends none of the new fields.

## Scope and non-goals

In scope:

- Protocol optional step fields `kind`, `purpose`, and `images`, with a normalized kind list.
- Tool schema guidance and server-side normalization of step kind and purpose across classify tools, HTTP model providers (Anthropic, OpenAI-compatible including DeepSeek), agent engines over ACP (Claude, Antigravity, and others), and worker transcripts.
- Preserving arguments and output in Claude Code and Codex worker transcripts and imports, with bounds.
- Storing tool-result images from image-producing steps into the media store and exposing them on the step.
- Desktop main-process mapping and the WorkTrace renderer: header and live line, activity summary, timeline rows and icons, purpose label precedence, error/denied pills, inline code/output accordion, inline thumbnails, and styling, accessibility, i18n, and tests.

Out of scope:

- Mobile step UI. Mobile continues to show its simple step summary and ignores the new optional fields.
- Changing `summary`, `arguments`, or `result` semantics for existing clients; they keep working unchanged.
- Turning ACP own tools into recorded steps. They remain live progress only.
- Thumbnails for transcript-only steps, whose text transcripts contain no image bytes.
- Changing subagent rows, progress report rows, or search suggestion behavior beyond keeping them working in the new body.
- Web landing pages or any marketing page (the chat renderer lives in the desktop app).
- Copy buttons for step output or image capture/recording.

## Design

### Protocol

Add near `attachment` in `packages/protocol/src/model.ts`:

```ts
export const WORK_STEP_KINDS = [
  "shell",
  "edit",
  "read",
  "search",
  "web",
  "screen",
  "skill",
  "connector",
  "worker",
  "memory",
  "other",
] as const;
export const workStepKind = oneOf(WORK_STEP_KINDS);
export const STEP_PURPOSE_MAX = 160;
export const STEP_IMAGES_MAX = 4;

// Media attached to a step (screenshots and previews).
export const stepImage = object({
  media: id,
  name: label,
  type: string({ min: 1, max: 200 }),
  size: count,
});
```

Extend the `step` message variant with optional fields:

```ts
{ kind: workStepKind, purpose: string({ min: 1, max: STEP_PURPOSE_MAX }), images: array(stepImage, { max: STEP_IMAGES_MAX }) }
```

- `kind` is a normalized tool category chosen by the server from the tool name, provider metadata, and arguments. It drives the step icon and the activity summary grouping.
- `purpose` is a short human-readable purpose when the model or provider supplied one (for example a tool argument `description`, `purpose`, or `toolSummary`). It is one line, secret-redacted, clipped, and rejected when it is raw JSON or a bare URL/path. It is absent when no usable purpose exists; the desktop then uses its localized label.
- `images` lists media stored for the step (screenshots or previews). It is omitted when empty.
- Existing `status` still carries `failed` and `denied`; no new status value is added.
- No feature key is added. These are optional server-to-client fields: an older client ignores them (its parser is open or typed without closed validation), and an older server omits them so the client uses the current fallback path.

### Server: consistent step metadata

Tool schema: add an optional `description` parameter to `read`, `write`, `edit`, `search`, and `shell` in `apps/server/src/tools/catalog.ts`. Its description tells the model: "Short purpose label shown in the chat progress timeline, in the user's language (3-8 words). Do not include secrets, file contents, or raw commands." Because this catalog is shared by HTTP providers and by ACP and SDK agent MCP servers, every model sees the same parameter. Existing action validation ignores unknown fields, and approval bindings are computed from the parsed action, so storing `description` in step arguments does not change approvals.

A shared helper (for example `apps/server/src/tools/step-meta.ts`) derives `kind` and `purpose` once per step:

- Tool kind aliases:
  - `shell`: `shell`, `Bash`, `bash`, `exec`, `command`, `process`, `exec_command`, `run_terminal_command`; ACP `execute`.
  - `edit`: `edit`, `write`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `apply_patch`, `search_replace`; ACP `edit`, `move`, `delete`. Writes and edits share the code icon and form one edit group in the activity summary.
  - `read`: `read`, `Read`, `read_file`, `list_dir`; ACP `read`.
  - `search`: `search`, `search_files`, `grep`, `Grep`, `rg`, `glob`, `Glob`, `ToolSearch`, `history`; ACP `search`.
  - `web`: `web_search`, `web_fetch`, `WebSearch`, `WebFetch`, `browser`; ACP `fetch`.
  - `screen`: `mac_screenshot`, iPhone `screenshot`, and browser capture tools.
  - `skill`: a `read` whose path is `skill:<name>`, the `Skill` tool, or a listing of `skill:`; takes precedence over `read`.
  - `connector`: `connector_search`, `connector_call`, and other `mcp__*` tools except `mcp__maru__<classify tool>`.
  - `worker`: `worker`, `sessions_spawn`, `Task`, `Agent`.
  - `memory`: `memory_search`, `memory_get`.
  - `other`: anything unrecognized.
- Purpose sources, first usable value: arguments `description`, then `purpose`, then `toolSummary`; ACP `rawInput.toolSummary` or `rawInput.description`; transcript `description` or `toolSummary`. Sanitize by collapsing whitespace to one line, running the stored-text redaction (and secret scrubbing when available), rejecting raw JSON, bare URLs, or single path blobs, and clipping to `STEP_PURPOSE_MAX`. Never derive `purpose` from tool output or the old `summary`.
- Do not generate localized English fallbacks on the server. The client formats labels from `kind` and arguments in the conversation language.

Wiring:

- `StepData` (`apps/server/src/conversations/messages.ts`) gains optional `kind`, `purpose`, and `images`. `loop/engine.ts` and `providers/agent/turn.ts` fill `kind` and `purpose` when creating a step; `stepData` / protocol conversion exposes them, omitting empty values.
- `providers/agent/pool.ts` and `engines/acp.ts` pass ACP `rawInput` purpose fields and the ACP tool `kind` into the same helper. Own tools stay progress-only; no new steps are recorded.
- Worker transcripts: extend `TranscriptRow` step rows (`engines/transcript.ts`) with optional `arguments` and `result`. `claude-transcript.ts` keeps `tool_use` input as JSON (bounded 4,000 characters) plus its `description` or `toolSummary`, and keeps `tool_result` text (bounded 8,000 characters) alongside the existing error state. `codex-transcript.ts` keeps `function_call` and `custom_tool_call` arguments plus `toolSummary`, and `function_call_output` output text (bounded 8,000 characters). `workers/transcript.ts` writes them into `StepData.arguments`, `StepData.result`, and the derived `kind`/`purpose`. The existing `summary` stays as-is for old clients. Imported sessions share these followers and get the same fields.

### Server: step images

When a tool outcome settles with image content blocks (`ToolOutcome.content`), the server stores up to `STEP_IMAGES_MAX` images into the media store and binds them to the conversation, using the block MIME type and a name such as `screenshot-1.png` or `image-1.png`. Images over the existing image limit (5 MB) or invalid base64 are skipped without failing the step. They are written once with the terminal step update and exposed as `images`; steps without images omit the field. Existing media retention covers conversation-bound media. This applies to any tool, covering Mac and iPhone screenshots, connector screenshots, and image file reads.

### Desktop data mapping

Extend `RunStep` in `apps/desktop/src/shared/assistant.ts` with optional `kind`, `purpose`, and `images`, and map them in `apps/desktop/src/main/server/assistant.ts` `toStep`. Map image refs into the existing media/attachment ref shape so the existing resolution and image viewer apply. Keep `denied` distinguishable so the row can show a `Denied` badge. Steps from an older server carry none of these fields and use the existing label path.

### Desktop UI

Header and live line:

- Running: `Working for {duration}` with elapsed ticking once per second and a chevron that points down when expanded and right when folded. Finished folded: `Worked for {duration}`. Existing `Failed after` and `Stopped after` wording stays for error and aborted runs.
- While running and folded, one current-activity line appears directly under the header: `Thinking` when no step is running, otherwise the step kind icon, the purpose or localized label, and three activity bars. Existing compact summary, status-line, progress-note, and elapsed behaviors stay.
- While expanded and running, the live line is not duplicated; the running row in the timeline carries the active shimmer and activity bars.

Activity summary line (expanded body, before the timeline, when steps exist):

- Group the steps by `kind` and show localized phrases with icons, in a fixed order: skills (distinct skill names, deduplicated), web, commands, reads, edits, searches, connectors, workers, memory, screen, other. Reads and edits are separate groups so file reading and file writing are not conflated. Example: `Used 2 skills, browsed the web, ran 3 commands, read 4 files, edited 2 files +2 more`.
- Show the first three non-empty groups, then a `+N more` toggle that reveals the remaining groups inline.

Step rows and vertical timeline:

- A thin rail on the left connects the kind icons of consecutive rows; each row is a button with the kind icon, the label, optional muted detail, and status on the right.
- Icons: terminal for `shell`, code for `edit`, file for `read`, magnifier for `search`, globe for `web`, monitor or image for `screen`, skill icon for `skill`, connector icon for `connector`, subagents icon for `worker`, memory chip for `memory`, fallback code icon for `other`.
- Label precedence: `purpose`, then the existing localized label computed from arguments and kind, then a generic localized kind label. A raw command or JSON is never the primary label: a shell step without a purpose uses the localized running/done command label and shows the first command line as a muted secondary fragment. A skill step shows the skill name.
- Failed rows show a compact `Error` badge on the right; denied rows show a separate `Denied` badge instead of `Error`, because denial is a person's decision, not a tool failure. Running rows keep the activity bars and shimmer; done rows are quiet.
- Progress report rows and subagent groups stay in the same body and keep their order.

Inline code and output accordion:

- Clicking a row opens a dark code/terminal panel directly below the row inside the timeline indentation.
- Input section: shell steps show the command lines with a `>` prompt marker in front; edit and write steps show the file path and removed `-` and added `+` lines (or the patch input when not parseable); other steps show pretty-printed arguments.
- Output section: localized caption with result text, or error output in an error-tinted box when the step failed or was denied. Running steps show the input section while output is pending.
- Keep the existing maximum height with internal scroll and wrapped long lines.

Inline thumbnails:

- When a step has `images`, render up to four small rounded thumbnails (72-96 px square, cover) under the row label inside the timeline indentation.
- Resolve media refs lazily only when the row is in view using the existing local-files thumbnail and downscale helpers; show a quiet placeholder while loading and hide broken images.
- Clicking a thumbnail opens the shared image viewer with all images of that step without toggling the row. Thumbnails are keyboard-accessible buttons with localized labels.

Styling, accessibility, and i18n:

- Use existing design tokens; extend `work-trace.css` and `panel.css`. Support light and dark themes, forced colors, and reduced motion.
- Keep buttons and stable aria labels; the ticking header is not announced repeatedly. Badges and thumbnails have accessible labels.
- Add all new strings to the English and Korean message dictionaries.

## Security and approvals

- Step purpose text comes from model arguments or provider metadata, so it is treated as untrusted display text: stored as plain text (never rendered as markup), single-line, length-capped, and redacted for stored secrets. Raw JSON and bare paths are rejected as purposes.
- Step images are stored in the same media store and conversation binding as message attachments, with the same access path and retention. Images larger than the existing limit are skipped.
- No approval, routing, or model prompt behavior changes. The optional `description` argument does not enter approval bindings.

## Compatibility

- Additive optional protocol fields: old desktop and mobile clients ignore them, and mobile's step summary continues to work. An old server sends no new fields and the desktop falls back to its current labels, icons, and detail view.
- Worker transcript and import steps keep their old `summary` for old clients while gaining full arguments and output for new clients.
- Existing step tests and live header behavior remain covered.

## Test plan

Server and protocol:

- Protocol schema: a step without new fields still parses; kind, purpose, and images validate bounds and reject an unknown kind.
- Step-meta: mapping across classify tools, provider-native names, ACP kinds, skill detection, and purpose extraction and sanitation; no purpose derived from output.
- Transcripts: Claude and Codex capture arguments, output, kind, and purpose with caps; error state preserved.
- Images: count and size caps, invalid base64 skipped, media bound to conversation, omitted when empty, not duplicated on updates.
- Existing server typecheck, lint, and tests.

Desktop:

- Header and live line while running, folding to `Worked for`, and existing failed/stopped wording.
- Activity summary groups and `+N more`.
- Purpose precedence, shell fallback, and generic kind labels.
- Timeline icons and rail, separate Error and Denied badges.
- Inline accordion content for shell, edit, and other tools, including error output.
- Thumbnails: lazy resolution, lightbox, broken image hidden, keyboard access.
- Steps from an old server still render with today's labels and detail view.

## Decisions

- Approved by chaeyn on 2026-12-29: the activity summary separates file reads (`read`) and file edits (`edit` / `write`) into two groups instead of combining them under files.
- Approved by chaeyn on 2026-12-29: denied steps show a `Denied` badge separate from the `Error` badge.
