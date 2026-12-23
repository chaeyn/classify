# 0064. Worker and bot scratch files stay under the data directory

- Status: accepted
- Date: 2026-12-22
- Issue: #2381
- Related: spec [0027](../specs/0027-classify-server.md), spec [0093](../specs/0093-worker-tmux-server-and-resume.md), [ADR 0022](0022-sealed-env-settings.md), [ADR 0038](0038-backup-archive-keeps-links-and-long-paths.md), [ADR 0055](0055-worker-tmux-server-and-resume.md)

## Context

Workers inherited the host `TMPDIR`, and bot shell and agent processes had none of their own. Several server scratch paths still called `tmpdir()` for backups, move bundles, agent import lists, ACP session probes, usage reads, dependency installers, screenshots, and voice unpacking. On the host, `/tmp` has a separate quota and fills up before the data disk. A Worker or bot that wrote scratch there lost it outside its run folder, and a test or shared host could collide with it.

## Decision

1. **One scratch root under the data directory.** `scratchRoot` and `ensureScratchDir` in `apps/server/src/daemon/paths.ts` use `<data dir>/tmp` with mode 0700. Scratch files are not persistent data: backup and restore leave out `tmp/`, `runs/*/tmp`, and `runs/tmp-*` (ADR 0038 covers links and long paths).
2. **Each Worker gets its own scratch folder.** The run launcher creates `$runDir/tmp` mode 0700 and `run.sh` exports `TMPDIR=$runDir/tmp` after it sources `env.sh`, so tmux Workers and other runs keep scratch under the runs root even when the host environment names another `TMPDIR`. Local ACP and SDK Workers use `<data dir>/tmp/workers/<worker id>`; an ssh ACP Worker uses `$HOME/.maru/runs/<window>/tmp` on the remote device; a joined device uses its own data directory.
3. **Each bot run gets a bot scratch folder.** The shell tool sets `TMPDIR` to `<data dir>/tmp/bots/<bot id>`. Agent and SDK chat processes started for a bot turn receive the same folder in `TMPDIR`, and the agent pool creates its per-process MCP folder under it.
4. **Server scratch moves too.** Backups, move bundles, agent import lists, ACP session probes, usage reads, dependency installers, iPhone screenshots, and voice unpack helpers use data-directory scratch folders and remove their per-call folders after use. External tools keep their expected working folder and environment shape; only the path moves. Calls without a data directory, such as tests and the standalone CLI, keep a temporary-system fallback.
5. **No protocol, migration, or lent-env change.** `TMPDIR` is already a reserved name that cannot be lent, so a bot or user cannot override it with `--env`. Existing Workers keep their run folder and environment format.

## Consequences

- Worker, bot, and server scratch files stay on the data disk and are removed when their run or operation ends.
- Backups and moves do not carry scratch files, and the backup staging folder is excluded from its own archive.
- A long-lived Worker keeps its scratch files in its run folder until the run folder is cleaned; a bot's scratch folder is shared by its turns and scoped by bot id.
- Hosts with a small `/tmp` no longer fail Worker or bot writes that use `TMPDIR`.
