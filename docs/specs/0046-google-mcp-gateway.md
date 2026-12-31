# 0046. Google Workspace MCP

- Status: accepted; Google Workspace MCP is switched on from 2026-12-31 (owner decision), with Docs, Sheets, and Slides added by spec [0131](0131-google-workspace-connectors.md); the gateway connectors stay until 2027-02-01
- Date: 2026-12-02 (first version 2026-11-25, as the Google MCP gateway; reworked 2026-11-27 and 2026-11-28 after the owner's live test; gateway access 2026-12-02; switched on early 2026-12-31)
- Issues: #847, #1012, #1058, #1347, #2663

## Goal

Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, and Google Slides connect from the catalog straight to Google's own remote Workspace MCP servers. Until 2027-02-01 the existing connections through Maru's gateway (`workers/google-mcp`, over Google's REST APIs) keep working for Gmail, Calendar, and Drive beside them, so nobody is signed out by the update. From 2027-02-01 the gateway's Google routes are retired and Maru no longer calls Google's REST APIs for an agent. Maru keeps data it gets from Workspace for at most 30 days and deletes it when the person disconnects. Several Google accounts per connector keep working (#1012).

## Switched on (owner decision 2026-12-31)

The Google MCP path is built and tested and ships active from the next release, ahead of the February 2027 cut-over. One switch controls it: `GOOGLE_MCP_ENABLED` in `packages/protocol/src/google-mcp.ts`, `true` in this release. The server, the desktop app, the desktop's sign-in, and the build script read it through `googleMcpEnabled()`. `MARU_GOOGLE_MCP=1` in the environment still turns it on for a test or a dev server; the desktop renderer has no environment and follows the constant.

With the switch on:

- `readPlugin` lists the `-mcp` connectors of the six Google plugins: `gmail-mcp`, `calendar-mcp`, and `drive-mcp` beside the gateway connectors, and `docs-mcp`, `sheets-mcp`, and `slides-mcp` in the new `google-docs`, `google-sheets`, and `google-slides` plugins that spec [0131](0131-google-workspace-connectors.md) adds. Every MCP connector is on a `*.googleapis.com` URL. If the switch is off in a fork, it drops all six `-mcp` connectors and the plugin hash carries a marker so turning it on later re-runs the in-place update.
- The desktop shows the unverified-app note, the "Use my own Google client" switch, and the client guide; Connect apps connects Gmail, Calendar, and Drive through the `-mcp` connector when the Gateway URL field is empty, and Docs, Sheets, and Slides only through their `-mcp` connectors.
- `scripts/google-client.mjs` writes the default client when `MARU_GOOGLE_CLIENT_ID` and `MARU_GOOGLE_CLIENT_SECRET` are set; the desktop build workflows need both secrets.
- The 30-day removal of Workspace data (see [Data from Workspace](#data-from-workspace)) runs, and the daily job also removes saved Drive files and spilled results older than 29 days (spec [0131](0131-google-workspace-connectors.md)).
- `maru-brief` prefers the `-mcp` connections of mail and calendar.
- The gateway Worker's retirement code (Google routes answer `410` from 2027-02-01) is deployed, so the gateway keeps serving until that date and then answers `410`.

Always active, whatever the switch says, because they fix today's problems:

- Gmail bodies as readable plain text in the server's connector result path (`apps/server/src/connectors/google-mail.ts`), including the raw payloads the deployed gateway returns.
- `gwscli` runs with stdin closed and fails at once on a question; the sending-account check fails closed (`maru-mail-send`).
- `maru-brief` reads Google mail and calendar through Maru's connections, not through `gwscli`.

### Rollout with the switch on

1. Set the repository secrets `MARU_GOOGLE_CLIENT_ID` and `MARU_GOOGLE_CLIENT_SECRET` to Maru's Desktop agentic client ([Owner steps](#owner-steps) 1). The consent screen lists the Gmail, Calendar, Drive, Docs, Sheets, and Slides scopes.
2. Release the desktop app and the server pack. On the first daemon start the in-place update adds the `-mcp` connectors beside the gateway ones and installs the Docs, Sheets, and Slides plugins.
3. Deploy the gateway Worker (`workers/google-mcp`), so its Google routes retire on 2027-02-01 and its readable bodies go live.
4. Connect accounts on the MCP connectors and run the live verification in spec [0131](0131-google-workspace-connectors.md).

The rest of this spec describes the path as it works once switched on.

## Why

Google's pages, read 2026-11-27:

- [Announcement](https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html): Workspace MCP servers and the Workspace CLI are generally available. From 2027-02-01 an AI agent must use them instead of calling the REST APIs.
- [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools), effective 2027-02-01. §1: an AI agent or harness uses Google MCP, and must not work around it or present itself as a non-agent. §2: no long-term storage of data fetched from Workspace; technical information derived from it (embeddings, indexes, caches) is kept at most 30 days.
- [Quotas and pricing](https://developers.google.com/workspace/guides/quota-pricing): from 2027-02-01 an AI agent that calls REST directly gets the Standard tier quota whatever its tier.
- [Configure the MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers): the endpoints, scopes, personal mode, and the "Use this client for an AI-powered agent" setting (`is_agentic`).
- [Workspace CLI](https://developers.google.com/workspace/guides/workspace-cli): `gwscli`, for agents in a terminal.

The first version of this spec assumed Google had no remote MCP server for a personal account. That is no longer true, and the gateway calls REST for an agent, which the addendum forbids from 2027-02-01.

## Endpoints

Maru uses the `/mcp/v1self` path of each server except Drive, which uses `/mcp/v1` now that the MCP client answers form elicitation (spec [0131](0131-google-workspace-connectors.md) Phase 2). On `/mcp/v1`, Google asks the person to confirm a sensitive action through MCP form elicitation; `/mcp/v1self` serves the same tools without those sensitive ones, and Maru's own approvals apply to every write.

| Connector | URL | Scopes Maru asks for (under `https://www.googleapis.com/auth/`), plus `openid` and `email` |
| --- | --- | --- |
| `gmail-mcp` | `https://gmailmcp.googleapis.com/mcp/v1self` | `gmail.readonly`, `gmail.compose`, `gmail.modify` |
| `calendar-mcp` | `https://calendarmcp.googleapis.com/mcp/v1self` | `calendar.calendarlist.readonly`, `calendar.events.freebusy`, `calendar.events.readonly`, `calendar.events` |
| `drive-mcp` | `https://drivemcp.googleapis.com/mcp/v1` | `drive.readonly`, `drive.file` |
| `docs-mcp` | `https://docsmcp.googleapis.com/mcp/v1self` | `drive.readonly`, `drive.file`, `documents.readonly`, `documents` |
| `sheets-mcp` | `https://sheetsmcp.googleapis.com/mcp/v1self` | `drive.readonly`, `drive.file`, `spreadsheets.readonly`, `spreadsheets` |
| `slides-mcp` | `https://slidesmcp.googleapis.com/mcp/v1self` | `drive.readonly`, `drive.file`, `presentations.readonly`, `presentations` |

The sign-in module (`packages/sign-in/src/google.ts`) also knows Docs, Sheets, Slides, Chat, Tasks, and People (`docsmcp`, `sheetsmcp`, `slidesmcp`, `chatmcp`, `tasksmcp`, and `people.googleapis.com`) with the scopes Google lists. Docs, Sheets, and Slides are in the catalog through spec [0131](0131-google-workspace-connectors.md) with their own plugins; Chat, Tasks, and People are still not.

## Sign-in

What Google publishes (read 2026-11-27 from the well-known documents):

- Each server's protected resource metadata names `https://accounts.google.com/` as its authorization server. The authorization server metadata has the issuer `https://accounts.google.com`, `S256`, the `iss` callback parameter, and `client_secret_post` and `client_secret_basic` token authentication.
- It has no `registration_endpoint` and no `client_id_metadata_document_supported`. Maru's client metadata document and dynamic registration are both unavailable, so a sign-in needs a client id that Google issued.

### Default: one click with Maru's client (owner decision 2026-11-28)

- The Maru project registers one Google OAuth client: application type Desktop app, with "Use this client for an AI-powered agent". Its client id and client secret ship in the app and in the server pack.
- **Where the values come from.** `packages/sign-in/src/google-client.ts` holds `GOOGLE_CLIENT` with empty strings in the repository. The desktop build workflows run `node scripts/google-client.mjs` before packaging; it reads `MARU_GOOGLE_CLIENT_ID` and `MARU_GOOGLE_CLIENT_SECRET` (repository secrets of the same names) and writes them into that file in the build checkout only. With either value empty, it writes nothing. At run time the same two environment variables override the file, for a local test.
- **A Desktop client secret is not confidential.** Google treats an installed (Desktop) application as a public client: its secret cannot be kept secret once shipped, and Google's own documentation says so. Security rests on PKCE, the loopback redirect, and the person's consent, not on the secret. Shipping it in the app is therefore fine. It is still not committed to the repository, so forks and dev builds do not present Maru's client.
- **Sign-in.** For a connector on Google's Workspace MCP servers with no typed client, `signInConnector` uses the default client: one click, the system browser, no fields. Reconnecting a connection that already uses the default client id gets the default secret too. A typed client always wins. With no default client in the build, the sign-in returns `needs_client` (spec [0028](0028-connectors.md) §4.1, step 4) and Settings and Connect apps open the own-client fields.
- **Several accounts** use the same default client: one client serves every Google account that consents (`prompt=select_account consent` picks the account each time).
- **Unverified app.** Until Google verifies the app, Google's consent screen warns that it has not verified it. The person chooses Advanced, then Go to Maru, once per account. Settings and Connect apps say so next to Sign in.
- **Limits.** An unverified app serves at most 100 users in total. Gmail and Drive scopes are restricted, so verification needs a security assessment (CASA) before the limit is lifted. Both are owner steps for later.

### Advanced: the person's own client

"Use my own Google client" stays as an advanced switch in Settings and Connect apps, with the guide below. It is turned on by itself when the build has no default client.

- **Personal mode, Desktop app, agentic.** The guide links to `https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true`. Personal mode needs no app review and no consent screen setup. A Desktop client accepts Maru's loopback redirect on any port. Without "Use this client for an AI-powered agent", Google answers every call with `invalid token`. A personal-mode client serves only the Google account that created it, so a second account creates its own client.
- **The authorization request** adds `access_type=offline` and `prompt=select_account consent`, so Google issues a refresh token and lets the person pick another account. The scope is the connector's list above, plus Google scopes an earlier grant of the same connection named. Short gateway scope names such as `gmail` are dropped.
- **The account** comes from the `email` claim of the ID token in Google's token response. The token arrives straight from Google's token endpoint over TLS, so its signature is not checked (OpenID Connect Core §3.1.3.7). An unverified email is ignored.
- **The client secret** of an own client is required in the form. The client id and secret in use (default or own) are sealed with the connection, so the server can refresh the token.
- Discovery, PKCE, `state`, `iss`, the `resource` parameter, and refresh follow spec [0028](0028-connectors.md) §4.1 unchanged. The server's issuer check already treats `https://accounts.google.com/` and `https://accounts.google.com` as the same address. Google does not rotate the refresh token, so the old one is kept. `invalid_grant` makes the connection `needs_auth`.

## Several accounts

Add account signs in again: with the default client in one click, or with the person's own client (one per account in personal mode). `prompt=select_account` lets the person pick the other account. A blank label becomes the part of the email before `@` (spec [0028](0028-connectors.md) §4.4). A bot calls `gmail-mcp/school`, `calendar-mcp/school`, or `drive-mcp/school`.

## Tools and effects

The catalog lists Google's tool names as the servers publish them on the `-mcp` connectors. The Gmail, Calendar, and Drive plugins carry their gateway and `-mcp` connectors until 2027-02-01; Docs, Sheets, and Slides (spec [0131](0131-google-workspace-connectors.md)) have only their `-mcp` connector.

| Connector | Read | Write | Send | Irreversible | Hidden |
| --- | --- | --- | --- | --- | --- |
| `gmail` (gateway) | `gmail_search_messages`, `gmail_get_message`, `gmail_get_attachment` | `gmail_create_draft` | `gmail_send_message` (draft card) | none | none |
| `gmail-mcp` | `search_threads`, `get_thread`, `get_message`, `list_drafts`, `get_draft`, `list_labels`, `list_filters` | `create_draft`, `update_draft`, label, spam, and untrash tools, `create_label`, `update_label` | none | `trash_thread`, `trash_message` | `create_filter` (needs `gmail.settings.basic`, which Maru does not ask for) |
| `calendar-mcp` | `list_calendars`, `list_events`, `search_events`, `get_event`, `suggest_time` | `create_event`, `update_event` | `respond_to_event` (draft card: to `eventId`, body `responseStatus`) | none | none |
| `drive-mcp` | `search_files`, `list_recent_files`, `get_file_metadata`, `get_file_permissions`, `get_shared_drive_metadata`, `list_file_revisions`, `list_shared_drives`, `read_file_content`, `download_file_content` | `create_file`, `copy_file`, `update_file`, `upload_file_revision`, `resolve_comment_thread` | `add_comment_reply` (draft card: to `fileId`, subject `commentId`, body `replyContent`), `share_file` (draft card: to `emailAddress`, subject `fileId`, body `role`), `request_access` (draft card: to `fileId`, subject `role`, body `emailMessage`) | `trash_file` | none |
| `docs-mcp` | `read_doc` | `update_doc` | none | none | none (`read_doc` can include comments; replies and resolution are on Drive `/mcp/v1`, spec [0131](0131-google-workspace-connectors.md)) |
| `sheets-mcp` | `get_values`, `get_spreadsheet` | `update_spreadsheet`, `update_values`, `update_formulas`, `insert_dimension`, `copy_sheet_to_another_spreadsheet`, `batch_clear_values`, `append_values` | none | none | none |
| `slides-mcp` | `read_presentation`, `read_slide_page`, `read_slide_page_thumbnail` | `update_presentation` | none | none | none |

"Irreversible" means Maru asks before the call: the trash tools move to the trash, which the person can undo in Gmail or Drive, and nothing deletes permanently from these endpoints. Sending mail, replying, forwarding, deleting an event, requesting access, and sharing are only on `/mcp/v1`. Mail therefore stops as a Gmail draft the person sends in Gmail. Spec [0131](0131-google-workspace-connectors.md) moved Drive to `/mcp/v1` with comment replies, thread resolution, sharing, access requests, and revision uploads; Gmail, Calendar, and the held-back Docs comments stay on `/mcp/v1self`.

## Two connectors until 2027-02-01

- Each of `gmail`, `google-calendar`, and `google-drive` has two connectors. `gmail`, `calendar`, and `drive` stay on a gateway (the one each connection signed in to, see [Gateway access](#gateway-access)) with the gateway's tool names (`gmail_search_messages`, `calendar_list_events`, `drive_search_files`, ...), exactly as on releases before this change. `gmail-mcp`, `calendar-mcp`, and `drive-mcp` are new, on Google's servers above. Both are listed in Settings and both are callable by a bot. `google-docs`, `google-sheets`, and `google-slides` have only their `-mcp` connectors and no gateway (spec [0131](0131-google-workspace-connectors.md)).
- The plugins move to a new version, so the in-place catalog update of spec [0028](0028-connectors.md) §3 inserts the `-mcp` connectors on the next daemon start. Gateway connections, their sealed credentials, ids, labels, notes, defaults, and tool rules are not touched; nobody becomes `needs_auth`. The old `google` plugin split (spec [0028](0028-connectors.md) §3) lands the gateway connectors and adds the `-mcp` connectors beside them.
- Connect apps connects a Google plugin through its `-mcp` connector when the Gateway URL field is empty, and through the gateway connector when it is filled. Settings can still add a gateway account until the cut-over.
- Skills prefer the `-mcp` connection of an account when it is connected, otherwise the gateway connection.
- The `stdio` bridge `catalog/google/server/google.mjs` stays for a custom client until the cut-over, like the gateway.
- Until then the gateway's consent page asks in Korean when the browser prefers Korean, and in English otherwise. The consent, home, and privacy pages use the shared web page parts and the app tokens ([docs/design/web-pages.md](../design/web-pages.md#google-gateway-pages)).

### The cut-over on 2027-02-01

- From 2027-02-01 the gateway's Google routes (`/register`, `/authorize`, `/token`, `/callback`, `/mcp/*`, and both well-known documents) answer `410`, and `/token` answers `invalid_grant`. A gateway connection then turns `needs_auth` on its next refresh and its tools stop working. `/oauth/client-metadata.json`, `/privacy`, and `/` stay. Since #1808 a new sign-in uses the document on the project site (spec [0028](0028-connectors.md) §4.1), but connections signed in before keep the gateway's address as their client id, so the gateway keeps serving it.
- What the person does before that date: for every Google account on `gmail`, `calendar`, or `drive`, create a personal-mode agentic client (Owner steps 1) and add the account to `gmail-mcp`, `calendar-mcp`, and `drive-mcp`; move routines and prompts that name `gmail/<label>` to `gmail-mcp/<label>` (the tool names differ); then sign the gateway connections out.
- What the owner does after that date: deploy the Worker once so the retired routes answer `410`, then remove the gateway connectors, `catalog/google/server/google.mjs`, `tools.mjs`, and the Worker's Google code in one pull request. The client metadata document goes only with the whole Worker, once no saved connection carries the gateway's client id.

## Gateway access

Owner decision 2026-12-02 (#1347, [ADR 0027](../adr/0027-google-gateway-invite-only.md)): a Maru install uses no hosted gateway unless told to, and the hosted gateway admits only invited Google accounts.

### Catalog default

- The gateway connectors `gmail`, `calendar`, and `drive` point at `https://gateway.invalid/mcp/<product>` in the catalog (`GOOGLE_GATEWAY_PLACEHOLDER` in `packages/protocol/src/google-mcp.ts`). The `.invalid` domain is reserved and never resolves, so a fresh install never reaches any gateway on its own.
- The in-place catalog update writes the placeholder over the old hosted URL in the connector row. Gateway connections keep their seals, ids, labels, and state.
- The default way to connect is the person's own Google client on the `-mcp` connectors when the Google MCP switch is on, or a gateway URL the person hosts or was invited to.

### The gateway of a connection

- A gateway connection remembers its gateway in `connections.issuer`, which the OAuth sign-in already stores (the gateway's issuer is its origin). For a connector on the placeholder, the server calls `<issuer origin>/mcp/<product>` instead of the connector URL, for tool lists, tests, and calls. Connections on other connectors are unchanged.
- `connection.add` accepts an OAuth credential for a placeholder connector when its resource is `<issuer origin>/mcp/<product>` on https (or http on a loopback address) and discovery on that resource names the same issuer and token endpoint. Any other resource is refused as before.
- Existing connections on the hosted gateway keep their issuer, so they keep working without a new sign-in while the account is on that gateway's allow list.

### Connect apps

- The detail of Gmail, Google Calendar, or Google Drive has a **Gateway URL** field. The value is the gateway's origin (`https://gateway.example.com`). A bare host (`gateway.example.com`) gets `https://`, and a trailing `/`, `/mcp`, or `/mcp/<product>` is dropped. A different path, a query, a user name, or a scheme other than https (http only on a loopback address) is refused with "Enter the gateway's https address, such as `https://gateway.example.com`."
- Empty: with the Google MCP switch on, Connect apps connects through the `-mcp` connector with Maru's or the person's own client, as above. With the switch off, Connect apps says "Enter the URL of a Google gateway you host or were invited to." It does not start a sign-in.
- Filled: Connect apps signs in to the plugin's gateway connector at `<gateway>/mcp/<product>` (dynamic registration and OAuth as before). The field keeps its value while the person moves between the three gateway Google apps; Docs, Sheets, and Slides have no Gateway URL field.
- Card Connect in the store opens the detail instead of signing in at once when a gateway URL is needed.
- Add account in the account section of the detail sends a filled Gateway URL with the sign-in, so a first account can be added there. A bad value is refused with the same sentence before any sign-in. Sign in again on an existing connection keeps that connection's own gateway and ignores the field.
- Settings, Add account or Sign in again on a gateway connector with no gateway typed uses the gateway of that connection, otherwise the gateway of another connection of the connector. With none, it refuses with "Connect it from Connect apps with a gateway URL first."

### Invite link

- `maru://connect/google?gateway=<url>` opens Connect apps on Gmail with the Gateway URL field filled. The link only fills the field; the person still presses Connect. A link whose `gateway` is not a valid gateway URL opens nothing.
- The main process reads the link in `sign-in-return.ts` (the same `maru://` handler as the sign-in return) and sends the URL to the renderer on `app-menu:connect-google`.

### Allow list

- After Google sign-in, `/callback` reads the account's email from Google's userinfo and requires `email_verified: true`. It normalises the email (trimmed, lower case) and looks up `allow:<sha256 hex of the email>` and `allow:<sha256 hex of @domain>` in KV.
- Not on the list: the gateway issues no code and no grant, drops Google's tokens, logs `callback refused: account not on the allow list` (no email), and redirects to Maru's loopback callback with `error=access_denied` and `error_description=This gateway is invite-only. Ask its owner to add your account.` Maru's sign-in shows a callback `error_description` (printable ASCII, at most 200 characters) as the error, so Connect apps and the browser page show that sentence.
- On the list: the grant is issued as before, and its id is added to `account:<hash of the email>` and `account:<hash of @domain>` (at most 100 ids each, the oldest dropped).
- The token endpoint's refresh and every MCP call check the list again with the email in the grant. An account that is no longer listed has its grant revoked: the refresh answers `invalid_grant`, and the MCP call answers `401`. Maru then shows the connection as `needs_auth`.
- The list is fail-closed. A gateway with an empty list admits nobody, including a self-hoster who has not added their own account.
- KV holds hashes, not addresses. The hash is unsalted, so it hides addresses from a casual read but not from someone who guesses them.

### The owner's script

`workers/google-mcp/scripts/allow-list.ts`, run from `workers/google-mcp`:

| Command | What it does |
| --- | --- |
| `node scripts/allow-list.ts add <email or @domain> [--note <text>]` | Writes `allow:<hash>` with `{ "note", "added" }`. The note is the owner's own reminder, such as a first name; the script refuses a note that contains `@` |
| `node scripts/allow-list.ts remove <email or @domain>` | Deletes `allow:<hash>`, then each grant in `account:<hash>` (its `grant:`, `refresh:`, and `access:` keys), then the index |
| `node scripts/allow-list.ts list` | Prints each entry's hash, note, and date |

The script runs `npx wrangler kv key ... --binding OAUTH_KV --remote` (`--local` for `wrangler dev`). `MARU_WRANGLER` overrides the Wrangler command, for tests. It writes nothing but the keys above.

### Privacy note for invited people

Mail, events, and file content pass through the gateway on their way between Google and the person's Maru. The gateway stores no content. Google's tokens are sealed in a grant that only the token in the person's Maru can open. The gateway's owner can see which hashed accounts are invited and, in Cloudflare's logs, which routes were called.

## Local agent paths

- `maru-brief` reads Gmail and Google Calendar through Maru's connections, not through a CLI: the agent calls `connector_call` on `gmail-mcp/<label>` (`search_threads`) and `calendar-mcp/<label>` (`list_events`), or on the gateway connection when the account has no `-mcp` connection. `collect.mjs` prints the tool and the arguments for both connectors and no longer runs `gwscli`. Reason: `gwscli` asks a person before it shows mail from an outside sender ("agents may not answer"), so an unattended brief waited 90 s and timed out.
- `maru-mail-send` is the only skill that runs `gwscli`. Every `gwscli` call runs with stdin closed (`stdio: ignore`). If `gwscli` prints a question (`ALLOW_ONCE`, `[y/n]`, a line ending in `allow ...?`), the run is killed at once and fails with that question in the error. Nothing is answered for the person.
- Before it sends, `maru-mail-send` reads the signed-in account from `gwscli people get_user_profile` (Google's People tool returns the caller's name and email; `gwscli auth status` has no email). When that call fails or names no single email, the send is refused (fail closed). A draft from another account is refused. Then it runs `gwscli gmail send_message` with the approved draft. Attachments travel as base64 and are capped at 1 MB in all; a larger file goes as a Drive link in the body.
- The command classifier treats `gwscli gmail send_message`, `reply`, `forward`, and `gwscli calendar respond_to_event` as `send`, and the desktop's Approvals marks them destructive. `gog` keeps its rules for setups that still have it.

The owner installs `gwscli`, creates a personal-mode Desktop client with the agent setting, runs `gwscli auth setup`, then `gwscli auth login gmail send_message people get_user_profile` in a terminal with a browser. Whether `gwscli gmail send_message` asks a question after Maru's approval is not known yet; if it does, the send fails with that question and the person sends the draft from Gmail.

## Readable mail bodies

A Gmail body reaches the bot as plain text on both paths, so a styled HTML mail does not fill the result with markup.

- **Gateway** (`catalog/google/server/tools.mjs`, served by the Worker): `gmail_get_message` returns `id`, `threadId`, `subject`, `from`, `to`, `cc`, `date`, `body`, and `attachments` (name, size, type), and no other header. The body is decoded from base64url with the part's declared charset (UTF-8 when none). The `text/plain` part wins; otherwise the HTML parts become text: `head`, `style`, `script`, and comments are dropped, tags removed, entities decoded, block elements and table rows become line breaks, and white space is collapsed. A body longer than 20,000 characters is cut, and `bodyCut` says how many characters remain and which `offset` to pass to read on. The Worker must be deployed again for this to reach the gateway.
- **Google MCP and older gateway answers** (`apps/server/src/connectors/google-mail.ts`): for a connector whose URL is a Google Workspace MCP server or the gateway, Maru normalises the tool result before the bot sees it. In a Gmail message object, `htmlBody` is turned into text in `plaintextBody` (when Google gave no plain text) and dropped, a `raw` MIME message (the `RAW` format) is parsed into subject, sender, to, cc, date, body, and attachments (multipart, base64 and quoted-printable, declared charsets, encoded-word headers), and a raw Gmail API message (an older gateway) gets the gateway's shape. The body is cut at 20,000 characters with `bodyCut`. Google's default `PLAIN_TEXT` format already returns plain text and passes unchanged.

## Mail attachments

A bot reads a mail attachment in two steps: a read tool saves the file in the bot's folder, and `maru doc text <file>` prints its text.

- **Gateway**: `gmail_get_message` lists each attachment with its `attachmentId`. `gmail_get_attachment` (effect read) takes `message_id` and `attachment_id`, or `name` when there is no id (an exact match, then a case-insensitive one). It reads the message, refuses an attachment over 20 MB before the download, and returns `messageId`, `attachmentId`, `name`, `type`, `size`, `encoding: "base64url"`, and `data`. A small part that carries its bytes inline is returned without a second call. The Worker must be deployed again for this to reach the gateway.
- **Google MCP**: Google's Gmail server has no attachment tool. `get_message` in the `RAW` format returns the whole MIME message, and Maru parses its attachments.
- **Maru** (`apps/server/src/connectors/mail-attachments.ts`): for a connector on a Workspace URL, before the result is wrapped and stored, a result with `encoding: "base64url"` and `data`, and every attachment of a `raw` message, is written to `<bot folder>/attachments/gmail/<message id>/<name>` (mode `0600`, no link followed). The name is cut to its last path part, NFC, with control and reserved characters replaced and at most 150 bytes; a message id that is not `[A-Za-z0-9_-]` becomes `message`. The bytes are removed from the result, and the bot gets `file` (the path in its folder) and `path`, or `error` (over 20 MB, a link in the way, no bot folder). Once the switch is on, the daily job removes saved attachments older than 29 days.
- **Text** (`apps/server/src/doc-text/`, `maru doc text <file>`): Node built-ins only. HWP 5: the OLE compound file (FAT, mini stream, DIFAT), `FileHeader` flags (compressed, password, distribution), `BodyText/Section<n>` inflated as raw deflate, `HWPTAG_PARA_TEXT` records with char, inline, and extended controls skipped (tab and line break kept); a distribution document falls back to `PrvText`. HWPX: the zip's `Contents/section<n>.xml` in order, `t` runs, `tab`, `lineBreak`, and paragraph ends. DOCX `word/document.xml` (tab stops and deleted text left out), XLSX sheets in workbook order with shared, inline, boolean, and number cells as tab-separated rows, PPTX slides in order. PDF: Flate streams, object streams, the page tree, `Tj`, `TJ`, `'`, `"`, text position for line breaks and gaps, ToUnicode CMaps (`bfchar`, `bfrange`), and form XObjects; an encrypted PDF is refused, and a PDF with no readable text says so. A file over 100 MB is refused.

## Data from Workspace

What Maru keeps from a Google connector, and for how long (Addendum §2):

| What | Where | How long |
| --- | --- | --- |
| A Gmail attachment a read tool saved | `<bot folder>/attachments/gmail/<message id>/` | At most 29 days, removed by the daily job |
| A Drive download or export, or a spilled large result (spec [0131](0131-google-workspace-connectors.md)) | `<bot folder>/attachments/<connector>/<connection label>/` | At most 29 days, removed by the daily job; removed at once on sign-out or connection removal |
| A tool result (mail, events, file text) | The chat step that called the tool (`messages.data`: `result` and `output`) | At most 30 days. The daily job at 04:00 replaces a result older than 29 days with "Removed. Maru keeps data from Google Workspace for at most 30 days." Signing out or removing that account does the same at once for every result of that address (`gmail/school`). Removing the connector or its plugin does it for every account |
| The search index | `messages_fts` indexes a step's text, which is the one-line address header, not the result | The header is rewritten with the result |
| Tool definitions | `connections.tools` | While connected. Google's tool descriptions, not the person's data. Removed with the connection |
| The account's email | `connections.account` | While connected, to tell accounts apart. Removed with the connection |
| OAuth tokens and the client secret | The sealed secret store | Until sign-out, removal, `invalid_grant`, or a move to another host |
| A draft card's preview | `approvals.preview` | Written by the bot for the person, not fetched from Workspace |
| The brief's seen list | `~/.local/state/maru/brief-seen.txt` | Item ids only (`gmail:<account>:<thread id>`), kept so an alert does not repeat |

Not covered yet, and tracked as follow-ups: a bot reply that quotes Workspace content, a compaction summary, a memory note a bot writes from it, an engine CLI's own transcript folder (Claude Code, Codex), and pruning the brief's seen list after 30 days.

## Maru Cloud (design notes, not built)

Google's tiers (from the announcement and the quotas page, and #1058):

- **Standard**: free, 5,000 MCP requests per project, per product, per day. Some tools count as several requests.
- **Scaled**: from 2027-04-01, Gmail, Calendar, and Drive MCP calls are billed from the first request: $0.10, $0.20, $0.25, and $0.50 per 1,000 requests for Light, Medium, Plus, and Premium tools.

Two ways Maru Cloud could sign people in:

| | One shared Maru project | One project per customer |
| --- | --- | --- |
| Sign-in | One click with Maru's client | The guided client setup of this spec |
| Google review | App verification, plus the restricted-scope security assessment for Gmail and Drive | None in personal mode |
| Quota | 5,000 a day per product for every customer together, so Scaled is needed almost at once | 5,000 a day per product for each customer, free |
| Cost | Billed per call from the first request; Maru pays or passes it on | Free on Standard |
| Secrets | One client secret in Maru Cloud | Each customer's client secret, sealed per tenant |

This change builds the per-customer path. A shared project is worth it only once there are paying customers to cover the Scaled bill and the assessment.

## Owner steps

The repository ships no Google client id, client secret, or account id.

1. Maru's default client: in the Maru project's Google Cloud console, create an OAuth client of type Desktop app with "Use this client for an AI-powered agent", on a consent screen that lists the Gmail, Calendar, Drive, Docs, Sheets, and Slides MCP scopes above plus `openid` and `email`. Put its client id and secret into the repository secrets `MARU_GOOGLE_CLIENT_ID` and `MARU_GOOGLE_CLIENT_SECRET`; the desktop build workflows fill `packages/sign-in/src/google-client.ts` from them. For a local test, export the same two variables before starting the app.
2. In Maru, Connect apps, Gmail (Google MCP), Add account, Sign in: pass the unverified-app warning (Advanced, Go to Maru), and check that the account's email shows and the tool list loads. Add a second account the same way. Repeat for Calendar, Drive, Docs, Sheets, and Slides. The gateway connection of the same account stays connected beside it. The own-client path: turn on "Use my own Google client", create a personal-mode client at `https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true`, and paste its id and secret.
3. Later: an unverified app serves at most 100 users. Before that, submit the app for verification; Gmail and Drive are restricted scopes, so it needs a CASA security assessment (yearly).
4. Install `gwscli`, run `gwscli auth setup` and `gwscli auth login gmail send_message people get_user_profile`, then `node plugins/mail-send/skills/mail-send/scripts/send.mjs --accounts` (prints the account) and a `--preview`.
5. Before 2027-02-01, move every gateway account to the `-mcp` connectors as in [The cut-over](#the-cut-over-on-2027-02-01). After that date, deploy the Worker once, then remove the gateway code.
6. Gateway access: before deploying the Worker with the allow list, add every invited account with `node scripts/allow-list.ts add <email>` from `workers/google-mcp`, then deploy. Accounts not on the list stop working at their next refresh. Send each invited person `maru://connect/google?gateway=<your gateway URL>`.

### Verified live by the owner (2026-11-27)

With a real agentic personal-mode client: Google accepted the loopback path `/oauth/callback` and the `resource` parameter, issued a refresh token, and the ID token had the `email` claim; the tool lists had 25 (Gmail), 8 (Calendar), and 12 (Drive) tools; read calls answered 200; a refresh worked. Expiry after one hour was not seen yet.

### Still open

- On a real Mac: whether opening the body of a mail from an outside sender through the Google MCP tool asks for an approval, as `gwscli` does.
- Whether `gwscli gmail send_message` asks a question after Maru's approval (it then fails at once, see [Local agent paths](#local-agent-paths)).
- The refresh after an hour, a second Google account with its own client, and sign-out removing that account's tool results.

## Test plan

Tests use fakes and never call Google:

- Sign-in (`packages/sign-in/src/mcp.test.ts`): a fake Google with Google's metadata shapes (an authorization server listed with a trailing slash, no registration) returns `needs_client` without a typed or default client; with a default client it signs in with one click, for two accounts, adds the default secret on a reconnect, and a typed client still wins; the environment overrides the shipped file and both values are needed; with a typed client the authorize URL has `access_type=offline`, `prompt=select_account consent`, S256, the resource, and the connector's scopes; the account comes from the ID token; a refresh keeps Google's refresh token.
- Catalog and update (`apps/server/src/plugins/*.test.ts`): each of the six Google plugins ships its connectors (the gateway and `-mcp` connectors for Gmail, Calendar, and Drive; only the `-mcp` connector for Docs, Sheets, and Slides, per spec [0131](0131-google-workspace-connectors.md)); an update from `1.0.0` keeps a gateway connection connected with its seal and adds the `-mcp` connector; the `google` split lands on the gateway and adds the `-mcp` connectors.
- Attachments (`workers/google-mcp/src/tools.test.ts`, `apps/server/src/connectors/mail-attachments.test.ts`, `apps/server/src/tools/connector.test.ts`): a download by id, by name, and from an inline part; the size limit before the download; a missing name lists the names there are; the bytes land in the bot's folder under a safe name and never reach the stored result; a link in the way is refused; a `RAW` message from Google's server saves its encoded-word-named attachment; the 29-day sweep runs only with the switch on.
- Document text (`apps/server/src/doc-text/doc-text.test.ts`, synthetic fixtures in `apps/server/src/doc-text/fixtures/` built by `fixtures.test-util.ts`): an HWP with a compressed section in the mini stream and one in regular sectors, controls, an uncompressed and a password-protected HWP, a distribution document; an HWPX with tabs, line breaks, a table, entities, and CDATA; DOCX, XLSX, and a PDF with a simple font and a ToUnicode CMap.
- Readable mail (`workers/google-mcp/src/message.test.ts`, `apps/server/src/connectors/google-mail.test.ts`): a styled HTML mail with many font spans, a base64url multipart message with an attachment, a non-UTF-8 charset (EUC-KR, plain and quoted-printable), a raw MIME message, and a body longer than the limit, with the offset that reads the rest.
- Data (`apps/server/src/connectors/workspace-data.test.ts`, `apps/server/src/daily/daily.test.ts`): results older than the window are removed and newer or other services' results stay; sign-out removes one account's results; removing the connector removes all.
- Gateway (`workers/google-mcp`): the Google routes answer before 2027-02-01 and are retired from that date; the client metadata document stays and matches `apps/web/oauth/client-metadata.json` under the gateway's own client id.
- Gateway access (`workers/google-mcp/src/allow.test.ts`, `handler.test.ts`, `allow-list.test.ts`): an allow-listed email signs in; a domain entry admits its accounts; another email is refused with the sentence, no code, no grant, and no email in the log or KV; an unverified email is refused; a removed email's grants are revoked by the script and refused at refresh and on an MCP call; the script's `add`, `remove`, and `list` run against a fake Wrangler.
- Gateway of a connection (`apps/server/src/connectors/*.test.ts`, `apps/server/src/plugins/update.test.ts`): a placeholder connector calls the connection's own gateway; a credential for another product or on a foreign origin is refused; an update to the placeholder keeps a hosted-gateway connection connected and calling the hosted gateway.
- Desktop (`ConnectApps.server.test.tsx`, `apps/desktop/src/main/server/connectors.test.ts`, `sign-in-return.test.ts`): an empty Gateway URL uses the own client with the switch on and refuses with the switch off; a filled field signs in at `<gateway>/mcp/<product>`, from Connect as well as from Add account in the account section; a bad URL is refused; an empty field with no connection still refuses; Settings reuses a connection's gateway; the invite link fills the field; `npm run ui:audit` covers `connect-apps-gateway`.
- Desktop: Settings and Connect apps sign a `-mcp` connector in with one click and the unverified-app note; with no default client they turn on the own-client switch and show the guide, require both fields, and pass them to the sign-in; `npm run ui:audit` covers `connectors-google`, `connectors-google-own`, `connect-apps-detail`, `connect-apps-own-client`, and `connect-apps-needs-client` when the switch is on; with it off it covers `connectors-google` (a gateway Google account form) and `connect-apps-detail` (Gmail through the gateway).
- Switch (`packages/protocol/src/google-mcp.test.ts`, `apps/server/src/plugins/*.test.ts`, the desktop tests, `scripts/google-client.test.mjs`): off by default; with it off the catalog lists only the gateway connectors, an update adds no `-mcp` connector and adds it once the switch is on, the desktop shows no Google client UI and connects through the gateway, the build writes no client, and old Workspace data is kept. The tests above run with `MARU_GOOGLE_MCP=1`.
- Build: `scripts/google-client.test.mjs` fills the client file only when the switch is on and both values are set.
- Skills: `maru-brief` runs no `gwscli` and prints the MCP and gateway calls; `maru-mail-send` runs `gwscli` with stdin closed, fails at once against a fake `gwscli` that asks a question, and refuses to send when `people get_user_profile` names no email or another account.

## Non-goals

This spec does not create a Google Cloud project, register Maru's client, submit it for verification, deploy or remove the gateway, or sign out gateway connections. Docs, Sheets, and Slides are added by spec [0131](0131-google-workspace-connectors.md), which also covers large Workspace results and the phase 2 MCP form mode elicitation and Drive `/mcp/v1` work. Chat, Tasks, and People are still out of the catalog.
