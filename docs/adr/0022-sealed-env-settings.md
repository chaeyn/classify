# 0022. Env settings are sealed values lent by name to the Workers that ask

- Status: accepted
- Date: 2026-12-01
- Issue: #1279 (amended 2026-12-07 for ACP and Agent SDK Workers, #1525)
- Related: spec [0053](../specs/0053-secret-card.md) (the secret card), spec [0027](../specs/0027-classify-server.md) (`worker.start` and its `env`)

## Context

The secret card (#1266) stores a pasted value in a model account or a connector field. A Worker that needs a token in its environment, such as `GH_TOKEN` for a release script, has no such place. The only ways today are a value in the prompt or a command line, which the chat, the run folder, and the logs then hold. The card needs a target for "a setting a Worker reads as an environment variable".

## Decision

1. **A setting is a name and a sealed value.** The value is one entry of the secret store under the id `env:<NAME>`, sealed like every other secret (spec 0027 §2.2). A table `env_settings (name, bot_id, updated_at)` holds only the name, the bot that asked for it, and when it changed. No method returns a value, and `maru` has no command that prints one. `env.list { bot? }` returns only `{ envs: [{ name, updatedAt }] }` for the bot: a bot caller lists its own names, and a person names the bot. `maru env ls [--bot <id>]` prints those names, one per line.
2. **A name is an upper-case environment variable name** (`^[A-Z][A-Z0-9_]{0,63}$`). `PATH`, `HOME`, `SHELL`, `USER`, `LOGNAME`, `PWD`, `TERM`, `TMPDIR`, `NODE_OPTIONS`, `IFS`, `ENV`, `BASH_ENV`, and any name that starts with `MARU_`, `LD_`, `DYLD_`, or `TMUX` are refused, because a lent value could change how the agent or Maru itself starts.
3. **The card is the grant.** `maru ask --secret <label> --to env:<NAME>` is the only way to create or replace a setting. The person's Save stores the value and binds the name to the bot that asked. A second card for the same name from another bot replaces the value and moves the binding, and the person sees that bot's reason on the card.
4. **Only a Worker that asks for a setting by name gets it.** `maru worker start … --env <NAME>` (repeatable, at most 8) lends the settings to that one Worker. A bot may name only the settings bound to it, and another bot's name is refused with `forbidden`. A person's own `worker.start` (a client with no bot token) may name any setting. The names are kept on the Worker row, so a rerun lends the same settings again, and a rerun whose setting was removed stops with an error that names it. A bot that names a setting while its own `env:<NAME>` card is still open is told the card is still open, so it waits for the person's Saved message instead of asking again; a card that expired before an answer says to ask again.
5. **Where the value goes.** The server reads the value at launch and passes it to the runner's launch `env` on the primary and on an ssh device, and in the `env` of `worker.start` to a joined device (spec 0027 §2.3). An ACP Worker gets it the same way: in the spawned agent's environment on the primary, in the exports of the agent script on an ssh device (where the engine's own token already goes), and in the `env` of `worker.acp.start` on a joined device. An Agent SDK Worker gets it in the SDK process's environment. The engine's own token and configuration win over a lent setting of the same name. It is in the environment of that one agent process. It is in no Worker row, event, audit row, run file, prompt, log, or model request.
6. **Not in this decision.** Shell runs (`maru device exec`) get no setting yet, and `--env` on them is refused. A shell run has no environment channel that keeps the value out of a command line, and adding one is its own decision. Removing a setting is not in the card yet: a person deletes the secret entry with the existing secret tooling, and a Worker that names it fails with a clear error.

## Consequences

- A bot can ask for a token once and start any number of Workers with it, and neither the bot nor the chat ever sees it.
- A Worker's agent can still print its own environment into its own transcript. A setting is as safe as the agent that receives it, so the card text says which Workers get it.
- The `workers` table gains a column `env`, and the database gets a table `env_settings` (migration 46). Both hold names only.
- A device that does not list `device.secret` or a primary that does not know `--env` shows the update notice from spec 0048 instead of a raw error.
