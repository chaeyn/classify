# 0074. Second brain in the vault: layers, ranked search, optional embeddings, background tidying

- Status: accepted
- Date: 2026-12-11
- Issue: [#1683](https://github.com/chaeyn/maru/issues/1683)
- Related: spec [0052](0052-notes-vault.md) (the vault, its index, the notes tools, bot memory in `Maru/<bot name>/`), spec [0062](0062-long-term-memory.md) (items in `facts.md`, capture, recall, the `terms()` ranking), spec [0040](0040-documents-and-knowledge.md) (Maru Documents and their import), spec [0063](0063-token-use.md) (a stable system prompt), spec [0022](0022-required-tools-setup.md) (Setup check), ADR [0021](../adr/0021-notes-in-an-obsidian-vault.md), issue #1658 (usage of every model call)

## Goal

The vault of spec 0052 becomes the person's second brain. Every bot finds a note written weeks ago with `search_documents`, cites its path, and says when it may be stale. A background job keeps the vault tidy with no chat, card, or notification. The person still reads everything in Obsidian. A person who already runs a separate notes stack (a vault, a vector store, an embeddings server, cron batches) can point Maru at that vault and turn the stack off.

## What is weak today

| Area | Today | Weakness |
| --- | --- | --- |
| Search | `NoteIndex.search` (`apps/server/src/vault/note-index.ts`) scans every note in memory for each query word as a substring. Score is 100 per title hit plus the count of body hits. | No term weighting: a common word in a long note outranks a rare word in a short one. Every query reads every body. |
| FTS | `documents_fts` (trigram) indexes Maru Documents in the database (spec 0040). The `notes_fts` table the issue names was dropped by the documents rename. Vault notes are files and are in no FTS table. | Nothing ranks vault notes. A trigram table cannot match a two-letter Korean word: `MATCH '"보안"'` returns 0 rows while `"서버 보안"` returns 1 (measured with `node:sqlite`, FTS5 `trigram`). |
| Layers | A vault is whatever folders the person keeps. | A bot has no short map of the vault, so it searches blind or reads many notes. |
| Bot memory | `Maru/<bot name>/facts.md`, loaded into the system prompt, cut at `FACTS_SOFT_CAP` (12 000 characters, `bots/budget.ts`). | Over the cap the file is cut silently. A change to the file changes the system prompt, which restarts the agent session (spec 0063). |
| Tidying | None in Maru. | Duplicates, broken links, and stale tasks pile up. People who want tidying run their own scripts with their own API key. |
| Boundaries | Every bot reads and writes every note (spec 0052 §4: create and edit run with no approval). | A folder that one bot owns, or one that holds private material, has no protection from the other bots. |

## Scope

| In | Out |
| --- | --- |
| A notes table and an FTS5 table in the server database, kept in step with the vault files | A notes UI in Maru beyond what exists. Obsidian stays the viewer |
| `search_documents` ranked by BM25 with title, alias, and tag weights | Searching Maru Documents (spec 0040) from `search_documents`. `document.search` stays as it is |
| A layered layout the background job keeps: `Home.md`, `Index.md`, `Categories/`, `Notes/`, `raw/` | Moving the person's existing notes into the layout |
| Folder rules in `.maru/vault.json`: private folders, folder owners, local-only sources | A settings screen for any of it |
| A hard cap on `facts.md` and one Facts snapshot per agent session | Moving memory into the database |
| Background tidying: ingest, integrate, lint, each run logged and metered | A routine, chat, card, toast, or notification for tidying |
| Optional semantic search against an embeddings server the person already runs | Shipping or downloading an embedding model. A vector database dependency |
| Moving an existing notes stack and the default vault into one vault, with a comparison | Two-way sync with another notes stack |

## Design

### 1. One vault

There is still one vault per server (spec 0052 §1). The person points Maru at the vault they already keep with `maru vault use <folder>`.

- `maru vault use <folder> --bring` also copies the notes of the current vault into the new one. Each bot's memory follows the switch as in spec 0052 §6. Every other note is copied to the same path. When that path exists with different content, the copy is written as `<name> (from <old vault folder name>).md`. A note with the same bytes at the same path is skipped, so the step can run again. The old vault is left as it is. The copy is one commit with the author `Maru`. Only Markdown notes are copied, plus each memory folder's `.maru-bot` marker so the bot keeps its folder. A folder that contains the current vault, or sits inside it, is refused before anything changes. When the renamed copy exists with other bytes, the next free `<name> (from <old vault folder name> 2).md` is used.
- Maru never deletes a note on its own. Tidying (§5) changes what it reads, never what is stored. A note leaves the vault only through `delete_document` with approval, which moves it to `.trash/`.
- The vault stays plain Markdown with front matter. Task notes keep their front matter (`status`, `date`).

### 2. Layers

The background job keeps these files. A new vault gets them on the first tidy run. An existing vault gets them next to its own folders, and the job never moves the person's notes into them.

| Path | Holds | Written by | Size |
| --- | --- | --- | --- |
| `Home.md` | What the vault is about, the active projects, and where to look first. Always in a bot's context (§4.3) | the job | at most 2 000 characters |
| `Index.md` | The registry: one line per category with its note and a one-line description. Searched first | the job | at most 8 000 characters |
| `Categories/<name>.md` | One note per category, a list of links with a line each | the job | no cap |
| `Notes/` | Notes the job writes from ingest (§5.2) | the job, then anyone | no cap |
| `raw/` | Originals: imports, mail and Drive summaries a connector or routine saved. Never rewritten by Maru | connectors, routines, the person | no cap |
| `Maru/<bot name>/` | Each bot's memory (spec 0052 §6): `facts.md`, `superseded.md`, `profile.md` | the bot | `facts.md` capped (§4.4) |
| `Inbox.md` | Entries from `add_to_inbox` (spec 0052 §3) | anyone | no cap |
| `Review/` | Proposals the job could not apply safely (§5.4) | the job | no cap |
| `.maru/vault.json` | Folder rules (§3) | the person | small |

A note the job owns has `maru: tidy` in its front matter. The job edits such a note only while its `version` is the one the job last wrote (`vault_notes.job_version`, [ADR 0042](../adr/0042-vault-job-owns-by-written-version.md)). Once the person or a bot edits it, the job treats it like any other note and files proposals for it. Reading a note never makes it the job's again.

`Review` and the other folder names can be renamed in `.maru/vault.json` (`folders.review`, `folders.notes`, `folders.categories`, `folders.raw`), so a vault that already has a proposals folder keeps it.

### 3. Folder rules

`.maru/vault.json` is read when the vault opens and each time the watcher sees it change. `.maru/` starts with a dot, so it is skipped by the index (spec 0052 §2). A missing file means no rules, which is today's behavior. A file that does not parse is logged and treated as missing, except that every folder it listed as private stays private until a file parses again.

```json
{
  "folders": { "review": "Review" },
  "owners": { "Projects/Launch": "Chief" },
  "private": { "School/Serving": "Tutor" },
  "localOnlySources": ["gmail/school", "drive/school"]
}
```

A bot is named by its memory folder under `Maru/` (spec 0052 §6). That folder holds `.maru-bot` with the bot's id, so a rename keeps the rule. A name with no folder is logged and matches no bot. A folder rule covers the notes below it in any letter case, because a Mac disk opens `school/x.md` as `School/x.md`. When two rules cover a note, the deeper folder decides.

- **Owners.** A folder with an owner is written only by that bot, the job (§5), and the person (a bearer token, or `maru mcp` with no bot). Any other bot's `write_document`, `edit_document`, `move_document`, `delete_document`, and `daily_note` that writes into that folder (with text, or creating the day's note) is refused with `forbidden` and the message "only <owner> writes here; use add_to_inbox". A folder with no owner works as today.
- **Private.** A private folder is indexed and searchable for its owner bot and for the person. For every other bot it does not exist: `search_documents`, `read_document`, `list_documents` (folders, tags, tasks), backlinks, and link resolution in `read_document` act as if its notes were absent, and a path into it is `not_found`, never `forbidden`, so the name does not leak. A private folder is never sent to a model by the job (§5) and is embedded only when the embeddings server is local (§6).
- **Local-only sources.** A note whose front matter `source` starts with one of `localOnlySources` is kept, indexed, and searchable as usual, but it is embedded only when the embeddings server is local, and the job sends it to a model only as its title and path.
- The rules live in the vault tool layer (`apps/server/src/vault/tools.ts`), which already receives the caller. A bot's `connector_call` adds the bot id in the request `_meta` as `maru/bot`, next to `maru/author`, and only the server sets either. `vault.call` from `maru mcp` without a bot is the person.

