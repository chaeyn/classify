import { wrapDocument, type VisualizePalette } from "./document.js";
import { sanitizeHtml } from "./sanitize.js";

export type { VisualizeColorScheme, VisualizePalette } from "./document.js";

export const VISUALIZE_MAX_BYTES = 64 * 1024;

export type VisualizeResult =
  | { readonly html: string }
  | { readonly fallback: "empty" | "too-large" };

export function isVisualizeLanguage(info: string): boolean {
  return typeof info === "string" && info.trim().toLowerCase() === "visualize";
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function safeSanitize(source: string): string {
  try {
    return sanitizeHtml(source).html;
  } catch {
    return "";
  }
}

export function buildVisualizeDocument(
  fragment: string,
  palette: VisualizePalette,
  scriptNonce?: string,
): string {
  return wrapDocument(safeSanitize(fragment), palette, scriptNonce);
}

export function prepareVisualize(
  body: string,
  palette: VisualizePalette,
  scriptNonce?: string,
): VisualizeResult {
  const source = body.trim();
  if (source.length === 0) return { fallback: "empty" };
  if (utf8Length(source) > VISUALIZE_MAX_BYTES) return { fallback: "too-large" };
  let sanitized;
  try {
    sanitized = sanitizeHtml(source);
  } catch {
    return { fallback: "empty" };
  }
  if (!sanitized.renderable || sanitized.html.length === 0) {
    return { fallback: "empty" };
  }
  return { html: wrapDocument(sanitized.html, palette, scriptNonce) };
}
