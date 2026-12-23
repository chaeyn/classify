# 0023. A Claude Worker runs on a chosen account and can move to another one

- Status: accepted
- Date: 2026-12-01
- Issue: #851
- Related: [ADR 0020](0020-claude-account-folders.md) (one Claude Code folder per extra account), spec [0019](../specs/0019-model-accounts.md), spec [0027](../specs/0027-classify-server.md) (`worker.start`, `worker.switch`), spec [0043](../specs/0043-task-models.md) (task tiers)

## Context

ADR 0020 gave each extra Claude subscription its own Claude Code folder on the primary, and chats already run with the account the composer picked. A Worker that runs the `claude` CLI in a terminal still used the shared login, so a person with two Claude plans could not choose which plan a Worker spends, and a Worker that hit its plan's usage limit could only be rerun from zero.

Checks on issue #851 (Claude only) showed:

- Two `CLAUDE_CONFIG_DIR` folders on one device stay signed in side by side for an hour of runs.
- `claude auth status` in a folder reports that folder's account.
- Copying a session file from account A's `projects/` to the same path in account B's folder and running `claude --resume <id>` under B continues the conversation with its context. The resumed run appends to that same file.

Codex was not checked, so this decision covers Claude Code only.

## Decision

1. **A Worker row names its account.** `workers.account` holds the id of a Claude subscription account, or null. `worker.start` takes `account`, which goes only to a Claude Code Worker that Maru launches. Without it the column stays null and the Worker runs with the shared login, as before.
2. **The account decides the folder.** A Worker with an account runs Claude Code with that account's `CLAUDE_CONFIG_DIR` (ADR 0020). The account that holds the shared login runs with the server's own environment. The folder also decides where Maru looks for the Worker's transcript and which `.claude.json` gets the folder trust entry.
3. **Account folders live on the primary.** Only the primary holds account folders today, so a Worker with an account is placed on the primary. `--device` naming another device with `--account` is refused. Folders and sign-in on other devices are a later change of issue #851.
4. **Switching moves the session.** `worker.switch { id, key, account }` stops the Worker's run if it is live, copies its Claude session file from the old account's `projects/` to the same path under the new account's folder, stores the new account, and launches `claude --resume <session>` in the same folder with a short prompt to continue. The Worker keeps its id, its transcript conversation, and its place in the chat. A switch to the account it already uses is refused, and a Worker whose session file Maru cannot find is refused with a clear error and keeps running where it was.
5. **The token stays in Claude Code.** Maru copies only the conversation file. Credentials stay in each folder's own store.
6. **Without an account, Maru picks one.** When `worker.start` names no account, the Worker lands on the primary, and the server has two or more Claude subscriptions, Maru stores the signed-in account with the most usage left. Usage left is 100 minus the highest used percent of the account's session and weekly windows; a per-model weekly window does not count. An account at a limit is skipped, and an account with no usage read ranks after the ones with a reading.
7. **A usage limit moves the Worker.** Maru reads the limit from the Worker's Claude transcript: Claude Code writes an API error line with `error: "rate_limit"` and a usage-limit reason (and the reset time when it knows it). Maru marks the account `usage-limit-reached` until the reset and switches the Worker as in decision 4 to the signed-in account with the most usage left. A later answer from Claude in the same transcript clears a limit that Maru has not acted on yet, so an old limit line read after a restart does not move a Worker that already continued. The Worker's transcript gets one muted line, "<account> hit its usage limit. Continuing on <account>." With no other account left, the Worker stays where it is.

## Consequences

- A person picks the plan a Worker spends from the CLI (`maru worker start --account`, `maru worker switch`) and from the app (the Worker menu's **Switch account**).
- A Worker that hit a usage limit continues on another plan with its context instead of starting over.
- After a server restart, a Worker that was switched keeps its status from its run folder, but its live transcript is not followed again, because Maru finds a transcript by the run marker in its first message.
- Not in this decision: account folders and sign-in on ssh and joined devices, an account taken from the bot or task tier when none is given, the API-key fallback, and Codex. They stay open on issue #851. The automatic pick and the switch on a usage limit (decisions 6 and 7) were added by a later change on the same issue.
- The database gets migration 48, `workers.account`.