### 4. Search and reading

#### 4.1 The index on disk

Two tables in the server database replace the scan. The in-memory `NoteIndex` stays for link resolution, backlinks, and moves (spec 0052 §2, §3.1), and both are updated from the same file read.

```sql
CREATE TABLE vault_notes (
  rowid INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  version TEXT NOT NULL,
  updated TEXT NOT NULL,
  source TEXT,
  owner_job INTEGER NOT NULL DEFAULT 0,
  tidied_version TEXT,
  uses INTEGER NOT NULL DEFAULT 0,
  last_used TEXT
);

CREATE VIRTUAL TABLE vault_fts USING fts5 (
  title,
  aliases,
  tags,
  terms,
  tokenize = 'unicode61 remove_diacritics 2'
);
```

- `terms` is `terms(body)` from `apps/server/src/memory/rank.ts` joined by spaces: lower-cased words, Korean particles and the plural `-들` removed (the vault passes `{ plural: true }`; recall keeps `-들`), a particle after a number or a Latin word dropped (`3의` gives `3`, `API를` gives `api`), and Korean, Chinese, and Japanese words split into pairs of characters. `title` and `aliases` go through the same function. The query goes through it too, so `보안을` finds a note with `보안`, `문제들` finds a note with `문제`, and a two-letter Korean word matches, which the trigram tokenizer cannot do (see "What is weak today"). Recall (spec 0062) and the vault otherwise rank text the same way.
- The rows are keyed by vault path, and `rowid` joins the two tables. The setting `vault.index.root` names the vault the rows belong to. When another vault opens (`vault.use`), both tables are emptied and rebuilt ([ADR 0039](../adr/0039-vault-search-index-in-the-database.md)).
- The setting `vault.index.terms` holds the version of the term rules above. When it differs from the server's version (a release changed `terms()` for the vault), both tables are emptied and rebuilt on open, once, so notes indexed under the old rules are found without being edited. Change the version whenever the vault's term rules change.
- On open, the server walks the files as today and compares each file's `version` with the row. Only changed files are read into FTS, so a restart of a 3 000-note vault does not re-tokenize every note. The watcher updates one row per changed file in one transaction.

