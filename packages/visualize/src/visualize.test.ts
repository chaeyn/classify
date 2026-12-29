import { parseFragment } from "parse5";
import { describe, expect, it } from "vitest";
import {
  buildVisualizeDocument,
  isVisualizeLanguage,
  prepareVisualize,
  VISUALIZE_MAX_BYTES,
  type VisualizePalette,
} from "./index.js";

const DARK: VisualizePalette = {
  card: "#1c1c1e",
  card2: "#2c2c2e",
  fg: "#ffffff",
  muted: "#a1a1a6",
  border: "#3a3a3c",
  accent: "#0a84ff",
  good: "#30d158",
  warn: "#ffd60a",
  bad: "#ff453a",
  font: "system-ui, sans-serif",
  fontSize: "14px",
};

const LIGHT: VisualizePalette = {
  card: "#ffffff",
  card2: "#f2f2f7",
  fg: "#1c1c1e",
  muted: "#6c6c70",
  border: "#d1d1d6",
  accent: "#007aff",
  good: "#248a3d",
  warn: "#b25000",
  bad: "#d70015",
  font: "system-ui, sans-serif",
  fontSize: "15px",
};

const BASE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";
const BASE_CSS =
  "*{box-sizing:border-box} html,body{margin:0;padding:0;background:transparent} body{font-family:var(--viz-font);font-size:var(--viz-font-size);line-height:1.45;color:var(--viz-fg);overflow-wrap:anywhere} svg{max-width:100%;height:auto}";

function htmlResult(body: string, palette = DARK): string {
  const result = prepareVisualize(body, palette);
  if (!("html" in result)) throw new Error(`expected html, got ${result.fallback}`);
  return result.html;
}

function bodyOf(document: string): string {
  const start = document.indexOf("<body>");
  const end = document.lastIndexOf("</body>");
  return document.slice(start + "<body>".length, end);
}

describe("isVisualizeLanguage", () => {
  it("matches visualize after trimming and ignoring case", () => {
    expect(isVisualizeLanguage("visualize")).toBe(true);
    expect(isVisualizeLanguage("  Visualize  ")).toBe(true);
    expect(isVisualizeLanguage("VISUALIZE")).toBe(true);
  });

  it("rejects other languages, empty info, and extra info", () => {
    expect(isVisualizeLanguage("html")).toBe(false);
    expect(isVisualizeLanguage("")).toBe(false);
    expect(isVisualizeLanguage("visualize foo")).toBe(false);
    expect(isVisualizeLanguage("visualize-html")).toBe(false);
  });
});

describe("fallbacks", () => {
  it("returns empty for blank or whitespace bodies", () => {
    expect(prepareVisualize("", DARK)).toEqual({ fallback: "empty" });
    expect(prepareVisualize("   \n\t ", DARK)).toEqual({ fallback: "empty" });
  });

  it("returns empty when nothing renderable survives sanitizing", () => {
    expect(prepareVisualize("<script>alert(1)</script>", DARK)).toEqual({ fallback: "empty" });
    expect(prepareVisualize("<!-- only a comment -->", DARK)).toEqual({ fallback: "empty" });
    expect(prepareVisualize("<style>.x{color:red}</style>", DARK)).toEqual({ fallback: "empty" });
    expect(
      prepareVisualize(
        "<form><input value=x><button>go</button></form><iframe src=x></iframe>",
        DARK,
      ),
    ).toEqual({ fallback: "empty" });
  });

  it("returns too-large over 64 KiB of UTF-8 bytes", () => {
    const over = `<div>${"a".repeat(VISUALIZE_MAX_BYTES)}</div>`;
    expect(prepareVisualize(over, DARK)).toEqual({ fallback: "too-large" });
    const multibyte = `<div>${"가".repeat(Math.ceil(VISUALIZE_MAX_BYTES / 3))}</div>`;
    expect(prepareVisualize(multibyte, DARK)).toEqual({ fallback: "too-large" });
  });

  it("accepts a body under the limit after trimming", () => {
    const body = `  <div>${"a".repeat(VISUALIZE_MAX_BYTES - 20)}</div>\n`;
    const result = prepareVisualize(body, DARK);
    expect("html" in result).toBe(true);
  });

  it("does not throw on malformed HTML", () => {
    expect(() => prepareVisualize("<div><span><b>oops</div></span>", DARK)).not.toThrow();
    expect(() => prepareVisualize("<svg><path d='M0 0'>", DARK)).not.toThrow();
    expect(() => prepareVisualize("<<<>>>", DARK)).not.toThrow();
  });

  it("passes an optional script nonce to the wrapper document", () => {
    const plain = prepareVisualize("<div>ok</div>", DARK);
    if (!("html" in plain)) throw new Error("expected html");
    expect(plain.html).toContain("script-src 'none'");
    expect(plain.html).not.toContain("<script");
    const mobile = prepareVisualize("<div>ok</div>", DARK, "mobile-nonce-1");
    if (!("html" in mobile)) throw new Error("expected html");
    expect(mobile.html).toContain("script-src 'nonce-mobile-nonce-1'");
    expect(mobile.html).toContain('<script nonce="mobile-nonce-1">');
    expect(mobile.html).toContain("viz-height");
    expect(mobile.html).not.toContain("script-src 'none'");
  });
});

