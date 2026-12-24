---
name: grok-bot-export
description: Write one zip of the bots, group chats, skills, and workspace files a person chooses, in the Classify export format.
---

# Export bots for Classify

Someone asked you to export bots for Classify. Follow the steps in order. This zip is Classify's own format. Write only the fields described here.

Leave yourself out: do not include the bot that is running this export, and do not include this skill. Never write a key, a token, a password, a private key, or the contents of a `.env` file into the zip, the chat, or a file name. Skip nested archives.

## Steps

1. List every bot and every group chat. Drop the bot that is running this export, and drop this skill, from that list.

2. Ask one question, then wait for the answer before you read anything else. Ask which bots to include, which group chats to include, and whether to include each bot's workspace files. When you mention workspace files, show their total size.

3. Read each chosen chat. Write the short facts that bot must keep: preferences, names, decisions, recurring work, and open tasks. One fact on each line, in the language of that chat. Do not quote a whole message. Do not write a secret. A bot gets at most 100 facts, a group chat at most 60, and each fact is at most 400 characters. A dated event does not go in that list. Put it in `episodes`, one entry for that day.

4. Write facts about the person that every bot should know into `profile`. At most 40 facts, and at most 300 characters each.

5. Copy each skill folder the person made, the avatar image, and the workspace files they agreed to include. Skip a key, a token, a password, a private key, a `.env` file, and a nested archive.

6. Write `classify-export.json` last. Zip the folder to `~/Downloads/classify-from-grok-bot-<YYYY-MM-DD>.zip`. Write that zip under a `.part` name first, then rename it into place. Tell the person the path and the counts, including everything you could not read.

## Files in the zip

Paths are relative, use `/`, and contain no `..`. No entry is a link. `<key>` is unique in the file, lowercase, and matches `[a-z0-9-]{1,40}`.

```text
classify-export.json
bots/<key>/avatar.png
bots/<key>/avatar.jpg
bots/<key>/avatar.webp
bots/<key>/skills/<name>/SKILL.md
bots/<key>/files/
```

The avatar line is optional. Files a skill uses sit next to its `SKILL.md`. `bots/<key>/files/` is present only when the person agreed to those workspace files.

## classify-export.json

Set `kind` to `classify-export`, `version` to `1`, and `from` to `grok-bot`. `createdAt` is the UTC time you finished. `timezone` is the person's zone when you know it. `profile` is the list from step 4.

Each bot needs `key` and `name`. `name` is 1 to 80 characters. Add `title` (up to 80 characters) and `color` (`#rrggbb`) when the bot has them. `avatar` is the path of the image you copied. `instructions` is the bot's instructions, at most 20,000 characters. `skills` lists the skill folder names you copied. `files` is true when you copied workspace files.

`facts` is the list from step 3. `episodes` is a list of `{ "date": "YYYY-MM-DD", "text": "..." }`.

`routines` lists tasks that run on a schedule. Each one has `name`, `prompt`, and exactly one of `schedule.cron` (five fields), `schedule.everyMinutes` (5 or more), or `schedule.at` (an ISO time, once). Add `timezone` when the routine has one. `on` is true or false.

`triggers` lists tasks an event starts. Each one has `name`, `prompt`, and `when`.

Each group has `name`, `topic`, `instructions`, `lead` (a bot `key`), `members` (bot keys), and `facts`.

Omit a field you have no value for. When the zip is in place, tell the person they can import it in Classify.