#### 4.2 `search_documents`

Arguments and result fields stay as in spec 0052 §3, so connected agents keep working.

- The match is FTS5 over `vault_fts` with the `terms()` of the query joined by `OR`, ranked by `bm25(vault_fts, 10.0, 8.0, 5.0, 1.0)` (title, aliases, tags, body).
- Each query term weighs its BM25 inverse document frequency, and a term found in no note weighs nothing. A result's coverage is the share of the query's total weight it holds.
- The BM25 score is multiplied by the coverage and by the number of query terms the result holds, so a page with every term ranks above pages that share one rare word. A page under `Notes/` has its score multiplied by 1.25, so it ranks above a `raw/` source with a similar match without beating a better match.
- A result must hold at least half of the query's distinct terms, so a long query does not return notes that share one common word. A query of one or two terms needs all of them. In a query of five or more terms a result with at least half of the coverage also passes, so common filler words in a long question do not hide the page about the rare ones, and rare filler words cannot hide a page that holds half of the terms. No term is dropped. A query uses at most its first 16 distinct terms.
- `#tag` words filter as today: a note must have the tag or a child tag. `folder` filters by path prefix.
- The score is then multiplied by `1 + 0.1 × ln(1 + uses)`, so a note bots read often moves up a little but never past a much better match. A tie goes to the newer note.
- Private folders of other bots (§3) are filtered in the same query, before the limit.
- The snippet is cut from the file body around the first matched term, as today.
- Done when a 3 000-note synthetic vault answers in under 100 ms on a new bench script (`npm run bench:vault`, added in step 1), measured as the median of 50 mixed English and Korean queries.

#### 4.3 Home and the read rules

- The system prompt gets a **Vault** section holding the body of `Home.md` (without its front matter), at most 2 000 characters. It is read when an agent session starts and kept for that session (§4.4), so a tidy run does not restart a session.
- The commands text gets these lines, which replace nothing (about 70 tokens): "Notes live in the vault. To answer from them: read Home, then search Index.md, then open at most a few notes. Use at most 6 searches for one question. Cite the note path you used. When a fact comes from a note, say so and say it may be out of date if the note is old."
- A bot that has no notes connector gets neither.

