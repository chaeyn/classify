import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBot, listBots } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { IMAGE_LIMIT_BYTES } from "../tools/image-file.js";
import { readMedia, storeStepImages } from "./store.js";

afterEach(() => {
  removeTempDirs();
});

const NOW = "2026-01-02T03:04:05.000Z";

function fixture(): {
  readonly db: ReturnType<typeof openDatabase>;
  readonly dataDir: string;
  readonly conversationId: string;
} {
  const file = tempDatabaseFile();
  const db = openDatabase(file);
  migrate(db);
  createBot(db, { id: "bot-1", name: "Bot" }, NOW);
  const conversation = listBots(db).conversations[0];
  if (conversation === undefined) throw new Error("no conversation");
  return { db, dataDir: dirname(file), conversationId: conversation.id };
}

function base64(value: string | Buffer): string {
  return Buffer.from(value).toString("base64");
}

describe("storeStepImages", () => {
  it("stores images in order with the screen prefix and binds them to the conversation", async () => {
    const { db, dataDir, conversationId } = fixture();
    try {
      const images = await storeStepImages({
        db,
        dataDir,
        conversationId,
        kind: "screen",
        now: NOW,
        content: [
          { type: "text", text: "Captured the settings window." },
          { type: "image", mimeType: "image/png", data: base64("first-image") },
          { type: "image", mimeType: "image/jpeg", data: base64("second-image") },
        ],
      });
      expect(images.map((image) => [image.name, image.type, image.size])).toEqual([
        ["screenshot-1.png", "image/png", "first-image".length],
        ["screenshot-2.jpg", "image/jpeg", "second-image".length],
      ]);
      for (const image of images) {
        expect(readMedia(db, image.media)?.conversationId).toBe(conversationId);
      }
    } finally {
      db.close();
    }
  });

  it("uses the image prefix for non-screen steps", async () => {
    const { db, dataDir, conversationId } = fixture();
    try {
      const images = await storeStepImages({
        db,
        dataDir,
        conversationId,
        kind: "connector",
        now: NOW,
        content: [{ type: "image", mimeType: "image/png", data: base64("preview") }],
      });
      expect(images).toMatchObject([{ name: "image-1.png", type: "image/png", size: "preview".length }]);
    } finally {
      db.close();
    }
  });

  it("stores at most four images and skips invalid, oversized, and non-image blocks", async () => {
    const { db, dataDir, conversationId } = fixture();
    try {
      const oversized = base64(Buffer.alloc(IMAGE_LIMIT_BYTES + 1, 7));
      const content = [
        { type: "text", text: "no image" },
        { type: "image", mimeType: "text/plain", data: base64("not-an-image-type") },
        { type: "image", mimeType: "image/png", data: "clearly not base64!" },
        { type: "image", mimeType: "image/png", data: oversized },
        { type: "image", mimeType: "image/png", data: base64("one") },
        { type: "image", mimeType: "image/png", data: base64("two") },
        { type: "image", mimeType: "image/png", data: base64("three") },
        { type: "image", mimeType: "image/png", data: base64("four") },
        { type: "image", mimeType: "image/png", data: base64("five") },
      ];
      const images = await storeStepImages({ db, dataDir, conversationId, kind: "read", now: NOW, content });
      expect(images.map((image) => image.name)).toEqual(["image-1.png", "image-2.png", "image-3.png", "image-4.png"]);
      expect(images.map((image) => image.size)).toEqual([3, 3, 5, 4]);
    } finally {
      db.close();
    }
  });

  it("returns nothing when there is no content, no image, or no data directory", async () => {
    const { db, dataDir, conversationId } = fixture();
    try {
      expect(
        await storeStepImages({ db, dataDir, conversationId, kind: "shell", now: NOW, content: undefined }),
      ).toEqual([]);
      expect(
        await storeStepImages({
          db,
          dataDir,
          conversationId,
          kind: "shell",
          now: NOW,
          content: [{ type: "text", text: "only text" }],
        }),
      ).toEqual([]);
      expect(
        await storeStepImages({
          db,
          dataDir: undefined,
          conversationId,
          kind: "screen",
          now: NOW,
          content: [{ type: "image", mimeType: "image/png", data: base64("image") }],
        }),
      ).toEqual([]);
    } finally {
      db.close();
    }
  });
});
