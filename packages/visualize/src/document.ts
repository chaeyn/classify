import { sanitizeCss } from "./css.js";

export type VisualizeColorScheme = "light" | "dark";

export interface VisualizePalette {
  readonly card: string;
  readonly card2: string;
  readonly fg: string;
  readonly muted: string;
  readonly border: string;
  readonly accent: string;
  readonly good: string;
  readonly warn: string;
  readonly bad: string;
  readonly font: string;
  readonly fontSize: string;
  readonly colorScheme?: VisualizeColorScheme;
}

interface PaletteProperty {
  readonly key: keyof VisualizePalette;
  readonly name: string;
  readonly fallback: string;
}

const PALETTE_PROPERTIES: readonly PaletteProperty[] = [
  { key: "card", name: "--viz-card", fallback: "#1c1c1e" },
  { key: "card2", name: "--viz-card-2", fallback: "#2c2c2e" },
  { key: "fg", name: "--viz-fg", fallback: "#ffffff" },
  { key: "muted", name: "--viz-muted", fallback: "#a1a1a6" },
  { key: "border", name: "--viz-border", fallback: "#3a3a3c" },
  { key: "accent", name: "--viz-accent", fallback: "#0a84ff" },
  { key: "good", name: "--viz-good", fallback: "#30d158" },
  { key: "warn", name: "--viz-warn", fallback: "#ffd60a" },
  { key: "bad", name: "--viz-bad", fallback: "#ff453a" },
  { key: "font", name: "--viz-font", fallback: "system-ui, sans-serif" },
  { key: "fontSize", name: "--viz-font-size", fallback: "14px" },
];

const BASE_CSS =
  "*{box-sizing:border-box} html,body{margin:0;padding:0;background:transparent} body{font-family:var(--viz-font);font-size:var(--viz-font-size);line-height:1.45;color:var(--viz-fg);overflow-wrap:anywhere} svg{max-width:100%;height:auto}";

const BASE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";

const HEIGHT_SCRIPT = `(function(){
  function send(){
    var h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body.scrollHeight));
    var webview=window.ReactNativeWebView;
    if(webview&&typeof webview.postMessage==="function"){
      webview.postMessage(JSON.stringify({type:"viz-height",height:h}));
    }
  }
  window.addEventListener("load",send);
  window.addEventListener("resize",send);
  if(typeof ResizeObserver!=="undefined"){
    new ResizeObserver(send).observe(document.body);
  }
  send();
})();`;

function stripControl(value: string): string {
  let output = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    output += code < 0x20 || code === 0x7f ? " " : char;
  }
  return output;
}

