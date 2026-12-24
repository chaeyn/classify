import { sanitizeCss } from "./css.js";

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

function paletteStyle(palette: VisualizePalette): string {
  const vars = PALETTE_PROPERTIES.map(({ key, name, fallback }) => {
    const value = normalizePaletteValue(palette[key]);
    return `${name}:${value.length > 0 ? value : fallback}`;
  }).join(";");
  return `:root{${vars}} ${BASE_CSS}`;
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
  const style = paletteStyle(palette);
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>${style}</style>
</head><body>${fragment}${script}</body></html>`;
}