#### 4.4 `facts.md`: a hard cap and one snapshot per session

- The Facts section is read from `facts.md` when an agent session starts and stays the same for that session. A change to the file shows from the next session (after compaction or a restart). Recall (spec 0062) still finds items that are not in the snapshot. A session is one conversation between two compactions: the snapshot is taken on the first model request after the server starts or after a compaction, and recall's "already shown" list reads the same snapshot (`loop/facts-snapshot.ts`).
- Maru's own `write` and `edit` tools refuse a write that would make `facts.md` longer than 12 000 characters (`FACTS_SOFT_CAP` becomes `FACTS_CAP`, the hard cap) with: "facts.md would be N characters, over the 12 000 cap. Move items that are no longer needed to superseded.md or merge them, then write again." A write that does not make an over-cap file longer is allowed, so an over-cap file can be shrunk in steps.
- An engine that writes with its own file tools cannot be stopped. When the watcher sees the file over the cap, the next session's Facts section keeps the newest items as today (spec 0062) and adds one line: "facts.md is over its cap; consolidate it." The file is never cut by Maru.
- Capture (spec 0062) that would cross the cap stores nothing and logs it. The next session carries the line above.

#### 4.5 Usage of notes

- `read_document` by a bot adds 1 to `uses` and sets `last_used`. A read by the person or the job does not count. A search hit alone does not count.
- Ranking (§4.2) and the job (§5.3) read these columns. Nothing deletes on them.

#### 4.6 Query rewrite

The owner's comparison (§7 step 4, issue #1757) found misses of meaning that `terms()` cannot fix, such as a question about checks before starting the AI server and a note titled "preflight". So `search_documents` asks the fast task model for keywords ([ADR 0045](../adr/0045-vault-search-query-rewrite.md)).

- Only when the Fast tier is set (spec 0043). Without it, search makes no model call.
- The prompt is the query without its `#tag` words. Note contents, titles, paths, and private folders (§3) are never sent. A query with no words besides tags makes no call.
- The model answers one line of 2 to 6 keywords. The first non-empty line is used, cut to 200 characters.
- The call has a 3 second timeout and at most 300 output tokens. On a timeout, an error, or an empty answer, search returns the result of the original query alone and the server logs the failure. No toast, no notice in a chat.
- The call runs in parallel with the query embedding (§6). The original and the rewritten terms are each matched with the rules of §4.2 and cut to 50, and the lists, with the vector list when there is one, are merged by reciprocal rank fusion (`k = 60`), then the usage boost and filters of §4.2 apply. A rewrite with the same terms as the query adds no list. Snippets are cut around the first term of either.
- Each call is metered with the usage kind `vault-tidy` and the searching bot (§5.6).

### 5. Background tidying

One server job per vault. It is not a routine: it has no conversation, no run card, no notification, and no entry in any list the person sees. It uses the fast task model (`backgroundTarget`, `apps/server/src/models/tasks.ts`), which may be a subscription account. With no fast model set, ingest and integrate do not run and lint still does.

#### 5.1 When it runs

- Every 30 minutes, and 5 minutes after the server starts, unless a server move is in progress. Lint runs once a day as its own run (`kind: lint`) before the tidy run of that tick.
- One run at a time per vault: a lock row in `vault_runs` with the process id and a start time. A lock older than 30 minutes is taken over ([ADR 0040](../adr/0040-vault-tidy-runs-and-lock.md)).
- A run first finds the work: notes whose `version` differs from `tidied_version`, files under `raw/` with no summary yet, and conversations ready for ingest. Notes in a private folder (§3) and in `Review/` are never work. With no work, the run ends without a model call and logs one line with zero counts.
- Ingest (§5.2) and integrate (§5.3) are steps of the tidy run (`TidyStep` in `apps/server/src/vault/tidy.ts`). A step gets the work, writes through the run's writer, and returns the notes it handled with the version it read. The job sets their `tidied_version`, so a note edited during the run is work again.
- A model call that fails or times out leaves the work for the next run. After 3 failed tidy runs in a row the job waits 1 hour, then 4, then 24, and logs each wait.

#### 5.2 Ingest