function normalizePaletteValue(value: string): string {
  return stripControl(sanitizeCss(value))
    .replace(/[^\p{L}\p{N}\s#%.,()+/_-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface ParsedColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function parseAlpha(raw: string | undefined): number | null {
  if (raw === undefined) return 1;
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const parsed = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(parsed) ? clampUnit(parsed / 100) : null;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? clampUnit(parsed) : null;
}

function parseRgbChannel(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const parsed = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(parsed) ? clampUnit(parsed / 100) : null;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? clampUnit(parsed / 255) : null;
}

function parseHexColor(value: string): ParsedColor | null {
  const hex = value.slice(1);
  if (/^[0-9a-f]{3,4}$/i.test(hex)) {
    const r = Number.parseInt(hex.slice(0, 1).repeat(2), 16) / 255;
    const g = Number.parseInt(hex.slice(1, 2).repeat(2), 16) / 255;
    const b = Number.parseInt(hex.slice(2, 3).repeat(2), 16) / 255;
    const a = hex.length === 4 ? Number.parseInt(hex.slice(3, 4).repeat(2), 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(hex)) {
    const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
    const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
    const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
    const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  return null;
}

function parseRgbColor(inner: string): ParsedColor | null {
  const slashParts = inner.split("/");
  if (slashParts.length > 2) return null;
  const rgbPart = (slashParts[0] ?? "").trim();
  const alphaFromSlash = slashParts.length === 2 ? slashParts[1] : undefined;
  const parts = rgbPart.includes(",")
    ? rgbPart.split(",").map((part) => part.trim())
    : rgbPart.split(/\s+/).filter((part) => part.length > 0);
  if (parts.length !== 3 && parts.length !== 4) return null;
  if (parts.length === 4 && alphaFromSlash !== undefined) return null;
  const r = parseRgbChannel(parts[0] ?? "");
  const g = parseRgbChannel(parts[1] ?? "");
  const b = parseRgbChannel(parts[2] ?? "");
  const a = parseAlpha(alphaFromSlash ?? parts[3]);
  if (r === null || g === null || b === null || a === null) return null;
  return { r, g, b, a };
}

function hslToRgb(h: number, s: number, l: number): { readonly r: number; readonly g: number; readonly b: number } {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  if (hue < 60) return { r: c + m, g: x + m, b: m };
  if (hue < 120) return { r: x + m, g: c + m, b: m };
  if (hue < 180) return { r: m, g: c + m, b: x + m };
  if (hue < 240) return { r: m, g: x + m, b: c + m };
  if (hue < 300) return { r: x + m, g: m, b: c + m };
  return { r: c + m, g: m, b: x + m };
}

function parseHslColor(inner: string): ParsedColor | null {
  const slashParts = inner.split("/");
  if (slashParts.length > 2) return null;
  const hslPart = (slashParts[0] ?? "").trim();
  const alphaFromSlash = slashParts.length === 2 ? slashParts[1] : undefined;
  const parts = hslPart.includes(",")
    ? hslPart.split(",").map((part) => part.trim())
    : hslPart.split(/\s+/).filter((part) => part.length > 0);
  if (parts.length !== 3 && parts.length !== 4) return null;
  if (parts.length === 4 && alphaFromSlash !== undefined) return null;
  const h = Number.parseFloat((parts[0] ?? "").replace(/deg$/i, ""));
  const sRaw = parts[1] ?? "";
  const lRaw = parts[2] ?? "";
  if (!sRaw.endsWith("%") || !lRaw.endsWith("%")) return null;
  const s = Number.parseFloat(sRaw.slice(0, -1));
  const l = Number.parseFloat(lRaw.slice(0, -1));
  const a = parseAlpha(alphaFromSlash ?? parts[3]);
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l) || a === null) return null;
  return { ...hslToRgb(h, clampUnit(s / 100), clampUnit(l / 100)), a };
}

function parseCssColor(value: string): ParsedColor | null {
  const lower = value.trim().toLowerCase();
  if (lower === "white") return { r: 1, g: 1, b: 1, a: 1 };
  if (lower === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (lower.startsWith("#")) return parseHexColor(lower);
  const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(lower);
  if (rgbMatch?.[1] !== undefined) return parseRgbColor(rgbMatch[1]);
  const hslMatch = /^hsla?\(([^)]+)\)$/.exec(lower);
  if (hslMatch?.[1] !== undefined) return parseHslColor(hslMatch[1]);
  return null;
}

function linearizeChannel(channel: number): number {
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(color: ParsedColor): number {
  return 0.2126 * linearizeChannel(color.r) + 0.7152 * linearizeChannel(color.g) + 0.0722 * linearizeChannel(color.b);
}

function paletteColorScheme(cardValue: string, fgValue: string): VisualizeColorScheme {
  const card = parseCssColor(cardValue);
  const fg = parseCssColor(fgValue);
  const opaqueCard = card !== null && card.a >= 0.5 ? card : null;
  const opaqueFg = fg !== null && fg.a >= 0.5 ? fg : null;
  if (opaqueCard !== null && opaqueFg !== null) {
    return relativeLuminance(opaqueCard) < relativeLuminance(opaqueFg) ? "dark" : "light";
  }
  if (opaqueCard !== null) {
    return relativeLuminance(opaqueCard) < 0.5 ? "dark" : "light";
  }
  if (opaqueFg !== null) {
    return relativeLuminance(opaqueFg) > 0.5 ? "dark" : "light";
  }
  return "dark";
}

function resolveColorScheme(
  explicit: VisualizeColorScheme | undefined,
  cardValue: string,
  fgValue: string,
): VisualizeColorScheme {
  if (explicit === "light" || explicit === "dark") return explicit;
  return paletteColorScheme(cardValue, fgValue);
}

function paletteStyle(palette: VisualizePalette): { readonly style: string; readonly scheme: VisualizeColorScheme } {
  const resolved = new Map<keyof VisualizePalette, string>();
  const vars = PALETTE_PROPERTIES.map(({ key, name, fallback }) => {
    const raw = palette[key];
    const value = normalizePaletteValue(typeof raw === "string" ? raw : "");
    const finalValue = value.length > 0 ? value : fallback;
    resolved.set(key, finalValue);
    return `${name}:${finalValue}`;
  }).join(";");
  const scheme = resolveColorScheme(
    palette.colorScheme,
    resolved.get("card") ?? "#1c1c1e",
    resolved.get("fg") ?? "#ffffff",
  );
  return { style: `:root{${vars};color-scheme:${scheme}} ${BASE_CSS}`, scheme };
}

function safeNonce(nonce: string | undefined): string | null {
  if (nonce === undefined) return null;
  const cleaned = nonce.replace(/[^A-Za-z0-9+/=_-]/g, "");
  return cleaned.length > 0 ? cleaned : null;
}

export function wrapDocument(
  fragment: string,
  palette: VisualizePalette,
  scriptNonce?: string,
): string {
  const nonce = safeNonce(scriptNonce);
  const csp =
    nonce === null
      ? BASE_CSP
      : BASE_CSP.replace("script-src 'none'", `script-src 'nonce-${nonce}'`);
  const script =
    nonce === null
      ? ""
      : `<script nonce="${nonce}">${HEIGHT_SCRIPT}</script>`;
  const { style, scheme } = paletteStyle(palette);
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="color-scheme" content="${scheme}">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>${style}</style>
</head><body>${fragment}${script}</body></html>`;
}
