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

## Long command as a Worker

For work that is not a coding agent, such as training, batch inference, an evaluation, or a long build, start a command Worker instead of leaving a background shell process:

```bash
classify worker start --kind command --title "Evaluation" --command "python eval.py" --folder ~/work/eval
```

A command Worker runs the command in a terminal on the main device or an ssh device. The command gets `$CLASSIFY_WORKER_PROGRESS` (default `.classify-progress.md` in the Worker folder; choose another relative path with `--progress-file`), `$CLASSIFY_WORKER_ID`, and `$CLASSIFY_RUN_DIR`. The server reads the progress file every `--progress-every` seconds (default 10) and shows its Markdown in the Worker pane; when the file is missing or empty it shows the last lines of the command's output log. Write a heading, a bar in inline code, a table, or a task list, for example `` `[████░░] 47%` step 470/1000 ``. Do not poll: the server updates the Worker when the report changes, and the Worker becomes **Done** on exit 0 or **Failed** with the exit code otherwise. A command Worker has stop, rerun, and terminal; it has no steer and no follow-up box. Joined devices do not run command Workers yet; use the main device or an ssh device.

## DeepSeek Harness Workers

DeepSeek Harness (`dsh`) runs as an ACP Worker engine on the main device and uses a Classify API key account, so DeepSeek models keep routing through the account's OpenGateway endpoint:

```bash
classify worker start --kind local-agent --title "Fix the build" --prompt "Fix the failing test" --engine dsh --account <api-key account> --model <model id>
```

Classify requires `@deepseek-ai/dsh` 0.4.0-rc.2 on Node.js `^24.22.3 || >=26.13.1` and checks both before a Worker starts. `classify doctor`, engine detection, and `classify worker start` list the engine. Joined and ssh devices do not run DSH Workers yet; they report that DeepSeek Harness runs only on the main device for now.

Classify owns the DSH home under its data directory (`agents/dsh/0.4.0-rc.2/home`, mode 0700) and never reads or writes `~/.dsh`. The `classify-acp` profile is seeded once from the shipped `acp` template with network-facing rows (web tools, telemetry, and session-log upload) off. Each launch writes a mode 0600 route patch in the Worker's run folder and passes it with `--patch`. The patch names the provider `classify-<account id>`, the protocol for the account's Classify wire (`messages` is `anthropic-messages`, `responses` is `openai-responses`, `chat-completions` is `openai-completions`), the base URL without a trailing slash and, for `anthropic-messages`, without a trailing `/v1` because DSH appends `/v1/messages` itself, the account's models with their reasoning levels (and `compat.thinkingFormat: deepseek` for DeepSeek models on `openai-completions`), and the `acp` row's provider and model defaults. It contains only the credential reference `CLASSIFY_DSH_API_KEY`, never the key. DSH authenticates `anthropic-messages` with `x-api-key`; the DSH provider config has no credential-reference header field, so a gateway account that Classify reaches with bearer authorization keeps `x-api-key` on DSH. DSH sends an `anthropic-messages` key only as `x-api-key`, so an OpenGateway account that uses bearer authorization ([ADR 0047](../adr/0047-anthropic-gateway-bearer-auth.md)) runs over `openai-completions` at its `/v1` address. Other Anthropic-format gateways that use bearer authorization are refused with a message that asks for an OpenAI-compatible account.

The API key is passed only in the DSH process environment. It never appears in the patch, profile, `$DSH_HOME/.credentials.yaml`, command line, logs, Worker row, transcript, approvals, database, or conversation. DSH strips inherited child-process variables whose names match `*KEY*`, `*PASSWORD*`, `*SECRET*`, or `*TOKEN*`. That scrub is a name heuristic; same-user `/proc` reads remain outside it.

Workers always run with full access, like the other ACP engines: Classify launches DSH with `DSH_PERMISSION_MODE=danger-full-access` whatever permission mode the bot stores, and its permission answerer allows DSH's permission prompts. DSH runs with approvals never. A DSH Worker keeps the same steer, stop, rerun, transcript, status, and Worker token behavior as other ACP Workers; a rerun starts a fresh DSH session.

Usage comes from DSH's session JSONL under `$DSH_HOME/sessions` after the Worker ends. Classify sums `TokenUsage` from `assistant/message` and `assistant/attempt` events once per event, keeps the account's Classify wire, and counts each event once across reruns and server restarts. A missing or unreadable session log reports no usage, not the ACP context-occupancy update.

### pstack on DeepSeek Harness Workers

