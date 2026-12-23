import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { ATTACHMENT_MAX_BYTES, nfc } from "@chaeyn/classify-protocol";
import { openDatabase } from "../../db/database.js";
import { dataPaths } from "../../daemon/paths.js";
import { overLimitText, storeStream } from "../../media/store.js";
import { typeForName } from "../../media/send.js";
import { loadYaml, yaml } from "../../lazy/yaml.js";
import { internalLinkCount, sourceLink } from "./links.js";
import { plainText } from "./plaintext.js";
import type { AttachmentFailure, ConvertedDocument, DocumentImportReader, ImportCounts, MissingItem, SkippedItem } from "./types.js";

export const UNLINKED_TITLE = "Vault files not linked from any document";

const ATTACHMENT_CAP = 100;
const SOURCE_ID_CAP = 512;
const PAGE_READ_LIMIT_BYTES = 100 * 1024 * 1024;

export interface VaultMedia {
  readonly name: string;
  readonly type: string;
  readonly source: string;
  readonly hash: string;
}

export interface ObsidianVault {
  readonly reader: DocumentImportReader;
  readonly media: readonly VaultMedia[];
}

interface VaultFolder {
  readonly path: string;
  readonly name: string;
  readonly mtime: string;
}

interface VaultAsset {
  readonly path: string;
  readonly base: string;
  readonly title: string;
  readonly kind: "markdown" | "image" | "file";
  readonly hash: string;
  readonly source: string;
  readonly mtime: string;
  readonly body: string;
  readonly props: Record<string, unknown>;
  readonly aliases: readonly string[];
}

interface AmbiguousName {
  name: string;
  chosen: string;
  others: readonly string[];
  count: number;
}

interface VaultIndex {
  readonly files: ReadonlyMap<string, VaultAsset>;
  readonly names: ReadonlyMap<string, readonly string[]>;
  readonly aliases: ReadonlyMap<string, readonly string[]>;
  readonly referenced: Set<string>;
  readonly broken: Set<string>;
  readonly ambiguous: Map<string, AmbiguousName>;
  blockLinks: number;
}

interface BuiltVault {
  readonly documents: readonly ConvertedDocument[];
  readonly counts: ImportCounts;
  readonly skipped: readonly SkippedItem[];
  readonly missing: readonly MissingItem[];
  readonly failures: readonly AttachmentFailure[];
  readonly broken: readonly string[];
  readonly media: readonly VaultMedia[];
}

type SkipRule = ".obsidian" | ".trash" | "hidden" | "symlink";

export async function readObsidianVault(from: string, label: string): Promise<ObsidianVault> {
  await loadYaml();
  const built = await loadVault(from);
  return { reader: readerOf(label, built), media: built.media };
}

export async function storeVaultMedia(dataDir: string, media: readonly VaultMedia[], now: string): Promise<void> {
  const database = dataPaths(dataDir).databasePath;
  if (!existsSync(database) || media.length === 0) return;
  const db = openDatabase(database);
  try {
    for (const item of media) {
      const stored = await storeStream({
        db,
        dataDir,
        body: createReadStream(item.source),
        name: item.name,
        type: item.type,
        now,
      });
      if (stored.id !== item.hash) throw new Error(`${item.name} changed during the import`);
    }
  } finally {
    db.close();
  }
}

export function formatObsidianDryRun(reader: DocumentImportReader): string {
  const counts = reader.sourceCounts();
  const lines = [
    `pages: ${String(counts.pages)}`,
    `attachments: ${String(counts.attachments)}`,
    `internal links: ${String(counts.internalLinks)}`,
  ];
  for (const item of reader.skipped()) {
    const name = item.title === undefined ? item.rule : `${item.rule} ${item.title}`;
    lines.push(`skipped ${name}: ${String(item.count)}`);
  }
  lines.push("dry run");
  return lines.join("\n");
}

