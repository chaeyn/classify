# 0066. Claude Workers never stop silently at first-run screens

- Status: accepted
- Issue: #1504
- Related: specs [0027](0027-classify-server.md) §2.6 (a CLI that waits on a person), [0003](0003-approvals-and-safety.md) (Workers start in `full`), [0034](0034-account-usage.md) (Claude account folders)

## Goal

A Claude Code terminal Worker on a Claude account that Maru just added runs its prompt with no first-run screen. When Claude Code still stops on a screen, the Worker shows `needs-input` with a reason instead of `running`.

## What was wrong

A Worker on an account runs Claude Code with `CLAUDE_CONFIG_DIR` set to the account folder (`claude-accounts/<id>`), so nothing from the person's own `~/.claude` applies. A new account folder has only the files `claude auth login` writes. Measured with Claude Code 2.1.337 and an empty config folder:

1. With no `hasCompletedOnboarding: true` in `.claude.json`, Claude Code shows the theme picker ("Choose the text style that looks best with your terminal") and then the login method, even when `settings.json` has a `theme`.
2. With onboarding done, it asks to trust the folder and then shows the Bypass Permissions warning. Accepting the warning writes `skipDangerousModePermissionPrompt: true` to the folder's `settings.json`.
3. The account has no `extraKnownMarketplaces` or `enabledPlugins`, so a plugin slash command such as `/pstack:poteto-mode` in the prompt was not a command there. The bundled verified pstack 0.15.51 tree now loads session-only for Claude Code CLI Workers with `--plugin-dir` (spec 0029), so poteto-mode no longer depends on account plugin settings; other plugins still follow these settings.

The watcher of spec 0027 §2.6 knew the trust screen and the Bypass Permissions warning, but:

- it did not know the theme picker, the login screen, or a notice that waits for Enter, so the Worker stayed `running`;
- it answered at most one screen in a row. After it answered the trust screen, the Bypass Permissions warning that came straight after counted as "already answered" and was left on screen;
- a screen it did not know left the Worker `running` for good.

## Design

### Prepare the account folder before each start

Before a Worker on an account starts, Maru merges into the account folder:

| File | Key | Value when missing |
| --- | --- | --- |
| `.claude.json` | `hasCompletedOnboarding` | `true` |
| `settings.json` | `theme` | the person's default `theme`, else `"auto"` |
| `settings.json` | `skipDangerousModePermissionPrompt` | `true` (every Worker starts in `full`, spec 0003) |
| `settings.json` | `extraKnownMarketplaces.<name>` | each entry of the person's default settings |
| `settings.json` | `enabledPlugins.<name>` | each entry of the person's default settings |

The person's default settings are `settings.json` in the primary's own Claude config folder (`CLAUDE_CONFIG_DIR` of the server, else `~/.claude`). A key that is already set is never changed, so a choice made in the account stays. A file that is not a JSON object is left alone. Each write goes to a temporary file that is then renamed, with mode `0600`. The step runs before every start, so an account added before this change is fixed on its next Worker, and a failure only logs `claude-home-prepare` and the start goes on.

The same step removes Claude Code's skill sync leftovers: each `skills/synced/<skill>/.staging/<pid>/` folder whose process no longer runs, and `.staging` itself once it is empty. A folder of a process that still runs is kept (#1736).

### Answer each known screen once

`ENGINES.claude.prompts` gains:

| Screen | Match | Answer |
| --- | --- | --- |
| Theme picker | `Choose the text style` | Enter on the checked choice |
| Notice | `Press Enter to continue` | Enter |
| Login | `Select login method` or `Paste code here if prompted` | none: `needs-input`, "sign in to the account in Maru" |

An accepting answer is now remembered per screen: the watcher answers a screen unless it answered that same screen on the previous look. So the trust screen and the Bypass Permissions warning, one right after the other, are both answered. A screen that stays after its answer still goes to `needs-input`. A joined device stores which screen it answered in the same `device_workers.answered` column, as the screen's place in the list plus one (0 for none).

### A prompt that did not start

A running Claude Worker whose run started more than 60 seconds ago, whose transcript Maru has not found, and whose screen shows no spinner is `needs-input` with "Claude Code has not started the prompt. Open the terminal to see what it waits on." Claude Code writes the transcript when it takes the prompt, so a missing transcript after a minute means a screen is in the way. When the transcript shows up, the Worker is `running` again through the same path as a known screen.

## Scope

| In | Out |
| --- | --- |
| Merge `settings.json` and onboarding before a start on an account | Seeding the default `~/.claude` folder (the person's own Claude Code) |
| Theme, notice, and login screens; one answer per screen | Answering a plugin or permission question |
| `needs-input` for a prompt that did not start | Installing plugin files into the account folder |

## Test plan

- `claude-homes.test.ts`: a new folder gets onboarding, theme, bypass flag, marketplaces, and plugins; set keys and invalid files stay as they were; a second run writes nothing.
- `prompts.test.ts`: the theme picker keeps the checked theme, a notice gets Enter, the login screen is left to a person.
- `first-run.test.ts`: on a fake Claude Code in tmux, the theme picker, the trust screen, and the Bypass Permissions warning are each answered in a row; a Worker whose screen Maru does not know and whose transcript is missing after a minute is `needs-input`, and `running` again when its transcript appears.
- `account-workers.test.ts`: a Worker on an account leaves the account folder with onboarding done and the bypass flag set.
- `joined-events.test.ts`: a joined device answers two different screens in a row.

## Open questions

- With a seeded empty folder and no credentials, Claude Code 2.1.337 skipped the theme picker and the Bypass Permissions warning, fetched both copied marketplaces, and downloaded both enabled plugins into `plugins/cache` on its start, but left `installed_plugins.json` empty. Whether the plugin's slash command then runs was not checked with a signed-in account, since the change must not touch real account data. For the bundled pstack copy, an isolated Claude Code 2.1.358 session with a local stub API expanded `/pstack:poteto-mode` from `--plugin-dir` and reported 60 `pstack:*` commands and both agents; passing `--plugin-dir` while the config enabled pstack loaded only the session copy.
- Spec 0027 §2.6 says the launch records the folder as trusted in `.claude.json`. No such code exists today; the watcher answers the trust screen instead.
