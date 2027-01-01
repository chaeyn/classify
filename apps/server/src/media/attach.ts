import { readFile, stat } from "node:fs/promises";
import type { StoredMessage } from "../conversations/messages.js";
import { decorateModel } from "../models/catalog.js";
import type { ModelContent } from "../providers/types.js";
import { mediaPath } from "./store.js";

export const INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export function modelAcceptsImages(modelId: string): boolean {
  if (modelId.length === 0) return false;
  return decorateModel({ id: modelId, label: null, efforts: [], contextWindow: null }).images;
}

type Media = Pick<Extract<ModelContent, { role: "user" }>, "images" | "files">;
export type MessageMedia = ReadonlyMap<string, Media>;

export async function mediaByMessage(input: {
  rows: readonly StoredMessage[];
  model: string;
  dataDir: string | undefined;
}): Promise<MessageMedia> {
  const media = new Map<string, Media>();
  let images: boolean | undefined;
  for (const { message } of input.rows) {
    if (message.kind !== "user" || message.attachments.length === 0) continue;
    if (input.dataDir === undefined) throw new Error("media is not available");
    images ??= modelAcceptsImages(input.model);
    const blocks = await blocksFor(input.dataDir, message.attachments, images);
    media.set(message.id, {
      ...(blocks.images.length > 0 ? { images: blocks.images } : {}),
      ...(blocks.files.length > 0 ? { files: blocks.files } : {}),
    });
  }
  return media;
}

async function blocksFor(
  dataDir: string,
  attachments: readonly { readonly name: string; readonly type: string; readonly size: number; readonly media: string }[],
  images: boolean,
): Promise<{
  images: { mediaType: string; data: string; name: string; path: string }[];
  files: { name: string; type: string; size: number; path: string }[];
}> {
  const imageBlocks: { mediaType: string; data: string; name: string; path: string }[] = [];
  const fileBlocks: { name: string; type: string; size: number; path: string }[] = [];
  for (const attachment of attachments) {
    const path = mediaPath(dataDir, attachment.media);
    const info = await stat(path);
    if (!info.isFile() || info.size !== attachment.size) throw new Error("stored media has the wrong size");
    if (images && attachment.type.startsWith("image/") && attachment.size <= INLINE_IMAGE_MAX_BYTES) {
      imageBlocks.push({
        mediaType: attachment.type,
        data: (await readFile(path)).toString("base64"),
        name: attachment.name,
        path,
      });
    } else {
      fileBlocks.push({ name: attachment.name, type: attachment.type, size: attachment.size, path });
    }
  }
  return { images: imageBlocks, files: fileBlocks };
}