function readerOf(label: string, built: BuiltVault): DocumentImportReader {
  return {
    kind: "obsidian",
    label,
    ownerConfirmed: true,
    sourceCounts: () => built.counts,
    skipped: () => built.skipped,
    missing: () => built.missing,
    attachmentFailures: () => built.failures,
    externalFiles: () => [],
    brokenTargets: () => built.broken,
    documents: () => built.documents,
  };
}

async function loadVault(from: string): Promise<BuiltVault> {
  const skipped = new Map<SkipRule, number>();
  const missing: MissingItem[] = [];
  const failures: AttachmentFailure[] = [];
  const folders: VaultFolder[] = [];
  const assets: VaultAsset[] = [];
  await walkVault(from, "", null, { skipped, missing, failures, folders, assets });
  const index = buildIndex(assets);
  const documents: ConvertedDocument[] = [];
  for (const folder of folders) documents.push(folderDocument(folder));
  for (const asset of assets) {
    if (asset.kind !== "markdown") continue;
    documents.push(markdownDocument(asset, index));
  }
  documents.push(...unlinkedDocuments(assets, index.referenced));
  const positioned = applyPositions(documents);
  return {
    documents: positioned,
    counts: countsOf(positioned),
    skipped: skippedItems(skipped, index),
    missing,
    failures,
    broken: [...index.broken].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
    media: assets.filter((asset) => asset.kind !== "markdown").map(mediaOf),
  };
}

interface WalkState {
  readonly skipped: Map<SkipRule, number>;
  readonly missing: MissingItem[];
  readonly failures: AttachmentFailure[];
  readonly folders: VaultFolder[];
  readonly assets: VaultAsset[];
}

async function walkVault(dir: string, rel: string, rule: SkipRule | null, state: WalkState): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  for (const entry of entries) {
    const name = nfc(entry.name);
    const child = rel.length === 0 ? name : `${rel}/${name}`;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      countSkip(state.skipped, rule ?? "symlink");
      continue;
    }
    const childRule = rule ?? ruleForName(name);
    if (entry.isDirectory()) {
      if (childRule === null) {
        const folder = await readFolder(full, child, name);
        if (folder !== null) state.folders.push(folder);
      }
      await walkVault(full, child, childRule, state);
      continue;
    }
    if (!entry.isFile()) continue;
    if (childRule !== null) {
      countSkip(state.skipped, childRule);
      continue;
    }
    await readAsset(full, child, state);
  }
}

function ruleForName(name: string): SkipRule | null {
  if (name === ".obsidian") return ".obsidian";
  if (name === ".trash") return ".trash";
  if (name.startsWith(".")) return "hidden";
  return null;
}

function countSkip(skipped: Map<SkipRule, number>, rule: SkipRule): void {
  skipped.set(rule, (skipped.get(rule) ?? 0) + 1);
}

