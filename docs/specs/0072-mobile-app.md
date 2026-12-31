# 0072. Mobile app

- Status: accepted (with the first implementation)
- Date: 2026-12-10
- Issue: #1639
- Related: spec [0027](0027-classify-server.md) (pairing, the signed hello, event replay), spec [0018](0018-bot-first-conversations.md) (one main conversation per bot), spec [0024](0024-notifications-and-unread.md) (unread), spec [0082](0082-push-notifications.md) (push notifications)

## Goal

A person talks to their bots from a phone. An Expo app in `apps/mobile/` pairs with Maru Server as a `client` device and covers what a person does away from the computer: read and send messages, answer approvals, start chats, and change a bot or a setting. Maru Server changed only to send push notifications ([spec 0082](0082-push-notifications.md)).

## User stories

- On a new phone I type a name for the phone, the server address, and the code from `maru device pair`, or I tap **Scan QR code** and point the camera at the pairing QR code on the desktop, or I open a `classify://pair` link (`maru://pair` also works). The app pairs in one step and opens on my bots. Settings → Devices on the desktop shows the phone under that name.
- When I scan a QR code, scan something else, or open a pairing link on an already paired phone, the app tells me what happened: it keeps scanning for a non-Classify QR code, keeps my existing pairing with a notice, and explains a Connect key link or a broken link inline.
- I open a bot and ask something. The reply streams in, with its tool steps folded into one line.
- A bot waits for an approval. The inbox button shows a count, and I allow or deny the call from the phone.
- I tap the new chat button and start a quick chat with one bot, a team chat with two to eight bots, or a new bot from a template.
- I swipe a chat to pin its bot or delete a quick or team chat. A long press opens the same actions.
- I change a bot's look, model, effort, or permission, create and delete routines, and read its work files.
- I change web search providers and their order, set or test the TypeSafe key, and change voice engines, the read-aloud voice, and the external voice server.
- I add, rename, remove, and test accounts from Settings → Models, sign in to a subscription with a browser code or device code, or use an API key where the engine accepts one.
- I switch the app between English and Korean, and between light and dark.
- A bot asks a question with a choice card. I tap an option and the card locks with that row checked. If I type a reply instead, the card shows “Answered in chat”.
- I react to a message with an emoji from the reaction picker, see reactions under the message, and tap a reaction chip to add or take back my own reaction.
- On a person's team post I tap **Let another bot answer** and pick a team member from the action sheet to answer it instead.
- I edit an existing team's name, coordinator, and members from the phone, reroute a routed team post to another member, and read that team's routing log.
- A bot offers a hand-off in a chat. I keep the request here or hand it over, the countdown pauses only while I type or pick attachments, keeps running when I leave the chat or background the app, and I undo an automatic hand-off before the target replies.

## Scope

| In | Out |
| --- | --- |
| Pairing, reconnect, and replay after `lastSeq` | Android push (FCM) |
| Home, chat, choice cards, approvals, new chat, bot info | Attachments, media, terminals, notes |
| Message reactions (`message.react`) and asking another bot to answer a team post (`team.reroute`) | |
| Quick chat (`quick.open`), team chat (`team.create`), new bot (`bot.create`) | |
| Editing a team after it is made (`team.update`), post reroute (`team.reroute`), route log (`team.routeLog`), hand-off cards (`handoff.answer`, `handoff.hold`, `handoff.undo`) | |
| Settings: General, Notifications, Models (accounts), Usage, Memory, Web search, Team routing, Voice, Connection, Devices | Connecting apps (OAuth needs a loopback redirect the phone cannot serve) |
| Account add, rename, remove, test, and sign-in (code, wait, key, cancel) | ChatGPT subscription sign-in on the phone (see Phone-safe alternatives) |
| Routine create and delete from a bot | Moving the main device, imports, plugins |
| Connectors as a read-only list | |
| English and Korean | Other languages |
| Demo mode with fixtures | Store builds and signing |
| iPhone push through APNs (spec 0082) | |

## Design

### Package

`apps/mobile/` has its own `package.json` and lockfile and is not in the root `workspaces` (`!apps/mobile` excludes it from `apps/*`). The root `npm ci` stays free of Expo and React Native, and the root checks do not run in `apps/mobile/`.

`react-native`, `react-native-web`, `react-native-svg`, and the `expo` packages follow the versions pinned by the installed Expo SDK (`npx expo install --check`). Dependabot ignores them so a version bump cannot drift ahead of the prebuilt native frameworks in `ExpoModulesCore.xcframework`.

