# Classify

**Your own team of AI bots, in one chat.** Post once, and only the right bots answer or work. Classify runs on a computer you own, with the AI accounts you already have.

[Website](https://classify.chaeyn.com) | [Install](#install) | [Guides](docs/guide/README.md) | [한국어](README.ko.md)

![Classify demo: Design fixes a button, then one post gives Research, Design, and Operations a job each, and each one answers](docs/assets/demo.gif)

Classify is free and open source (Apache-2.0). The desktop app is a window onto **Classify Server**, which holds your bots, chats, memory, and keys on your own Mac or Linux computer. If you like it, please star this repository.

## How a team works

1. **You post in the team chat.** You do not have to name anyone.
2. **A judge model reads it once** and decides who it is for.
3. **Only the right bots move.** Each bot gets one role: answer, work, read, or skip. Skip is the default. A bot marked read gets one line of context and usually takes no turn.
4. **The right bot answers.** If another bot did part of the work, the answer includes its result. Name bots with `@`, or reply to one, and only those bots answer.

| 57 labelled test posts | With the judge model, Jev | Every bot gets every post (computed) |
| --- | --- | --- |
| Bot turns per post | 1.1 | 3.7 |
| Team text that was not meant for the bot reading it | 7.4% | 58% |

See [how this was measured](docs/benchmarks/team-routing.md). Jev needs your own TypeSafe key (**Settings → Keys**), and we strongly recommend one. Without a key, or when Jev fails or is unsure, the team's leader bot decides. If that does not settle it either, fixed rules do.

Wrong bot? Pick **Let another bot answer** in the menu of your post. Classify learns a rule for similar posts, and you can undo it.

## What you get

| | |
| --- | --- |
| **Long jobs go to Workers.** Watch one, send a follow-up, or take over its terminal. | **Mail waits for your OK.** Edit it, send it, or discard it. |
| ![Three Workers running on a Mac, a home server, and a GPU box](images/screenshots/workers-light.png) | ![An email draft with Discard and Send buttons](images/screenshots/approval-light.png) |
| **Use the plan you already pay for,** or an API key. | **Notes you and your bots both keep,** in a folder Obsidian can open. |
| ![Model accounts with their usage](images/screenshots/models-light.png) | ![A note open beside its folder](images/screenshots/notes-light.png) |

- **A memory for each bot.** Bots share the room, not their memory. Each has its own notes, conversation, model, and role.
- **Workers on any of your machines.** A Worker runs Claude Code, Codex, GitHub Copilot, Kiro, Auggie, Grok Build, Antigravity, Qwen Code, OpenCode, or Pi. DeepSeek Harness runs on the main device. It goes to the machine you pin, or to one with free memory.
- **Routines that run on time.** The server runs them with the app closed and puts the result in the chat.
- **Your apps.** Gmail, Google Calendar, Google Drive, Slack, Notion, GitHub, Figma, Cloudflare, Flow, iCloud, and an iPhone through a paired Mac. Add others over MCP.
- **Your model accounts.** Bots chat on a Claude, ChatGPT, Grok Build, or Antigravity subscription, or on an API key. At a usage limit, a bot moves to the next account in the order you set.
- **Terminals that survive quitting the app,** on this computer and over ssh.

The screenshots and the clip show the real app with invented data.

## Bring what your AI already knows

Open **Settings → Import**. Classify only reads the originals and never copies your sign-ins.

| From | What comes along |
| --- | --- |
| Claude Code, Codex | Memory files, instructions, and skills you wrote. Past sessions open as finished Workers. |
| Grok Bot | Bots with their memory, profile, skills, and routines, from one export file. Routines stay off until you turn them on. |
| OpenClaw | Bots, conversations, routines, and media, with `classify import openclaw`. It has a dry run and a report. |

## Install

About 5 minutes. Full guide: [docs/install.md](docs/install.md).

**Let your AI set it up.** Paste this into Claude Code, Codex, or any AI agent that can run commands on your computer. It follows [our install steps](INSTALL_FOR_AGENTS.md), checks each one, and leaves the sign-ins to you.

```text
Install Classify on this computer. Follow https://github.com/chaeyn/classify/blob/main/INSTALL_FOR_AGENTS.md
```

**On a Mac (Apple Silicon).** Install the desktop app. It installs and runs Classify Server on this Mac when it first opens, so you need no Node or npm.

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | sh
```

It downloads the signed and notarized app from [`releases.classify.chaeyn.com`](https://releases.classify.chaeyn.com), checks its SHA-512, and installs it into Applications. `MARU_CHANNEL=beta` installs the Beta line. To install by hand, download the stable DMG from the [latest release](https://github.com/chaeyn/classify/releases/latest). Open Classify and follow **Get started**.

**On a Linux server** that stays on. Needs Node 24+, npm, `make`, `python3`, and a C++ compiler.

```sh
curl -fsSL https://classify.chaeyn.com/install.sh | sh -s -- --server --service
classify status
```

The installer downloads the release source from GitHub, builds the server into `~/.local/share/maru-server`, and links `~/.local/bin/classify` and `~/.local/bin/maru` (a compatibility alias). On a Mac, `--server` only prints a note that the app installs the server.

**From a checkout.** To install your own build, clone the repository and run the installer from it: `MARU_SERVER_SOURCE=<checkout> sh scripts/install.sh --server --service`.

**Pair and sign in.** In **Get started**, pick **This computer** or your server over ssh. To pair by hand, run `classify device pair <name>` on the server and enter the code in the app. Then connect a model account on the **Models** page and send your first message.

The app updates itself. If it cannot connect, **Settings → Connection → Diagnostics** names the cause and has **Copy diagnostics**.

## Questions

- **What does it cost?** Classify is free, with no paid plan. You pay your model provider as you do now.
- **Do I need a server?** No. On a Mac the app installs and runs Classify Server for you. Bots stop while that Mac sleeps, so use a computer that stays on for overnight routines.
- **What leaves my machines?** Prompts go to the model provider you chose, and app calls go to that app. Gmail, Calendar, and Drive traffic passes through the Google gateway you use, which stores no content. With a TypeSafe key, each team post goes to TypeSafe with its recent thread, short notes on what each bot does, your routing rules, and recent corrections.
- **What can a bot do without asking?** That depends on its permission mode: Read only, Ask first, Auto review, or Full access. A message to another person waits for you in all four.
- **Is it finished?** No. See [Status](#status).

## Status

Early. Stable releases ship, and the project changes quickly between them: see the [changelog](CHANGELOG.md). The app is released for Macs with Apple Silicon. Classify Server runs on macOS and Linux. There is no Windows or Linux desktop release. The iPhone and Android app is not in the stores yet, and its source is in [`apps/mobile`](apps/mobile).

## Documents

- [How Classify works](docs/how-classify-works.md): the server, devices, bots, SOUL and memory, connectors, Workers, teams, routines, and approvals in plain words.
- [Guides](docs/guide/README.md): [connect Gmail](docs/guide/connect-gmail.md), [make a routine](docs/guide/make-a-routine.md), [run a Worker](docs/guide/run-a-worker.md), [use a team](docs/guide/use-a-team.md), [ask in Quick chat](docs/guide/quick-chat.md), and [set up web search keys](docs/guide/web-search-keys.md).
- [Install Classify](docs/install.md), [set up voice](docs/voice.md), and [host your own Google gateway](docs/self-hosting-google-gateway.md).
- Korean: [Classify는 이렇게 동작해요](docs/ko/how-classify-works.md) and [가이드](docs/ko/guide/README.md).

## How it's built

```mermaid
flowchart LR
  App["Desktop app<br/>Electron, React"]
  subgraph Host["Computer you own"]
    Server["Classify Server<br/>Node, SQLite, 127.0.0.1:8787"]
    Agents["Agent CLIs for chat<br/>Claude Code and others"]
  end
  Workers["Workers and terminals<br/>on this computer or your other devices"]
  Models["Model accounts<br/>subscription or API key"]
  Apps["Connected apps<br/>Gmail, Slack, and more"]

  App <-->|"WebSocket, after pairing"| Server
  Server <-->|"ACP, with Classify tools over MCP"| Agents
  Server -->|"starts and follows"| Workers
  Server --> Models
  Server --> Apps
```

| Part                                           | Where                                      |
| ---------------------------------------------- | ------------------------------------------ |
| Desktop app (Electron, React)                  | [`apps/desktop`](apps/desktop)             |
| Classify Server (Node, SQLite) and the `classify` CLI | [`apps/server`](apps/server)               |
| Protocol, runner, sign-in, shared packages     | [`packages/`](packages)                    |
| Connector catalog                              | [`catalog/`](catalog)                      |
| Built-in skills and optional plugins           | [`skills/`](skills), [`plugins/`](plugins) |
| Cloudflare Workers (installer, Google gateway, Connect relay) | [`workers/`](workers)                      |
| Landing page (static HTML, CSS, and JavaScript) | [`apps/web`](apps/web)                     |
| Mobile app (Expo, iPhone and Android)          | [`apps/mobile`](apps/mobile)               |

With a Claude, Grok Build, or Antigravity subscription, Classify Server drives that agent's CLI over the Agent Client Protocol (ACP) and gives it Classify's tools as an MCP server. Claude Code and Grok Build run with their own tools turned off. Antigravity keeps its own tools, under the bot's permission mode. With a ChatGPT sign-in or an API key, the server calls the model directly with Classify's tools.

Design and decisions: [product](docs/PRODUCT.md), [specs](docs/specs/) (written before code), [ADRs](docs/adr/), [design system](DESIGN.md).

## Development

Requires Node.js 24 or later (`.nvmrc`).

```sh
npm ci
npm run check                          # the same checks as CI
npm run dev -w @chaeyn/classify-desktop    # the desktop app with hot reload
```

On Linux, if Electron aborts with a `chrome-sandbox` error, make `node_modules/electron/dist/chrome-sandbox` owned by root with mode 4755.

How to check a change without cutting a release, and how releases are made: [docs/releasing.md](docs/releasing.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Questions and ideas go to GitHub Discussions. Security issues: [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
