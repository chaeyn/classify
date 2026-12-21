import { constants, inflateSync } from "node:zlib";
import { DocTextError } from "./errors.js";

const INFLATE_LIMIT = 256 * 1024 * 1024;
const FORM_DEPTH = 3;
const DELIMITERS = new Set(["(", ")", "<", ">", "[", "]", "{", "}", "/", "%"]);

class PdfName {
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }
}

class PdfRef {
  readonly id: number;

  constructor(id: number) {
    this.id = id;
  }
}

class PdfString {
  readonly bytes: Buffer;

  constructor(bytes: Buffer) {
    this.bytes = bytes;
  }
}

class PdfOp {
  readonly op: string;

  constructor(op: string) {
    this.op = op;
  }
}

type PdfDict = Map<string, PdfValue>;
type PdfValue = number | boolean | null | PdfName | PdfRef | PdfString | PdfOp | PdfDict | PdfValue[];

type PdfObject = { readonly value: PdfValue; readonly stream?: Buffer };

type Font = { readonly map: Map<number, string> | null; readonly width: number };

const ARRAY_END = Symbol("array end");
const DICT_END = Symbol("dict end");

function isSpace(char: string | undefined): boolean {
  return char === " " || char === "\n" || char === "\r" || char === "\t" || char === "\f" || char === "\0";
}

class Lexer {
  readonly src: string;
  pos: number;

  constructor(src: string, start = 0) {
    this.src = src;
    this.pos = start;
  }

  next(): PdfValue | undefined {
    const token = this.token();
    if (token === ARRAY_END || token === DICT_END) return undefined;
    return token;
  }

  skipSpace(): void {
    for (;;) {
      const char = this.src[this.pos];
      if (isSpace(char)) {
        this.pos += 1;
        continue;
      }
      if (char === "%") {
        while (this.pos < this.src.length && this.src[this.pos] !== "\n" && this.src[this.pos] !== "\r") this.pos += 1;
        continue;
      }
      return;
    }
  }

  private token(): PdfValue | typeof ARRAY_END | typeof DICT_END | undefined {
    this.skipSpace();
    if (this.pos >= this.src.length) return undefined;
    const char = this.src[this.pos] ?? "";
    if (char === "/") return this.name();
    if (char === "(") return this.literal();
    if (char === "<") {
      if (this.src[this.pos + 1] === "<") {
        this.pos += 2;
        return this.dict();
      }
      return this.hex();
    }
    if (char === ">" && this.src[this.pos + 1] === ">") {
      this.pos += 2;
      return DICT_END;
    }
    if (char === "[") {
      this.pos += 1;
      return this.array();
    }
    if (char === "]") {
      this.pos += 1;
      return ARRAY_END;
    }
    if (/[0-9+\-.]/.test(char)) return this.number();
    return this.keyword();
  }

