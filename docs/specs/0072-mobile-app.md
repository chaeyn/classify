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
- I change a bot's look, model, effort, or permission, turn a routine off, and read its work files.
- I switch the app between English and Korean, and between light and dark.
- A bot asks a question with a choice card. I tap an option and the card locks with that row checked. If I type a reply instead, the card shows “Answered in chat”.
- I react to a message with an emoji from the reaction picker, see reactions under the message, and tap a reaction chip to add or take back my own reaction.
- On a person's team post I tap **Let another bot answer** and pick a team member from the action sheet to answer it instead.
- I edit an existing team's name, coordinator, and members from the phone, reroute a routed team post to another member, and read that team's routing log.
- A bot offers a hand-off in a chat. I keep the request here or hand it over, the countdown pauses while I type or leave the chat, and I undo an automatic hand-off before the target replies.

## Scope

| In | Out |
| --- | --- |
| Pairing, reconnect, and replay after `lastSeq` | Android push (FCM) |
| Home, chat, choice cards, approvals, new chat, bot info | Attachments, media, terminals, notes |
| Message reactions (`message.react`) and asking another bot to answer a team post (`team.reroute`) | |
| Quick chat (`quick.open`), team chat (`team.create`), new bot (`bot.create`) | |
| Editing a team after it is made (`team.update`), post reroute (`team.reroute`), route log (`team.routeLog`), hand-off cards (`handoff.answer`, `handoff.hold`, `handoff.undo`) | |
| Settings: General, Notifications, Models, Usage, Memory, Web search, Team routing, Voice, Connection, Devices | Connecting apps (OAuth needs a loopback redirect the phone cannot serve) |
| Connectors as a read-only list | Moving the main device, imports, plugins |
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

An event row with `route` (`HandoffRoute`) draws a hand-off card. In `ask` mode with offered parts it shows one line per part (`This fits {name} better: {reason}`), the countdown when running (`Handing over to {name} in {seconds} s` or `Keeping it here in {seconds} s`), **Keep here**, and **Hand over** / **Hand over now**. The card holds or releases the countdown with `handoff.hold`: it releases when the chat is focused, the app is active, and the composer is empty, and pauses while the composer has text, another screen is open, or the app is in the background. After an answer the card shows the part lines; an `auto` row shows the same lines and offers **Undo** (`handoff.undo`) on a handed part until that bot replies. Answer, hold, and undo patch the card from the server result and again from the `message` event. A server without `handoff.answer` shows the card lines without buttons; an error shows the reason under the card. Re-running `handoff.hold` or `handoff.undo` from another device updates the card through the same event.

Assistant replies render fenced `visualize` blocks inline in a `react-native-webview` WebView loaded from local HTML, with the shared sanitizer and CSP, the `--viz-*` palette from the app theme, a nonce-scoped height script reporting a clamped 24-640 px height, and the `chat.visualize.title` accessibility label. The WebView has no remote URL, no file access, no storage or cache, and allows navigation only to `about:blank`. Other languages, indented blocks, streaming drafts, Expo web, and empty or 64 KiB+ blocks keep the existing code block; each block in a reply renders separately.

Finished assistant replies with text show a speaker button, "Read aloud", when the server lists `voice.tts.open`; while loading or playing it shows a spinner or stop icon labelled "Stop reading". A press opens a server text-to-speech session (`voice.tts.open`, `voice.tts.read`, `voice.tts.cancel`) and plays the PCM pieces in order, reading one piece ahead. A second press, another reply's button, or leaving the conversation stops playback and cancels the session. The button is hidden when the server does not list `voice.tts.open`. Failures show the desktop notices in the chat banner: missing or unready engine with the install command, nothing to read aloud, update needed, or "Read aloud failed." with the server's message. Native playback writes each short piece to a temporary WAV in the cache folder through `expo-audio` and deletes it after playing; the web build plays through the Web Audio API. Demo mode answers the `voice.tts.*` calls with a short tone.

Choice cards (`message.choice` on an assistant message, spec [0039](0039-choice-card.md)) draw in place of the message text: the question, then one row per option with its key badge (`A` to `F`), label, and optional description. Tapping a row sends the label as the next message with `replyTo` set to the card, like the desktop and the CLI, and locks the card at once. A failed send unlocks the card and shows the reason under the options. The answered card drops its raised surface: the picked row gets a hairline hover fill and a filled badge with a check, the other rows dim, and every row stays disabled. A card answered by a typed message shows “Answered in chat” on the right and no chosen row. Cards are disabled while offline. In a team chat the reply goes to the active conversation with `replyTo` set to the card's message id; the server routes it to the seat that holds the card. The optimistic picked key and the server answer come from `choiceCardState.ts` (`shownOf`).

