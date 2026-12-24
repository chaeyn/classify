# 0052. Notes in an Obsidian-compatible vault

- Status: accepted
- Issue: [#1119](https://github.com/chaeyn/maru/issues/1119); links on move, daily notes, and templates: [#1168](https://github.com/chaeyn/maru/issues/1168)
- Related: ADR [0021](../adr/0021-notes-in-an-obsidian-vault.md); spec [0040](0040-documents-and-knowledge.md) (Maru Documents, the MCP endpoint in §6); spec [0028](0028-connectors.md) (connectors, effects); spec [0004](0004-memory-and-profile.md) (bot memory)

## Goal

Notes live in a vault of plain Markdown files that Obsidian can open, and every bot uses it with no setup. A note a bot writes shows up in Obsidian with working links, and every change a bot makes is a git commit that can be reverted.

## User stories

- A person installs Maru and asks a bot to write down a plan. The bot writes `Plan.md` into `Maru Vault` in the home folder. Opening that folder in Obsidian shows the note.
- A person who already keeps a vault runs `maru vault use <folder>`. Maru asks before it turns the folder into a git repository, then every bot reads and writes that vault, within the folder rules of [spec 0074 §3](0074-second-brain.md#3-folder-rules).
- A person edits a note in Obsidian while a bot edits the same note. The bot's write is refused, the bot reads the note again, and the person's edit is kept.
- A bot wants to delete or rename a note. The person approves it first. A deleted note goes to the vault's `.trash/` folder.
- A person opens `Maru/<bot name>/facts.md` in Obsidian and sees what the bot remembers.

## Scope

In this change (first PR):

- The vault location: a default vault on first start, `vault.status`, and `vault.use` to pick an existing folder.
- The index and the file watcher.
- The notes tools on the vault, the stale-write refusal, and the two new tools for move and delete with approval.
- A git commit per change, with the bot's name as the author.
- Bot memory moved into `Maru/<bot name>/`, with a backup.

Second PR: the bundled `obsidianmd/obsidian-skills` (§7) and the desktop Notes panel on the vault (tree, preview and edit, backlinks), with Settings → Notes → **Use an existing vault**.

Third PR (#1168): moving a note updates the links to it (§3.1), and the daily note and templates follow the vault's Obsidian settings (§3.2), so a bot needs neither the Obsidian app nor `obsidian-cli` for them.

Not in scope: sync between machines, bundling Obsidian, more than one vault per server.

## Design

### 1. Where the vault is

The setting `vault.path` in the `settings` table holds the absolute path of the vault folder.

- When the setting is missing, the vault is `<home>/Maru Vault`, where `<home>` is the home folder of the account that runs the server. `MARU_VAULT` overrides that default. Under the test guard (`MARU_VAULT_GUARD=1`, set by the server's Vitest config) a server started without a home folder puts the default vault inside its data directory, so a test never touches a real vault.
- On every start the server opens the vault. A vault set with `vault.use` whose folder is missing (renamed, or on a disk that is not attached) is not created again: the vault stays closed and `vault.status` says the folder is missing until it is back or another folder is chosen. If the default folder does not exist it is created with:
  - `README.md`, a short note on what the vault is and that Obsidian can open it.
  - `.gitignore` with `.trash/` and `.obsidian/workspace*.json`.
  - A git repository with one commit, when `git` is on the server's `PATH`.
- `vault.use { path, initGit? }` switches the vault. The folder must exist and be a folder. If it is not inside a git repository and `initGit` is not `true`, the call is refused with `conflict` and the message asks to confirm. With `initGit: true` Maru runs `git init` and commits the vault as it is. Bot memory follows the switch (§6).
- `vault.status` returns `{ path, git, notes, lastRun? }`: the folder, whether changes are committed, how many notes the index holds, and the last tidy or lint run once one has ended (spec 0074 §5.6).
- When the vault is in a git repository, Maru adds `.trash/` to that repository's `info/exclude`, so trashed notes are never committed.

`maru vault` prints the status with the last tidy run (spec 0074 §5.6), and `maru vault use <folder> [--init-git] [--bring]` switches. `--bring` is spec 0074 §1 (`vault.use` takes `bring?`).

### 2. Files and the index

A note is a file whose name ends in `.md`, under the vault folder, not inside a skipped folder. Skipped: `.obsidian/`, `.trash/`, `.git/`, every other folder whose name starts with `.`, and `node_modules/`. A symbolic link that leads out of the vault is skipped.

The note's id is its path relative to the vault, with `/` separators, for example `Projects/Plan.md`. A tool accepts the path with or without `.md`.

The index holds, for each note:

| Field | From |
| --- | --- |
| `path` | the file |
| `title` | the file name without `.md` |
| `version` | the first 16 hex digits of the sha256 of the file bytes |
| `updated` | the file's modified time |
| `props` | the YAML front matter, `{}` when there is none or it does not parse |
| `tags` | front matter `tags` and inline `#tag` words outside code |
| `links` | `[[target]]`, `[[target\|label]]`, `[[target#heading]]`, `![[embed]]`, and `[text](relative.md)` |
| `tasks` | lines `- [ ] text` and `- [x] text`, with the line number |
| `aliases` | front matter `aliases` |

A link resolves the way Obsidian resolves it: a target with a `/` matches a note path, otherwise it matches a note's file name or an alias, case-insensitively. When two notes share a name the one with the shortest path wins. Backlinks are the notes whose links resolve to a note.

The index is built from the files when the vault opens. A recursive file watcher re-reads a changed file after a short delay and drops a removed one, so an edit in Obsidian is searchable within a second.

Search ranks notes with BM25 over the `vault_fts` table in the server database (spec 0074 §4.1, §4.2, [ADR 0039](../adr/0039-vault-search-index-in-the-database.md)). Title, aliases, and tags weigh more than the body, and a note needs at least half of the query's terms. A `#tag` word matches only notes with that tag or a child tag. Each result has a snippet of the body around the first hit.

A `read_document` by a bot adds 1 to `uses` and sets `last_used` in `vault_notes`; a read by the person (no bot id), a search hit, and a list do not count, and neither does a read of a note the bot cannot see. Search multiplies the score by `1 + 0.1 × ln(1 + uses)`. The first time a vault is opened, the server writes an empty `Home.md` and `Index.md` that do not exist yet, in one commit by `Maru`, and never again for that vault, so a file the person deletes stays deleted. A bot with the notes connector gets a Vault section with the first 2 000 characters of `Home.md` and the read rules of [spec 0074 §4.3](0074-second-brain.md#43-home-and-the-read-rules); both are taken once per session with the Facts snapshot, so editing `Home.md` shows from the next session.

### 3. The tools

The endpoint `/mcp` and `maru mcp` serve the vault (spec 0040 §6.1 and §6.2 are unchanged: bearer tokens over HTTP, the Unix socket for `maru mcp`). The plugin keeps its id `documents`, so existing connections keep working. Its title becomes **Notes**.

| Tool | Arguments | Does | Effect |
| --- | --- | --- | --- |
| `search_documents` | `query`, `limit?` (at most 20), `folder?` | Searches the index (§2). Returns path, title, snippet, and updated | read |
| `read_document` | `path` or `id` | Returns path, title, `version`, props, body, tags, tasks, links (each with the note it resolves to, or `null`), and backlinks | read |
| `list_documents` | `path?`, `tag?`, `tasks?`, `limit?`, `cursor?` | Lists the notes and folders in a folder, or the notes with a tag, or the open (`tasks: "open"`), done, or all tasks in the vault | read |
| `write_document` | `path` or `id`, or `title` with `parent?`; `body?`, `props?`, `version?`, `template?` | Creates a note, or replaces the body and merges props of an existing one. Replacing needs the `version` from a read. A new note can start from a template (§3.2) | write |
| `edit_document` | `path` or `id`, `old_text`, `new_text`, `version?` | Replaces one exact occurrence. Refused when the text occurs zero times or more than once, or when `version` is given and stale | write |
| `add_to_inbox` | `text`, `title?` | Appends a dated entry to `Inbox.md` at the root, created on first use | write |
| `daily_note` | `date?` (`YYYY-MM-DD`, default today), `text?` | Returns the daily note for that day. With `text`, appends it as a new line. A missing note is created from the daily note template (§3.2). A read-only token can read an existing daily note | write |
| `move_document` | `path` or `id`, `to` | Moves or renames a note and updates the links to it (§3.1). Refused when `to` exists | irreversible |
| `delete_document` | `path` or `id`, `version?` | Moves the note into `.trash/`, keeping its folders | irreversible |

Write rules:

- A path that would leave the vault, enter a skipped folder, or does not end in `.md` after the suffix is added is refused.
- `write_document` on an existing note without `version` is refused: "read the note first". With a `version` that does not match the file, it is refused: "the note changed since you read it; read it again". The check is made right before the write, and the write goes to a temporary file that is renamed over the note, so a reader never sees half a note.
- `props` are written as YAML front matter. Keys given are set, other keys are kept.
- A write needs the server not to be moving to another device (spec 0038), as before.
- The result of every write is the note as `read_document` returns it, with the new `version`.

An add_to_inbox entry starts with a heading of the UTC date (`## YYYY-MM-DD`), then the title as a second heading when one was given, then the text, as before.

#### 3.1 Links on move

`move_document` updates links the way Obsidian does with **Automatically update internal links** on.

- Every note in the vault is scanned for `[[target]]` and `![[target]]` links, with `#heading`, `#^block`, and `|alias` parts, and for Markdown links `[text](path.md)` and `[text](<path.md>)` with an optional `#fragment` and title. Links in fenced code and inline code are skipped. Links in front matter are included.
- For each link, the note it resolves to before the move (§2) is compared with the note it would resolve to after. A link that still reaches the same note is left as written, so `[[Plan]]` stays when `Plan.md` only changes folder. A link with a `/` counts as still reaching it only through an exact path. The moved note's own links are checked from its new folder.
- A link that breaks gets a new target. Only the target text changes: the `!`, the heading, block, alias, label, title, and the wiki or Markdown form of each link are kept. The target follows `newLinkFormat` in `.obsidian/app.json` (default `shortest`): `shortest` writes the file name when no other note has it and the vault path otherwise, `absolute` writes the vault path, and `relative` writes the path from the linking note's folder. Wiki links drop `.md`. Markdown links keep `.md` and write a space as `%20`, except inside `<…>`. When the preferred form would not resolve to the note, the vault path is written. `useMarkdownLinks` does not apply, because a move never changes a link's form.
- A link by bare name that two or more notes share (file names or aliases), one of them the moved note, is ambiguous. It is left as is and returned in `ambiguousLinks` with the note that holds it.
- Before planning, the index re-reads every file whose modified time changed, so an edit made in Obsidian just before the move is not lost.
- The result is the moved note as `read_document` returns it, plus `updatedLinks` (each changed note's new path and how many links changed) and `ambiguousLinks`.

#### 3.2 Daily notes and templates

Settings come from the vault's `.obsidian` folder each time a tool runs. A missing or unreadable file, or a missing key, falls back to Obsidian's default.

| File | Key | Default |
| --- | --- | --- |
| `daily-notes.json` | `folder` | the vault root |
| `daily-notes.json` | `format` | `YYYY-MM-DD` |
| `daily-notes.json` | `template` | none |
| `templates.json` | `folder` | the vault root |
| `templates.json` | `dateFormat` | `YYYY-MM-DD` |
| `templates.json` | `timeFormat` | `HH:mm` |

- The daily note's path is `<folder>/<date in format>.md`. A format with `/` makes subfolders, as in Obsidian. A missing daily note is created from its template, or empty when the template is not set or not found. Appending adds the text as a new line at the end of the note. The commit message is `daily <path>`.
- `write_document` with `template` looks for the template in the templates folder first, then at that path from the vault root. A template that is not found is refused with `not_found`. A template on a note that exists is refused. The filled template is the note's text. `props` are merged into the template's front matter, and `body` is added on a new line after the template's body.
- Variables, as the core Templates plugin fills them: `{{title}}` is the new note's file name without `.md`, `{{date}}` and `{{time}}` use the templates `dateFormat` and `timeFormat`, and `{{date:FORMAT}}` or `{{time:FORMAT}}` use the given format. In a daily note template, `{{date}}` uses the daily note format and the date is the daily note's day.
- Dates use the server's local time and these Moment.js tokens: `YYYY YY Q MMMM MMM MM M DDDD DDD DD Do D dddd ddd dd d E GGGG WW W HH H hh h mm m ss s A a X x`, with English names, and `[text]` for literal text. Other letters are written as they are.

### 4. Approval

The plugin's `classify.json` marks the read tools `read`, the write tools `write`, and `move_document` and `delete_document` `irreversible`. The server treats those two as `irreversible` for the notes connector even when an older copy of the plugin has no rule for them. `decide` asks before a bot calls `move_document` or `delete_document` on the notes connector. The approval for a move also says how many other notes will have their links changed ("Updates links in 3 notes."), from the same plan the move uses. Every other run stays Full access as in #750: create and edit run with no approval. Folder rules in `.maru/vault.json` can hide a folder from other bots or let only one bot write it ([spec 0074 §3](0074-second-brain.md#3-folder-rules)). An agent outside Maru that holds a write token is the person's own agent and is not asked.

### 5. Git

Each change through a tool is one commit that touches only the files of that change (`git add` and `git commit` limited to those paths), so the person's own uncommitted edits elsewhere in the vault are not swept in.

- The author is `<bot name> <bot@classify.invalid>`, the committer `Classify <classify@classify.invalid>`. A call through a bearer token uses the token's name. A call through `maru mcp` with no bot uses `Classify`.
- The message is `<verb> <path>`, for example `write Projects/Plan.md` or `move A.md to B/A.md`. A move that changes links in other notes commits the move and every changed note together, with the message `move A.md to B/A.md and update links in 2 notes`, so one revert undoes all of it.
- Commits run one at a time per vault.
- A change the watcher sees under `Maru/<bot name>/` is committed with that bot as the author, so memory a bot writes with its own file tools is committed too. Other changes the watcher sees are the person's and are not committed by Maru.
- When `git` is missing or a commit fails, the change stays on disk and the failure is logged. The tool still succeeds.

How the bot reaches the vault: a bot's `connector_call` passes the bot's name (`maru/author`) and id (`maru/bot`) in the MCP request `_meta`. `maru mcp` forwards both to the daemon in `vault.call`. The folder rules of spec 0074 §3 use the id.

### 6. Bot memory

Bot memory moves from `bots/<id>/memory/` in the data directory into `Maru/<bot name>/` in the vault.

- On every start, and when a bot is created, each bot whose `memory` is a real folder is moved: its files are copied into `Maru/<bot name>/`, the old folder is renamed `memory.backup` (`memory.backup-2` and on if that exists), and `memory` becomes a symbolic link to the vault folder. A file the bot's folder holds replaces the vault's copy, because it is what the bot last used; the vault's copy stays in git history. The copy is committed with the bot as the author.
- Each memory folder holds `.maru-bot` with the bot's id. A folder belongs to the bot named in it, so a bot that was renamed keeps its folder, and a new bot that takes an old name, or a folder the person made, gets its own folder.
- A bot whose `memory` is already a link that points into the current vault is left alone, so the step can run any number of times.
- When the vault changes (§1), each link is pointed at the bot's folder in the new vault, and the files the bot used are copied there first.
- The folder name is the bot's name with `/`, `\`, `:`, and control characters replaced by `-`. When the name is taken by another bot's folder or a folder without `.maru-bot`, the bot id in parentheses is added after the name.
- The turn prompt keeps reading `memory/facts.md` through the link. Deleting a bot removes the link and keeps its memory in the vault.
- `maru backup` stores the `memory` link as a link and also carries the folder it points to, so a backup and the move of the main device (spec 0038) keep each bot's memory. A restore keeps the link when its target exists on that machine. Otherwise the carried files become a plain `memory` folder, and the next start moves them into that machine's vault again (ADR 0038).

### 7. Obsidian skills

Every bot gets the skills from [`obsidianmd/obsidian-skills`](https://github.com/obsidianmd/obsidian-skills) (MIT), pinned to 1.2.3 (`a53f5910`): `obsidian-markdown`, `obsidian-bases`, `json-canvas`, `defuddle`, and `knap`. They are copied unmodified into `skills/` with the upstream `LICENSE`, and Maru Server links them into every data directory like its own skills. `obsidian-cli` ships too, and is listed to a bot only when the server runs on a Mac. Whether the Obsidian app runs is not checked while listing, so the skill list never changes with the app and the prompt cache stays valid. When a bot reads the skill, the server checks without blocking and adds a note to the result if the app is closed. Markdownlint skips these folders so they stay byte-for-byte upstream.

### 8. Protocol

| Method | Params | Result |
| --- | --- | --- |
| `vault.status` | none | `{ path, git, notes, lastRun? }` |
| `vault.use` | `{ path, key }`, `initGit?`, `bring?` | `{ path, git, notes }` |
| `vault.call` | `{ tool, arguments }`, `author?` | `{ result }` |

`vault.call` runs one notes tool in the daemon. `maru mcp` uses it, and passes the bot's name from the MCP request as `author`. A bot's turn token cannot call `vault.*`; a bot reaches the vault through `connector_call`, where move and delete ask first (§4).

## Security and approvals

- Every path is resolved against the vault folder and refused when its real path is outside it.
- Move and delete ask (§4). Every change is a commit that can be reverted.
- Private and owned folders (spec 0074 §3) are checked in the tool layer for every path a bot passes or gets back.
- Writes through a bearer token are audited as before (`mcp.write`), with the note's path.
- The vault is outside the data directory, so `maru backup` does not copy it, except each bot's memory folder (§6). ADR 0021 records that.

## Test plan

All tests use synthetic vaults in temporary folders.

- First start creates the default vault with the README, `.gitignore`, and a git repository.
- `vault.use` on a folder that is not a repository is refused without `initGit` and works with it.
- A file edited on disk shows up in search after the watcher runs. A removed file leaves the index.
- A write with a stale `version` is refused and the file on disk is unchanged.
- `move_document` and `delete_document` ask before running. Create and edit do not.
- Each write is a commit whose author is the bot.
- Memory migration keeps every file's content, leaves `memory.backup`, and can run twice.
- Links, backlinks, tags, and tasks are found, including a link with a label, `[[name#heading]]`, and aliases.
- A rename rewrites wikilinks, embeds, heading, block, and alias links, and Markdown links, skips code, and is one commit with every changed note.
- A move to another folder keeps a name link that still resolves, rewrites path links and the moved note's own relative links, and follows `newLinkFormat` `absolute` and `relative`. A shared name gets the full path. An ambiguous name is left alone and reported.
- The move approval says how many notes will change.
- The daily note path and template follow `daily-notes.json`, and the defaults when it is missing. A template from `templates.json` fills `{{title}}`, `{{date}}`, `{{time}}`, and `{{date:FORMAT}}`.

## Open questions

None.
