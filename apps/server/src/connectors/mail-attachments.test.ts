import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Connector } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentText } from "../doc-text/index.js";
import { readableGoogleResult } from "./google-mail.js";
import { folderSaver, forgetOldMailAttachments, MAIL_ATTACHMENT_LIMIT, safeFileName, savedAttachmentResult } from "./mail-attachments.js";

const folders: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "classify-mail-"));
  folders.push(made);
  return made;
}

function connector(url: string): Connector {
  return { target: { transport: "http", url } } as unknown as Connector;
}

const GATEWAY = connector("https://google.maru.chaeyn.com/mcp/gmail");
const GMAIL_MCP = connector("https://gmailmcp.googleapis.com/mcp/v1self");
const OTHER = connector("https://mcp.example.com/mcp");

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../doc-text/fixtures/${name}`, import.meta.url));
}

function asText(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function textOf(result: unknown): Record<string, unknown> {
  const content = (result as { content: { text: string }[] }).content[0];
  if (content === undefined) throw new Error("no content");
  return JSON.parse(content.text) as Record<string, unknown>;
}

function payload(name: string, bytes: Buffer): Record<string, unknown> {
  return { messageId: "m-9", name, type: "application/octet-stream", size: bytes.length, encoding: "base64url", data: bytes.toString("base64url") };
}

describe("Gmail attachments in the bot's folder", () => {
  it("makes a safe file name", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\Users\\x\\보고서.hwpx")).toBe("보고서.hwpx");
    expect(safeFileName('a<b>:"c|d?*.pdf')).toBe("a_b___c_d__.pdf");
    expect(safeFileName("..")).toBe("attachment");
    expect(safeFileName(" .hidden. ")).toBe("hidden");
    expect(safeFileName("line\r\nbreak.txt")).toBe("line__break.txt");
    const long = safeFileName(`${"가".repeat(200)}.hwp`);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(150);
    expect(long.endsWith(".hwp")).toBe(true);
    expect(safeFileName("\u1112\u1161\u11ab.hwp")).toBe("한.hwp");
  });

  it("saves the bytes and drops the data from what the bot reads", () => {
    const home = folder();
    const bytes = fixture("notice.hwpx");
    const result = textOf(savedAttachmentResult(GATEWAY, asText(payload("notice.hwpx", bytes)), folderSaver(home)));
    expect(result).toEqual({
      messageId: "m-9",
      name: "notice.hwpx",
      type: "application/octet-stream",
      size: bytes.length,
      file: "attachments/gmail/m-9/notice.hwpx",
      path: join(home, "attachments", "gmail", "m-9", "notice.hwpx"),
    });
    expect(documentText(readFileSync(join(home, "attachments/gmail/m-9/notice.hwpx"))).kind).toBe("hwpx");
  });

  it("refuses a file over the limit, a link in the way, and a call without a folder", () => {
    const home = folder();
    const save = folderSaver(home);
    const big = save("m-1", "big.bin", Buffer.alloc(MAIL_ATTACHMENT_LIMIT + 1));
    expect(big.ok ? "" : big.error).toMatch(/limit is 20\.0 MB/);
    const outside = join(folder(), "target.txt");
    writeFileSync(outside, "keep");
    mkdirSync(join(home, "attachments", "gmail", "m-2"), { recursive: true });
    symlinkSync(outside, join(home, "attachments", "gmail", "m-2", "x.txt"));
    expect(save("m-2", "x.txt", Buffer.from("over"))).toMatchObject({ ok: false });
    expect(readFileSync(outside, "utf8")).toBe("keep");
    expect(save("../m", "y.txt", Buffer.from("y"))).toMatchObject({ ok: true, file: "attachments/gmail/message/y.txt" });
    const none = textOf(savedAttachmentResult(GATEWAY, asText(payload("a.pdf", Buffer.from("x"))), undefined));
    expect(none["data"]).toBeUndefined();
    expect(none["error"]).toMatch(/no bot folder/);
  });

  it("leaves results of other servers and ordinary results alone", () => {
    const home = folder();
    const other = asText(payload("a.pdf", Buffer.from("x")));
    expect(savedAttachmentResult(OTHER, other, folderSaver(home))).toBe(other);
    const plain = asText({ id: "m-1", body: "hello" });
    expect(savedAttachmentResult(GATEWAY, plain, folderSaver(home))).toBe(plain);
  });

  it("saves the attachments of a RAW message from Google's MCP server", () => {
    const home = folder();
    const hwp = fixture("notice.hwp");
    const mime = [
      "From: Test Person <person@example.com>",
      "Subject: Notice",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      "See the file.",
      "--b",
      'Content-Type: application/x-hwp; name="=?UTF-8?B?7ZqM7J2YIOyViOuCtC5od3A=?="',
      'Content-Disposition: attachment; filename="=?UTF-8?B?7ZqM7J2YIOyViOuCtC5od3A=?="',
      "Content-Transfer-Encoding: base64",
      "",
      hwp.toString("base64").replace(/(.{76})/g, "$1\r\n"),
      "--b--",
      "",
    ].join("\r\n");
    const raw = Buffer.from(mime, "latin1").toString("base64url");
    const message = textOf(readableGoogleResult(GMAIL_MCP, asText({ id: "m-3", raw }), folderSaver(home)));
    expect(message["plaintextBody"]).toBe("See the file.");
    expect(message["attachments"]).toEqual([
      {
        name: "회의 안내.hwp",
        size: hwp.length,
        type: "application/x-hwp",
        file: "attachments/gmail/m-3/회의 안내.hwp",
        path: join(home, "attachments", "gmail", "m-3", "회의 안내.hwp"),
      },
    ]);
    expect(readFileSync(join(home, "attachments/gmail/m-3/회의 안내.hwp")).equals(hwp)).toBe(true);
    const unsaved = textOf(readableGoogleResult(GMAIL_MCP, asText({ id: "m-3", raw })));
    expect(unsaved["attachments"]).toEqual([{ name: "회의 안내.hwp", size: hwp.length, type: "application/x-hwp" }]);
  });

  it("removes saved attachments older than 29 days once the Google MCP switch is on", () => {
    const dataDir = folder();
    const now = new Date();
    const save = folderSaver(join(dataDir, "bots", "bot-1"));
    const old = save("m-1", "old.pdf", Buffer.from("old"));
    const fresh = save("m-2", "fresh.pdf", Buffer.from("fresh"));
    if (!old.ok || !fresh.ok) throw new Error("not saved");
    const past = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(old.path, past, past);
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
    expect(forgetOldMailAttachments(dataDir, now)).toBe(0);
    expect(existsSync(old.path)).toBe(true);
    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
    expect(forgetOldMailAttachments(dataDir, now)).toBe(1);
    expect(existsSync(old.path)).toBe(false);
    expect(existsSync(join(dataDir, "bots", "bot-1", "attachments", "gmail", "m-1"))).toBe(false);
    expect(existsSync(fresh.path)).toBe(true);
  });
});
