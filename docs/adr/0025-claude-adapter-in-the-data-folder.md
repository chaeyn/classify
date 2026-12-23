# 0025. Maru Server installs the Claude Code adapter into its data folder

- Status: accepted
- Date: 2026-12-03
- Issue: #1327
- Related: spec [0027](../specs/0027-classify-server.md) (the `agent` wire, Accounts), [ADR 0020](0020-claude-account-folders.md) (one Claude Code folder per extra account)

## Context

Maru Server reached a Claude subscription through `npx --yes @agentclientprotocol/claude-agent-acp@0.108.1`. On a new machine that first run downloads the adapter and about 100 packages. The status check behind `account.add`, `account.test`, and the end of a sign-in waits at most 15 seconds, the download included. A real install took about 15 seconds even with every tarball already in the npm cache.

When the check timed out, Maru stopped the process and `npx` died while it was installing. That left `~/.npm/_npx/<hash>/` with a `node_modules/` folder and no `package.json`. From then on every `npx` run of the adapter exited at once with `ENOENT … package.json`, and npm does not repair that state. The account could never sign in. The app only said "Claude Code finished the sign-in but still reports signed out", because the status check dropped every reason except a timeout, and the adapter's stderr was discarded.

## Decision

1. **The daemon owns its adapter install.** The first time a Claude subscription needs the adapter, Maru Server runs `npm install --save-exact @agentclientprotocol/claude-agent-acp@<pinned version>` in a staging folder under `<data dir>/engines/`. When npm succeeds and the adapter's `package.json` and bin script are there, Maru renames the staging folder to `<data dir>/engines/claude-agent-acp-<version>`. A failed, stopped, or timed-out install removes its staging folder. A new install first clears staging folders that a killed daemon left behind. A half-written install is therefore never used.
2. **The adapter runs with the daemon's own Node.** The command is `<node> <install>/node_modules/@agentclientprotocol/claude-agent-acp/<bin>`. It does not go through `npx`, so the shared npm cache cannot break it.
3. **The install has its own time limit.** The install waits up to 5 minutes and runs before the 15-second status check starts. Callers share one install while it runs. A failed install is tried again on the next call.
4. **The pinned version is the folder name.** Raising `CLAUDE_ADAPTER_VERSION` installs the new version into a new folder on first use. Old folders stay until the data folder is removed.
5. **`npx` remains the fallback only when no daemon data folder is set**, for example a provider used outside `maru serve`.
6. **A failed start says why.** Maru keeps the adapter's last stderr line, with emails replaced. When the adapter exits before it answers, the error is "the agent exited with code N: <line>". The daemon log gets one `claude process start failed` line. A status check that fails for any reason other than a timeout reports "Claude Code could not check the sign-in: <reason>", so the "still reports signed out" fallback appears only when the adapter really answered that it is signed out.

## Consequences

- The first Claude subscription check on a new machine waits for the install, which can take longer than 15 seconds. It no longer fails because of the install, and it no longer breaks later checks.
- The data folder grows by the size of the adapter and its dependencies, including the Claude Agent SDK's bundled CLI.
- The machine still needs `npm` on the daemon's search path. That was already true for `npx`, and the error names the folders Maru checked.
- No package is added to the repository. The adapter is still fetched from the npm registry at its pinned version, as it was through `npx`, so `THIRD_PARTY_NOTICES.md` does not change.