The app reads the protocol and the shared visualize package from `packages/protocol/src` and `packages/visualize/src`, the same source the server and the desktop build from. `src/protocol/index.ts` and `src/visualize/index.ts` re-export them. `metro.config.js` adds both folders to `watchFolders`, adds `apps/mobile/node_modules` to `nodeModulesPaths` for shared runtime dependencies such as `parse5`, and resolves their `./x.js` imports to the `.ts` files. A protocol or visualize change that breaks the app fails `npm run typecheck` in `apps/mobile/`.

### Pairing and the connection

Pairing posts the code, the phone's name, and an Ed25519 public key to `/pair` on the server address, as the desktop does. The secret key and the pairing stay in SecureStore (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`). The name is required, so the device list never shows a nameless phone. Settings → General renames this phone with `device.rename`.

One WebSocket follows spec 0027 §2.4: `challenge`, then `hello` signed with the key and carrying `lastSeq`, then the replayed and live events. A closed socket reconnects with back-off (1 s doubling to 30 s, with jitter). Returning to the foreground reconnects at once. `version_mismatch`, `unauthorized`, `revoked`, and `moved` stop the retries and show the reason. A `reset` event reloads everything.

Optional headers go with every request and the socket, for a Cloudflare Access service token.

Pairing also accepts a QR code or a `classify://pair` link (`maru://pair` is a compatibility alias), validated by the protocol's `parsePairingLink` (`src/lib/pairLink.ts`):

- An address link (`u` server address, `c` code, optional `n` device name) prefills the form, shows the device name without asking for it again (default `iPhone`), and pairs at once. On failure the fields stay filled and show the inline error. A 401 asks for a new QR code or code; 409, unreachable, Cloudflare Access, and a non-Classify answer map to their own messages.
- A Connect key link (`s`, `k`, `r`, `c`) is accepted and explained inline: this phone build pairs over the address only, so it asks for an address QR code.
- A malformed pair link opens the pair screen with an invalid-link error. Other URLs are ignored.
- When the phone is already paired it keeps the pairing and shows a notice; only disconnecting replaces it.

The pair screen's **Scan QR code** button opens a camera sheet (`src/components/QrScannerSheet.tsx`) that requests camera permission only when opened. Granted permission shows the preview and denied permission shows an explanation with **Open Settings**. The unavailable note appears only when the camera fails to mount or, on web, when the browser reports no camera; manual entry stays available. The sheet scans QR codes only, debounces repeated payloads, stops on a pair link, and keeps scanning with “Not a Classify pairing QR code” for anything else. Closing the sheet or leaving the screen stops the camera.

Deep links are handled in the root layout for cold starts (`Linking.getInitialURL`) and foreground wakes (`Linking.addEventListener('url')`) after the store has booted, so a cold start cannot bypass the already-paired guard. `+native-intent.ts` returns `null` for pairing links so Expo Router does not show an unmatched route. Link values and codes are never logged or saved before pairing succeeds (`src/lib/pairLink.ts`, `src/lib/pairSession.ts`, `src/lib/pairIntake.ts`). `app.json` declares the `classify` and `maru` schemes and the `expo-camera` plugin with the Classify camera permission sentence.

### Home

The home header reads like the desktop sidebar: Pinned bots, then Teams, then Bots, then Chats. Pinned bots sit on top under a **Pinned bots** section label: one large hero, or a centered grid. The pins are the desktop's `prefs.pins`, so both apps show the same order. Teams sit above Bots: each team row shows the composed member avatars, the team name, the member count, and an unread count like the desktop team row. Tapping a team row opens the team chat. The other bots follow in a strip, then the chats by last activity: main chats, then quick chats and briefings folded under one row. Team chats live only under Teams and are left out of the Chats list. Search still finds matching teams and chats together, with no Teams section while searching. Team order follows the server order for now; desktop team ordering (#2409) can share its ordering helper when it lands.

Swiping a chat right pins or unpins its bot. Swiping left deletes a quick chat (`quick.clear`) or a team (`team.delete`); a main chat has no delete. Every delete asks first in a sheet. A long press opens the same actions, plus Bot info. A long press on a team row also offers **Edit team** and **Routing log**.

The new chat button sits right of the search field. It opens a screen with Team chat, New bot, and the bots for a quick chat:

