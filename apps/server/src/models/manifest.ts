import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelPricing } from "@chaeyn/classify-protocol";

const MANIFEST_TTL_MS = 60 * 60 * 1000;
const MODEL_NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const MANIFEST_URL =
  "https://raw.githubusercontent.com/chaeyn/maru/main/catalog/models.json";
const CACHE_NAME = "model-manifest.json";
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DESCRIPTION_MAX = 500;
const FAMILY_MAX = 200;

type ModelStatus = "current" | "legacy";

export type CatalogModel = {
  readonly slug: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly status: ModelStatus;
  readonly releasedAt?: string;
  readonly pricing?: ModelPricing;
  readonly tools?: boolean;
  readonly family?: string;
  readonly description?: string;
  readonly contextWindow?: number;
  readonly images?: boolean;
};

export type ModelManifest = {
  readonly version: 1;
  readonly updatedAt: string;
  readonly currentModels: Readonly<Record<string, readonly string[]>>;
  readonly providers: Readonly<Record<string, readonly CatalogModel[]>>;
};

export type AccountModel = {
  readonly id: string;
  readonly label: string | null;
  readonly efforts: readonly string[];
  readonly contextWindow: number | null;
};

type ResolvedModel = {
  readonly id: string;
  readonly sourceIds: readonly string[];
  readonly label: string | null;
  readonly efforts: readonly string[];
  readonly contextWindow: number | null;
  readonly name: string;
  readonly status: ModelStatus;
  readonly isNew: boolean;
  readonly releasedAt?: string;
  readonly pricing?: ModelPricing;
  readonly tools?: boolean;
  readonly family?: string;
  readonly description?: string;
  readonly images?: boolean;
};

type ManifestSource = "remote" | "cache" | "bundle";

type ResolveOptions = {
  readonly gateway?: boolean;
  readonly subscription?: boolean;
};

export type ManifestFetch = (
  input: string,
  init?: { signal?: AbortSignal },
) => Promise<Response>;

const CATALOG_OF: Readonly<Record<string, string>> = {
  anthropic: "claude",
  claude: "claude",
  openai: "codex",
  codex: "codex",
  xai: "grok",
  grok: "grok",
  cursor: "cursor",
  google: "antigravity",
  antigravity: "antigravity",
};

type IndexedModel = {
  readonly provider: string;
  readonly model: CatalogModel;
};

let bundled: ModelManifest | null = null;
let installed: ModelManifest | null = null;

export function bundledManifest(): ModelManifest {
  if (bundled) return bundled;
  const file = new URL("../../../../catalog/models.json", import.meta.url);
  const parsed = parseModelManifest(
    JSON.parse(readFileSync(file, "utf8")) as unknown,
  );
  if (parsed === null) throw new Error("bundled model manifest is not valid");
  bundled = parsed;
  return parsed;
}

export function currentManifest(): ModelManifest {
  return installed ?? bundledManifest();
}

function installManifest(manifest: ModelManifest): void {
  installed = manifest;
}

export function resetManifestForTests(): void {
  installed = null;
}

export function parseModelManifest(value: unknown): ModelManifest | null {
  if (!isRecord(value)) return null;
  if (value["version"] !== 1) return null;
  const updatedAt = value["updatedAt"];
  if (typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt)))
    return null;
  const currentModels = readCurrentModels(value["currentModels"]);
  const providers = readProviders(value["providers"]);
  if (currentModels === null || providers === null) return null;
  const manifest: ModelManifest = {
    version: 1,
    updatedAt,
    currentModels,
    providers,
  };
  if (!uniqueLookups(manifest)) return null;
  return manifest;
}

const manifestIndices = new WeakMap<
  ModelManifest,
  Map<string, IndexedModel>
>();

function manifestIndex(manifest: ModelManifest): Map<string, IndexedModel> {
  const existing = manifestIndices.get(manifest);
  if (existing !== undefined) return existing;
  const built = indexManifest(manifest);
  manifestIndices.set(manifest, built);
  return built;
}