async function readFolder(full: string, path: string, name: string): Promise<VaultFolder | null> {
  try {
    const info = await stat(full);
    return { path, name, mtime: new Date(info.mtimeMs).toISOString() };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function readAsset(full: string, path: string, state: WalkState): Promise<void> {
  const base = baseName(path);
  let info;
  try {
    info = await stat(full);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  const mtime = new Date(info.mtimeMs).toISOString();
  if (path.endsWith(".md")) {
    if (info.size > PAGE_READ_LIMIT_BYTES) {
      state.missing.push({ sourceId: path, reason: "failed to read", role: "page", title: stemOf(base) });
      return;
    }
    try {
      const text = (await readFile(full)).toString("utf8");
      const front = frontMatterOf(text);
      state.assets.push({
        path,
        base,
        title: stemOf(base),
        kind: "markdown",
        hash: "",
        source: full,
        mtime,
        body: front.body,
        props: front.props,
        aliases: stringList(front.props.aliases),
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      state.missing.push({ sourceId: path, reason: "failed to read", role: "page", title: stemOf(base) });
    }
    return;
  }
  if (info.size > ATTACHMENT_MAX_BYTES) {
    state.failures.push({ page: path, name: base, reason: overLimitText(ATTACHMENT_MAX_BYTES) });
    return;
  }
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer);
    const kind = typeForName(base).startsWith("image/") ? "image" : "file";
    state.assets.push({
      path,
      base,
      title: base,
      kind,
      hash: hash.digest("hex"),
      source: full,
      mtime,
      body: "",
      props: {},
      aliases: [],
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    state.failures.push({ page: path, name: base, reason: "failed to read" });
  }
}

function buildIndex(assets: readonly VaultAsset[]): VaultIndex {
  const files = new Map<string, VaultAsset>();
  const names = new Map<string, string[]>();
  const aliases = new Map<string, string[]>();
  for (const asset of assets) {
    files.set(asset.path, asset);
    addName(names, asset.kind === "markdown" ? asset.title : asset.base, asset.path);
    if (asset.kind === "markdown" && asset.base !== asset.title) addName(names, asset.base, asset.path);
    for (const alias of asset.aliases) addName(aliases, alias, asset.path);
  }
  return { files, names, aliases, referenced: new Set(), broken: new Set(), ambiguous: new Map(), blockLinks: 0 };
}

function addName(map: Map<string, string[]>, name: string, path: string): void {
  if (name.length === 0) return;
  const list = map.get(name);
  if (list === undefined) map.set(name, [path]);
  else if (!list.includes(path)) list.push(path);
}

function folderDocument(folder: VaultFolder): ConvertedDocument {
  return {
    sourceId: folder.path,
    kind: "page",
    parentSourceId: parentPath(folder.path),
    position: "a0000",
    title: folder.name,
    body: "",
    created: folder.mtime,
    updated: folder.mtime,
    sourcePlain: "",
    props: { path: folder.path },
  };
}

function markdownDocument(asset: VaultAsset, index: VaultIndex): ConvertedDocument {
  const converted = convertBody(asset.body, asset.path, index);
  return {
    sourceId: asset.path,
    kind: "page",
    parentSourceId: parentPath(asset.path),
    position: "a0000",
    title: asset.title,
    body: converted.body,
    created: asset.mtime,
    updated: asset.mtime,
    sourcePlain: plainText(converted.visible),
    props: asset.props,
    attachments: converted.attachments.slice(0, ATTACHMENT_CAP),
  };
}

function unlinkedDocuments(assets: readonly VaultAsset[], referenced: ReadonlySet<string>): ConvertedDocument[] {
  const loose = assets.filter((asset) => asset.kind !== "markdown" && !referenced.has(asset.path));
  loose.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const used = new Set(assets.map((asset) => asset.path));
  const documents: ConvertedDocument[] = [];
  for (let index = 0; index < loose.length; index += ATTACHMENT_CAP) {
    const group = loose.slice(index, index + ATTACHMENT_CAP);
    const page = Math.floor(index / ATTACHMENT_CAP);
    const title = page === 0 ? UNLINKED_TITLE : `${UNLINKED_TITLE} ${String(page + 1)}`;
    const sourceId = freeId(page === 0 ? "unlinked" : `unlinked-${String(page + 1)}`, used);
    used.add(sourceId);
    const body = group.map((asset) => mediaLine(asset)).join("\n");
    const mtime = group[0]?.mtime ?? new Date(0).toISOString();
    documents.push({
      sourceId,
      kind: "page",
      parentSourceId: null,
      position: "a0000",
      title,
      body,
      created: mtime,
      updated: mtime,
      sourcePlain: plainText(body),
      props: {},
      attachments: group.map((asset) => ({ name: asset.base })),
    });
  }
  return documents;
}

function mediaLine(asset: VaultAsset): string {
  const name = sanitizeLabel(asset.base);
  if (asset.kind === "image") return `![${name}](maru://media/${asset.hash})`;
  return `[${name}](maru://media/${asset.hash})`;
}

function mediaOf(asset: VaultAsset): VaultMedia {
  return { name: mediaName(asset.base), type: typeForName(asset.base), source: asset.source, hash: asset.hash };
}

function mediaName(base: string): string {
  let cleaned = "";
  for (const char of nfc(base)) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) continue;
    cleaned += char;
  }
  const trimmed = cleaned.trim();
  const name = trimmed.length === 0 ? "file" : trimmed;
  return name.length > 200 ? name.slice(0, 200) : name;
}

function applyPositions(documents: readonly ConvertedDocument[]): ConvertedDocument[] {
  const groups = new Map<string, ConvertedDocument[]>();
  for (const document of documents) {
    const key = document.parentSourceId ?? "";
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [document]);
    else list.push(document);
  }
  const out: ConvertedDocument[] = [];
  for (const list of groups.values()) {
    list.sort((left, right) => (left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0));
    for (let index = 0; index < list.length; index += 1) {
      const document = list[index];
      if (document === undefined) continue;
      out.push({ ...document, position: `a${index.toString(36).padStart(4, "0")}` });
    }
  }
  return out;
}

function countsOf(documents: readonly ConvertedDocument[]): ImportCounts {
  let attachments = 0;
  let internalLinks = 0;
  for (const document of documents) {
    attachments += document.attachments?.length ?? 0;
    internalLinks += internalLinkCount(document.body);
  }
  return {
    pages: documents.length,
    collections: 0,
    rows: 0,
    properties: [],
    propertyValues: [],
    relationEdges: [],
    attachments,
    internalLinks,
  };
}

function skippedItems(skipped: ReadonlyMap<SkipRule, number>, index: VaultIndex): SkippedItem[] {
  const items: SkippedItem[] = [];
  for (const rule of [".obsidian", ".trash", "hidden", "symlink"] as const) {
    const count = skipped.get(rule) ?? 0;
    if (count > 0) items.push({ rule, count, role: "other" });
  }
  if (index.blockLinks > 0) items.push({ rule: "block id", count: index.blockLinks, role: "other" });
  const names = [...index.ambiguous.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  for (const item of names) {
    const title = `${item.name} (${item.chosen}, also ${item.others.join(", ")})`;
    items.push({
      rule: "ambiguous name",
      count: item.count,
      role: "other",
      title,
      ...(item.chosen.length > 0 && item.chosen.length <= SOURCE_ID_CAP ? { sourceId: item.chosen } : {}),
    });
  }
  return items;
}

interface Piece {
  readonly body: string;
  readonly visible: string;
}

function convertBody(text: string, from: string, index: VaultIndex): Piece & { readonly attachments: { name: string }[] } {
  const attachments: { name: string }[] = [];
  const ranges = protectedRanges(text);
  const body: string[] = [];
  const visible: string[] = [];
  let cursor = 0;
  for (const range of ranges) {
    const plain = convertPlain(text.slice(cursor, range.start), from, index, attachments);
    body.push(plain.body);
    visible.push(plain.visible);
    const raw = text.slice(range.start, range.end);
    body.push(raw);
    visible.push(raw);
    cursor = range.end;
  }
  const tail = convertPlain(text.slice(cursor), from, index, attachments);
  body.push(tail.body);
  visible.push(tail.visible);
  return { body: body.join(""), visible: visible.join(""), attachments };
}

function convertPlain(text: string, from: string, index: VaultIndex, attachments: { name: string }[]): Piece {
  const body: string[] = [];
  const visible: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const wiki = readWiki(text, cursor, from, index, attachments);
    if (wiki !== null) {
      body.push(wiki.body);
      visible.push(wiki.visible);
      cursor = wiki.end;
      continue;
    }
    const link = readMarkdown(text, cursor, from, index, attachments);
    if (link !== null) {
      body.push(link.body);
      visible.push(link.visible);
      cursor = link.end;
      continue;
    }
    const char = text[cursor] ?? "";
    body.push(char);
    visible.push(char);
    cursor += 1;
  }
  return { body: body.join(""), visible: visible.join("") };
}

interface SpanPiece extends Piece {
  readonly end: number;
}

function readWiki(
  text: string,
  index: number,
  from: string,
  vault: VaultIndex,
  attachments: { name: string }[],
): SpanPiece | null {
  const embed = text.startsWith("![[", index);
  if (!embed && !text.startsWith("[[", index)) return null;
  const contentAt = index + (embed ? 3 : 2);
  const close = text.indexOf("]]", contentAt);
  if (close === -1 || text.slice(contentAt, close).includes("\n")) return null;
  const end = close + 2;
  const raw = text.slice(index, end);
  const rendered = renderWiki(text.slice(contentAt, close), embed, from, vault, attachments);
  if (rendered === null) return { end, body: raw, visible: raw };
  return { end, body: rendered.body, visible: rendered.visible };
}

function renderWiki(
  inner: string,
  embed: boolean,
  from: string,
  vault: VaultIndex,
  attachments: { name: string }[],
): Piece | null {
  const parsed = parseWiki(inner);
  if (parsed === null) return null;
  const label = sanitizeLabel(parsed.label ?? parsed.target);
  const blockText = parsed.block === null ? "" : ` ^${parsed.block}`;
  if (parsed.block !== null) vault.blockLinks += 1;
  const resolved = resolveTarget(parsed.target, from, vault);
  if (resolved === null) {
    const sourceId = missingId(parsed.target);
    vault.broken.add(sourceId);
    return { body: `${linkTo(label, sourceId, parsed.heading, embed)}${blockText}`, visible: `${label}${blockText}` };
  }
  if (resolved.ambiguous) rememberAmbiguous(vault, parsed.target, resolved);
  const asset = vault.files.get(resolved.path);
  if (asset === undefined) return null;
  if (asset.kind === "markdown") {
    return { body: `${linkTo(label, asset.path, parsed.heading, embed)}${blockText}`, visible: `${label}${blockText}` };
  }
  return mediaPiece(asset, label, blockText, attachments, vault);
}

interface WikiParts {
  readonly target: string;
  readonly heading: string | null;
  readonly block: string | null;
  readonly label: string | null;
}

function parseWiki(inner: string): WikiParts | null {
  const pipe = inner.indexOf("|");
  const head = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
  const tail = pipe === -1 ? null : inner.slice(pipe + 1).trim();
  const hash = head.indexOf("#");
  const target = (hash === -1 ? head : head.slice(0, hash)).trim();
  const fragment = hash === -1 ? "" : head.slice(hash + 1).trim();
  if (target.length === 0) return null;
  const block = fragment.startsWith("^") ? fragment.slice(1) : null;
  const heading = fragment.length > 0 && block === null ? fragment : null;
  const size = tail !== null && /^\d+(?:x\d+)?$/.test(tail);
  const label = tail === null || size || tail.length === 0 ? null : tail;
  return { target, heading, label, block: block === null || block.length === 0 ? null : block };
}

function readMarkdown(
  text: string,
  index: number,
  from: string,
  vault: VaultIndex,
  attachments: { name: string }[],
): SpanPiece | null {
  const embed = text.startsWith("![", index);
  const start = embed ? index + 1 : index;
  if (text[start] !== "[") return null;
  if (!embed && text.startsWith("[[", index)) return null;
  const labelEnd = text.indexOf("]", start + 1);
  if (labelEnd === -1 || text.slice(start + 1, labelEnd).includes("\n")) return null;
  if (text[labelEnd + 1] !== "(") return null;
  const urlEnd = text.indexOf(")", labelEnd + 2);
  if (urlEnd === -1 || text.slice(labelEnd + 2, urlEnd).includes("\n")) return null;
  const end = urlEnd + 1;
  const raw = text.slice(index, end);
  const rendered = renderMarkdown(text.slice(start + 1, labelEnd), text.slice(labelEnd + 2, urlEnd), embed, from, vault, attachments);
  if (rendered === null) return { end, body: raw, visible: raw };
  return { end, body: rendered.body, visible: rendered.visible };
}

function renderMarkdown(
  label: string,
  rawUrl: string,
  embed: boolean,
  from: string,
  vault: VaultIndex,
  attachments: { name: string }[],
): Piece | null {
  const url = splitDestination(rawUrl);
  if (url === null || isExternal(url.path)) return null;
  const markdownPath = url.path.endsWith(".md");
  const resolved = resolveTarget(url.path, from, vault);
  const safe = sanitizeLabel(label);
  if (resolved === null) {
    if (!markdownPath && !embed) return null;
    const sourceId = missingId(url.path);
    vault.broken.add(sourceId);
    const shown = safe.length > 0 ? safe : url.path;
    return { body: linkTo(shown, sourceId, url.heading, embed), visible: shown };
  }
  if (resolved.ambiguous) rememberAmbiguous(vault, url.path, resolved);
  const asset = vault.files.get(resolved.path);
  if (asset === undefined) return null;
  if (asset.kind === "markdown") {
    if (!embed && !markdownPath) return null;
    const shown = safe.length > 0 ? safe : asset.title;
    return { body: linkTo(shown, asset.path, url.heading, embed), visible: shown };
  }
  if (!embed && !markdownPath) {
    const shown = safe.length > 0 ? safe : asset.base;
    vault.referenced.add(asset.path);
    attachments.push({ name: asset.base });
    return { body: `[${sanitizeLabel(shown)}](maru://media/${asset.hash})`, visible: shown };
  }
  return mediaPiece(asset, safe, "", attachments, vault);
}

function mediaPiece(
  asset: VaultAsset,
  label: string,
  blockText: string,
  attachments: { name: string }[],
  vault: VaultIndex,
): Piece {
  vault.referenced.add(asset.path);
  attachments.push({ name: asset.base });
  const alt = label.length > 0 ? label : asset.kind === "image" ? "" : sanitizeLabel(asset.base);
  const visible = `${alt}${blockText}`;
  if (asset.kind === "image") return { body: `![${alt}](maru://media/${asset.hash})${blockText}`, visible };
  const name = alt.length > 0 ? alt : sanitizeLabel(asset.base);
  return { body: `[${name}](maru://media/${asset.hash})${blockText}`, visible: `${name}${blockText}` };
}

interface Destination {
  readonly path: string;
  readonly heading: string | null;
}

function splitDestination(raw: string): Destination | null {
  let value = raw.trim();
  if (value.length === 0) return null;
  if (value.startsWith("<")) {
    const end = value.indexOf(">");
    if (end === -1) return null;
    value = value.slice(1, end);
  } else {
    const space = value.search(/\s/);
    if (space !== -1) value = value.slice(0, space);
  }
  const decoded = decodePath(value);
  const hash = decoded.indexOf("#");
  const path = (hash === -1 ? decoded : decoded.slice(0, hash)).trim();
  const heading = hash === -1 ? "" : decoded.slice(hash + 1).trim();
  if (path.length === 0) return null;
  return { path, heading: heading.length === 0 ? null : heading };
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return value;
  }
}

function isExternal(path: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//");
}

interface Resolved {
  readonly path: string;
  readonly ambiguous: boolean;
  readonly others: readonly string[];
}

function resolveTarget(target: string, from: string, vault: VaultIndex): Resolved | null {
  if (isPathTarget(target)) {
    const exact = exactPath(target, from, vault.files);
    return exact === null ? null : { path: exact, ambiguous: false, others: [] };
  }
  const named = vault.names.get(target) ?? [];
  if (named.length === 1) return onePath(named);
  if (named.length > 1) return manyPaths(named);
  const aliases = vault.aliases.get(target) ?? [];
  if (aliases.length === 1) return onePath(aliases);
  if (aliases.length > 1) return manyPaths(aliases);
  return null;
}

function onePath(paths: readonly string[]): Resolved | null {
  const path = paths[0];
  if (path === undefined) return null;
  return { path, ambiguous: false, others: [] };
}

function manyPaths(paths: readonly string[]): Resolved {
  const chosen = shortest(paths);
  const others = paths.filter((path) => path !== chosen).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return { path: chosen, ambiguous: true, others };
}

function isPathTarget(target: string): boolean {
  return target.includes("/") || target.startsWith(".");
}

function exactPath(target: string, from: string, files: ReadonlyMap<string, VaultAsset>): string | null {
  const relative = normalizeVaultPath(joinPath(parentPath(from) ?? "", target));
  const rooted = normalizeVaultPath(target);
  for (const candidate of [relative, rooted]) {
    if (candidate === null) continue;
    const hit = lookupFile(candidate, files);
    if (hit !== null) return hit;
  }
  return null;
}

function lookupFile(path: string, files: ReadonlyMap<string, VaultAsset>): string | null {
  if (files.has(path)) return path;
  const withMarkdown = `${path}.md`;
  if (files.has(withMarkdown)) return withMarkdown;
  return null;
}

function shortest(paths: readonly string[]): string {
  const sorted = [...paths].sort((left, right) => {
    const leftParts = left.split("/").length;
    const rightParts = right.split("/").length;
    if (leftParts !== rightParts) return leftParts - rightParts;
    if (left.length !== right.length) return left.length - right.length;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return sorted[0] ?? "";
}

function rememberAmbiguous(vault: VaultIndex, name: string, resolved: Resolved): void {
  const existing = vault.ambiguous.get(name);
  if (existing === undefined) {
    vault.ambiguous.set(name, { name, chosen: resolved.path, others: resolved.others, count: 1 });
    return;
  }
  existing.count += 1;
}

function linkTo(label: string, sourceId: string, heading: string | null, embed: boolean): string {
  const core = sourceLink(label, sourceId, heading === null ? undefined : encodeURIComponent(heading));
  return embed ? `!${core}` : core;
}

function missingId(target: string): string {
  const id = `missing:${nfc(target).replace(/\s+/g, " ").trim()}`;
  return id.length > SOURCE_ID_CAP ? id.slice(0, SOURCE_ID_CAP) : id;
}

function sanitizeLabel(value: string): string {
  return value.replace(/[[\]\r\n]/g, "");
}

function protectedRanges(text: string): Array<{ readonly start: number; readonly end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < text.length) {
    if (atLineStart(text, index)) {
      const fence = readFence(text, index);
      if (fence !== null) {
        ranges.push(fence);
        index = fence.end;
        continue;
      }
    }
    const code = readInlineCode(text, index);
    if (code !== null) {
      ranges.push(code);
      index = code.end;
      continue;
    }
    index += 1;
  }
  return ranges;
}

function atLineStart(text: string, index: number): boolean {
  return index === 0 || text[index - 1] === "\n";
}

function readFence(text: string, index: number): { start: number; end: number } | null {
  const lineEnd = text.indexOf("\n", index);
  const open = fenceMark(text.slice(index, lineEnd === -1 ? text.length : lineEnd));
  if (open === null) return null;
  let next = lineEnd === -1 ? text.length : lineEnd + 1;
  while (next < text.length) {
    const end = text.indexOf("\n", next);
    const mark = fenceMark(text.slice(next, end === -1 ? text.length : end));
    if (mark !== null && mark.mark === open.mark && mark.size >= open.size && mark.info.length === 0) {
      return { start: index, end: end === -1 ? text.length : end + 1 };
    }
    if (end === -1) break;
    next = end + 1;
  }
  return { start: index, end: text.length };
}

function fenceMark(line: string): { mark: "`" | "~"; size: number; info: string } | null {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, ""));
  if (match === null) return null;
  const fence = match[2] ?? "";
  const info = match[3] ?? "";
  const mark = fence.startsWith("`") ? "`" : "~";
  if (mark === "`" && info.includes("`")) return null;
  return { mark, size: fence.length, info: info.trim() };
}

