import { randomUUID } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ATTACHMENT_MAX_BYTES } from "@chaeyn/classify-protocol";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { isMarkdownSend, linkBotMarkdown } from "../documents/markdown-send.js";
import { MethodError } from "../protocol/errors.js";
import { Hub } from "../protocol/hub.js";
import { secretsFile } from "../secrets/store.js";
import { mediaLabel, overLimitText, storeStream } from "./store.js";

const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  pdf: "application/pdf",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
};

export async function sendBotFile(input: {
  db: DatabaseSync;
  dataDir: string;
  conversationId: string;
  sourcePath: string;
  now: string;
  name?: string;
  type?: string;
  text?: string;
  limit?: number;
  hub?: { flush(): void };
}): Promise<{ message: string; media: string; name: string; type: string; size: number }> {
  const conversation = input.db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(input.conversationId);
  if (conversation === undefined) throw new MethodError("not_found", `no conversation ${input.conversationId}`);
  const botId = text(conversation, "bot_id");
  const source = await sourceFile(input.sourcePath, input.dataDir, input.limit ?? ATTACHMENT_MAX_BYTES);
  const name = mediaLabel(input.name ?? basename(source.path), "name");
  const type = mediaLabel(input.type ?? typeForName(name), "type");
  const stored = await storeStream({
    db: input.db,
    dataDir: input.dataDir,
    body: createReadStream(source.path),
    name,
    type,
    now: input.now,
    limit: source.limit,
  });
  const messageId = randomUUID();
  const plain = { media: stored.id, name: stored.name, type: stored.type, size: stored.size };
  const attachment = isMarkdownSend(plain)
    ? await linkBotMarkdown({
        db: input.db,
        dataDir: input.dataDir,
        now: () => new Date(input.now),
        hub: new Hub(input.db),
        caller: {
          kind: "bot",
          botId,
          conversationId: input.conversationId,
          turnId: messageId,
          orchestrator: false,
        },
        conversationId: input.conversationId,
        botId,
        attachment: plain,
      })
    : plain;
  withTransaction(input.db, () => {
    if (stored.conversationId === null) {
      input.db
        .prepare("UPDATE media SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL")
        .run(input.conversationId, stored.id);
    }
    insertMessage(input.db, {
      id: messageId,
      conversationId: input.conversationId,
      kind: "assistant",
      authorBotId: botId,
      turnId: null,
      text: input.text ?? "",
      data: {
        post: "file",
        attachments: [attachment],
        model: null,
      },
      createdAt: input.now,
      unread: true,
    });
    appendEvent(input.db, { type: "message", ref: messageId, createdAt: input.now });
  });
  input.hub?.flush();
  return { message: messageId, media: stored.id, name: stored.name, type: stored.type, size: stored.size };
}

async function sourceFile(
  sourcePath: string,
  dataDir: string,
  limit: number,
): Promise<{ path: string; limit: number }> {
  let path: string;
  try {
    path = await realpath(sourcePath);
  } catch (error) {
    throw new MethodError("not_found", "the file is missing", { cause: error });
  }
  if (path === (await secretsRealPath(dataDir))) {
    throw new MethodError("forbidden", "refusing to copy the secrets file");
  }
  let info: Stats;
  try {
    info = await stat(path);
  } catch (error) {
    throw new MethodError("not_found", "the file is missing", { cause: error });
  }
  if (!info.isFile()) throw new MethodError("invalid_params", "the path is not a file");
  if (info.size > limit) throw new MethodError("invalid_params", overLimitText(limit));
  return { path, limit };
}

async function secretsRealPath(dataDir: string): Promise<string> {
  const file = secretsFile(dataDir);
  try {
    return await realpath(file);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return resolve(file);
  }
}

export function typeForName(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  return EXTENSION_TYPES[ext] ?? "application/octet-stream";
}
