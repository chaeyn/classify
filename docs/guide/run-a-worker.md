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

## Watch it

A Worker shows a status: **Queued**, **Running**, **Waiting**, **Blocked**, **Done**, **Failed**, or **Stopped**. Open it to see its pane.

- **Conversation** shows what it said and did. **Terminal** shows its terminal. For a Worker on another computer, add that computer in **Settings → Workspaces** to see its terminal, or run the `tmux attach` command the pane shows.
- Type in the box to **Send follow-up to worker**.
- **Take control** lets you type into its terminal. **Release** hands it back.
- **Stop** ends it. **Re-run** starts the same prompt again.
- **Switch account** continues a Claude Code Worker on another Claude account.

Everything a Worker does still goes through your approvals. A finished Worker moves to **Finished Workers**, and **Dismiss** clears it from the list.

## Workers from a team

A team's Workers show under **Workers**, and you can filter them by member. See [Use a team](use-a-team.md).