  private regular(): string {
    const start = this.pos;
    while (this.pos < this.src.length) {
      const char = this.src[this.pos];
      if (isSpace(char) || (char !== undefined && DELIMITERS.has(char))) break;
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private name(): PdfName {
    this.pos += 1;
    return new PdfName(this.regular().replace(/#([0-9a-fA-F]{2})/g, (_found, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))));
  }

  private number(): PdfValue {
    const word = this.regular();
    const value = Number(word);
    if (!Number.isFinite(value)) return new PdfOp(word);
    if (/^\d+$/.test(word)) {
      const ref = /\s+(\d+)\s+R(?![^\s()<>[\]{}/%])/y;
      ref.lastIndex = this.pos;
      if (ref.exec(this.src) !== null) {
        this.pos = ref.lastIndex;
        return new PdfRef(value);
      }
    }
    return value;
  }

  private keyword(): PdfValue {
    const word = this.regular();
    if (word.length === 0) {
      this.pos += 1;
      return new PdfOp(this.src[this.pos - 1] ?? "");
    }
    if (word === "true") return true;
    if (word === "false") return false;
    if (word === "null") return null;
    return new PdfOp(word);
  }

  private literal(): PdfString {
    this.pos += 1;
    const bytes: number[] = [];
    let depth = 1;
    while (this.pos < this.src.length) {
      const char = this.src[this.pos] ?? "";
      this.pos += 1;
      if (char === "\\") {
        const next = this.src[this.pos] ?? "";
        this.pos += 1;
        const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
        if (escapes[next] !== undefined) bytes.push(escapes[next]);
        else if (/[0-7]/.test(next)) {
          let digits = next;
          while (digits.length < 3 && /[0-7]/.test(this.src[this.pos] ?? "")) {
            digits += this.src[this.pos] ?? "";
            this.pos += 1;
          }
          bytes.push(Number.parseInt(digits, 8) & 0xff);
        } else if (next === "\r") {
          if (this.src[this.pos] === "\n") this.pos += 1;
        } else if (next !== "\n") bytes.push(next.charCodeAt(0) & 0xff);
        continue;
      }
      if (char === "(") depth += 1;
      if (char === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
      bytes.push(char.charCodeAt(0) & 0xff);
    }
    return new PdfString(Buffer.from(bytes));
  }

  private hex(): PdfString {
    this.pos += 1;
    const end = this.src.indexOf(">", this.pos);
    const stop = end === -1 ? this.src.length : end;
    let digits = this.src.slice(this.pos, stop).replace(/[^0-9a-fA-F]/g, "");
    this.pos = stop + 1;
    if (digits.length % 2 === 1) digits += "0";
    return new PdfString(Buffer.from(digits, "hex"));
  }

  private array(): PdfValue[] {
    const items: PdfValue[] = [];
    for (;;) {
      const token = this.token();
      if (token === undefined || token === ARRAY_END) return items;
      if (token === DICT_END) continue;
      items.push(token);
    }
  }

  private dict(): PdfDict {
    const map: PdfDict = new Map();
    for (;;) {
      const key = this.token();
      if (key === undefined || key === DICT_END) return map;
      if (!(key instanceof PdfName)) continue;
      const value = this.token();
      if (value === undefined || value === DICT_END) return map;
      if (value === ARRAY_END) continue;
      map.set(key.name, value);
    }
  }
}

function isDict(value: PdfValue | undefined): value is PdfDict {
  return value instanceof Map;
}

class PdfFile {
  private readonly src: string;
  private readonly objects = new Map<number, PdfObject>();

  constructor(bytes: Uint8Array) {
    this.src = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
    this.readObjects();
    this.readObjectStreams();
  }

  encrypted(): boolean {
    return /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(this.src);
  }

  resolve(value: PdfValue | undefined, depth = 0): PdfValue | undefined {
    if (value instanceof PdfRef && depth < 16) return this.resolve(this.objects.get(value.id)?.value, depth + 1);
    return value;
  }

  dict(value: PdfValue | undefined): PdfDict | undefined {
    const resolved = this.resolve(value);
    return isDict(resolved) ? resolved : undefined;
  }

  stream(value: PdfValue | undefined): Buffer | null {
    if (!(value instanceof PdfRef)) return null;
    const object = this.objects.get(value.id);
    if (object?.stream === undefined || !isDict(object.value)) return null;
    return this.decode(object.value, object.stream);
  }

  pages(): PdfDict[] {
    const roots = [...this.src.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)];
    const root = roots.at(-1);
    const catalog = root === undefined ? undefined : this.dict(new PdfRef(Number(root[1])));
    const found: PdfDict[] = [];
    if (catalog !== undefined) this.walkPages(catalog.get("Pages"), undefined, found, new Set());
    if (found.length > 0) return found;
    return [...this.objects.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, item]) => item.value)
      .filter((value): value is PdfDict => isDict(value) && nameOf(value.get("Type")) === "Page");
  }

  private walkPages(node: PdfValue | undefined, inherited: PdfValue | undefined, found: PdfDict[], seen: Set<number>): void {
    if (node instanceof PdfRef) {
      if (seen.has(node.id)) return;
      seen.add(node.id);
    }
    const dict = this.dict(node);
    if (dict === undefined) return;
    const resources = dict.get("Resources") ?? inherited;
    const kids = this.resolve(dict.get("Kids"));
    if (Array.isArray(kids)) {
      for (const kid of kids) this.walkPages(kid, resources, found, seen);
      return;
    }
    const page = new Map(dict);
    if (resources !== undefined) page.set("Resources", resources);
    found.push(page);
  }

  decode(dict: PdfDict, raw: Buffer): Buffer | null {
    const filter = this.resolve(dict.get("Filter"));
    const filters = Array.isArray(filter) ? filter.map((item) => nameOf(item)) : filter === undefined ? [] : [nameOf(filter)];
    let data = raw;
    for (const name of filters) {
      if (name !== "FlateDecode" && name !== "Fl") return null;
      data = inflate(data);
    }
    return data;
  }

  private readObjects(): void {
    for (const match of this.src.matchAll(/(\d+)\s+\d+\s+obj\b/g)) {
      const lexer = new Lexer(this.src, match.index + match[0].length);
      const value = lexer.next();
      if (value === undefined) continue;
      lexer.skipSpace();
      let stream: Buffer | undefined;
      if (isDict(value) && this.src.startsWith("stream", lexer.pos)) {
        let start = lexer.pos + "stream".length;
        if (this.src[start] === "\r") start += 1;
        if (this.src[start] === "\n") start += 1;
        const length = value.get("Length");
        let end = typeof length === "number" ? start + length : -1;
        if (end < 0 || !/^\s*endstream/.test(this.src.slice(end, end + 32))) {
          end = this.src.indexOf("endstream", start);
          if (end === -1) continue;
          while (end > start && (this.src[end - 1] === "\n" || this.src[end - 1] === "\r")) end -= 1;
        }
        stream = Buffer.from(this.src.slice(start, end), "latin1");
      }
      this.objects.set(Number(match[1]), stream === undefined ? { value } : { value, stream });
    }
  }

  private readObjectStreams(): void {
    for (const object of [...this.objects.values()]) {
      if (!isDict(object.value) || nameOf(object.value.get("Type")) !== "ObjStm" || object.stream === undefined) continue;
      const data = this.decode(object.value, object.stream);
      const count = this.resolve(object.value.get("N"));
      const first = this.resolve(object.value.get("First"));
      if (data === null || typeof count !== "number" || typeof first !== "number") continue;
      const text = data.toString("latin1");
      const header = new Lexer(text);
      const pairs: [number, number][] = [];
      for (let index = 0; index < count; index += 1) {
        const id = header.next();
        const offset = header.next();
        if (typeof id !== "number" || typeof offset !== "number") break;
        pairs.push([id, offset]);
      }
      for (const [id, offset] of pairs) {
        if (this.objects.has(id)) continue;
        const value = new Lexer(text, first + offset).next();
        if (value !== undefined) this.objects.set(id, { value });
      }
    }
  }
}

function nameOf(value: PdfValue | undefined): string | undefined {
  return value instanceof PdfName ? value.name : undefined;
}

function inflate(data: Buffer): Buffer {
  try {
    return inflateSync(data, { maxOutputLength: INFLATE_LIMIT });
  } catch {
    try {
      return inflateSync(data, { maxOutputLength: INFLATE_LIMIT, finishFlush: constants.Z_SYNC_FLUSH });
    } catch {
      return Buffer.alloc(0);
    }
  }
}

function utf16be(hex: string): string {
  const bytes = Buffer.from(hex, "hex");
  let out = "";
  for (let index = 0; index + 1 < bytes.length; index += 2) out += String.fromCharCode((bytes[index] ?? 0) * 256 + (bytes[index + 1] ?? 0));
  return out;
}

export function parseCMap(text: string): Font {
  const map = new Map<number, string>();
  let width = 0;
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const range of (block[1] ?? "").matchAll(/<([0-9a-fA-F]+)>/g)) width = Math.max(width, Math.ceil((range[1] ?? "").length / 2));
  }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      const source = pair[1] ?? "";
      width = Math.max(width, Math.ceil(source.length / 2));
      map.set(Number.parseInt(source, 16), utf16be(pair[2] ?? ""));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of (block[1] ?? "").matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const low = Number.parseInt(range[1] ?? "0", 16);
      const high = Math.min(Number.parseInt(range[2] ?? "0", 16), low + 65535);
      width = Math.max(width, Math.ceil((range[1] ?? "").length / 2));
      const target = range[3] ?? "";
      if (target.startsWith("[")) {
        const items = [...target.matchAll(/<([0-9a-fA-F]*)>/g)].map((item) => utf16be(item[1] ?? ""));
        items.forEach((item, index) => {
          if (low + index <= high) map.set(low + index, item);
        });
        continue;
      }
      const base = target.slice(1, -1);
      const prefix = utf16be(base.slice(0, -4));
      const last = Number.parseInt(base.slice(-4) || "0", 16);
      for (let code = low; code <= high; code += 1) map.set(code, prefix + String.fromCharCode(last + (code - low)));
    }
  }
  return { map, width: width === 0 ? 1 : width };
}

