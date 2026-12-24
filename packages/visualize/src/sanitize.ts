import {
  html,
  parseFragment,
  serialize,
  type DefaultTreeAdapterTypes,
} from "parse5";
import { sanitizeCss } from "./css.js";

type ParseChild = DefaultTreeAdapterTypes.ChildNode;
type ParseElement = DefaultTreeAdapterTypes.Element;
type ParseNode = DefaultTreeAdapterTypes.Node;
type OutputElement = DefaultTreeAdapterTypes.Element;
type OutputText = DefaultTreeAdapterTypes.TextNode;
type OutputNode = DefaultTreeAdapterTypes.ChildNode;
type Attribute = DefaultTreeAdapterTypes.Element["attrs"][number];
type Namespace = DefaultTreeAdapterTypes.Element["namespaceURI"];

const ALLOWED_ELEMENTS = [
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
] as const;

const REMOVED_ELEMENTS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "textarea",
  "select",
  "option",
  "button",
  "link",
  "meta",
  "base",
  "img",
  "picture",
  "source",
  "video",
  "audio",
  "canvas",
  "template",
  "noscript",
  "foreignobject",
  "math",
  "annotation-xml",
]);

const ALLOWED_ATTRIBUTES = [
  "class",
  "id",
  "style",
  "width",
  "height",
  "viewBox",
  "preserveAspectRatio",
  "xmlns",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-opacity",
  "opacity",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "points",
  "d",
  "transform",
  "dx",
  "dy",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientUnits",
  "gradientTransform",
  "clipPathUnits",
  "patternUnits",
  "patternTransform",
  "markerWidth",
  "markerHeight",
  "refX",
  "refY",
  "orient",
  "font-size",
  "font-weight",
  "font-family",
  "text-anchor",
  "dominant-baseline",
  "letter-spacing",
  "role",
  "aria-label",
  "aria-labelledby",
  "aria-hidden",
  "title",
] as const;

const DROPPED_ATTRIBUTES = new Set([
  "srcdoc",
  "src",
  "srcset",
  "action",
  "formaction",
  "ping",
  "target",
  "rel",
]);

const XMLNS_VALUES = new Set<string>([html.NS.HTML, html.NS.SVG]);

const ELEMENT_NAMES = new Map<string, string>(
  ALLOWED_ELEMENTS.map((name) => [name.toLowerCase(), name]),
);
const ATTRIBUTE_NAMES = new Map<string, string>(
  ALLOWED_ATTRIBUTES.map((name) => [name.toLowerCase(), name]),
);

interface CleanElement {
  readonly kind: "element";
  readonly tag: string;
  readonly namespace: Namespace;
  readonly attrs: readonly Attribute[];
  readonly children: readonly CleanNode[];
}

interface CleanText {
  readonly kind: "text";
  readonly value: string;
}

interface CleanFragment {
  readonly kind: "fragment";
  readonly children: readonly CleanNode[];
}

type CleanNode = CleanElement | CleanText | CleanFragment;

export interface SanitizedFragment {
  readonly html: string;
  readonly renderable: boolean;
}

function isElement(node: ParseNode): node is ParseElement {
  return "tagName" in node;
}

function compactForUrl(value: string): string {
  let output = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code > 0x20 && code !== 0x7f) output += char;
  }
  return output.toLowerCase();
}

function hasDangerousUrl(value: string): boolean {
  const compact = compactForUrl(value);
  return (
    compact.includes("http://") ||
    compact.includes("https://") ||
    compact.includes("javascript:")
  );
}

function onlyInternalUrlFunctions(value: string): boolean {
  const pattern = /url\s*\(/gi;
  let match = pattern.exec(value);
  if (match === null) return true;
  while (match !== null) {
    const open = match.index + match[0].length;
    const close = value.indexOf(")", open);
    if (close < 0) return false;
    const target = value.slice(open, close).trim();
    if (!target.startsWith("#")) return false;
    match = pattern.exec(value);
  }
  return true;
}

function keepNamespace(value: string): boolean {
  return XMLNS_VALUES.has(value);
}

function safeHref(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("#") && !hasDangerousUrl(trimmed);
}

function sanitizeAttributes(attrs: readonly Attribute[]): Attribute[] {
  const kept: Attribute[] = [];
  for (const attr of attrs) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on")) continue;
    if (DROPPED_ATTRIBUTES.has(name)) continue;
    if (name === "href") {
      if (attr.namespace === html.NS.XLINK || attr.prefix === "xlink") {
        if (!safeHref(attr.value)) continue;
        const xlink: Attribute = {
          name: "href",
          value: attr.value,
          namespace: html.NS.XLINK,
          prefix: "xlink",
        };
        kept.push(xlink);
      } else if (attr.namespace === undefined || attr.namespace === "") {
        if (!safeHref(attr.value)) continue;
        kept.push({ name: "href", value: attr.value });
      }
      continue;
    }
    if (name === "xmlns") {
      if ((attr.prefix ?? "") !== "") continue;
      if (!keepNamespace(attr.value)) continue;
      kept.push({ name: "xmlns", value: attr.value });
      continue;
    }
    if (attr.namespace !== undefined && attr.namespace !== "") continue;
    const canonical = ATTRIBUTE_NAMES.get(name);
    if (canonical === undefined) continue;
    if (canonical === "style") {
      const css = sanitizeCss(attr.value).trim();
      if (css.length > 0) kept.push({ name: "style", value: css });
      continue;
    }
    if (hasDangerousUrl(attr.value)) continue;
    if (!onlyInternalUrlFunctions(attr.value)) continue;
    kept.push({ name: canonical, value: attr.value });
  }
  return kept;
}

