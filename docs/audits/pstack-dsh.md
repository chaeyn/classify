# pstack-dsh audit for issue #2818

Audit date: 2027-01-02. Status: **passed under the amended conditions**. The shipped tree is vendored at `vendor/pstack-dsh/0.15.51-dsh.3/`, pinned in `apps/server/src/pstack/dsh.ts`, provisioned under `<dataDir>/agents/pstack-dsh/0.15.51-dsh.3/`, and installed into the Classify-owned DSH profile `$DSH_HOME/profiles/classify-acp`.

The first audit failed the old conditions (every shipped script banned from network and child-process use). The maintainer amended the conditions in issue #2818 on 2027-01-02: files byte-identical to the vendored official pstack 0.15.51 tree are accepted, the ban stays for code DSH loads by itself, two adapted scripts are hash-bound exceptions, `~/.dsh` paths must become `$DSH_HOME`, and the port and commit stay `yet-tang/pstack-dsh` at `fdcd4221bed9c1c2fa28d180baf39a88952e9e9c`.

## Subject pin

| Field | Value |
| --- | --- |
| Repository | [`yet-tang/pstack-dsh`](https://github.com/yet-tang/pstack-dsh) |
| Commit | `fdcd4221bed9c1c2fa28d180baf39a88952e9e9c` |
| Package | `pstack-dsh` `0.15.51-dsh.3`, `private: true`, license `MIT` |
| DSH constraint | `engines.dsh: ^0.4.0-rc.2` (allows pinned DSH `0.4.0-rc.2`) |
| Comparison | official pstack 0.15.51 from [`cursor/plugins`](https://github.com/cursor/plugins) at `c6a1d764ee9eb0308ee099e17c04e566c76128b9` (vendored at `vendor/pstack/0.15.51/`), and `cursor-team-kit` 1.2.0 from the same commit |
| Inventory | 64 skills: 60 pstack, 3 `cursor-team-kit` (`deslop`, `control-ui`, `control-cli`), 1 DSH-native (`create-skill`). 2 agent prompts under `docs/harness/agent-prompts/` (`comment-sicko.md`, `poteto-agent.md`). `catalog.json` matches every `SKILL.md` frontmatter (name, description, invocation flags) and lists 5 model-invocable skills: `control-cli`, `control-ui`, `create-skill`, `deslop`, `setup-pstack` |
| Original tree | 653 tracked files at `fdcd4221bed9c1c2fa28d180baf39a88952e9e9c`; tree SHA-256 `97bee574763c03bd6ddb699f3c6cc662b1e4cad7bf3f37b6b423a64af045d1a8` |
| Shipped tree | 646 files in `vendor/pstack-dsh/0.15.51-dsh.3/`; tree SHA-256 `aeefd99aba06dde930118fdecd1a7b19670376bd940363001d7f12ea8792c12a` |
| Method | fetched into a separate empty directory outside the repository and read with file, diff, and catalog consistency checks. Nothing from the upstream tree was installed, imported, or executed; the DSH experiments used the shipped tree copied into a temporary directory |

Tree digest algorithm: sort the relative file paths, then compute `sha256` of the concatenation of `path + NUL + sha256(file bytes) + LF` for every file. The original digest covers all 653 tracked files before any edit; the shipped digest covers the 646 shipped files after the exclusions and path edits below.

## Shipped tree changes from the original

### Excluded files (7)

- Development scripts not shipped: `scripts/build-catalog.mjs`, `scripts/validate.mjs`, `scripts/lib/skills.mjs`.
- Development-only files not shipped: `.github/workflows/validate.yml`, `.gitignore`, `CHANGELOG.md`, `package-lock.json`.

Nothing in the shipped tree references the excluded scripts. The port's `package.json` `scripts` block (`build:catalog`, `check:catalog`, `test`) was removed because it called those scripts; `scripts/` now contains only `dsh-sessions.mjs`.

### Path edits (20 files)

Every `~/.dsh` path became `$DSH_HOME` in `catalog.json`, `NOTICE.md`, `README.md`, `docs/guide/01-setup.md`, `docs/harness/dsh.md`, `docs/pstack-prefs.example.md`, `scripts/dsh-sessions.mjs`, `skills/arena/SKILL.md`, `skills/automate-me/SKILL.md`, `skills/create-skill/SKILL.md`, `skills/poteto-help/SKILL.md`, `skills/poteto-mode/SKILL.md`, `skills/poteto-mode/playbooks/{bug-fix,feature,hillclimb,perf-issue,refactoring}.md`, `skills/reflect/SKILL.md`, `skills/setup-pstack/SKILL.md`, and `skills/swarm/SKILL.md`. The `(default ~/.dsh/pstack-prefs.md)` clause was removed from `docs/harness/dsh.md`.

- `index.js`: removed the `node:os` import and the `os.homedir()/.dsh` fallback. The preferences path is read only when `DSH_HOME` is set; otherwise the preferences note is skipped.
- `scripts/dsh-sessions.mjs`: removed the `node:os` import and the `os.homedir()/.dsh` fallback. An unset `DSH_HOME` exits with a clear message instead of reading a user directory.
- A test scans every shipped file and fails if `~/.dsh` or a `homedir()` fallback to `.dsh` returns.

## Amended conditions

### 1. License and attribution: pass

- The port `LICENSE` is byte-identical to the official pstack 0.15.51 `LICENSE` (MIT).
- `LICENSE-cursor-team-kit` is byte-identical to `cursor-team-kit/LICENSE` at the pinned `cursor/plugins` commit (MIT).
- `skills/deslop/SKILL.md`, `skills/control-ui/SKILL.md`, and `skills/control-cli/SKILL.md` are byte-identical to `cursor-team-kit` 1.2.0.
- `NOTICE.md` keeps both licenses, names the upstream versions and authors, marks the port unofficial, and does not relicense any copied file.

### 2. Source diff against official pstack 0.15.51: pass, adaptations recorded

- 578 of the port's files are byte-identical to the official pstack 0.15.51 or `cursor-team-kit` 1.2.0 trees, including `skills/poteto-mode/worker.md`, `docs/harness/agent-prompts/comment-sicko.md` (identical to official `agents/comment-sicko.md`), and the four official executable files. A test compares those files with the vendored official tree.
- 50 files differ from upstream: `README.md`, 8 files under `docs/guide/`, and 41 files under `skills/`. `docs/harness/agent-prompts/poteto-agent.md` is rewritten as the DSH role prompt, as `NOTICE.md` states.
- Seven files under `skills/` remove only the line `In Claude Code, read [the Claude Code adapter](../../docs/harness/claude-code.md) once per session before you follow this skill. ...` and are not listed in the port's `NOTICE.md`: `architect`, `figure-it-out`, `teach`, `technical-writing`, `principle-type-system-discipline`, `create-formal-verification-skill`, and `maintain-formal-verification-skill`. No other line changes in those seven.
- `docs/guide/09-make-it-yours.md:13` still tells the agent to draft `.cursor/skills/<your-name>-mode/SKILL.md` "through Cursor's built-in `create-skill` flow", although `NOTICE.md` says the guide pages were adapted and the bundled `automate-me` skill uses `.dsh/skills/<handle>-mode/SKILL.md`.
- Every changed file was diffed against upstream. Every added line and every safety-relevant removed line was reviewed. The changes map Cursor tools, paths, model slugs, `/loop`, cloud agents, and Bugbot to DSH equivalents. No hidden behavioral or instruction change was found beyond the `NOTICE.md` mismatch above.

### 3. Code DSH loads by itself: pass

- `index.js` and `cordis.patch.yml` pass the amended ban. `index.js` imports only `node:fs`, `node:fs/promises`, `node:url`, and `node:path`; reads `catalog.json`, `skills/<name>/SKILL.md`, and `$DSH_HOME/pstack-prefs.md`; makes no network requests; runs no child process; writes nothing; has no telemetry or auto-update; registers one skill provider.
- `cordis.patch.yml` inserts one bundle row `{ id: pstack, name: pstack-dsh, config: {} }`. No hooks, commands, settings sections, MCP servers, or tools are registered.
- Files byte-identical to official pstack 0.15.51 are accepted, including `skills/poteto-mode/scripts/watch-pr/watch-pr` (runs `bun install --frozen-lockfile` on first use, then `gh`/`git`), `skills/show-me-your-work/scripts/log.sh`, `skills/statechart/scripts/statechart`, and `skills/statechart/scripts/test/java.ts` (spawns children, downloads toolchains). `watch-pr` auto-installs `bun` on its first invocation, as in upstream.
- No shipped file adds an executable or changes an executable file outside the two exceptions below; verification rejects any unexpected executable file.

### 4. Reviewed exceptions (hash-bound): pass

| Path | Shipped SHA-256 | What it does |
| --- | --- | --- |
| `scripts/dsh-sessions.mjs` | `e45b93a8ca186e7f9afc64b9e2bbb3e4a974fddacc5708315095434c6cfcbf12` | Reads DSH session transcripts under `$DSH_HOME/sessions` for `list`, `show`, and `search`. Runs local `zstd -dc` through `spawnSync` for multi-frame live files, falling back to `node:zlib`'s single-frame decoder. Reads `DSH_HOME` and `DSH_SESSION_ID`; writes nothing; no network. Exits clearly when `DSH_HOME` is unset. |
| `skills/poteto-mode/scripts/worktree-audit.sh` | `1402f697bcb1389c5cb82bd42c3c0bc50e17377309c242d889c700f1d81e191a` | Read-only worktree prune audit. Runs `git fetch origin`, `origin pr list` or `gh pr list` (network), `git`/`jq`/`du`/`mktemp`/`rm` shell tools, creates one temporary file, and calls `scripts/dsh-sessions.mjs` through `node`. |

Verification compares both files with these SHA-256 values and fails when either changes.

### 5. Excluded development scripts: pass

`scripts/build-catalog.mjs`, `scripts/validate.mjs`, and `scripts/lib/skills.mjs` are absent from the shipped tree, and no shipped file references them.

### 6. `~/.dsh` paths: pass

No shipped file points at the user's `~/.dsh`. Home-directory fallbacks were removed from `index.js` and `scripts/dsh-sessions.mjs`. A test fails if any such path or fallback remains.

`DSH_HOME` in the shell an agent gets inside a real DSH 0.4.0-rc.2 ACP session was verified with a temporary `DSH_HOME`, a local fake model server, and a synthetic credential: the `bash` tool printed `DSH_HOME=<temporary Classify DSH home>` and `DSH_SESSION_ID=<session id>`; `CLASSIFY_DSH_API_KEY` was absent from that shell's environment, and `DSH_AGENTS_HOME` was empty. The `read` tool read absolute paths under the installed bundle. Skill text that names `$DSH_HOME/...` therefore resolves in the agent's shell.

### 7. `make-bot-ui` Tailscale instruction: recorded, not blocking

`skills/make-bot-ui/SKILL.md` instructs `curl -fsSL https://tailscale.com/install.sh | sudo sh` (line 65) and `sudo tailscale up --hostname=<short-name> --accept-dns=false --ssh=false` (line 71). The same instruction exists in official pstack 0.15.51 `skills/make-bot-ui/SKILL.md` and does not block this issue.

### 8. DSH surfaces registered

- `cordis.patch.yml`: one insert row `{ id: pstack, name: pstack-dsh, config: {} }`.
- `index.js`: exports `name = "pstack"` and `inject = ["skills"]`; `apply(ctx)` calls `ctx.skills.registerProvider(() => provider)` once. The provider serves the 64 bundled skills from `skills/<name>/SKILL.md`, strips each file's frontmatter, prepends a DSH port note pointing at `<pstack>/docs/harness/dsh.md`, and appends `$DSH_HOME/pstack-prefs.md` when that user-owned file exists.
- Skill catalog: 64 skills total. 59 set `disable-model-invocation: true`; `create-skill`, `deslop`, `control-ui`, `control-cli`, and `setup-pstack` are model-invocable. All 64 are user-invocable.
- No DSH commands, hooks, settings sections, MCP servers, or tools are registered. No telemetry or auto-update. `locale/en.json` and `locale/zh.json` hold plugin metadata; `icon.png` is the plugin icon.

## Evidence from DSH 0.4.0-rc.2

Experiments used the pinned `@deepseek-ai/dsh` 0.4.0-rc.2 install, a temporary `DSH_HOME`, and a local fake model server on loopback with synthetic credentials. No paid model call, real account, stored credential, or `~/.dsh` access was used.

- **Profile initialization.** `dsh --profile classify-acp --from-default-profile acp --help` creates `$DSH_HOME/profiles/classify-acp/package.json` with `dsh.profile.bundles` = `["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"]`, plus `cordis.patch.yml`, `cordis.yml`, and `pnpm-workspace.yaml` (`nodeLinker: hoisted`).
- **DSH plugin manager requires pnpm.** `dsh plugin --profile classify-acp add <local path>` without pnpm exits 127: `Command failed with ENOENT: pnpm add ...` and `dsh: pnpm was not found; install pnpm and make it available on PATH.`
- **Offline local bundle install works with pnpm.** With pnpm 10.34.11, network blocked through a dead proxy and registry, and `--offline` (also with a fresh store), `dsh plugin --profile classify-acp add file:<local tree>` exits 0 with `downloaded 0`. It writes `dependencies["pstack-dsh"] = "file:<path>"`, appends `pstack-dsh` to `dsh.profile.bundles`, and places the package under `profiles/classify-acp/node_modules/pstack-dsh` (hard-linked files with `nodeLinker: hoisted`). The same works for a local `.tgz`.
- **DSH runtime resolution does not need pnpm.** DSH resolves profile bundles through Node resolution from `profiles/classify-acp/package.json`, first from the installation and then from `node_modules`. Writing the dependency and bundle list into `package.json` and linking `node_modules/pstack-dsh` to the verified provisioned tree, with no network and no pnpm, composes the bundle: `dsh --profile classify-acp --dump-config` prints `# == pstack-dsh` with `- id: pstack`, `name: pstack-dsh`, `config: {}`. Classify uses this direct profile state; the profile patch (`cordis.patch.yml`) and installed bundle persist across restarts and version-scoped homes.
- **ACP skill surface.** In a real DSH ACP session (`initialize`, `session/new`, `session/prompt`), the available-skills reminder lists the 5 model-invocable skills. The `skill` tool loads `setup-pstack` and refuses `poteto-mode` with `Error: skill "poteto-mode" is not available for model invocation`.
- **poteto-mode engagement.** DSH expands a user-invocable skill token in the `session/prompt` text into a `<skill_content name="...">` user message containing the port note and the skill body, with the skill base directory. `/poteto-mode` (leading line or inline), `/setup-pstack`, and `/architect` expand; `/not-a-skill` stays literal. Classify therefore prepends `/poteto-mode` as the first line of a fresh DSH Worker prompt instead of the Claude path `/pstack:poteto-mode`. An explicit first-line skill is preserved. The expansion is deterministic and happens before the model responds, which is the evidence behind `Worker.pstack.state = "active"`.
- **Disabling for `--without-pstack`.** A `--patch` overlay containing `- id: pstack` and `disabled: true` disables the inserted plugin row. In a real ACP session with that overlay, the available-skills reminder is absent and no pstack skill loads. Classify passes this overlay only when the Classify profile has the pstack bundle installed; it does not remove the shared profile state for other Workers.
- **Classify launch wiring.** The server seeds the Classify profile, writes the mode 0600 per-worker route patch and `--patch`, installs the verified bundle into the profile, prepends the entry, and reports `Worker.pstack`. `missing` removes the profile bundle reference so DSH never loads an unverified directory.

## Verdict

The port passes the amended audit conditions. It is accepted, pinned in one server module, vendored at `vendor/pstack-dsh/0.15.51-dsh.3/`, verified offline before every use, and shipped in the Classify Server pack. `Worker.pstack` reports `active` for DSH on the primary device after the evidence above: the bundle resolves in a real DSH ACP session, skills resolve, and `/poteto-mode` engages poteto-mode.

Not verified here: a real model call or real OpenGateway account (the OpenGateway wire probe stays as recorded in #2817); joined/ssh DSH pstack delivery, which waits for #2732; and model behavior after the skill loads. `docs/guide/09-make-it-yours.md` still carries the port's Cursor wording, recorded above.
