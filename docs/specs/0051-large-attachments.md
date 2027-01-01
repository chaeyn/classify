# 0051 — Large attachments

Status: accepted

## Goal

Attach files up to 1 GiB in chat and with `maru send --file`, without holding the whole file in memory in
the renderer, the main process, or Maru Server.

## User stories

- A person drops a 900 MB video into the composer, sees the upload progress in its chip, and sends the
  message when the upload is done.
- A person attaches the wrong large file and presses Cancel on its chip. The upload stops and the server
  keeps no partial file.
- A person attaches a 1.2 GB file and is told at once that the limit is 1 GB. Nothing is uploaded.
- A bot gets a large image or any other file as a stored path and opens it with its tools. Large files are
  never base64-encoded into the prompt.

## Scope

- One limit, `ATTACHMENT_MAX_BYTES` (1 GiB) in `@chaeyn/classify-protocol`, used by the composer, terminal drop
  of files on disk, the desktop uploader, `PUT /media`, chunked uploads, and `maru send --file`.
- Pasted or clipboard data with no file on disk still travels to the main process as bytes and keeps the
  20 MB paste limit.
- Mail attachments keep their own 20 MB limit (`MAIL_ATTACHMENT_LIMIT`).
- Resume is out of scope. A failed upload starts again from the beginning.

## Design

### Renderer to main

The renderer starts an upload when a file is attached, not when the message is sent. A file on disk goes
to the main process as its path (`webUtils.getPathForFile`); a pasted file with no path goes as bytes.
Each upload has an id chosen by the renderer. The main process sends progress events
(`{ upload, sent, total }`) and the renderer can cancel an upload by id. The finished upload resolves to an
`Attachment` (`media`, `name`, `type`, `size`), and `send` carries attachments, not file bytes.

The chip shows progress, a Cancel button while uploading, and the error when an upload fails. Send stays
disabled while any upload in the composer is running or has failed; the person removes a failed file before
sending.

### Main to server

The main process streams the file from disk with Node's `fetch`. Electron's `net.fetch` reads a stream
body whole into memory before sending it and refuses a `content-length` header, so it cannot carry these
uploads. A request that moves no bytes for 60 seconds is stopped; there is no limit on the total time.
A file of at most `MEDIA_PART_BYTES` (50 MiB) goes in one `PUT /media` with `content-length`. A larger
file goes in parts, because proxies in front of a remote server (Cloudflare caps request bodies at
100 MB on most plans) refuse large bodies:

| Request | Meaning |
|---|---|
| `PUT /media/uploads/<upload>/<n>` | Part `n` (from 0) of upload `<upload>`, a client-chosen UUID. Part 0 carries `x-maru-name`, `content-type`, and `x-maru-size` (the total size). Every part carries `content-length`, at most `MEDIA_PART_BYTES`. |
| `DELETE /media/uploads/<upload>` | Cancel: the server removes the partial file. |

Each request is signed like other media requests (`mediaSignedText` with its method and path). Parts must
arrive in order on the device that started the upload. A part that is not the last answers `202` with
`{ received }`. The part that completes the declared size answers like `PUT /media` (`201` or `200` with
`{ id, name, type, size }`).

### Server

- `PUT /media` and part 0 answer `413` before reading the body when `content-length` or `x-maru-size` is
  over the limit, and `507` when free disk space is less than the declared size plus
  `MEDIA_DISK_RESERVE_BYTES` (2 GiB). The message names the limit or the space needed.
- Bodies are streamed to a temporary file under `media/tmp/` and hashed as they arrive. Nothing buffers a
  whole body.
- A client that disconnects mid-upload, a cancelled upload, a part out of order, and an upload idle for
  longer than `MEDIA_URL_TTL_SECONDS` all remove the temporary file. Leftover temporary files are removed
  when the server starts.
- Part answers: a part with no `content-length` is `411`, and one over `MEDIA_PART_BYTES` is `413`. A part
  for an unknown upload, or one another device started, is `404`. A part out of order, or a second part 0
  for a running upload, is `409`. Every refused or aborted part cancels the whole upload. `DELETE` answers
  `204` whether or not the upload still exists.

### Stored size

`media.size` (no params) answers `{ files, bytes }`: the number of rows in the `media` table and the sum of
their `size`, which is zero for an empty table. `maru media size` prints it, as `3 files, 5 GB`. Settings →
Cleanup starts with a "Stored media" group that shows it as "5.00 GiB in 3 files", "No stored media." for an
empty table, or "Could not read the media size from Maru Server." when the call fails. The group is hidden
when the app has no paired server bridge.

### What reaches the model

Images go inline (base64) only when the model accepts images and the stored image is at most 5 MiB.
Larger images and every other file go to the bot as name, type, size, and stored path.
The server looks up attachments by the ID of the original user message as it builds the history.
A saved bot or Worker prompt, a handoff notice and a temporary cue can each add a user-role entry.
They never take an earlier message's files. The ID stays on the server.
