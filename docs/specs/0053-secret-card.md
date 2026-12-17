# 0053. A bot asks for a secret with a secret card

- Status: accepted (with first implementation)
- Milestone: after M2
- Issue: #1266, #1279
- Related: [ADR 0022](../adr/0022-sealed-env-settings.md) (`env:` settings), spec [0039](0039-choice-card.md) (a card that ends the turn), spec [0042](0042-run-card.md) (the run card and `device exec --interactive`), spec [0028](0028-connectors.md) (connector key fields), spec [0044](0044-models-page.md) (API key accounts)

## Goal

When a bot needs an API key or a token, the only path today is `maru device exec --interactive`: a terminal card that runs a shell `read`. Paste does not work there, the person sees a raw shell command instead of a form, and bots write ad hoc scripts to store the value.

A bot posts a **secret card** instead. The person pastes the value into a masked field. The value goes from the app straight to Maru Server, which seals it at the target. The bot gets only Saved or Cancelled.

## User stories

- My bot needs an Anthropic key. It posts a card titled "Anthropic API key" with the reason and "Saves to account:anthropic/work". I paste the key, press Save, and the card shows Saved, "Stored in account:anthropic/work", `••••`, and the last four characters. A new API key account appears in Models, and the bot's next turn starts with "Saved: Anthropic API key is stored in account:anthropic/work."
- I do not want to give the key. I press Cancel. Nothing is stored, and the bot is told "Cancelled".
- I come back an hour later. The card says Expired, and Save is gone.

## Scope / non-goals

