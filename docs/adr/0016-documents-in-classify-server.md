# 0016. Documents live in Maru Server, as Yjs documents in SQLite

- Status: proposed. Narrowed by [0021](0021-notes-in-an-obsidian-vault.md): notes live in a vault of Markdown files, and Documents keep shared documents and bot artifacts.
- Date: 2026-11-24

## Context

M3 replaces Notion and an Obsidian vault with documents in Maru (PRODUCT.md §9). The milestone is M3 아티팩트·지식 + 이전. PRODUCT.md §5 drew a separate "Maru data service" and left two questions open: whether it shares a process with Maru Server, and which database it uses (§12 question 3, with Postgres as the assumption). The owner decided on 2026-11-24 that the database is SQLite through `node:sqlite`, the engine Maru Server already uses (spec 0027 §2.11).

Documents need offline editing that merges after reconnect (PRODUCT.md §6), and PRODUCT.md §8 adopts the Yjs sync concept of the reference repository.

## Decision

1. **Documents are a module of Maru Server.** Same daemon, same `maru.db`, same WebSocket, same device signatures, same event log, same backup. No second process or listener.
2. **SQLite through `node:sqlite`.** No Postgres. Full-text search is FTS5 with the `trigram` tokenizer, because the default tokenizer misses Korean words with particles attached.
3. **Each document is one Yjs document with a Markdown body.** The server stores Yjs updates and a compacted state, and derives the Markdown, links, and search index from them. The desktop editor is CodeMirror 6 bound to the document.
4. **Maru Server serves the MCP endpoint** that replaces the knowledge-vault MCP server, over Streamable HTTP with bearer tokens and over stdio with `maru mcp`.
5. **New dependencies** for this work: `yjs` (server and desktop), `y-codemirror.next`, the `@codemirror/*` packages, `@lezer/markdown` (server and desktop), and `yaml` (vault front matter). All are MIT or ISC. Each lands in the issue that first uses it, with `THIRD_PARTY_NOTICES.md`.

The design is spec [0040](../specs/0040-documents-and-knowledge.md).

A later decision (2026-11-24, #802) keeps this storage and changes the name. Everything is an artifact. The kinds are file and document. A document artifact is this Yjs document. A file artifact stays media on a message (spec [0035](../specs/0035-artifacts.md)). The UI says Artifact and Document. Protocol methods are `document.*` (for example `document.create`, `document.sync`, `document.push`, `document.search`, `document.backlinks`, `document.move`, `document.trash`, and `document.revert`). Events, model types, read methods, and settings parity use the same names. The command is `maru artifact`. Collections are document collections. A migration renames the storage tables to the `document_*` names and keeps the rows. The server module is `apps/server/src/documents/`. The desktop pane module is `apps/desktop/src/renderer/artifacts/`. There is no alias. Agents that still call an old vault tool name must switch. The only list of old names is the mapping table in spec 0040 §6.3.

## Consequences

- `maru backup`, `maru restore`, and the move of the main device (spec 0038) carry documents with no new code.
- A slow document operation shares the event loop with chat. Spec 0040 bounds each operation by size and keeps at most 64 Yjs documents in memory.
- Deleted text is not kept in the Yjs history after compaction. Revisions of agent and import writes, and backups, are the recovery path.
- PRODUCT.md §5, §6, §7, and §12 question 3 are updated to say this.
