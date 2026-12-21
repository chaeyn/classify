import { CompoundFile, isCompoundFile } from "./cfb.js";
import { DocTextError } from "./errors.js";
import { hwpText, isHwp } from "./hwp.js";
import { isPdf, pdfText } from "./pdf.js";
import { docxText, hwpxText, isHwpx, pptxText, xlsxText } from "./xml-text.js";
import { isZip, ZipArchive } from "./zip.js";

export { DocTextError } from "./errors.js";

export const DOC_TEXT_LIMIT = 100 * 1024 * 1024;

type DocKind = "hwp" | "hwpx" | "docx" | "xlsx" | "pptx" | "pdf" | "text";

type DocText = { readonly kind: DocKind; readonly text: string };

export function documentText(bytes: Uint8Array): DocText {
  if (bytes.length > DOC_TEXT_LIMIT) throw new DocTextError("the file is larger than 100 MB");
  if (isCompoundFile(bytes)) {
    const file = new CompoundFile(bytes);
    if (isHwp(file)) return { kind: "hwp", text: hwpText(file) };
    throw new DocTextError("this OLE file is not an HWP document; older .doc, .xls, and .ppt files are not read");
  }
  if (isZip(bytes)) {
    const zip = new ZipArchive(bytes);
    if (isHwpx(zip)) return { kind: "hwpx", text: hwpxText(zip) };
    if (zip.has("word/document.xml")) return { kind: "docx", text: docxText(zip) };
    if (zip.has("xl/workbook.xml")) return { kind: "xlsx", text: xlsxText(zip) };
    if (zip.has("ppt/presentation.xml")) return { kind: "pptx", text: pptxText(zip) };
    throw new DocTextError("this zip is not an HWPX, DOCX, XLSX, or PPTX document");
  }
  if (isPdf(bytes)) return { kind: "pdf", text: pdfText(bytes) };
  const text = plainText(bytes);
  if (text !== null) return { kind: "text", text };
  throw new DocTextError("Classify reads HWP, HWPX, PDF, DOCX, XLSX, PPTX, and plain text; this file is none of them");
}

function plainText(bytes: Uint8Array): string | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return Buffer.from(bytes.subarray(2)).toString("utf16le");
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return null;
  }
}