- Quick chat calls `quick.open` and opens the chat it returns.
- Team chat takes a name, two to eight bots, and a coordinator: the orchestrator bot when one is picked, else the first. `team.create` gets the coordinator first in `members`.
- New bot takes a name and a blank start or a template from `bot.templates`. A template fills the name with its role. `bot.create` gets a random look, the template, and `greet: true` with the app's language; an older server that refuses `greetingLanguage` gets the call again without it.

The new chat opens on top of home, so back returns home.

### Chat

The thread is an inverted list of stored messages, plus the streaming draft from `message.delta`. Tool steps fold into one line per run. Approval cards show inline. In a team chat, each bot's name shows when the speaker changes. The title opens Bot info, except in a team; a team chat's header instead has an **Edit team** button that opens team settings. While the server routes a team post, its ephemeral `team.classifying` event puts a **Classifying...** (`chat.classifying`) working row under the speaker it names, moving from the coordinator to the chosen member; a running turn for that member replaces it, and reconnecting clears stale entries.

A routed team post whose server lists `team.reroute` shows a small reroute button under the user bubble when at least one team member does not answer. Tapping it opens a sheet with **Let {name} answer instead** for each non-answering member. Choosing one calls `team.reroute`, patches the post's `teamRoute` from the result, and updates the open route log's roles and corrections; the server's `message` event updates the same post live. A failure shows the reason in the chat banner, and an older server error shows the update-needed notice.

An event row with `route` (`HandoffRoute`) draws a hand-off card. In `ask` mode with offered parts it shows one line per part (`This fits {name} better: {reason}`), the countdown when running (`Handing over to {name} in {seconds} s` or `Keeping it here in {seconds} s`), **Keep here**, and **Hand over** / **Hand over now**. The card holds or releases the countdown with `handoff.hold`: it releases when the composer is empty, and pauses only while the composer has text or attachments are picked. Leaving the chat, backgrounding the app, or unmounting the card does not pause it. The countdown shows the remaining seconds from the server `expiresAt`. After an answer the card shows the part lines; an `auto` row shows the same lines and offers **Undo** (`handoff.undo`) on a handed part until that bot replies. Answer, hold, and undo patch the card from the server result and again from the `message` event. A server without `handoff.answer` shows the card lines without buttons; an error shows the reason under the card. Re-running `handoff.hold` or `handoff.undo` from another device updates the card through the same event.

Assistant replies render fenced `visualize` blocks inline in a `react-native-webview` WebView loaded from local HTML, with the shared sanitizer and CSP, the `--viz-*` palette from the app theme, a nonce-scoped height script reporting a clamped 24-640 px height, and the `chat.visualize.title` accessibility label. The WebView has no remote URL, no file access, no storage or cache, and allows navigation only to `about:blank`. Other languages, indented blocks, streaming drafts, Expo web, and empty or 64 KiB+ blocks keep the existing code block; each block in a reply renders separately.

Finished assistant replies with text show a speaker button, "Read aloud", when the server lists `voice.tts.open`; while loading or playing it shows a spinner or stop icon labelled "Stop reading". A press opens a server text-to-speech session (`voice.tts.open`, `voice.tts.read`, `voice.tts.cancel`) and plays the PCM pieces in order, reading one piece ahead. A second press, another reply's button, or leaving the conversation stops playback and cancels the session. The button is hidden when the server does not list `voice.tts.open`. Failures show the desktop notices in the chat banner: missing or unready engine with the install command, nothing to read aloud, update needed, or "Read aloud failed." with the server's message. Native playback writes each short piece to a temporary WAV in the cache folder through `expo-audio` and deletes it after playing; the web build plays through the Web Audio API. Demo mode answers the `voice.tts.*` calls with a short tone.

Voice input: the composer microphone button starts speech-to-text when the device engine is available on iOS 26+ or the server has a ready speech-to-text engine. On iOS 26+ the app uses `ClassifySpeech` on the device; a missing locale or asset (`ERR_SPEECH_LOCALE`/`ERR_SPEECH_ASSET`) shows a notice that on-device recognition does not support the language or lacks language data and server speech recognition is used, then falls back to the server session. Other device failures fall back silently, and a refused microphone shows the microphone notice. The voice strip above the composer shows starting, listening, or transcribing, the resolved dictation language (한국어, English, or the BCP-47 tag), and cancel. While speaking, a provisional transcript appears in the composer input at the caret and each partial replaces the previous provisional segment; the final transcript replaces that segment and moves the caret to its end, and cancel, failure, or no speech restores the draft and original selection. Insertion adds a leading or trailing space like the desktop composer when the surrounding text has none. The strip shows no duplicate transcript.

