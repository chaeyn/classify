import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { isPlainObject, type UploadRoute } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import { sizeText } from "../media/store.js";

const UPLOAD_LIMIT = 5 * 1024 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

type UploadTarget = { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly message: string };

export function withoutArgument(args: Record<string, unknown>, name: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([key]) => key !== name));
}

export function uploadTarget(result: unknown, route: UploadRoute): UploadTarget {
  const raw = pathValue(resultObject(result), route.url);
  if (typeof raw !== "string") return { ok: false, message: "The connector did not return an upload address." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: "The connector returned an upload address that is not valid." };
  }
  const host = url.hostname.toLowerCase();
  const allowed = route.hosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "" || !allowed) {
    return { ok: false, message: "The connector returned an upload address that this connector may not use." };
  }
  return { ok: true, url };
}

export async function streamUpload(input: {
  readonly url: URL;
  readonly path: string;
  readonly size: number;
  readonly fetch: FetchLike;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  if (input.size > UPLOAD_LIMIT) {
    return { ok: false, message: `The file is ${sizeText(input.size)} and an upload takes at most ${sizeText(UPLOAD_LIMIT)}.` };
  }
  const stream = createReadStream(input.path);
  try {
    const init = {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "content-length": String(input.size) },
      body: Readable.toWeb(stream),
      duplex: "half",
      redirect: "error",
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    };
    const response = await input.fetch(input.url, init as RequestInit);
    await response.body?.cancel();
    if (!response.ok) return { ok: false, message: `The upload was refused with status ${String(response.status)}.` };
    return { ok: true };
  } catch {
    return { ok: false, message: "The upload failed." };
  } finally {
    stream.destroy();
  }
}

function resultObject(result: unknown): unknown {
  if (!isPlainObject(result)) return result;
  if (result["structuredContent"] !== undefined) return result["structuredContent"];
  const content = result["content"];
  if (!Array.isArray(content)) return result;
  for (const block of content) {
    if (!isPlainObject(block) || block["type"] !== "text" || typeof block["text"] !== "string") continue;
    try {
      return JSON.parse(block["text"]) as unknown;
    } catch {
      continue;
    }
  }
  return result;
}

function pathValue(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (!isPlainObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}
