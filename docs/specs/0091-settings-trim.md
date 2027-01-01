# 0091. Settings keep only what a person decides

- Status: proposed
- Issue: #1999
- Related: [0020](0020-memory-and-artifacts.md) (memory), [0055](0055-bot-soul-and-handoff.md) (hand-off), [0082](0082-push-notifications.md) (phone push), [0090](0090-reply-suggestions.md)

## Goal

Settings has 19 sections and mixes decisions a person makes every week with account defaults that rarely change. The app keeps the eight decisions a person makes (General, Notifications, Models, Devices, Usage, Memory, Keys, Updates) and puts the few device or path settings a person sometimes changes in Advanced. Every other account setting stays a fixed default that `maru settings get` prints and `maru settings set` changes. The Memory page shows one bot's facts and files in plain words, with delete one or delete all.

## Visible sections

1. General: language, theme, and the reply suggestions switch.
2. Notifications: desktop alerts on/off, sound, per-bot mute, wait before sending to the phone.
3. Models: connect accounts, sign in, account usage.
   Spec [0129](0129-model-management-ui.md) (2026-12-29, issue #2639) adds a compact connected-model directory search card and a New bot default row (Default task tier) to Models. It adds no new section and does not restore the removed task-tier editor.
4. Devices: pair, rename, remove, and computer access.
5. Usage: tokens and cost.
6. Memory: pick a bot, see facts and files in plain words, delete one item or all.
7. Keys: web search providers and the TypeSafe key in one section.
8. Updates: installed version and the stable or beta channel.
9. Advanced: Connection, Workspaces, Import, Cleanup.

Device-only preferences that are not settings stay on this computer with their current values when their control leaves the page: window transparency, Discord presence, notification previews, automatic update checks, and read-replies-aloud. They keep their fixed defaults (`solid`, `color`, as stored, preview on, automatic checks on, read aloud off).

## CLI-only settings

Every removed account setting is readable with `maru settings get` and settable with `maru settings set`. Existing server keys keep their names. New keys are only the cleanup policy and the task-chain and bot helpers.

| Feature | Current control | Destination | CLI key |
| --- | --- | --- | --- |
| Person name | General → Name | CLI-only | `--name <text>` / `--no-name`, printed as `name` |
| Language | General → Language | Kept in General | app setting |
| Theme | General → Theme | Kept in General | app setting |
| Transparency | General → Transparency | Removed, device pref | fixed default `solid`; local value kept |
| App icon | General → App icon | Kept in General (macOS) | app setting |
| Effort | General → Default reasoning effort | CLI-only | `--effort <level>` / `--no-effort` |
| Location | General → Default location | CLI-only | `--device <id>` / `--no-device` |
| Resume after restart | General → Resume after a restart | CLI-only | `--resume` / `--no-resume` (default on) |
| SOUL changes | General → SOUL changes | CLI-only | `--soul-apply auto\|approve` |
| Out-of-scope requests | General → Out-of-scope requests | CLI-only | `--handoff ask\|auto` |
| Hand-off countdown | General → Hand-off countdown | CLI-only | `--handoff-seconds 5-300` (default 100) |
| Reply suggestions | General → Reply suggestions | Kept in General | `--reply-suggest on\|off` |
| Reply style | General → Your writing style, Reset | CLI-only | `--reset-reply-style`; `get` prints the style summary |
| Discord presence | General → Discord | Removed, device pref | fixed default; local value kept |
| Notification switches | Notifications → Show, sound, preview | Show and sound kept; preview removed | device preference |
| Phone push wait | Notifications → Send to phone after | Kept in Notifications | device preference |
| Mute bots | Notifications → Mute bots | Kept in Notifications | device preference |
| Version and channel | Updates → Version, Channel | Kept in Updates | device preference |
| Automatic checks | Updates → Automatic checks | Removed, device pref | fixed default on; local value kept |
| Feedback | Updates → Send feedback | Removed | command palette and Help |
| Model accounts | Models → Provider rows, Connect, sign in, usage | Kept in Models | `maru account` |
| Model catalog | Models → Model list | Removed | `maru model ls` |
| Account default model and effort | Models → Default model, effort | CLI-only | `--task default --model <account> <model>`, `--effort <level>` |
| Per-bot model and effort | Models → Each bot's model, effort | CLI-only | `--bot <id> --chain <account> <model>... --bot-effort <level>` / `maru bot set` |
| Per-bot fallback chain | Models → Model fallbacks | CLI-only | `--bot <id> --chain <account> <model>...` / `maru bot set <id> --chain` |
| Task models | Models → Task models (each tier) | CLI-only | `--task <tier> --model ... --task-effort ... --chain ... --follow-chat / --no-follow-chat --reset` |
| Task fallbacks | Models → Task options → Fallbacks | CLI-only | `--task <tier> --chain <account> <model>...` / `--no-chain` |
| Image model | Models → Image model | CLI-only | `--image <account> <model>` / `--no-image` |
| Designer weekly check | Designer → Weekly check | CLI-only | `--designer-weekly on\|off\|run` / `maru designer weekly` |
| Memory bot picker | Memory → Bot | Kept in Memory | app setting |
| Memory type picker | Memory → Type | Removed; Memory shows facts and files together | — |
| Episodic retention | Memory → Episodic retention | CLI-only | `--episodic-retention never\|<days>` |
| Cleanup thresholds | Memory → Cleanup thresholds | CLI-only | `--cache-max-age-days`, `--cache-max-mb`, `--logs-max-age-days`, `--logs-max-mb` |
| Memory items and files | Memory → file lists, delete one/all | Kept in Memory (plain words) | delete one or all |
| Memory history and editor | Memory → History, Export, View, Edit file | Removed | `maru bot file ls/read/write/rm` |
| Notes vault path | Notes → Vault folder, Use folder | CLI-only | `--notes <folder> [--notes-init-git] [--notes-bring]` / `maru vault use` |
| Notes status and embeddings | Notes → count, git; embeddings | CLI-only | `maru settings get` prints vault; `--notes-embeddings <url\|off> [--notes-embeddings-model]` |
| Web search providers | Web search | Kept in Keys | `maru websearch` |
| TypeSafe key | Team routing | Kept in Keys | `maru typesafe` |
| Read replies aloud | Voice → Read replies aloud | Removed, device pref | fixed default off; local value kept |
| Voice speaker | Voice → Speaker | CLI-only | `--voice-speaker seoyeon\|minjun` |
| Voice engine | Voice → Engine, external URL and key, install | CLI-only | `--voice-external <url>\|off`, `--voice-key`, `--no-voice-key`, `--voice-install`; `get` prints voice |
| Server address | Connection | Advanced | app setting |
| Devices and computer access | Devices | Kept in Devices | app setting |
| Connectors | Connections → Connectors | Removed; the sidebar Connect apps button and connector sign-in open Connect apps | — |
| Workspace locations | Workspaces | Advanced | app setting |
| Import | Import | Advanced | app setting |
| Computer use | Computer use | Removed for now; CLI and server code kept | app setting |
| Setup check | Setup check | Removed | `maru doctor`, `maru agent`, `maru computer`, Get started |
| Worktree cleanup and media size | Cleanup | Advanced | device-local action |

## Defaults and migration

- `HANDOFF_SECONDS_DEFAULT` is 100 seconds. Migration 92 seeded `handoff.afterSeconds` at 300 and `resume` at true with `INSERT OR IGNORE`; migration 110 moves the old seeded `handoff.afterSeconds` value of 300 to 100. A row set to another value (for example 30 seconds) and an explicit resume choice stay as they are. The server default, the CLI fallback, and the desktop fallback and demo settings read 100.
- Resume already defaults to true on the server and desktop. Migration 92 records that default for an account that never set it and keeps an explicit false.
- The memory cleanup policy lives in the `settings` table as `cleanup.policy` and is returned as `cleanup` in `settings.get`. Its fields are `cacheMaxAgeDays` (7), `cacheMaxBytes` (500 MiB), `logsMaxAgeDays` (14), `logsMaxBytes` (200 MiB), and `episodicRetentionDays` (null, never). The server daily job passes that policy to `cleanBotFolder`. An account with no row gets the defaults; old per-bot localStorage values do not drive the server job today and stay untouched on the device.
- `settings.get` accepts a missing `cleanup` from an older server, and an old client ignores it because the field is optional in the protocol schema.

## Memory page

The Memory page has one bot picker. Below it, a **Facts** card lists each active fact in plain words with its date and a Delete button, and a Delete all button. A **Files** card lists the bot's memory files (profile, journals, saved pages, work notes, code, logs, and cache) with a plain-language kind and file name, each with a Delete button, and a Delete all button. Delete all asks for typed confirmation. Retention and cleanup thresholds are gone from the page and live under `maru settings`.

## Tests

- Server: `settings.test.ts` covers the cleanup policy, 100-second default, and explicit values; `database.test.ts` covers migrations 92 and 110; `daily.test.ts` checks the daily job uses the stored policy; `route.test.ts` checks the 100-second countdown.
- CLI: `cli/settings.test.ts` parses every new key; `settings.daemon.test.ts` round-trips cleanup, hand-off seconds, designer weekly, and reply-style reset through `maru settings`.
- Desktop: SettingsModal and each kept section test the new navigation and removed controls; a requested `connectors` section falls back to General, settings search finds no connector setting, and a connector sign-in return opens Connect apps; MemorySettings tests the simplified facts and files page.
