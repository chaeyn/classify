# 0054 — Files in connector tool arguments

Status: accepted

## Goal

A bot can hand a local file to a connector tool without a host CLI. Tool arguments are text, so the bot
passes a reference and Maru Server puts the file content in before it calls the tool.

## User stories

- A bot uploads a built DMG to R2 through the Cloudflare connector on a server where `aws` and `wrangler`
  are not installed.
- A bot attaches a PDF it made to a Drive file through the Drive connector.
- A bot that cannot send a file says why (too large, no endpoint) and does not report that "the tool is
  missing".

## Scope

- Any value in `connector_call` `arguments` of the form `{"$file": "<ref>"}`, at any depth up to 8.
- `<ref>` is a path inside the bot's own folder (relative to it, or absolute), or the media id of a file in
  the same conversation.
- Maru replaces the reference with the standard base64 text of the file. The argument must be a string in
  the tool's input schema.
- At most 20 MiB of files per call (`CONNECTOR_FILE_LIMIT`).

- A file over that limit goes by the streamed upload below when the tool declares an upload route.

Non-goals:

- A per-connector size limit. One limit applies to every connector.
- Uploads that are not one HTTPS `PUT` of the whole body (multipart and resumable uploads).

## Design

`inspectConnectorCall` checks the arguments against the tool's input schema with each reference read as an
empty string. The stored call, the approval binding, and the effect keep the reference form, so the card
shows `$file` and not megabytes of base64.

Just before `callConnection`, `resolveFileArguments` replaces each reference:

| Case | Result |
|---|---|
| Path resolves (links followed) inside the bot folder, regular file, within the limit | base64 of the content |
| Path outside the bot folder, or a link that leaves it | refused: "The file is outside your folder, so it was not sent." |
| Missing file | refused: "The file is missing." |
| Not a regular file | refused: "The path is not a file." |
| Over the limit | refused with both sizes and a hint to say that the connector cannot take it |
| Media id of another conversation, or unknown | refused: "No file in this conversation has that media id." |
| Call with no bot folder | refused |

A refusal fails the step before the connector is called.

## Streamed upload

MCP has no standard way to say that a service takes a large file at an address of its own, so the
connector declares it. A plugin's `classify.json` adds `upload` to the rule of the tool that takes the content:

```json
"put_object": {
  "effect": "write",
  "upload": {
    "argument": "body",
    "prepare": "prepare_upload",
    "url": "upload.url",
    "hosts": ["r2.cloudflarestorage.com"]
  }
}
```

| Field | Meaning |
|---|---|
| `argument` | The top-level argument of this tool that holds the file. |
| `prepare` | A tool of the same connection that returns an upload address. It gets this call's arguments without `argument`. |
| `url` | Dotted path to the address in the structured result of `prepare`, or in its first text block when that is JSON. |
| `hosts` | One to eight host names. The address must be on one of them or a subdomain of one. |

When `argument` is a `$file` reference to a file over the 20 MiB limit, and only then:

1. Maru checks the file the same way as for base64 (inside the bot folder or the conversation's media, a
   regular file) before it calls anything.
2. Maru calls `prepare`, reads the address, and refuses it unless it is `https`, has no user, password, or
   port, and its host matches `hosts`.
3. Maru sends the file with one `PUT` straight from disk (`content-length` set, no redirects followed, at most
   5 GiB, 30 minutes). The file is never held in memory and never reaches the model.
4. The result is `{ uploaded, bytes, host }`. The address carries a signature, so it is not shown, stored, or
   returned.

A file within the limit still goes as base64. A tool without `upload`, or a connection that does not list
`prepare`, refuses a large file with the message that the connector cannot take it. The stored call and the
approval keep the `$file` form. Maru ships no declaration of its own yet, because no catalog connector exposes
a tool that returns an upload address; a plugin that does adds the block above.

## Security and approvals

- The effect and the approval of a call are those of the tool. A file argument adds no effect of its own.
- Reading is limited to the bot's folder and its conversation's media, the same reach as the bot's own file
  tools, so a connector call cannot read more than the bot could already read.
- `prepare` runs under the approval of the tool that declared it, so a declaration is as trusted as the
  effect the same file sets. `hosts` is what keeps a connector's reply from sending a file anywhere else.
- The secrets file is outside the bot folder and cannot be named.

## Bot guidance

The routing section of the bot context and the `connector_call` tool description name the `$file` form and
say to use a connector before a host CLI, and to say what a connector cannot do instead of reporting a
missing tool.

## Test plan

- A fake MCP tool receives the base64 of a referenced file, and the stored arguments are unchanged.
- A media id of the same conversation is sent, and one from another conversation is refused.
- A file over the limit is refused with a clear message and the tool is not called.
- A path outside the folder, a `..` path, and a link out of the folder are refused.
- A reference where the schema wants a number is still rejected by the schema check.
- A file over the limit is sent by one `PUT` of its full length to the address `prepare` returns, and the
  signed address is not in the result.
- A file under the limit still goes as base64 and `prepare` is not called.
- An address on another host, a look-alike suffix, `http`, or one with credentials is refused and nothing is sent.
- A large file outside the folder is refused before `prepare` is called.
- `classify.json` accepts an `upload` block and refuses a host that is a URL or an empty host list.