function fontsOf(file: PdfFile, resources: PdfDict | undefined): Map<string, Font> {
  const fonts = new Map<string, Font>();
  const dict = file.dict(resources?.get("Font"));
  if (dict === undefined) return fonts;
  for (const [name, ref] of dict) {
    const font = file.dict(ref);
    const cmap = font === undefined ? null : file.stream(font.get("ToUnicode"));
    if (cmap !== null) {
      fonts.set(name, parseCMap(cmap.toString("latin1")));
      continue;
    }
    const encoding = nameOf(file.resolve(font?.get("Encoding")));
    const subtype = nameOf(font?.get("Subtype"));
    fonts.set(name, { map: null, width: encoding?.startsWith("Identity") === true || subtype === "Type0" ? 2 : 1 });
  }
  return fonts;
}

function decodeText(bytes: Buffer, font: Font | undefined): string {
  if (font === undefined || font.map === null) {
    if (font !== undefined && font.width === 2) return "";
    return bytes.toString("latin1");
  }
  let out = "";
  for (let index = 0; index + font.width <= bytes.length; index += font.width) {
    let code = 0;
    for (let step = 0; step < font.width; step += 1) code = code * 256 + (bytes[index + step] ?? 0);
    out += font.map.get(code) ?? "";
  }
  return out;
}

