import { isPlainObject, type Connector } from "@chaeyn/classify-protocol";
import type { AttachmentSaver } from "./mail-attachments.js";
import { isWorkspaceUrl } from "./workspace-data.js";

export const GOOGLE_BODY_LIMIT = 20_000;

type Attachment = {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly attachmentId?: string;
  readonly bytes?: Buffer;
};

type Found = { plain: string[]; html: string[]; attachments: Attachment[] };

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  hellip: "…",
  middot: "·",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  trade: "™",
  laquo: "«",
  raquo: "»",
  times: "×",
  euro: "€",
  zwj: "",
  zwnj: "",
  shy: "",
};

const BLOCK = /<\s*\/?\s*(?:p|div|br|table|ul|ol|h[1-6]|blockquote|pre|hr|section|article|header|footer|center|dl|dt|dd)\b[^>]*>/gi;
const HTML_HINT = /<\s*(?:html|head|body|div|p|span|br|table|td|font|style)\b[^>]*>/i;

export function readableGoogleResult(connector: Connector, result: unknown, saver?: AttachmentSaver): unknown {
  if (connector.target.transport !== "http" || !isWorkspaceUrl(connector.target.url)) return result;
  if (!isPlainObject(result)) return result;
  const next: Record<string, unknown> = { ...result };
  if (Array.isArray(result["content"])) {
    next["content"] = result["content"].map((item: unknown) => {
      if (!isPlainObject(item) || item["type"] !== "text" || typeof item["text"] !== "string") return item;
      return { ...item, text: readableText(item["text"], saver) };
    });
  }
  if (result["structuredContent"] !== undefined) next["structuredContent"] = readableValue(result["structuredContent"], saver);
  return next;
}

function readableText(text: string, saver: AttachmentSaver | undefined): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return HTML_HINT.test(text) ? cutText(htmlToText(text)).text : text;
  }
  const readable = readableValue(parsed, saver);
  return readable === parsed ? text : JSON.stringify(readable);
}

function readableValue(value: unknown, saver: AttachmentSaver | undefined): unknown {
  if (Array.isArray(value)) {
    const next = value.map((item: unknown) => readableValue(item, saver));
    return next.some((item, index) => item !== value[index]) ? next : value;
  }
  if (!isPlainObject(value)) return value;
  if (isGmailApiMessage(value)) return readableApiMessage(value);
  if (isMcpMessage(value)) return readableMcpMessage(value, saver);
  const entries = Object.entries(value).map(([key, item]) => [key, item, readableValue(item, saver)] as const);
  if (entries.every(([, item, readable]) => item === readable)) return value;
  return Object.fromEntries(entries.map(([key, , readable]) => [key, readable]));
}

function isGmailApiMessage(value: Record<string, unknown>): boolean {
  const payload = value["payload"];
  return isPlainObject(payload) && (Array.isArray(payload["headers"]) || typeof payload["mimeType"] === "string");
}

function isMcpMessage(value: Record<string, unknown>): boolean {
  return typeof value["htmlBody"] === "string" || typeof value["plaintextBody"] === "string" || typeof value["raw"] === "string";
}

function readableMcpMessage(value: Record<string, unknown>, saver: AttachmentSaver | undefined): Record<string, unknown> {
  const next: Record<string, unknown> = { ...value };
  delete next["htmlBody"];
  delete next["raw"];
  const plain = typeof value["plaintextBody"] === "string" ? value["plaintextBody"] : "";
  let body = HTML_HINT.test(plain) ? htmlToText(plain) : collapseText(plain);
  if (body.length === 0 && typeof value["htmlBody"] === "string") body = htmlToText(value["htmlBody"]);
  if (typeof value["raw"] === "string") {
    const parsed = parseRaw(value["raw"]);
    for (const [key, item] of Object.entries(parsed.headers)) if (next[key] === undefined) next[key] = item;
    if (body.length === 0) body = parsed.body;
    const messageId = typeof value["id"] === "string" ? value["id"] : undefined;
    if (parsed.attachments.length > 0) next["attachments"] = parsed.attachments.map((item) => savedRawAttachment(item, messageId, saver));
  }
  if (body.length === 0 && plain.length === 0 && typeof value["htmlBody"] !== "string" && typeof value["raw"] !== "string") return value;
  const cut = cutText(body);
  next["plaintextBody"] = cut.text;
  if (cut.note !== undefined) next["bodyCut"] = cut.note;
  return next;
}

