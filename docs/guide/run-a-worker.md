# Run a Worker

A Worker is a long job that a coding tool, such as Claude Code, runs in a terminal on one of your computers. Use it for work that takes minutes or hours: a refactor, a test run, a build. [한국어](../ko/guide/run-a-worker.md)

## Start one

1. Open a bot's chat and click **Workers**, or choose **Workers** in the command palette.
2. Click **New Worker**.
3. Fill in the form.
   - **Bot**: the bot the Worker runs under.
   - **Prompt**: what the Worker should do.
   - **Title**: an optional short name.
   - **Device**: **Automatic** places it by your pins, then by free memory. Pick a device to choose yourself.
   - **Engine**: a tool marked **Ready** on that device.
   - **Folder**: where it works. The default is `~`.
4. Click **Start Worker**.

If the dialog says **No Worker engine is ready on Classify Server.** Run `classify doctor` on the server (`maru doctor` is still a compatibility alias) or open **Settings → Setup check**. It lists the tools each computer needs, with an Install or Copy command.

## Working rules

Classify's coding guidance starts with these general working rules:

- Read the repository's own rules first (`AGENTS.md`, `CONTRIBUTING.md`, the README) and follow them.
- Commit each logical change on its own. Do not squash or rebase unless you ask, and never add an AI co-author line or a `Generated with` trailer.
- Keep files in the bot's folder (`work/` or `artifacts/`) or the Worker's own folder, not in `/tmp` or your home folder.
- Use one Worker per independent change, and give parallel Workers their own branch, worktree, or folder.
- Run the checks for the files that changed and leave the full suite to CI.
- Keep real hostnames, IP addresses, personal data, and screenshots of the real app out of a public repository. Use invented data, and put screenshots in a private gist or a pull request attachment.
- Use a cheaper model for routine work and a stronger one for hard design or implementation.

A team's own rules stay in [team memory](use-a-team.md#working-rules) and add to these defaults.

## Watch it

A Worker shows a status: **Queued**, **Running**, **Waiting**, **Blocked**, **Done**, **Failed**, or **Stopped**. Open it to see its pane.

- **Conversation** shows what it said and did. **Terminal** shows its terminal. For a Worker on another computer, add that computer in **Settings → Workspaces** to see its terminal, or run the `tmux attach` command the pane shows.
- Type in the box to **Send follow-up to worker**.
- **Take control** lets you type into its terminal. **Release** hands it back.
- **Stop** ends it. **Re-run** starts the same prompt again.
- **Switch account** continues a Claude Code Worker on another Claude account.

Everything a Worker does still goes through your approvals. A finished Worker moves to **Finished Workers**, and **Dismiss** clears it from the list.

## Two Workers in one folder

A second Worker in the same folder on the same device is refused while another Worker is still running there. Start it in another folder, or give it its own git worktree with `--worktree` (`classify worker start ... --worktree`). The worktree is created beside the repository at `wt/<worker id>` on branch `worker/<worker id>`, and the Worker runs there. `classify settings set --worktree on` makes this the default for Workers in git folders; `--no-worktree` overrides it for one start.

## Workers from a team

A team's Workers show under **Workers**, and you can filter them by member. See [Use a team](use-a-team.md).
