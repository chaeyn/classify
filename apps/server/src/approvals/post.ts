import { createReadStream, type Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, isAbsolute, resolve } from "node:path";
import { ATTACHMENT_MAX_BYTES, CHOICE_KEYS, type Attachment, type Choice, type ChoiceRequest, type Params, type Result } from "@chaeyn/classify-protocol";
import { choiceText } from "../conversations/choice.js";
import { insertMessage } from "../conversations/messages.js";
import { postSecret } from "../conversations/secret-card.js";
import { replaceDuplicateSends } from "./duplicateSend.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { botFolder, contained } from "../permissions/paths.js";
import { MethodError } from "../protocol/errors.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { postRun } from "./run.js";
import { endTurnWithChoice, hushRoutineTurn } from "../loop/engine.js";
import { writeTurnNotice } from "../loop/notice.js";
import { linkBotMarkdown } from "../documents/markdown-send.js";
import { collectArtifactFolder } from "../media/artifactFolder.js";
import { typeForName } from "../media/send.js";
import { MediaLimitError, mediaLabel, overLimitText, storeStream } from "../media/store.js";
import { secretsFile } from "../secrets/store.js";
import { assertTurnConversation } from "./token.js";

export async function postConversation(
  services: Services,
  caller: Caller,
  params: Params<"conversation.post">,
): Promise<Result<"conversation.post">> {
  if (caller.kind !== "bot") throw new MethodError("forbidden", "conversation.post is only for a bot turn");
  const conversationId = params.conversation ?? caller.conversationId;
  assertTurnConversation(caller.conversationId, conversationId);
  if (params.post === "quiet") return quiet(services, caller, params.id, conversationId);
  if (params.post === "ask") return ask(services, caller, params, conversationId);
  if (params.post === "run") return postRun(services, caller, params, conversationId);
  if (params.post === "secret") return postSecret(services, caller, params, conversationId);
  if (params.post === "progress") return progressLine(services, caller, params.id, params.text);

  const files: Attachment[] = [];
  for (const path of params.post === "file" ? postPaths(params) : []) {
    files.push(await storeFile(services, caller.botId, path));
  }
  for (const [index, stored] of files.entries()) {
    files[index] = await linkBotMarkdown({
      db: services.db,
      dataDir: services.dataDir,
      now: services.now,
      hub: services.hub,
      caller,
      conversationId,
      botId: caller.botId,
      attachment: stored,
    });
  }
  const [first] = files;
  const stored = withTransaction(services.db, () => {
    const existing = services.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      if (text(existing, "conversation_id") !== conversationId) {
        throw new MethodError("conflict", "that message id belongs to another conversation");
      }
      return params.id;
    }
    const now = services.now().toISOString();
    const bind = services.db.prepare("UPDATE media SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL");
    for (const file of files) {
      for (const mediaId of attachmentMediaIds(file)) bind.run(conversationId, mediaId);
    }
    insertMessage(services.db, {
      id: params.id,
      conversationId,
      kind: params.post === "file" ? "file" : "progress",
      authorBotId: caller.botId,
      turnId: caller.turnId,
      text: params.text,
      data: first !== undefined ? { name: first.name, size: first.size, attachments: files } : params.post === "message" ? { send: true } : {},
      createdAt: now,
      unread: !quietTeamTurn(services.db, caller.turnId) && params.post !== "progress",
    });
    appendEvent(services.db, { type: "message", ref: params.id, createdAt: now });
    if (params.post === "message" || params.post === "file") {
      replaceDuplicateSends(services.db, {
        conversationId,
        turnId: caller.turnId,
        botId: caller.botId,
        newId: params.id,
        newText: params.text,
        now,
      });
    }
    return params.id;
  });
  services.hub.flush();
  return { message: stored };
}

