import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isPlainObject, type CatalogPlugin } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { loadCatalog, shippedCatalogRoot } from "../plugins/catalog.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

export type PluginArgs =
  | { readonly action: "search"; readonly query?: string }
  | { readonly action: "ls" }
  | { readonly action: "install-catalog"; readonly id: string }
  | { readonly action: "install-folder"; readonly folder: string }
  | { readonly action: "rm"; readonly id: string };

export const PLUGIN_USAGE = `  plugin search [text]              list catalog entries
  plugin ls                         list catalog entries
  plugin install <id>               install a catalog plugin
  plugin install --folder <path>
  plugin rm <id>                    remove a plugin
`;

export function parsePluginArgs(argv: readonly string[]): PluginArgs {
  const [action, ...rest] = argv;
  if (action === "search") return parseSearch(rest);
  if (action === "ls") {
    for (const token of rest) rejectSecretFlag(token);
    if (rest.length > 0) throw new UsageError("plugin ls takes no arguments");
    return { action };
  }
  if (action === "install") return parseInstall(rest);
  if (action === "rm") return { action: "rm", id: oneToken(rest, "usage: classify plugin rm <id>") };
  throw new UsageError("usage: classify plugin search | ls | install | rm");
}

export async function runPlugin(
  args: PluginArgs,
  socketPath: string,
  options: RunOptions,
  dataDir: string,
): Promise<CliResult> {
  if (args.action === "search") {
    const params = args.query === undefined ? {} : { query: args.query };
    const listed = await callMethod(socketPath, "plugin.catalog", params, undefined, options.env);
    return { exitCode: 0, stdout: formatPlugins(listed.plugins, new Map(), new Set(), false), stderr: "" };
  }
  if (args.action === "ls") {
    const listed = await callMethod(socketPath, "plugin.catalog", {}, undefined, options.env);
    return {
      exitCode: 0,
      stdout: formatPlugins(listed.plugins, readInstalledPluginVersions(dataDir), shippedCatalogIds(), true),
      stderr: "",
    };
  }
  if (args.action === "install-catalog") {
    const installed = await callMethod(
      socketPath,
      "plugin.install",
      { key: randomUUID(), catalog: args.id },
      undefined,
      options.env,
    );
    return { exitCode: 0, stdout: formatInstall(installed), stderr: "" };
  }
  if (args.action === "install-folder") {
    const installed = await callMethod(
      socketPath,
      "plugin.install",
      { key: randomUUID(), folder: resolve(args.folder) },
      undefined,
      options.env,
    );
    return { exitCode: 0, stdout: formatInstall(installed), stderr: "" };
  }
  await callMethod(socketPath, "plugin.remove", { id: args.id, key: randomUUID() }, undefined, options.env);
  return { exitCode: 0, stdout: `removed ${args.id}\n`, stderr: "" };
}

function parseSearch(argv: readonly string[]): PluginArgs {
  for (const token of argv) rejectSecretFlag(token);
  if (argv.length > 1) throw new UsageError("usage: classify plugin search [text]");
  const text = argv[0];
  if (text === undefined) return { action: "search" };
  if (text.startsWith("-")) throw new UsageError(`unknown option ${text}`);
  return { action: "search", query: text };
}

function parseInstall(argv: readonly string[]): PluginArgs {
  let id: string | undefined;
  let folder: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    rejectSecretFlag(token);
    if (token === "--folder" || token.startsWith("--folder=")) {
      const read = readOption(argv, index, "--folder");
      folder = read.value;
      index = read.index;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError("usage: classify plugin install <id>");
    id = token;
  }
  if ((id === undefined) === (folder === undefined)) throw new UsageError("usage: classify plugin install <id>");
  if (folder !== undefined) return { action: "install-folder", folder };
  if (id === undefined) throw new UsageError("usage: classify plugin install <id>");
  return { action: "install-catalog", id };
}

function formatInstall(result: { readonly plugin: { readonly id: string }; readonly skipped: readonly { readonly kind: string; readonly path: string }[] }): string {
  const skipped = result.skipped.map((item) => `skipped ${item.kind} ${item.path}\n`).join("");
  return `installed ${result.plugin.id}\n${skipped}`;
}

