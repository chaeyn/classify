# 0021. Notes live in an Obsidian-compatible vault of Markdown files

- Status: accepted
- Date: 2026-11-30
- Changes: [0016](0016-documents-in-classify-server.md) (the scope of Maru Documents)

## Context

ADR 0016 put every note in Maru Server's database as a Yjs document, and spec 0040 planned `maru import obsidian` as a one-way copy of a vault into that store. A note a bot writes there does not show up in Obsidian, and a person who keeps a vault has two stores to keep in step. Issue #1119 asks for notes that live in plain Markdown files, so the same folder opened in Obsidian shows everything the bots wrote. Obsidian is not open source, so Maru cannot bundle it. Maru reads and writes the folder itself.

## Decision

1. **The vault folder is the source of notes.** One vault per Maru Server. On the first start the server creates a default vault, `Maru Vault` in the home folder of the account that runs the server, with a README note. The person can switch to an existing vault with `vault.use` (`maru vault use <folder>`).
2. **Maru keeps only an index.** The index (words, `[[links]]` and backlinks, tags, front matter, `- [ ]` tasks) is held in memory, built from the files on start, and updated by a file watcher. `.obsidian/`, `.trash/`, `.git/`, and other dot folders are skipped. Nothing about a note is stored in `maru.db`.
3. **The notes tools move to the vault.** `search_documents`, `read_document`, `list_documents`, `write_document`, `edit_document`, and `add_to_inbox` keep their names and arguments where they still fit. Two tools are added, `move_document` and `delete_document`, because approval in Maru is decided per tool (spec 0028 §6).
4. **A write is refused when the file changed since the bot read it.** Every read returns a `version` (a hash of the file bytes). Replacing an existing note needs that version, and a stale version is refused with "read it again". No silent overwrite when Obsidian and a bot edit at once.
5. **Every change is a git commit.** The author is the bot's name. If the vault is not a git repository, Maru initialises one. For the default vault it does this without asking. For an existing vault `vault.use` refuses until the person confirms with `initGit`.
6. **Create and edit need no approval. Move and delete ask.** `move_document` and `delete_document` are marked `irreversible`, and `decide` asks before a bot calls either on the notes connector (AGENTS.md: deleting goes through approval). Other connectors keep the Full access rule from #750. A delete moves the file into the vault's `.trash/` folder, as Obsidian does.
7. **Bot memory lives in the vault** under `Maru/<bot name>/`. The bot folder keeps `memory` as a link to that folder, so every engine keeps writing `memory/facts.md` where it did. The old folder is kept as `memory.backup`.
8. **Maru Documents is narrowed** to shared and collaborative documents and bot artifacts (the Yjs store, spec 0040). `maru import obsidian` stays only to copy a vault into Documents on purpose.
9. **Sync between machines is the person's choice** (git, Obsidian Sync, iCloud). Maru adds no sync of its own.

The design is spec [0052](../specs/0052-notes-vault.md).

## Consequences

- Opening the vault folder in Obsidian shows every note and every bot's memory, with working links.
- Notes are not in `maru backup` and do not move with the main device (spec 0038). The vault's git history and the person's own sync are the recovery path. Bot memory is the exception: a backup keeps each bot's `memory` link and carries the folder it points to ([ADR 0038](0038-backup-archive-keeps-links-and-long-paths.md)).
- The MCP endpoint (`/mcp` and `maru mcp`) now serves the vault, not Documents. An agent that read Documents through it reads the vault instead.
- `git` on the server's machine is used when it is there. Without it the vault still works and changes are not committed. `vault.status` says so.
- The index is rebuilt on every start. A large vault costs one read of every Markdown file at start.
- A rename does not rewrite links to the old name yet. Links by note name keep working after a move between folders.