export function canonicalModelId(id: string): string {
  const index = manifestIndex(currentManifest());
  const direct = lookup(index, undefined, id);
  if (direct !== null) return direct.model.slug;
  const stripped = stripCreator(id);
  if (stripped !== null) {
    const found = lookup(index, undefined, stripped);
    if (found !== null) return found.model.slug;
  }
  return id;
}

export function sameModelId(left: string, right: string): boolean {
  return left === right || canonicalModelId(left) === canonicalModelId(right);
}

export function resolveAccountModels(
  provider: string,
  models: readonly AccountModel[],
  manifest: ModelManifest,
  now: Date,
  options: ResolveOptions = {},
): ResolvedModel[] {
  const index = indexManifest(manifest);
  const catalog = CATALOG_OF[provider];
  const gateway = options.gateway === true;
  const subscription = options.subscription === true;
  const groups = new Map<string, Group>();
  const orderOf = new Map<string, number>();
  for (const model of models) {
    const gatewayModel =
      gateway || (provider === "anthropic" && creatorOf(model.id) !== null);
    const entry = lookupEntry(index, catalog, model.id, gatewayModel);
    const id = entry?.model.slug ?? model.id;
    let group = groups.get(id);
    if (group === undefined) {
      group = emptyGroup(id, entry);
      orderOf.set(id, orderOf.size);
      groups.set(id, group);
    }
    group.gateway = group.gateway || gatewayModel;
    group.sourceIds.push(model.id);
    mergeModel(group, model, canonicalId(model.id, id, gatewayModel));
  }
  if (subscription && models.length > 0 && catalog !== undefined) {
    for (const slug of manifest.currentModels[catalog] ?? []) {
      const entry = lookupEntry(index, catalog, slug, false);
      const id = entry?.model.slug ?? slug;
      if (groups.has(id)) continue;
      const group = emptyGroup(id, entry);
      orderOf.set(id, orderOf.size);
      groups.set(id, group);
    }
  }
  const lines = knownLines(manifest, catalog, [...groups.keys()]);
  const resolved: ResolvedModel[] = [];
  for (const group of groups.values()) {
    const status = group.entry?.model.status ?? unknownStatus(group.id, lines);
    const known = knownEntry(index, group.id, group.gateway);
    const entry = group.entry?.model;
    const other = known?.model;
    const releasedAt = entry?.releasedAt ?? other?.releasedAt;
    const pricing = entry?.pricing ?? other?.pricing;
    const tools = entry?.tools ?? other?.tools;
    const family = entry?.family ?? other?.family;
    const description = entry?.description ?? other?.description;
    const contextWindow = entry?.contextWindow ?? other?.contextWindow;
    const images = entry?.images ?? other?.images;
    resolved.push({
      id: group.id,
      sourceIds: group.sourceIds,
      label: group.label,
      efforts: group.efforts,
      contextWindow: group.contextWindow ?? contextWindow ?? null,
      name:
        entry?.name ??
        (group.gateway ? group.label : null) ??
        displayName(group.id),
      status,
      isNew:
        isNewRelease(status, releasedAt, now) ||
        (known === null && status === "current"),
      ...(releasedAt === undefined ? {} : { releasedAt }),
      ...(pricing === undefined ? {} : { pricing }),
      ...(tools === undefined ? {} : { tools }),
      ...(family === undefined ? {} : { family }),
      ...(description === undefined ? {} : { description }),
      ...(images === undefined ? {} : { images }),
    });
  }
  resolved.sort((left, right) =>
    compareResolved(left, right, manifest, orderOf),
  );
  return resolved;
}

export async function refreshManifest(options: {
  readonly dataDir: string;
  readonly fetch: ManifestFetch;
  readonly now: Date;
}): Promise<{
  readonly source: ManifestSource;
  readonly manifest: ModelManifest;
}> {
  const bundle = bundledManifest();
  const cached = readCache(options.dataDir);
  if (
    cached !== null &&
    options.now.getTime() - cached.fetchedAt < MANIFEST_TTL_MS
  ) {
    return installChosen(cached.manifest, bundle, false);
  }
  const fetched = await fetchRemote(options.fetch);
  if (fetched !== null) writeCache(options.dataDir, fetched, options.now);
  const candidate = fetched ?? cached?.manifest ?? null;
  return installChosen(candidate, bundle, fetched !== null);
}