function textContent(node: ParseElement): string {
  let text = "";
  for (const child of node.childNodes) {
    if (child.nodeName === "#text") {
      text += (child as DefaultTreeAdapterTypes.TextNode).value;
    } else if (isElement(child)) {
      text += textContent(child);
    }
  }
  return text;
}

function escapeStyleText(css: string): string {
  return css.replace(/</g, "\\3c ");
}

function sanitizeNode(node: ParseChild): CleanNode | null {
  if (node.nodeName === "#text") {
    return { kind: "text", value: (node as DefaultTreeAdapterTypes.TextNode).value };
  }
  if (!isElement(node)) return null;
  const lower = node.tagName.toLowerCase();
  if (REMOVED_ELEMENTS.has(lower)) return null;
  const canonical = ELEMENT_NAMES.get(lower);
  if (canonical === undefined) {
    return { kind: "fragment", children: sanitizeChildren(node.childNodes) };
  }
  if (canonical === "style") {
    return {
      kind: "element",
      tag: "style",
      namespace:
        node.namespaceURI === html.NS.SVG ? html.NS.SVG : html.NS.HTML,
      attrs: sanitizeAttributes(node.attrs),
      children: [
        { kind: "text", value: escapeStyleText(sanitizeCss(textContent(node))) },
      ],
    };
  }
  const namespace =
    node.namespaceURI === html.NS.SVG ? html.NS.SVG : html.NS.HTML;
  return {
    kind: "element",
    tag: canonical,
    namespace,
    attrs: sanitizeAttributes(node.attrs),
    children: sanitizeChildren(node.childNodes),
  };
}

function sanitizeChildren(children: readonly ParseChild[]): CleanNode[] {
  const result: CleanNode[] = [];
  for (const child of children) {
    const clean = sanitizeNode(child);
    if (clean === null) continue;
    if (clean.kind === "fragment") {
      result.push(...clean.children);
    } else {
      result.push(clean);
    }
  }
  return result;
}

function renderable(node: CleanNode): boolean {
  if (node.kind === "text") return node.value.trim().length > 0;
  if (node.kind === "fragment") return node.children.some(renderable);
  return node.tag !== "style";
}

function toParseNode(node: CleanNode, parent: DefaultTreeAdapterTypes.ParentNode): OutputNode {
  if (node.kind === "fragment") {
    throw new Error("fragments are flattened before output");
  }
  if (node.kind === "text") {
    const text: OutputText = { nodeName: "#text", parentNode: parent, value: node.value };
    return text;
  }
  const element: OutputElement = {
    nodeName: node.tag,
    tagName: node.tag,
    attrs: node.attrs.map((attr) => ({ ...attr })),
    namespaceURI: node.namespace,
    parentNode: parent,
    childNodes: [],
  };
  element.childNodes = node.children.map((child) => toParseNode(child, element));
  return element;
}

function buildOutput(children: readonly CleanNode[]): DefaultTreeAdapterTypes.DocumentFragment {
  const fragment: DefaultTreeAdapterTypes.DocumentFragment = {
    nodeName: "#document-fragment",
    childNodes: [],
  };
  fragment.childNodes = children.map((child) => toParseNode(child, fragment));
  return fragment;
}

export function sanitizeHtml(source: string): SanitizedFragment {
  const parsed = parseFragment(source);
  const children = sanitizeChildren(parsed.childNodes);
  const output = buildOutput(children);
  const html = serialize(output).trim();
  return {
    html,
    renderable: children.some(renderable) && html.length > 0,
  };
}