- **Raw files.** Each new or changed file under `raw/` (Markdown or text) gets a summary note in `Notes/` with a title, 3 to 10 lines, the tags the model proposes, and `sources:` front matter linking the raw file. The raw file is never changed.
- **Conversations.** A conversation with at least 10 new rows from the person and the bot, idle for 6 hours, gets a summary note in `Notes/Conversations/<bot name>/` with the date, the conversation id in `conversation:` front matter, and the date range of the rows it covers. The same rows that capture (spec 0062) reads, and no others: no Worker transcripts, quick chats, or hidden hand-off rows.
- Text sent to the model and text written to the vault pass the same redaction as stored tool output (`apps/server/src/tools/redact.ts`). The prompt forbids secrets and other people's data beyond what a task needs, as in spec 0004.
- At most 20 items per run, oldest first.
- The step is `ingestStep` in `apps/server/src/vault/ingest.ts`. Raw files are tracked by `tidied_version` and conversations by a cursor in `vault_ingest` ([ADR 0041](../adr/0041-vault-ingest-cursors.md)). Only Markdown files under `raw/` are read for now, because the index holds only notes.
- A raw file in a private folder is never work. A raw file from a local-only source, or one with no body, is marked handled without a model call, since its title and path alone make no summary.
- A changed raw file rewrites its summary in place while the job owns it. Once someone edited the summary, the new text becomes an `edit` proposal.
- Conversations of kind `main`, `briefing`, and `team` are read. A part sent to the model is at most 12 000 characters; the rest waits for the next run.
- An answer that does not parse, or a failed model call, fails the run, so the backoff of §5.1 applies. Each call is metered with the usage kind `vault-tidy` (§5.6).

#### 5.3 Integrate

