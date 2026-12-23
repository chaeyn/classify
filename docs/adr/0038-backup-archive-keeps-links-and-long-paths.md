# 0038. The backup archive keeps links and long paths

- Status: accepted
- Date: 2026-12-12
- Issue: #1736
- Related: [ADR 0021](0021-notes-in-an-obsidian-vault.md), spec [0052](../specs/0052-notes-vault.md) §6, spec [0038](../specs/0038-main-device.md), spec [0027](../specs/0027-classify-server.md) §3.2

## Context

`maru backup` and the move of the main device write one tar archive. The writer knew only plain ustar files and folders. A path over the ustar limits (100-byte name, 155-byte prefix) stopped the whole archive, and a real data folder had thousands of them, most under Claude Code's skill sync scratch folders. Links were dropped, except each bot's `memory` link, which was followed and written as a plain folder. After a move, the bot wrote to that folder while Obsidian showed the vault folder.

## Decision

- A path that does not fit ustar gets a PAX extended header (`path`, and `linkpath` for a long link target) before its entry. The reader also takes PAX and GNU long-name entries, so archives from `tar` and older Maru builds restore as before.
- A link is stored as a link with its target as read. Restore creates links after every file and folder, and refuses one whose parent folder resolves outside the stage, so an entry can never write through a link.
- A bot's `memory` link is stored as a link, and the folder it points to is also stored under `bot-memory/<bot id>/`. Restore keeps the link when its target is a folder on that machine. Otherwise the carried copy becomes `bots/<id>/memory`, and the next start moves it into that machine's vault (spec 0052 §6). `bot-memory/` never stays in the data folder.
- `runs/tmp-*` and every `.staging` folder are left out on backup and on restore.

## Consequences

- A build before this one cannot restore an archive with PAX or link entries. Both ends of a move run the same version, so this only matters for restoring a new backup with an old build.
- When the link target exists on the target machine, the carried copy is dropped, and the vault's copy wins. The vault's own sync is the recovery path for it, as for every other note.