function readInlineCode(text: string, index: number): { start: number; end: number } | null {
  if (text[index] !== "`") return null;
  if (index > 0 && text[index - 1] === "`") return null;
  let size = 0;
  while (text[index + size] === "`") size += 1;
  const marker = "`".repeat(size);
  const close = text.indexOf(marker, index + size);
  if (close === -1 || text[close + size] === "`") return null;
  return { start: index, end: close + size };
}

function frontMatterOf(text: string): { readonly body: string; readonly props: Record<string, unknown> } {
  const source = text.replace(/^\uFEFF/, "");
  const split = splitFrontMatter(source);
  if (split.yaml === null) return { body: split.body, props: {} };
  const value = parseYaml(split.yaml);
  if (value === undefined) return { body: source, props: {} };
  if (value === null) return { body: split.body, props: {} };
  const props = pageProps(value);
  if (props === null) return { body: source, props: {} };
  return { body: split.body, props };
}

function splitFrontMatter(text: string): { yaml: string | null; body: string } {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return { yaml: null, body: text };
  const rest = text.slice(text.indexOf("\n") + 1);
  const lines = rest.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").replace(/\r$/, "");
    if (line !== "---" && line !== "...") continue;
    return { yaml: lines.slice(0, index).join("\n"), body: lines.slice(index + 1).join("\n") };
  }
  return { yaml: null, body: text };
}