DeepSeek Harness Workers on the main device also get pstack 0.15.51 by default, through the audited DSH port pinned at package version `0.15.51-dsh.3` (`vendor/pstack-dsh/0.15.51-dsh.3/`; audit in [docs/audits/pstack-dsh.md](../audits/pstack-dsh.md)). The server verifies the pinned tree (manifest, version, license files, file list, tree digest, DSH engine constraint, 64 skills, 2 agent prompts, and the exact executable and hook set), provisions it under `<dataDir>/agents/pstack-dsh/0.15.51-dsh.3/` with owner-only modes, and installs it as the `pstack-dsh` bundle in the Classify-owned `$DSH_HOME/profiles/classify-acp` profile, never in `~/.dsh`. DSH's `plugin` command requires pnpm, so Classify writes the equivalent profile dependency, bundle entry, and `node_modules` link directly; no network or pnpm is needed at launch. A wrong or partial tree, an invalid profile, or a wrong pinned DSH version reports `missing` with the reason and removes the bundle reference from the profile so DSH never loads an unverified directory.

A fresh DSH Worker prompt starts with `/poteto-mode` as its first line, before team rules. DSH expands that user-invocable skill token in the ACP `session/prompt` into the pstack skill instructions; `/pstack:poteto-mode` is the Claude command and is not injected on DSH. A prompt that already starts with a slash command or an explicit skill instruction keeps its text unchanged, and the plugin still loads so that skill resolves. Steer follow-ups never get the entry line, and a rerun enters again with a fresh DSH session. `classify worker start --without-pstack` skips loading and the entry and passes a per-Worker overlay that disables the pstack row when the shared profile already has the bundle.

`classify worker start`, `classify worker ls`, and `classify doctor` show the DSH pstack state and reason: `active` with version `0.15.51` and the entry (the port suffix `-dsh.3` is recorded in this guide and the audit), `disabled` for an opt-out, `missing` with the reason, and `unsupported` with the reason on joined or ssh devices, which wait for #2732. `classify doctor` also reports the `pstack-dsh` bundled and provisioned tree check and the `engine-dsh` check.

## pstack on Claude coding Workers

Coding Workers that use Claude Code (`claude` or `claude-code`) or the Claude Agent SDK (`claude-sdk`) on the main device get pstack 0.15.51 by default. The server keeps one verified copy of the pinned tree under its data directory and loads it for that session only: Claude Code gets `--plugin-dir` and the SDK gets a local plugin. The person's Claude settings, account plugin settings, model, account, and permission mode are not changed. If the person already enables pstack in Claude settings, the session copy is the one loaded, so commands do not double up.

A fresh coding Worker prompt starts with `/pstack:poteto-mode` as its first line, before team rules. A prompt that already starts with a slash command or an explicit skill instruction keeps its text unchanged and pstack still loads so that skill resolves. Steer follow-ups and generated resume prompts never get the entry line. `classify worker start --without-pstack` turns loading and the entry off for one Worker. `classify worker rerun --id <id> --without-pstack` or `--with-pstack` changes it for a rerun; without either flag the rerun keeps the Worker's previous choice.

`classify worker start` and `classify worker ls` show the pstack state: `active` with the version and entry for Claude Code, `loaded` for the SDK (the plugin is passed for the session, but skill invocation is not yet proven), `disabled` for an opt-out, `missing` with the reason when the bundled tree cannot be verified, and `unsupported` with the reason on joined or ssh devices and for other engines. Command Workers and other Worker kinds get no pstack state or prompt change; normal chat turns get no plugin loading or entry line.

When the bundled pstack 0.15.51 tree verifies, direct and team bot turns also get one short constant `# Pstack guides` section in the stable system prompt. It tells the bot to read the one matching guide first for analysis, research, design or development, and to read none for chat, status or simple lookups, and it lists the allowed names: `how`, `why`, `architect`, `reframe`, `sharpen`, `figure-it-out`, `interrogate`, `blast-radius`, and `tdd`. The bot reads a guide with the existing read tool at `skill:pstack/<name>`; `skill:pstack/poteto-mode` and other names are rejected, `poteto-mode` stays the Worker entry, and a person's own skill such as `skill:how` keeps resolving separately. The vendored guide files stay byte-identical, and the server prepends one short adapter note that tells the bot to use the tools it has, do a step directly or start a Worker when a guide asks for a subagent, skip steps with no equivalent, and keep the bot's instructions, role, permissions, team rules and model settings. Coding Worker sessions (conversations of kind `worker`) and Quick chat get no such section; Worker-update turns keep it in a normal conversation so the cached prompt prefix stays the same. If the tree is missing or fails verification, the section is omitted, the reason is logged once per process, and a read returns that pstack guidance is not available so the turn continues without it. Each read logs the guide name, pinned version, conversation id, turn id and `ok` or `failed`, never the guide text or the person's message; only a successful read counts as loaded.

## Two Workers in one folder

A second Worker in the same folder on the same device is refused while another Worker is still running there. Start it in another folder, or give it its own git worktree with `--worktree` (`classify worker start ... --worktree`). The worktree is created beside the repository at `wt/<worker id>` on branch `worker/<worker id>`, and the Worker runs there. `classify settings set --worktree on` makes this the default for Workers in git folders; `--no-worktree` overrides it for one start.

## Workers from a team

A team's Workers show under **Workers**, and you can filter them by member. See [Use a team](use-a-team.md).