describe("sanitizer", () => {
  it("keeps allowlisted elements and attributes", () => {
    const html = htmlResult(
      '<section class="a" id="b"><h2>Title</h2><table><thead><tr><th scope="col">H</th></tr></thead><tbody><tr><td>X</td></tr></tbody></table><svg viewBox="0 0 10 10" role="img" aria-label="Chart"><rect x="1" y="2" width="3" height="4" fill="#fff"></rect><text x="1" y="9">Hi</text></svg></section>',
    );
    expect(html).toContain('<section class="a" id="b">');
    expect(html).toContain("<h2>Title</h2>");
    expect(html).toContain("<table>");
    expect(html).toContain('<svg viewBox="0 0 10 10" role="img" aria-label="Chart">');
    expect(html).toContain('<rect x="1" y="2" width="3" height="4" fill="#fff">');
    expect(html).not.toContain("scope=");
  });

  it("drops script, event handlers, forms, media, links, frames, foreignObject, and math with content", () => {
    const html = htmlResult(
      '<script>SECRET_SCRIPT</script><div onclick="steal()" onmouseover="x()">keep</div><form><input value="SECRET_INPUT"><textarea>t</textarea><select><option>o</option></select><button>SECRET_BUTTON</button></form><a href="https://example.com">link text</a><img src="x" onerror="y"><picture><source srcset="x"></picture><video>v</video><audio>a</audio><canvas>c</canvas><object>o</object><embed src="e"><iframe src="https://example.com">SECRET_FRAME</iframe><svg><foreignObject><div>SECRET_FOREIGN</div></foreignObject></svg><math><mi>SECRET_MATH</mi></math><p>visible</p>',
    );
    for (const secret of [
      "SECRET_SCRIPT",
      "SECRET_INPUT",
      "SECRET_BUTTON",
      "SECRET_FRAME",
      "SECRET_FOREIGN",
      "SECRET_MATH",
      "onclick",
      "onmouseover",
      "onerror",
      "steal()",
    ]) {
      expect(html, secret).not.toContain(secret);
    }
    expect(html).not.toMatch(/<(?:script|form|input|button|img|iframe|video|audio|canvas|object|embed|foreignObject|math|a)\b/i);
    expect(html).toContain("<p>visible</p>");
    expect(html).toContain("link text");
    expect(html).toContain("keep");
  });

  it("unwraps harmless unknown tags and drops comments", () => {
    const html = htmlResult("<custom-card><span data-x='1'>Hi</span><!-- note --></custom-card>");
    expect(html).not.toContain("custom-card");
    expect(html).not.toContain("data-x");
    expect(html).not.toContain("note");
    expect(html).toContain("<span>Hi</span>");
  });

  it("keeps internal # references and drops other hrefs and external urls", () => {
    const html = htmlResult(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"></stop></linearGradient></defs><use href="#g"></use><use xlink:href="#g"></use><use href="https://example.com/x"></use><use xlink:href="javascript:alert(1)"></use><rect width="1" height="1" fill="url(#g)"></rect><rect width="1" height="1" fill="url(https://example.com/x)"></rect></svg>',
    );
    expect(html).toContain('href="#g"');
    expect(html).toContain('xlink:href="#g"');
    expect(html).toContain('fill="url(#g)"');
    expect(html).not.toContain("example.com");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("xmlns:xlink");
  });

  it("strips dangerous CSS from style elements and attributes, including escapes", () => {
    const html = htmlResult(
      '<style>@import url("https://example.com/a.css"); @charset "utf-8"; @namespace svg url(http://www.w3.org/2000/svg); body { background: url(https://example.com/x); width: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(x.xml); } .u\\72l\\28x) {} @im\\70 ort "x";</style><div style="background:url(https://example.com/y); color: red">x</div>',
    );
    const lower = html.toLowerCase();
    for (const bad of [
      "@import",
      "@charset",
      "@namespace",
      "url(",
      "expression(",
      "behavior",
      "-moz-binding",
      "example.com",
      "javascript:",
      "alert(1)",
      "x.htc",
    ]) {
      expect(lower, bad).not.toContain(bad);
    }
    expect(html).toContain("color: red");
  });

  it("re-serializes escaped text and attribute values", () => {
    const html = htmlResult('<div title="&quot;><script>alert(1)</script>" class="x&amp;y">a &lt; b &amp; c</div>');
    expect(html).toContain("&lt;");
    expect(html).toContain("&amp;");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain(">a &lt; b &amp; c<");
  });

  it("output re-parses to only allowlisted elements and attributes", () => {
    const source =
      '<div class="x" onclick="y" data-hack="1"><script>alert(1)</script><custom><p style="color:red; background:url(https://example.com)">ok</p></custom><svg viewBox="0 0 4 4"><use href="#a"></use><use xlink:href="https://example.com"></use><foreignObject><img src=x></foreignObject></svg></div>';
    const result = prepareVisualize(source, DARK);
    if (!("html" in result)) throw new Error("expected html");
    const body = parseFragment(bodyOf(result.html));
    const walk = (nodes: readonly typeof body.childNodes[number][]): void => {
      for (const node of nodes) {
        if (!("tagName" in node)) continue;
        expect(
          [
            "section",
            "header",
            "footer",
            "main",
            "article",
            "div",
            "span",
            "p",
            "br",
            "hr",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "strong",
            "em",
            "b",
            "i",
            "u",
            "s",
            "small",
            "sub",
            "sup",
            "mark",
            "ul",
            "ol",
            "li",
            "dl",
            "dt",
            "dd",
            "table",
            "caption",
            "thead",
            "tbody",
            "tfoot",
            "tr",
            "th",
            "td",
            "code",
            "pre",
            "figure",
            "figcaption",
            "style",
            "svg",
            "g",
            "path",
            "rect",
            "circle",
            "ellipse",
            "line",
            "polyline",
            "polygon",
            "text",
            "tspan",
            "defs",
            "linearGradient",
            "radialGradient",
            "stop",
            "clipPath",
            "mask",
            "pattern",
            "marker",
            "symbol",
            "use",
            "title",
            "desc",
          ].map((name) => name.toLowerCase()),
          node.tagName,
        ).toContain(node.tagName.toLowerCase());
        for (const attr of node.attrs) {
          expect(attr.name.toLowerCase().startsWith("on")).toBe(false);
          expect(["src", "srcdoc", "srcset", "action", "formaction", "ping", "target", "rel"]).not.toContain(
            attr.name.toLowerCase(),
          );
        }
        walk(node.childNodes);
      }
    };
    walk(body.childNodes);
  });
});