function parseYaml(source: string): unknown {
  try {
    return yaml().parse(source) as unknown;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return undefined;
  }
}

function pageProps(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const props: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "tags" || key === "aliases") {
      const list = stringList(item);
      if (list.length > 0) props[key] = list;
      continue;
    }
    if (item === null) {
      props[key] = null;
      continue;
    }
    const inferred = inferProperty(item);
    if (inferred !== undefined) props[key] = inferred;
  }
  return props;
}

function inferProperty(value: unknown): unknown {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return inferString(value);
  if (value instanceof Date) return dateProp(value);
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string")) return value;
    return value.map((item) => (item === null ? null : inferProperty(item)));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = item === null ? null : inferProperty(item);
    }
    return out;
  }
  return undefined;
}

function inferString(value: string): unknown {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { start: value };
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return { start: value };
  return value;
}

function dateProp(value: Date): { start: string } {
  const iso = value.toISOString();
  if (iso.endsWith("T00:00:00.000Z")) return { start: iso.slice(0, 10) };
  return { start: iso };
}

function stringList(value: unknown): string[] {
  if (typeof value === "string") return value.length === 0 ? [] : [value];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) out.push(item);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parentPath(path: string): string | null {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? null : path.slice(0, slash);
}

function joinPath(dir: string, target: string): string {
  return dir.length === 0 ? target : `${dir}/${target}`;
}

function normalizeVaultPath(raw: string): string | null {
  const text = raw.trim().replace(/\\/g, "/");
  if (text.startsWith("/") || /^[A-Za-z]:/.test(text)) return null;
  const parts: string[] = [];
  for (const part of text.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  if (parts.length === 0) return null;
  return parts.join("/");
}

function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

function stemOf(base: string): string {
  return base.endsWith(".md") ? base.slice(0, -3) : base;
}

function freeId(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}-${String(index)}`)) index += 1;
  return `${base}-${String(index)}`;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = error.code;
  return typeof code === "string" ? code : null;
}