Each user or assistant message (progress rows excluded) has a small **Add reaction** button when connected. Tapping it opens the action sheet with the picker row of the desktop's six reactions (👍 👎 ❤️ 😂 🎉 🙏, `src/lib/reactions.ts`). Under the message, reaction chips show the emoji and count; the person's own reaction is highlighted, and tapping a chip toggles it. The app toggles optimistically with `toggleReaction`, sends `message.react` with a fresh key and `remove: true` only when taking back the person's own reaction, and keeps any other actors' counts. A refusal restores the earlier chips and shows the chat banner “Classify Server didn’t take it: {error}”. `reaction` events key by message id and count the person (`bot: null`) and each bot once, so a reaction is the same in the team thread, merged member rows, and member seat threads. Reaction state is cleared on unpair and on a full reload.

A person's team post that carries `teamRoute` shows **Let another bot answer** under it when connected, the server lists the `team.reroute` feature, and at least one team member other than the current answerer remains. Tapping it opens the action sheet with one **Let {name} answer instead** row per candidate from `rerouteCandidates` (team member order, seats included, current `answer` roles excluded). Choosing one calls `team.reroute` with `post`, `bot`, and a fresh `key`; the returned `teamRoute` patches the post at once, and the server's `message` event keeps the team thread and the answering bot's member thread consistent. A failure shows “Couldn't change who answers: {error}”, or the update-needed notice on an older server. This is desktop's interaction: `conversation.post` on the server only accepts bot turns, so the phone uses `team.reroute` like the desktop's **Let another bot answer**. The badge derivation (`src/lib/unread.ts`) matches desktop: a hidden bot's `main` conversation is left out, its team unread still counts, and team-origin seat conversations are not counted as separate badge items.

### Selectable text

Message text, Markdown blocks, table cells, work files, and a bot's soul are selectable. `SelectableText` uses the iOS `ClassifySelectableText` native view (a read-only `UITextView`) when the build includes it, so a long press selects partial text with native handles while Markdown links stay tappable. Android, Web, and Expo Go fall back to React Native's `<Text selectable>`.

### Bot info and settings

Bot info writes with `bot.update`: name, look, the main model (the head of the fallback chain; the rest stays), effort, permission (full access asks first and sends `confirm: "full-access"`), and hand-off. Routines turn on and off with `routine.update` and run with `routine.run`. Work files open read-only, and markdown renders. The soul shows read-only.

Settings keep the desktop's groups and order, minus what only a desktop does. Each section reads its method once connected and offers retry on failure. The profile hero and the home top bar avatar show the person's name from `settings.get` (`personName`), falling back to "You" ("나" in Korean) when the server has none or predates the setting; this phone's paired device name stays in Settings → Devices.

### Team settings and routing log

A team's edit button, or **Edit team** in the team's long-press menu, opens `/team/[id]`. The screen edits the name, members, and coordinator and saves with `team.update`. The members picker keeps two to six bots; the coordinator picker lists only the selected members, and removing the current coordinator moves the role to the next selected member. The name, member count, and coordinator are checked before saving; a save error shows inline. Saving replaces the open conversation with the returned team and opens any new member seat chats. A `conversation` event also updates open team views when another device changes the team.

The same screen links to `/team/[id]/log`, the routing log. It calls `team.routeLog`, filters rows to the team, and lists them newest first. Each row shows the post text from the context, its time, the deciding backend (`Jev`, `Leader`, or `Rules`), role chips with bot names, each attempt's backend, outcome, latency, and model, and corrections with their source (`Hand-off`, `Reroute`, `Re-mention`, or `Changed`) and previous answerers. Pulling down reloads the log. A server that lacks `team.routeLog` shows the update-needed notice.

**Delete team** lives in the team settings screen behind a confirmation sheet and calls `team.delete`, as the home swipe does. Team membership removal keeps the server's rule: a person's edit is applied directly, while a bot's `team.update` that removes a member waits on the server's approval card, which the approvals inbox shows and resolves with `approval.resolve`. The phone does not bypass or duplicate that gate.

### Push notifications

On iOS the app registers its APNs token with Maru Server on every connect, reports the open chat with `push.viewing`, and opens a conversation from a tapped notification ([spec 0082](0082-push-notifications.md)). Settings → Notifications turns notifications and message previews on and off. The bundle id and Android package are `com.chaeyn.classify`; `APP_VARIANT=development` adds `.dev` (`app.config.ts`, the EAS `development` profile).

### Demo mode

