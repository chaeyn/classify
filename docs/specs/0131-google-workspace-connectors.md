# 0131. Google Workspace connectors: Docs, Sheets, Slides, early MCP cut-over, and large results

- Status: accepted (owner approved 2026-12-31)
- Date: 2026-12-31
- Issue: [#2663](https://github.com/chaeyn/classify/issues/2663)
- Related: spec [0046](0046-google-mcp-gateway.md) (Google Workspace MCP), spec [0028](0028-connectors.md) §3 and §4.1 (plugins, catalog, OAuth sign-in), ADR [0019](../adr/0019-google-workspace-mcp.md), ADR [0027](../adr/0027-google-gateway-invite-only.md)

## Problem

The gateway connectors (`gmail`, `calendar`, `drive`) read a limited set of fields over Google REST APIs. A bot can find a file, read its metadata, and change sharing, but it cannot read or edit a Google Doc, list or answer comments, upload or convert a document, move or rename files, or export a Doc with its images to DOCX or PDF. People fall back to enabling REST APIs in their own Google Cloud project and running command line tools outside Classify.

Google's terms for AI tools require agents to use Google's own Workspace MCP servers instead of calling the REST APIs from 2027-02-01. Those servers already exist for Docs, Sheets, Slides, Drive, Gmail, and Calendar. The repository builds the MCP path for three of them (`gmail-mcp`, `calendar-mcp`, `drive-mcp`) behind `GOOGLE_MCP_ENABLED = false`, and has no catalog plugins for Docs, Sheets, or Slides.

Two more limits block the work:

- A connector tool result is wrapped and cut at 40,000 characters (`RESULT_LIMIT` in `apps/server/src/tools/connector.ts`). A large document as JSON or a base64 export cannot reach the model whole.
- Gmail attachments are saved under the bot folder, but Drive exports, Docs JSON, and other large Workspace results have no file path.

## Goal

Turn on Google Workspace MCP for all six products from the next release, add the official Docs, Sheets, and Slides connectors with tools, effects, and skills, and store large Workspace results in the bot folder so a bot can work on large documents and exports. Keep every stored copy under the 30-day Workspace retention rule. After phase 2, sensitive Drive actions (comment replies and thread resolution, sharing, access requests, revision uploads) work through Google's `/mcp/v1` toolset with Classify's own approval cards.

## Owner decisions (2026-12-31)

1. **All six products on.** `GOOGLE_MCP_ENABLED` becomes `true` in the next release instead of February 2027. This includes the default Google client at build time, the server and app releases, and the 30-day Workspace data removal. The gateway connectors stay until 2027-02-01 as spec [0046](0046-google-mcp-gateway.md) describes.
2. **Docs, Sheets, and Slides in phase 1.** The catalog gains `google-docs`, `google-sheets`, and `google-slides`, each with its `-mcp` connector on Google's `/mcp/v1self` endpoint and a skill. Existing Google plugins keep their gateway connectors beside the `-mcp` ones.
3. **Phase 2 is official MCP form mode elicitation.** Comment replies and thread resolution, sharing, access requests, and revision uploads come from Drive's `/mcp/v1` toolset once the MCP client and the desktop can show elicitation requests and return answers. No temporary REST tools are added to the gateway.

## Scope

| In (phase 1) | Out |
| --- | --- |
| Switch on Google MCP; register Docs, Sheets, Slides plugins, tool effects, skills, catalog entries, icons | MCP form mode elicitation and Drive `/mcp/v1` (phase 2) |
| Save Drive downloads and oversized Workspace tool results to the bot folder | Gmail, Calendar, Chat, Tasks, or People on `/mcp/v1` (later follow-ups) |
| 30-day cleanup for the new saved files | Writing images into a Doc from the bot folder (Docs needs a public image URL) |
| Live verification with a real Google account | Google Drive Picker or other interactive consent inside the tool call |

## Endpoints and tools

The three new connectors use Google's self-mode endpoint, like the existing three. The sign-in module (`packages/sign-in/src/google.ts`) already knows the hosts and scopes of Docs, Sheets, and Slides, and the desktop URL check (`apps/desktop/src/shared/google-workspace.ts`) already accepts them.

| Plugin | Connector | URL | Read tools | Write tools |
| --- | --- | --- | --- | --- |
| `google-docs` | `docs-mcp` | `https://docsmcp.googleapis.com/mcp/v1self` | `read_doc` | `update_doc` |
| `google-sheets` | `sheets-mcp` | `https://sheetsmcp.googleapis.com/mcp/v1self` | `get_values`, `get_spreadsheet` | `update_spreadsheet`, `update_values`, `update_formulas`, `insert_dimension`, `copy_sheet_to_another_spreadsheet`, `batch_clear_values`, `append_values` |
| `google-slides` | `slides-mcp` | `https://slidesmcp.googleapis.com/mcp/v1self` | `read_presentation`, `read_slide_page`, `read_slide_page_thumbnail` | `update_presentation` |

What the tools cover, from the published references and an unauthenticated `tools/list` on 2026-12-31:

- **Docs.** `read_doc` is `documents.get` with `commentsIncluded` and `suggestionsViewMode`. `update_doc` is `documents.batchUpdate`: `insertText`, `deleteContentRange`, `replaceAllText`, `updateTextStyle`, `updateParagraphStyle`, `updateTable*`, `insertInlineImage`, `replaceImage`, headers, footers, footnotes, named ranges, and section styles. Text edits keep existing formatting, images, and comments in place because only the named ranges change. Indices are UTF-16 code units from the document JSON. `insertInlineImage` and `replaceImage` need a publicly reachable image URI (Docs REST API rule), so a bot folder image cannot be inserted directly in phase 1.
- **Drive.** `create_file` uploads `textContent` or `base64Content` with `contentMimeType` and `parentId`; `text/markdown` converts to a Google Doc by default, and other supported types convert to Sheets or Slides unless `disableConversionToGoogleType` is set. `update_file` changes `title` and `parentId` (move) and file properties; `copy_file` copies with an optional new title and folder; `download_file_content` exports Google files to `exportMimeType` (for example PDF or DOCX) or downloads the file, base64 encoded; `read_file_content` returns a natural-language text representation and, with `includeComments`, inlined comments; `search_files`, `list_recent_files`, `get_file_metadata`, `get_file_permissions`, `get_shared_drive_metadata`, and `list_file_revisions` read.
- **Sheets.** Range reads and writes, formula and value appends, dimension inserts, full `spreadsheets.batchUpdate` requests, clearing ranges, and copying a sheet to another spreadsheet. Creating a spreadsheet uses Drive `create_file`.
- **Slides.** Read the presentation, one page, or a page thumbnail URL; apply `presentations.batchUpdate` requests. Creating a presentation uses Drive `create_file`.
- **Comments.** Phase 1 reads comments and threads through Docs `read_doc(commentsIncluded: true)` or Drive `read_file_content(includeComments: true)`. Reply and resolve are phase 2 (`add_comment_reply`, `resolve_comment_thread` on Drive `/mcp/v1`).

### Tool effects

- The read tools above keep effect `read`.
- `update_doc`, all Sheets write tools, and `update_presentation` take effect `write`, so Classify shows its write approval card before a call as for other connectors.
- `read_slide_page_thumbnail` is `read`; it returns a URL, not bytes.
- Phase 2 Drive v1 tools: `list_shared_drives` is `read`; `upload_file_revision` and `resolve_comment_thread` are `write`; `add_comment_reply` is `send` (the reply is visible to other people, so it uses a draft card like `respond_to_event`); `share_file` and `request_access` are `send` with a draft card that names the file and who gets access or is asked.

### Catalog plugins and skills

- `catalog/google-docs`, `catalog/google-sheets`, and `catalog/google-slides` each hold `plugin.json` (version `1.0.0`), `mcp.json`, `classify.json`, and `skills/<plugin>/SKILL.md`. Each plugin has one connector (`docs-mcp`, `sheets-mcp`, `slides-mcp`), `auth: oauth`, no key fields, guidelines, and the tool rules above. There is no gateway connector for these three products.
- `catalog.json` adds the three entries with `icon` `google-docs`, `google-sheets`, and `google-slides`, category `productivity`, developer `Classify`, and the product's public website, recommended beside Drive.
- `gmail`, `google-calendar`, and `google-drive` bump their versions because their skills change: the "switch is off until February 2027" note is replaced by the switch-on state, the gateway connectors are described as kept only until 2027-02-01, and the `drive-mcp` tool notes cover upload and conversion, move and rename, copy, export, and comments by read.
- `GOOGLE_MCP_CONNECTORS` grows to include `docs-mcp`, `sheets-mcp`, and `slides-mcp` in addition to `gmail-mcp`, `calendar-mcp`, and `drive-mcp`, so the switch-off filter still covers every Google MCP connector if someone sets the switch off in a fork. With the switch on, `readPlugin` lists all of them.
- Desktop store entries and Connect apps rows show the three new plugins. They have no Gateway URL field because they have no gateway connector; Connect apps signs in through the `-mcp` connector with the default or own client. The shared `GOOGLE_GATEWAY_PLUGINS` mapping in `apps/desktop/src/renderer/assistant/connect-apps.ts` needs no gateway product for them.

## Sign-in and scopes

The scopes come from `packages/sign-in/src/google.ts` as Google lists them, plus `openid`, `email`, and `profile`:

| Product | Scopes under `https://www.googleapis.com/auth/` |
| --- | --- |
| Docs | `drive.readonly`, `drive.file`, `documents.readonly`, `documents` |
| Sheets | `drive.readonly`, `drive.file`, `spreadsheets.readonly`, `spreadsheets` |
| Slides | `drive.readonly`, `drive.file`, `presentations.readonly`, `presentations` |

- One default Desktop client (the Maru project's agentic client) serves all six products and every Google account, as spec [0046](0046-google-mcp-gateway.md) describes. The Google Cloud consent screen must list the Docs, Sheets, and Slides scopes beside the existing Gmail, Calendar, and Drive ones (owner step).
- A person adds an account per plugin as usual; the same client works for one account across all six plugins, and the account label (part before `@`) is the same on each.
- `GOOGLE_PERSONAL_CLIENT_URL` in the sign-in module enables `ws` and `wsmcp`; verify that a personal-mode client created from that link can enable the Docs, Sheets, and Slides MCP scopes and servers, and update the link if Google requires product-specific API enablement.
- The gateway connectors stay signed in until the cut-over. Existing accounts can keep using `drive`, `gmail`, and `calendar` while adding the `-mcp` connections on the same accounts.

## Large results and retention

The 40,000-character result limit protects the model context. Two Workspace result shapes cannot fit through it, and both are saved as files under the bot folder instead, like Gmail attachments in `apps/server/src/connectors/mail-attachments.ts`.

### Saved files

- A Drive `download_file_content` result carries the file or export as base64 (a large document's DOCX or PDF export can be several megabytes). For a Workspace connector with a bot folder, the server decodes the bytes and writes them under `<bot folder>/attachments/<connector>/<connection label>/<fileId>/<name>`, then replaces the base64 in the stored result with `file`, `path`, `size`, and the export MIME type. The file name comes from the call's `exportMimeType` or the payload's name, sanitized the same way Gmail attachment names are (last path part, NFC, control and reserved characters replaced, at most 150 bytes); an unknown type gets a neutral extension. The base64 is never kept in the stored result.
- The same 20 MB limit as attachments applies (`CONNECTOR_FILE_LIMIT` / attachment limit). A larger export is refused with the size and the limit before writing, and no partial file is left. A link in the way is refused; files are written `0600` without following links, in directories with the usual daemon mode.
- Without a bot folder the call has no place to save; the result reports an error and the base64 is not returned to the model.
- Oversized text or JSON results from a Workspace connector (for example `read_doc` on a document with hundreds of thousands of characters, `read_file_content`, `get_spreadsheet`, or a large `search_files` page) no longer get cut mid-JSON. When the wrapped body would exceed the limit, the server writes the full unwrapped result to `<bot folder>/attachments/<connector>/<connection label>/results/<tool>-<random>.json` (and a `.txt` file when the result is plain text), and returns a short object with `file`, `path`, `size`, `characters`, and a short head preview, plus a note that the rest is in the file. The bot reads it with its shell tools (`head`, `grep`, `jq`) or `maru doc text` for DOCX, PDF, and other documents.
- All saved files live under the bot folder and never in the data directory or outside the folder.

### Retention

- The daily 04:00 job that removes saved Gmail attachments and old Workspace results also removes these files older than 29 days, under the same `googleMcpEnabled()` gate (spec [0046](0046-google-mcp-gateway.md) §Data from Workspace). Empty directories are removed.
- Signing out or removing a connection or connector removes the saved files of that connection's address (`attachments/<connector>/<label>/`) at once where the address is known, beside the existing message-result removal.

## Phase 2: MCP form mode elicitation and Drive `/mcp/v1`

Drive's `/mcp/v1` toolset is a superset of `/mcp/v1self` for hosts that can answer MCP form mode elicitation: it adds `add_comment_reply`, `resolve_comment_thread`, `share_file`, `request_access`, `upload_file_revision`, and `list_shared_drives`. Google asks the person to confirm a sensitive action through a form elicitation request inside the tool call; Classify's MCP client currently declares `inputRequired.autoFulfill: false` and has no handler for it, so the connection stays on `/mcp/v1self`.

- **Server.** The MCP client handles an elicitation request during `tools/call`: it stores a pending request (tool, connection, schema, message, requested schema) and ends the step with a form card that the person accepts, declines, or cancels. The answer returns to the waiting MCP call, which either continues the tool or ends with Google's refusal. The request times out and is cleaned up on cancel, turn stop, or disconnect. Classify's own write approval stays in front of the call; the elicitation form is Google's confirmation inside it.
- **Connector.** `drive-mcp` moves to `https://drivemcp.googleapis.com/mcp/v1` once elicitation is supported, with the new tool effects above. Existing connections on `/mcp/v1self` are re-listed or moved on the next daemon start; whether the saved OAuth grant stays valid across the path change is checked live (the resource URL is part of the grant), and a connection that needs a new sign-in says so.
- **Desktop.** `ElicitationCard` renders the server's message and requested fields in the conversation or approval area, with Accept, Decline, and Cancel; required fields are checked before sending. The answer goes back through the server as the MCP elicitation result.
- **Not in phase 2.** Gmail and Calendar moving to `/mcp/v1`, Chat, Tasks, and People plugins.

## UI

Phase 1 desktop and web changes, separated from the server work:

- Store and Connect apps show Google Docs, Sheets, and Slides with titles, summaries, descriptions, and recommended placement. Google Docs/Sheets/Slides marks are added in the same public-domain trace style as the existing Google icons, with `NOTICE.md` updated and `mark-source` mappings and tests.
- Connect apps details for Docs, Sheets, and Slides show the unverified-app note, the "Use my own Google client" switch and guide, and the sign-in button through the `-mcp` connector. There is no Gateway URL field.
- Settings > Connectors lists the new connectors and their connections like the existing `-mcp` connectors.

## Rollout

1. Repository secrets `MARU_GOOGLE_CLIENT_ID` and `MARU_GOOGLE_CLIENT_SECRET` are set (owner). The desktop build fills `packages/sign-in/src/google-client.ts`; without both values the build uses the person's own client.
2. Release the desktop app and the server pack. On the first daemon start, the in-place catalog update installs whichever of the six Google catalog plugins are missing and updates installed ones to the shipped versions; existing gateway connections stay signed in. The 30-day removal job starts running once `googleMcpEnabled()` is true.
3. Deploy the gateway Worker once so its Google routes answer `410` from 2027-02-01; before that date it serves as today.
4. Owner connects Gmail, Calendar, Drive, Docs, Sheets, and Slides on the MCP connectors (default client one click, or own client), checks that tools load, and completes the live verification below.
5. Before 2027-02-01, move remaining gateway accounts to the `-mcp` connectors and sign the gateway connections out as spec [0046](0046-google-mcp-gateway.md) describes. In February 2027 deploy the Worker again if needed and remove the gateway connectors, tools, and Worker Google code in one pull request.

## Test plan

- **Catalog and plugins.** `catalog-versions.test.ts` passes with the new plugins and bumped versions; `plugins.test.ts` checks the three new plugins' connectors, URLs, auth, tool rules, skills, and icons from `classify.json`; `readPlugin` lists Docs, Sheets, and Slides connectors with the switch on and drops them with a test switch off; the `google` split migration leaves the new plugins alone.
- **Large results.** Unit tests with fake tool results: `download_file_content` base64 becomes a saved file with `file`, `path`, `size`, and export type; an oversized export is refused with the size and limit and leaves no file; a result with no bot folder reports the error; an oversized Docs JSON spills to a JSON file and returns the path, size, characters, and preview; a link in the way is refused; names are sanitized; the stored result never contains the base64. Daily cleanup removes files older than 29 days and keeps newer ones and works only when the switch is on; sign-out removes that connection's files.
- **Store and Connect apps.** Desktop tests cover the three catalog rows, their icons, Connect apps detail without a Gateway URL field, one-click and own-client sign-in on `-mcp`, and the updated Google workspace URL checks; UI audit covers the store and Connect apps screens.
- **Live verification** with a real Google account (owner): connect Docs, Sheets, Slides (one-click default client and own client); read a large collaborative document with embedded images and unresolved comments through `read_doc` with comments and through the spilled file; make a position-specific text edit with `update_doc` and confirm formatting, images, and comments remain; list comments; export the document to DOCX and PDF with `download_file_content` and check the saved file opens with images; upload a markdown file with `create_file` and confirm it converts to a Google Doc; move, rename, and copy a file with `update_file` and `copy_file`; create and edit a spreadsheet and a presentation; confirm Gmail, Calendar, and Drive gateway connections still work beside the MCP ones.

## Open questions

- Whether `drive.file`, the only write scope Google lists for Drive MCP, lets `update_file` move or rename a pre-existing shared file and `copy_file`/`create_file` into a shared folder. If Google refuses, document the limit and keep Docs editing (which uses the `documents` scope) and exports working; do not add broader scopes without an owner decision.
- Whether the default Desktop client works on `docsmcp`, `sheetsmcp`, and `slidesmcp` without enabling extra APIs in the Maru Google Cloud project, and what the personal-mode quick-setup link must list.
- How a large `download_file_content` result behaves inside the MCP result limits (a multi-megabyte base64 string in one JSON text block); if Google's server or the client refuses it, split the export by using `revisionId`/smaller ranges or raise the transport bound after measuring.
- Whether existing `drive-mcp` connections keep their grant when the connector moves to `/mcp/v1` in phase 2, or need a new sign-in.

## Non-goals

This spec does not add Chat, Tasks, or People plugins, does not add temporary gateway REST tools for comments or sharing, does not add Gmail or Calendar v1 tools, does not change the gateway Worker's behaviour before 2027-02-01, and does not insert bot-folder images into Google Docs.