Choice cards (`message.choice` on an assistant message, spec [0039](0039-choice-card.md)) draw in place of the message text: the question, then one row per option with its key badge (`A` to `F`), label, and optional description. Tapping a row sends the label as the next message with `replyTo` set to the card, like the desktop and the CLI, and locks the card at once. A failed send unlocks the card and shows the reason under the options. The answered card drops its raised surface: the picked row gets a hairline hover fill and a filled badge with a check, the other rows dim, and every row stays disabled. A card answered by a typed message shows “Answered in chat” on the right and no chosen row. Cards are disabled while offline. In a team chat the reply goes to the active conversation with `replyTo` set to the card's message id; the server routes it to the seat that holds the card. The optimistic picked key and the server answer come from `choiceCardState.ts` (`shownOf`).

Each user or assistant message (progress rows excluded) has a small **Add reaction** button when connected. Tapping it opens the action sheet with the picker row of the desktop's six reactions (👍 👎 ❤️ 😂 🎉 🙏, `src/lib/reactions.ts`). Under the message, reaction chips show the emoji and count; the person's own reaction is highlighted, and tapping a chip toggles it. The app toggles optimistically with `toggleReaction`, sends `message.react` with a fresh key and `remove: true` only when taking back the person's own reaction, and keeps any other actors' counts. A refusal restores the earlier chips and shows the chat banner “Classify Server didn’t take it: {error}”. `reaction` events key by message id and count the person (`bot: null`) and each bot once, so a reaction is the same in the team thread, merged member rows, and member seat threads. Reaction state is cleared on unpair and on a full reload.

A person's team post that carries `teamRoute` shows **Let another bot answer** under it when connected, the server lists the `team.reroute` feature, and at least one team member other than the current answerer remains. Tapping it opens the action sheet with one **Let {name} answer instead** row per candidate from `rerouteCandidates` (team member order, seats included, current `answer` roles excluded). Choosing one calls `team.reroute` with `post`, `bot`, and a fresh `key`; the returned `teamRoute` patches the post at once, and the server's `message` event keeps the team thread and the answering bot's member thread consistent. A failure shows “Couldn't change who answers: {error}”, or the update-needed notice on an older server. This is desktop's interaction: `conversation.post` on the server only accepts bot turns, so the phone uses `team.reroute` like the desktop's **Let another bot answer**. The badge derivation (`src/lib/unread.ts`) matches desktop: a hidden bot's `main` conversation is left out, its team unread still counts, and team-origin seat conversations are not counted as separate badge items.

### Chat extras

Message search: main and team chats show a search button in the header. Quick chats are not indexed by `message.search`, so they keep the empty header corner. Tapping the button opens a full-screen search surface with a focused query field and Cancel. The query is trimmed and needs at least two characters; after a 150 ms debounce the app calls `message.search` limited to the conversation's bot and filters hits to this conversation and its team seats, up to 50 hits. Each row shows the speaker (“You” for a user message, else the chat title), the time, and the server snippet with the matched words in bold. Tapping a result closes the surface, loads older pages with `conversation.read` until the message is in the thread (at most 20 pages), scrolls the thread to it, and highlights the row for four seconds; the matched query also highlights the matched words in a user bubble. Missing feature (`message.search`), offline, too-short query, empty results, and failed searches each show their own notice in the surface.

Reply suggestions: when the chat is connected, settled on a finished `reply` assistant message (not a progress post, unanswered choice, run or secret card, or non-done turn), has no pending approval, the server lists `conversation.suggestReply`, `settings.get` and the conversation allow reply suggestions (`replySuggest` is not false), and the composer is empty with no attachments and not editing, the app asks `conversation.suggestReply` once for that message's `seq`. A suggestion chip sits above the composer. Showing it marks `shown`; tapping it fills the composer, closes the chip, marks `used`, and focuses the input; its close button hides it and marks `dismissed`. Marks go through `conversation.suggestReply.mark` once per suggestion and event; errors show nothing. The data layer also exposes `resetSuggestions` (`conversation.suggestReply.reset`).