`EXPO_PUBLIC_DEMO=1` answers every call from `src/lib/demo.ts`, so every screen can be looked at in a browser without a server. The fixtures use synthetic names only. Demo sends update matching open choice cards with the server's answer rules (`answerFor` and `demoChoiceAnswers` in `choiceCardState.ts`), so tapping an option or typing a reply transitions the card live. The fixtures also include a routed team post, a hand-off card, and a routing log row; demo mode applies team edits, reroutes, route-log reads, and hand-off answers, holds, and undos locally so those screens can be exercised without a server.

## Security and privacy

- The device key never leaves the phone. The server stores only the public key, as for the desktop.
- `app.json` allows cleartext (`NSAllowsArbitraryLoads`, Android `usesCleartextTraffic`) so a `ws://` address on a home network works. A store build should drop both and accept `wss://` only.
- The app stores no message history. It reads pages from the server and keeps them in memory.
- Approvals follow the server: the app shows what the server sends and sends the person's decision, nothing more.

## Test plan

- `npm run typecheck`, `npm run lint`, and `npx expo-doctor` in `apps/mobile/`.
- `node --test apps/mobile/src/components/choiceCardState.test.mjs` for the card state derivation and demo answer matching.
- `node --test apps/mobile/src/components/visualizeMarkdown.test.ts` for the `visualize` fence gate, streaming and fallback cases, multiple blocks, theme palette mapping, and height message parsing.
- `node --test apps/mobile/src/i18n/messages.test.ts` for English/Korean key parity and Classify copy.
- `node --test apps/mobile/app.config.test.ts` for the Classify app identity, camera plugin options, URL schemes, and development bundle suffix.
- `node --test apps/mobile/src/lib/pairLink.test.ts` for address and key pairing links, the already-paired guard, malformed and non-pair URLs, scan debounce, native-intent passthrough, and pairing error mapping.
- `node --test apps/mobile/src/lib/pairSession.test.ts` for delivering a pending link to the pair screen.
- `node --test apps/mobile/src/lib/homeSections.test.ts` for the section order, the Teams section, its exclusion from Chats, search results, pinned/other bot order, and team member counts.
- `node --test apps/mobile/src/lib/personName.test.ts` for the person-name fallback when the server name is missing or empty.
- `node --test apps/mobile/src/lib/reactions.test.ts` for the reaction list, optimistic toggling, actor counting, unknown emoji, and event deduplication.
- `node --test apps/mobile/src/lib/teamPost.test.ts` for the reroute candidates, role move, and post patch.
- `node --test apps/mobile/src/lib/unread.test.ts` for the hidden-bot and team-origin badge derivation.
- `node --test apps/mobile/src/lib/teamOps.test.ts` for team draft validation and member/coordinator toggling, reroute candidates and role changes, team classifying entries, hand-off countdown/answer/hold/undo transitions, route-log team filtering and ordering, and route-log synchronization from a post's route.
- `node --test apps/mobile/src/lib/readAloud.test.ts` and `node --test apps/mobile/src/lib/audio.test.ts` for the Read aloud controller, notices, feature check, PCM decoding, and WAV encoding.
- `npx expo export --platform ios` bundles with the shared protocol and visualize package.
- In demo mode, in a browser at phone size: pin and delete by swipe and by long press, a quick chat, a team chat, and a new bot open their chat, and back returns home; choice cards show open, picked after a tap, and answered in chat in both themes; a team edit, a post reroute, the routing log, and a hand-off answer/hold/undo work side by side.
- In demo mode, text in chat messages, Markdown blocks and table cells, a work file, and a bot's soul can be selected.
- Against a server: pairing with a name, scanning a pairing QR code, opening `classify://pair` and `maru://pair` links cold and warm, an expired or used code, denied camera access, the already-paired notice, a streamed reply, an approval from the phone, a choice card answered by tap and by typed reply, a rename in Settings → General shown in the desktop's device list.

### Not checked yet

Only the choice-card state helpers, the Markdown run conversion check, the message catalog copy check, the pairing link helpers, the reaction, reroute, and unread helpers, and the team operation helpers (`node --test`) have automated tests. Event handling (`message.delta`, replay after reconnect) is the first place for more. It has run on an iPhone through Expo Go and builds as an Android release APK; a full pass against a server is still to do. Native iOS selection needs a dev build with `modules/classify-selectable-text` and an iPhone pass. The QR scanner and deep-link pairing need the new iOS build with `expo-camera` and an iPhone pass. Reactions, **Let another bot answer**, team settings, post reroute, routing log, and hand-off cards still need a device pass against a server.

## Open questions

- Android push needs an FCM client on the server (spec 0082 leaves the seam).
- Connecting apps from the phone needs an OAuth redirect to the app instead of a loopback address.
- Team reorder on mobile can reuse the desktop team-order helper once #2409 lands.
