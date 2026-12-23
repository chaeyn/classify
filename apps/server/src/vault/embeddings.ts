import type { DatabaseSync } from "node:sqlite";
import { isPlainObject } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import type { Note } from "./note.js";

const EMBEDDINGS_SETTING = "vault.embeddings";
export const CHUNK_CHARS = 1500;
export const QUERY_TIMEOUT_MS = 1500;
const ANSWER_FRESH_MS = 60_000;

export interface EmbeddingsServer {
  readonly url: string;
  readonly model: string | null;
  readonly local: boolean;
}

export function readEmbeddings(db: DatabaseSync): EmbeddingsServer | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(EMBEDDINGS_SETTING) as { value?: unknown } | undefined;
  if (typeof row?.value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || typeof parsed["url"] !== "string") return null;
  const model = typeof parsed["model"] === "string" ? parsed["model"] : null;
  return { url: parsed["url"], model, local: isLocalUrl(parsed["url"]) };
}

export function writeEmbeddings(db: DatabaseSync, url: string | null, model: string | null): void {
  if (url === null) {
    db.prepare("DELETE FROM settings WHERE key = ?").run(EMBEDDINGS_SETTING);
    return;
  }
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    EMBEDDINGS_SETTING,
    JSON.stringify(model === null ? { url } : { url, model }),
  );
}

export function isLocalUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.startsWith("[") && host.endsWith("]")) return isLocalV6(host.slice(1, -1));
  const octets = ipv4(host);
  return octets !== null && isLocalV4(octets);
}

function ipv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/u.test(part))) return null;
  const octets = parts.map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

function isLocalV4([a = -1, b = -1]: readonly number[]): boolean {
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function isLocalV6(host: string): boolean {
  if (host === "::1") return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(host);
  if (mapped === null) return false;
  const high = Number.parseInt(mapped[1] ?? "", 16);
  const low = Number.parseInt(mapped[2] ?? "", 16);
  return isLocalV4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
}

export function chunkNote(note: Pick<Note, "title" | "body">): string[] {
  const sections: string[][] = [[note.title]];
  let written = false;
  for (const line of note.body.split("\n")) {
    if (/^#{1,6}\s/u.test(line) && written) {
      sections.push([]);
      written = false;
    }
    sections.at(-1)?.push(line);
    if (line.trim().length > 0 && !/^#{1,6}\s/u.test(line)) written = true;
  }
  return sections.flatMap((section) => split(section.join("\n").trim())).filter((chunk) => chunk.length > 0);
}

function split(section: string): string[] {
  const chunks: string[] = [];
  let rest = section;
  while (rest.length > CHUNK_CHARS) {
    const window = rest.slice(0, CHUNK_CHARS);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const at = cut > CHUNK_CHARS / 2 ? cut : CHUNK_CHARS;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  chunks.push(rest);
  return chunks;
}

export class Embedder {
  private readonly fetch: FetchLike;
  private readonly now: () => number;
  private readonly answers = new Map<string, { readonly ok: boolean; readonly at: number }>();

  constructor(fetch: FetchLike, now: () => number = Date.now) {
    this.fetch = fetch;
    this.now = now;
  }

  async embed(server: EmbeddingsServer, inputs: readonly string[], timeoutMs: number): Promise<Float32Array[]> {
    try {
      const vectors = await this.request(server, inputs, timeoutMs);
      this.answers.set(server.url, { ok: true, at: this.now() });
      return vectors;
    } catch (error) {
      this.answers.set(server.url, { ok: false, at: this.now() });
      throw error;
    }
  }

  async answering(server: EmbeddingsServer): Promise<boolean> {
    const last = this.answers.get(server.url);
    if (last !== undefined && this.now() - last.at < ANSWER_FRESH_MS) return last.ok;
    return this.embed(server, ["ping"], QUERY_TIMEOUT_MS).then(
      () => true,
      () => false,
    );
  }

  private async request(server: EmbeddingsServer, inputs: readonly string[], timeoutMs: number): Promise<Float32Array[]> {
    const response = await this.fetch(`${server.url.replace(/\/+$/u, "")}/v1/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(server.model === null ? { input: inputs } : { model: server.model, input: inputs }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`the embeddings server answered ${String(response.status)}`);
    const body: unknown = await response.json();
    const data = isPlainObject(body) && Array.isArray(body["data"]) ? (body["data"] as unknown[]) : null;
    if (data?.length !== inputs.length) throw new Error("the embeddings server sent an unexpected answer");
    const vectors: (Float32Array | null)[] = inputs.map(() => null);
    for (const [position, item] of data.entries()) {
      const embedding = isPlainObject(item) ? item["embedding"] : undefined;
      const index = isPlainObject(item) && typeof item["index"] === "number" ? item["index"] : position;
      if (!Array.isArray(embedding) || embedding.length === 0 || !embedding.every((value) => typeof value === "number")) {
        throw new Error("the embeddings server sent an unexpected answer");
      }
      if (index < 0 || index >= vectors.length) throw new Error("the embeddings server sent an unexpected answer");
      vectors[index] = Float32Array.from(embedding);
    }
    return vectors.map((vector) => {
      if (vector === null) throw new Error("the embeddings server sent an unexpected answer");
      return vector;
    });
  }
}
