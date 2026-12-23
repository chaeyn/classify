import { createHash, randomBytes, sign } from "node:crypto";
import { crc32 } from "node:zlib";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_NAME_HEADER,
  MEDIA_QUERY_DEVICE,
  MEDIA_QUERY_EXPIRES,
  MEDIA_QUERY_SIGNATURE,
  MEDIA_SIGNATURE_HEADER,
  contentDispositionInline,
  encodeMediaName,
  fileNameFromContentDisposition,
  mediaSignedText,
  type MethodName,
  type ResponseFrame,
  type Result,
} from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME, FILE_MODE } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { cleanSealingEnv, removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { KEY_BYTES } from "../secrets/format.js";
import { CREDENTIAL_NAME } from "../secrets/names.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { FetchLike } from "../providers/index.js";
import { FakeSdk, success, type FakeQuery } from "../engines/claude-sdk-fake.test-util.js";
import { setSdkLoader } from "../engines/claude-sdk.js";
import { sendBotFile } from "./index.js";

const PASSPHRASE = "passphrase-media-9c2e-bb17";
const IMAGE = Buffer.from("synthetic-image-bytes");
const SAME = Buffer.from("same-bytes");

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

function sdkPosts(posts: { url: string; body: string }[]): void {
  const sdk = new FakeSdk();
  sdk.onQuery = (query) => {
    void (async () => {
      try {
        const sent = await firstInput(query);
        posts.push({ url: "sdk/messages", body: JSON.stringify({ messages: [{ role: "user", content: contentOf(sent) }] }) });
      } catch (error) {
        posts.push({ url: "sdk/error", body: error instanceof Error ? error.message : String(error) });
      } finally {
        query.push(success("Hello"));
      }
    })();
  };
  setSdkLoader(() => Promise.resolve(sdk));
}

async function firstInput(query: FakeQuery): Promise<string> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const sent = query.inputs[0];
    if (sent !== undefined) return sent;
    if (Date.now() > deadline) throw new Error("timed out waiting for the SDK prompt");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function contentOf(sent: string): unknown {
  try {
    return JSON.parse(sent) as unknown;
  } catch {
    return sent;
  }
}

afterEach(async () => {
  setSdkLoader(null);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("media on the server", () => {
  it("starts without an inherited systemd credential directory", async () => {
    const credentials = join(tempHome().home, "credentials");
    await mkdir(credentials, { recursive: true });
    await writeFile(join(credentials, CREDENTIAL_NAME), randomBytes(KEY_BYTES), { mode: 0o600 });
    vi.stubEnv("CREDENTIALS_DIRECTORY", credentials);
    try {
      const fixture = await serve();
      expect(fixture.daemon.secrets.source()).toBe("none");
      expect(fixture.daemon.secrets.locked()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stores the same bytes once and refuses an unsigned or oversized upload", async () => {
    expect(mediaSignedText({ method: "PUT", pathname: "/media", expires: 600, device: "dev" })).toBe(
      "maru-media-v1:PUT:/media:600:dev",
    );
    const fixture = await serve({ mediaLimitBytes: 32 });
    const device = await pairedDevice(fixture);
    const port = fixture.daemon.port;

    const unsigned = await fetch(mediaUrl(port), {
      method: "PUT",
      headers: { "content-type": "image/png", [MEDIA_NAME_HEADER]: "pixel.png" },
      body: SAME,
    });
    expect(unsigned.status).toBe(401);
    expect(await errorOf(unsigned)).toMatchObject({ code: "unauthorized" });

    const missing = "ab".repeat(32);
    const peek = await fetch(`${mediaUrl(port)}/${missing}`);
    expect(peek.status).toBe(401);
    expect(await errorOf(peek)).toMatchObject({ code: "unauthorized" });

    const bad = await signedPut(port, device.id, device.key, SAME, "pixel.png", "image/png", "bad-signature");
    expect(bad.status).toBe(401);

    const expires = expiresAt();
    const queryOnly = await fetch(
      `${mediaUrl(port)}?${MEDIA_QUERY_DEVICE}=${device.id}&${MEDIA_QUERY_EXPIRES}=${String(expires)}&${MEDIA_QUERY_SIGNATURE}=${mediaSignature(device.key, "PUT", "/media", expires, device.id)}`,
      { method: "PUT", headers: { "content-type": "image/png", [MEDIA_NAME_HEADER]: "pixel.png" }, body: SAME },
    );
    expect(queryOnly.status).toBe(401);

    const other = await pairedDevice(fixture, "Other");
    await callMethod(fixture.daemon.socketPath, "device.revoke", { id: other.id, key: "revoke-media" });
    const revoked = await signedPut(port, other.id, other.key, SAME, "pixel.png", "image/png", "bad-signature");
    expect(revoked.status).toBe(401);
    expect(await errorOf(revoked)).toMatchObject({ code: "revoked" });

    const oversized = await signedPut(port, device.id, device.key, Buffer.alloc(33, 0x61), "big.bin", "application/octet-stream");
    expect(oversized.status).toBe(413);
    expect(await errorOf(oversized)).toMatchObject({ code: "bad_frame", message: "the file is over the 32 bytes limit" });
    expect(await storedFiles(fixture.dataDir)).toEqual([]);
    expect(mediaCount(fixture.dataDir)).toBe(0);

    const created = await signedPut(port, device.id, device.key, SAME, "pixel.png", "image/png");
    expect(created.status).toBe(201);
    const first = (await created.json()) as { id: string; name: string; type: string; size: number };
    const id = createHash("sha256").update(SAME).digest("hex");
    expect(first).toEqual({ id, name: "pixel.png", type: "image/png", size: SAME.length });

    const again = await signedPut(port, device.id, device.key, SAME, "other.png", "text/plain");
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);

    const files = await storedFiles(fixture.dataDir);
    expect(files).toEqual([join(fixture.dataDir, "media", id.slice(0, 2), id)]);
    expect((await stat(files[0] ?? "")).mode & 0o777).toBe(FILE_MODE);
    expect(await readFile(files[0] ?? "")).toEqual(SAME);
    expect(await readdir(join(fixture.dataDir, "media", "tmp"))).toEqual([]);
    expect(mediaCount(fixture.dataDir)).toBe(1);

    const byHeader = await signedGet(port, device.id, device.key, id, false);
    expect(byHeader.status).toBe(200);
    expect(byHeader.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await byHeader.arrayBuffer())).toEqual(SAME);
    const byQuery = await signedGet(port, device.id, device.key, id, true);
    expect(byQuery.status).toBe(200);
    expect(Buffer.from(await byQuery.arrayBuffer())).toEqual(SAME);

    const unsignedGet = await fetch(`${mediaUrl(port)}/${id}`);
    expect(unsignedGet.status).toBe(401);
  });

  it("gives an image to a model that accepts images and a file to one that does not", async () => {
    const posts: { url: string; body: string }[] = [];
    sdkPosts(posts);
    const fixture = await serve({
      fetch: (input, init) => {
        const url = httpUrl(input);
        if ((init?.method ?? "GET") === "POST") posts.push({ url, body: bodyText(init?.body) });
        if (url.endsWith("/messages")) return Promise.resolve(sse(HELLO_SSE));
        if (url.endsWith("/responses")) return Promise.resolve(sse(RESPONSES_SSE));
        return Promise.resolve(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }));
      },
    });
    const env = { MARU_HOME: fixture.dataDir };
    expect((await run(["unlock"], { env, home: fixture.home, stdinText: PASSPHRASE })).exitCode).toBe(0);
    await callMethod(fixture.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "anthropic-work",
      label: "Work",
      provider: "anthropic",
      apiKey: "sk-test-media-anthropic",
    });
    await callMethod(fixture.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "openai-work",
      label: "Open",
      provider: "openai",
      apiKey: "sk-test-media-openai",
    });
    await callMethod(fixture.daemon.socketPath, "bot.create", {
      id: "image-bot",
      name: "Image bot",
      chain: [{ account: "anthropic-work", model: "claude-sonnet-4-5" }],
    });
    await callMethod(fixture.daemon.socketPath, "bot.create", {
      id: "file-bot",
      name: "File bot",
      chain: [{ account: "openai-work", model: "o1" }],
    });
    const listed = await callMethod(fixture.daemon.socketPath, "bot.list", {});
    const imageConversation = listed.conversations.find((item) => item.bot === "image-bot")?.id;
    const fileConversation = listed.conversations.find((item) => item.bot === "file-bot")?.id;
    if (imageConversation === undefined || fileConversation === undefined) throw new Error("no conversation");

    const device = await pairedDevice(fixture);
    const client = await connect(fixture);
    expect((await client.hello(device.id, device.key, null)).ok).toBe(true);

    const uploaded = await signedPut(fixture.daemon.port, device.id, device.key, IMAGE, "pixel.png", "image/png");
    expect(uploaded.status).toBe(201);
    const media = (await uploaded.json()) as { id: string; name: string; type: string; size: number };
    const attachment = { media: media.id, name: media.name, type: media.type, size: media.size };

    const mismatch = await client.call("conversation.send", {
      conversation: imageConversation,
      id: "msg-mismatch",
      text: "see this",
      attachments: [{ ...attachment, size: attachment.size + 1 }],
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe("invalid_params");

    const unknown = await client.call("conversation.send", {
      conversation: imageConversation,
      id: "msg-unknown",
      text: "see this",
      attachments: [{ ...attachment, media: "ab".repeat(32) }],
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe("not_found");

    const sent = okResult<"conversation.send">(
      await client.call("conversation.send", {
        conversation: imageConversation,
        id: "msg-image",
        text: "see this",
        attachments: [attachment],
      }),
    );
    expect(sent.message).toBe("msg-image");
    const imageBody = JSON.parse(await waitForPost(posts, "/messages")) as {
      messages?: { role?: string; content?: unknown }[];
    };
    const imageUser = imageBody.messages?.find((item) => item.role === "user");
    const imageBlocks = imageUser?.content as { type?: string; text?: string; source?: { media_type?: string; data?: string } }[];
    expect(Array.isArray(imageBlocks)).toBe(true);
    expect(imageBlocks.find((block) => block.type === "text")?.text).toBe("see this");
    expect(imageBlocks.find((block) => block.type === "image")?.source).toEqual({
      type: "base64",
      media_type: "image/png",
      data: IMAGE.toString("base64"),
    });

    okResult<"conversation.send">(
      await client.call("conversation.send", {
        conversation: fileConversation,
        id: "msg-file",
        text: "see this",
        attachments: [attachment],
      }),
    );
    const fileBody = JSON.parse(await waitForPost(posts, "/responses")) as {
      input?: { role?: string; content?: unknown }[];
    };
    const fileUser = fileBody.input?.find((item) => item.role === "user");
    const fileBlocks = fileUser?.content as { type?: string; text?: string }[];
    expect(fileBlocks.some((block) => block.type === "input_image")).toBe(false);
    expect(JSON.stringify(fileBody)).not.toContain('"type":"image"');
    const fileText = fileBlocks.find((block) => block.type === "input_text" && block.text?.includes('"file"'))?.text;
    const file = JSON.parse(fileText ?? "") as { file: { name: string; type: string; size: number; path: string } };
    expect(file.file).toMatchObject({ name: "pixel.png", type: "image/png", size: IMAGE.length });
    expect(readFileSync(file.file.path)).toEqual(IMAGE);

    const page = okResult<"conversation.read">(await client.call("conversation.read", { conversation: imageConversation }));
    const user = page.messages.find((item) => item.kind === "user");
    expect(user?.kind === "user" ? user.attachments : []).toEqual([attachment]);
  });

  it("keeps a message's media when an edit has none and uses the new media when it does", async () => {
    const posts: { url: string; body: string }[] = [];
    sdkPosts(posts);
    const fixture = await serve({
      fetch: (input, init) => {
        const url = httpUrl(input);
        if ((init?.method ?? "GET") === "POST") posts.push({ url, body: bodyText(init?.body) });
        if (url.endsWith("/messages")) return Promise.resolve(sse(HELLO_SSE));
        return Promise.resolve(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }));
      },
    });
    const env = { MARU_HOME: fixture.dataDir };
    expect((await run(["unlock"], { env, home: fixture.home, stdinText: PASSPHRASE })).exitCode).toBe(0);
    await callMethod(fixture.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "anthropic-work",
      label: "Work",
      provider: "anthropic",
      apiKey: "sk-test-edit-anthropic",
    });
    await callMethod(fixture.daemon.socketPath, "bot.create", {
      id: "image-bot",
      name: "Image bot",
      chain: [{ account: "anthropic-work", model: "claude-sonnet-4-5" }],
    });
    const listed = await callMethod(fixture.daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "image-bot")?.id;
    if (conversation === undefined) throw new Error("no conversation");

    const device = await pairedDevice(fixture);
    const client = await connect(fixture);
    expect((await client.hello(device.id, device.key, null)).ok).toBe(true);

    const firstUpload = await signedPut(fixture.daemon.port, device.id, device.key, IMAGE, "pixel.png", "image/png");
    expect(firstUpload.status).toBe(201);
    const first = (await firstUpload.json()) as { id: string; name: string; type: string; size: number };
    const firstAttachment = { media: first.id, name: first.name, type: first.type, size: first.size };

    const secondBytes = Buffer.from("synthetic-second-image-bytes");
    const secondUpload = await signedPut(fixture.daemon.port, device.id, device.key, secondBytes, "other.png", "image/png");
    expect(secondUpload.status).toBe(201);
    const second = (await secondUpload.json()) as { id: string; name: string; type: string; size: number };
    const secondAttachment = { media: second.id, name: second.name, type: second.type, size: second.size };

    const sent = okResult<"conversation.send">(
      await client.call("conversation.send", {
        conversation,
        id: "msg-image",
        text: "see this",
        attachments: [firstAttachment],
      }),
    );
    await waitForPostContaining(posts, "/messages", "see this");
    await waitForTurn(client, sent.turn);

    const textOnly = okResult<"conversation.edit">(
      await client.call("conversation.edit", { conversation, message: "msg-image", text: "see it again", key: "edit-text" }),
    );
    expect(textOnly.turn.length).toBeGreaterThan(0);
    const keptBody = await waitForPostContaining(posts, "/messages", "see it again");
    expect(keptBody).toContain(IMAGE.toString("base64"));
    await waitForTurn(client, textOnly.turn);
    const keptPage = okResult<"conversation.read">(await client.call("conversation.read", { conversation }));
    const keptUser = keptPage.messages.find((item) => item.id === "msg-image");
    expect(keptUser?.kind === "user" ? { text: keptUser.text, attachments: keptUser.attachments } : null).toEqual({
      text: "see it again",
      attachments: [firstAttachment],
    });

    const replaced = okResult<"conversation.edit">(
      await client.call("conversation.edit", {
        conversation,
        message: "msg-image",
        text: "see this instead",
        key: "edit-files",
        attachments: [secondAttachment],
      }),
    );
    expect(replaced.turn.length).toBeGreaterThan(0);
    const replacedBody = await waitForPostContaining(posts, "/messages", "see this instead");
    expect(replacedBody).toContain(secondBytes.toString("base64"));
    expect(replacedBody).not.toContain(IMAGE.toString("base64"));
    await waitForTurn(client, replaced.turn);
    const replacedPage = okResult<"conversation.read">(await client.call("conversation.read", { conversation }));
    const replacedUser = replacedPage.messages.find((item) => item.id === "msg-image");
    expect(replacedUser?.kind === "user" ? replacedUser.attachments : null).toEqual([secondAttachment]);
  });

  it("records a file a bot sends as one message with name, type, and size", async () => {
    const fixture = await serve();
    await callMethod(fixture.daemon.socketPath, "bot.create", { id: "file-bot", name: "File bot" });
    const listed = await callMethod(fixture.daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "file-bot")?.id;
    if (conversation === undefined) throw new Error("no conversation");
    const device = await pairedDevice(fixture);
    const client = await connect(fixture);
    expect((await client.hello(device.id, device.key, null)).ok).toBe(true);

    const db = openDatabase(join(fixture.dataDir, DATABASE_FILENAME));
    extra.push(db);
    const secrets = join(fixture.dataDir, "secrets.enc");
    await writeFile(secrets, Buffer.from("synthetic-sealed"));
    await expect(
      sendBotFile({
        db,
        dataDir: fixture.dataDir,
        conversationId: conversation,
        sourcePath: secrets,
        now: new Date().toISOString(),
      }),
    ).rejects.toThrow(/secrets/);

    const source = join(fixture.home, "note.txt");
    const bytes = Buffer.from("synthetic-file-bytes");
    await writeFile(source, bytes);
    let flushed = 0;
    const sent = await sendBotFile({
      db,
      dataDir: fixture.dataDir,
      conversationId: conversation,
      sourcePath: source,
      now: new Date().toISOString(),
      hub: {
        flush() {
          flushed += 1;
        },
      },
    });
    expect(flushed).toBe(1);
    expect(sent).toMatchObject({ name: "note.txt", type: "text/plain", size: bytes.length });

    const page = okResult<"conversation.read">(await client.call("conversation.read", { conversation }));
    expect(page.turns).toEqual([]);
    expect(page.messages).toHaveLength(1);
    const message = page.messages[0];
    expect(message?.kind === "assistant" ? message : undefined).toMatchObject({
      kind: "assistant",
      post: "file",
      text: "",
      attachments: [{ media: sent.media, name: "note.txt", type: "text/plain", size: bytes.length }],
    });
  });

  it("stores a percent-encoded UTF-8 name, a plain ASCII name, and a name that is not valid percent-encoding", async () => {
    const korean = "사진.png";
    expect(encodeMediaName(korean)).toBe("%EC%82%AC%EC%A7%84.png");
    const fixture = await serve();
    await callMethod(fixture.daemon.socketPath, "bot.create", { id: "name-bot", name: "Name bot" });
    const listed = await callMethod(fixture.daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "name-bot")?.id;
    if (conversation === undefined) throw new Error("no conversation");
    const device = await pairedDevice(fixture);
    const client = await connect(fixture);
    expect((await client.hello(device.id, device.key, null)).ok).toBe(true);

    const uploaded = await signedPut(
      fixture.daemon.port,
      device.id,
      device.key,
      IMAGE,
      encodeMediaName(korean),
      "image/png",
    );
    expect(uploaded.status).toBe(201);
    const media = (await uploaded.json()) as { id: string; name: string; type: string; size: number };
    expect(media.name).toBe(korean);
    const attachment = { media: media.id, name: media.name, type: media.type, size: media.size };

    const sent = okResult<"conversation.send">(
      await client.call("conversation.send", {
        conversation,
        id: "msg-korean",
        text: "see this",
        attachments: [attachment],
      }),
    );
    expect(sent.message).toBe("msg-korean");
    const page = okResult<"conversation.read">(await client.call("conversation.read", { conversation }));
    const user = page.messages.find((item) => item.kind === "user");
    expect(user?.kind === "user" ? user.attachments : []).toEqual([{ ...attachment, name: korean }]);

    const ascii = await signedPut(fixture.daemon.port, device.id, device.key, SAME, "plain.png", "image/png");
    expect(ascii.status).toBe(201);
    expect(await ascii.json()).toMatchObject({ name: "plain.png" });

    const malformed = await signedPut(
      fixture.daemon.port,
      device.id,
      device.key,
      Buffer.from("synthetic-malformed-name-bytes"),
      "100%.png",
      "image/png",
    );
    expect(malformed.status).toBe(201);
    expect(await malformed.json()).toMatchObject({ name: "100%.png" });
  });

  it("stores an NFD Korean name as NFC and downloads that name", async () => {
    const composed = "계획.png";
    const decomposed = composed.normalize("NFD");
    expect(decomposed).not.toBe(composed);
    const fixture = await serve();
    const device = await pairedDevice(fixture);
    const body = Buffer.from("synthetic-nfd-name-bytes");
    const uploaded = await signedPut(
      fixture.daemon.port,
      device.id,
      device.key,
      body,
      encodeMediaName(decomposed),
      "image/png",
    );
    expect(uploaded.status).toBe(201);
    const media = (await uploaded.json()) as { id: string; name: string };
    expect(media.name).toBe(composed);
    const got = await signedGet(fixture.daemon.port, device.id, device.key, media.id, false);
    expect(got.status).toBe(200);
    const header = got.headers.get("content-disposition") ?? "";
    expect(headerIsAscii(header)).toBe(true);
    expect(fileNameFromContentDisposition(header)).toBe(composed);
  });

  it("downloads a file whose name has Korean, spaces, or an emoji", async () => {
    const fixture = await serve();
    const device = await pairedDevice(fixture);
    const names = ["노트-검색어-각도.md", "my file.md", "note 📄.md", "発表ノート.md"];
    for (const [index, name] of names.entries()) {
      const body = Buffer.from(`body-${String(index)}`);
      const uploaded = await signedPut(
        fixture.daemon.port,
        device.id,
        device.key,
        body,
        encodeMediaName(name),
        "text/markdown",
      );
      expect(uploaded.status).toBe(201);
      const media = (await uploaded.json()) as { id: string; name: string };
      expect(media.name).toBe(name);
      const got = await signedGet(fixture.daemon.port, device.id, device.key, media.id, false);
      expect(got.status).toBe(200);
      expect(Buffer.from(await got.arrayBuffer())).toEqual(body);
      const header = got.headers.get("content-disposition") ?? "";
      expect(header).toBe(contentDispositionInline(name));
      expect(headerIsAscii(header)).toBe(true);
      expect(fileNameFromContentDisposition(header)).toBe(name);
    }
  });

  it("round-trips a notes pptx whose name has Korean, Japanese, an emoji, and spaces", async () => {
    const name = "발표 ノート 📄.pptx";
    const pptx = storedZip([
      { path: "[Content_Types].xml", bytes: Buffer.from("<Types/>") },
      { path: "ppt/presentation.xml", bytes: Buffer.from("<p:presentation/>") },
      { path: "ppt/notesSlides/notesSlide1.xml", bytes: Buffer.from("<p:notes>speaker note</p:notes>") },
    ]);
    const fixture = await serve();
    const device = await pairedDevice(fixture);
    const uploaded = await signedPut(
      fixture.daemon.port,
      device.id,
      device.key,
      pptx,
      encodeMediaName(name),
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );
    expect(uploaded.status).toBe(201);
    const media = (await uploaded.json()) as { id: string; name: string };
    expect(media.name).toBe(name);
    expect(media.id).toBe(createHash("sha256").update(pptx).digest("hex"));
    const got = await signedGet(fixture.daemon.port, device.id, device.key, media.id, false);
    expect(got.status).toBe(200);
    const bytes = Buffer.from(await got.arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(createHash("sha256").update(pptx).digest("hex"));
    const header = got.headers.get("content-disposition") ?? "";
    expect(headerIsAscii(header)).toBe(true);
    expect(fileNameFromContentDisposition(header)).toBe(name);
    expect(zipEntryNames(bytes)).toEqual(zipEntryNames(pptx));
    expect(zipEntryNames(bytes).filter((entry) => entry.startsWith("ppt/notesSlides/"))).toEqual([
      "ppt/notesSlides/notesSlide1.xml",
    ]);
  });
});

const HELLO_SSE = [
  "event: message_start",
  'data: {"type":"message_start","message":{"usage":{"input_tokens":1,"output_tokens":1}}}',
  "",
  "event: content_block_delta",
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}',
  "",
  "event: message_delta",
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}',
  "",
  "event: message_stop",
  'data: {"type":"message_stop"}',
  "",
  "",
].join("\n");