describe("wrapper document", () => {
  it("defines the CSP, base CSS, and palette variables without a script", () => {
    const html = htmlResult('<div class="flow">Build</div>', DARK);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${BASE_CSP}">`,
    );
    expect(html).toContain(BASE_CSS);
    for (const variable of [
      "--viz-card:#1c1c1e",
      "--viz-card-2:#2c2c2e",
      "--viz-fg:#ffffff",
      "--viz-muted:#a1a1a6",
      "--viz-border:#3a3a3c",
      "--viz-accent:#0a84ff",
      "--viz-good:#30d158",
      "--viz-warn:#ffd60a",
      "--viz-bad:#ff453a",
      "--viz-font:system-ui, sans-serif",
      "--viz-font-size:14px",
    ]) {
      expect(html, variable).toContain(variable);
    }
    expect(html).toContain('<body><div class="flow">Build</div></body>');
    expect(html).not.toContain("<script");
  });

  it("emits valid CSS and matching color-scheme for both dark and light palettes", () => {
    const dark = htmlResult("<div>x</div>", DARK);
    const light = htmlResult("<div>x</div>", LIGHT);
    expect(dark).toContain("--viz-card:#1c1c1e");
    expect(dark).toContain('<meta name="color-scheme" content="dark">');
    expect(dark).toContain("color-scheme:dark}");
    expect(light).toContain("--viz-card:#ffffff");
    expect(light).toContain("--viz-fg:#1c1c1e");
    expect(light).toContain("--viz-font-size:15px");
    expect(light).toContain('<meta name="color-scheme" content="light">');
    expect(light).toContain("color-scheme:light}");
  });

  it("honors explicit palette.colorScheme and falls back safely when omitted or invalid", () => {
    const forcedLight = htmlResult("<div>x</div>", { ...DARK, colorScheme: "light" });
    const forcedDark = htmlResult("<div>x</div>", { ...LIGHT, colorScheme: "dark" });
    const invalidScheme = htmlResult("<div>x</div>", {
      ...LIGHT,
      colorScheme: 'dark"><script>alert(1)</script>' as unknown as "dark",
    });
    expect(forcedLight).toContain('<meta name="color-scheme" content="light">');
    expect(forcedLight).toContain("color-scheme:light}");
    expect(forcedDark).toContain('<meta name="color-scheme" content="dark">');
    expect(forcedDark).toContain("color-scheme:dark}");
    expect(invalidScheme).toContain('<meta name="color-scheme" content="light">');
    expect(invalidScheme).toContain("color-scheme:light}");
    expect(invalidScheme).not.toContain("<script");
  });

  it("infers color-scheme from rgb, hsl, and translucent card palettes", () => {
    const rgbDark = htmlResult("<div>x</div>", { ...DARK, card: "rgb(24, 24, 27)", fg: "rgb(244 244 245)" });
    const rgbLight = htmlResult("<div>x</div>", { ...LIGHT, card: "rgb(250, 250, 250)", fg: "rgb(17, 17, 17)" });
    const hslLight = htmlResult("<div>x</div>", { ...LIGHT, card: "hsl(0 0% 98%)", fg: "hsl(240, 10%, 10%)" });
    const translucentDark = htmlResult("<div>x</div>", {
      ...DARK,
      card: "rgba(255, 255, 255, 0.04)",
      fg: "#f4f4f5",
    });
    const unparseable = htmlResult("<div>x</div>", { ...DARK, card: "not-a-color", fg: "also-not-a-color" });
    expect(rgbDark).toContain("color-scheme:dark}");
    expect(rgbLight).toContain("color-scheme:light}");
    expect(hslLight).toContain("color-scheme:light}");
    expect(translucentDark).toContain("color-scheme:dark}");
    expect(unparseable).toContain("color-scheme:dark}");
  });

  it("normalizes palette values so they cannot inject CSS", () => {
    const injected: VisualizePalette = {
      ...DARK,
      card: 'red; } body { background: url(javascript:alert(1)) } "',
      fg: "blue\n</style><script>alert(1)</script>",
      font: "'Evil'; } * { display:none } /*",
    };
    const html = buildVisualizeDocument("<div>ok</div>", injected);
    expect(html.match(/:root\{/g)).toHaveLength(1);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("display:none");
    expect(html).not.toContain("/*");
    expect(html.match(/<\/style>/g)).toHaveLength(1);
    expect(html).toContain("<div>ok</div>");
  });

  it("does not let content override the root palette variables", () => {
    const html = htmlResult('<div style="--viz-card:red">x</div><style>:root{--viz-card:green}</style>', DARK);
    expect(html).toContain("--viz-card:#1c1c1e");
    expect(html).toContain("--viz-card:green");
  });

  it("adds a nonce-scoped height script when scriptNonce is set", () => {
    const html = buildVisualizeDocument("<div>ok</div>", DARK, "abc123");
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).not.toContain("script-src 'none'");
    expect(html).toContain('<script nonce="abc123">');
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain("ReactNativeWebView");
    expect(html).toContain("viz-height");
    expect(html).toContain("ResizeObserver");
    expect(html).toContain("Math.max(document.documentElement.scrollHeight,document.body.scrollHeight)");
    expect(html).toContain(
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; script-src 'nonce-abc123'; connect-src 'none'; form-action 'none'; base-uri 'none'",
    );
  });

  it("sanitizes a nonce that tries to inject CSP sources", () => {
    const html = buildVisualizeDocument("<div>ok</div>", DARK, `x' 'unsafe-inline; script-src *`);
    const match = /script-src ([^;]+);/.exec(html);
    expect(match?.[1]).toBe("'nonce-xunsafe-inlinescript-src'");
    expect(html).toContain('<script nonce="xunsafe-inlinescript-src">');
    expect(html).not.toContain("script-src *");
  });

  it("sanitizes fragments passed directly to buildVisualizeDocument", () => {
    const html = buildVisualizeDocument("<div onclick=x>ok</div><script>bad()</script>", DARK);
    expect(html).toContain("<div>ok</div>");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("bad()");
  });

  it("keeps a style element inside the sanitized body", () => {
    const html = htmlResult("<div class='a'>x</div><style>.a { color: var(--viz-fg); }</style>");
    expect(html).toContain("<style>.a { color: var(--viz-fg); }</style>");
    expect(bodyOf(html)).toContain("<style>");
  });

  it("protects against closing the style element through sanitizer joining", () => {
    const html = htmlResult("<style></sty@import;le><script>alert(1)</script></style><div>x</div>");
    expect(html.match(/<\/style>/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).not.toContain("</style><script");
    const reparsed = parseFragment(bodyOf(html));
    expect(reparsed.childNodes.some((node) => "tagName" in node && node.tagName === "script")).toBe(
      false,
    );
  });
});
