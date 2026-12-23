import { randomUUID } from "node:crypto";
import type * as Y from "yjs";
import { loadYjs } from "../lazy/yjs.js";
import { decodeBase64Url, encodeBase64Url } from "../documents/bytes.js";
import { replaceJsonArray } from "../documents/derive-props.js";
import { aliasesOf, resolveWikiLinks } from "../documents/links.js";
import { DOCUMENT_WRITE_AUTHOR } from "../documents/revisions.js";
import { applyTextDiff } from "@chaeyn/classify-protocol";
import { callMethod } from "./client.js";

export async function writeBody(
  socketPath: string,
  args: { readonly id: string; readonly body: string },
  env: NodeJS.ProcessEnv | undefined,
): Promise<string> {
  const Y = await loadYjs();
  const listed = await callMethod(
    socketPath,
    "document.list",
    {},
    undefined,
    env,
  );
  const body = resolveWikiLinks(
    args.body,
    listed.documents.map((document) => ({
      id: document.id,
      title: document.title,
      aliases: aliasesOf(document.props),
    })),
  );
  const doc = await pullDoc(socketPath, args.id, env);
  const text = doc.getText("body");
  if (text.toJSON() !== body) {
    const before = Y.encodeStateVector(doc);
    applyTextDiff(text, body);
    const update = Y.encodeStateAsUpdate(doc, before);
    if (update.byteLength > 0) {
      await callMethod(
        socketPath,
        "document.push",
        {
          id: args.id,
          update: encodeBase64Url(update),
          key: randomUUID(),
          author: DOCUMENT_WRITE_AUTHOR,
        },
        undefined,
        env,
      );
    }
  }
  return `wrote ${args.id}\n`;
}

export async function readBody(
  socketPath: string,
  id: string,
  env: NodeJS.ProcessEnv | undefined,
): Promise<string> {
  const doc = await pullDoc(socketPath, id, env);
  return doc.getText("body").toJSON();
}

export async function pushViews(
  socketPath: string,
  id: string,
  views: readonly unknown[],
  env: NodeJS.ProcessEnv | undefined,
): Promise<void> {
  const Y = await loadYjs();
  const doc = await pullDoc(socketPath, id, env);
  const before = Y.encodeStateVector(doc);
  replaceJsonArray(doc.getArray("views"), views);
  const update = Y.encodeStateAsUpdate(doc, before);
  if (update.byteLength === 0) return;
  await callMethod(
    socketPath,
    "document.push",
    { id, update: encodeBase64Url(update), key: randomUUID() },
    undefined,
    env,
  );
}

async function pullDoc(
  socketPath: string,
  id: string,
  env: NodeJS.ProcessEnv | undefined,
): Promise<Y.Doc> {
  const Y = await loadYjs();
  const doc = new Y.Doc({ gc: true });
  const synced = await callMethod(
    socketPath,
    "document.sync",
    {
      documents: [
        { id, stateVector: encodeBase64Url(Y.encodeStateVector(doc)) },
      ],
    },
    undefined,
    env,
  );
  const entry = synced.documents[0];
  if (entry === undefined || entry.id !== id)
    throw new Error("document sync returned nothing");
  Y.applyUpdate(doc, decodeBase64Url(entry.update));
  return doc;
}
