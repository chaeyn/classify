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

export async function attachMedia(input: {
  contents: readonly ModelContent[];
  rows: readonly StoredMessage[];
  model: string;
  dataDir: string | undefined;
}): Promise<ModelContent[]> {
  const userRows = input.rows.filter((row) => row.message.kind === "user");
  const attached = userRows.some((row) => row.message.kind === "user" && row.message.attachments.length > 0);
  if (!attached) return [...input.contents];
  if (input.dataDir === undefined) throw new Error("media is not available");
  const dataDir = input.dataDir;
  const images = modelAcceptsImages(input.model);
  const next = input.contents.map((item) => item);
  const userSlots: number[] = [];
  for (let index = 0; index < next.length; index += 1) {
    if (next[index]?.role === "user") userSlots.push(index);
  }
  for (const [slotIndex, row] of pairsFromTheEnd(userSlots, userRows)) {
    if (row.message.kind !== "user" || row.message.attachments.length === 0) continue;
    const content = next[slotIndex];
    if (content === undefined || content.role !== "user") continue;
    const blocks = await blocksFor(dataDir, row.message.attachments, images);
    next[slotIndex] = {
      role: "user",
      text: content.text,
      ...(content.turnStart === true ? { turnStart: true as const } : {}),
      ...(blocks.images.length > 0 ? { images: blocks.images } : {}),
      ...(blocks.files.length > 0 ? { files: blocks.files } : {}),
    };
  }
  return next;
}

function pairsFromTheEnd<T, U>(slots: readonly T[], rows: readonly U[]): [T, U][] {
  const pairs: [T, U][] = [];
  let slotIndex = slots.length - 1;
  let rowIndex = rows.length - 1;
  while (slotIndex >= 0 && rowIndex >= 0) {
    const slot = slots[slotIndex];
    const row = rows[rowIndex];
    slotIndex -= 1;
    rowIndex -= 1;
    if (slot === undefined || row === undefined) continue;
    pairs.push([slot, row]);
  }
  return pairs;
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
