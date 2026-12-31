# 0087. First run: one guided flow from language to the first chat

- Status: draft (design only, nothing built)
- Issue: [#1922](https://github.com/chaeyn/maru/issues/1922)
- Related: spec [0032](0032-get-started-and-bot-templates.md) (Get started), [0038](0038-main-device.md) (choose where Maru lives), [0044](0044-models-page.md) (Models, `+ Connect`), [0079](0079-first-run-without-a-plan.md) (local model and import offers), [0085](0085-bot-designer.md) (Designer, phase 6), [0086](0086-model-only-picks.md) (pick a model once), [0028](0028-connectors.md) (Connect apps, connect card), [0053](0053-secret-card.md) (secret card), [0060](0060-web-search.md) (web search keys), [0083](0083-team-routing-skip-by-default.md) (TypeSafe routing), [0024](0024-notifications-and-unread.md) (notice gating)

## Goal

A new person goes from opening the app to a first reply in one continuous flow. Each step leads into the next without a detour through Settings. After the first reply, the flow offers apps and keys that make the bot more useful, and the person can skip all of them.

## What exists today

Audited on 2026-12-14 against `origin/main` (`3b0a3da0`).

| Part | Today | Gap |
| --- | --- | --- |
| Language | `LanguagePicker` sits above the step list. It shares the store with Settings → General. | It is not a step, but it already comes first and works. |
| Where Maru lives | Three place cards and `PlaceDialog` install, start, and pair in place (0038). On a Mac, `MacSetup` runs the bundled server. | None. |
| Model account | **Connect an account** opens the Settings modal on Models. The person picks a provider under `+ Connect` and saves. | The person leaves the flow and must close Settings by hand. The e2e clicks `.modal-close` to get back. |
| First bot | **Create your first bot** opens New bot. The dialog is blank (#1681), and its model row starts on the only usable model (0086). **Create** opens the bot's chat. | None. |
| First chat | The bot greets first. Four starter chips show until the person writes. | `Conversation.tsx` closes the flow as `completed` once a bot exists. Nothing after that belongs to the flow. Two of the four chips need Gmail or Calendar, which a new install does not have. |
| Apps and keys | Connect apps, Settings → Web search, and Settings → Team routing (`TypesafeSettings`) each work alone. | Nothing in first run mentions them. |
| Bots in chat | `maru connector propose` posts a connect card. `maru ask --secret` posts a secret card for accounts, connectors, web search, devices, and `env:`. | The server accepts `account:typesafe/<id>` (`secret-target.ts`), but it seals the key without the test call that `typesafe.set` makes. `skills/maru/SKILL.md` does not mention the target, so a bot that is asked for a TypeSafe key points to Settings. |
| Reopen | Settings → Setup check → **Show Get started** (`SetupCheckSettings`). | None. |

`npm run e2e:get-started` did not run here. The build passed, then Electron stopped with `Missing X server or $DISPLAY`, and this machine has no Xvfb. The gaps above come from reading `scripts/get-started-e2e.mjs` and the code. The e2e leaves the flow once, at the account step, where it opens Settings → Models and closes the modal itself.

## The steps

The steps stay derived from live state, as in 0032. Only one new thing is stored, and it is not per step (see [Closing the flow](#closing-the-flow)). The first step that is not done is current.

| # | Step | Done when | Screen |
| --- | --- | --- | --- |
| 1 | Language | Always done. The row shows the language in use and the picker. | Reused: `LanguagePicker`. It moves from above the list into this row. |
| 2 | Where Maru lives | The server status is `connected`. | Reused: place cards, `PlaceDialog`, `MacSetup`. |
| 3 | Model account | One account is usable (its ring is green). | Changed: the `+ Connect` provider list from `ModelsProviders` opens inside the step. A subscription signs in there. An API key is tested on save there, and its error shows under the field. The 0079 local model offer stays under this step. Settings never opens. |
| 4 | First bot | One bot other than Designer exists. | Reused: New bot. Spec 0085 phase 6 adds **Design my bots** beside it. That work stays in 0085. |
| 5 | First chat | That bot's `main` has a person's message and a bot reply after it. | Reused: the bot's chat with its greeting and starter chips. New: one chip is marked as the suggested first message. |
| 6 | Optional: apps and keys | Never blocks. It closes on **Done** or **Not now**. | New: one block in the chat under the first reply. |

Step 1 is never a gate. The system language is right for most people, so a screen that only asks them to confirm it would be one more click for nothing. The picker is the first row, so a person who wants another language sees it before anything else. Changing the language keeps the current step and anything already typed, as 0032 requires today.

### Step 5: landing in the first chat

**Create** in New bot already opens the bot's chat. The flow no longer closes at that moment. In the chat:

- When there is no saved conversation or explicit default, the app opens the first regular bot before Designer. The suggested task appears in that bot’s chat. A saved Designer chat still reopens.
- The greeting arrives first, as today.
- The starter chip for `chat.starter.assistant.task1` ("Write a file called today.md that lists what I should do today.") gets a small **Try this first** label. It needs only the bot's folder, so it works on a fresh install. The chips that need mail or calendar stay, but they are not suggested.
- Pressing the chip sends it, as today. The first reply completes step 5.
- If the person goes back to the empty view before writing, the step list shows step 5 as current with **Open \<bot\>**.

The reply arrives while the chat is visible and focused, so the 0024 gating shows no notice. The flow never asks for notification permission.

### Step 6: apps and keys

After the first reply, one block shows under it. It is drawn by the app, like the starter chips, and is not a server message. It has a title, up to three rows, **Done**, and **Not now**. A row is hidden when it is already set. When the server lacks the method, the row shows `UpdateNeeded`, checked with `useServerFeature`.

| Row | Why, in one line | Action | Stored through |
| --- | --- | --- | --- |
| Connect apps | Your bot can read and draft in the mail, calendar, and files you already use. | Opens Connect apps on **Recommended for you**. | Connect apps sign-in and `connection.add` (0028 §4). |
| Web search key | Bots can look things up on the web with your own Exa, Brave, or Tavily key. | Opens the provider key form from `WebSearchSettings` inside the row. | `websearch.set`, which tests the key with one search before it saves (0060). |
| TypeSafe key | In a team, Jev picks which bot answers. Without a key, the team's leader picks. | Opens the key form from `TypesafeSettings` inside the row. | `typesafe.set`, which tests the key with one call before it saves (0083). |

- Each form reuses `SecretInput`. The value goes from the app to Maru Server, which tests and seals it. It is never typed into the composer and never reaches a model.
- A row that saves shows **Works**, and the block stays open for the other rows.
- **Not now** and **Done** both close the block. Both close the flow as `completed`.
- Skipping every row still leaves the person in the chat they just used.

### Closing the flow

`GET_STARTED_FLOW_VERSION` becomes 2. The record shape is unchanged: `getStarted { flowVersion, closedAt, outcome }` in `setup-check.json`.

- The flow closes as `completed` when the step 6 block closes. If step 6 has no rows to show, the flow closes at the first reply.
- **Skip setup** closes the flow as `dismissed` at any step, and step 6 does not show.
- The flow stays open after a bot exists, but the step list still shows only when no conversation is open, as today. Before the first reply, the bot's chat shows the suggested chip. After the first reply, it shows the step 6 block. Both survive a restart until the flow closes.

### Already-onboarded installs

- A record that is closed, in any version, stays closed. `normalizeGetStarted` already reads a record with `closedAt` as closed. The test for this case keeps a version 1 record.
- A version 1 record that is still open reads as an open version 2 record. The person continues where the live state puts them. It is not read as unseen, which would close the flow for a paired install that has no bot yet.
- An install with no record and a paired server closes as `completed`, as today.
- **Show Get started** in Setup check reopens the flow. The live state then decides which step is current. On an install that has had a reply, step 6 shows in that bot's chat.

## Bots help with cards, not Settings

When a person asks a bot in chat to connect an app or store a key, the bot posts a card. It does not describe a Settings path.

| Request | Card |
| --- | --- |
| Connect an app | `maru connector propose <plugin>` (connect card). |
| A model API key | `maru ask --secret "<label>" --to account:<provider>/<id> --check <kind>-key "<why>"`. |
| A web search key | `maru ask --secret … --to account:exa/exa` (or `brave/brave`, `tavily/tavily`) with `--check exa-key`, `brave-key`, or `tavily-key`. |
| A TypeSafe key | `maru ask --secret "TypeSafe API key" --to account:typesafe/typesafe "<why>"`. |
| A connector key field | `maru ask --secret … --to connector:<connector>/<label>:<field>`. |

Changes:

- The `typesafe` secret target saves through `setTypesafe`, so the card tests the key with one call before it seals it, as `typesafe.set` does. A refused key shows its error on the card, like a failed `--check`.
- `skills/maru/SKILL.md` adds the TypeSafe target to the `maru ask --secret` line.
- The same file adds one rule: "When a card can do it, post the card. Do not tell the person to open Settings."
- A subscription sign-in (Claude, ChatGPT, Antigravity) has no card today, so the skill keeps its Settings → Models path for that case. See [Open questions](#open-questions).

No new card kind, protocol method, or event is added. The secret card path already writes these targets.

## Copy

New and changed strings. The existing keys keep their text unless this table lists them.

| Key | English | Korean |
| --- | --- | --- |
| `sidebar.getStarted.subtitle` | A few steps to your first chat. Each one ticks off by itself. | 몇 단계면 첫 대화를 시작해요. 각 단계는 끝나면 저절로 체크돼요. |
| `sidebar.getStarted.step.language` | Language | 언어 |
| `sidebar.getStarted.step.chat` | Say hello to {name} | {name}에게 첫 메시지 보내기 |
| `sidebar.getStarted.chatDetail` | Send the suggested message, or write your own. | 추천 메시지를 보내거나 직접 써 보세요. |
| `sidebar.getStarted.openBot` | Open {name} | {name} 열기 |
| `chat.starter.tryFirst` | Try this first | 먼저 해 보세요 |
| `firstRun.extras.title` | Optional: apps and keys | 선택: 앱과 키 |
| `firstRun.extras.apps` | Connect apps | 앱 연결 |
| `firstRun.extras.appsWhy` | Your bot can read and draft in the mail, calendar, and files you already use. | 봇이 지금 쓰는 메일, 캘린더, 파일을 읽고 초안을 쓸 수 있어요. |
| `firstRun.extras.search` | Web search key | 웹 검색 키 |
| `firstRun.extras.searchWhy` | Bots can look things up on the web with your own Exa, Brave, or Tavily key. | 봇이 내 Exa, Brave, Tavily 키로 웹을 검색할 수 있어요. |
| `firstRun.extras.typesafe` | TypeSafe key | TypeSafe 키 |
| `firstRun.extras.typesafeWhy` | In a team, Jev picks which bot answers. Without a key, the team's leader picks. | 팀에서 Jev가 답할 봇을 골라요. 키가 없으면 팀 리더가 골라요. |
| `firstRun.extras.setUp` | Set up | 설정 |
| `firstRun.extras.done` | Done | 완료 |
| `firstRun.extras.notNow` | Not now | 나중에 |

## Privacy

- No key is typed in chat, logged, or shown again after save. Forms clear the field after submit, as `TypesafeSettings` and `WebSearchSettings` do today.
- Nothing is sent to TypeSafe or a search provider until the person saves a key. The save sends one test call.
- The flow records no telemetry. The only stored values are the version 2 record and what each reused screen already stores.
- Tests and UI audit states use synthetic values: `test-box`, `Test Person`, `example.com`, and fake keys such as `sk-test-0000`. Screenshots never show a real account.

## Test plan

- **Step model** (`shared/get-started.test.ts`): five derived steps in order. Language is always done. The chat step is done only after a reply follows a person's message. Designer does not count as the first bot. Changing the language keeps the current step.
- **Record**: a closed version 1 record stays closed. An open version 1 record reads as open version 2. A paired install with no record closes. **Skip setup** writes `dismissed`. Closing the step 6 block writes `completed`. With no step 6 rows, the first reply writes `completed`.
- **Account step**: the provider list renders inside the step. A bad API key shows its error under the field. A good key ticks the step, and Settings never opens.
- **Step 6 block**: rows hide when set. A row shows `UpdateNeeded` against a server without `typesafe.get` or `websearch.get`. A saved key shows **Works**. **Not now** closes the block and the flow.
- **Secret target**: a secret card answer to `account:typesafe/typesafe` with a key the fake TypeSafe refuses stores nothing and returns the error. A good key is sealed.
- **Skill**: a test reads `skills/maru/SKILL.md` and checks that it names `account:typesafe/` and the "post the card" rule.
- **UI audit**: add `first-run-language`, `first-run-account-inline`, `first-run-chat` (the suggested chip), and `first-run-extras` to `STATES` in `scripts/ui-audit.mjs`, in English and Korean.
- **End to end** (`npm run build && npm run e2e:get-started`): a fresh install pairs, adds the test account inside the step without opening Settings, creates the bot, presses **Try this first**, gets the reply, and sees the step 6 block. It opens Connect apps from the block and closes it. It opens the TypeSafe row, cancels the form, and presses **Not now**. It then checks the record is `completed` and the person is still in the chat. A second run presses **Skip setup** at the account step and checks the record is `dismissed`. After a restart, neither run shows Get started.

The e2e does not save a real key. `typesafe.set` and `websearch.set` call public endpoints, and the e2e runs offline. Component tests cover the save with a fake API.

## Phases

Each phase is one issue and one PR. Each phase leaves the flow working.

| # | Phase | Done when |
| --- | --- | --- |
| 1 | Account step in place | The `+ Connect` list opens inside step 3. The e2e adds its account without clicking `.modal-close`. The `first-run-account-inline` audit state passes in English and Korean. |
| 2 | Language row and first chat as steps | Steps are language, server, account, bot, and chat. `GET_STARTED_FLOW_VERSION` is 2. The flow stays open after **Create** and closes at the first reply. The **Try this first** chip shows. The e2e sends the chip and checks that the record is `completed` only after the reply. Record tests cover the version 1 cases. |
| 3 | Apps and keys block | The step 6 block shows after the first reply, with the three rows from reused forms. The flow closes on **Done** or **Not now**. The e2e opens Connect apps, cancels the TypeSafe form, presses **Not now**, and ends in the chat. A second e2e run skips at the account step and ends `dismissed`. |
| 4 | Bots use cards | The `typesafe` secret target tests the key before it seals it. `skills/maru/SKILL.md` names the target and the "post the card" rule. The secret target and skill tests pass. |

Spec 0085 phase 6 (**Design my bots** in step 4) can land before or after phase 2. Step 5 uses the first bot that is not Designer, whichever way that bot was made.

## Open questions

1. A subscription sign-in has no card, so a bot still has to name Settings → Models for Claude, ChatGPT, or Antigravity. Should a sign-in card exist? It would be a new protocol feature, so it would follow the feature list rules of spec 0048.
2. Should the e2e save a key against a loopback stub? That needs a base URL setting for TypeSafe or a search provider, and today neither has one.
