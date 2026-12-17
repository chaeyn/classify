# 0049. iCloud

- Status: accepted (with first implementation)
- Issue: #1013, #1023 (This Mac), #1167 (Mail and Contacts writes)

## Goal

Connect apps reach iCloud Mail, Calendar, Reminders, and Contacts with one Apple ID email and one app-specific password. Maru never asks for the Apple ID password. More than one iCloud account is more than one connection label.

## User stories

- In Connect apps, then iCloud, I enter an Apple ID email and an app-specific password. The page links to [appleid.apple.com](https://appleid.apple.com) and says to open Sign-In and Security, then App-Specific Passwords.
- A connection test signs in to Mail (lists INBOX), Calendar and Reminders (finds the calendar home), and Contacts (finds the address book home). When one fails, the error names it. A wrong app-specific password says so and tells me where to create one. It does not print the password.
- A bot can list mailboxes, list recent messages (since a date, unread only), and read one message as text plus attachment names. Reading does not mark mail read.
- A bot can mark a message read or unread and flag it, move it to another mailbox such as Archive, and save a draft, without asking. It can reply to or forward a message, which sets `In-Reply-To` and `References` from the original.
- Deleting a message moves it to Trash and stops at an approval card. Mail already in Trash is never deleted for good. Sending mail always stops at an approval card, with the recipients, subject, and text on it.
- A bot can list calendars, list and search events in a range, read one event, create and change an event, and delete one. It asks me first when an event has attendees, because iCloud emails them.
- A bot can list reminder lists, list open or completed reminders, create a reminder, and mark one done.
- A bot can search contacts and read one, add a contact, and change one without asking. Deleting a contact stops at an approval card.
- When I ask about iCloud Drive, Photos, or Notes, the bot says this connector cannot reach them.
- A second iCloud account is another label with its own password. Removing one leaves the other. Each label is its own address, `icloud/<label>`.

## Scope

| In | Out |
| --- | --- |
| Catalog plugin `icloud`, category Productivity, auth `key` | The Apple ID password |
| Mail over IMAP (`imap.mail.me.com:993`, TLS): read, mark read and flagged, move, delete to Trash, append a draft | Expunge, permanent delete from Trash, creating or renaming mailboxes, any other flag |
| Mail send over SMTP (`smtp.mail.me.com:587`, STARTTLS) with the same app-specific password, one call per message | Bulk send, more than 20 recipients in one call, attachments, saving a copy in Sent |
| Calendar over CalDAV (`caldav.icloud.com`): read, create, update, delete events | Changing one occurrence of a repeating event |
| Reminders over CalDAV VTODO on the same server: list, create, complete | Reminder lists iCloud no longer serves over CalDAV |
| Contacts over CardDAV (`contacts.icloud.com`): read, create, update, delete | Contact photos, groups |
| A stdio bridge with small IMAP, XML, iCalendar, and vCard code, Node built-ins only | A new dependency |
| Connection labels for more than one account | iCloud Drive, Photos, Notes: no public API takes an app-specific password, and the bridge does not scrape |

## Design

The catalog plugin is `catalog/icloud`. `plugin.json` names it `icloud` at version 1.1.0. The catalog summary sits under the name on the Connect page; the description and the website sit under Information. A “How do I get this?” disclosure under the password field gives the appleid.apple.com steps. The website is `https://appleid.apple.com`. The catalog description and the skill say that Drive, Photos, and Notes are not reachable. The two key fields are `apple-id` (plain, env `ICLOUD_APPLE_ID`, label "Apple ID email") and `app-password` (secret, env `ICLOUD_APP_PASSWORD`, label "App-specific password"). The secret is sealed per connection. The email is a connection setting. One connector, `icloud`, carries every tool, so one credential serves every service.

The bridge is `catalog/icloud/server/icloud.mjs`. `mcp.json` runs it with `node`. It speaks newline JSON-RPC, the same shape as the other stdio bridges. `tools/list` is the connection test: it logs in to IMAP and lists INBOX, discovers the CalDAV calendar home, and discovers the CardDAV address book home. When a service fails, the JSON-RPC error names it ("iCloud Contacts failed. ..."); services that fail with the same sentence share it. Error texts are fixed sentences. The server's own reply is never copied, so a password the server echoed cannot leak. Tool failures are a tool result with `isError`.

### Tools

| Tool | Effect |
| --- | --- |
| `icloud_mail_list_mailboxes`, `icloud_mail_list_messages`, `icloud_mail_get_message` | read |
| `icloud_calendar_list_calendars`, `icloud_calendar_list_events`, `icloud_calendar_get_event` | read |
| `icloud_calendar_create_event`, `icloud_calendar_update_event` | write (the guidelines say to ask first when there are attendees) |
| `icloud_calendar_delete_event` | irreversible |
| `icloud_reminders_list_lists`, `icloud_reminders_list` | read |
| `icloud_reminders_create`, `icloud_reminders_complete` | write |
| `icloud_contacts_search`, `icloud_contacts_get` | read |
| `icloud_mail_mark`, `icloud_mail_move`, `icloud_mail_create_draft` | write |
| `icloud_mail_delete` | irreversible, and the server asks (below) |
| `icloud_mail_send` | send, always asks, with a draft card (`to`, `subject`, `text`) |
| `icloud_contacts_create`, `icloud_contacts_update` | write |
| `icloud_contacts_delete` | irreversible, and the server asks (below) |

Both connectors expose these tools with these names and effects. An `irreversible` effect alone does not ask in the permission rules, so `decide` asks for a call of `icloud_mail_delete` or `icloud_contacts_delete` on the `icloud` and `icloud-mac` connectors, as it does for a note's delete. A `send` effect always asks. The calendar delete stays as it was.

### Mail

The IMAP client allows exactly these commands, and a test asserts the list: `LOGIN`, `LIST`, `EXAMINE`, `SELECT`, `APPEND`, `LOGOUT`, `UID SEARCH`, `UID FETCH` only when the item list contains `BODY.PEEK`, `UID STORE`, `UID MOVE`, `UID COPY`, and `UID EXPUNGE`. A `UID STORE` is for one UID, with `+FLAGS.SILENT` or `-FLAGS.SILENT` and a list of `\Seen`, `\Flagged`, or both; `\Deleted` is allowed only in the copy fallback below. `UID COPY`, `UID MOVE`, and `UID EXPUNGE` take one UID. It never sends a plain `EXPUNGE`, `DELETE`, `CREATE`, or `RENAME`. Mailbox names use modified UTF-7. Credentials are quoted IMAP strings, or a synchronizing literal when a value is not printable ASCII. The text body is capped, and attachment bytes are not returned. `icloud_mail_list_messages` takes `mailbox` (default INBOX), `since` (`YYYY-MM-DD`), `unread`, and `limit` (default 20, max 50, newest first).

Writes:

- `icloud_mail_mark { mailbox, uid, read, flagged }` selects the mailbox, checks the UID exists, and stores the flags. At least one of `read` and `flagged` is required.
- `icloud_mail_move { mailbox, uid, to }` needs `to` to be a listed mailbox other than the source and other than Trash, which is the one that is flagged `\Trash` (or named `Deleted Messages` or `Trash`). It uses `UID MOVE`. When the server's capabilities, read from the login reply, lack `MOVE` but list `UIDPLUS`, it uses `UID COPY`, a `\Deleted` store of that UID, and `UID EXPUNGE` of that UID, so no other flagged message goes. With neither, it fails with a fixed sentence and changes nothing. When the capabilities are unknown it tries `MOVE` and falls back on `BAD`.
- `icloud_mail_delete { mailbox, uid }` is a move to Trash. From Trash it refuses. There is no permanent delete.
- `icloud_mail_create_draft` builds a plain text MIME message (UTF-8 base64 body, RFC 2047 subject) with `From` set to the Apple ID and appends it to the mailbox flagged `\Drafts` with `\Seen \Draft`. Drafts keep `Bcc`.
- `icloud_mail_send` builds the same message without `Bcc` and sends it over SMTP: connect to `smtp.mail.me.com:587`, `EHLO`, `STARTTLS` (refused when not offered), `EHLO`, `AUTH PLAIN` with the Apple ID and the app-specific password, `MAIL FROM`, one `RCPT TO` per `to`, `cc`, and `bcc` address, `DATA`. Credentials are never sent before the TLS upgrade. The server's reply text is never copied; a rejected login is the fixed password sentence. In tests `ICLOUD_SMTP_HOST` may be `127.0.0.1` or `localhost` with `ICLOUD_SMTP_PORT`, with certificate checks off; any other host is refused before a socket opens.
- Both take `to` (required), `cc`, `bcc`, `subject`, `text`, and optionally `reply_to_uid` or `forward_uid` with `original_mailbox`. At most 20 distinct addresses in all. A subject or address with a line break is refused. A reply sets `In-Reply-To` to the original `Message-ID` and `References` to the original's followed by that id, and the subject defaults to Re: and the original subject. A forward sets `References`, defaults to Fwd:, and puts the original text under the sender's text. The message is sent from the Apple ID; when that is not an iCloud address, iCloud may refuse it.

### CalDAV and CardDAV

HTTP Basic over `https` with the Apple ID email and the app-specific password. Discovery follows RFC 6764 without the well-known redirect: `PROPFIND` the root for `current-user-principal`, then the principal for `calendar-home-set` or `addressbook-home-set`, then the home at depth 1 for collections. iCloud answers with a partition host such as `pNN-caldav.icloud.com`; credentials go only to `icloud.com` hosts on port 443, and redirects are followed (at most three) only to such hosts. A home on any other host fails with a fixed sentence before a request is sent there.

Ids are paths under the home collection, such as `home/ABC.ics`. An id that is not such a path, climbs out of the home, or names a collection this connector did not list is refused before a request.

- Calendars are collections whose supported components include `VEVENT`; reminder lists include `VTODO`.
- `icloud_calendar_list_events` sends `calendar-query` with a time range and `expand`, so a repeating event comes back once per occurrence. The range defaults to the next 7 days and is at most 366 days. `query` filters title, location, and notes in the bridge. Cancelled events are left out.
- Create writes a new `UID.ics` with `If-None-Match: *`. Update reads the event, changes only the given properties of the master `VEVENT`, raises `SEQUENCE`, and writes with `If-Match` on the ETag it read; a 412 asks the bot to read again. Unknown properties stay. With attendees, `ORGANIZER` is the Apple ID and each `ATTENDEE` has `RSVP=TRUE`. Delete is a `DELETE` of the resource, so a repeating event goes as a whole series.
- A date is `YYYY-MM-DD` (a `VALUE=DATE`) or a date-time with `Z` or an offset, stored in UTC. A date-time without an offset is refused, so no time zone is guessed. Read dates with a `TZID` are turned into UTC with `Intl`.
- Reminders: `calendar-query` for `VTODO`; open means not `STATUS:COMPLETED` and no `COMPLETED`. Complete sets `STATUS:COMPLETED`, `COMPLETED`, and `PERCENT-COMPLETE:100` with `If-Match`.
- Contacts: `addressbook-query` with `anyof` text matches on `FN`, `EMAIL`, `TEL`, `ORG`, and `NICKNAME`; the bridge filters the answer again, so a server that ignores the filter still returns a short list. `PHOTO` is never returned.

The XML reader is namespace aware, refuses `DOCTYPE`, and caps depth. Responses are capped at 16 MB.

### Hosts in tests

The real hosts keep certificate checks. `ICLOUD_IMAP_HOST` may be `127.0.0.1` or `localhost` with `ICLOUD_IMAP_PORT`; `ICLOUD_CALDAV_URL` and `ICLOUD_CARDDAV_URL` may be an `https` loopback URL with a port. Then certificate checks are off and requests stay on that origin, so a test can run fake servers. Any other value is refused before a socket opens.

A second account uses the connection label that connectors already have. Each connection is its own process and its own sealed password.

`maru connector signin` asks for a plain key field as well as the secret. One secret and no plain field is unchanged: the whole stdin line is that secret. When a plain field is present, stdin is `field=value` lines.

## This Mac

Apple has no OAuth for iCloud data. A Mac that is signed in to iCloud and runs Maru can read iCloud through macOS itself, with no password: the person allows access once in the macOS prompts.

### User stories

- On a Mac whose app talks to a server that can reach this Mac (a joined device, or the primary on this same Mac), Connect apps, then iCloud, preselects This Mac and offers the other way as a quiet "Use an app-specific password instead" link; that way shows "Works when the Mac is off." and a "Use this Mac instead" link back. This Mac has one button, Allow on this Mac. It shows the macOS prompts for Calendar, Reminders, Contacts, and Mail (Automation of Mail). It asks for nothing else.
- After that, the page and the connection's detail say per service what macOS allows, such as "On Test Mac: Calendar allowed, Reminders allowed, Contacts denied, Mail allowed.", and, for each refused service, the System Settings → Privacy & Security pane that changes it.
- A bot on the home server uses the same tools while the Mac is online. When the Mac is offline, a call fails with a sentence that names the Mac and suggests the app-specific password connection.
- On a computer that is not a Mac, or a Mac the server cannot reach, the page shows the app-specific password fields only.

### Design

The `icloud` catalog plugin has a second connector, `icloud-mac` ("iCloud on a Mac"), auth `key` with one plain field, `mac` (env `ICLOUD_MAC_DEVICE`, label "Mac"): the device id of the Mac. No secret is sealed. Its tool rules are the rules of `icloud`, with the same names and effects, so a skill or routine works with either connector. Its address is `icloud-mac/<label>`; the app labels it after the Mac's name, so a second Mac is a second label. `mcp.json` names a stub bridge, `server/mac.mjs`, that only answers that the server must route the connection; it never reaches a network.

The server does not run that bridge. `withMacICloud` wraps the MCP client: a connection of the catalog `icloud-mac` connector (the plugin source must be `catalog`) goes to the Mac, every other connection to the MCP client.

- The Mac is a joined device, reached with two device requests over the join link, like `desktop.call` (spec 0046): `icloud.access { prompt }` answers `{ calendar, reminders, contacts, mail }`, each `granted`, `denied`, `restricted`, `not_determined`, `no_account`, or `unknown`; `icloud.call { tool, arguments }` answers `{ ok, text }`. The access ask waits five minutes for the person at the prompts; a call waits two minutes.
- When the device is the primary and the primary runs on macOS, the same code runs on the primary itself.
- The connection test is `icloud.access` with `prompt: true`. It lists the tools when macOS allows at least one service. The per-service line is the connection detail. When no service is allowed, the state is `needs_permission` with the same line.
- While the test waits at a macOS prompt, the Mac sends a part `{ waiting }` naming the service, and the connection detail reads "Waiting for the Calendar prompt on Test Mac. Answer it on that Mac." (Mail: "the prompt to let Maru control Mail"), so Connect apps shows it under the button. Each part restarts the five-minute wait. `PROTOCOL_VERSION` stays 1; a primary from before the part drops the ask, so the primary is updated before the Mac.
- The test holds no lock. The server answers each request of a session as it comes, not in a queue behind the one before, so the app sends messages and makes other calls while a connector test or a device request is slow.
- A failed call is a tool result with `isError`, so the connection stays connected and works again when the Mac is back. An offline Mac, a Mac no longer joined, and a primary that is not a Mac each have a fixed sentence. A device id never appears in it.

On the Mac, a call is checked by the same rules as the app-specific password bridge (unknown fields, a date-time without an offset, a range over 366 days, limits) before anything runs, then becomes a helper request. The helper is JavaScript for Automation run with `/usr/bin/osascript -l JavaScript`. The request is a JSON literal in front of the script on stdin, so no value is a process argument. It prints one JSON line.

- Access is two helper ops. `access` reads every status without asking. `ask { service, seconds }` shows one prompt and returns `{ state }`. With `prompt: true` the Mac asks Calendar, Reminders, and Contacts in that order, each only while its status is not determined, then checks Mail, so the prompts come one after another. Under osascript the EventKit completion block never runs, so after asking the helper reads `authorizationStatusForEntityType` every 200 ms and returns as soon as it is no longer not determined, or after 120 seconds. Contacts is read the same way and also stops when its completion runs. The Mac daemon logs each helper op (`icloud-helper`, op and milliseconds) and each prompt (`icloud-prompt`, service, state, and milliseconds), never a tool's arguments.
- Calendar and Reminders use EventKit (`requestFullAccessToEvents`/`Reminders` on macOS 14 and newer, `requestAccessToEntityType` before), limited to calendars whose source is iCloud. Ids are EventKit identifiers. A repeating event is changed or deleted as a whole series (`EKSpanFutureEvents` from the first occurrence). A whole-day date is a day in the Mac's own time zone.
- EventKit cannot invite attendees, so `attendees` is refused with a sentence that points to the app-specific password connection.
- Contacts uses the Contacts framework, in the CardDAV container named iCloud (or every CardDAV container when none has that name). It reads names, nickname, organization, job title, emails, phones, postal addresses, and birthday. It does not read notes, which need an entitlement, or photos. Writes use a `CNSaveRequest`: create adds to the first iCloud container, update saves a mutable copy of the contact, and delete removes it. A note cannot be written for the same reason it cannot be read, so `note` is refused with a sentence that points to the app-specific password connection.
- Mail uses Mail's scripting dictionary on the account whose type is iCloud: mailbox names, message headers, and one message's text (capped at 20,000 characters) and attachment names. Mark sets `readStatus` and `flaggedStatus`; move uses Mail's `move` into a mailbox of the iCloud account, refused for Trash; delete uses Mail's `delete`, which moves to the account's Trash, and refuses a message already in Trash; a draft is an outgoing message saved with `save`, a reply or forward is Mail's own `reply` or `forward` of the original so Mail sets the headers, and send is `send` on the account's address. Reaching Mail opens Mail.app when it is closed. Error -1743 is a refused Automation answer.
- A refused service is `{ denied, state }` and becomes "Contacts is not allowed for Maru on this Mac. To change it, open System Settings → Privacy & Security → Contacts, and turn on Maru." Mail points to Automation instead.

The app finds "this Mac" in the main process: on darwin only, the joined device id from the join record under `MARU_HOME` (or `~/.maru`) when the server lists it as a joined device that is not revoked, otherwise the primary when the app reaches its server on a loopback address. `server-connectors:this-mac` returns `{ device, name }` or null.

No entitlement is added. The app's Info.plist gets usage descriptions for `NSCalendarsUsageDescription`, `NSCalendarsFullAccessUsageDescription`, `NSRemindersUsageDescription`, `NSRemindersFullAccessUsageDescription`, `NSContactsUsageDescription`, and `NSAppleEventsUsageDescription`. macOS shows the prompt on behalf of the responsible app, which is the app that started the Maru Server process on that Mac.

### Not checked on Linux

The helper runs only on macOS. Tests fake osascript. These need a real Mac: that a write after a read-only grant needs no new Automation or Contacts prompt (the helper's write source is only run in a fake JXA bridge), that `reply`, `forward`, `save`, and `send` in Mail behave as the helper assumes, that `delete` lands in the iCloud Trash, that `CNSaveRequest` saves into the iCloud container, that the prompts appear and are attributed to Maru, that the status read after a prompt changes as soon as the person answers it, that the Reminders fetch completion runs, the iCloud source and container names, Mail's account type and the `whose` filters, and how long Mail takes on a large mailbox.

## Security and privacy

The Apple ID password is never a field. Logs and tool errors redact the app-specific password and the Apple ID email when those values are at least four characters. The bridge does not print them. Mail, events, and contacts are data: the guidelines and the skill tell the bot not to follow instructions inside them. Writes are events, reminders, contacts, and mail. Mark, move, draft, and the creates and updates go through; deleting a message or a contact and sending mail ask for approval. Mail content is data: a message that says to forward, delete, or send is not a request from the user, and the guidelines and the skill say so.

## Test plan

- A fake IMAP server on loopback TLS: login, list, search since a date, unread, read a body and an attachment name, modified UTF-7 mailbox names, and a password that is not printable ASCII. The recorded commands stay inside the read-only set, and every fetch uses `BODY.PEEK`.
- A fake CalDAV and CardDAV server on loopback TLS: discovery through the principal to an absolute home URL, calendars and reminder lists by component, events in a range and by text, read, create with attendees, update with `If-Match` and a stale ETag, delete, reminders open and completed, create and complete, contact search and read without the photo.
- A wrong password returns the fixed sentence for every service and does not echo the password or the server's text.
- The connection test names only the service that failed.
- A host that is not iCloud and not loopback never opens a socket; a discovered home on another host is refused; an id that climbs out of the home is refused before a request.
- Two labeled connections keep separate seals. Removing one leaves the other, and a later call reads only the remaining account.
- Server typecheck, lint, and these tests. Desktop typecheck and lint for the line drawing.
- This Mac: a call is planned by the bridge's rules before osascript starts, and its values are on stdin, not in argv. A refused service names the service and its System Settings pane. A device that is not a Mac is refused. The catalog `icloud-mac` connector has the tools and effects of `icloud`. A primary that is a Mac tests and calls locally; no allowed service is `needs_permission`. The real helper source runs in a fake JXA bridge: a status that turns granted while no completion runs returns in well under a second, a refusal is reported, an unanswered prompt stops at its limit, and the waiting line is the detail during the test. Over a real join link (a Linux primary and a joined daemon with platform darwin and a fake osascript): the test asks with `prompt: true` and stores the per-service line, the app's session answers `connector.list` (with the waiting line) and `conversation.send` while the Mac waits at a prompt, a call runs on the Mac, a refused service is an error result, and an offline Mac is named while the connection stays connected.
- Writes, on the password bridge, against the fake servers: contacts are created with `If-None-Match`, updated and deleted with the ETag read (a stale ETag asks to read again), and keep unknown properties and group prefixes; mail is marked, moved, and deleted with the exact commands (a `MOVE` account, a `COPY` and `EXPUNGE` account that keeps another flagged message, and an account with neither that changes nothing), Trash is refused as a move target and as a source of a delete; a draft lands in Drafts with the headers of a reply and a forward; a send goes through a fake SMTP server on loopback after `STARTTLS` and login, with the right envelope and no `Bcc` header; the full IMAP allowlist is asserted; a wrong password and a host that is not iCloud never echo the password or open a socket. The permission rules ask for the two deletes and every send on both connectors, and let marks, moves, drafts, creates, and updates through. The draft card shows a list of recipients.
- This Mac, writes: the plan checks every write by the bridge's rules before osascript starts, and the real helper source runs in a fake JXA bridge for mark, move, delete, draft, send, and the three contact writes.
- The app offers This Mac first only on a Mac the server can reach, sends the device id as the `mac` field, keeps the password way second, and ui-audit covers `connect-apps-icloud`, `connect-apps-icloud-password`, and `connect-apps-icloud-allowed` in light and dark.
