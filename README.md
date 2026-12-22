# Classify

[한국어](README.ko.md)

**Your own team of AI bots, in one chat.**
Post once, and only the right bots answer or work. Classify runs on a computer you own, with the AI accounts you already have.

![A team chat where Design, Operations, and Research each answer the post that is for them](images/screenshots/team-dark.png)

Classify is an open-source (Apache-2.0) AI workspace with its own server, **Classify Server**, that runs on a computer you own. The desktop app talks to your server; your bots, memory, and keys stay there.

Website: [classify.chaeyn.com](https://classify.chaeyn.com). If Classify is useful to you, a star on this repository helps other people find it.

## How a team works

1. You post in the team chat. You do not have to name anyone.
2. A judge model reads the post once and decides who it is for.
3. The right bot moves. The others skip the post, or get one line to read.
4. That bot answers. Name several bots with `@`, and each one answers for its own part.

The judge model, Jev, needs your own TypeSafe key. Without one, the team leader decides, and fixed rules are the last fallback. In a benchmark of 57 labelled posts, Jev started 1.1 bot turns per post, against 3.7 (calculated) when every bot gets every post: [how it was measured](docs/benchmarks/team-routing.md).

## Demo

![Classify demo: the Dev bot works through a flaky test with a live work trace while three Workers run, then an approval card holds an email until you decide](docs/assets/demo.gif)

You ask the Dev bot why a test is flaky. It reads files and runs the tests while three Workers keep running on other machines, then answers, and the trace lists every step. The Chief of Staff's drafted email waits on an approval card. The clip runs the desktop app on its invented English demo dataset; `npm run readme:gif` records it again.

## Screenshots

All screenshots use an invented English demo dataset (`npm run ui:screenshots` retakes them).

|                                                                                           |                                                           |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Workers** on a Mac, the main device, and a GPU box, with one open beside the chat       | **Approval card**: a Gmail send waits for you             |
| ![Workers](images/screenshots/workers-dark.png)                                           | ![Approval card](images/screenshots/approval-dark.png)    |
| **Models**: subscriptions, an API key, usage rings                                        | **Connect apps**: four connected, more to add             |
| ![Models](images/screenshots/models-dark.png)                                             | ![Connect apps](images/screenshots/connect-apps-dark.png) |
| **Notes vault** with backlinks                                                            | **Team**: each bot answers for its own part               |
| ![Notes vault](images/screenshots/notes-dark.png)                                         | ![Team chat](images/screenshots/team-dark.png)            |

Light theme: [Workers](images/screenshots/workers-light.png), [Models](images/screenshots/models-light.png), [Notes](images/screenshots/notes-light.png).

## What you get

**A team of bots**

- Bots share one team chat, and each keeps its own memory, model, and role.
- Wrong bot? Pick **Let another bot answer** in the post's menu. Classify learns a rule for similar posts, and you can undo it.
- Import from Claude Code, Codex, and Grok Bot: memory files, skills you wrote, and past sessions, or whole Grok Bot bots with their routines turned off. Classify only reads the originals and never copies sign-ins.

**AI workspace**

- Chat with bots, with live work traces, attachments up to 1 GiB, and an artifact pane.
- Terminals that survive quitting the app (tmux), locally and over ssh.
- Notes in an Obsidian-compatible vault, readable and writable by every bot.

**Personal assistant**

- Routines on a schedule, and Workers for long jobs on any of your machines. A Worker runs Claude Code, Codex, Copilot, Kiro, Auggie, Grok Build, Antigravity, Qwen Code, OpenCode, or Pi.
- Connectors: Gmail, Google Calendar, Google Drive, Notion, GitHub, Slack, Figma, Cloudflare, Flow, iCloud, and an iPhone through a paired Mac.
- Approval cards: sending mail, posting, deleting, and other outward actions wait for you.
- Each bot keeps a SOUL (role, scope, duties) and offers out-of-scope requests to the bot they fit.
- Computer use on a Linux desktop container and on macOS.

**Many devices, many subscriptions**

- One server, many devices: a home server, a GPU box, your Mac. Workers go to the device with free memory.
- Sign in with the subscriptions you have (Claude, ChatGPT/Codex, Copilot, Kiro, Auggie, Grok Build (formerly Cursor), Antigravity) or add API keys. Each bot has a fallback chain, so a usage limit moves to the next account.
- Task models (Fast, Standard, Deep, Visual) pick a model per kind of work.

## Status

Stable releases are published for the macOS arm64 desktop app (current: see [releases](https://releases.classify.chaeyn.com/desktop/0/latest/latest-mac.yml) and the [changelog](CHANGELOG.md)). Classify Server runs on macOS and Linux. Status: early. Stable releases ship, and the project changes quickly between them.

## Install

About 5 minutes. Full guide: [docs/install.md](docs/install.md).

**With the AI you already use.** Paste this into Claude Code, Codex, or any agent that can run commands on your computer. It needs no GitHub sign-in, and it leaves model sign-ins to you ([llms.txt](llms.txt)).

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

## Documents

- [How Classify works](docs/how-maru-works.md): the server, devices, bots, SOUL and memory, connectors, Workers, teams, routines, and approvals in plain words.
- [Guides](docs/guide/README.md): [connect Gmail](docs/guide/connect-gmail.md), [make a routine](docs/guide/make-a-routine.md), [run a Worker](docs/guide/run-a-worker.md), [use a team](docs/guide/use-a-team.md), [ask in Quick chat](docs/guide/quick-chat.md), and [set up web search keys](docs/guide/web-search-keys.md).
- [Install Classify](docs/install.md), [set up voice](docs/voice.md), and [host your own Google gateway](docs/self-hosting-google-gateway.md).
- Korean: [Classify는 이렇게 동작해요](docs/ko/how-maru-works.md) and [가이드](docs/ko/guide/README.md).

## How it's built

```mermaid
flowchart LR
  App["Desktop app<br/>Electron, React"]
  subgraph Host["Computer you own"]
    Server["Classify Server<br/>Node, SQLite, 127.0.0.1:8787"]
    Agents["Agent CLIs<br/>over ACP"]
  end
  Other["Other devices<br/>Workers, terminals"]
  Models["Model accounts<br/>subscription or API key"]
  Apps["Connected apps<br/>Gmail, Slack, and more"]

  App <-->|"WebSocket, after pairing"| Server
  Server -->|"Classify tools as an MCP server"| Agents
  Server --> Other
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
| Cloudflare Workers (installer, Google gateway) | [`workers/`](workers)                      |
| Landing page                                   | [`apps/web`](apps/web)                     |
| Mobile app (Expo, iPhone and Android)          | [`apps/mobile`](apps/mobile)               |

Agent CLIs are driven over the Agent Client Protocol (ACP) with their own tools turned off; Classify's tools reach them as an MCP server, so every action goes through Classify's permissions and approvals.

Design and decisions: [product](docs/PRODUCT.md), [specs](docs/specs/) (written before code), [ADRs](docs/adr/), [design system](DESIGN.md).

## Development

Requires Node.js 24 or later (`.nvmrc`).

```sh
npm ci
npm run check                          # the same checks as CI
npm run dev -w @chaeyn/maru-desktop    # the desktop app with hot reload
```

On Linux, if Electron aborts with a `chrome-sandbox` error, make `node_modules/electron/dist/chrome-sandbox` owned by root with mode 4755.

How to check a change without cutting a release, and how releases are made: [docs/releasing.md](docs/releasing.md).

Coming from OpenClaw: `classify import openclaw` imports bots, conversations, routines, and media, with a dry run and a report.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Questions and ideas go to GitHub Discussions. Security issues: [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