function savedRawAttachment(item: Attachment, messageId: string | undefined, saver: AttachmentSaver | undefined): Record<string, unknown> {
  const plain = { name: item.name, size: item.size, type: item.type };
  if (saver === undefined || item.bytes === undefined) return plain;
  const saved = saver(messageId, item.name, item.bytes);
  return saved.ok ? { ...plain, file: saved.file, path: saved.path } : { ...plain, error: saved.error };
}

function readableApiMessage(value: Record<string, unknown>): Record<string, unknown> {
  const payload = value["payload"] as Record<string, unknown>;
  const headers = headerList(payload["headers"]);
  const found: Found = { plain: [], html: [], attachments: [] };
  walkApiPart(payload, found);
  const plain = collapseText(found.plain.join("\n\n"));
  const body = plain.length > 0 ? plain : htmlToText(found.html.join("\n"));
  const cut = cutText(body);
  const out: Record<string, unknown> = {};
  if (typeof value["id"] === "string") out["id"] = value["id"];
  if (typeof value["threadId"] === "string") out["threadId"] = value["threadId"];
  for (const name of ["subject", "from", "to", "cc", "date"]) {
    const found = headers.get(name);
    if (found !== undefined) out[name] = found;
  }
  out["body"] = cut.text;
  if (cut.note !== undefined) out["bodyCut"] = cut.note;
  out["attachments"] = found.attachments;
  return out;
}

function headerList(value: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(value)) return map;
  for (const item of value) {
    if (!isPlainObject(item) || typeof item["name"] !== "string" || typeof item["value"] !== "string") continue;
    const key = item["name"].toLowerCase();
    if (!map.has(key)) map.set(key, item["value"]);
  }
  return map;
}

function walkApiPart(part: unknown, found: Found): void {
  if (!isPlainObject(part)) return;
  const headers = headerList(part["headers"]);
  const type = (typeof part["mimeType"] === "string" ? part["mimeType"] : (headers.get("content-type") ?? "")).toLowerCase();
  const body = isPlainObject(part["body"]) ? part["body"] : {};
  const filename = typeof part["filename"] === "string" ? part["filename"] : "";
  const size = typeof body["size"] === "number" ? body["size"] : 0;
  const attachmentId = typeof body["attachmentId"] === "string" ? body["attachmentId"] : undefined;
  if (filename.length > 0 || (attachmentId !== undefined && !type.startsWith("multipart/"))) {
    found.attachments.push({
      name: filename || "(no name)",
      size,
      type: type || "application/octet-stream",
      ...(attachmentId === undefined ? {} : { attachmentId }),
    });
    return;
  }
  const parts = part["parts"];
  if (Array.isArray(parts) && parts.length > 0) {
    for (const child of parts) walkApiPart(child, found);
    return;
  }
  if (typeof body["data"] !== "string") return;
  const text = decodeBytes(Buffer.from(body["data"], "base64url"), charsetOf(headers.get("content-type")));
  if (type.startsWith("text/html")) found.html.push(text);
  else if (type.startsWith("text/plain") || type === "") found.plain.push(text);
}

function parseRaw(raw: string): { headers: Record<string, string>; body: string; attachments: Attachment[] } {
  const trimmed = raw.trim();
  const source = /^[A-Za-z0-9_\-+/=\s]+$/.test(trimmed) && !/\r?\n\r?\n/.test(trimmed)
    ? Buffer.from(trimmed.replace(/\s+/g, ""), "base64url").toString("latin1")
    : trimmed;
  const found: Found = { plain: [], html: [], attachments: [] };
  const top = walkMime(source, found, 0);
  const plain = collapseText(found.plain.join("\n\n"));
  const body = plain.length > 0 ? plain : htmlToText(found.html.join("\n"));
  const headers: Record<string, string> = {};
  for (const [name, key] of [["subject", "subject"], ["from", "sender"], ["to", "to"], ["cc", "cc"], ["date", "date"]] as const) {
    const value = top.get(name);
    if (value !== undefined) headers[key] = decodeWords(value);
  }
  return { headers, body, attachments: found.attachments };
}

