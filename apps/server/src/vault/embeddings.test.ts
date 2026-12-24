import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { embeddingsLines, SEMANTIC_DOWN } from "../cli/vault.js";
import { migrate, openDatabase } from "../db/database.js";
import type { FetchLike } from "../providers/types.js";
import { CHUNK_CHARS, chunkNote, Embedder, isLocalUrl, writeEmbeddings } from "./embeddings.js";
import { VaultHost } from "./host.js";
import { callVaultTool } from "./tools.js";
import { BATCH_CHUNKS } from "./vectors.js";
import { Vault } from "./vault.js";

const SENSES: readonly (readonly string[])[] = [
  ["car", "automobile", "vehicle", "engine"],
  ["garden", "flower", "marigold", "tulip"],
  ["budget", "money", "finance", "spending"],
];

interface FakeServer {
  readonly url: string;
  readonly inputs: string[];
  readonly requests: number[];
  stop(): Promise<void>;
}

function vectorOf(text: string): number[] {
  const words = text.toLowerCase().split(/[^a-z]+/u);
  return [...SENSES.map((sense) => words.filter((word) => sense.includes(word)).length), 0.01];
}

async function fakeEmbeddings(): Promise<FakeServer> {
  const inputs: string[] = [];
  const requests: number[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    request.on("end", () => {
      if (request.method !== "POST" || request.url !== "/v1/embeddings") {
        response.writeHead(404).end();
        return;
      }
      const { input } = JSON.parse(body) as { input: string[] };
      inputs.push(...input);
      requests.push(input.length);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: input.map((text, index) => ({ object: "embedding", index, embedding: vectorOf(text) })) }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    inputs,
    requests,
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function database(): DatabaseSync {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

function folderWith(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "classify-embeddings-")));
  cleanups.push(() => {
    rmSync(root, { recursive: true, force: true });
  });
  write(root, files);
  return root;
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function open(root: string, db: DatabaseSync, fetch: FetchLike = globalThis.fetch): Promise<Vault> {
  const vault = await Vault.open({ root, db, git: null, embedder: new Embedder(fetch) });
  cleanups.push(() => vault.close());
  return vault;
}

async function running(): Promise<FakeServer> {
  const server = await fakeEmbeddings();
  cleanups.push(() => server.stop());
  return server;
}

async function searched(vault: Vault, query: string, bot: string | null = null): Promise<string[]> {
  const result = (await callVaultTool(vault, "search_documents", { query }, { author: "Test Person", bot, canWrite: true, now: () => new Date("2026-12-12T00:00:00Z"), refusal: () => null })) as {
    documents: { path: string }[];
  };
  return result.documents.map((document) => document.path);
}

function routedTo(target: string): FetchLike {
  return (input, init) => {
    if (typeof input !== "string") throw new Error("the test fetch takes a string URL");
    return globalThis.fetch(input.replace("http://embed.example.com", target), init);
  };
}

const NOTES = {
  "Automobile.md": "# Automobile upkeep\n\nChange the oil of the automobile every spring.",
  "Garden.md": "# Garden\n\nPlant marigold and tulip bulbs in the garden.",
  "Budget.md": "# Budget\n\nMoney for the year and the spending plan.",
};

describe("embeddings server rules", () => {
  it("treats loopback, private ranges, and tailnet addresses as local", () => {
    for (const url of ["http://localhost:11434", "http://127.0.0.1:8080", "http://[::1]:8080", "http://10.1.2.3", "http://172.16.0.1", "http://172.31.255.255", "http://192.168.1.20", "http://100.64.0.1", "http://100.127.1.1"]) {
      expect(isLocalUrl(url), url).toBe(true);
    }
    for (const url of ["https://api.example.com", "http://172.32.0.1", "http://100.128.0.1", "http://8.8.8.8", "http://192.169.0.1", "http://127.0.0.1.example.com", "not a url"]) {
      expect(isLocalUrl(url), url).toBe(false);
    }
  });

  it("splits a note at headings into chunks of at most 1 500 characters", () => {
    const long = Array.from({ length: 400 }, () => "word").join(" ");
    const chunks = chunkNote({ title: "Plan", body: `intro line\n# One\nfirst part\n## Two\n${long}` });
    expect(chunks[0]).toBe("Plan\nintro line");
    expect(chunks[1]).toBe("# One\nfirst part");
    expect(chunks[2]?.startsWith("## Two")).toBe(true);
    expect(chunks.length).toBe(4);
    expect(chunks.every((chunk) => chunk.length <= CHUNK_CHARS)).toBe(true);
  });
});

describe("semantic search", () => {
  it("finds a synonym note that keyword search misses", async () => {
    const server = await running();
    const db = database();
    const vault = await open(folderWith(NOTES), db);
    expect(await searched(vault, "car")).toEqual([]);
    writeEmbeddings(db, server.url, "test-embed");
    expect(await vault.vectors?.refresh(vault)).toBe(3);
    expect((await searched(vault, "car"))[0]).toBe("Automobile.md");
    expect((await searched(vault, "garden flower"))[0]).toBe("Garden.md");
  });

  it("answers with keyword results and reports the server when it stops", async () => {
    const server = await running();
    const db = database();
    const root = folderWith(NOTES);
    const host = new VaultHost({ db, dataDir: root, env: { MARU_VAULT: root }, git: () => Promise.resolve({ ok: false, stdout: "", stderr: "" }), watch: false });
    cleanups.push(() => host.close());
    const status = await host.embeddings(server.url, null);
    expect(status.embeddings).toEqual({ url: server.url, local: true, answering: true });
    await host.refreshVectors();
    const vault = await host.current();
    expect((await searched(vault, "car"))[0]).toBe("Automobile.md");
    await server.stop();
    const started = Date.now();
    expect(await searched(vault, "garden")).toEqual(["Garden.md"]);
    expect(await searched(vault, "car")).toEqual([]);
    expect(Date.now() - started).toBeLessThan(4000);
    const down = await host.status();
    expect(down.embeddings?.answering).toBe(false);
    expect(embeddingsLines(down.embeddings)).toContain(SEMANTIC_DOWN);
    const off = await host.embeddings(null, null);
    expect(off.embeddings).toBeUndefined();
    expect(embeddingsLines(off.embeddings)).toBe("");
  });

  it("never sends private folders or local-only sources to an external server", async () => {
    const server = await running();
    const db = database();
    const root = folderWith({
      ...NOTES,
      ".maru/vault.json": JSON.stringify({ private: { School: "Tutor" }, localOnlySources: ["gmail/school"] }),
      "Maru/Tutor/.maru-bot": "bot-tutor",
      "School/Grades.md": "# Grades\n\nsecret-grade automobile",
      "Mail.md": "---\nsource: gmail/school/42\n---\nsecret-mail automobile",
    });
    const vault = await open(root, db, routedTo(server.url));
    writeEmbeddings(db, "http://embed.example.com", null);
    await vault.vectors?.refresh(vault);
    expect(server.inputs.length).toBeGreaterThan(0);
    expect(server.inputs.join("\n")).not.toMatch(/secret-/u);
    expect(await searched(vault, "car", "bot-tutor")).not.toContain("School/Grades.md");

    writeEmbeddings(db, server.url, null);
    await vault.vectors?.refresh(vault);
    expect(server.inputs.join("\n")).toMatch(/secret-grade/u);
    expect(server.inputs.join("\n")).toMatch(/secret-mail/u);
    expect(await searched(vault, "car", "bot-tutor")).toContain("School/Grades.md");
    expect(await searched(vault, "car", "bot-other")).not.toContain("School/Grades.md");

    server.inputs.length = 0;
    writeEmbeddings(db, "http://embed.example.com", null);
    await vault.vectors?.refresh(vault);
    expect(server.inputs.join("\n")).not.toMatch(/secret-/u);
    expect(db.prepare("SELECT count(*) AS n FROM vault_vectors WHERE path IN ('School/Grades.md', 'Mail.md')").get()).toEqual({ n: 0 });
  });

  it("embeds only changed notes, at most 64 chunks per request", async () => {
    const server = await running();
    const db = database();
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`Note ${String(index)}.md`, `plain text ${String(index)}`]));
    const root = folderWith({ ...many, ...NOTES });
    const vault = await open(root, db);
    writeEmbeddings(db, server.url, null);
    expect(await vault.vectors?.refresh(vault)).toBe(73);
    expect(server.requests).toEqual([BATCH_CHUNKS, 73 - BATCH_CHUNKS]);
    expect(await vault.vectors?.refresh(vault)).toBe(0);
    write(root, { "Garden.md": "# Garden\n\nThe engine shed by the garden." });
    await vault.rescan();
    server.inputs.length = 0;
    expect(await vault.vectors?.refresh(vault)).toBe(1);
    expect(server.inputs).toEqual(["Garden\n# Garden\n\nThe engine shed by the garden."]);
  });
});
