import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { applyTextDiff, nfc, type Attachment } from "@chaeyn/classify-protocol";
import { loadYjs, yjs } from "../lazy/yjs.js";
import { text } from "../db/rows.js";
import { mediaPath } from "../media/store.js";
import type { Caller } from "../protocol/dispatch.js";
import type { Hub } from "../protocol/hub.js";
import { MethodError } from "../protocol/errors.js";
import { decodeBase64Url, encodeBase64Url } from "./bytes.js";
import { BODY_LIMIT_BYTES } from "./limits.js";
import { documentStore } from "./store.js";

export async function linkBotMarkdown(input: {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: () => Date;
  readonly hub: Hub;
  readonly caller: Caller;
  readonly conversationId: string;
  readonly botId: string;
  readonly attachment: Attachment;
}): Promise<Attachment> {
  if (!isMarkdownSend(input.attachment)) return input.attachment;
  if (input.attachment.size > BODY_LIMIT_BYTES) return input.attachment;
  const bytes = await readFile(
    mediaPath(input.dataDir, input.attachment.media),
  ).catch(() => null);
  if (bytes === null || bytes.byteLength > BODY_LIMIT_BYTES)
    return input.attachment;
  const body = utf8(bytes);
  if (body === null || Buffer.byteLength(body) > BODY_LIMIT_BYTES)
    return input.attachment;
  const name = nfc(input.attachment.name);
  await loadYjs();
  const id = linkDocument(input, name, body);
  return { ...input.attachment, document: id };
}

export function isMarkdownSend(attachment: {
  readonly name: string;
  readonly type: string;
  readonly files?: readonly unknown[];
}): boolean {
  if (attachment.files !== undefined) return false;
  const mime = attachment.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "text/markdown") return true;
  const name = nfc(attachment.name).toLowerCase();
  return name.endsWith(".md") || name.endsWith(".markdown");
}

export function markdownFileTitle(name: string): string {
  const base = nfc(name);
  const lower = base.toLowerCase();
  let end = base.length;
  if (lower.endsWith(".markdown")) end -= ".markdown".length;
  else if (lower.endsWith(".md")) end -= ".md".length;
  else {
    const dot = base.lastIndexOf(".");
    end = dot > 0 ? dot : base.length;
  }
  return nfc(base.slice(0, end));
}

function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function linkDocument(
  input: {
    readonly db: DatabaseSync;
    readonly now: () => Date;
    readonly hub: Hub;
    readonly caller: Caller;
    readonly conversationId: string;
    readonly botId: string;
  },
  name: string,
  body: string,
): string {
  const store = documentStore(input.db, input.now, input.hub);
  const live = findLive(input.db, input.conversationId, name);
  if (live !== null) {
    revise(store, live, body, input.caller, input.botId);
    return live;
  }
  const trashed = findTrashed(input.db, input.conversationId, name);
  if (trashed !== null) {
    try {
      store.restore({ id: trashed, key: randomUUID() }, input.caller);
    } catch (error) {
      const raced = findLive(input.db, input.conversationId, name);
      if (!isUnique(error) || raced === null) throw error;
      revise(store, raced, body, input.caller, input.botId);
      return raced;
    }
    revise(store, trashed, body, input.caller, input.botId);
    return trashed;
  }
  const id = randomUUID();
  try {
    store.create(
      {
        id,
        kind: "page",
        parent: null,
        position: nextRoot(input.db),
        title: markdownFileTitle(name),
        body,
        key: randomUUID(),
      },
      input.caller,
      { conversation: input.conversationId, name },
    );
  } catch (error) {
    const raced = findLive(input.db, input.conversationId, name);
    if (!isUnique(error) || raced === null) throw error;
    revise(store, raced, body, input.caller, input.botId);
    return raced;
  }
  return id;
}

function revise(
  store: ReturnType<typeof documentStore>,
  id: string,
  body: string,
  caller: Caller,
  botId: string,
): void {
  const Y = yjs();
  const synced = store.sync({ documents: [{ id, stateVector: "" }] });
  const entry = synced.documents[0];
  if (entry === undefined)
    throw new MethodError("not_found", `no document ${id}`);
  const doc = new Y.Doc({ gc: true });
  try {
    Y.applyUpdate(doc, decodeBase64Url(entry.update));
    if (doc.getText("body").toJSON() === body) return;
    const vector = Y.encodeStateVector(doc);
    applyTextDiff(doc.getText("body"), body);
    const update = Y.encodeStateAsUpdate(doc, vector);
    if (update.byteLength === 0) return;
    store.push(
      {
        id,
        update: encodeBase64Url(update),
        key: randomUUID(),
        author: `bot:${botId}`,
      },
      caller,
    );
  } finally {
    doc.destroy();
  }
}

function findLive(
  db: DatabaseSync,
  conversation: string,
  name: string,
): string | null {
  const row = db
    .prepare(
      "SELECT id FROM documents WHERE conversation = ? AND name = ? AND trashed_at IS NULL LIMIT 1",
    )
    .get(conversation, name);
  return row === undefined ? null : text(row, "id");
}

function findTrashed(
  db: DatabaseSync,
  conversation: string,
  name: string,
): string | null {
  const row = db
    .prepare(
      `SELECT id FROM documents
       WHERE conversation = ? AND name = ? AND trashed_at IS NOT NULL
       ORDER BY trashed_at DESC, updated DESC
       LIMIT 1`,
    )
    .get(conversation, name);
  return row === undefined ? null : text(row, "id");
}

function nextRoot(db: DatabaseSync): string {
  const row = db
    .prepare(
      "SELECT position FROM documents WHERE parent IS NULL ORDER BY position DESC LIMIT 1",
    )
    .get();
  if (row === undefined) return "a0";
  const position = text(row, "position");
  return position.length === 0 ? "a0" : `${position}0`;
}

function isUnique(error: unknown): boolean {
  return (
    error instanceof Error && error.message.includes("UNIQUE constraint failed")
  );
}
