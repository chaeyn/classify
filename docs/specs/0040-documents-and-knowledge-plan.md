# 0040 plan. Documents and knowledge

- Status: draft (task list for review)
- Milestone: M3 아티팩트·지식 + 이전
- Issue: [#802](https://github.com/chaeyn/maru/issues/802)
- Related: spec [0040](0040-documents-and-knowledge.md) (the design; section numbers below point there), spec [0035](0035-artifacts.md) (file artifacts, the card, the list), ADR [0016](../adr/0016-documents-in-classify-server.md)

## Goal

Build one artifact model: a file artifact (spec 0035) and a document artifact (spec 0040) share the artifact pane and the artifact list. Each issue is one agent run of about 90 minutes, one branch, and one pull request.

Issues #719 to #725 have shipped. The text under those headings is the record of what landed. Do not open that work again. Plan item 2 replaces the pane kinds in the mapping table of spec 0040 with the artifact pane.

Issues #730 and #731 have landed. The identifiers in that code are the old column of the mapping table in spec 0040, and plan item 1 renames them. Plan item 1 depends on #730 and #731, which have landed. Plan item 1 is the first issue of the remaining artifact work. After it: the pane merge, the Markdown send, New document, and the artifact list. Then the re-filed issues for the closed preview, links, collections, save states, vault import, and Notion import. A new issue is "plan item N". An open issue is its GitHub number.

## Order and dependencies

| Plan item | GitHub | Title | Side | Depends on |
| --- | --- | --- | --- | --- |
|  | #719 | `feat(server): store documents as Yjs state and sync them` | server, protocol | shipped |
|  | #720 | `feat(server): derive links, attachments, and search for documents` | server, protocol | shipped |
|  | #721 | `feat(server): add collections with typed properties and views` | server, protocol | shipped |
|  | #722 | `feat(server): move, trash, and revert documents` | server, protocol | shipped |
|  | #723 | `feat(server): schedule backups and report the backed-up state` | server, protocol | shipped |
|  | #724 | `feat(desktop): keep an offline cache of documents and sync it` | desktop | shipped |
|  | #725 | `feat(desktop): open documents in panes with the CodeMirror editor` | desktop | shipped |
|  | #730 | `feat(server): serve documents over MCP with agent tokens` | server, protocol, plugins | shipped |
|  | #731 | `feat(server): import documents in batches with the missing-items report` | server, protocol | shipped |
| 1 | new | `refactor: rename notes to documents across code, protocol, CLI, and storage` | server, desktop, protocol | #730, #731 |
| 2 | new | `feat(desktop): open files and documents in one artifact pane` | desktop | plan item 1 |
| 3 | new | `feat: store a bot's Markdown send as a document` | server, desktop, protocol | plan item 2 |
| 4 | new | `feat(desktop): add New document` | desktop | plan item 2 |
| 5 | new | `feat: list documents in the artifact list` | desktop, server CLI | plan item 2, plan item 3 |
| 6 | new | `feat(desktop): draw Markdown as a live preview in the document editor` | desktop | plan item 2 |
| 7 | new | `feat(desktop): link, find backlinks, and search documents` | desktop | plan item 2, plan item 5 |
| 8 | new | `feat(desktop): show collections as tables, boards, and lists` | desktop | plan item 2 |
| 9 | new | `feat(desktop): show the save states and agent edits of a document` | desktop | plan item 2 |
| 10 | new | `feat(server): import an Obsidian vault` | server | #731 |
| 11 | new | `feat(server): import Notion pages, blocks, and files through the API` | server | #731 |
| 12 | new | `feat(server): import Notion databases and check the export inventory` | server | plan item 11 |

Parallel work:

- #730 and #731 have landed. Plan item 1 depends on both and can start.
- After plan item 2: plan items 3, 4, 6, 8, and 9 can run at the same time. They touch the send path, the palette, the preview, the collection views, and the save header.
- Plan item 5 waits for plan item 3 so a conversation menu can filter on `conversation`. Plan item 7 waits for plan item 5 because full-text search lives in that list.
- Plan items 10 and 11 can run at the same time after #731. Plan item 12 waits for plan item 11.
- A desktop issue runs against the fake server. Its live check needs the server issues it depends on.

The migration of the owner's own data and the removal of the two connections (spec 0040 §7.7) are owner actions after the import issues, not issues in this plan. Import issues land each item as a document artifact. The artifact list shows it once plan item 5 has shipped, with no extra import work.

## Rules for every issue

- Follow AGENTS.md: run `npm run check` and report the command and the result in the pull request.
- Tests use synthetic documents, vaults, and a fake Notion server only (`Test Person`, `example.com`). No test reads a real vault or calls the real Notion API.
- An issue that adds a dependency updates `THIRD_PARTY_NOTICES.md` with `npm run notices` in the same pull request.
- An issue that changes a contract updates spec 0040, and spec 0035 when the card or the list changes, in the same pull request.
- A visible string uses "artifact", "document", or "collection".
- A server issue changes nothing under `apps/desktop`. A desktop issue changes nothing under `apps/server`. Plan items 1, 3, and 5 are the exception: each one connects protocol, storage, or the list across both apps.
- A desktop issue adds its new states to `STATES` in `scripts/ui-audit.mjs`, runs `npm run ui:audit`, and updates DESIGN.md.
- Each new protocol method gets its `maru` command in the same issue, except the four transport methods of spec 0040 §3.1. #719 to #725 are shipped. Do not reopen them.

## Shipped #719. feat(server): store documents as Yjs state and sync them

**Status.** Shipped as #719. The text below is the record. Do not open this work again.

**Problem.** Maru Server has no place for documents. Clients cannot create, edit, or sync a document, and nothing stores the Yjs updates that offline editing needs.

**Proposal.** The storage and sync core of spec 0040 §2.1, §2.2, §2.3 (title, body, and props only), §3.1 to §3.4.

- One migration creates every table of §2.2 (`documents`, `document_updates`, `document_links`, `document_media`, `document_revisions`, `documents_fts`, `backups`, `mcp_tokens`, `import_runs`), adds `notion` and `obsidian` to `import_sources`, and creates `data.id`. Later issues fill the tables and create none.
- `apps/server/src/documents/`: the store, the document cache (64 documents, 10 idle minutes), push, sync, compaction at 200 updates and in the daily job, and the derive step with one function per derived part. This issue fills `title`, `body`, and `props`.
- Methods `document.list`, `document.create`, `document.sync`, `document.push`, `document.open`, `document.close`. Events `document` and `document.update`. `hello` returns `dataId`.
- The four transport methods join `hello` in the settings-parity exceptions. The read methods join `READ_METHODS`.
- `maru artifact ls / new / cat / write`, with `write` applying a whole body as a diff.
- Adds `yjs`.

**Acceptance criteria.**

- [ ] 1,000 random edits from two simulated clients, with a compaction in the middle, end with both clients and the server holding the same text.
- [ ] A push applied twice changes nothing, and the same `key` returns the same `seq`.
- [ ] `document.update` reaches a connection that opened the document and not one that did not. Every connection receives the stored `document` event.
- [ ] Typing that pushes every 250 ms for 10 seconds stores at most 11 `document` events.
- [ ] A body over 2 MB and a push over 1 MB are refused with the reason.
- [ ] While a move of the main device is locked, `document.push` is refused and `document.sync` answers.
- [ ] Live check: against a daemon in a temporary `MARU_HOME`, `maru artifact new` then `maru artifact write` from one shell while a second WebSocket client has the document open. Pass when the second client's copy equals `maru artifact cat` within 5 seconds.

**Files likely touched.** `apps/server/src/db/schema.ts`, new `apps/server/src/documents/` (store, docs, sync, compact, derive), `apps/server/src/daemon/websocket.ts`, `apps/server/src/daily/daily.ts`, new `apps/server/src/cli/artifact.ts`, `packages/protocol/src/methods.ts`, `packages/protocol/src/events.ts`, `packages/protocol/src/model.ts`, `packages/protocol/src/read-methods.ts`, `packages/protocol/src/settings-parity.ts`, `apps/server/package.json`, `THIRD_PARTY_NOTICES.md`.

**Depends on.** None.

## Shipped #720. feat(server): derive links, attachments, and search for documents

**Status.** Shipped as #720. The text below is the record. Do not open this work again.

**Problem.** A document's body is stored but nothing knows what it links to, which media it holds, or how to find it.

**Proposal.** Spec 0040 §2.3 (links and search parts), §2.4, §2.6, §2.7.

- Parse the body with `@lezer/markdown`. Fill `document_links` (link, embed, unresolved) and `document_media`.
- The daily media cleanup counts `document_media` rows as references.
- `documents_fts` with the `trigram` tokenizer, and `document.search` with the scan for words shorter than three characters and the ranking of §2.7.
- `document.backlinks` with snippets.
- The `[[…]]` resolver that `maru artifact write` and later MCP writes call before they apply a body.
- `maru artifact search` and `maru artifact backlinks`.
- Adds `@lezer/markdown`.

**Acceptance criteria.**

- [ ] A fixed set of bodies yields the expected links, embeds, unresolved links, and media references.
- [ ] Renaming a document keeps id links to it, and an unresolved `[[New title]]` resolves when a document gets that title.
- [ ] The three Korean cases of §2.7 and a two-character query each find their document.
- [ ] Media referenced only by a document survives the daily cleanup.
- [ ] Live check: with 2,000 synthetic documents in a temporary daemon, `maru artifact search` for a three-character word and a two-character word. Pass when both return the right document and the command reports its time, each under 200 ms.

**Files likely touched.** new `apps/server/src/documents/links.ts`, new `apps/server/src/documents/search.ts`, `apps/server/src/documents/derive.ts`, `apps/server/src/daily/retention.ts`, `apps/server/src/media/store.ts`, `apps/server/src/cli/artifact.ts`, `packages/protocol/src/methods.ts`, `apps/server/package.json`, `THIRD_PARTY_NOTICES.md`.

**Depends on.** Shipped #719.

## Shipped #721. feat(server): add collections with typed properties and views

**Status.** Shipped as #721. The text below is the record. Do not open this work again.

**Problem.** Notion databases have nowhere to go. A document has properties but no schema, no relation, and no view.

**Proposal.** Spec 0040 §2.5.

- Derive `schema` and `views` from a collection's document, and check each row's `props` against its collection's schema when deriving (a wrong value is shown as invalid, not dropped).
- Relation edges as `document_links` rows of kind `relation`, and the paired property read in reverse.
- `collection.query` with filters, sorts, limit, and cursor over `json_extract`.
- `maru collection query`.

**Acceptance criteria.**

- [ ] Each property type of the table in §2.5 stores, derives, filters, and sorts.
- [ ] A relation set on one collection shows on the paired property of the other, and removing it removes both.
- [ ] A `snapshot` value is returned read-only with its origin.
- [ ] A query over 3,000 rows with two filters and a sort returns in under 200 ms in a test.
- [ ] Live check: create a collection, three rows, and a board view with `maru artifact` and `maru collection query` in a temporary daemon. Pass when the query grouped by the board's property returns the rows in the right groups.

**Files likely touched.** new `apps/server/src/documents/collections.ts`, `apps/server/src/documents/derive.ts`, `apps/server/src/cli/collection.ts`, `packages/protocol/src/methods.ts`, `packages/protocol/src/model.ts`.

**Depends on.** Shipped #719.

## Shipped #722. feat(server): move, trash, and revert documents

**Status.** Shipped as #722. The text below is the record. Do not open this work again.

**Problem.** Documents cannot be nested, moved, deleted safely, or restored after a bad write.

**Proposal.** Spec 0040 §2.2 (trash), §2.8, §3.5.

- `document.move` with the cycle and collection checks, `document.trash` and `document.restore` for a subtree, and the 30-day purge in the daily job.
- `document_revisions`: the store function that later writers call before an agent, bot, or import write, `document.revisions`, `document.revert` as a diff, and the 30-day trim.
- `maru artifact mv / rm / restore / revisions / revert`.

**Acceptance criteria.**

- [ ] A move into its own subtree, and a row moved out of its collection, are refused with `conflict`.
- [ ] Trash and restore take the subtree. The purge after 30 days removes updates, links, revisions, and media references.
- [ ] A revert keeps typing that came after the reverted write and outside its range.
- [ ] An edit pushed to a trashed document is kept and the document stays in the trash. A push to a purged document answers `not_found`.
- [ ] Live check: in a temporary daemon, write a document, store a revision with `maru artifact write`, type more with a second client, and run `maru artifact revert`. Pass when `maru artifact cat` shows the old text plus the later typing.

**Files likely touched.** new `apps/server/src/documents/tree.ts`, new `apps/server/src/documents/revisions.ts`, `apps/server/src/daily/retention.ts`, `apps/server/src/cli/artifact.ts`, `packages/protocol/src/methods.ts`.

**Depends on.** Shipped #719.

## Shipped #723. feat(server): schedule backups and report the backed-up state

**Status.** Shipped as #723. The text below is the record. Do not open this work again.

**Problem.** `maru backup` runs only by hand, so "Backed up" can never be shown truthfully.

**Proposal.** Spec 0040 §4.1 and the backup line in §4.2.

- `backup.schedule` and `backup.status`, `maru backup schedule` and `maru backup status`.
- The daily run into the folder, the `backups` row with `document_seq`, the `keep` limit, the `backup` event, and a `notice` on failure.
- The same-file-system check, which marks the schedule so that no document shows "Backed up".
- The move check of spec 0038 adds the backup-folder line, and the target's schedule is off after a move.

**Acceptance criteria.**

- [ ] A scheduled run writes an archive that `maru restore` accepts, and a `backups` row whose `document_seq` is the highest `document_updates.seq` in the copy.
- [ ] Only `keep` archives remain.
- [ ] A folder on the data directory's file system is flagged, and `backup.status` says so.
- [ ] A failing folder writes the error and raises one `notice`.
- [ ] Live check: in a temporary daemon with a folder on a second temporary file system (a tmpfs mount, or a test that fakes the device number), run `maru backup schedule --at` one minute ahead. Pass when `maru backup status` shows the run and its document_seq.

**Files likely touched.** `apps/server/src/backup/backup.ts`, new `apps/server/src/backup/schedule.ts`, `apps/server/src/daily/daily.ts`, `apps/server/src/primary/check.ts`, `apps/server/src/cli/run.ts`, `packages/protocol/src/methods.ts`, `packages/protocol/src/events.ts`, `docs/specs/0027-classify-server.md` (§3.2 backup).

**Depends on.** Shipped #719.

## Shipped #724. feat(desktop): keep an offline cache of documents and sync it

**Status.** Shipped as #724. The text below is the record. Do not open this work again.

**Problem.** The app has no documents, and nothing keeps an edit safe while the server is out of reach.

**Proposal.** Spec 0040 §3.2, §3.3, §3.6 on Desktop.

- `apps/desktop/src/main/documents/`: the cache folder keyed by `dataId`, state files written by rename, pending logs with `fsync`, the 250 ms push batching, sync on reconnect in batches of 100, `reset` handling, quarantine, and pending media upload.
- IPC that gives the renderer a document's state and relays updates both ways as `Uint8Array`, and the per-document save state.
- The fake server learns the document methods, so later desktop issues and the UI audit run without a real server.
- Adds `yjs` to the desktop app.

**Acceptance criteria.**

- [ ] An edit made while disconnected survives an app restart and reaches the server after reconnect.
- [ ] Two app instances edit the same document offline and end with the same text after both reconnect.
- [ ] A changed `dataId` moves pending logs to quarantine and pushes nothing.
- [ ] A killed process during a state write leaves the old state file readable.
- [ ] Live check: run the built app against a temporary daemon, create a document with `maru artifact new`, stop the daemon, edit the document through the IPC test hook, start the daemon. Pass when `maru artifact cat` shows the edit.

**Files likely touched.** new `apps/desktop/src/main/documents/` (cache, sync, ipc), `apps/desktop/src/main/server/client.ts`, `apps/desktop/src/main/server/fake-server.ts`, `apps/desktop/src/preload/index.ts`, new `apps/desktop/src/shared/documents.ts`, `apps/desktop/package.json`, `THIRD_PARTY_NOTICES.md`.

**Depends on.** Shipped #719.

## Shipped #725. feat(desktop): open documents in panes with the CodeMirror editor

**Status.** Shipped as #725. The editor, the cache binding, and the home shipped. Plan item 2 replaces the pane kinds in the mapping table of spec 0040 with the artifact pane. Do not open this work again.

**Problem.** There is no screen for documents.

**Proposal.** Spec 0040 §5.1 and the editor core of §5.2.

- The pane kinds in the mapping table of spec 0040, the layout version step, and the palette entries **New document** and **Search documents** with shortcuts checked against `appShortcuts.ts`.
- The documents home: tree with drag to move, **Recent**, **Inbox**, **Trash**.
- The editor: CodeMirror 6, `@codemirror/lang-markdown`, `y-codemirror.next`, the title field, and the properties header for pages.
- Adds the CodeMirror packages and `y-codemirror.next`.

**Acceptance criteria.**

- [ ] A document opens as a tab in the default tab group, moves to its own pane and window, and is restored after an app restart.
- [ ] Typing in one pane shows in a second pane of the same document at once.
- [ ] Moving a document in the tree into its own child shows the server's refusal.
- [ ] `npm run ui:audit` has the empty documents home, the tree, an open document, and the trash. DESIGN.md describes them.
- [ ] Live check: two built app instances paired with one temporary daemon. Pass when a line typed in one appears in the other within 5 seconds (the M3 sync criterion, Desktop to Desktop until Web exists).

**Files likely touched.** `apps/desktop/src/shared/workspace-layout.ts`, new `apps/desktop/src/renderer/artifacts/` (home, editor, tree), `apps/desktop/src/renderer/workspace/workspaceStore.ts`, `apps/desktop/src/renderer/appShortcuts.ts`, `apps/desktop/package.json`, `THIRD_PARTY_NOTICES.md`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Shipped #722 and #724.

## Shipped #730. feat(server): serve documents over MCP with agent tokens

**Status.** Shipped as #730. The endpoint, tokens, plugin, and six tools landed. The identifiers in that code are the old column of the mapping table in spec 0040 §6.3. Plan item 1 renames them. Do not open the endpoint work again. The tools in this record are the document names. They read and write document artifacts. Agents that still call an old vault tool name must switch. There is no alias.

**Problem.** Outside agents still use the knowledge-vault MCP server, and bots cannot read documents.

**Proposal.** Spec 0040 §6.

- The six tools of §6.3 on one handler, with revisions before writes and `[[…]]` resolution. The tool names are `search_documents`, `read_document`, `list_documents`, `write_document`, `edit_document`, and `add_to_inbox`.
- The plugin id is `documents`. The title shown in the app is **Documents**. The skill description shown in the app is "Search documents."
- Streamable HTTP at `/mcp` with the bearer check, the `Origin` check, and audit rows. `maru mcp` over stdio through the socket.
- `mcp_tokens`, `mcp.token.list / add / remove`, `maru mcp token ls / add / rm`. The turn token is refused.
- `plugins/documents/` (`mcp.json`, `classify.json` with effects, and a skill), installed once on the first start after the update that ships it. A user who removes it is not asked again.
- The methods and the command only. Settings → Documents → **Agent access** is a follow-up.

**Acceptance criteria.**

- [ ] Each tool works over stdio and over HTTP against a temporary daemon.
- [ ] A missing, wrong, or revoked token gets 401. A read-only token gets an error on a write. A request with a browser `Origin` is refused.
- [ ] Each write through a token writes an audit row with the token name and a revision.
- [ ] A bot in a test turn finds a document through `connector_search` and reads it with `connector_call`, and a write follows the bot's permission mode.
- [ ] The token is shown once and only its hash is in the database.
- [ ] The installed plugin title is Documents and the skill description is "Search documents."
- [ ] Live check: register the endpoint in a real Claude Code with `claude mcp add` against a temporary daemon (opt-in, as for other real CLI runs). Pass when Claude Code's `search_documents` call returns a synthetic document and its `add_to_inbox` call appears in `maru artifact cat Inbox`.

**Files likely touched.** new `apps/server/src/documents/mcp/` (tools, http, stdio, tokens), `apps/server/src/daemon/http.ts`, new `apps/server/src/cli/mcp.ts`, new `plugins/documents/`, `apps/server/src/plugins/`, `packages/protocol/src/methods.ts`.

**Depends on.** Shipped (#720, #721, and #722).

## Shipped #731. feat(server): import documents in batches with the missing-items report

**Status.** Shipped as #731. The batch import and the missing-items report landed. The identifiers in that code are the old column of the mapping table in spec 0040 §6.3. Plan item 1 renames them. Do not open the import core again. Each imported item is a document artifact.

**Problem.** The two importers need one idempotent write path and one report, or each will count and resolve differently.

**Proposal.** Spec 0040 §7.2, §7.5, §7.6.

- `document.import`: a batch of converted documents with source ids, written in one transaction through `import_sources`, with revisions for changed documents and one `document` event per document at commit.
- `import_runs` with resume, the source root document, link resolution after all items exist, and duplicate detection.
- The report builder (`report.json`, `report.md`, the report document), the plain-text check, and the pass check that prints `PASS` or the failing criteria.
- The reader interface that plan item 10 and plan item 11 implement, with a synthetic test source.
- Each created row has `conversation` and `name` null, so the artifact list shows it on the account-wide list only.

**Acceptance criteria.**

- [ ] A synthetic source imports, and a second run reports zero created and zero updated.
- [ ] A run killed after half its batches resumes and ends with the same documents as an uninterrupted run.
- [ ] A merged duplicate and a possible duplicate each appear in the report as specified.
- [ ] Each pass criterion of §7.6 fails the check when the synthetic source breaks it.
- [ ] An imported page is returned by `document.list` with `conversation` and `name` null.
- [ ] Live check: run the synthetic source through `maru import` in a temporary daemon. Pass when the report document opens and the pass check prints `PASS`.

**Files likely touched.** new `apps/server/src/documents/import/` (core, report, duplicates, plaintext), `apps/server/src/cli/import.ts`, `packages/protocol/src/methods.ts`.

**Depends on.** Shipped (#720, #721, and #722).

## Plan item 1. refactor: rename notes to documents across code, protocol, CLI, and storage

**Problem.** Shipped code, including what #730 and #731 landed, still uses the old names in the mapping table of spec 0040 §6.3. The design names every one of those an artifact or a document. Kinds are file and document.

**Proposal.** Spec 0040 §2.2, §3.1, and §6.3.

- One migration renames each table and column in that mapping table, rewrites a stored address to `maru://document/<id>`, rebuilds `documents_fts`, and keeps every row. There is no alias.
- Protocol methods, events, model types (`documentRecord`, `DocumentRecord`, `documentRevision`, `DOCUMENT_KINDS`), `READ_METHODS`, and the settings-parity list use the new column of that table. `document.sync`, `document.push`, `document.open`, and `document.close` stay on the exception list with `hello`.
- The old command in the mapping table of spec 0040 becomes `maru artifact` subcommands, merged into `apps/server/src/cli/artifact.ts`. There is no alias.
- Move the server module to `apps/server/src/documents/` and the desktop folders to `apps/desktop/src/main/documents/` and `apps/desktop/src/renderer/artifacts/`. Rename the files in the mapping table. The user-data cache folder is `documents/`.
- Update spec 0027 and spec 0013 where they still name the old storage, the old command, or the old panes, using the new names. Do not leave an old name outside the mapping table.
- #730 and #731 have landed before this issue starts, so their files are included.

**Acceptance criteria.**

- [ ] A database created before this migration still returns the same documents after it. `documents_fts` finds a title it found before.
- [ ] An old method name, event name, or `maru` subcommand from the mapping table is rejected. `document.create`, `document.sync`, `document.push`, `document.search`, `document.backlinks`, `document.move`, `document.trash`, and `document.revert` behave as spec 0040.
- [ ] `maru artifact new`, `maru artifact cat`, and `maru artifact ls` work. `maru artifact ls` still prints file artifacts.
- [ ] Settings parity and `READ_METHODS` match spec 0040 §3.1.
- [ ] A search of `apps/server`, `apps/desktop`, `packages/protocol`, and `plugins` finds none of the old names in the mapping table.
- [ ] Live check: in a temporary daemon whose database was copied from before the migration, `maru artifact cat` prints a document that existed before, and `maru artifact write` updates it.

**Files likely touched.** `apps/server/src/db/schema.ts`, `apps/server/src/documents/`, `apps/server/src/cli/artifact.ts`, `apps/desktop/src/main/documents/`, `apps/desktop/src/renderer/artifacts/`, `apps/desktop/src/shared/documents.ts`, `apps/desktop/src/shared/document-tree.ts`, `plugins/documents/`, `packages/protocol/src/methods.ts`, `packages/protocol/src/events.ts`, `packages/protocol/src/model.ts`, `packages/protocol/src/read-methods.ts`, `packages/protocol/src/settings-parity.ts`, `docs/specs/0027-classify-server.md`, `docs/specs/0013-m2-workspace-shell.md`.

**Depends on.** #730 and #731.

## Plan item 2. feat(desktop): open files and documents in one artifact pane

**Problem.** A file artifact opens in a browser pane and a document opens in its own pane kind. The person has two objects for one idea.

**Proposal.** Spec 0035 (two kinds) and spec 0040 §5.1.

- Layout version 4. Pane kind `artifact` with `ref` `file:<maru-artifact URL>`, `doc:<id>`, or `list`.
- On read, a version 3 pane whose kind is an old kind in the mapping table of spec 0040 becomes the new kind in that row. A `browser` pane whose ref is a `maru-artifact:` URL becomes `file:<that URL>`. A web browser pane stays `browser`. An older app reads version 4 as `newer`.
- One pane body. `file:` renders the existing file viewer (`BrowserView`, the artifact guest, Preview, Source, Copy, Save, the error bar). `doc:` renders the CodeMirror editor from #725. `list` renders the home.
- The guest session stays `persist:maru-artifacts`. Guest create, focus, and destroy treat an `artifact` pane with a `file:` ref the way they treat a browser pane today. A document pane has no guest. A web browser pane is unchanged.
- Opening a `ref` that is already shown focuses that pane.
- The list tab reads **Artifacts**. The missing-document line reads "This document is missing." The opening line reads "Opening document…". The home filter reads "Filter documents". The tree heading reads **Documents**. Empty copy says "No documents yet." and "No documents match."
- The file open path and the document open path use the new refs. Update the later-pane row in spec 0013 to the artifact pane.

**Acceptance criteria.**

- [ ] A saved version 3 layout with a document pane, a home pane, and a file-artifact browser pane reopens as three artifact panes with `doc:`, `list`, and `file:` refs, and a web browser pane stays a browser pane.
- [ ] Opening a file artifact and a document focuses the existing pane on the second open.
- [ ] The file branch still sandboxes the page: a request to a host that is not on the list is refused, and Preview, Source, Copy, and Save work.
- [ ] Typing in a document pane shows in a second pane of the same document.
- [ ] Visible strings in this pane, its tab, and its empty states use Artifact, Document, and the sentences in spec 0040 §5.1.
- [ ] `npm run ui:audit` covers the artifact list, an open document, and a file artifact. DESIGN.md describes the pane and version 4.
- [ ] Live check: two built app instances and one temporary daemon. Pass when a line typed in one document pane appears in the other within 5 seconds.

**Files likely touched.** `apps/desktop/src/shared/workspace-layout.ts`, `apps/desktop/src/renderer/workspace/PaneBodies.tsx`, `apps/desktop/src/renderer/workspace/workspaceStore.ts`, `apps/desktop/src/renderer/workspace/paneLabel.ts`, `apps/desktop/src/renderer/workspace/focusPaneContent.ts`, `apps/desktop/src/renderer/artifacts/ArtifactPane.tsx`, `apps/desktop/src/renderer/artifacts/ArtifactsHome.tsx`, `apps/desktop/src/renderer/artifacts/DocumentEditor.tsx`, `apps/desktop/src/renderer/artifacts/commands.ts`, `apps/desktop/src/renderer/artifacts/catalog.ts`, `apps/desktop/src/renderer/artifacts/openArtifact.ts`, `docs/specs/0013-m2-workspace-shell.md`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 1.

## Plan item 3. feat: store a bot's Markdown send as a document

**Problem.** A bot's `.md` file is a file artifact. A later send is another file. The person and the bot are not editing one document.

**Proposal.** Spec 0035, "A document a bot sends", and the `conversation` and `name` columns of spec 0040 §2.2.

- A new migration adds nullable `conversation` and `name` to `documents`, and a unique index on `(conversation, name)` where the row is not trashed. `document.list` rows include both fields. An older app rejects a row that includes them until it is updated, so the app ships before a server that sends them. `PROTOCOL_VERSION` stays 1.
- The bot file post creates or revises the document as spec 0035 says, including NFC names, the UTF-8 and 2 MB checks, trash restore, and the revision author `bot:<id>`. Derived titles and titles written by this path are NFC.
- The attachment schema gains optional `document`. `artifact.list` skips those attachments.
- The chat card for that attachment reads **Document** and opens `doc:<id>`. Any other Markdown attachment reads **Markdown** and opens the read-only `/markdown` page. Document cards show no version line.
- The body-limit message says "a document body is at most 2 MB". The title field normalizes its text to NFC.

**Acceptance criteria.**

- [ ] A bot send of `계획.md` creates one document whose `name` is NFC, and a second send of the same name revises it, preserves a title the person set, and leaves one row.
- [ ] The same name in a second conversation creates a second document. A trashed match is restored and revised. Invalid UTF-8 and a body over 2 MB stay file artifacts, and the send still stores the file.
- [ ] `artifact.list` does not return the document's attachments. A person's Markdown attachment is a file artifact.
- [ ] The document card opens the artifact pane on `doc:<id>`. Save writes the media bytes of that message.
- [ ] A folder send with `index.html` is unchanged.
- [ ] Live check: in a temporary daemon, `maru send --file` twice with the same name, then edit with `maru artifact write` from a second client. Pass when `maru artifact cat` shows the second file's text and `maru artifact revisions` lists the bot's revision.

**Files likely touched.** `apps/server/src/db/schema.ts`, `apps/server/src/media/send.ts`, `apps/server/src/documents/store.ts`, `apps/server/src/documents/derive-title.ts`, `apps/server/src/media/artifact-list.ts`, `packages/protocol/src/model.ts`, `apps/desktop/src/renderer/assistant/Attachments.tsx`, `apps/desktop/src/renderer/artifacts/DocumentEditor.tsx`, `apps/desktop/src/renderer/artifacts/openArtifact.ts`, `docs/specs/0027-classify-server.md`.

**Depends on.** Plan item 2.

## Plan item 4. feat(desktop): add New document

**Problem.** The palette has no command that creates an empty document.

**Proposal.** Spec 0040 §5.1, the **New document** and **Search documents** commands.

- **New document** (⌘⇧N on macOS, Ctrl+Shift+N on Linux and Windows) creates a `page` with an empty title, no parent, no conversation, and no file name, and opens `doc:<id>`.
- The tab, the palette, and the list show **Untitled** while the title is empty. The stored title stays empty.
- **Search documents** (⌘⇧F on macOS, Ctrl+Alt+F on Linux and Windows) opens the artifact list and focuses the title filter. Full-text search is plan item 7.
- The palette lists documents by title. The command titles are **New document** and **Search documents**.

**Acceptance criteria.**

- [ ] The palette shows **New document** and **Search documents**, with those chords.
- [ ] New document creates a row `document.list` returns, opens it in the artifact pane, and a second run creates a second document.
- [ ] An empty title is shown as Untitled and is stored as an empty title.
- [ ] Search documents focuses the filter in the list pane.
- [ ] `npm run ui:audit` has the empty document. DESIGN.md records both commands.
- [ ] Live check: in the built app against a temporary daemon, run New document and type a title. Pass when `maru artifact ls` shows that title.

**Files likely touched.** `apps/desktop/src/renderer/assistant/paletteActions.ts`, `apps/desktop/src/renderer/artifacts/commands.ts`, `apps/desktop/src/renderer/appShortcuts.ts`, `apps/desktop/src/renderer/artifacts/catalog.ts`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 2.

## Plan item 5. feat: list documents in the artifact list

**Problem.** **Open artifact…** and the conversation **Artifacts** menu list only file artifacts. A document has no row there.

**Proposal.** Spec 0035, "A list of artifacts".

- The palette and the conversation menu merge `artifact.list` with documents from the document cache, newest first. The filter compares NFC names and titles. A trashed document is left out.
- The list pane's **Files** section shows that file page. **Documents** keeps the tree, **Recent**, **Inbox**, and **Trash**.
- `maru artifact ls` prints the combined lines from spec 0035. `--conversation` and `--bot` apply to both kinds.
- A document from plan item 3 shows in that conversation's menu. A document from plan item 4 shows on the account-wide list only.

**Acceptance criteria.**

- [ ] Open artifact… shows a file and a document, filters by title, and Enter opens the matching pane.
- [ ] The conversation menu shows that conversation's document and hides a document from another conversation and a trashed document.
- [ ] `maru artifact ls` prints a `document` line and a `file` line, newest first, and prints `no artifacts` when both are empty. `--conversation` omits a document that has no conversation.
- [ ] The list pane headings are Documents, Recent, Inbox, Trash, and Files.
- [ ] `npm run ui:audit` has the mixed list and the conversation menu. DESIGN.md describes them.
- [ ] Live check: against a temporary daemon that has one bot Markdown document and one HTML file, the built app's Open artifact… shows both. Pass when Enter on the document opens the editor.

**Files likely touched.** `apps/desktop/src/renderer/artifacts/openArtifact.ts`, `apps/desktop/src/renderer/artifacts/useArtifactList.ts`, `apps/desktop/src/renderer/artifacts/ChatArtifactsMenu.tsx`, `apps/desktop/src/renderer/assistant/CommandPalette.tsx`, `apps/desktop/src/renderer/artifacts/ArtifactsHome.tsx`, `apps/desktop/src/renderer/artifacts/catalog.ts`, `apps/server/src/cli/artifact.ts`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 2 and plan item 3.

## Plan item 6. feat(desktop): draw Markdown as a live preview in the document editor

Re-filed. #726 is closed. This plan item is the new issue. The preview is part of the document editor inside the artifact pane.

**Problem.** The document editor in the artifact pane shows raw Markdown.

**Proposal.** The live preview of spec 0040 §5.2: marks hidden outside the cursor's line, headings, emphasis, inline code, links as labels, images inline through signed media URLs, task boxes that toggle, rules, quotes, callouts, `<details>` blocks that fold, and tables as a grid. Copy what fits from the reference repository's CodeMirror live preview and record it in `docs/PROVENANCE.md`. A callout is drawn from its Markdown marker, including `> [!info]`. Visible strings use Document.

**Acceptance criteria.**

- [ ] Each element renders outside the cursor's line and shows source on it, in a test per element.
- [ ] A task box click changes `- [ ]` to `- [x]` in the document, and the change syncs.
- [ ] A 2,000-line document scrolls and types with no frame over 50 ms in the desktop performance harness.
- [ ] `npm run ui:audit` has a document with every element in both themes. DESIGN.md describes them.
- [ ] Live check: open a synthetic document with every element in the built app. Pass when the screenshot shows each one drawn.

**Files likely touched.** new `apps/desktop/src/renderer/artifacts/preview/`, `apps/desktop/src/renderer/artifacts/editorView.ts`, `docs/PROVENANCE.md`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 2.

## Plan item 7. feat(desktop): link, find backlinks, and search documents

Re-filed. #727 is closed. This plan item is the new issue. Links and search are part of the artifact pane and the artifact list.

**Problem.** Documents cannot point to each other in the app, and nothing finds a document by its text.

**Proposal.** Spec 0040 §5.2 (links, `[[` completion, paste of files, backlinks) and §5.4.

- `[[` completion over cached titles and aliases with **Create**, id links drawn with the target's title, click and modifier-click, unresolved links with **Create document**.
- Paste and drop of files with the offline media path of #724. A pasted Markdown file stays an attachment of this document.
- **Linked from N documents** below the body.
- Search in the artifact list (plan item 5) with snippets, and title-only search offline with its message. Title compare is NFC.

**Acceptance criteria.**

- [ ] Completing `[[Proj` inserts an id link, and renaming the target updates the drawn label.
- [ ] An image pasted offline shows at once and uploads after reconnect, with the same media id.
- [ ] The backlinks section lists every linking document with a snippet. The heading is **Linked from N documents**.
- [ ] Offline search finds by title and says that full text needs the server.
- [ ] `npm run ui:audit` has completion, backlinks, results, and offline search. DESIGN.md describes them.
- [ ] Live check: in the built app against a temporary daemon with 500 synthetic documents, search a Korean two-character word. Pass when the right document is the first result.

**Files likely touched.** new `apps/desktop/src/renderer/artifacts/links/`, new `apps/desktop/src/renderer/artifacts/search/`, `apps/desktop/src/renderer/artifacts/editorView.ts`, `apps/desktop/src/renderer/artifacts/ArtifactsHome.tsx`, `apps/desktop/src/main/documents/`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 2 and plan item 5.

## Plan item 8. feat(desktop): show collections as tables, boards, and lists

Re-filed. #728 is closed. This plan item is the new issue. A collection opens in the artifact pane.

**Problem.** A collection opens as a page with no rows.

**Proposal.** Spec 0040 §5.3, hosted at `doc:<id>` in the artifact pane: view tabs, table with in-place cell editing, board with drag between groups, list, filter and sort editors stored in the collection's document, **New** with the view's filters applied, the schema editor, and the properties header of a row. The UI says **Collection**.

**Acceptance criteria.**

- [ ] Each property type can be edited in a table cell and in a row's header.
- [ ] Dragging a card on a board changes its `select` value, and the change syncs.
- [ ] A filter changed on one device shows on another.
- [ ] A table of 3,000 rows scrolls with no frame over 50 ms.
- [ ] Opening a collection focuses the artifact pane. Opening a row opens a document tab.
- [ ] `npm run ui:audit` has a table, a board, a list, the filter editor, and an empty collection. DESIGN.md describes them.
- [ ] Live check: in the built app against a temporary daemon, add a row from a board view filtered by status. Pass when `maru collection query` shows the row with that status.

**Files likely touched.** new `apps/desktop/src/renderer/artifacts/collections/`, `apps/desktop/src/renderer/artifacts/ArtifactPane.tsx`, `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 2.

## Plan item 9. feat(desktop): show the save states and agent edits of a document

Re-filed. #729 is closed. This plan item is the new issue. The states sit in the document header of the artifact pane.

**Problem.** The person cannot tell whether a document is only on this computer, on the server, or in a backup, and cannot undo an agent's write.

**Proposal.** Spec 0040 §3.7, §2.8 in the app, and the conflict messages of §3.5: the header state, "Offline, N changes waiting", "Not backed up since", "Backups are on the same disk as the data", the revision line with **Undo**, "Moved to trash on `<device>`" with **Restore**, the **Not saved on server** list with **Export as Markdown**, and the Go back warning text of spec 0038 for documents. Visible strings use Document.

**Acceptance criteria.**

- [ ] With the fake server delaying its answers, the header moves from "Saved on this Mac" to "Saved on server" to "Backed up `<time>`" in that order, and never skips back.
- [ ] A backup folder on the same disk never shows "Backed up".
- [ ] **Undo** on an agent's revision restores the text and keeps later typing.
- [ ] The quarantine list exports a document as a Markdown file.
- [ ] `npm run ui:audit` has every state of the table in §3.7 and each message of §3.5. DESIGN.md describes them.
- [ ] Live check: in the built app against a temporary daemon, write a document, stop the daemon, type, start it, then run `maru backup` through the schedule. Pass when the header shows the three states in order.

**Files likely touched.** new `apps/desktop/src/renderer/artifacts/status/`, `apps/desktop/src/renderer/artifacts/DocumentEditor.tsx`, `apps/desktop/src/main/documents/`, `apps/desktop/src/renderer/assistant/DevicesSettings.tsx` (warning text), `scripts/ui-audit.mjs`, `DESIGN.md`.

**Depends on.** Plan item 2.

## Plan item 10. feat(server): import an Obsidian vault

Re-filed. #732 is closed. This plan item is the new issue. Every imported page is a document artifact (#731).

**Problem.** The vault's documents, front matter, links, and attachments must move with nothing lost.

**Proposal.** Spec 0040 §7.4 as a reader for the core of #731, and `maru import obsidian --label --from [--dry-run]`. Adds `yaml`.

**Acceptance criteria.**

- [ ] A synthetic vault with folders, front matter, aliases, every link form of §7.4, embeds, attachments, an unreferenced file, a `.canvas` file, and a `.obsidian` folder imports, and its report passes.
- [ ] Name resolution follows the order of §7.4, and an ambiguous name is listed.
- [ ] The vault folder's files and modification times are unchanged after the run.
- [ ] Live check: import a synthetic vault of 300 documents into a temporary daemon. Pass when the report prints `PASS` and a second run reports no changes.

**Files likely touched.** new `apps/server/src/documents/import/obsidian.ts`, `apps/server/src/cli/import.ts`, `apps/server/package.json`, `THIRD_PARTY_NOTICES.md`.

**Depends on.** #731.

## Plan item 11. feat(server): import Notion pages, blocks, and files through the API

Re-filed. #733 is closed. This plan item is the new issue. Every imported page is a document artifact (#731).

**Problem.** Notion pages, their blocks, and their hosted files must move before the files' links expire.

**Proposal.** The page half of spec 0040 §7.3, as a reader for the core of #731.

- `maru import notion --label [--dry-run] [--forget]` with the hidden secret prompt and the sealed entry.
- The pinned API version, the request pacing and `Retry-After`, search, recursive block children, and the block mapping table.
- Hosted files downloaded when read. External files kept as links.
- A fake Notion server in tests that returns every mapped block type and an expiring file link.

**Acceptance criteria.**

- [ ] Every row of the block mapping table converts as specified, in a table test.
- [ ] A file link that expires during the run is fetched again from a fresh block read, not failed.
- [ ] The secret is not in an argument list, a log, or the report.
- [ ] A `429` slows the run and loses nothing.
- [ ] Live check: import from the fake Notion server through the CLI into a temporary daemon. Pass when the report's page and attachment counts match the fake server's.

**Files likely touched.** new `apps/server/src/documents/import/notion/` (client, blocks, files), `apps/server/src/cli/import.ts`, `apps/server/src/secrets/store.ts`.

**Depends on.** #731.

## Plan item 12. feat(server): import Notion databases and check the export inventory

Re-filed. #734 is closed. This plan item is the new issue. Each database becomes a collection document, and each row a document artifact (#731).

**Problem.** Notion databases, their properties, and their relations are the hardest part to keep, and the API alone cannot prove that no page was missed.

**Proposal.** The database half of spec 0040 §7.3.

- Data sources to collections, rows, the property mapping, relations through the page property endpoint past 25 items with paired properties, `snapshot` values, and default views.
- `--inventory <export.zip>`: read page ids and titles from the archive's file names, and report every id the API did not return as missing.

**Acceptance criteria.**

- [ ] Every property type of the mapping converts as specified, in a table test.
- [ ] A relation of 30 items keeps all 30 edges, and the paired property shows them.
- [ ] A page in the inventory and not in the API fails the report, and passes after the fake server returns it.
- [ ] Live check: import a fake workspace with two databases related to each other. Pass when the report prints `PASS` and `maru collection query` returns the related rows.

**Files likely touched.** new `apps/server/src/documents/import/notion/` (databases, properties, inventory), `apps/server/src/documents/import/report.ts`.

**Depends on.** Plan item 11.

## Follow-ups that are not in this plan

- Settings → Documents → **Agent access** in the desktop app (spec 0040 §6.2). Until then, tokens are made with `maru mcp token add`.
- The owner's migration and the removal of the two connections (spec 0040 §7.7), after the owner confirms the proposal. Imported items are document artifacts.
- The open questions of spec 0040. They are about removal, Notion access, off-site backup, comments, and size. They do not reopen the artifact model.