function walkMime(source: string, found: Found, depth: number): Map<string, string> {
  const split = /\r?\n\r?\n/.exec(source);
  const head = split === null ? source : source.slice(0, split.index);
  const body = split === null ? "" : source.slice(split.index + split[0].length);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(key)) headers.set(key, line.slice(colon + 1).trim());
  }
  const contentType = headers.get("content-type") ?? "text/plain";
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "text/plain";
  const disposition = headers.get("content-disposition") ?? "";
  const filename = paramOf(disposition, "filename") ?? paramOf(contentType, "name");
  if (type.startsWith("multipart/") && depth < 8) {
    const boundary = paramOf(contentType, "boundary");
    if (boundary === undefined) return headers;
    const marker = `--${boundary}`;
    const pieces = body.split(marker).slice(1);
    for (const piece of pieces) {
      if (piece.startsWith("--")) break;
      walkMime(piece.replace(/^\r?\n/, ""), found, depth + 1);
    }
    return headers;
  }
  const bytes = transferDecode(body, (headers.get("content-transfer-encoding") ?? "").toLowerCase());
  if (filename !== undefined || /^attachment/i.test(disposition)) {
    found.attachments.push({ name: decodeWords(filename ?? "(no name)"), size: bytes.length, type, bytes });
    return headers;
  }
  const text = decodeBytes(bytes, charsetOf(contentType));
  if (type === "text/html") found.html.push(text);
  else if (type === "text/plain") found.plain.push(text);
  return headers;
}

function transferDecode(body: string, encoding: string): Buffer {
  if (encoding === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64");
  if (encoding === "quoted-printable") {
    const joined = body.replace(/=\r?\n/g, "");
    const bytes: number[] = [];
    for (let index = 0; index < joined.length; index += 1) {
      const hex = joined.slice(index + 1, index + 3);
      if (joined[index] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 2;
      } else {
        bytes.push(joined.charCodeAt(index) & 0xff);
      }
    }
    return Buffer.from(bytes);
  }
  return Buffer.from(body, "latin1");
}

function paramOf(header: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(header);
  return match?.[1] ?? match?.[2];
}

function decodeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_found, charset: string, kind: string, data: string) => {
    const bytes =
      kind.toLowerCase() === "b"
        ? Buffer.from(data, "base64")
        : transferDecode(data.replace(/_/g, " "), "quoted-printable");
    return decodeBytes(bytes, charset);
  });
}

function charsetOf(contentType: string | undefined): string | undefined {
  return contentType === undefined ? undefined : paramOf(contentType, "charset");
}

function decodeBytes(bytes: Uint8Array, charset: string | undefined): string {
  const label = (charset ?? "").trim().toLowerCase() || "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (found, name: string) => {
    if (name.startsWith("#")) {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return found;
      return String.fromCodePoint(code);
    }
    return ENTITIES[name.toLowerCase()] ?? found;
  });
}

function collapseText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\t\f\v\u00a0\u200b ]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\s*(head|style|script|title|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(?:head|style|script)\b[^>]*\/?>/gi, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/<\s*li\b[^>]*>/gi, "\n- ")
    .replace(/<\s*\/\s*t[dh]\s*>/gi, " ")
    .replace(/<\s*\/\s*tr\s*>/gi, "\n")
    .replace(BLOCK, "\n")
    .replace(/<[^>]*>/g, "");
  return collapseText(decodeEntities(text));
}

function cutText(body: string): { readonly text: string; readonly note?: string } {
  if (body.length <= GOOGLE_BODY_LIMIT) return { text: body };
  const remaining = body.length - GOOGLE_BODY_LIMIT;
  return {
    text: body.slice(0, GOOGLE_BODY_LIMIT),
    note: `The body was cut after ${String(GOOGLE_BODY_LIMIT)} of ${String(body.length)} characters; ${String(remaining)} characters remain and are not shown.`,
  };
}