const RESPONSES_SSE = [
  "event: response.output_text.delta",
  'data: {"type":"response.output_text.delta","delta":"ok"}',
  "",
  "event: response.completed",
  'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":1,"output_tokens":1}}}',
  "",
  "",
].join("\n");

interface Fixture {
  readonly daemon: RunningDaemon;
  readonly dataDir: string;
  readonly home: string;
}

async function serve(options: { mediaLimitBytes?: number; fetch?: FetchLike } = {}): Promise<Fixture> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    env: cleanSealingEnv(),
    stderr: () => undefined,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.mediaLimitBytes === undefined ? {} : { mediaLimitBytes: options.mediaLimitBytes }),
  });
  running.push(daemon);
  return { daemon, dataDir, home };
}

async function pairedDevice(fixture: Fixture, name = "Test laptop"): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: fixture.dataDir }, home: fixture.home });
  expect(listed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(fixture.daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function connect(fixture: Fixture): Promise<TestClient> {
  const client = await TestClient.connect(fixture.daemon.port);
  clients.push(client);
  return client;
}

function okResult<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function mediaUrl(port: number): string {
  return `http://127.0.0.1:${String(port)}/media`;
}

function expiresAt(seconds = 60): number {
  return Math.floor(Date.now() / 1000) + seconds;
}

function mediaSignature(key: TestKey, method: "GET" | "PUT", pathname: string, expires: number, device: string): string {
  return sign(null, Buffer.from(mediaSignedText({ method, pathname, expires, device }), "utf8"), key.privateKey).toString("base64url");
}

function headerIsAscii(header: string): boolean {
  for (let index = 0; index < header.length; index += 1) {
    if (header.charCodeAt(index) > 0x7e) return false;
  }
  return true;
}

async function signedPut(
  port: number,
  device: string,
  key: TestKey,
  body: Buffer,
  name: string,
  type: string,
  signature?: string,
): Promise<Response> {
  const expires = expiresAt();
  return fetch(mediaUrl(port), {
    method: "PUT",
    headers: {
      "content-type": type,
      [MEDIA_NAME_HEADER]: name,
      [MEDIA_DEVICE_HEADER]: device,
      [MEDIA_EXPIRES_HEADER]: String(expires),
      [MEDIA_SIGNATURE_HEADER]: signature ?? mediaSignature(key, "PUT", "/media", expires, device),
    },
    body,
  });
}

async function signedGet(port: number, device: string, key: TestKey, id: string, query: boolean): Promise<Response> {
  const pathname = `/media/${id}`;
  const expires = expiresAt();
  const signature = mediaSignature(key, "GET", pathname, expires, device);
  if (!query) {
    return fetch(`${mediaUrl(port)}/${id}`, {
      headers: {
        [MEDIA_DEVICE_HEADER]: device,
        [MEDIA_EXPIRES_HEADER]: String(expires),
        [MEDIA_SIGNATURE_HEADER]: signature,
      },
    });
  }
  const url = new URL(`${mediaUrl(port)}/${id}`);
  url.searchParams.set(MEDIA_QUERY_DEVICE, device);
  url.searchParams.set(MEDIA_QUERY_EXPIRES, String(expires));
  url.searchParams.set(MEDIA_QUERY_SIGNATURE, signature);
  return fetch(url);
}

async function errorOf(response: Response): Promise<{ code: string; message: string }> {
  const body = (await response.json()) as { error?: { code?: string; message?: string } };
  return { code: body.error?.code ?? "", message: body.error?.message ?? "" };
}

async function storedFiles(dataDir: string): Promise<string[]> {
  const root = join(dataDir, "media");
  let shards;
  try {
    shards = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return [];
  }
  const files: string[] = [];
  for (const shard of shards) {
    if (!shard.isDirectory() || shard.name === "tmp") continue;
    const names = await readdir(join(root, shard.name));
    for (const name of names) files.push(join(root, shard.name, name));
  }
  return files;
}

function mediaCount(dataDir: string): number {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  const row = db.prepare("SELECT COUNT(*) AS n FROM media").get();
  if (row === undefined || typeof row !== "object" || !("n" in row) || typeof row.n !== "number") throw new Error("no count");
  return row.n;
}

function httpUrl(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function bodyText(body: unknown): string {
  return typeof body === "string" ? body : "";
}

function sse(text: string): Response {
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function waitForPost(posts: { url: string; body: string }[], suffix: string): Promise<string> {
  const found = await waitFor(() => posts.find((post) => post.url.endsWith(suffix)));
  return found.body;
}

async function waitForPostContaining(posts: { url: string; body: string }[], suffix: string, text: string): Promise<string> {
  const found = await waitFor(() => posts.find((post) => post.url.endsWith(suffix) && post.body.includes(text)));
  return found.body;
}

async function waitForTurn(client: TestClient, turn: string): Promise<void> {
  await client.waitFor((event) => event.event === "turn" && event.data.id === turn && event.data.state === "done");
}

async function waitFor<T>(find: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error("timed out waiting for a request");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
}

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const ZIP_UTF8 = 0x0800;
const ZIP_VERSION = 20;
const ZIP_DATE = 0x0021;

function storedZip(files: readonly { path: string; bytes: Buffer }[]): Buffer {
  const entries = files.map((file) => ({
    name: Buffer.from(file.path),
    bytes: file.bytes,
    crc: crc32(file.bytes) >>> 0,
  }));
  let localSize = 0;
  let centralSize = 0;
  for (const entry of entries) {
    localSize += 30 + entry.name.byteLength + entry.bytes.byteLength;
    centralSize += 46 + entry.name.byteLength;
  }
  const out = Buffer.alloc(localSize + centralSize + 22);
  let offset = 0;
  const locals: number[] = [];
  for (const entry of entries) {
    locals.push(offset);
    out.writeUInt32LE(ZIP_LOCAL, offset);
    out.writeUInt16LE(ZIP_VERSION, offset + 4);
    out.writeUInt16LE(ZIP_UTF8, offset + 6);
    out.writeUInt16LE(0, offset + 8);
    out.writeUInt16LE(0, offset + 10);
    out.writeUInt16LE(ZIP_DATE, offset + 12);
    out.writeUInt32LE(entry.crc, offset + 14);
    out.writeUInt32LE(entry.bytes.byteLength, offset + 18);
    out.writeUInt32LE(entry.bytes.byteLength, offset + 22);
    out.writeUInt16LE(entry.name.byteLength, offset + 26);
    out.writeUInt16LE(0, offset + 28);
    entry.name.copy(out, offset + 30);
    entry.bytes.copy(out, offset + 30 + entry.name.byteLength);
    offset += 30 + entry.name.byteLength + entry.bytes.byteLength;
  }
  const centralStart = offset;
  for (const [index, entry] of entries.entries()) {
    out.writeUInt32LE(ZIP_CENTRAL, offset);
    out.writeUInt16LE(ZIP_VERSION, offset + 4);
    out.writeUInt16LE(ZIP_VERSION, offset + 6);
    out.writeUInt16LE(ZIP_UTF8, offset + 8);
    out.writeUInt16LE(0, offset + 10);
    out.writeUInt16LE(0, offset + 12);
    out.writeUInt16LE(ZIP_DATE, offset + 14);
    out.writeUInt32LE(entry.crc, offset + 16);
    out.writeUInt32LE(entry.bytes.byteLength, offset + 20);
    out.writeUInt32LE(entry.bytes.byteLength, offset + 24);
    out.writeUInt16LE(entry.name.byteLength, offset + 28);
    out.writeUInt16LE(0, offset + 30);
    out.writeUInt16LE(0, offset + 32);
    out.writeUInt16LE(0, offset + 34);
    out.writeUInt16LE(0, offset + 36);
    out.writeUInt32LE(0, offset + 38);
    out.writeUInt32LE(locals[index] ?? 0, offset + 42);
    entry.name.copy(out, offset + 46);
    offset += 46 + entry.name.byteLength;
  }
  const centralBytes = offset - centralStart;
  out.writeUInt32LE(ZIP_EOCD, offset);
  out.writeUInt16LE(0, offset + 4);
  out.writeUInt16LE(0, offset + 6);
  out.writeUInt16LE(entries.length, offset + 8);
  out.writeUInt16LE(entries.length, offset + 10);
  out.writeUInt32LE(centralBytes, offset + 12);
  out.writeUInt32LE(centralStart, offset + 16);
  out.writeUInt16LE(0, offset + 20);
  return out;
}

function zipEntryNames(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const scanFrom = Math.max(0, bytes.byteLength - 22 - 0xffff);
  for (let index = bytes.byteLength - 22; index >= scanFrom; index -= 1) {
    if (view.getUint32(index, true) === ZIP_EOCD) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const names: string[] = [];
  const decoder = new TextDecoder();
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== ZIP_CENTRAL) {
      throw new Error("bad zip central directory");
    }
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const start = offset + 46;
    names.push(decoder.decode(bytes.subarray(start, start + nameLength)));
    offset = start + nameLength + extraLength + commentLength;
  }
  return names;
}
