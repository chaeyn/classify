# Optional plugins

Plugins in this folder are not in the built-in catalog (`catalog/`), so `maru plugin search` does not list them. Maru Server installs `documents` once, on the first start after the update that ships it, and does not install it again after it is removed. The other plugins stay manual. Install one from a checkout:

```sh
maru plugin install --folder plugins/<name>
maru plugin rm <name>
```

A plugin installed from a folder is not trusted the way a catalog plugin is: the read-only tools of its connectors are not allowed automatically.

| Plugin | What it adds | Needs |
|---|---|---|
| [`documents`](documents/) | A connector and the `documents` skill for searching, reading, and writing documents through `maru mcp`. | Nothing. The connector runs `maru mcp` on this device. |
| [`flow`](flow/) | A connector that reads the tasks assigned to you in the flow collaboration service. | The address of a flow MCP server for your workspace. The plugin does not provide one. |
| [`brief`](brief/skills/brief/SKILL.md) | The `brief` skill: morning and evening briefings and new-item alerts from Google Calendar, Gmail and, when configured, iCloud Calendar and flow tasks. | Maru's Gmail and Google Calendar connections (Google MCP, or the gateway until 2027-02-01). |
| [`mail-send`](mail-send/skills/mail-send/SKILL.md) | The `mail-send` skill: sends a mail draft through `gwscli gmail send_message` after the draft is approved in Maru. | Google's Workspace CLI `gwscli`, signed in with Gmail send access and the People profile tool. |

`brief` and `mail-send` are written in Korean and produce Korean output. The briefing uses the `Asia/Seoul` time zone unless `brief.json` sets another one. They were built for one setup and are kept here as working examples; adapt them before relying on them elsewhere.

## Moving from a built-in copy

Earlier versions shipped `maru-brief`, `maru-mail-send` and `flow` built in. An install of the old `maru-brief` or `maru-mail-send` plugin moves to `brief` or `mail-send` on start, and old skill references keep resolving. A `flow` plugin that is already installed keeps working.