function ask(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  params: Params<"conversation.post">,
  conversationId: string,
): Result<"conversation.post"> {
  if (params.choice === undefined) {
    throw new MethodError("invalid_params", "classify ask needs a question and two to six options");
  }
  const card = keyedChoice(params.choice);
  withTransaction(services.db, () => {
    const existing = services.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(params.id);
    if (existing !== undefined) {
      if (text(existing, "conversation_id") !== conversationId) {
        throw new MethodError("conflict", "that message id belongs to another conversation");
      }
      return;
    }
    const now = services.now().toISOString();
    insertMessage(services.db, {
      id: params.id,
      conversationId,
      kind: "assistant",
      authorBotId: caller.botId,
      turnId: caller.turnId,
      text: choiceText(card),
      data: { post: "reply", attachments: [], model: null, choice: card },
      createdAt: now,
      unread: !quietTeamTurn(services.db, caller.turnId),
    });
    appendEvent(services.db, { type: "message", ref: params.id, createdAt: now });
    writeTurnNotice(services.db, conversationId, params.id, now);
  });
  services.hub.flush();
  endTurnWithChoice(services, caller.turnId, params.id);
  return { message: params.id };
}

function keyedChoice(request: ChoiceRequest): Choice {
  return {
    question: request.question,
    options: request.options.map((option, index) => ({ ...option, key: CHOICE_KEYS[index] ?? "F" })),
  };
}

function triggerOf(services: Services, turnId: string): string | null {
  const turn = services.db.prepare("SELECT trigger FROM turns WHERE id = ?").get(turnId);
  return turn === undefined ? null : text(turn, "trigger");
}

function quietTeamTurn(db: Services["db"], turnId: string): boolean {
  const row = db
    .prepare(
      `SELECT json_extract(turns.team, '$.role') AS role, turns.team AS team, conversations.kind AS kind
       FROM turns JOIN conversations ON conversations.id = turns.conversation_id
       WHERE turns.id = ?`,
    )
    .get(turnId);
  if (row === undefined) return false;
  const role = textOrNull(row, "role");
  if (role === "work" || role === "read") return true;
  return textOrNull(row, "team") !== null && text(row, "kind") === "main";
}

function progressLine(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  id: string,
  body: string,
): Result<"conversation.post"> {
  const line = body.replace(/\s+/g, " ").trim();
  if (line.length === 0) return { message: null };
  const status = line.length <= 200 ? line : `${line.slice(0, 199)}…`;
  const now = services.now().toISOString();
  const wrote = withTransaction(services.db, () => {
    const existing = services.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(id);
    if (existing !== undefined) {
      if (text(existing, "conversation_id") !== caller.conversationId) {
        throw new MethodError("conflict", "that message id belongs to another conversation");
      }
      return false;
    }
    const turn = services.db
      .prepare("UPDATE turns SET status_text = ? WHERE id = ? AND status = 'running' RETURNING trigger, routine_id")
      .get(status, caller.turnId);
    if (turn === undefined) return false;
    const entry = JSON.stringify({ id, at: now, text: body });
    const hook = services.db
      .prepare(
        `UPDATE hook_runs SET progress = json_insert(coalesce(progress, '[]'), '$[#]', json(?))
         WHERE turn_id = ? AND status = 'running'`,
      )
      .run(entry, caller.turnId);
    if (Number(hook.changes) === 0) {
      services.db
        .prepare(
          `UPDATE routine_runs SET progress = json_insert(coalesce(progress, '[]'), '$[#]', json(?))
           WHERE id = (
             SELECT routine_runs.id FROM routine_runs JOIN turns ON turns.routine_id = routine_runs.routine_id
             WHERE turns.id = ? AND routine_runs.status = 'running'
             ORDER BY routine_runs.started_at, routine_runs.id LIMIT 1
           )`,
        )
        .run(entry, caller.turnId);
    }
    services.db
      .prepare("UPDATE turns SET progress = json_insert(coalesce(progress, '[]'), '$[#]', json(?)) WHERE id = ?")
      .run(entry, caller.turnId);
    if (Number(hook.changes) === 0 && turn["routine_id"] === null && (turn["trigger"] === "user" || turn["trigger"] === "retry")) {
      insertMessage(services.db, {
        id,
        conversationId: caller.conversationId,
        kind: "progress",
        authorBotId: caller.botId,
        turnId: caller.turnId,
        text: body,
        data: {},
        createdAt: now,
        unread: false,
      });
      appendEvent(services.db, { type: "message", ref: id, createdAt: now });
    }
    appendEvent(services.db, { type: "turn", ref: caller.turnId, createdAt: now });
    return true;
  });
  if (wrote) services.hub.flush();
  return { message: null };
}

