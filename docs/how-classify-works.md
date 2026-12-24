# How Classify works

Classify is a desktop app and a small server that runs AI bots on computers you own. This page names the parts and how they fit. To install, see [Install Classify](install.md). To do one thing, see the [guides](guide/README.md). [한국어](ko/how-classify-works.md)

## The picture

```mermaid
flowchart LR
  App["Classify app<br/>your Mac"]
  subgraph Main["Main device: runs Classify Server"]
    Server["Classify Server<br/>bots, routines, approvals, memory"]
  end
  Other["Other devices<br/>joined or reached over ssh"]
  Models["Model accounts<br/>subscription or API key"]
  Apps["Connected apps<br/>Gmail, Calendar, Drive, Slack, and more"]

  App <-->|"pairs with"| Server
  Server -->|"starts Workers on"| Other
  Server --> Models
  Server --> Apps
```

The app is a window onto the server. The server does the work, so it keeps going when the app is closed.

## The parts

**Classify Server.** One program that holds your bots, their conversations, routines, and approvals. It listens on its own computer only (`127.0.0.1:8787`), and the app reaches it by pairing. Your data is in `~/.maru` on that computer.

**Devices and the main device.** Every computer you add to Classify is a device. One of them is the main device: it runs Classify Server and holds your bots and settings. You choose it in **Get started**, under **Choose where Classify lives**: **This computer**, or **Another computer I sign in to over ssh**. A Mac that sleeps stops its bots, so a computer that stays on is a better main device. **Settings → Devices** lists your devices.

**Bots.** A bot is one assistant with its own name, instructions, memory, and conversation. You make one in **Get started** or with **New bot** in the sidebar, and you pick the model it uses. A bot works with its own agent loop, and tries a fallback model when its first one fails.

**SOUL and memory.** Each bot keeps two kinds of record. **Memory** is its profile, notes, and journals, and they belong to that bot only. Open them in **Settings → Memory** or with **Open memory** in the bot's info. **SOUL** is what the bot learned about its own job. The bot keeps it up to date, and its instructions win when the two disagree. The bot's info shows the SOUL with a history of changes, and a change can wait for your **Approve** or **Deny**.

**Connectors.** A connector lets a bot use an app, such as Gmail or Slack. You add one in **Connect apps** (the sidebar). Each connector has accounts you sign in to, and **Permissions** that say how each tool is treated. Secrets stay on Classify Server and are never sent to the bot.

**Workers.** A Worker is a longer job that a coding tool, such as Claude Code, runs in a terminal on one of your devices. A bot starts Workers, or you start one with **New Worker**. A Worker has a status (Queued, Running, Waiting, Blocked, Done, Failed, or Stopped), and you can read its conversation, watch its terminal, and send it a follow-up.

**Teams.** A team puts two to eight bots in one room. A post that names no bot goes to the team leader, and a post that mentions a bot goes to that bot. Each bot keeps its own memory and conversation. Create one with **New team** in the sidebar.

**Routines.** A routine is a prompt that a bot runs on a schedule: weekly, at an interval, or once. Each run posts a card in the bot's chat. Classify Server runs routines, so they run while the app is closed.

**Approvals.** A bot asks before it does something that cannot be undone, such as sending mail. The request shows in **Approvals** with **Approve once** or **Deny**, and it expires if you do not answer. A message to another person stops as a draft card in every permission mode. A bot's permission mode is **Read only**, **Ask first**, **Auto review**, or **Full access**.

## Where things are in the app

| You want to | Go to |
| --- | --- |
| Change the model, memory, web search, or devices | **Settings**, from the account menu at the bottom of the sidebar |
| Add Gmail or another app | **Connect apps** in the sidebar |
| See what a bot is doing | **Workers** in its chat, or the card it posts |
| Find a bot, chat, or action | The command palette (⌘K on a Mac, Ctrl+K elsewhere) |
| Ask a bot a quick question | **Quick chat** |
| Check tokens and cache use | **Usage**, in **Settings** |

## Next

- [Connect Gmail](guide/connect-gmail.md)
- [Make a routine](guide/make-a-routine.md)
- [Run a Worker](guide/run-a-worker.md)
- [Use a team](guide/use-a-team.md)
- [Ask in Quick chat](guide/quick-chat.md)
- [Set up web search keys](guide/web-search-keys.md)
- [Set up voice](voice.md)
