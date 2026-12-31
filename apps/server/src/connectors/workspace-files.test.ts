import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Connector } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetOldMailAttachments, MAIL_ATTACHMENT_LIMIT } from "./mail-attachments.js";
import {
  RESULT_PREVIEW_CHARS,
  forgetWorkspaceConnectionFiles,
  forgetWorkspaceConnectorFiles,
  savedDownloadResult,
  spillWorkspaceResult,
} from "./workspace-files.js";

const folders: string[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.unstubAllEnvs();
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "classify-workspace-files-"));
  folders.push(made);
  return made;
}

function connector(url: string): Connector {
  return { target: { transport: "http", url } } as unknown as Connector;
}

const DRIVE_MCP = connector("https://drivemcp.googleapis.com/mcp/v1self");
const OTHER = connector("https://mcp.example.com/mcp");

function asText(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function textOf(result: unknown): Record<string, unknown> {
  const content = (result as { content: { text: string }[] }).content[0];
  if (content === undefined) throw new Error("no content");
  return JSON.parse(content.text) as Record<string, unknown>;
}

function writeSaved(path: string, contents: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

describe("saved Google Workspace files", () => {
  it("saves a Drive download and replaces the base64 with the saved path and type", () => {
    const home = folder();
    const bytes = Buffer.from("%PDF-1.4 synthetic export bytes");
    const base64 = bytes.toString("base64");
    const result = asText({
      fileId: "f-1",
      name: "Report",
      mimeType: "application/vnd.google-apps.document",
      base64Content: base64,
    });
    const transformed = savedDownloadResult(
      DRIVE_MCP,
      "download_file_content",
      { fileId: "f-1", exportMimeType: "application/pdf" },
      result,
      { connector: "drive-mcp", label: "work", folder: home },
    );
    const saved = textOf(transformed);
    expect(saved).toEqual({
      fileId: "f-1",
      name: "Report.pdf",
      mimeType: "application/pdf",
      size: bytes.length,
      file: "attachments/drive-mcp/work/f-1/Report.pdf",
      path: join(home, "attachments", "drive-mcp", "work", "f-1", "Report.pdf"),
    });
    expect(JSON.stringify(transformed)).not.toContain(base64.slice(0, 24));
    const path = saved["path"] as string;
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "attachments", "drive-mcp", "work", "f-1")).mode & 0o777).toBe(0o700);
  });

  it("reads a structured MCP result and base64url bytes", () => {
    const home = folder();
    const bytes = Buffer.from("synthetic structured download");
    const result = {
      structuredContent: {
        fileId: "f-2",
        name: "../Photo",
        mimeType: "image/jpeg",
        encoding: "base64url",
        data: bytes.toString("base64url"),
      },
    };
    const transformed = savedDownloadResult(
      DRIVE_MCP,
      "download_file_content",
      { fileId: "f-2" },
      result,
      { connector: "drive-mcp", label: "work", folder: home },
    );
    expect(transformed).toMatchObject({
      structuredContent: {
        fileId: "f-2",
        name: "Photo.jpg",
        mimeType: "image/jpeg",
        size: bytes.length,
        file: "attachments/drive-mcp/work/f-2/Photo.jpg",
      },
    });
    expect(JSON.stringify(transformed)).not.toContain(bytes.toString("base64url"));
    expect(readFileSync(join(home, "attachments", "drive-mcp", "work", "f-2", "Photo.jpg")).equals(bytes)).toBe(true);

    const direct = savedDownloadResult(
      DRIVE_MCP,
      "download_file_content",
      { fileId: "f-3" },
      {
        fileId: "f-3",
        name: "table",
        mimeType: "text/csv",
        data: Buffer.from("a,b\n").toString("base64"),
      },
      { connector: "drive-mcp", label: "work", folder: home },
    );
    expect(direct).toEqual({
      fileId: "f-3",
      name: "table.csv",
      mimeType: "text/csv",
      size: 4,
      file: "attachments/drive-mcp/work/f-3/table.csv",
      path: join(home, "attachments", "drive-mcp", "work", "f-3", "table.csv"),
    });
  });

  it("reports an error without a bot folder and never returns the base64", () => {
    const bytes = Buffer.from("synthetic secret bytes");
    const base64 = bytes.toString("base64");
    const transformed = savedDownloadResult(
      DRIVE_MCP,
      "download_file_content",
      { fileId: "f-9", exportMimeType: "application/pdf" },
      asText({ fileId: "f-9", name: "Doc", base64Content: base64 }),
      { connector: "drive-mcp", label: "work", folder: undefined },
    );
    const saved = textOf(transformed);
    expect(saved["error"]).toMatch(/no bot folder/);
    expect(saved["file"]).toBeUndefined();
    expect(saved["path"]).toBeUndefined();
    expect(saved["data"]).toBeUndefined();
    expect(saved["base64Content"]).toBeUndefined();
    expect(JSON.stringify(transformed)).not.toContain(base64);
  });

  it("refuses an export over the attachment limit before writing anything", () => {
    const home = folder();
    const bytes = Buffer.alloc(MAIL_ATTACHMENT_LIMIT + 1024 * 1024, 7);
    const data = bytes.toString("base64");
    const transformed = savedDownloadResult(
      DRIVE_MCP,
      "download_file_content",
      { fileId: "f-big", exportMimeType: "application/pdf" },
      asText({ fileId: "f-big", name: "Big", base64Content: data }),
      { connector: "drive-mcp", label: "work", folder: home },
    );
    const saved = textOf(transformed);
    expect(saved["error"]).toMatch(/21\.0 MB/);
    expect(saved["error"]).toMatch(/limit is 20\.0 MB/);
    expect(saved["file"]).toBeUndefined();
    expect(existsSync(join(home, "attachments"))).toBe(false);
    expect(JSON.stringify(transformed)).not.toContain(data.slice(0, 64));
  });

  it("refuses a link in the way without touching its target", () => {
    const home = folder();
    const outside = join(folder(), "target.pdf");
    writeFileSync(outside, "keep");
    mkdirSync(join(home, "attachments", "drive-mcp", "work", "f-link"), { recursive: true });
    symlinkSync(outside, join(home, "attachments", "drive-mcp", "work", "f-link", "Report.pdf"));
    const saved = textOf(
      savedDownloadResult(
        DRIVE_MCP,
        "download_file_content",
        { fileId: "f-link", exportMimeType: "application/pdf" },
        asText({ fileId: "f-link", name: "Report", base64Content: Buffer.from("new bytes").toString("base64") }),
        { connector: "drive-mcp", label: "work", folder: home },
      ),
    );
    expect(saved["error"]).toMatch(/link is in the way/);
    expect(saved["file"]).toBeUndefined();
    expect(readFileSync(outside, "utf8")).toBe("keep");

    const outsideDir = folder();
    symlinkSync(outsideDir, join(home, "attachments", "drive-mcp", "work", "f-dir"));
    const linked = textOf(
      savedDownloadResult(
        DRIVE_MCP,
        "download_file_content",
        { fileId: "f-dir", exportMimeType: "application/pdf" },
        asText({ fileId: "f-dir", name: "Report", base64Content: Buffer.from("new bytes").toString("base64") }),
        { connector: "drive-mcp", label: "work", folder: home },
      ),
    );
    expect(linked["error"]).toMatch(/link is in the way/);
    expect(readdirSync(outsideDir)).toEqual([]);
  });

  it("sanitizes download names and falls back to a neutral extension", () => {
    const home = folder();
    const cases: readonly { readonly args: Record<string, unknown>; readonly payload: Record<string, unknown>; readonly name: string }[] = [
      {
        args: { fileId: "n-1", exportMimeType: "application/pdf" },
        payload: { name: 'a<b>:"c|d?*.pdf', mimeType: "application/pdf" },
        name: "a_b___c_d__.pdf",
      },
      {
        args: { fileId: "n-2", exportMimeType: "text/csv" },
        payload: { name: "../../etc/report", mimeType: "text/csv" },
        name: "report.csv",
      },
      {
        args: { fileId: "n-3", exportMimeType: "text/plain" },
        payload: { name: "line\r\nbreak\u007f.txt", mimeType: "text/plain" },
        name: "line__break_.txt",
      },
      {
        args: { fileId: "n-4", exportMimeType: "application/pdf" },
        payload: { name: "Notes.txt", mimeType: "text/plain" },
        name: "Notes.pdf",
      },
      {
        args: { fileId: "n-5" },
        payload: { name: "blob" },
        name: "blob.bin",
      },
    ];
    for (const item of cases) {
      const saved = textOf(
        savedDownloadResult(
          DRIVE_MCP,
          "download_file_content",
          item.args,
          asText({ fileId: item.args["fileId"], base64Content: Buffer.from("x").toString("base64"), ...item.payload }),
          { connector: "drive-mcp", label: "work", folder: home },
        ),
      );
      expect(saved["name"]).toBe(item.name);
      expect(saved["file"]).toBe(`attachments/drive-mcp/work/${String(item.args["fileId"])}/${item.name}`);
    }
    const longName = `${"a".repeat(200)}.pdf`;
    const longSaved = textOf(
      savedDownloadResult(
        DRIVE_MCP,
        "download_file_content",
        { fileId: "n-6", exportMimeType: "application/pdf" },
        asText({ fileId: "n-6", name: longName, base64Content: Buffer.from("x").toString("base64") }),
        { connector: "drive-mcp", label: "work", folder: home },
      ),
    );
    const stored = String(longSaved["name"]);
    expect(Buffer.byteLength(stored)).toBeLessThanOrEqual(150);
    expect(stored.startsWith("aaa")).toBe(true);
    expect(stored.endsWith(".pdf")).toBe(true);
    expect(basename(String(longSaved["file"]))).toBe(stored);
  });

  it("leaves results of other servers and tools alone", () => {
    const home = folder();
    const original = asText({ fileId: "f-1", name: "A", base64Content: Buffer.from("x").toString("base64") });
    expect(
      savedDownloadResult(OTHER, "download_file_content", { fileId: "f-1" }, original, {
        connector: "other",
        label: "work",
        folder: home,
      }),
    ).toBe(original);
    expect(
      savedDownloadResult(DRIVE_MCP, "read_file_content", { fileId: "f-1" }, original, {
        connector: "drive-mcp",
        label: "work",
        folder: home,
      }),
    ).toBe(original);
    expect(
      savedDownloadResult(DRIVE_MCP, "download_file_content", { fileId: "f-1" }, asText({ fileId: "f-1" }), {
        connector: "drive-mcp",
        label: "work",
        folder: home,
      }),
    ).toEqual(asText({ fileId: "f-1" }));
  });

  it("spills large Docs JSON to a parseable file with path, size, characters, and preview", () => {
    const home = folder();
    const doc = {
      documentId: "doc-1",
      title: "Synthetic document",
      body: { content: [{ paragraph: { elements: [{ textRun: { content: "x".repeat(120_000) } }] } }] },
    };
    const full = JSON.stringify(doc);
    const spilled = spillWorkspaceResult(asText(doc), "read_doc", { connector: "docs-mcp", label: "work", folder: home });
    expect(spilled["file"]).toMatch(/^attachments\/docs-mcp\/work\/results\/read_doc-[0-9a-f]+\.json$/);
    expect(spilled["path"]).toBe(join(home, String(spilled["file"])));
    expect(spilled["size"]).toBe(Buffer.byteLength(full));
    expect(spilled["characters"]).toBe(full.length);
    expect(spilled["preview"]).toBe(full.slice(0, RESULT_PREVIEW_CHARS));
    expect(String(spilled["note"])).toMatch(/rest of the result is in this file/i);
    const path = String(spilled["path"]);
    expect(readFileSync(path, "utf8")).toBe(full);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(doc);
    expect(statSync(path).mode & 0o777).toBe(0o600);

    const second = folder();
    const direct = spillWorkspaceResult(doc, "read_doc", { connector: "docs-mcp", label: "work", folder: second });
    expect(direct["file"]).toMatch(/\.json$/);
    expect(readFileSync(String(direct["path"]), "utf8")).toBe(full);
  });

  it("spills large plain text to a .txt file", () => {
    const home = folder();
    const text = "synthetic line\n".repeat(5_000);
    const spilled = spillWorkspaceResult(
      { content: [{ type: "text", text }] },
      "read_file_content",
      { connector: "drive-mcp", label: "work", folder: home },
    );
    expect(spilled["file"]).toMatch(/^attachments\/drive-mcp\/work\/results\/read_file_content-[0-9a-f]+\.txt$/);
    expect(readFileSync(String(spilled["path"]), "utf8")).toBe(text);
    expect(spilled["characters"]).toBe(text.length);
    expect(spilled["size"]).toBe(Buffer.byteLength(text));
    expect(spilled["preview"]).toBe(text.slice(0, RESULT_PREVIEW_CHARS));
  });

  it("refuses over-limit results and links when spilling", () => {
    const home = folder();
    const big = "x".repeat(MAIL_ATTACHMENT_LIMIT + 1);
    const refused = spillWorkspaceResult(big, "read_file_content", {
      connector: "drive-mcp",
      label: "work",
      folder: home,
    });
    expect(refused["error"]).toMatch(/limit is 20\.0 MB/);
    expect(refused["file"]).toBeUndefined();
    expect(existsSync(join(home, "attachments"))).toBe(false);

    const outside = folder();
    mkdirSync(join(home, "attachments", "docs-mcp", "work"), { recursive: true });
    symlinkSync(outside, join(home, "attachments", "docs-mcp", "work", "results"));
    const linked = spillWorkspaceResult("z".repeat(50_000), "read_doc", {
      connector: "docs-mcp",
      label: "work",
      folder: home,
    });
    expect(linked["error"]).toMatch(/link is in the way/);
    expect(readdirSync(outside)).toEqual([]);

    const none = spillWorkspaceResult("z".repeat(50_000), "read_doc", {
      connector: "docs-mcp",
      label: "work",
      folder: undefined,
    });
    expect(none["error"]).toMatch(/no bot folder/);
    expect(none["file"]).toBeUndefined();
  });

  it("removes saved files older than 29 days only when the Google MCP switch is on", () => {
    const dataDir = folder();
    const now = new Date();
    const bot = join(dataDir, "bots", "bot-1");
    const oldDownload = writeSaved(join(bot, "attachments", "drive-mcp", "work", "f-old", "old.pdf"), "old");
    const freshDownload = writeSaved(join(bot, "attachments", "drive-mcp", "work", "f-new", "new.pdf"), "new");
    const oldResult = writeSaved(join(bot, "attachments", "docs-mcp", "work", "results", "read_doc-old.json"), "old");
    const freshResult = writeSaved(join(bot, "attachments", "docs-mcp", "work", "results", "read_doc-new.json"), "new");
    const oldSheet = writeSaved(join(bot, "attachments", "sheets-mcp", "work", "results", "get_values-old.txt"), "old");
    const oldMail = writeSaved(join(bot, "attachments", "gmail", "m-1", "old.pdf"), "old");
    const past = new Date(now.getTime() - 30 * DAY_MS);
    for (const path of [oldDownload, oldResult, oldSheet, oldMail]) utimesSync(path, past, past);

    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "0");
    expect(forgetOldMailAttachments(dataDir, now)).toBe(0);
    expect(existsSync(oldDownload)).toBe(true);
    expect(existsSync(oldResult)).toBe(true);
    expect(existsSync(oldSheet)).toBe(true);
    expect(existsSync(oldMail)).toBe(true);

    vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
    expect(forgetOldMailAttachments(dataDir, now)).toBe(4);
    expect(existsSync(oldDownload)).toBe(false);
    expect(existsSync(oldResult)).toBe(false);
    expect(existsSync(oldSheet)).toBe(false);
    expect(existsSync(oldMail)).toBe(false);
    expect(existsSync(join(bot, "attachments", "drive-mcp", "work", "f-old"))).toBe(false);
    expect(existsSync(join(bot, "attachments", "sheets-mcp"))).toBe(false);
    expect(existsSync(join(bot, "attachments", "gmail"))).toBe(false);
    expect(existsSync(freshDownload)).toBe(true);
    expect(existsSync(freshResult)).toBe(true);
  });

  it("removes saved files for one connection or a whole connector across bot folders", () => {
    const dataDir = folder();
    const school1 = writeSaved(join(dataDir, "bots", "bot-1", "attachments", "drive-mcp", "school", "f-1", "a.pdf"), "a");
    const school2 = writeSaved(join(dataDir, "bots", "bot-2", "attachments", "drive-mcp", "school", "f-2", "b.pdf"), "b");
    const work1 = writeSaved(join(dataDir, "bots", "bot-1", "attachments", "drive-mcp", "work", "f-3", "c.pdf"), "c");
    const other = writeSaved(join(dataDir, "bots", "bot-1", "attachments", "drive", "school", "f-4", "d.pdf"), "d");

    forgetWorkspaceConnectionFiles(dataDir, "drive-mcp", "school");
    expect(existsSync(school1)).toBe(false);
    expect(existsSync(school2)).toBe(false);
    expect(existsSync(join(dataDir, "bots", "bot-1", "attachments", "drive-mcp", "school"))).toBe(false);
    expect(existsSync(join(dataDir, "bots", "bot-2", "attachments", "drive-mcp"))).toBe(false);
    expect(existsSync(join(dataDir, "bots", "bot-2", "attachments"))).toBe(false);
    expect(existsSync(work1)).toBe(true);
    expect(existsSync(other)).toBe(true);

    forgetWorkspaceConnectorFiles(dataDir, "drive-mcp");
    expect(existsSync(work1)).toBe(false);
    expect(existsSync(join(dataDir, "bots", "bot-1", "attachments", "drive-mcp"))).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(dataDir, "bots", "bot-1"))).toBe(true);
  });
});