export function startManifestRefresh(options: {
  readonly dataDir: string;
  readonly fetch: ManifestFetch;
  readonly now: () => Date;
}): { readonly stop: () => void } {
  const cached = readCache(options.dataDir);
  if (
    cached !== null &&
    updatedMs(cached.manifest) > updatedMs(bundledManifest())
  ) {
    installManifest(cached.manifest);
  }
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    void refreshManifest({
      dataDir: options.dataDir,
      fetch: options.fetch,
      now: options.now(),
    }).catch(() => undefined);
  };
  const starter = setTimeout(tick, 0);
  starter.unref();
  const timer = setInterval(tick, MANIFEST_TTL_MS);
  timer.unref();
  return {
    stop() {
      stopped = true;
      clearTimeout(starter);
      clearInterval(timer);
    },
  };
}

function normalizeKey(id: string): string {
  let key = id
    .trim()
    .toLowerCase()
    .replace(/-\d{8}$/, "");
  while (/\d\.\d/.test(key)) key = key.replace(/(\d)\.(\d)/g, "$1-$2");
  return key;
}

const CREATOR_BRANDS: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  "x-ai": "xAI",
  xai: "xAI",
  deepseek: "DeepSeek",
  moonshot: "Moonshot AI",
  moonshotai: "Moonshot AI",
  "z-ai": "Z.ai",
  zai: "Z.ai",
  zhipu: "Z.ai",
  amazon: "Amazon",
  meta: "Meta",
  "meta-llama": "Meta",
  qwen: "Qwen",
  alibaba: "Alibaba",
  minimax: "MiniMax",
  mistral: "Mistral",
  mistralai: "Mistral AI",
  sionic: "Sionic AI",
  "sionic-ai": "Sionic AI",
  nvidia: "NVIDIA",
  microsoft: "Microsoft",
  cohere: "Cohere",
};

const TOKEN_BRANDS: Readonly<Record<string, string>> = {
  claude: "Claude",
  gpt: "GPT",
  glm: "GLM",
  gemini: "Gemini",
  grok: "Grok",
  kimi: "Kimi",
  llama: "Llama",
  minimax: "MiniMax",
  mistral: "Mistral",
  nova: "Nova",
  qwen: "Qwen",
};

export function displayName(id: string): string {
  const creator = creatorOf(id);
  if (creator !== null) return gatewayName(creator, id.slice(creator.length + 1));
  const key = id.trim().toLowerCase().replace(/-\d{8}$/, "");
  const parts = key.split("-").filter((part) => part.length > 0);
  return joinVersionParts(parts).map(presentToken).join(" ");
}