| In | Out |
| --- | --- |
| `maru ask --secret`, the `secret` field on an assistant message, `secret.answer` | Showing a saved value again |
| Targets `account:<id>`, `account:<provider>/<id>`, `connector:<connector>/<label>:<field>`, `device:<device>:<path>`, `env:<NAME>` | Showing a saved value again |
| `--check <kind>` validation before saving | Lending an env setting to a shell run or an ACP Worker |
| The desktop card: masked field, paste, show and hide, Save, Cancel, error, saved, cancelled, expired | Paste in the in-chat terminal card (#1144) |

## Design

### Data

An assistant message may carry `secret`:

```ts
secret: {
  label: string               // 1 to 80 characters
  reason: string              // 1 to 200 characters, one line
  target: string              // account:…, connector:…, device:…, or env:…, at most 300 characters
  check?: "anthropic-key" | "openai-key" | "google-key" | "xai-key" | "openrouter-key" | "exa-key" | "brave-key" | "tavily-key"
  expiresAt: string           // ten minutes after posting, like an approval
  outcome?: { by: "saved"; last4: string } | { by: "cancelled" } | { by: "expired" }
}
```

`last4` is the last four characters of a value of at least 12 characters, and empty for a shorter value. The row is stored with `post: "reply"`, and its `text` is a plain-text copy for clients and the model context of the next turn. Before an answer it says where a value would go, so it never claims a secret is stored before the write. Once the card is answered, `storeOutcome` rewrites the text to `Stored in <target>` when saved, and `Not stored: <target>` when cancelled or expired:

```text
Anthropic API key

To answer with Claude

Saves to account:anthropic/work
```

### Targets

| Target | What Save does |
| --- | --- |
| `account:<id>` | Replaces the sealed key of that API key account |
| `account:<provider>/<id>` | Adds an API key account with that provider, labelled with the card's label, or replaces the key when it exists. `openai-compatible` needs a base URL, so it is refused |
| `account:exa/<id>`, `account:brave/<id>`, `account:tavily/<id>` | Stores that web search provider's key ([spec 0060](0060-web-search.md)), not a model account. The id is ignored: one key per provider. The key is always tested with one search first, and the card does not store `check`, so an app built before these kinds still reads the card |
| `account:apns/<TEAM ID>.<KEY ID>` | Stores the APNs `.p8` key for iPhone push ([spec 0082](0082-push-notifications.md)), not a model account. Both ids are 10 capital letters or digits. The text may be pasted as one line. The key is always checked with one APNs request first, `--check` is refused, and `last4` stays empty. It is sealed as one entry `apns` and nowhere else |
| `connector:<connector>/<label>:<field>` | Seals that secret field of the connection with that label and keeps its other fields. When no such connection exists and the field is the connector's only secret field, it adds the connection |
| `device:<device>:<path>` | Writes the value to that file on the device with mode 0600. `<device>` is a device id or a unique name, and `primary` is the primary. `<path>` starts with `~/` or `/`, has no `..` part, names a file, and must be inside the home folder of the account that runs Maru on that device. Its folder must exist. Nothing else is created |
| `env:<NAME>` | Seals an env setting and binds it to the asking bot, so that bot's Workers can name it with `--env` (ADR [0022](../adr/0022-sealed-env-settings.md)). `env.list { bot? }` returns `{ envs: [{ name, updatedAt }] }` for that bot, never a value; a bot caller may name only itself, and a person must pass `bot`. `maru env ls [--bot <id>]` prints one name per line |

#### Device files

`device.secret` is a device request (spec 0027, device requests) with params `{ path, value }` and result `{}`. The device expands `~/` against its own home folder, refuses a path outside it (`forbidden`), a missing folder (`not_found`), and a target that is not a file (`invalid_params`), writes the value to a temporary file in the same folder created with mode 0600, syncs it, and renames it over the target. The value is in the request body only. It is never in a command line, a `device.exec` script, or a file on the primary.

- **The primary** writes the file itself.
- **A joined device** gets `device.secret` over the join channel. A device that does not list it fails the Save with the update notice of spec 0048, and an offline device fails it with "device <name> is offline", both shown on the card with the card still open.
- **An ssh device** gets the value on the standard input of one `ssh` command that runs a fixed script. The script resolves the folder with `cd -P`, refuses one that leaves the home folder through a link, and writes through `mktemp`, `chmod 600`, and `mv`. The path is quoted into the script, and the value is never part of it.

The bot's next turn is told `Saved: <label> is stored in device:<device>:<path>.`, and the person sees the same on the card.

#### Checks

`--check <kind>` names what the value must be. The kinds are `anthropic-key`, `openai-key`, `google-key`, `xai-key`, and `openrouter-key`, plus `exa-key`, `brave-key`, and `tavily-key`, which run one search with the value instead. A web search target takes only its own kind. On Save, before anything is written, the server lists the provider's models with the value, the same call `account.test` makes for a stored key. A refusal keeps the card open and shows `<kind> check failed: <provider message>. Nothing was saved.`, with the value replaced by `••••` if the provider echoed it. A network failure shows the same way, and the person can press Save again. A check is independent of the target, so a CLI that reads an Anthropic key from a file on a device is checked too.

The server checks the target when the card is posted and again on Save, so a bot learns at once that a target is wrong, and a card whose target went away fails on Save with an error the person sees on the card.

### Asking

`maru ask --secret <label> --to <target> [--check <kind>] "<why>"` runs inside a turn. It calls `conversation.post` with `post: "secret"` and `secret: { label, reason, target, check? }`. The server checks the target, stores the card, marks it unread, raises a reply notice, writes an audit row `secret.ask` for the bot, and ends the turn as `done`, like a choice card. `--secret` cannot be combined with `--run` or `--option`.

### Answering

`secret.answer` takes `{ by: "save", message, key, value }` or `{ by: "cancel", message, key }` and returns the card.

- A bot caller is refused. The bot gate refuses the method before it runs.
- An answered card returns itself unchanged. A second Save does not write again.
- A card past `expiresAt` is stored as `expired`, and the call fails with `conflict`.
- Save runs the check when the card has one, then writes the value to the target. On failure the card stays open, keeps its "Saves to <target>" text, and the error goes back to the person; nothing is stored. On success the card stores `saved` with `last4`, the message text becomes "Stored in <target>", an audit row `secret.save` names the person, and the person's next message "Saved: <label> is stored in <target>." starts the bot's next turn.
- Cancel stores `cancelled`, writes `secret.cancel`, and posts "Cancelled: <label>. Nothing was saved."

`maru secret save <message>` reads the value from stdin (a masked prompt on a terminal), and `maru secret cancel <message>` cancels, so the method has a command like every other one.

### Desktop

The card is drawn in place of the bubble (DESIGN.md, Secret card). The label is the title, then the reason and the target. The field is a password input where paste works, with a show and hide toggle. Save and Cancel use the run card's buttons. A double click sends once. A refusal is shown on the card and Save works again. The field is cleared after Save. A saved card shows `••••` and the last four characters, and cancelled and expired cards show their state with no field.

The card needs no new element for the new targets: the target line says Saves to the target while open, Stored in once saved, and Target when cancelled or expired; a refusal from a check, an offline device, or a missing folder is the server message in the card's existing error line. `npm run ui:audit` states: `secret-card-open`, `secret-card-error`, `secret-card-saved`, `secret-card-cancelled`, `secret-card-expired`.

## Security & approvals

The value travels only in `secret.answer` from the person's client to the server and into the sealed store. It is never put in a message, a turn, an event, an audit row, the model context, or a log. The bot gate refuses `secret.answer` from a bot, so a bot cannot fill its own card. Audit rows record who asked (`secret.ask`, `bot:<id>`) and who answered (`secret.save` or `secret.cancel`), with the target and never the value.

## Test plan

- `apps/server/src/conversations/secret-card.test.ts`: `maru ask --secret` posts a card and ends the turn; Save adds an API key account; the value is in the sealed store and not in any database row, any file under the data directory, the daemon's stderr, the messages, or the model requests; a second client sees the saved card; an existing account key is replaced and a short value hides its last characters; a connection field is sealed and the other fields kept; Cancel stores nothing and tells the bot; an expired card is refused and stored as expired; an unknown target is refused before posting; a bot cannot answer.
- `apps/server/src/devices/secret-file.test.ts`: the file is written with mode 0600 and no leftover; a loose existing file is tightened; a missing folder, a path outside home, a relative path, a `..` path, and a folder target are refused; the ssh script writes the same way, refuses a folder that leaves home through a link, and carries the value only on standard input; a joined device writes the file on its own disk and the primary holds the value nowhere; a device that does not list `device.secret` shows the update sentence; an offline device is named.
- `apps/server/src/conversations/secret-card.test.ts` adds the main device target end to end, the env target, a reserved env name, a locked store that keeps the card open with its error and `Saves to` text, `env.list` and `maru env ls` scoped to a bot's own names without values, and `--check` with a refusing and an accepting provider.
- `apps/server/src/workers/env-lend.test.ts`: a Worker with `--env` sees the value in its environment and the value is in no row or run file; a name that does not exist, a name bound to another bot, and a Worker that Maru does not launch are refused; a rerun after the setting was removed names it in the error; a bot that names an env setting before the person answers its open card is told the card is still open, and one whose card expired is told to ask again.
- `apps/server/src/workers/acp-workers.test.ts`, `acp-ssh.test.ts`, and `acp-joined.test.ts`: an ACP Worker with `--env` on the primary, on an ssh device, and on a joined device sees the value in its agent's environment, and the value is in no Worker row, transcript, log line, or file under either data folder or the ssh device's home. `sdk-workers.test.ts`: an Agent SDK Worker gets it in the SDK's environment.
- `packages/protocol`: samples for `conversation.post` with `secret`, `secret.answer`, a message with a saved card, `device.secret`, and `worker.start` with `env`.
- `apps/desktop/src/renderer/assistant/SecretCard.test.tsx`: masked field, show and hide, one call for a double click, Cancel, a refusal that can be retried, and the saved and expired states.

## Open questions

- Removing an env setting has no command yet. Should the person remove one from the app, and should a shell run get a setting through a device request that keeps it out of the command line?