function quiet(
  services: Services,
  caller: Extract<Caller, { kind: "bot" }>,
  id: string,
  conversationId: string,
): Result<"conversation.post"> {
  const existing = services.db.prepare("SELECT conversation_id FROM messages WHERE id = ?").get(id);
  if (existing !== undefined && text(existing, "conversation_id") !== conversationId) {
    throw new MethodError("conflict", "that message id belongs to another conversation");
  }
  const trigger = triggerOf(services, caller.turnId);
  if (trigger === "routine" || trigger === "wake" || trigger === "bot" || trigger === "worker") {
    hushRoutineTurn(services, caller.turnId);
    return { message: null };
  }
  if (existing === undefined) return { message: null };
  return { message: id };
}

function postPaths(params: Params<"conversation.post">): readonly (string | undefined)[] {
  if (params.files === undefined) return [params.file];
  if (params.file !== undefined) throw new MethodError("invalid_params", "give file or files, not both");
  return params.files;
}

async function storeFile(services: Services, botId: string, file: string | undefined): Promise<Attachment> {
  const source = await locatePostPath(services, botId, file);
  if (source.info.isDirectory()) return storeArtifactFolder(services, source.path);
  if (!source.info.isFile()) throw new MethodError("invalid_params", "the path is not a file");
  if (source.path === resolve(secretsFile(services.dataDir))) {
    throw new MethodError("forbidden", "refusing to copy the secrets file");
  }
  const name = mediaLabel(basename(source.path), "name");
  const limit = services.mediaLimitBytes ?? ATTACHMENT_MAX_BYTES;
  if (source.info.size > limit) throw new MethodError("invalid_params", overLimitText(limit));
  try {
    const stored = await storeStream({
      db: services.db,
      dataDir: services.dataDir,
      body: createReadStream(source.path),
      name,
      type: typeForName(name),
      now: services.now().toISOString(),
      limit,
    });
    return { media: stored.id, name: stored.name, type: stored.type, size: stored.size };
  } catch (error) {
    if (error instanceof MediaLimitError) throw new MethodError("invalid_params", error.message);
    throw error;
  }
}

async function storeArtifactFolder(services: Services, folderPath: string): Promise<Attachment> {
  const limit = services.mediaLimitBytes ?? ATTACHMENT_MAX_BYTES;
  const collected = await collectArtifactFolder({
    root: folderPath,
    limitBytes: limit,
    secretsPath: secretsFile(services.dataDir),
  });
  const files: { path: string; mediaId: string; mimeType: string; size: number }[] = [];
  for (const item of collected) {
    const name = mediaLabel(basename(item.absolute), "name");
    let stored;
    try {
      stored = await storeStream({
        db: services.db,
        dataDir: services.dataDir,
        body: createReadStream(item.absolute),
        name,
        type: typeForName(name),
        now: services.now().toISOString(),
        limit,
      });
    } catch (error) {
      if (error instanceof MediaLimitError) throw new MethodError("invalid_params", "the folder is over the size limit");
      throw error;
    }
    files.push({ path: item.path, mediaId: stored.id, mimeType: stored.type, size: stored.size });
  }
  const index = files.find((item) => item.path === "index.html");
  if (index === undefined) throw new MethodError("invalid_params", "the folder has no index.html");
  let size = 0;
  for (const item of files) size += item.size;
  return {
    media: index.mediaId,
    name: mediaLabel(basename(folderPath), "name"),
    type: "text/html",
    size,
    files,
  };
}

function attachmentMediaIds(file: Attachment): readonly string[] {
  const ids = new Set<string>([file.media]);
  for (const item of file.files ?? []) ids.add(item.mediaId);
  return [...ids];
}

async function locatePostPath(
  services: Services,
  botId: string,
  file: string | undefined,
): Promise<{ readonly path: string; readonly info: Stats }> {
  if (file === undefined || file.length === 0) throw new MethodError("invalid_params", "a file post needs a path");
  const folder = botFolder(services.dataDir, botId);
  const target = isAbsolute(file) ? file : resolve(folder, file);
  if (!contained(target, [folder])) throw new MethodError("forbidden", `the file is outside the bot folder: ${target}`);
  let info: Stats;
  try {
    info = await stat(target);
  } catch {
    throw new MethodError("not_found", `the file is not in the bot folder: ${target}`);
  }
  return { path: target, info };
}