Message queue: opening a conversation (or reconnecting) loads `conversation.queue.list`, and live `conversation.queue` events replace the queue. When queued turns exist, a bar above the composer shows the count and “Sends when the run finishes”, or the delivery-waiting count and “Other members already have it” when every queued item waits on another member. Tapping it opens a bottom sheet listing the queued turns in order. Each shows its waiting bot when shared, and controls to move up or down, send now, edit the text inline (Save and Cancel; hidden for waiting turns), or remove (cancel for a waiting turn). Edits apply optimistically through `conversation.queue.edit`, `conversation.queue.remove`, `conversation.queue.move`, and `conversation.queue.sendNow`; a failed change rolls back and shows “Couldn’t change the queue” in the chat banner, with conflict and missing-turn copy of their own.

Retry and edit: a failed turn's `turn-failed` event renders as a failure card instead of plain event text, titled with the failed model or “Every model in the chain failed” when several attempts failed, listing each attempt with its outcome or the error text when there are no attempts. The newest failed or interrupted turn (newest turn in the conversation, or across team seats) offers **Try again**, which calls `conversation.retry` for that turn's conversation; conflicts, missing features, and failures map to banner copy. On an idle one-on-one chat, the newest own message (not a team or injected row) shows an **Edit** button under its bubble. Tapping it loads the text into the composer with an editing bar and Cancel, disables attachments and voice input, and Send calls `conversation.edit` for that message. The server's message events update the edited row and mark later rows replaced while the new turn runs. Cancelling restores the composer draft and attachments from before editing. Edit conflicts, missing messages, and failures show in the banner. Team user posts cannot be edited because the server rejects them.

Demo mode seeds one queued turn in `c-chief`, gives `c-research` a finished reply whose newest message `conversation.suggestReply` answers, searches both demo threads for `message.search`, and lets an edit update the demo thread and replace later rows.

### Selectable text

Message text, Markdown blocks, table cells, work files, and a bot's soul are selectable. `SelectableText` uses the iOS `ClassifySelectableText` native view (a read-only `UITextView`) when the build includes it, so a long press selects partial text with native handles while Markdown links stay tappable. Android, Web, and Expo Go fall back to React Native's `<Text selectable>`.

### Bot info and settings