- Input: the changed notes since the last successful run (§5.1), each as a diff against the text at the last tidied version when git has it (searched in the last 20 commits of the note), else the note clipped to 4 000 characters; `Index.md`; `Home.md`; and the titles and paths of notes that share terms with the changed ones (a search for each changed note's title, at most 40). At most 40 notes per run, oldest first; the rest stay work for the next run. `Home.md`, `Index.md`, and `Categories/` are not sent as changed notes, since their text is already in the input.
- Notes in a private folder are never sent. Local-only notes are sent as title and path only. Related notes with no use and no change in 180 days and no backlinks are left out of the input, never out of the vault. All text sent is redacted like stored tool output.
- Output is JSON: categories (a name, a one-line description, and the notes with a line each), a new `Home.md` or `null`, links to add, and duplicate pairs. A path the input did not hold is dropped. A malformed answer applies nothing and fails the run, so the work stays for the next run and counts toward the backoff (§5.1).
- `Categories/<name>.md` keeps one line per note, `- [[path]]: line`, sorted by path; a run adds or replaces the lines of its notes and keeps the others. `Index.md` keeps one line per category, `- [[Categories/<name>]]: description`. A note the model moves to another category keeps its line in the old one until the person removes it.
- With no fast model set, integrate makes no call and leaves the work as it is.
- The job applies what touches its own files (`Home.md`, `Index.md`, `Categories/`, and `maru: tidy` notes whose version it wrote). Everything else, including every merge of duplicates and every edit to a note the person or a bot wrote, becomes a proposal (§5.4).
- Each written note is checked against its `version` right before the write, as tools do (spec 0052 §3). A note that changed meanwhile turns that change into a proposal.
- After the run every input note gets `tidied_version = version`. A note the job writes keeps its old `tidied_version`, so a summary from ingest (§5.2) is integrate input on the next run.

#### 5.4 Proposals

A proposal is a note in `Review/` named `<date> <short title>.md`, with front matter `maru: proposal`, `target:` (the note or notes), and `kind:` (`merge`, `edit`, `link`, `empty`, `broken-link`). The body says what would change and why, with the proposed text. The person applies it in Obsidian or asks a bot to. The job does not file the same proposal twice while one with the same `kind` and `target` is in `Review/`. A run files at most 20 proposals, so the first lint of a large vault spreads them over several days.

#### 5.5 Lint

No model call.

- Broken links: a link that resolves to nothing. In a job note the job fixes it when exactly one note matches by a case or alias difference. Otherwise it files a `broken-link` proposal.
- Empty notes (no body after front matter) older than 1 day: an `empty` proposal.
- Stale tasks: notes with `status: open` and `date` more than 30 days ago are listed in `Review/Stale tasks.md`, which the job rewrites each day. It is a `maru: tidy` note, so once the person edits it the job leaves it alone.
- Lint skips notes in private folders and in `Review/`, and links to files that are not notes (`![[photo.png]]`).

#### 5.6 Commits, log, and usage

- Each run that writes is one commit with author `Maru` and the message `tidy: 3 notes, 1 proposal` (spec 0052 §5).
- `vault_runs` keeps each run: kind, start, end, items seen, notes written, proposals, input and output tokens, and the error. Rows older than 90 days are removed.
- `maru vault` prints the last run in one line, such as "Last tidy run 2026-12-12 03:00 UTC: 12 notes seen, 1 note written, 2 proposals" (`lastRun` in `vault.status`). Each model call is metered on the account like other background calls (#1658), with the usage kind `vault-tidy` (spec 0076), as is the query rewrite of §4.6.

### 6. Optional semantic search

Off unless the person sets an embeddings server. Nothing is downloaded and no setting appears in the app.

- `maru vault embeddings <url> [--model <name>]` sets `vault.embeddings` in `settings`. `maru vault embeddings off` removes it. The server speaks the OpenAI-compatible `POST <url>/v1/embeddings`.
- The server is **local** when its host is a loopback address, a private range (10/8, 172.16/12, 192.168/16), or the 100.64/10 range that tailnets use. Otherwise it is external. Private folders and local-only sources are embedded only by a local server.
- Notes are split at headings into chunks of at most 1 500 characters. Vectors are stored in `vault_vectors (path, chunk, version, vector BLOB)` as float32 and refreshed in the background, 64 chunks per request, when a note's version changes.
- A query is embedded with a 1.5 second timeout. Vectors are compared by cosine in memory (about 10 000 chunks of 768 numbers is 30 MB). The best 50 notes from vectors and the best 50 from FTS are merged by reciprocal rank fusion (`k = 60`), then the usage boost and filters of §4.2 apply.
- When the server does not answer, search returns the FTS result alone and Setup check shows one line: "Notes semantic search: the embeddings server does not answer; keyword search is used." No toast, no notice in a chat.
- The setting is `{ url, model? }` under `vault.embeddings`. Vectors are tied to the vault, URL, and model they came from: when one changes, they are deleted and the notes embedded again ([ADR 0043](../adr/0043-vault-vectors-in-the-database.md)). The refresh runs every minute and right after `maru vault embeddings`. No API key is sent.
- Folder, tag, and private-folder filters drop notes from both lists before each is cut to 50, so a filter never empties the merged result.
- `maru vault` prints the server, whether it is local, and the line above when it does not answer.
- A vector store the person already runs is not used. Maru keeps its own vectors, so the old store and its ingest scripts can be stopped. The embeddings server alone is reused.

### 7. Moving an existing notes stack

For a person who runs a separate notes stack with its own search command, vector store, and cron batches. Every step can be checked before the next.

1. `maru vault use <their vault> --bring` (§1). The default vault's notes and each bot's memory move in.
2. The index builds on open (§4.1). `maru vault` shows the note count, which must equal the stack's count.
3. If semantic search stays: `maru vault embeddings <url>` with the existing embeddings server.
4. Compare: `node scripts/vault-compare.mjs <file> --vault <folder>` (needs `npm run build` first) reads a JSON file `{ "questions": [{ "question", "expected": ["path.md"] }] }`: questions and the note paths the old stack returned for each (recorded before it is turned off), runs `search_documents`, and prints hits in the top 5 for each. Maru must find at least what the old stack found. The file is private and lives outside the repository. The repository holds a synthetic set of 30 English and Korean questions with 30 invented notes in `apps/server/bench/vault-compare/`. A test runs the same script on it in `npm run check`. The script exits 1 when any expected path is missing from the top 5.
5. Remove the old search command from bot instructions and skills.
6. Stop the cron batches, then the old MCP server. Keep the embeddings server only if step 3 was done. The old vector store can stop.

Maru Documents (spec 0040) are not part of the vault and are not moved. The Notion and Obsidian importers of spec 0040 keep writing Documents.

## Security and approvals

- Private folders (§3) are filtered in the tool layer, so every path to a note (search, read, list, backlinks, links, tasks) goes through one check. They are never sent to the task model, and to an embeddings server only when it is local. The query rewrite (§4.6) sends the query alone.
- The job writes only through the vault with version checks and commits every change. It never moves or deletes a note, so the approvals of spec 0052 §4 are not needed and not bypassed.
- Text the job sends to a model is redacted like stored tool output.
- `vault_runs`, `vault_notes`, `vault_fts`, and `vault_vectors` hold derived data. Losing them costs a rebuild, not a note.

## Implementation plan

Each step is one issue and one PR, ends in a check, and leaves the product working. Steps 1 to 3 come first, so the rules on private material are in place before anything sends notes to a model.

| Step | Change | Check |
| --- | --- | --- |
| 1 | `vault_notes` and `vault_fts`, rebuilt on open by version and kept by the watcher. `search_documents` ranks with BM25 (§4.1, §4.2). ADR for the new tables. `NoteIndex.search` is deleted | Ranking tests (rare word beats common, title beats body, Korean particles and two-letter words, half the terms), bench under 100 ms on 3 000 notes |
| 2 | `.maru/vault.json` with owners and private folders, `maru/bot` in `_meta` (§3) | A test per path: search, read, list by folder, tag, and tasks, backlinks, link resolution, daily note, write, edit, move, delete |
| 3 | `facts.md` hard cap in Maru's file tools and one Facts snapshot per session (§4.4) | Over-cap write refused with the message; prompt identical across turns of one session after the file changes |
| 4 | Usage columns (§4.5), the Vault section and read rules (§4.3), and an empty `Home.md` and `Index.md` written on the first run | Usage counted for bots only; section stable within a session; token test of spec 0063 updated |
| 5 | The job without a model: lock, work finding, lint, proposals, commits, `vault_runs`, `maru vault` line (§5.1, §5.4 to §5.6) | No model call on an unchanged vault; one commit per run; proposals not filed twice |
| 6 | Integrate (§5.3) | Diff-only input; job files applied, others proposed; a note edited during the run becomes a proposal; private notes never in the prompt |
| 7 | Ingest of `raw/` and idle conversations (§5.2) | Summary note with source link; raw unchanged; redaction; batch cap; backoff |
| 8 | Optional embeddings: setting, CLI, vectors, fusion, Setup check line, local rule (§6) | Fusion finds a synonym note FTS misses; server stopped gives FTS results and the line; external server never gets private or local-only notes |
| 9 | `vault use --bring` and `scripts/vault-compare.mjs` with the synthetic set (§1, §7) | Bring is idempotent and keeps both copies on a clash; compare runs in `npm run check` |
| 10 | The owner's move (§7 steps 1 to 6). Operator work, no code | Private comparison passes; old cron and MCP server off |
| 11 | Query rewrite on the fast task model (§4.6), because step 10's comparison showed misses of meaning. ADR for the model call on the search path | A fake model's keywords find a note the query misses; only the query is sent; no call without a fast model; failure or timeout gives the keyword result; private folders stay hidden. Owner's comparison before and after |

## Test plan

All tests use synthetic vaults in temporary folders and synthetic conversations.

- FTS: ranking order, title and tag weights, the half-terms rule, Korean particles and two-letter words, folder and tag filters, rebuild only of changed files, watcher updates.
- Fusion: a note found only by vectors is merged in; with the server stopped search still answers.
- Query rewrite: a note found only by the rewritten keywords is merged in; the prompt holds only the query; no call without a fast model or for a tag-only query; a failing, timed-out, or empty answer gives the keyword result.
- Tidy: no model call when nothing changed; input holds only changed notes; job-owned files applied; edits to other notes and every merge become proposals; a concurrent edit becomes a proposal; lock takeover; backoff.
- Private folders: absent for another bot in every tool, present for the owner and the person, never in a model prompt, never sent to an external embeddings server.
- Owners: another bot's write refused with the inbox hint; the owner, the person, and the job can write.
- `facts.md`: over-cap write refused; snapshot stable for a session; over-cap file from an outside writer gets the line, not a cut.
- Migration: `--bring` copies notes and memory, keeps both on a clash, can run twice, leaves the old vault unchanged.

## Open questions

1. Whether the person's own bearer tokens should see private folders. This spec says yes, because the token is the person's agent.
2. Whether conversation ingest (§5.2) duplicates capture (spec 0062) enough to drop one of them. The comparison set of step 10 should answer it.
3. Whether `Home.md` in every bot's prompt pays for its tokens. Spec 0063's token report measures it in step 4.
