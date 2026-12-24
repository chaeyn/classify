# 0077. The person's own name

- Status: accepted
- Date: 2026-12-11
- Issue: [#1684](https://github.com/chaeyn/maru/issues/1684)
- Related: spec [0027](0027-classify-server.md) (the server and its settings), spec [0048](0048-joint-update.md) (feature lists)

## Goal

The sidebar account chip shows the person's own name on every client, never a device name, and the person can set it.

## Design

### Setting

One account-level name is stored on the server as the settings key `person.name`, 1 to 40 characters on one line with no leading or trailing space. `settings.get` reports it as `personName` (`null` when unset). `settings.update { personName }` sets it, and `personName: null` clears it. A real change appends one `settings` event, so every client updates. `maru settings set --name <text>` and `--no-name` do the same from the CLI, and `maru settings get` prints `name`.

No new method is added. A server that predates the setting leaves `personName` out of `settings.get`, and the app reads that as "this server cannot store a name".

### Fallback

The app shows, in this order: the name on the server, the macOS account's full name (`localAccountName`), then "You". It never shows a device name. A server without the setting shows the macOS full name or "You" and keeps today's behaviour otherwise.

The mobile app has no local account name, so it shows the server's `personName` when present and otherwise "You" ("나" in Korean). The name appears in the home top bar avatar and the Settings profile hero; the paired device name stays in Settings → Devices. An older server without `personName` falls back to "You".

### Where it shows and is set

- The sidebar account chip and its initial, and the account menu header. The menu header has a muted second line "on <device name>"; devices keep their names in Settings → Devices.
- Settings → General has a **Name** row, first in the section, with a field and Save. An empty field clears the name. On a server without the setting the row shows the update-needed notice and no field.
- Get started has one field, "What should your bots call you?", prefilled with the macOS full name, with Save and Not now. It shows only while the server supports the setting and no name is set.

### Bots

The profile section of a bot's prompt starts with one line, `The person you work for is called "<name>". Address them by that name.`, when a name is set. Changing the name changes that line on the next turn that reads the profile, the same as an edit to `profile.md`.

## Not in this change

The sender label of the person's messages in team chats and bot-to-bot exchanges still reads "You". The prompt line is not frozen per session.

## Test plan

- Server: the setting stores, reports, clears, and emits one event per change; the CLI parses `--name` and `--no-name` and refuses a bad name; the prompt carries the name line only when a name is set.
- Desktop: the chip shows the server name on two clients, then the macOS name, then "You", never the device; a server without the setting keeps the macOS name; the General row saves and clears the name, refuses 41 characters, and shows the notice on an old server; the first-run field prefills, saves, and skips; a second device sees a name saved on the first.
- `npm run ui:audit` states `settings-general-name` and `sidebar-account-chip`, in en and ko.