Bot info writes with `bot.update`: name, look, the main model (the head of the fallback chain; the rest stays), effort, permission (full access asks first and sends `confirm: "full-access"`), and hand-off. Routines turn on and off with `routine.update` and run with `routine.run`. The routines card has **Add routine**, which opens `src/app/bot/routine.tsx`: name, prompt, and a weekly (weekdays plus one or more `HH:MM` times in the phone's time zone), interval (whole minutes or hours up to a week), or one-time (`YYYY-MM-DDTHH:MM` local time in the future) schedule. `src/lib/routineDraft.ts` validates and builds the `routine.create` schedule; `routine.create` assigns a new id and enables the routine. A routine's menu also deletes it after a confirmation sheet (`routine.delete`); the list refreshes when the bot info screen regains focus. Work files open read-only, and markdown renders. The soul shows read-only.

Settings keep the desktop's groups and order, minus what only a desktop does. Each section reads its method once connected and offers retry on failure. The profile hero and the home top bar avatar show the person's name from `settings.get` (`personName`), falling back to "You" ("나" in Korean) when the server has none or predates the setting; this phone's paired device name stays in Settings → Devices.

### Team settings and routing log

A team's edit button, or **Edit team** in the team's long-press menu, opens `/team/[id]`. The screen edits the name, members, and coordinator and saves with `team.update`. The members picker keeps two to six bots; the coordinator picker lists only the selected members, and removing the current coordinator moves the role to the next selected member. The name, member count, and coordinator are checked before saving; a save error shows inline. Saving replaces the open conversation with the returned team and opens any new member seat chats. A `conversation` event also updates open team views when another device changes the team.

The same screen links to `/team/[id]/log`, the routing log. It calls `team.routeLog`, filters rows to the team, and lists them newest first. Each row shows the post text from the context, its time, the deciding backend (`Jev`, `Leader`, or `Rules`), role chips with bot names, each attempt's backend, outcome, latency, and model, and corrections with their source (`Hand-off`, `Reroute`, `Re-mention`, or `Changed`) and previous answerers. Pulling down reloads the log. A server that lacks `team.routeLog` shows the update-needed notice.

**Delete team** lives in the team settings screen behind a confirmation sheet and calls `team.delete`, as the home swipe does. Team membership removal keeps the server's rule: a person's edit is applied directly, while a bot's `team.update` that removes a member waits on the server's approval card, which the approvals inbox shows and resolves with `approval.resolve`. The phone does not bypass or duplicate that gate.

Settings writes live in new code rather than the shared store: `src/lib/settingsWrites.ts` for Web search, TypeSafe, and Voice; `src/lib/accountActions.ts` for accounts and sign-in; and `src/lib/routineActions.ts` for routines. The screens call them from new components (`WebSearchSettings`, `TypeSafeSettings`, `VoiceSettings`, `AccountsSettings`, `AccountSignInSheet`, and `FormSheet`) with a shared `SettingsPage` scroll wrapper.

- **Web search** lists `websearch.get` providers with usage and readiness. A row menu reorders with `websearch.order` (move up or down; the first provider is the default) and removes with `websearch.remove` after a confirmation sheet. **Add provider** offers the missing `exa`, `brave`, `tavily`, `google`, and `searxng` providers. Key providers and SearXNG (server address plus optional token) save with `websearch.set` in a bottom form sheet; Google picks a Google API-key account from `account.list` and saves `websearch.set` with that account id, or explains that it needs a Google API key in Models first. The server checks the provider before saving; a failure shows the served error and saves nothing.
- **Team routing** (TypeSafe) shows `typesafe.get` as no key, saved with its last four characters, or invalid. **Set key** / **New TypeSafe API key** saves with `typesafe.set`, **Test** calls `typesafe.test`, and **Remove** calls `typesafe.remove` after a confirmation sheet. The key field is secure, cleared before the request, and failures scrub the submitted key from the error text.
- **Voice** shows `voice.status` (on-device speech on iOS 26+, speech-to-text and read-aloud engines, GPU pack, external server). **Dictation language** stores `classify.voiceLanguage` (`auto`, `ko-KR`, `en-US`, or a native supported BCP-47 tag) and lists Same as app language, 한국어, English, and the native supported locales from `ClassifySpeech.supportedLocales`; `auto`, `ko-KR`, and `en-US` always appear, duplicates are removed, and other locales are labeled with their BCP-47 tag. `auto` resolves to `ko-KR` for a Korean app language and `en-US` otherwise, separately from the app language. The read-aloud voice picker saves `voice.tts.voice.set` (`seoyeon` or `minjun`). The built-in engine card installs with `voice.install` for `builtin`, and the GPU pack installs with `voice.install` for `gpu-tts`; the status refreshes while either install is in progress. **External server** opens a form for the server address and an optional API key: an address without a key uses `voice.gpu.set`, and a key or an already-saved key uses `voice.external.set` (leaving the key when only the address changes). Removing the key calls `voice.external.set` with `apiKey: null`, and removing the server calls `voice.external.set` with `url: null`. Form errors scrub the submitted key.
- **Accounts** lists `account.list` accounts with kind, status, identity, and model count. **Add account** offers an API key (provider, label, secure API key, optional base URL for OpenAI-compatible accounts), a subscription (Claude, Grok Build, or Antigravity because those are the subscription engines `account.add` accepts), or ChatGPT (see Phone-safe alternatives). API-key add saves with `account.add`, then immediately checks with `account.test` and reports the result; the secret is cleared before submission and scrubbed from every error. Subscription add saves with `account.add` and starts the sign-in flow. Account menus offer **Sign in**, **Use an API key** where the engine accepts one, **Test**, **Rename** (`account.rename`), and **Remove account** (`account.remove`, after a confirmation sheet). Each write reloads `account.list`.
- **Sign-in** starts with `account.signIn`. Claude uses the account id and returns a browser URL; the sheet opens the URL with `Linking` and submits the pasted code with `account.signIn.code`. Engine sign-in (`grok`, `antigravity`, `codex`, and the other device engines) targets the server's primary device id from `device.list` and passes `engine`. Device-code engines show the URL and user code and poll `account.signIn.wait` until it answers `ok`, `failed`, or keeps answering `pending`; paste-code engines submit `account.signIn.code`. **Use an API key** (for engines that accept one, such as Grok Build) submits `account.signIn.key` with a secure field. **Cancel sign-in** calls `account.signIn.cancel` with the same id and engine. Sign-in codes are cleared before submission; errors and messages scrub the pasted code, any `code` URL parameter, and JSON token values. Codes and keys are never logged.

### Phone-safe alternatives

The desktop app's ChatGPT subscription sign-in runs a loopback OAuth listener (`127.0.0.1`) on the computer to receive the browser callback. A phone cannot serve that address for a browser on the phone, and the server has no method that completes the exchange for it. On mobile, choosing ChatGPT shows the explanation and offers **Add an OpenAI API key** instead, which opens the API-key form with OpenAI selected. ChatGPT plan accounts added or signed in on the desktop still appear in the phone's account list and can be tested, renamed, and removed; only the browser sign-in itself stays on the desktop. Connectors keep the same rule: their OAuth setup stays on the desktop while the phone shows the read-only list.

### Push notifications

On iOS the app registers its APNs token with Maru Server on every connect, reports the open chat with `push.viewing`, and opens a conversation from a tapped notification ([spec 0082](0082-push-notifications.md)). Settings → Notifications turns notifications and message previews on and off. The bundle id and Android package are `com.chaeyn.classify`; `APP_VARIANT=development` adds `.dev` (`app.config.ts`, the EAS `development` profile).

### Demo mode

`EXPO_PUBLIC_DEMO=1` answers every call from `src/lib/demo.ts`, so every screen can be looked at in a browser without a server. The fixtures use synthetic names only. Demo sends update matching open choice cards with the server's answer rules (`answerFor` and `demoChoiceAnswers` in `choiceCardState.ts`), so tapping an option or typing a reply transitions the card live. The fixtures also include a routed team post, a hand-off card, and a routing log row; demo mode applies team edits, reroutes, route-log reads, and hand-off answers, holds, and undos locally so those screens can be exercised without a server.

## Security and privacy

- The device key never leaves the phone. The server stores only the public key, as for the desktop.
- `app.json` allows cleartext (`NSAllowsArbitraryLoads`, Android `usesCleartextTraffic`) so a `ws://` address on a home network works. A store build should drop both and accept `wss://` only.
- The app stores no message history. It reads pages from the server and keeps them in memory.
- Approvals follow the server: the app shows what the server sends and sends the person's decision, nothing more.
- API keys, sign-in codes, and engine tokens are typed into secure inputs, sent directly to the server, and cleared from component state before the request resolves. They are never written to app state, the secure store, or logs, and error messages replace the submitted value, URL `code` parameter, or JSON secret with `[redacted]`. The server is the only place that stores them (in its sealed store).

## Test plan

- `npm run typecheck`, `npm run lint`, and `npx expo-doctor` in `apps/mobile/`.
- `node --test apps/mobile/src/components/choiceCardState.test.mjs` for the card state derivation and demo answer matching.
- `node --test apps/mobile/src/components/visualizeMarkdown.test.ts` for the `visualize` fence gate, streaming and fallback cases, multiple blocks, theme palette mapping, and height message parsing.
- `node --test apps/mobile/src/i18n/messages.test.ts` for English/Korean key parity and Classify copy.
- `node --test apps/mobile/app.config.test.ts` for the Classify app identity, camera plugin options, URL schemes, and development bundle suffix.
- `node --test apps/mobile/src/lib/pairLink.test.ts` for address and key pairing links, the already-paired guard, malformed and non-pair URLs, scan debounce, native-intent passthrough, and pairing error mapping.
- `node --test apps/mobile/src/lib/pairSession.test.ts` for delivering a pending link to the pair screen.
- `node --test apps/mobile/src/lib/homeSections.test.ts` for the section order, the Teams section, its exclusion from Chats, search results, pinned/other bot order, and team member counts.
- `node --test apps/mobile/src/lib/chatExtras.test.ts` for queue actions and optimistic ordering, search query/snippet/match helpers, suggestion readiness, failed-turn retry targets, editable prompt detection, and chat error mapping.
- `node --test apps/mobile/src/lib/personName.test.ts` for the person-name fallback when the server name is missing or empty.
- `node --test apps/mobile/src/lib/reactions.test.ts` for the reaction list, optimistic toggling, actor counting, unknown emoji, and event deduplication.
- `node --test apps/mobile/src/lib/teamPost.test.ts` for the reroute candidates, role move, and post patch.
- `node --test apps/mobile/src/lib/unread.test.ts` for the hidden-bot and team-origin badge derivation.
- `node --test apps/mobile/src/lib/teamOps.test.ts` for team draft validation and member/coordinator toggling, reroute candidates and role changes, team classifying entries, hand-off countdown/answer/hold/undo transitions, hand-off composer presence and hold requests, route-log team filtering and ordering, and route-log synchronization from a post's route.
- `node --test apps/mobile/src/lib/readAloud.test.ts` and `node --test apps/mobile/src/lib/audio.test.ts` for the Read aloud controller, notices, feature check, PCM decoding, and WAV encoding.
- `node --test apps/mobile/src/lib/settingsForms.test.ts` for Web search order and addable providers, secret and URL validation, error scrubbing, TypeSafe views, and voice install/external-server helpers.
- `node --test apps/mobile/src/lib/accountForms.test.ts` for account ids, API-key and subscription validation, engine sign-in variants, code/key validation, sign-in code scrubbing, and the phone-safe ChatGPT alternative provider.
- `node --test apps/mobile/src/lib/routineDraft.test.ts` for routine schedule parsing, validation, weekly/every/once builders, and the default draft.
- `node --test apps/mobile/src/lib/voiceLanguage.test.ts` for `classify.voiceLanguage`, BCP-47 parsing, auto resolution by app language, and server language codes.
- `node --test apps/mobile/src/lib/voiceDraft.test.ts` for provisional transcript previewing, replacement, commit, cancel restore, and desktop spacing.
- `node --test apps/mobile/src/lib/voiceInput.test.ts apps/mobile/src/lib/voiceSettings.test.ts` for the voice state machine, device fallback notices, locale choices, and dictation language labels.
- `node --test apps/mobile/modules/classify-speech/test/contract.test.mjs` for the speech module contract, supported locales, and iOS 26+ analyzer APIs.
- `npx expo export --platform ios` bundles with the shared protocol and visualize package.
- In demo mode, in a browser at phone size: pin and delete by swipe and by long press, a quick chat, a team chat, and a new bot open their chat, and back returns home; choice cards show open, picked after a tap, and answered in chat in both themes; a team edit, a post reroute, the routing log, and a hand-off answer/hold/undo work side by side.
- In demo mode, Settings → Web search adds, reorders, and removes a provider; Settings → Team routing sets, tests, and removes the key; Settings → Voice changes the read-aloud voice and external server, installs the built-in engine and GPU pack; Settings → Models adds, renames, tests, and removes an account, signs in with a code and with a waiting sign-in, and cancels a sign-in; a bot's routines card creates a routine and deletes it after confirmation.
- In demo mode, text in chat messages, Markdown blocks and table cells, a work file, and a bot's soul can be selected.
- In demo mode, search a chat from the header and jump to a result, answer the open choice card to show a suggestion chip and use or dismiss it, open the queue bar and move, edit, remove, or send a queued turn, and edit the latest sent message.
- Against a server: pairing with a name, scanning a pairing QR code, opening `classify://pair` and `maru://pair` links cold and warm, an expired or used code, denied camera access, the already-paired notice, a streamed reply, an approval from the phone, a choice card answered by tap and by typed reply, a rename in Settings → General shown in the desktop's device list, message search and jump, reply suggestion use and dismiss, queue move/edit/remove/send now, retry of a failed reply, and editing a sent message.

### Not checked yet

The pure state helpers for choice cards, chat extras, Markdown runs, the message catalog, pairing links, home sections, Read aloud, voice views, reactions, reroute, unread, team operations, settings forms, account forms, and routine drafts have `node --test` coverage on Linux. Event handling (`message.delta`, replay after reconnect) is the first place for more. It has run on an iPhone through Expo Go and builds as an Android release APK; a full pass against a server is still to do. Native iOS selection needs a dev build with `modules/classify-selectable-text` and an iPhone pass. The QR scanner and deep-link pairing need the new iOS build with `expo-camera` and an iPhone pass. Reactions, **Let another bot answer**, team settings, post reroute, routing log, hand-off cards, and the chat extras still need a device pass against a server. The search surface, queue sheet, suggestion chip, failure row, and edit flow still need typecheck, lint, and an iPhone pass on the MacBook. The editable settings, account sign-in, and routine screens were written on a Linux host without mobile dependencies, so mobile typecheck, lint, and a device build pass are still to run on the MacBook. The on-device speech changes in `modules/classify-speech` still need an Xcode build and an iPhone pass for Korean and English dictation, live partials in the composer, locale/asset fallback, and the dictation language setting.

## Open questions

- Android push needs an FCM client on the server (spec 0082 leaves the seam).
- Connecting apps and ChatGPT sign-in from the phone need an OAuth redirect to the app or a server-side sign-in method instead of a loopback address.
- Other agent-storage engines (Codex, Copilot, Kiro, Auggie, OpenCode, Pi) keep their account rows on the desktop because `account.add` only accepts API keys, ChatGPT credentials, Claude, Grok Build, and Antigravity; the phone can still sign in to a subscription row the server exposes.
- Team reorder on mobile can reuse the desktop team-order helper once #2409 lands.