function contentText(file: PdfFile, content: Buffer, resources: PdfDict | undefined, depth: number): string {
  const fonts = fontsOf(file, resources);
  const xobjects = file.dict(resources?.get("XObject"));
  const lexer = new Lexer(content.toString("latin1"));
  let out = "";
  let operands: PdfValue[] = [];
  let font: Font | undefined;
  let y = 0;
  let shownY: number | null = null;
  const newline = () => {
    if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  };
  let gap = false;
  const show = (text: string) => {
    if (shownY !== null && Math.abs(y - shownY) > 0.5) newline();
    else if (gap && out.length > 0 && !/\s$/.test(out) && !/^\s/.test(text)) out += " ";
    gap = false;
    shownY = y;
    out += text;
  };
  for (;;) {
    const token = lexer.next();
    if (token === undefined) break;
    if (!(token instanceof PdfOp)) {
      operands.push(token);
      continue;
    }
    const op = token.op;
    if (op === "BI") {
      const end = lexer.src.indexOf("EI", lexer.pos);
      lexer.pos = end === -1 ? lexer.src.length : end + 2;
    } else if (op === "Tf") {
      const name = nameOf(operands[0]);
      font = name === undefined ? undefined : fonts.get(name);
    } else if (op === "Tj") {
      const value = operands[0];
      if (value instanceof PdfString) show(decodeText(value.bytes, font));
    } else if (op === "'" || op === '"') {
      newline();
      const value = operands.at(-1);
      if (value instanceof PdfString) show(decodeText(value.bytes, font));
    } else if (op === "TJ") {
      const items = operands[0];
      if (Array.isArray(items)) {
        let text = "";
        for (const item of items) {
          if (item instanceof PdfString) text += decodeText(item.bytes, font);
          else if (typeof item === "number" && item < -180 && !text.endsWith(" ")) text += " ";
        }
        show(text);
      }
    } else if (op === "BT") {
      y = 0;
    } else if (op === "Td" || op === "TD") {
      const tx = operands[0];
      const ty = operands[1];
      if (typeof ty === "number") y += ty;
      if (typeof tx === "number" && tx > 0.5 && typeof ty === "number" && Math.abs(ty) <= 0.5) gap = true;
    } else if (op === "T*") {
      newline();
    } else if (op === "Tm") {
      const ty = operands[5];
      if (typeof ty === "number") {
        if (Math.abs(ty - y) <= 0.5) gap = true;
        y = ty;
      }
    } else if (op === "Do" && depth < FORM_DEPTH) {
      const name = nameOf(operands[0]);
      const ref = name === undefined ? undefined : xobjects?.get(name);
      const form = file.dict(ref);
      if (form !== undefined && nameOf(form.get("Subtype")) === "Form") {
        const data = file.stream(ref);
        const inner = file.dict(form.get("Resources")) ?? resources;
        if (data !== null) {
          newline();
          out += contentText(file, data, inner, depth + 1);
          newline();
        }
      }
    }
    operands = [];
  }
  return out;
}

export function isPdf(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.subarray(0, 1024)).toString("latin1").includes("%PDF-");
}

export function pdfText(bytes: Uint8Array): string {
  const file = new PdfFile(bytes);
  if (file.encrypted()) throw new DocTextError("the PDF is encrypted");
  const pages: string[] = [];
  for (const page of file.pages()) {
    const resources = file.dict(page.get("Resources"));
    const contents = file.resolve(page.get("Contents"));
    const refs = Array.isArray(contents) ? contents : [page.get("Contents")];
    const data = Buffer.concat(
      refs.map((ref) => file.stream(ref)).filter((item): item is Buffer => item !== null).flatMap((item) => [item, Buffer.from("\n")]),
    );
    pages.push(contentText(file, data, resources, 0).replace(/[ \t]+\n/g, "\n").trim());
  }
  const text = pages.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.replace(/\s/g, "").length === 0) {
    throw new DocTextError("the PDF has no text Classify can read: it may be a scan, or its fonts have no text map");
  }
  return text;
}
