# 0042. A bot posts a command the person can run with one press

- Status: accepted (with first implementation)
- Milestone: after M2
- Issue: #779, #1614 (the result on the card and its delivery), #1810 (any program on the main device)
- Related: spec [0027](0027-classify-server.md) (§2.3 turns, `conversation.post`), spec [0039](0039-choice-card.md) (the choice card and the turn that ends on the card), spec [0028](0028-connectors.md) (draft cards and approval rows)

## Goal

A bot sometimes needs a `maru` command run on the primary as the person: writing the shared profile, adding a hook, or anything else the bot itself must not do. Today the bot prints the command and the person copies it into a terminal.

The same holds for any other program on the main device, such as `tailscale serve 8080` or `crontab -l` (#1810).

A bot posts a **run card** instead: the exact command, a one-line reason, and the buttons Run and Dismiss. Run executes that command once. The output comes back into the conversation as the person's next message, so the bot continues.

## User stories

- My bot wants to save a preference. It posts `maru profile write --text "Likes tea"` with the reason "Save a preference". I press Run. The profile is written, the card shows exit code 0 and locks, and the bot's next turn sees `wrote profile`.
- The command on the card is not the command I meant. I press Dismiss. Nothing runs, the card says Dismissed, and the bot is not woken.
- I leave the card. It expires and shows Dismissed, the same as if I had dismissed it.
- A client that does not draw run cards shows the reason and the command as text.

## Scope / non-goals

| In | Out |
| --- | --- |
| `maru ask --run`, the `run` field on an assistant message, an approval of kind `run`, any program and its arguments | Shell syntax (a pipeline, a redirect, `;`, `&`, `$`), or a second press of Run |
| Run and Dismiss on desktop and web, the exit code after Run | Editing the command on the card |
| The plain-text copy in `text` | A run card posted from outside a bot turn |

## Design

### Data

An assistant message may carry `run`:

```ts
run: {
  command: string             // 1 to 4000 characters, the exact command
  reason: string              // 1 to 200 characters, one line
  binding: string             // sha256 hex of the command, 64 characters
  approval: string            // the approval row
  outcome?: { by: "ran" | "failed"; exitCode: number; output?: string; result?: string } | { by: "dismissed" }
  device?: string             // a device card: the command runs there, in a terminal (#957)
  exec?: string               // set while that terminal is open (terminal.open target exec)
}
```

`outcome` is absent while the card is open. A finished outcome carries `output`, the start of the redacted output cut at 1000 characters with `…`, and `result`, the id of the message that carries the whole output to the bot (#1614). That message is a `user` row with `runResult` set to the card's `approval`. The card's own row is stored like any assistant message, with `post: "reply"`, and its `text` is a plain-text copy:

```text
Save a preference

maru profile write --text "Likes tea"
```

Anything that reads only `text` shows that copy: the model context of the next turn, previews, notifications, and `maru conversation read`. A desktop build from before this spec refuses a frame with the new field, like every protocol change, and needs the update that draws the card.

The approval row uses kind `run`. Its `detail` is the exact command, its `binding` is the same hash, and its `tool` is the command clipped to 200 characters so the existing label fits. The decision is `allow-once` for Run and `deny` for Dismiss, the same decisions an ask approval already uses. The row is inserted directly. It is not a waited approval: ending the turn would deny one of those, and a run card ends the turn immediately.

### Posting

`maru ask --run "<command>" "<why>"` runs inside a turn. It calls `conversation.post` with `post: "run"` and `run: { command, reason }`. The CLI and the method both refuse a command that contains a shell metacharacter (a pipe, an ampersand, a semicolon, an angle bracket, a backtick, a dollar sign, a backslash, or a newline), an unmatched quote, a command over 4000 characters, a blank reason, a reason over 200 characters, or a reason that spans more than one line. `--run` cannot be combined with `--option`.

A command whose first token is `maru`, followed by at least one more, is a **maru card**: it has no `device` and runs as described under Run and Dismiss. Any other program without `--device` becomes a card for the **main device** (#1810): the server sets `device` to the primary's device id, so it is a device card in every way (A command on a device, below), and the app names that device on the card. A server with no main device refuses it with `invalid_params`.

Shell operators stay refused on every card. The command is split into argv and started without a shell, so the person reads exactly the program and arguments that run; allowing operators would need a shell, and a line such as `a; b` or `a $(b)` runs more than the card seems to show at a glance. A bot that needs two steps posts two cards.

On the main device, a program that gains privileges (`sudo`, `su`, `doas`, `pkexec`, matched by the first token's file name) cannot work when the server runs with the no-new-privileges flag, as the systemd unit sets `NoNewPrivileges=yes`. The server reads `NoNewPrivs` from `/proc/self/status`, and when it is set refuses such a card at post with `invalid_params` "sudo, su, doas, and pkexec cannot work from a run card on this device: …", so the bot tells the person to run it in their own terminal instead of posting a card that fails. Changing the unit is out of scope.

The server stores the card and the approval, marks the message unread, raises a reply notice, writes an audit row `tool.ask` for the bot, and ends the turn as `done`. The card is the turn's reply, so no reply row follows. The bot's skill text and the per-turn command list tell it to use `maru ask --run` when a command has to be run by the person, that any program without shell operators works, that sudo cannot work from a card under the service, and to write nothing after it.

The binding is `approvalBinding` of `{ address: "maru", tool: "run", arguments: { command } }`, the same canonical hash an approval already uses.

### Run and Dismiss

Run calls `approval.resolve` with `allow-once`. Before the row leaves `pending`, the server checks that the hash of the stored command still equals `binding`, and that the message carries that same command and hash. A command changed after posting is refused with `invalid_params` and the card stays open. The desktop treats `conflict` as already resolved, so a changed command does not use that code.

The winner of the pending update runs the command once, on the primary, as the person: the nested `maru` call has no turn token, so it is a local caller and not the bot. The command is the stored argv, not a shell. Exit 0 locks the card as `ran`. Any other exit locks it as `failed` and still posts the output, so the bot can continue. The output is redacted (a line that looks like a token, a password, or a key becomes `[redacted]`), trimmed, and cut at 4000 characters with `… trimmed`. Empty output is `(no output)`. The server locks the card with the outcome, its `output`, and `result` first, so the card shows the result the moment the command exits. Then it posts the text with `conversation.send` as message `result`, marked `runResult`, which starts the bot's next turn (#1614).

The run result is not the person's message. If the bot has a running turn, the result's turn waits like a queued message, but it is not in `conversation.queue.list` and `conversation.queue` events, and `conversation.queue.edit`, `remove`, `move`, and `sendNow` answer `not_found` for it. While it waits, reads leave it out like any queued message, so the card shows the result as pending. When the running turn ends, the result's turn starts and the message appears. Stop ends it with the other queued turns, as it did before. The model context reads it as before, as the user's next message with the output.

Dismiss calls `approval.resolve` with `deny`. The card's outcome becomes `dismissed`. An approval that expires is concluded the same way, with no decided-by, and the card shows Dismissed. Neither one starts a turn.

After Run the card shows the result and locks on every client through the message event. A second resolve does not run the command again.

The new fields are optional, so older peers keep working (spec [0048](0048-joint-update.md#feature-lists)): an app built before #1614 parses frames with open fields, ignores `output`, `result`, and `runResult`, and shows the result as the person's message, as it did before. A newer app talking to an older server gets no `output`, so the card shows the exit code alone and the result message as a bubble. No method, event kind, or device request is added.

### A command on a device (#957)

`maru ask --run "<command>" --device <device> "<why>"` posts a card whose command may be any program with its arguments, still without shell syntax. The card carries `device`, and the binding hashes `{ command, device }`, so Run cannot move it to another device. Run consumes the approval once and sends one `terminal.new` request to the connected Classify app on the selected device (spec 0106); it never starts an OS terminal, runs the command directly, or redirects to another device. Success locks the card as `ran` with "Opened in Classify Terminal on <device>." A missing or unsupported app locks it as `failed` with `exitCode: 1` and connection or update guidance; an uncertain dispatch after sending (timeout or disconnect) locks it the same way with output stating that execution is unknown, telling the person to check the target Classify terminal before any retry, and stating that no automatic retry happens. A second resolve does not dispatch again or write a second outcome. `card.exec` is not set for a device Run card. A bot's interactive `device.exec` card stays as described in spec 0027 §2.9: while the card waits, the composer shows a notice instead of the queued-message strip, and a chat reply cancels the exec and reaches the bot.

### Desktop and web

The card is drawn in place of the bubble (DESIGN.md, Run card). Desktop and web share that renderer. The reason is the title. The command is a monospace block that scrolls when it is long. Run and Dismiss use the same buttons as a draft card's Send and Discard. A double click resolves once. The buttons stay disabled, labelled Running… or Dismissing…, until the message arrives with an outcome. A finished card reads Done for exit 0 and `Exit N` otherwise, and shows `output` in a monospace block under the command. While the message named by `result` has not arrived, a note says it goes to the bot when its current reply ends. The result message itself is not drawn as a bubble; the app maps `runResult` to a hidden message. A refusal is shown on the card and the buttons work again. A run approval is tracked so Run can resolve it, and it does not join the ask dock.

A device card's Run reads Run in terminal, with a line under the command that names the device (Runs on <name>, in a terminal there) and says that what the person types stays out of the chat. Until the device list arrives the line reads as before, without the name. While `exec` is set the card shows Waiting for your answer in this terminal, a line saying that replying in chat also cancels it, a terminal in control mode, and a Skip button that cancels the exec and tells the bot it was skipped.

`npm run ui:audit` states: `run-card-open`, `run-card-ran`, `run-card-failed`, `run-card-pending`, `run-card-dismissed`, `run-card-device`, `run-card-running`.

## Security & approvals

A card holds one program and its arguments, never shell syntax. A maru card runs in the server as the person; any other card opens in the Classify terminal of the device it names, the main device when the bot gave none, and only when that device has a connected supported Classify app. The press consumes the approval once, runs or dispatches the command whose hash was stored once, not as the bot and not through a shell, and never retries or falls back to an OS terminal or direct execution. The binding of a device card covers `{ command, device }`, so neither can change after posting. Only a person can press Run: `approval.resolve` refuses a bot, a connector, and any caller that is not the local CLI or a paired app device (#1670).

Issue #1810 does not widen what a bot can reach. Before it, a bot could already post any program for the main device with `--device <main device>`; the default only drops that flag. Running any program still needs the person's press on the exact command, so no ADR records a trust change. Output is redacted before it is posted. Audit rows record who posted the card (`tool.ask`, actor `bot:<id>`) and who ran or dismissed it (`tool.allow-once`, `tool.deny`, or `tool.expire`).

## Test plan

- `apps/server/src/conversations/run-command.test.ts`: argv of a quoted `maru` command, the binding, refusals for shell syntax, an unmatched quote, a long command, and a reason that is blank or more than one line. Output is redacted and trimmed. The CLI refuses shell syntax and `--run` combined with `--option`.
- `apps/server/src/approvals/run.test.ts`: Run applies `maru profile write` once and the next turn sees the output; a changed command cannot be run; a failed `maru` command locks with its exit code and still posts the output; Dismiss and expiry lock the card as dismissed and do not start a turn. Audit rows name the bot and the device.
- `apps/server/src/exec/device-exec.test.ts` (#1810, #2770): a non-maru card without `--device` binds the main device; Run sends one `terminal.new` to the supported app on that device and locks as `ran`; a missing app, unsupported app, timeout, and disconnect lock as `failed` with `exitCode: 1` and the required guidance or unknown-outcome text, with no OS launch, no direct execution, no retry, and one outcome for duplicate resolves; shell operators are refused. `apps/server/src/conversations/run-command.test.ts` and `apps/server/src/cli/device-exec.test.ts`: any program is accepted, a maru command is told apart, and shell operators are refused. `apps/server/src/exec/privilege.test.ts`: sudo and its kin are named and the no-new-privileges flag is read. `apps/server/src/loop/context.test.ts`: the commands text and the maru skill say any program works. `RunCard.test.tsx`: a device card names its device.
- `apps/desktop/src/renderer/assistant/RunCard.test.tsx`: the command, one resolve for a double click, Dismiss, a refusal that can be tried again, and the ran, failed, and dismissed states.
- `apps/desktop/src/main/server/approvals.test.ts`: a run approval resolves and stays out of the ask dock.
- `apps/server/src/exec/device-exec.test.ts`: a device card binds its device, Run opens the terminal on a joined device, and the typed line stays out of the posted output and every stored row; a card for an unknown device is refused.
- `apps/server/src/approvals/run.test.ts` (#1614): the card's outcome has the output and the id of the result message; with the bot's turn still running, the result is not in the queue, cannot be edited or removed, and is left out of reads until that turn ends, and then its turn runs.
- `apps/server/src/exec/run.test.ts` (#1614, real tmux): the exec window has an empty `remain-on-exit-format`.
- `apps/desktop/src/renderer/assistant/RunCard.test.tsx` (#1614): Done with the output, `Exit N` with the output, a finished device card with no terminal, the pending note, and a timeline that hides the result message and marks the card pending until it arrives. `apps/desktop/src/main/server/assistant.test.ts`: a `runResult` row maps to a hidden message.
- `npm run ui:audit` states `run-card-open`, `run-card-ran`, `run-card-failed`, `run-card-pending`, `run-card-dismissed`, `run-card-device`, and `run-card-running`.