function joinVersionParts(parts: readonly string[]): string[] {
  const tokens: string[] = [];
  for (const part of parts) {
    const previous = tokens[tokens.length - 1];
    if (
      previous !== undefined &&
      /^\d+(?:\.\d+)*$/.test(previous) &&
      /^\d+$/.test(part)
    ) {
      tokens[tokens.length - 1] = `${previous}.${part}`;
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

function creatorOf(id: string): string | null {
  const slash = id.indexOf("/");
  if (slash <= 0 || slash === id.length - 1) return null;
  return id.slice(0, slash);
}

function stripCreator(id: string): string | null {
  const creator = creatorOf(id);
  return creator === null ? null : id.slice(creator.length + 1);
}

function gatewayName(creator: string, rest: string): string {
  const parts = rest.split("-").filter((part) => part.length > 0);
  const first = parts[0];
  if (first !== undefined && sameToken(first, creator)) parts.shift();
  const merged = joinVersionParts(parts);
  const name = merged.map(presentGatewayToken).join(" ");
  if (omitsCreatorBrand(creator, merged)) return name;
  const brand = creatorBrand(creator);
  return name.length === 0 ? brand : `${brand} ${name}`;
}

function omitsCreatorBrand(creator: string, parts: readonly string[]): boolean {
  const first = parts[0];
  return creator.toLowerCase() === "anthropic" && first !== undefined && sameToken(first, "claude");
}

function creatorBrand(creator: string): string {
  const known = CREATOR_BRANDS[creator.toLowerCase()];
  if (known !== undefined) return known;
  return creator
    .split("-")
    .filter((part) => part.length > 0)
    .map((part) => presentGatewayToken(part))
    .join(" ");
}

function sameToken(left: string, right: string): boolean {
  const key = (value: string): string =>
    value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return key(left) === key(right);
}

function presentGatewayToken(token: string): string {
  const lower = token.toLowerCase();
  const known = TOKEN_BRANDS[lower];
  if (known !== undefined) return known;
  if (/^\d/.test(token)) return token;
  if (/^v\d/.test(lower)) return `V${token.slice(1)}`;
  if (/^[a-z]\d/.test(lower)) {
    return `${token.charAt(0).toUpperCase()}${token.slice(1)}`;
  }
  if (token !== lower) return token;
  return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
}

type Group = {
  id: string;
  sourceIds: string[];
  label: string | null;
  labelFromCanonical: boolean;
  efforts: string[];
  contextWindow: number | null;
  entry: IndexedModel | null;
  gateway: boolean;
};

type LineVersion = {
  readonly line: string;
  readonly version: readonly number[];
};

function emptyGroup(id: string, entry: IndexedModel | null): Group {
  return {
    id,
    sourceIds: [],
    label: null,
    labelFromCanonical: false,
    efforts: [],
    contextWindow: null,
    entry,
    gateway: false,
  };
}

function mergeModel(
  group: Group,
  model: AccountModel,
  canonical: boolean,
): void {
  if (canonical && model.label !== null) {
    group.label = model.label;
    group.labelFromCanonical = true;
  } else if (
    !group.labelFromCanonical &&
    group.label === null &&
    model.label !== null
  ) {
    group.label = model.label;
  }
  for (const effort of model.efforts) {
    if (!group.efforts.includes(effort)) group.efforts.push(effort);
  }
  if (
    model.contextWindow !== null &&
    (canonical || group.contextWindow === null)
  ) {
    group.contextWindow = model.contextWindow;
  }
}

function presentToken(token: string): string {
  if (token === "gpt") return "GPT";
  if (/^\d+(?:\.\d+)*$/.test(token)) return token;
  const first = token.charAt(0).toUpperCase();
  return `${first}${token.slice(1)}`;
}

function versionOf(id: string): LineVersion {
  const words: string[] = [];
  const version: number[] = [];
  const creator = creatorOf(id);
  const bare = creator === null ? id : id.slice(creator.length + 1);
  const key = bare.trim().toLowerCase().replace(/-\d{8}$/, "");
  for (const part of key.split("-")) {
    if (part.length === 0) continue;
    if (/^\d+$/.test(part)) version.push(Number(part));
    else words.push(part);
  }
  return { line: words.join("-"), version };
}

function higher(left: readonly number[], right: readonly number[]): boolean {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

function knownLines(
  manifest: ModelManifest,
  catalog: string | undefined,
  ids: readonly string[],
): LineVersion[] {
  const lines: LineVersion[] = [];
  const providers =
    catalog === undefined ? Object.keys(manifest.providers) : [catalog];
  for (const provider of providers) {
    for (const model of manifest.providers[provider] ?? [])
      lines.push(versionOf(model.slug));
  }
  for (const id of ids) lines.push(versionOf(id));
  return lines;
}

function unknownStatus(id: string, lines: readonly LineVersion[]): ModelStatus {
  const own = versionOf(id);
  for (const line of lines) {
    if (line.line === own.line && higher(line.version, own.version))
      return "legacy";
  }
  return "current";
}

function isNewRelease(
  status: ModelStatus,
  releasedAt: string | undefined,
  now: Date,
): boolean {
  if (status !== "current" || releasedAt === undefined) return false;
  const then = Date.parse(releasedAt);
  if (!Number.isFinite(then)) return false;
  const age = now.getTime() - then;
  return age >= 0 && age < MODEL_NEW_WINDOW_MS;
}

function compareResolved(
  left: ResolvedModel,
  right: ResolvedModel,
  manifest: ModelManifest,
  orderOf: ReadonlyMap<string, number>,
): number {
  const rank = (model: ResolvedModel): number => {
    if (model.status !== "current") return 2;
    return currentIndex(manifest, model.id) >= 0 ? 0 : 1;
  };
  const leftRank = rank(left);
  const rightRank = rank(right);
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (leftRank === 0) {
    const order =
      currentIndex(manifest, left.id) - currentIndex(manifest, right.id);
    if (order !== 0) return order;
  }
  if (leftRank === 1) {
    const order = (orderOf.get(left.id) ?? 0) - (orderOf.get(right.id) ?? 0);
    if (order !== 0) return order;
  }
  if (leftRank === 2) {
    const leftLine = versionOf(left.id);
    const rightLine = versionOf(right.id);
    if (leftLine.line !== rightLine.line) return leftLine.line.localeCompare(rightLine.line);
    if (higher(leftLine.version, rightLine.version)) return -1;
    if (higher(rightLine.version, leftLine.version)) return 1;
  }
  const name = left.name.localeCompare(right.name);
  if (name !== 0) return name;
  return left.id.localeCompare(right.id);
}

function currentIndex(manifest: ModelManifest, id: string): number {
  for (const slugs of Object.values(manifest.currentModels)) {
    const index = slugs.indexOf(id);
    if (index >= 0) return index;
  }
  return -1;
}

function indexManifest(manifest: ModelManifest): Map<string, IndexedModel> {
  const index = new Map<string, IndexedModel>();
  for (const [provider, models] of Object.entries(manifest.providers)) {
    for (const model of models) remember(index, provider, model);
  }
  return index;
}

function remember(
  index: Map<string, IndexedModel>,
  provider: string,
  model: CatalogModel,
): void {
  for (const key of [model.slug, ...model.aliases]) {
    const lookup = normalizeKey(key);
    const existing = index.get(lookup);
    if (existing === undefined) index.set(lookup, { provider, model });
  }
}

function lookup(
  index: Map<string, IndexedModel>,
  catalog: string | undefined,
  id: string,
): IndexedModel | null {
  const entry = index.get(normalizeKey(id));
  if (entry === undefined) return null;
  if (catalog !== undefined && entry.provider !== catalog) return null;
  return entry;
}

function lookupEntry(
  index: Map<string, IndexedModel>,
  catalog: string | undefined,
  id: string,
  gateway: boolean,
): IndexedModel | null {
  const direct = lookup(index, catalog, id);
  if (direct !== null || !gateway) return direct;
  const stripped = stripCreator(id);
  return stripped === null ? null : lookup(index, undefined, stripped);
}

function knownEntry(
  index: Map<string, IndexedModel>,
  id: string,
  gateway: boolean,
): IndexedModel | null {
  const direct = lookup(index, undefined, id);
  if (direct !== null || !gateway) return direct;
  const stripped = stripCreator(id);
  return stripped === null ? null : lookup(index, undefined, stripped);
}

function canonicalId(id: string, resolved: string, gateway: boolean): boolean {
  if (normalizeKey(id) === resolved) return true;
  if (!gateway) return false;
  const stripped = stripCreator(id);
  return stripped !== null && normalizeKey(stripped) === resolved;
}

function uniqueLookups(manifest: ModelManifest): boolean {
  const seen = new Map<string, string>();
  for (const models of Object.values(manifest.providers)) {
    for (const model of models) {
      for (const key of [model.slug, ...model.aliases]) {
        const lookup = normalizeKey(key);
        const owner = seen.get(lookup);
        if (owner !== undefined && owner !== model.slug) return false;
        seen.set(lookup, model.slug);
      }
    }
  }
  return true;
}

function installChosen(
  candidate: ModelManifest | null,
  bundle: ModelManifest,
  fetched: boolean,
): { source: ManifestSource; manifest: ModelManifest } {
  if (candidate !== null && updatedMs(candidate) > updatedMs(bundle)) {
    installManifest(candidate);
    return { source: fetched ? "remote" : "cache", manifest: candidate };
  }
  installManifest(bundle);
  return { source: "bundle", manifest: bundle };
}

function updatedMs(manifest: ModelManifest): number {
  const ms = Date.parse(manifest.updatedAt);
  return Number.isFinite(ms) ? ms : 0;
}

type CacheBody = {
  readonly fetchedAt: number;
  readonly manifest: ModelManifest;
};

function readCache(dataDir: string): CacheBody | null {
  let value: unknown;
  try {
    value = JSON.parse(
      readFileSync(join(dataDir, CACHE_NAME), "utf8"),
    ) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value["fetchedAt"] !== "string") return null;
  const fetchedAt = Date.parse(value["fetchedAt"]);
  const manifest = parseModelManifest(value["manifest"]);
  if (!Number.isFinite(fetchedAt) || manifest === null) return null;
  return { fetchedAt, manifest };
}

function writeCache(dataDir: string, manifest: ModelManifest, now: Date): void {
  const body = JSON.stringify({ fetchedAt: now.toISOString(), manifest });
  writeFileSync(join(dataDir, CACHE_NAME), body);
}

async function fetchRemote(
  fetchImpl: ManifestFetch,
): Promise<ModelManifest | null> {
  try {
    const response = await fetchImpl(MANIFEST_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return parseModelManifest(await response.json());
  } catch {
    return null;
  }
}

function readCurrentModels(
  value: unknown,
): ModelManifest["currentModels"] | null {
  if (!isRecord(value)) return null;
  const currentModels: Record<string, string[]> = {};
  for (const [provider, slugs] of Object.entries(value)) {
    const read = readStrings(slugs);
    if (read === null) return null;
    currentModels[provider] = read;
  }
  return currentModels;
}

function readProviders(value: unknown): ModelManifest["providers"] | null {
  if (!isRecord(value)) return null;
  const providers: Record<string, CatalogModel[]> = {};
  for (const [provider, models] of Object.entries(value)) {
    if (!Array.isArray(models)) return null;
    const read: CatalogModel[] = [];
    for (const model of models) {
      const parsed = readCatalogModel(model);
      if (parsed === null) return null;
      read.push(parsed);
    }
    providers[provider] = read;
  }
  return providers;
}

function readCatalogModel(value: unknown): CatalogModel | null {
  if (!isRecord(value)) return null;
  const slug = value["slug"];
  const name = value["name"];
  const status = value["status"];
  if (typeof slug !== "string" || slug.length === 0) return null;
  if (typeof name !== "string" || name.length === 0 || name.length > 200)
    return null;
  if (status !== "current" && status !== "legacy") return null;
  const aliases =
    value["aliases"] === undefined ? [] : readStrings(value["aliases"]);
  if (aliases === null) return null;
  const releasedAt = value["releasedAt"];
  const pricing = readCatalogPricing(value["pricing"]);
  const tools = readOptionalBoolean(value["tools"]);
  const family = readOptionalString(value["family"], 1, FAMILY_MAX);
  const description = readOptionalString(
    value["description"],
    1,
    DESCRIPTION_MAX,
  );
  const contextWindow = readOptionalPositiveInteger(value["contextWindow"]);
  const images = readOptionalBoolean(value["images"]);
  const model: CatalogModel = {
    slug,
    name,
    aliases,
    status,
    ...(isIsoTimestamp(releasedAt) ? { releasedAt } : {}),
    ...(pricing === undefined ? {} : { pricing }),
    ...(tools === undefined ? {} : { tools }),
    ...(family === undefined ? {} : { family }),
    ...(description === undefined ? {} : { description }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(images === undefined ? {} : { images }),
  };
  return model;
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function readCatalogPricing(value: unknown): ModelPricing | undefined {
  if (!isRecord(value)) return undefined;
  const input = value["input"];
  const output = value["output"];
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0)
    return undefined;
  if (typeof output !== "number" || !Number.isFinite(output) || output < 0)
    return undefined;
  return { input, output };
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readOptionalString(
  value: unknown,
  min: number,
  max: number,
): string | undefined {
  return typeof value === "string" &&
    value.length >= min &&
    value.length <= max
    ? value
    : undefined;
}

function readOptionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : undefined;
}

function readStrings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) return null;
    items.push(item);
  }
  return items;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
