import { WEB_TOKENS } from "./web-tokens.js";

export { WEB_TOKENS };

export type PageLanguage = "en" | "ko";

const PARTS = `*{box-sizing:border-box}
html{height:100%}
body{margin:0;min-height:100%;display:flex;padding:var(--space-4);background:var(--bg-chrome);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--font-size-md);line-height:var(--font-leading-md)}
html:lang(ko) body{letter-spacing:var(--tracking-hangul-extra)}
.card{margin:auto;width:100%;max-width:var(--dialog-width);padding:var(--space-8) var(--space-6);background:var(--bg-elevated);border:var(--hairline) solid var(--border-secondary-translucent);border-radius:var(--radius-card)}
.card.wide{max-width:var(--column-width)}
.status{text-align:center}
.mark{display:flex;align-items:center;justify-content:center;width:calc(var(--space-8) + var(--space-2));height:calc(var(--space-8) + var(--space-2));margin:0 auto var(--space-3);border-radius:var(--radius-full);color:var(--ink-light);font-size:var(--font-size-2xl);font-weight:var(--weight-semibold)}
.ok .mark{background:var(--bg-success-primary)}
.failed .mark{background:var(--bg-danger-primary)}
.received .mark{background:var(--bg-secondary-active);color:var(--text-primary)}
h1{margin:0 0 var(--space-2);font-size:var(--font-size-xl);line-height:var(--font-leading-xl);font-weight:var(--weight-semibold);overflow-wrap:anywhere}
p{margin:0 0 var(--space-2);color:var(--text-secondary);overflow-wrap:anywhere}
a{color:var(--text-primary);text-decoration:underline;text-underline-offset:var(--space-0)}
a:focus-visible{outline:none;text-decoration-thickness:var(--focus-ring-width)}
code{font-family:var(--font-mono);font-size:var(--font-size-sm)}
.detail{margin-top:var(--space-3);text-align:left;font-size:var(--font-size-sm);line-height:var(--font-leading-sm);color:var(--text-secondary)}
.detail summary{width:fit-content;margin:0 auto;border-radius:var(--radius-sm);cursor:pointer}
.detail summary:focus-visible{outline:var(--hairline) solid var(--border-primary-translucent);outline-offset:var(--focus-ring-offset)}
.detail p{margin:var(--space-2) 0 0;padding:var(--space-2) var(--space-3);max-height:calc(var(--space-8) * 5);overflow:auto;background:var(--bg-chrome);border:var(--hairline) solid var(--border-secondary-translucent);border-radius:var(--radius-lg)}
.actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:var(--space-2);margin:var(--space-5) 0 0}
.status .actions{justify-content:center}
.button{display:inline-flex;align-items:center;justify-content:center;min-height:var(--size-button);padding:var(--button-pad-y) var(--button-pad-x);border:var(--hairline) solid var(--border-primary-translucent);border-radius:var(--radius-md);background:var(--bg-secondary);color:var(--text-primary);font:inherit;font-weight:var(--weight-semibold);text-decoration:none;cursor:pointer;transition:background-color var(--duration) var(--easing)}
.button:hover{background:var(--bg-secondary-hover)}
.button.primary{border-color:transparent;background:var(--bg-primary);color:var(--text-inverted)}
.button.primary:hover{background:var(--bg-primary-hover)}
.button:focus-visible{outline:none;background:var(--bg-secondary-active);color:var(--text-primary)}
.note{margin:var(--space-4) 0 0;font-size:var(--font-size-sm);line-height:var(--font-leading-sm)}
@media (forced-colors:active){.button:focus-visible{outline:var(--focus-ring-width) solid Highlight}}
@media (prefers-reduced-motion:reduce){.button{transition:none}}`;

const PAGE_STYLE = `${WEB_TOKENS}${PARTS}`;

export function webPage(input: { readonly language: PageLanguage; readonly title: string; readonly body: string }): string {
  return [
    "<!doctype html>",
    `<html lang="${input.language}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(input.title)}</title>`,
    `<style>${PAGE_STYLE}</style>`,
    "</head>",
    `<body>${input.body}</body></html>`,
  ].join("");
}

export function pageLanguage(acceptLanguage: string | null | undefined): PageLanguage {
  if (acceptLanguage === undefined || acceptLanguage === null) return "en";
  const ranked = acceptLanguage
    .split(",")
    .map((part, index) => {
      const [tag = "", ...rest] = part.trim().split(";");
      const q = rest.map((item) => item.trim()).find((item) => item.startsWith("q="));
      const weight = q === undefined ? 1 : Number(q.slice(2));
      return { tag: tag.toLowerCase(), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((entry) => entry.tag.length > 0 && entry.weight > 0)
    .sort((left, right) => right.weight - left.weight || left.index - right.index);
  for (const entry of ranked) {
    if (entry.tag === "ko" || entry.tag.startsWith("ko-")) return "ko";
    if (entry.tag === "en" || entry.tag.startsWith("en-")) return "en";
  }
  return "en";
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