const PLUGIN_ID = /^[a-z0-9-]{1,32}$/;

export function readInstalledPluginVersions(dataDir: string): Map<string, string> {
  const versions = new Map<string, string>();
  let names: string[];
  try {
    names = readdirSync(join(dataDir, "plugins"));
  } catch {
    return versions;
  }
  for (const name of names) {
    if (!PLUGIN_ID.test(name)) continue;
    const version = versionOf(join(dataDir, "plugins", name));
    if (version !== null) versions.set(name, version);
  }
  return versions;
}

export function formatPlugins(
  plugins: readonly CatalogPlugin[],
  installedVersions: ReadonlyMap<string, string>,
  catalogIds: ReadonlySet<string>,
  versions: boolean,
): string {
  if (plugins.length === 0) return "no plugins\n";
  return plugins
    .map((plugin) => formatPlugin(plugin, pluginSuffix(plugin, installedVersions, catalogIds, versions), versions))
    .join("");
}

function formatPlugin(plugin: CatalogPlugin, suffix: string, versions: boolean): string {
  const head = `${plugin.id}  ${plugin.title}  ${plugin.summary}${suffix}`;
  if (!versions) return `${head}\n`;
  const lines = [
    head,
    `icon: ${plugin.icon}`,
    `category: ${plugin.category}`,
    `developer: ${plugin.developer}`,
    `recommended: ${plugin.recommended ? "yes" : "no"}`,
    `installed: ${plugin.installed ? "yes" : "no"}`,
    `website: ${plugin.website}`,
    plugin.description,
  ];
  for (const skill of plugin.skills) lines.push(`skill: ${skill.name}  ${skill.description}`);
  for (const connector of plugin.connectors) {
    lines.push(`connector: ${connector.id}  ${connector.title}  ${connector.auth}`);
  }
  return `${lines.join("\n")}\n`;
}

function shippedCatalogIds(): Set<string> {
  const root = shippedCatalogRoot();
  if (root === null) return new Set();
  return new Set(loadCatalog(root).map((entry) => entry.id));
}

function pluginSuffix(
  plugin: CatalogPlugin,
  installedVersions: ReadonlyMap<string, string>,
  catalogIds: ReadonlySet<string>,
  versions: boolean,
): string {
  if (!versions) return plugin.installed ? "  installed" : "";
  const installed = installedVersions.get(plugin.id);
  if (!catalogIds.has(plugin.id)) {
    if (!plugin.installed) return "";
    return installed === undefined ? "  installed" : `  installed ${installed}`;
  }
  const shipped = `shipped ${plugin.version}`;
  if (!plugin.installed) return `  ${shipped}`;
  if (installed === undefined) return `  installed  ${shipped}`;
  return `  installed ${installed}  ${shipped}`;
}

function versionOf(dir: string): string | null {
  const file = join(dir, "plugin.json");
  try {
    const info = lstatSync(dir);
    const fileInfo = lstatSync(file);
    if (info.isSymbolicLink() || !info.isDirectory() || fileInfo.isSymbolicLink() || !fileInfo.isFile()) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isPlainObject(parsed) || typeof parsed.version !== "string") return null;
    if (parsed.version.length < 1 || parsed.version.length > 64) return null;
    return parsed.version;
  } catch {
    return null;
  }
}

function rejectSecretFlag(token: string): void {
  if (
    token === "--key" ||
    token.startsWith("--key=") ||
    token === "--token" ||
    token.startsWith("--token=") ||
    token === "--secret" ||
    token.startsWith("--secret=")
  ) {
    throw new UsageError("a secret is read from the terminal, not from an argument");
  }
}

function oneToken(argv: readonly string[], usage: string): string {
  for (const token of argv) rejectSecretFlag(token);
  const [token, ...extra] = argv;
  if (token === undefined || token.startsWith("-") || extra.length > 0) throw new UsageError(usage);
  return token;
}

function readOption(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly index: number } {
  const token = argv[index];
  if (token === undefined) throw new UsageError(`missing value for ${flag}`);
  const prefix = `${flag}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value.length === 0) throw new UsageError(`missing value for ${flag}`);
    return { value, index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) throw new UsageError(`missing value for ${flag}`);
  return { value: next, index: index + 1 };
}
