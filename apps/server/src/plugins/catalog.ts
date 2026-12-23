import { existsSync, lstatSync, readFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { array, boolean, catalogParts, label, object, parse, pluginCategory, slug, string, type PluginCategory } from "@chaeyn/classify-protocol";
import { errorCode } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import { pluginIdentity } from "./read.js";

type CatalogPart = {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
};

export type CatalogEntry = {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly icon: string;
  readonly category: PluginCategory;
  readonly developer: string;
  readonly website: string;
  readonly description: string;
  readonly recommended: boolean;
  readonly parts: readonly CatalogPart[];
  readonly dir: string;
};

const catalogFile = object({
  plugins: array(
    object(
      {
        id: slug,
        title: label,
        summary: string({ min: 1, max: 500 }),
        version: string({ min: 1, max: 64 }),
        icon: string({ min: 1, max: 64 }),
        category: pluginCategory,
        developer: string({ min: 1, max: 200 }),
        website: string({ min: 1, max: 2048 }),
        description: string({ min: 1, max: 8000 }),
        recommended: boolean,
      },
      { parts: catalogParts },
    ),
    { max: 200 },
  ),
});

export function shippedCatalogRoot(from: string = import.meta.url): string | null {
  let dir = dirname(fileURLToPath(from));
  for (let depth = 0; depth < 8; depth += 1) {
    const marker = join(dir, "catalog", "catalog.json");
    if (existsSync(marker)) return join(dir, "catalog");
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function loadCatalog(root: string): CatalogEntry[] {
  const file = join(root, "catalog.json");
  const info = lstatOrNull(file);
  if (info === null || !info.isFile()) throw new MethodError("invalid_params", "catalog.json is missing");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new MethodError("invalid_params", "catalog.json cannot be read");
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text) as unknown;
  } catch {
    throw new MethodError("invalid_params", "catalog.json is not JSON");
  }
  const parsed = parse(catalogFile, parsedJson);
  if (!parsed.ok) throw new MethodError("invalid_params", "catalog.json is invalid");
  const seen = new Set<string>();
  const entries: CatalogEntry[] = [];
  for (const entry of parsed.value.plugins) {
    if (seen.has(entry.id)) throw new MethodError("invalid_params", "catalog.json repeats a plugin");
    seen.add(entry.id);
    const dir = join(root, entry.id);
    const folder = lstatOrNull(dir);
    if (folder === null || !folder.isDirectory()) throw new MethodError("invalid_params", "a catalog plugin folder is missing");
    const identity = pluginIdentity(dir);
    if (identity.id !== entry.id || identity.version !== entry.version) {
      throw new MethodError("invalid_params", "a catalog plugin does not match its folder");
    }
    entries.push({
      id: entry.id,
      title: entry.title,
      summary: entry.summary,
      version: entry.version,
      icon: entry.icon,
      category: entry.category,
      developer: entry.developer,
      website: entry.website,
      description: entry.description,
      recommended: entry.recommended,
      parts: entry.parts ?? [],
      dir,
    });
  }
  entries.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return entries;
}

function lstatOrNull(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}
