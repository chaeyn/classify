# 0040. Documents and knowledge

- Status: draft (design for review). Narrowed by ADR [0021](../adr/0021-notes-in-an-obsidian-vault.md): notes live in an Obsidian-compatible vault (spec [0052](0052-notes-vault.md)), and Documents keep shared and collaborative documents and bot artifacts. §6 and §7.4 are changed below.
- Milestone: M3 아티팩트·지식 + 이전
- Issue: [#802](https://github.com/chaeyn/maru/issues/802)
- Related: [PRODUCT.md](../PRODUCT.md) §3, §4, §5, §6, §8, §9 (M3 row), §12 questions 2 and 3; spec [0035](0035-artifacts.md) (file artifacts, the card, the list); spec [0027](0027-classify-server.md) (§2.1 process, §2.4 protocol, §2.8 media, §2.11 storage decision, §3.1 layout, §3.2 tables and backup); spec [0028](0028-connectors.md) (connectors, plugins, connector output is data); spec [0038](0038-main-device.md) (the move); spec [0013](0013-m2-workspace-shell.md) (panes and tab groups); spec [0023](0023-optimistic-mutations.md) (client-made ids and keys); ADR [0016](../adr/0016-documents-in-classify-server.md); the task list in [0040-documents-and-knowledge-plan.md](0040-documents-and-knowledge-plan.md)

## Goal

Maru replaces Notion and the Obsidian vault that a separate MCP server serves today. The person writes Markdown documents in the artifact pane, the same pane that opens a file a bot sent (spec 0035). A document is an artifact. The person links documents, searches them, and keeps database-style collections. Documents keep working offline and merge after reconnect. Outside agents (Claude Code and others) search, read, and write the same documents through an MCP endpoint, so the old knowledge-vault server can be turned off. Everything in Notion and in the vault moves once, as document artifacts, with a report that proves nothing is missing, and then both connections are removed.

This spec is the design for that store. ADR 0016 records the storage decision: each document is a Yjs document in Maru Server. Issue #802 names the object an artifact and the Markdown kind a document.

The M3 done criteria (PRODUCT.md §9) are the acceptance test of this spec:

1. Home server storage, Yjs sync, and an offline cache.
2. Markdown editing, links, search, and database-style collections.
3. Existing agents read and write through the MCP endpoint.
4. A full migration of the Notion workspaces and the knowledge vault, with a report that checks for missing items.
5. The Notion and knowledge-vault connections are removed.

## Decisions

| # | Question | Decision |
| --- | --- | --- |
| 1 | Where does the data service run? | Inside Maru Server: the same daemon, the same `maru.db`, the same WebSocket. No second process |
| 2 | Database engine | SQLite through `node:sqlite`, as for the rest of Maru Server (owner decision, PRODUCT.md §12 question 3) |
| 3 | What is the body of a document? | Markdown text, held in a Yjs document. Not blocks |
| 4 | What is a collection? | A document whose children are its rows. Its schema and views live in its own Yjs document |
| 5 | Link form | `[Title](maru://document/<id>)`. `[[Title]]` is accepted from people, agents, and imports, and the server turns it into the id form when the title resolves |
| 6 | Search | FTS5 with the `trigram` tokenizer, plus a scan for query words shorter than three characters |
| 7 | Sync | Yjs updates over the existing WebSocket, base64url in JSON frames. Live updates only to connections that opened the document |
| 8 | Desktop offline cache | Files in the main process: one state file and one pending-update log per document |
| 9 | Backed-up state | A daily scheduled `maru backup` into a folder on another disk. A document is backed up when the last backup holds its last change |
| 10 | MCP endpoint | Served by Maru Server: Streamable HTTP at `/mcp` with a bearer token per agent, and `maru mcp` over stdio on the main device. Tools use the document names in §6.3. An agent that still calls an old vault tool name from the mapping table must switch. There is no alias |
| 11 | Bots and documents | A built-in `documents` plugin whose connector is `maru mcp`. The loop gains no tool. The plugin id is `documents` |
| 12 | Notion import | The Notion API, with the workspace's Markdown export used only as the inventory to check against |
| 13 | Obsidian import | Read the vault folder directly on the main device |
| 14 | Duplicates | Identical documents are imported once and both sources point to the one document. Documents that only share a title are both kept and listed |
| 15 | Removing the old connections | Proposal for owner confirmation: 14 days read-only, a final re-import, then remove (Migration, Removing the two connections) |
| 16 | What is an artifact? | One object with two kinds (spec 0035). A file artifact is media on a message. A document artifact is a Markdown document in this store. One pane and one list show both |
| 17 | What does the UI call it? | **Artifact** for the object and the list. **Document** for the Markdown kind. **Collection** when the stored kind is `collection`. **Page** for an HTML file artifact |
| 18 | A bot sends Markdown | Spec 0035. One document per conversation and NFC file name. A later send revises it. A person's Markdown attachment stays a file artifact |
| 19 | Where does a document open? | The artifact pane. `doc:<id>` is a document, `list` is the artifact list, and `file:<maru-artifact URL>` is a file artifact. Layout version 4 |
| 20 | Korean names and titles | File names and document titles are NFC before they are stored, compared, or shown (#798) |

## User stories

- I write a document on my Mac on a train with no network. The header says "Saved on this Mac". When I reconnect it says "Saved on server", and the next morning "Backed up".
- I type `[[` and the title of another document, and the link still works after I rename that document.
- I open a document and see which documents link to it.
- I search for a two-syllable Korean word and find the document that has it in the middle of a sentence.
- I keep my reading list as a collection with a status, a rating, and a relation to authors, and look at it as a table or as a board by status.
- Claude Code on my laptop searches my documents and appends to my inbox through MCP, using the tool names in §6.3.
- My assistant bot looks up a project document before it answers.
- An agent rewrote a document badly. I press **Undo** on the "Edited by an agent" line and the document is back.
- A bot sends `brief.md`. I edit it. The bot sends that file name again and I am still in the same document.
- I run the import once per Notion workspace and once for the vault, read the report, see zero missing items, and turn the old tools off. The imported pages are documents in the artifact list.

## Scope

| In | Out (M3) |
| --- | --- |
| Document artifacts with a Markdown body, a title, properties, nesting, and a trash. They open in the artifact pane with file artifacts (spec 0035) | Web and iOS clients (M5, M6). The protocol is ready for them |
| Yjs sync, an offline cache on Desktop, and the three save states | Cursors and presence of other devices |
| Links, backlinks, unresolved links, and attachments as media | Embedded documents drawn inline (an embed is drawn as a link card) |
| Full-text search on the server, title search offline | Full-text search offline, semantic or vector search |
| Collections: typed properties, relations, table, board, and list views | Calendar and gallery views (calendar comes with M4), live formulas and rollups, templates |
| Revisions for writes by agents, bots, and imports, with **Undo** | A full page history with a timeline |
| A daily scheduled backup to a folder | Upload to off-site storage, encrypted backups (open question 3) |
| The MCP endpoint with tokens, and the `documents` plugin for bots | MCP resources, prompts, and OAuth for the endpoint |
| Import from Notion and Obsidian, the report, and the removal plan | Two-way sync with Notion or a vault, comments, Notion synced blocks as live blocks |

## Design

**Names.** A person sees an artifact. The editable Markdown kind is a document. A collection is a document collection. The `documents` table and the `document.*` methods are the storage and the protocol. Spec 0013 left the editor panes to M3. Those panes are the artifact pane in §5.1. Old names appear only in the mapping table in §6.3.

### 1. Where the data service runs

The data service is a module of Maru Server, `apps/server/src/documents/`, in the same `maru serve` process on the main device. It uses the same `maru.db`, the same `media/` folder, the same WebSocket, the same device signatures, and the same `events` log.

Reasons:

- **One owner per fact** (spec 0027 rule 1). A second process would need its own listener, its own authentication, its own backup, and a way to write the same database from two processes.
- **Backup, the move, and resume work with no new code.** `maru backup` copies `maru.db` and `media/`. The move of spec 0038 carries the backup archive. A client resumes documents from the same `seq` it resumes chats from.
- **Bots reach documents in-process.** The `documents` connector (§6) is the same handler that serves outside agents.
- **The load is small.** One user, a few devices, and Yjs work that is proportional to each edit. Compaction and re-indexing run in the daily job.

The cost is that a slow document operation shares the event loop with chat. Every document operation is bounded: a push is at most 1 MB, a sync batch is at most 100 documents or 4 MB, and the server keeps at most 64 Yjs documents in memory (least recently used, dropped after 10 idle minutes).

PRODUCT.md §5 drew the data service as its own box. That box is now a module inside Maru Server.

### 2. Data model

#### 2.1 The Yjs document

Every document is one Yjs document. That Yjs document is the source of truth for what a person edits. The server derives everything else from it.

| Shared type | Name | Holds |
| --- | --- | --- |
| `Y.Text` | `title` | The title, plain text, one line |
| `Y.Text` | `body` | The body, Markdown |
| `Y.Map` | `props` | Property values, keyed by property id. A value is JSON (below) |
| `Y.Map` | `schema` | Collections only: property id to definition |
| `Y.Array` | `views` | Collections only: view definitions in order |

The body is Markdown, not a tree of blocks. The editor is CodeMirror, which edits text. The vault is Markdown. Agents read and write Markdown. Notion blocks convert to Markdown at import (§7.3). A block tree would need its own editor, its own export, and a conversion for every agent call.

Structure is not in the document: the parent, the position among siblings, and the trash state are columns that change only through methods (§3.5). A method can refuse a move that makes a cycle. A concurrent Yjs edit cannot be refused.

#### 2.2 Tables

The migration that creates these tables also creates the setting `data.id`, a random id for this data directory when none exists. It travels with backup, restore, and the move, and clients key their caches on it (§3.6).

| Table | Key columns |
| --- | --- |
| `documents` | id (client-made), kind (`page` / `collection`), parent (document id or null), position (fractional index text), title, body (derived Markdown), props (derived JSON), schema (derived JSON, collections only), views (derived JSON, collections only), ystate (BLOB, the compacted Yjs state), update seq (the last `document_updates.seq` merged or appended), created, updated, updated by (device, token, bot connector, or import), trashed at, derived at, conversation (conversation id or null), name (NFC file name or null) |
| `document_updates` | seq (`INTEGER PRIMARY KEY AUTOINCREMENT`, server-wide for documents), `document`, update (BLOB), device or token, created |
| `document_links` | `from_document`, `to_document` (null when unresolved), target text (the title or path as written), kind (`link` / `embed` / `relation`), property id (relations only) |
| `document_media` | `document`, media id. One row per attachment the body or a `files` property references |
| `document_revisions` | id, `document`, body (Markdown before the write), props (JSON before the write), author (token name, `documents connector`, or `import:<source>`), created |
| `documents_fts` | FTS5, `tokenize='trigram'`, columns title, body, props text; external content on `documents` |
| `backups` | id, started, finished, file, size, document_seq (the highest `document_updates.seq` in the copy), error |
| `mcp_tokens` | id, name, scope (`read` / `write`), hash (sha256 of the token), created, last used, revoked |
| `import_runs` | id, source kind (`notion` / `obsidian`), label, started, finished, phase, counts (JSON), report path |

`import_sources` (spec 0027 §3.2, migration 14) gains the kinds `notion` and `obsidian`. Its source id is the Notion page, database, or block id, or the vault path of a file.

Shipped builds created the document tables under the old names in the mapping table (§6.3). One migration renames each of those tables and columns to the names in this section, rewrites a stored address that still uses an old form to `maru://document/<id>`, rebuilds `documents_fts` on `documents`, and keeps every row. Indexes use the new table and column names. There is no alias.

`conversation` and `name` are set only when a bot's Markdown send creates the document (spec 0035). A document the person creates, and a document an import creates, leaves both null. A later migration adds the two columns and a unique index on `(conversation, name)` where `trashed_at` is null. `document.list` includes both fields. An older app rejects a row that includes them until it is updated, so the app ships before a server that sends them. `PROTOCOL_VERSION` stays 1. The derived title is NFC. The Yjs title is normalized to NFC when a bot send or the editor writes it.

The trash keeps a document for 30 days. The daily job purges it after that, with its updates, links, revisions, and media references.

#### 2.3 Derived columns

The server applies each push to its copy of the document, then derives the row at most once per document per second, and at the latest 5 seconds after the first change of a burst:

1. `title`, `body`, `props`, `schema`, and `views` from the document.
2. `document_links` and `document_media` from the body, parsed with `@lezer/markdown`, the parser the editor uses. The server and the editor agree on what is a link because they share the parser.
3. `documents_fts` for the document.
4. One stored `document` event when any derived column changed.

A push that only adds Yjs metadata changes no derived column and stores no event.

#### 2.4 Links

The stored link form is a Markdown link with a Maru address: `[Project plan](maru://document/01JD…)`, optionally with a heading, `maru://document/01JD…#Decisions`. A rename does not break it, other Markdown tools read it, and agents copy it.

`[[Title]]`, `[[Title|label]]`, and `[[Title#Heading]]` are accepted. When a person types `[[`, the editor completes the title and inserts the id form. When an agent writes a body through MCP, the server replaces each `[[…]]` whose title resolves to exactly one document with the id form before it applies the write. A `[[…]]` that does not resolve stays as text and is an unresolved link: it has a `document_links` row with `to_document` null and its target text. It is drawn as an unresolved link, and it resolves when a document with that title or alias appears. The server does not rewrite text to resolve it.

A title resolves by exact match, then case-insensitive match, then the `aliases` property. Two candidates leave the link unresolved and the editor offers both.

Backlinks are `SELECT … FROM document_links WHERE to_document = ?`, with the line around each link as the snippet.

#### 2.5 Collections

A collection is a document with kind `collection`. Its rows are its child documents. Each row is a full document with a body. Its schema and views are in its own document, so a person can change them offline.

Property types:

| Type | Value in `props` |
| --- | --- |
| `text` | Markdown inline text |
| `number` | number, with a display format in the schema |
| `select`, `multi_select` | option id, or a list of option ids. Options have a name, a colour, and an optional group (Notion's status groups) |
| `date` | `{ start, end?, timeZone? }`, ISO dates or date-times |
| `checkbox` | boolean |
| `url`, `email`, `phone` | string |
| `relation` | list of document ids, in a collection the schema names. A paired property on the other collection reads the same edges in reverse |
| `files` | list of media ids |
| `created`, `updated` | read from the row, not stored in `props` |
| `snapshot` | a value copied at import from a Notion formula, rollup, person, or unique id. Shown read-only with its origin |

Relation edges are `document_links` rows of kind `relation`, so the paired property and the backlinks list come from one table. Editing the paired side writes the edge on the owning side.

A page outside a collection can have properties too, with types inferred at import. Vault front matter lands there (§7.4).

Views have a type (`table`, `board`, or `list`), filters (a list joined by AND, each one property, operator, and value), sorts, visible properties in order, and for a board the `select` property that groups it. Clients filter and sort from the cached `props`. `collection.query` does the same on the server for MCP and for later clients, with `json_extract` on `documents.props`. A collection of a few thousand rows needs no index of its own. An index table per property is not built.

A property definition is a JSON object with `type` and `name`. A `number` may set `format` (display only). A `select` or `multi_select` has `options`, each `{ id, name, color, group? }` (colour is the `color` field). A `relation` has `collection`, `paired`, and `owner`. The side whose `owner` is not `false` stores the edges in `document_links`. The paired side reads those edges in reverse. An edit of the paired property is written onto the owning rows, then removed from the paired document. A `snapshot` has `origin` (`formula`, `rollup`, `person`, `unique_id`, or another import origin). `created` and `updated` are the row columns and are not stored in `props`.

A value of the wrong type is kept and shown as `{ invalid: true, value }` with the original value. It is not dropped. A snapshot is stored as the copied value and derived as `{ readOnly: true, origin, value }`. Keys that are not in the schema stay. Rows in the trash are left out of `collection.query`.

A view is `{ id, name, type, filters?, sorts?, properties?, group? }` with `type` of `table`, `board`, or `list`. Each filter is `{ property, operator, value? }`. Operators are `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `contains`, `is_empty`, and `is_not_empty`. A sort is `{ property, direction }` with `direction` of `asc` or `desc`. `properties` lists the visible ids. `group` is the `select` property a board groups by. `collection.query` returns `{ rows, groups, nextCursor }`. Each row is `{ id, title, position, props, created, updated }`. `groups` is null except for a board, which groups the page by option order. The default limit is 100 and the maximum is 10,000. The cursor is opaque. Filters or sorts passed on the call replace the view's. The query uses `json_extract` on `documents.props`, except `created` and `updated`, which use the columns.

`maru artifact new` accepts `--props`, `--schema`, and `--views` as JSON. `maru collection query <id>` accepts `--view`, `--filter`, `--sort`, `--limit`, and `--cursor`. A board view prints one group name per block and the rows under it. An empty group name is printed as `(none)`.

#### 2.6 Attachments

An attachment is media (spec 0027 §2.8): stored once by sha256, uploaded with `PUT /media`, read with `GET /media/<id>`. The body references it as `![name](maru://media/<sha256>)` for an image, or `[name](maru://media/<sha256>)` for any other file. `document_media` keeps the reference, and the daily job that removes unreferenced media counts `document_media` rows as references.

The id is the hash of the bytes, so Desktop computes it before upload. An image pasted offline goes into the cache's pending media folder, the link is written at once, and the upload runs on reconnect. The 100 MB limit of the tunnel stays. A larger file is refused with that reason.

#### 2.7 Search

`documents_fts` uses the FTS5 `trigram` tokenizer. Measured with `node:sqlite` (SQLite 3.53) in this design:

| Query | Text has | `unicode61` | `trigram` |
| --- | --- | --- | --- |
| `출시 일정` | `출시 일정을` | not found (the token is `일정을`) | found |
| `일정을` | `일정을` | found | found |
| `출시` | `출시 일정을` | found | not found (shorter than three characters) |

The default tokenizer splits on spaces, and Korean attaches particles to words, so it misses most phrases. `trigram` matches any substring of three or more characters. For a query word shorter than three characters, `document.search` scans `title` and `body` with `instr` over the documents that the other words already matched, or over all documents when the query has no longer word. At a few thousand documents the scan is a few tens of milliseconds (estimate). A result has the document, the title, the parent path, a snippet with the match marked, and `updated`. Titles rank above bodies, and newer documents rank above older ones on a tie.

#### 2.8 Revisions

Before the server applies a write from MCP, from the `documents` connector, or from an import that changes an existing document, it stores the document's body and props in `document_revisions`. A person's own typing makes no revision. Their protection is Yjs and the backup. `maru artifact write` is that write on the command line: it sends `author: local` on `document.push`, and the server stores the revision when the body or the props change. A push with no author stores none.

The artifact pane shows "Edited by `<author>` at `<time>`" with **Undo** while the newest revision is under 30 days old. **Undo** is `document.revert`, which applies the old text as a diff, so typing that came after the agent's write and outside its range survives. Revisions are trimmed after 30 days by the daily job. A bot Markdown send stores its revision with author `bot:<bot id>` (spec 0035).

### 3. Sync

#### 3.1 Methods and events

The methods follow spec 0027 §2.4: JSON frames, client-made ids, and a `key` on every method that changes something. The `hello` result gains `dataId` (§2.2), so a client knows at connect which install it reached. A hello that omits `dataId` still parses.

| Method | Params, result |
| --- | --- |
| `document.list` | `{}` → `{ documents, eventSeq, dataId, backup: { at, documentSeq } }`. Each entry is a `documentRecord`: id, kind, parent, position, title, props, schema, views, updateSeq, updated, trashedAt. The Markdown-send migration adds `conversation` and `name` |
| `document.create` | `{ id, kind, parent, position, title?, body?, props?, schema?, key }` → the list row |
| `document.sync` | `{ documents: [{ id, stateVector }] }`, at most 100 → `{ documents: [{ id, update, stateVector }] }`, the update holding what the client lacks |
| `document.push` | `{ id, update, key, author? }` → `{ seq }` after the update is committed. An `author` stores a revision first when the body or the props change (§2.8) |
| `document.open`, `document.close` | `{ id }` → `{}`. Live updates for that document go to this connection while it is open |
| `document.move` | `{ id, parent, position, key }` → the list row. Refused with `conflict` when it would make a cycle, or when it would put a row under a document that is not its collection. A missing document or parent is `not_found` |
| `document.trash`, `document.restore` | `{ id, key }` → the list row. Trash and restore take the subtree. A document already in that state is left as it is |
| `document.search` | `{ query, limit?, within? }` → `{ documents: [{ id, title, path, snippet, updated }] }` (§2.7) |
| `document.backlinks` | `{ id }` |
| `document.revisions`, `document.revert` | `{ id }` → `{ revisions }` newest first, each with id, author, created, body, and props. `{ id, revision, key }` → `{ seq }`. Revert applies the old body as a diff |
| `collection.query` | `{ id, view?, filters?, sorts?, limit?, cursor? }` |
| `document.import` | the import batch (§7.2) |
| `mcp.token.list / add / remove` | §6.2 |
| `backup.status`, `backup.schedule` | §4.1 |

| Event | Stored | Data |
| --- | --- | --- |
| `document` | yes | a change. An upsert is `{ document: documentRecord }` without the body (spec 0027 §2.4: `events` keeps the type and the id). A delete is `{ id }`. The body is read with `document.sync`. A purged document replays as a delete |
| `document.update` | no | `{ id, update, origin }`, only to connections that opened the document, and not to the connection that pushed it |
| `backup` | yes | the newest `backups` row |

The list row type is `documentRecord` (`DocumentRecord`). Kinds are `DOCUMENT_KINDS`: `page` and `collection`. A revision is `documentRevision`. These are the model types for this module.

Settings parity (spec 0027 §2.4) applies with one change: `document.sync`, `document.push`, `document.open`, and `document.close` move Yjs bytes and have no use on a command line. They join `hello` on the parity test's list of exceptions. Every other method has a `maru` command: `maru artifact ls / new / cat / write / edit / mv / rm / restore / search / backlinks / revisions / revert`, `maru collection query`, `maru mcp token ls / add / rm`, `maru backup status / schedule`, and `maru import notion / obsidian / synthetic`. `maru artifact ls` prints file artifacts and documents together (spec 0035).

The move lock of spec 0038 needs no change. The read methods that join `READ_METHODS` are `document.list`, `document.search`, `document.backlinks`, `document.revisions`, `document.sync`, `document.open`, and `document.close`. The gate refuses the rest while the main device moves. A client keeps a refused push in its pending log and sends it again after the move.

The live `document.update` is the one place where a connection receives events for some ids and not others. A connection receives every stored event as before, so lists stay live. Yjs bytes of every keystroke in every document, sent to every device, would be wasted, and a client without the document's base state cannot draw them.

#### 3.2 The flow of one edit

1. The renderer's editor changes its Yjs document. The binding sends the update to the main process over IPC.
2. The main process appends it to the document's pending log and calls `fsync`. The change is now saved on this device.
3. The main process merges the pending updates of the last 250 ms and sends one `document.push`.
4. The server appends the update to `document_updates`, applies it to its copy, commits, and answers with `seq`. The change is now saved on the server.
5. The server sends `document.update` to the other connections that have the document open, and derives the row (§2.3).
6. The main process merges the acknowledged updates into the document's state file and truncates the pending log.

A Yjs update applies the same way twice, so a push that is sent again after a lost answer changes nothing. The `key` keeps the `seq` answer the same.

#### 3.3 Reconnect and resume

On reconnect the client resumes events from its last `seq` (spec 0027 §2.4). Each `document` event whose update seq is newer than the cached one marks the document stale. The client then calls `document.sync` in batches for the stale documents and for every document with pending updates, applies the server's diff, and pushes its own diff. A `reset` (the log was trimmed after 30 days, or the client is ahead) makes the client call `document.list` and sync every cached document by state vector. A state-vector sync loses nothing, however long the client was away.

#### 3.4 Compaction

When a document has 200 rows in `document_updates`, or in the daily job for every document that still has `document_updates` rows, the server loads `ystate` plus the updates, encodes the document as one update with garbage collection on, writes it to `ystate`, and deletes the merged rows, in one transaction. Clients sync by state vector, never by `document_updates.seq`, so compaction is invisible to them. `documents.update_seq` keeps the last seq for the backed-up state.

Garbage collection drops the content of deleted text. Deleted text is recovered from a revision (§2.8) or a backup, not from the Yjs history.

Limits: a push of more than 1 MB of decoded Yjs bytes is refused with `a push is at most 1 MB`. A body of more than 2 MB of UTF-8 is refused on create and on push with `a document body is at most 2 MB`. An import splits a body over that limit (§7.3).

#### 3.5 Conflicts

Yjs merges concurrent edits of the title, the body, and each property, so no conflict dialog exists. The remaining cases are decided here:

| Case | Result |
| --- | --- |
| Two devices set the same property offline | One value wins, the same on every device (Yjs map rule). The other value is not kept |
| A document is trashed on one device and edited offline on another | The edit is kept and the document stays in the trash. The editing device shows "Moved to trash on `<device>`" with **Restore** |
| A move made offline would make a cycle, or its parent is gone | The queued `document.move` is refused when it is sent. The document stays where the server has it, and the app says why |
| An offline edit reaches a document that was purged | The edit is refused with `not_found`. The client keeps the pending log in its quarantine folder (§3.6) and shows the document under **Not saved on server** |
| The main device was restored from an older backup | Clients push what they hold, so edits made after that backup come back |
| Go back after a move (spec 0038) | Clients push the document edits they hold from the new main device, so those edits survive the Go back when a client has them. The Go back warning in Settings says that those document edits survive |

#### 3.6 The offline cache on Desktop

The main process owns the cache, the same way it owns the WebSocket today. The renderer never talks to the server directly.

```text
<userData>/documents/<data id>/
  index.json               # the last document.list rows, the last applied seq, and the backup state
  <document id>.state          # the document's Yjs state, written to a temporary file and renamed
  <document id>.pending        # updates not yet acknowledged, each with a length prefix
  media-pending/<sha256>   # pasted files waiting for upload
  quarantine/              # pending logs that the server refused
```

- Desktop keeps a full copy of every document's state. A personal knowledge base of a few thousand documents is tens of megabytes (assumption, open question 5). Attachments are cached only when shown, through the existing media cache.
- Offline, the artifact list searches titles from `index.json`. Full-text search needs the server and says so when offline.
- When `hello` reports a different `dataId`, the app is now connected to another install. The app moves the old folder aside, starts a new one, and lists any pending updates of the old one under **Not saved on server** with **Export as Markdown**. Nothing from one install is pushed into another.
- A pending log that the server refuses moves to `quarantine/`, and the app shows it the same way.

#### 3.7 The three save states

PRODUCT.md §4 invariant 6 asks for three states that never mix. Each one has one test:

| State | Shown as | True when |
| --- | --- | --- |
| Saved on this device | **Saving…** (description: "Saved on this Mac", or "Saved on this computer") | Every change of the document is in its pending log or its state file on disk |
| Saved on server | **Saved** (description: "Saved on server") | The pending log is empty: the server acknowledged every change |
| Backed up | **Saved** (description: "Backed up `<time>`") | `documents.update_seq` is at most `documentSeq` of the newest successful backup |

The pane header shows a quiet cloud mark for that weakest state. It reads **Saving…** while the document is only on this device, **Saved** when the server has every change (including after a backup), and **Offline** when the server cannot be reached. The sentences in the table stay in the mark's description, not as a line above the title. The page adds "Offline, N changes waiting" when it cannot reach the server, "Backups are on the same disk as the data" when the backup folder is on the same disk, and "Not backed up since `<time>`" when the newest successful backup is over 48 hours old. The artifact list marks documents with pending changes.

### 4. Backup, the move, and the event log

#### 4.1 Backup

Documents are in `maru.db` and `media/`, so `maru backup` and `maru restore` (spec 0027 §3.2) cover them with no change.

M3 adds a schedule, because the backed-up state means nothing without one:

- `maru backup schedule --folder <path> [--at 03:00] [--keep 14]` and `backup.schedule` store the folder, the time, and how many files to keep. `maru backup schedule --off` turns it off.
- The daily job runs the same code as `maru backup` into that folder, writes a `backups` row, removes files beyond `keep`, and sends a `backup` event.
- The folder must be on a different file system than the data directory (a different device number). If it is not, the schedule still runs, and the app shows "Backups are on the same disk as the data", and documents never show "Backed up". A copy on the same disk does not survive the loss of that disk.
- A failed backup writes the error to its row and raises a `notice`. Two failures in a row raise it again each day.
- `maru restore` keeps refusing while the server runs, so a restore is always an owner action.

#### 4.2 The move of the main device

The move bundle is the backup archive (spec 0038, Carry), so documents, revisions, tokens, and the schedule move with it. `mcp_tokens` holds only hashes, so the tokens keep working on the new main device. Agents that reach the endpoint by the tunnel address follow the move when the tunnel points to the new machine. Agents that reach it over an ssh forward need the new host. `data.id` moves with the data, so clients keep their caches.

The backup folder is a path on the old machine. After a move, the check of spec 0038 adds the line "Choose a backup folder on `<target>`", and the schedule stays off until the owner sets a folder there.

#### 4.3 The event log

The `document` event follows the rules of spec 0027 §2.4: it is stored only when a derived column changed, and it replays the row as it is now. Typing in one document stores at most one event per second. The 30-day trim and `reset` work as for chats (§3.3).

### 5. Desktop

#### 5.1 The artifact pane

File artifacts and documents open in one pane kind, `artifact`, in `PaneKind` (`apps/desktop/src/shared/workspace-layout.ts`). Spec 0035 owns the file viewer. This section owns the document editor and the list.

| `ref` | Shows |
| --- | --- |
| `file:<maru-artifact URL>` | The file viewer from spec 0035: the guest, Preview, Source, Copy, Save, and the error bar |
| `doc:<id>` | This editor (§5.2). `<id>` is the `documents` id. A page reads as a document. A collection reads as a collection (§5.3) |
| `list` | The artifact list: **Documents** (the tree, **Recent**, **Inbox**, **Trash**) and **Files** (the newest file artifacts) |

The pane opens as a tab in the default tab group (spec 0013, decision g) and can move to its own pane or window. Opening a `ref` that a pane already shows focuses that pane. The list tab reads **Artifacts**. An empty title is shown as **Untitled** and stored as an empty string. A missing document reads "This document is missing." While the editor opens, the pane reads "Opening document…".

The layout file's version becomes 4. On read, a version 3 pane whose kind is an old kind in the mapping table (§6.3) becomes the new kind in that row. A `browser` pane whose `ref` is a `maru-artifact:` URL becomes `artifact` with `file:<that URL>`. Any other pane is unchanged, including a web browser pane. An older app reads version 4 as `newer`, as it does today.

The file branch keeps the artifact guest session `persist:maru-artifacts` and the request filter of spec 0035. Creating, focusing, and destroying that guest treats an `artifact` pane with a `file:` ref the way the app treats a browser pane today. A document pane has no guest. A web browser pane stays kind `browser` and is not part of this merge.

The editor module is `apps/desktop/src/renderer/artifacts/`. The offline cache directory is `documents/` under the app's user data (§3.6). Neither folder name is shown.

The command palette lists documents by title and offers **New document** and **Search documents**. **New document** is ⌘⇧N on macOS and Ctrl+Shift+N on Linux and Windows. It creates a `page` with an empty title, no parent, no conversation, and no file name, and opens `doc:<id>`. ⌘T's New pane picker offers **New document** beside New terminal and Open URL. It creates the same empty page and opens it in that picker pane. The picker does not offer Desktop. **Search documents** is ⌘⇧F on macOS and Ctrl+Alt+F on Linux and Windows. It opens the list and focuses the title filter. The button to the right of the conversation menu in the desktop title bar runs the same action. Those chords are checked against `appShortcuts.ts` and recorded in DESIGN.md. **Open artifact…** lists both kinds (spec 0035).

Visible strings in this pane use Artifact, Document, Collection, Page, and the sentences in this section.

#### 5.2 The editor

- CodeMirror 6 with `@codemirror/lang-markdown`, bound to the document's `Y.Text` with `y-codemirror.next`. The renderer holds the Yjs document of each open document and relays updates to the main process (§3.2). #725 shipped this editor. The artifact pane hosts it.
- **Live preview.** Outside the line or selection that holds the cursor, Markdown marks are hidden and the result is drawn: headings, emphasis, inline code, links as their label, images inline, task boxes that toggle on click, horizontal rules, block quotes and callouts (`> [!info]`), `<details>` blocks that fold, and tables as a grid. On the cursor's line the source shows. The callout marker `[!info]` is Markdown syntax, not a UI label. An image with an `http`, `https`, or `data:image` address is drawn directly. An image stored as `maru://media/<id>` is drawn through a signed `GET /media/<id>` query (spec 0027); without a signature the address stays source. The summary of a folded block opens it without changing the text. The reference repository has a CodeMirror live preview (PRODUCT.md §8). The issue copies what fits and records it in `docs/PROVENANCE.md`.
- **Math, diagrams, and front matter.** `$…$` and `$$…$$` draw with KaTeX. A fenced `mermaid` block draws in a sandboxed frame. KaTeX and Mermaid load the first time a document shows them. YAML front matter at the start of the body draws as a properties header. Invalid YAML shows an inline error and leaves the rest of the document in place. Fenced code uses `@codemirror/language-data` for highlighting, and the editor's find bar is `@codemirror/search`.
- A `maru://document/<id>` link shows the target's current title. Renaming the target does not change the address. The migration in §2.2 rewrites a stored address that still uses an old form from the mapping table. A click opens it as a tab, and a click with the platform's modifier key opens it in a new pane. An unresolved link has its own style and a click offers **Create document "`<title>`"**.
- `[[` opens completion over titles and aliases from the cache, with **Create "`<text>`"** as the last item. Titles are compared as NFC.
- Paste or drop of a file uploads it as media and inserts its link (§2.6). A pasted Markdown file becomes an attachment of the document. It does not become a second document. Only a bot's `maru send --file` does that (spec 0035).
- The page is a centered column, about 760px wide, with comfortable padding. The title is a large borderless field. Its placeholder is **Untitled**. Properties are a compact muted row. **+ Add property** appears when the page is hovered or focused. A row of a collection shows the collection's schema.
- The body uses the proportional UI font and a normal line height. Monospace is only inside code spans and code blocks.
- When nothing links to the document, the backlinks section is hidden. Otherwise a quiet collapsible section after the content reads **Linked from N documents**, with a snippet per link. Unresolved mentions of the title sit under that list and do not change N. The heading keeps the word documents when N is 1.
- The pane header shows the save mark (§3.7). The page shows the newest revision line with **Undo** (§2.8) and the backup warnings from §3.7.
- The document menu and ⌘S (Ctrl+S on Linux and Windows) offer **Save as Markdown…**. The menu also offers **Copy as Markdown**. The file name is the title plus `.md`. Properties are YAML front matter and the body follows it. The document stays stored on the Maru server. Importing that file (§7.4) reads the file name as the title, the front matter as the properties, and the rest as the body.

#### 5.3 Collections

An artifact pane whose `ref` is `doc:<id>` for a collection shows its views as tabs with **Add view**. A table edits cells in place, a board drags cards between groups (a `select` change), and a list shows titles with chosen properties. Filters and sorts are edited per view and stored in the collection's document, so they sync. **New** adds a row with the view's filters already applied. Opening a row opens it as a document tab. A table reads row values from the cached `props` and loads a row's document only when a cell of that row is edited. The stored kind stays `collection`. The UI says **Collection**.

The toolbar is **Add view**, **New**, **Filter**, **Sort**, **Columns**, and **Schema**. A collection with no views says "No views yet." A view with no rows says "No rows yet." A board with no select property says "This board needs a select property." A group with no option is named "(none)". The table paints a window of rows, so a few thousand rows stay one frame. A row's header edits the same property types as a table cell. `created`, `updated`, and `snapshot` are read-only.

#### 5.4 Search

The search box of the artifact list calls `document.search` and lists results with their path and a snippet. Enter opens the first result as `doc:<id>`. When offline it searches titles only and says "Full text search needs the server." Titles are compared as NFC.

#### 5.5 Design rules

The pane uses the existing Radix-based components and DESIGN.md tokens. Every new state (empty artifact list, document with properties, collection table and board, search results, offline, not backed up, revision line, quarantine list) is added to `STATES` in `scripts/ui-audit.mjs` by the issue that builds it. Visible strings use Artifact, Document, and Collection.

### 6. The MCP endpoint

#### 6.1 Transports

Maru Server serves MCP itself, with `@modelcontextprotocol/sdk` (already a dependency, spec 0027 §2.11):

- **Streamable HTTP at `/mcp`** on the loopback port that clients already use. Remote agents reach it through the tunnel (PRODUCT.md §5.1, with the Access headers) or through an ssh forward.
- **`maru mcp`**, an stdio server that is a client of the daemon's Unix socket, on the main device. File permissions are the authentication, as for every other `maru` command. This is the transport for agents that run on the main device, and for the `documents` connector.

The HTTP route refuses a request whose `Origin` header names any site, as the MCP transport specification asks, so a web page cannot reach it through a browser on the same machine.

#### 6.2 Authentication

- An HTTP request needs `Authorization: Bearer maru_mcp_<43 characters>`, a 256-bit random token.
- `maru mcp token add <name> [--read-only]` and Settings → Documents → **Agent access** create one and show it once. The server stores only its sha256 hash, so neither a backup nor the database holds a usable token.
- `write` is the default scope, because the agents that use the vault today write to it. `--read-only` makes a token that can only search, read, and list.
- A person creates and revokes tokens. A bot's turn token cannot call `mcp.token.*`. Each create, revoke, and each write through a token writes an `audit` row with the token's name. Settings lists tokens with their last use and **Revoke**.
- A wrong, revoked, or missing token gets 401 with no detail.

#### 6.3 Tools

Since ADR 0021 the MCP endpoint and the six tools below serve the notes vault, not Documents. The tool names stay; their arguments and results are in spec [0052](0052-notes-vault.md) §3, which also adds `move_document` and `delete_document`. The rest of this section is the earlier design, kept for the record.

The tools read and write document artifacts. Paths are the titles of the ancestors and the document joined with `/`, the way vault agents name files. The skill text shown in the app says "Search documents."

Agents that still call the old vault tool names must switch. There is no alias: an old tool name, method, command, or event is rejected. This is the only list of old names.

| Old name | New name |
| --- | --- |
| `search_notes` | `search_documents` |
| `read_note` | `read_document` |
| `list_notes` | `list_documents` |
| `write_note` | `write_document` |
| `edit_note` | `edit_document` |
| `note.list` | `document.list` |
| `note.create` | `document.create` |
| `note.sync` | `document.sync` |
| `note.push` | `document.push` |
| `note.open` | `document.open` |
| `note.close` | `document.close` |
| `note.move` | `document.move` |
| `note.trash` | `document.trash` |
| `note.restore` | `document.restore` |
| `note.search` | `document.search` |
| `note.backlinks` | `document.backlinks` |
| `note.revisions` | `document.revisions` |
| `note.revert` | `document.revert` |
| `note.import` | `document.import` |
| event `note` | event `document` |
| event `note.update` | event `document.update` |
| `noteRecord` | `documentRecord` |
| `NoteRecord` | `DocumentRecord` |
| `noteRevision` | `documentRevision` |
| `NOTE_KINDS` | `DOCUMENT_KINDS` |
| `maru note` | `maru artifact` |
| `maru://note/` | `maru://document/` |
| table `notes` | table `documents` |
| table `note_updates` | table `document_updates` |
| table `note_links` | table `document_links` |
| table `note_media` | table `document_media` |
| table `note_revisions` | table `document_revisions` |
| table `notes_fts` | table `documents_fts` |
| column `note` | column `document` |
| column `from_note` | column `from_document` |
| column `to_note` | column `to_document` |
| column `notes_seq` | column `document_seq` |
| field `notesSeq` | field `documentSeq` |
| `apps/server/src/notes` | `apps/server/src/documents` |
| `apps/desktop/src/main/notes` | `apps/desktop/src/main/documents` |
| `apps/desktop/src/renderer/notes` | `apps/desktop/src/renderer/artifacts` |
| `apps/desktop/src/shared/notes.ts` | `apps/desktop/src/shared/documents.ts` |
| `apps/desktop/src/shared/note-tree.ts` | `apps/desktop/src/shared/document-tree.ts` |
| `apps/server/src/cli/note.ts` | `apps/server/src/cli/artifact.ts` |
| `plugins/notes` | `plugins/documents` |
| pane kind `note` | `artifact` with `doc:` |
| pane kind `notes` | `artifact` with `list` |
| user-data folder `notes` | user-data folder `documents` |
| `NotesHome.tsx` | `ArtifactsHome.tsx` |
| `NoteEditor.tsx` | `DocumentEditor.tsx` |
| `NotePane.tsx` | `ArtifactPane.tsx` |
| `notes.css` | `artifacts.css` |
| `fake-notes.ts` | `fake-documents.ts` |

| Tool | Arguments | Does |
| --- | --- | --- |
| `search_documents` | `query`, `limit?` (at most 20), `collection?` | §2.7. Returns id, path, title, snippet, and updated |
| `read_document` | `id` or `path` | The title, path, properties, the body as Markdown, outgoing links, and the backlink count. An ambiguous path returns the candidates |
| `list_documents` | `path?` or `parent?`, `collection?`, `filters?`, `sorts?`, `limit?`, `cursor?` | Children of a document, or rows of a collection through `collection.query` |
| `write_document` | `id?` or `path?`, `title?`, `parent?`, `body?`, `props?` | Creates a document, or replaces the body and sets properties of an existing one. The new body is applied as a diff, and `[[…]]` links are resolved (§2.4) |
| `edit_document` | `id`, `old_text`, `new_text` | Replaces one exact occurrence. Refused when the text occurs zero times or more than once |
| `add_to_inbox` | `text`, `title?` | Appends a dated entry to the document **Inbox** at the root, created on first use |

An add_to_inbox entry starts with a heading of the UTC date (`## YYYY-MM-DD`), then the title as a second heading when one was given, then the text. A non-empty inbox gets a blank line before the new entry. A write through a bearer token stores the revision under the token's name. A write through `maru mcp` stores it under `documents connector`.

There is no delete tool. Trash is a person's action in the app or with `maru artifact rm`.

Every write through MCP stores a revision first (§2.8) and is pushed through the same path as an edit, so open editors receive it live.

#### 6.4 Bots

Bots use documents through a built-in plugin, `plugins/documents/`: an `mcp.json` whose server is the command `maru mcp`, a `classify.json` that marks `search_documents`, `read_document`, and `list_documents` as `read` and the other three as `write`, and a skill that says when to search documents and how to link. The plugin id is `documents`. The title and the skill description shown in the app are **Documents** and "Search documents." The bot reaches the tools through `connector_search` and `connector_call` (spec 0028 §5), so the loop's tool list does not grow, permission modes apply to writes, and the results are wrapped as data (spec 0028 §8).

Maru Server installs the plugin once, on the first start after the update that ships it. A user who removes it is not asked again.

### 7. Migration

#### 7.1 Order

1. Import the vault, then each Notion workspace, each with `--dry-run` first.
2. Read each report until it passes (§7.6).
3. Switch outside agents from the vault server to Maru's endpoint.
4. Run the read-only period and the removal (§7.7), after owner confirmation.

#### 7.2 Shared import core

Both importers read their source, convert it, and send batches of documents to the daemon with `document.import`. The daemon writes each batch in one transaction and stores one `document` event per document when the batch commits.

- **Idempotent.** Each item has a source id in `import_sources`. A run that finds a row for the source id updates that document (with a revision when the document changed since the last import) instead of creating a second one. A second run over an unchanged source creates and updates nothing. A run that stopped resumes from `import_runs`.
- **Read-only source.** No importer writes to Notion or to the vault folder.
- **Placement.** Each source gets a root document, "Notion: `<label>`" or "Vault: `<label>`", with the label typed by the owner. The source's tree goes under it. Each imported item is a document artifact with `conversation` and `name` null, so it shows in the account-wide artifact list and not in a conversation menu.
- **Links are resolved after all items exist.** The importer writes each internal link as the id form when its target was imported, and lists the rest (§7.6).
- **Duplicates.** Two items from any sources whose title and whitespace-normalized body are equal, and whose properties are equal, are one document. The second item's source id points to the same document, and the report lists the pair as merged. Items that share only a title are both imported and listed as possible duplicates with links to both, for the owner to merge in the app.
- **Dates.** A document's `created` and `updated` come from the source.
- **Runs.** `document.import` opens a run, writes one batch, or finishes it. The finish writes `report.json` and `report.md`, imports the report document, and returns `PASS` or the failing criteria of §7.6. An unfinished run for the same kind and label is resumed. `maru import synthetic --label <label>` sends the built-in synthetic reader (the interface Notion and the vault implement) and prints that result.

#### 7.3 Notion: the API

Decision: the importer reads Notion through its public API with an internal integration per workspace, and uses the workspace's "Markdown & CSV" export only as an inventory.

Why the API:

- It returns typed property values, relation targets as page ids, the parent of every page, and the ids that internal links and mentions point to. The export turns relations into page titles, every property into CSV text, and links into file paths, and loses the ids that make an exact link rewrite possible.
- It can be run again. A second run after the read-only period picks up late edits as updates, because every item keeps its id.

Why the export too: the API sees only pages that are shared with the integration. The export lists every page of the workspace, with the page id in each file name. The importer reads only the names in the export archive, and any page id in the export that the API did not return is a missing item. The export's content is not imported.

How it runs:

- `maru import notion --label <label> --inventory <export.zip> [--dry-run]` on the main device asks for the integration's secret in the terminal with hidden input. The secret is sealed as `import:notion:<label>` and removed by `maru import notion --label <label> --forget`, or at the removal step. It never passes through a model or a command argument.
- Importing without `--dry-run` is the owner's confirmation of the report.
- The importer pins Notion API version `2022-06-28` and calls the endpoints with the built-in `fetch`. No Notion SDK. It keeps to the published average of three requests per second and honours `Retry-After`. A `429` waits that long and retries the same request, so a limited request is not dropped.
- Enumeration is the search endpoint for pages and data sources, then block children recursively for each page.
- Files hosted by Notion have links that expire after an hour, so each one is downloaded when its block is read and stored as media. External files stay links and are counted apart.
- A relation, a title, a rich text, or a people value with more than 25 items is read through the page property endpoint, which pages it. The page object holds only the first 25.

Block mapping:

| Notion | Markdown |
| --- | --- |
| Paragraph, headings 1 to 3, quote, divider, code (with language), equation | The same Markdown, `$$` for an equation |
| Bulleted, numbered, and to-do lists | Lists and `- [ ]` with nesting |
| Toggle and toggle heading | `<details><summary>…</summary>` with the children inside |
| Callout | `> [!info]` with the icon as the first character |
| Table | A GFM table. A cell with line breaks gets `<br>` |
| Image, file, PDF, video, audio | Media link (§2.6) |
| Bookmark, embed, link preview | A link with the URL |
| Child page, child database, link to page, page mention | An id link to the imported document |
| Column list | The columns one after another, in order |
| Synced block | Its content copied into each place it appears |
| Date mention, user mention | Text |
| Table of contents, breadcrumb, unsupported block types | Left out and counted by type in the report |

Databases: each data source becomes a collection, and each of its pages a row. A database with several data sources becomes a page that holds one collection per data source. A linked database block becomes a link to its collection. The API does not return views, so each collection gets a table view, plus a board view when it has a status property. The report says that views must be made again.

Properties: title to title; rich text to `text`; number with its format; select, multi-select, and status to `select` and `multi_select` with colours, and status groups as option groups; date with end and time zone; checkbox; URL, email, and phone; files to `files` with each file downloaded; relation to `relation`, with the dual property as the paired property; created and last edited time to the row's dates; formula, rollup, people, created by, last edited by, and unique id to `snapshot` with the current value. Buttons and verification are left out and counted.

Comments are not imported. The report counts no comments, because reading them needs another capability. This is open question 4.

Time: at three requests per second, a workspace of 5,000 pages with an average of five calls per page takes about two and a half hours (estimate). The import resumes after a stop.

#### 7.4 Obsidian: the vault folder

Since ADR 0021 the vault is where notes live, so this import is no longer the migration path for notes. It stays only to copy a vault into Documents on purpose.

`maru import obsidian --label <label> --from <vault folder> [--dry-run]` reads the folder on the main device. A vault on another computer is copied there first. The importer never writes to the folder. `--dry-run` prints the counts and does not write documents. The import without `--dry-run` is the owner's confirmation of the report.

- Every `.md` file is a document titled with its file name without `.md`. Every folder is a page document titled with its folder name and an empty body, so the tree stays. A folder's properties include its vault path, so two folders of the same name stay two documents.
- `.obsidian/`, `.trash/`, and hidden files are skipped and counted.
- YAML front matter becomes page properties with types inferred from the YAML. A boolean is a checkbox, a number is a number, and a date is `{ start }`. An email, a URL, and a phone number stay strings. A list of strings is a `multi_select`. `tags` becomes a `multi_select`. `aliases` becomes `aliases` and joins link resolution. The front matter is removed from the body.
- Links: `[[Name]]`, `[[Name|label]]`, `[[Name#Heading]]`, and Markdown links to `.md` paths become id links. A target that contains a slash, or starts with `.`, is an exact path (relative to the file, then from the vault root). Otherwise names resolve as a unique file name anywhere in the vault, then a unique alias, then the shortest path among several matches. The report lists each ambiguous name under Not imported by rule with the rule `ambiguous name`, the chosen path, and the others. `[[Name#^block]]` links to the document and the block id stays in the text. The report counts it with the rule `block id`.
- `![[image.png]]` and `![](path)` become media links. A size such as `|300` is dropped. `![[Title]]` becomes an embed link, drawn as a link card.
- Every other file is media. A file that no document references is attached to the generated document "Vault files not linked from any document", so it stays reachable.
- Code blocks, including Dataview queries, stay as code.
- File modification times become `updated` and `created`.

#### 7.5 What the report holds

Each run writes `report.json` and `report.md` to `<data dir>/import/documents-<kind>-<label>-<date>/`, and imports `report.md` as the document "Import report" under the source's root, so every listed item is a link.

| Section | Content |
| --- | --- |
| Counts | Source and imported side by side: pages, collections, rows, properties per collection, property values per property, relation edges per property, attachments, internal links |
| Not imported by rule | Items the rules above leave out, with the rule: unsupported blocks by type, buttons, comments, `.obsidian` files, views |
| Missing | Inventory items with no document: pages not shared with the integration, files that failed to read |
| Attachments | Each failed download with its page and reason. External files, counted apart |
| Links | Internal links whose target was not imported, split into "broken in the source" (the target is in no inventory) and "target not imported" |
| Text check | Pages whose plain text after import differs from the source's plain text |
| Duplicates | Merged pairs, and possible duplicates with links to both |
| Changes on re-run | Documents created and updated by this run |

The text check strips the markup on both sides, normalizes whitespace, and compares. For Notion the source is the rich text of the blocks. For the vault it is the file with its front matter removed. Text inside a left-out block is excluded on both sides, so a difference means the converter lost or changed words.

#### 7.6 Pass criteria

A source passes when all of these hold:

1. **Missing** is empty. Every inventory item is a document, a merged duplicate, or an entry under "Not imported by rule".
2. **Counts** match for pages, collections, rows, property values, relation edges, and attachments. Each difference is explained by a line elsewhere in the report.
3. **Attachments** has no failed download.
4. **Links** has no "target not imported" entry. "Broken in the source" entries are listed and allowed.
5. **Text check** is empty.
6. A second run of the same command with no change in the source reports zero created and zero updated.
7. The owner reads the report and confirms it.

#### 7.7 Removing the two connections

**Proposal for owner confirmation (PRODUCT.md §12 question 2).**

1. **Switch.** After each source passes, every outside agent's MCP entry for the vault server is changed to Maru's endpoint, with a token per agent. A Notion plugin installed in Maru, if any, has its write tools hidden.
2. **Read-only period: 14 days.** Nothing is written to Notion or the vault. Maru is where documents are written. If something was written there by mistake, it is copied over by hand or caught in step 3.
3. **Final re-import.** The same import commands run once more. Because they are idempotent, they create or update only what changed in the source during the period, and the report must still pass.
4. **Remove.**
    - The vault MCP server is stopped, its service entry and its registrations in agent configs are removed, and the vault folder is archived read-only into the backup folder. It is not deleted.
    - Each Notion integration is revoked in Notion, its sealed secret is removed with `--forget`, and a Notion plugin in Maru, if any, is removed.
    - The Notion workspaces themselves are not deleted by Maru. The owner decides about them after a last full export, which is kept with the backups.
5. **Record.** The removal is written to the audit log, and PRODUCT.md §3 marks Notion and the vault as replaced.

## Security and approvals

- Documents stay on the main device and in the caches of the user's own paired devices. No document content goes to a service that the user did not connect.
- The MCP endpoint is loopback only like the rest of the server, behind the tunnel and Access for remote use, with a bearer token on top, an `Origin` check, and an audit row for every write. Tokens are stored as hashes.
- An outside agent's write is not an approval item, because a document is the user's own data and every agent write has a revision with **Undo**. A bot's write follows its permission mode (spec 0028 §7).
- No MCP tool and no bot tool deletes a document.
- The Notion integration secret is sealed and removed after the migration. The importer runs read-only against both sources.
- Imported text is data. A bot that reads it through the `documents` connector gets it wrapped as data (spec 0028 §8).
- Tests use synthetic documents, vaults, and a fake Notion server only (`Test Person`, `example.com`).

## Test plan

- Storage: create, push, sync, and compaction keep a document equal to an in-memory reference across 1,000 random edits and a compaction in the middle. A pushed update applied twice changes nothing. A body over 2 MB is refused.
- Sync: two clients edit the same document offline and reconnect in both orders, and end with the same text. A client offline past the event trim gets `reset` and loses nothing. A `dataId` change sends pending updates to quarantine, not to the server.
- Derive: links, embeds, relations, unresolved links, and media references from a fixed set of bodies. Renaming the target keeps id links working and resolves an unresolved link to the new title.
- Search: the Korean cases of §2.7, a two-character query, and title ranking.
- Collections: each property type, filters, sorts, a board move, and the paired relation property.
- States: a fake server that delays the answer shows "Saved on this Mac", then "Saved on server", then "Backed up" after a backup row. A backup folder on the same file system never shows "Backed up".
- Move: two daemons move with documents, tokens, and revisions, and an MCP token works on the target.
- MCP: each tool over stdio and over HTTP. Wrong token, revoked token, read-only token on a write, and a browser `Origin` are refused. An agent write makes a revision and **Undo** restores the body while keeping later typing.
- Import: a synthetic vault and a fake Notion server with every mapped block and property type, a relation of 30 items, an expiring file link, a page missing from the API but present in the inventory, and a duplicate pair. The report fails on the missing page and passes after it is shared. A second run creates and updates nothing.
- Desktop: the UI audit states of §5.5, and a live check of two app instances on one server. Visible strings use Artifact and Document. A bot Markdown send opens as a document in the artifact pane, and the artifact list shows it beside a file artifact.

## Open questions

1. **The removal plan (§7.7).** It needs the owner's confirmation: the 14-day read-only period, archiving the vault instead of deleting it, and leaving the Notion workspaces to the owner.
2. **Notion access.** The owner creates one internal integration per workspace, shares every top-level page with it, and makes one Markdown and CSV export per workspace for the inventory. Is that acceptable for each workspace?
3. **Backups off the machine.** M3 counts a folder on another disk as "backed up". Encrypted upload to off-site storage stays out of M3. Is a second local disk enough for now?
4. **Notion comments.** They are not imported. Should they be?
5. **Size.** The design assumes a few thousand documents and tens of megabytes of text, so Desktop keeps a full copy. A much larger corpus would change the cache to recent documents only.
