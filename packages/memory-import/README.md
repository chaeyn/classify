# @chaeyn/classify-memory-import

Converts a Grok Bot export into the Maru data-directory layout, as described in
[spec 0004](../../docs/specs/0004-memory-and-profile.md) and [spec 0027](../../docs/specs/0027-classify-server.md) §3.1.
The package holds no user data. Run it on the server host into a private folder, review the result, then copy what you keep.

## Usage

```sh
npm run build -w @chaeyn/classify-memory-import
node packages/memory-import/dist/cli.js ~/private/grok-export --out ~/private/maru-import
```

The input folder holds the `grok-bot-export-*.json` files (`format: "grok-bot-export"`, `version: 1`).
Bots split across several files, such as `assistant-part1` and `assistant-part2`, merge by name.
The command prints counts only.

## In memory

`materialize(files)` returns the conversion and the files the command would write. It does not create a folder. `files` are the objects `parseExport` returns. The command itself still writes that same map.

## Output

| Path | Content |
|---|---|
| `profile.md` | Shared profile candidates from `user_facts`: preferences and profile lines in imperative form, each followed by `<!-- observed: DATE \| status: active -->` and the source bots |
| `bots/<bot>/memory/facts.md` | That bot's memories and non-profile facts, each with its as-of date |
| `bots/<bot>/memory/episodic/YYYY-MM-DD.md` | `[journal]` memories and `[shared_journal via …]` facts |
| `routines.md` | One proposed `classify routine add` command per Grok routine, or the reason a routine has no Maru form. Nothing is created. |
| `skills.md` | A deduplicated skill inventory |
| `redactions.md` | File and field of every value that looks like a secret. Values are never written. |
| `summary.json` | Input and output counts |

`<bot>` is the export name as a slug, matching what `classify bot add` would generate.

A routine becomes a `classify routine add` line only when it fits one structured schedule.
A cron expression becomes `--days … --at … --tz` or `--every <minutes>`.
A one-shot whose schedule text is an ISO 8601 timestamp becomes `--once <timestamp>`.
A day-of-month rule, a month rule, a named weekday, an interval that does not divide an hour, or any other schedule text stays in `routines.md` with the reason, and the original expression is kept in the report.
Event triggers (mail, webhook) become a connector note, not a command. Paused routines are proposed with `--enabled false`.

Entries whose field contains a secret are dropped. A routine whose instruction contains a secret keeps its schedule, and
its prompt summary is withheld. Duplicates merge after normalizing dates, tags, punctuation and the leading "The user";
the newest observation wins. Near-duplicates and contradictions stay for a person to resolve, as the spec requires.

## Safety rails

- Refuses to write inside the Maru data directory (`MARU_HOME`, default `~/.maru`); the output is reviewed before it is copied there.
- Refuses an output folder that contains, or sits inside, the input folder.
- Refuses a non-empty output folder it did not create. On rerun it replaces its own previous output.
- Creates folders `0700` and files `0600`.
