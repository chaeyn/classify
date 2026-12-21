import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const packagesDir = resolve(here, "../../../../packages");

const HEAVY = [
  "@modelcontextprotocol/client",
  "@modelcontextprotocol/server",
  "yaml",
  "@lezer/markdown",
  "node:sqlite",
  "yjs",
];

const STATIC_IMPORT =
  /^(?:import|export)\s+(?!type\b)[^'"]*?from\s+["']([^"']+)["']|^import\s+["']([^"']+)["']/gm;

function workspacePackages(): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of readdirSync(packagesDir)) {
    const manifest = join(packagesDir, name, "package.json");
    const entry = join(packagesDir, name, "src", "index.ts");
    if (!existsSync(manifest) || !existsSync(entry)) continue;
    const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
      name?: string;
    };
    if (parsed.name) found.set(parsed.name, entry);
  }
  return found;
}

function staticImports(entry: string): {
  readonly files: Set<string>;
  readonly external: Map<string, string>;
} {
  const packages = workspacePackages();
  const files = new Set<string>([entry]);
  const external = new Map<string, string>();
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const match of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      const specifier = match[1] ?? match[2] ?? "";
      let next: string | undefined;
      if (specifier.startsWith("."))
        next = resolve(dirname(file), specifier.replace(/\.js$/, ".ts"));
      else if (packages.has(specifier)) next = packages.get(specifier);
      else if (!external.has(specifier)) external.set(specifier, file);
      if (next !== undefined && existsSync(next) && !files.has(next)) {
        files.add(next);
        queue.push(next);
      }
    }
  }
  return { files, external };
}

describe("classify CLI start", () => {
  it("does not load the heavy modules that only some commands use", () => {
    const { files, external } = staticImports(join(here, "bin.ts"));
    expect(files.size).toBeGreaterThan(20);
    const loaded = HEAVY.filter((name) => external.has(name)).map(
      (name) => `${name} <- ${external.get(name) ?? ""}`,
    );
    expect(loaded).toEqual([]);
  });
});
