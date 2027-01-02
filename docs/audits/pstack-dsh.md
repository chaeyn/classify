# pstack-dsh audit for issue #2818

Audit date: 2027-01-02. Status: **failed**. The port was not vendored, provisioned, or wired into Classify Server.

## Subject pin

| Field | Value |
| --- | --- |
| Repository | [`yet-tang/pstack-dsh`](https://github.com/yet-tang/pstack-dsh) |
| Commit | `fdcd4221bed9c1c2fa28d180baf39a88952e9e9c` |
| Package | `pstack-dsh` `0.15.51-dsh.3`, `private: true`, license `MIT` |
| DSH constraint | `engines.dsh: ^0.4.0-rc.2` |
| Comparison | official pstack 0.15.51 from [`cursor/plugins`](https://github.com/cursor/plugins) at `c6a1d764ee9eb0308ee099e17c04e566c76128b9` (`harness/pstack/claude-code`, vendored at `vendor/pstack/0.15.51/`), and `cursor-team-kit` 1.2.0 from the same commit |
| Inventory | 64 skills: 60 pstack, 3 `cursor-team-kit` (`deslop`, `control-ui`, `control-cli`), 1 DSH-native (`create-skill`). `catalog.json` matches every `SKILL.md` frontmatter (name, description, and invocation flags) |
| Method | fetched into a separate empty directory outside the repository and read with file, diff, and catalog consistency checks. Nothing from the tree was installed, imported, or executed |

## Conditions

### 1. License and attribution: pass

- The port `LICENSE` is byte-identical to the official pstack 0.15.51 `LICENSE` (MIT).
- `LICENSE-cursor-team-kit` is byte-identical to `cursor-team-kit/LICENSE` at the pinned `cursor/plugins` commit (MIT).
- `skills/deslop/SKILL.md`, `skills/control-ui/SKILL.md`, and `skills/control-cli/SKILL.md` are byte-identical to `cursor-team-kit` 1.2.0.
- `NOTICE.md` keeps both licenses, names the upstream versions and authors, marks the port unofficial, and does not relicense any copied file.

### 2. Source diff against official pstack 0.15.51: fail (NOTICE mismatch; no hidden prompt changes found)

- `skills/poteto-mode/worker.md` and `docs/harness/agent-prompts/comment-sicko.md` are byte-identical to upstream. `docs/harness/agent-prompts/poteto-agent.md` is rewritten as the DSH role prompt, as `NOTICE.md` states.
- 41 files under `skills/` differ from upstream. 34 are named in `NOTICE.md` or fall under its `skills/poteto-mode/playbooks/*` entry. Seven are not listed: `architect`, `figure-it-out`, `teach`, `technical-writing`, `principle-type-system-discipline`, `create-formal-verification-skill`, and `maintain-formal-verification-skill`. Each of the seven removes only the line `In Claude Code, read [the Claude Code adapter](../../docs/harness/claude-code.md) once per session before you follow this skill. ...`; no other line changes. The change is mechanical, but it is an adaptation not recorded in `NOTICE.md`.
- `docs/guide/09-make-it-yours.md:13` still tells the agent to draft `.cursor/skills/<your-name>-mode/SKILL.md` "through Cursor's built-in `create-skill` flow", although `NOTICE.md` says the guide pages were adapted and the bundled `automate-me` skill uses `.dsh/skills/<handle>-mode/SKILL.md`.
- Every changed file was diffed against upstream. Every added line and every safety-relevant removed line was reviewed. The remaining changes map Cursor tools, paths, model slugs, `/loop`, cloud agents, and Bugbot to DSH equivalents. No hidden behavioral or instruction change was found beyond the `NOTICE.md` mismatch above.
- Prompt-level findings relevant to this issue:
  - `skills/setup-pstack/SKILL.md:8,16,40` writes `~/.dsh/pstack-models.md` instead of `$DSH_HOME/pstack-models.md`. When Classify sets a version-scoped `DSH_HOME`, that target is the person's `~/.dsh`.
  - `skills/make-bot-ui/SKILL.md:65,71` instructs `curl -fsSL https://tailscale.com/install.sh | sudo sh` and `sudo tailscale up ...`. This comes from upstream and remains a network and privileged instruction in a shipped skill.

### 3. Executable files in the shipped tree: fail

`package.json` `files` ships `index.js`, `catalog.json`, `cordis.patch.yml`, `icon.png`, `locale/*.json`, `docs`, `skills`, `README.md`, `LICENSE`, `NOTICE.md`, `scripts`, and `LICENSE-cursor-team-kit`.

- `index.js` (plugin entry) and `cordis.patch.yml` pass. `index.js` imports only `node:fs`, `node:fs/promises`, `node:url`, `node:path`, and `node:os`; reads `catalog.json`, `skills/<name>/SKILL.md`, and `$DSH_HOME/pstack-prefs.md`; makes no network requests; runs no child process; writes nothing; has no telemetry or auto-update. `cordis.patch.yml` inserts one bundle row.
- `scripts/dsh-sessions.mjs` (port-added, executable, shipped) fails the no `child_process`/shell execution condition: it imports `spawnSync` from `node:child_process` (line 24) and runs `spawnSync('zstd', ['-dc', file], ...)` (line 107). It reads `DSH_HOME` (line 72) and `DSH_SESSION_ID` (lines 147, 203, 208, 222), reads session files under `$DSH_HOME/sessions`, and writes nothing. The DSH adapter and several skills tell the agent to run it.
- `scripts/validate.mjs` (shipped through `scripts`) fails the no `child_process`/shell execution condition: it imports `spawnSync` (line 4) and runs `spawnSync(process.execPath, ['--check', file])` (line 153).
- `skills/poteto-mode/scripts/watch-pr/watch-pr` (executable, unchanged upstream) runs `bun install --frozen-lockfile` on first use through `bootstrap.ts:35-43` (network request plus child process), then spawns `gh` and `git` in `watch-pr/github.ts:34,444,460,464,477,493,525` (network requests plus child processes).
- `skills/poteto-mode/scripts/worktree-audit.sh` (executable, adapted) runs `git fetch origin ...` (line 51) and `origin pr list`/`gh pr list` (lines 69-72), which are network requests. It spawns `node` for `scripts/dsh-sessions.mjs` (lines 120-122) and runs shell tools `git`, `jq`, `du`, `mktemp`, and `rm`; `mktemp` (line 67) creates a temporary file outside the workspace.
- `skills/statechart/scripts/statechart` (executable, unchanged upstream) execs `statechart.ts`, which spawns child processes (`statechart.ts:176,185`; `run.ts:82,165`; `kill.ts:6`). Its toolchain installs `tla2tools.jar` and Lean releases from GitHub (`run.ts:68`, `lean/toolchain.ts:70`). It reads non-DSH environment variables `TLA2TOOLS`, `JAVA`, `MISE_*`, `STATECHART_*`, and `STATECHART_JAVA` (`run.ts:187-190`, `statechart.ts:108`, `test/java.ts:17-23`).
- `skills/statechart/scripts/test/java.ts` (executable, unchanged upstream) imports `child_process` (line 2), runs `spawnSync(java, ...)` (line 23), and reads `STATECHART_*` environment variables.
- `skills/show-me-your-work/scripts/log.sh` (executable, unchanged upstream) writes to the path passed as its first argument and runs shell tools. It makes no network requests and starts no child process.
- Other shipped non-executable scripts also use `child_process`: `skills/statechart/scripts/lean/run.ts`, `skills/statechart/scripts/statechart.ts`, `skills/statechart/scripts/run.ts`, `skills/statechart/scripts/kill.ts`, `skills/statechart/scripts/test/*.ts`, and `skills/poteto-mode/scripts/watch-pr/*.test.ts`.

### 4. DSH surfaces registered

- `cordis.patch.yml` inserts `{ id: pstack, name: pstack-dsh, config: {} }`.
- `index.js` exports `name = "pstack"` and `inject = ["skills"]`. `apply(ctx)` calls `ctx.skills.registerProvider(() => provider)` (`index.js:95-102`). The provider serves the 64 bundled skills from `skills/<name>/SKILL.md`, removes each file's frontmatter, prepends a DSH port note, and appends the contents of `$DSH_HOME/pstack-prefs.md` when that user-owned file exists.
- Skill catalog: 64 skills total. 59 set `disable-model-invocation: true`. `create-skill`, `deslop`, `control-ui`, `control-cli`, and `setup-pstack` are model-invocable.
- The plugin registers no DSH commands, hooks, settings sections, MCP servers, or tools. It has no telemetry and no auto-update. `watch-pr` does auto-run `bun install` on its first invocation (see above).

## Verdict

The port fails the issue's audit conditions. Shipped executable files use `child_process`/shell execution and make network requests, including port-added `scripts/dsh-sessions.mjs`, adapted `worktree-audit.sh`, and unchanged upstream helpers. `NOTICE.md` and `docs/guide/09-make-it-yours.md` also disagree with the tree. Per issue #2818 and the operator instruction, the work stops here: nothing is vendored, provisioned, or launched, and no other port was adopted.

## Open items

- Remove or bound the executable content that violates the conditions, or get the maintainer to amend the conditions, then re-audit.
- Fix `NOTICE.md` to list the seven one-line adaptations, and update `docs/guide/09-make-it-yours.md`.
- Resolve the `~/.dsh` target in `setup-pstack` and the Tailscale `curl | sudo sh` instruction in `make-bot-ui`.
- Steps 2-4 of the issue (offline provisioning evidence, implementation, tests, and docs) were not started.
