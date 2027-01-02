#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * @typedef {{
 *   files: readonly string[],
 *   read: (file: string) => string | undefined,
 *   base: { read: (file: string) => string | undefined, changed: readonly string[] } | null,
 * }} Tree
 * @typedef {{ id: string, rule: string, check: (tree: Tree) => string[] }} Rule
 */

const SERVER_VITEST = "apps/server/vitest.config.ts";
const CLIENT = "apps/desktop/src/main/server/client.ts";
const SOCKET_FILES = new Set([
  CLIENT,
  "apps/desktop/src/main/server/worker-terminal.ts",
  "apps/desktop/src/main/server/voice-call.ts",
]);
const PROTOCOL_TABLES = [
  { file: "packages/protocol/src/methods.ts", table: "METHODS" },
  { file: "packages/protocol/src/device-requests.ts", table: "DEVICE_REQUESTS" },
];
const OLD_PEER_MARKERS = ["FeatureMissingError", "featureMissingText", "UpdateNeeded", "This needs a newer Classify", "This needs a newer Maru"];
const LICENSE_FILE = /^(LICENSE|COPYING|OFL)[^/]*$/i;
const LICENSE_HEADER = /SPDX-License-Identifier|Copyright \(c\)|@license/;
const SOURCE = /\.(c|m)?(t|j)sx?$|\.css$/;

const CATALOG = "catalog/catalog.json";
const CATALOG_RECORD = "apps/server/src/plugins/catalog-versions.json";

/** @param {string | undefined} text @returns {Map<string, string>} */
function catalogVersions(text) {
  if (text === undefined) return new Map();
  try {
    return new Map(JSON.parse(text).plugins.map((plugin) => [plugin.id, plugin.version]));
  } catch {
    return new Map();
  }
}

const isTest = (file) => /\.test(-util)?\.(t|j)sx?$/.test(file) || /\.test\.mjs$/.test(file);

/** @param {string | undefined} text @param {string} table */
export function tableKeys(text, table) {
  if (text === undefined) return [];
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`export const ${table} = {`));
  if (start === -1) return [];
  const keys = [];
  for (const line of lines.slice(start + 1)) {
    if (/^}/.test(line)) break;
    const match = /^ {2}(?:"([^"]+)"|([A-Za-z_][\w]*)):/.exec(line);
    if (match) keys.push(match[1] ?? match[2]);
  }
  return keys;
}

/** @type {Rule[]} */
export const RULES = [
  {
    id: "engine-guard",
    rule: `${SERVER_VITEST} sets CLASSIFY_ENGINE_GUARD to "1" so server tests never find an installed agent CLI`,
    check(tree) {
      const text = tree.read(SERVER_VITEST);
      if (text === undefined) return [`${SERVER_VITEST} is missing`];
      return /CLASSIFY_ENGINE_GUARD:\s*["']1["']/.test(text) ? [] : [`${SERVER_VITEST} does not set CLASSIFY_ENGINE_GUARD: "1"`];
    },
  },
  {
    id: "system-path",
    rule: "a server test that starts tmux builds PATH with systemPath(), not a literal /usr/bin:/bin",
    check(tree) {
      return tree.files
        .filter((file) => file.startsWith("apps/server/") && isTest(file) && !file.endsWith("system-path.test-util.ts"))
        .filter((file) => {
          const text = tree.read(file) ?? "";
          const startsTmux = /["'`]tmux["'`]|TMUX_TMPDIR|createTmux|world\.test-util/.test(text);
          return startsTmux && /PATH\s*[:=]\s*["'`][^"'`\n]*\/usr\/bin:\/bin/.test(text);
        })
        .map((file) => `${file} sets PATH to a literal /usr/bin:/bin; use systemPath() from apps/server/src/test/system-path.test-util.ts`);
    },
  },
  {
    id: "desktop-client",
    rule: `desktop code reaches Classify Server's protocol only through ${CLIENT}`,
    check(tree) {
      return tree.files
        .filter((file) => file.startsWith("apps/desktop/src/") && SOURCE.test(file) && !isTest(file))
        .filter((file) => !SOCKET_FILES.has(file) && !path.basename(file).startsWith("fake-"))
        .filter((file) => {
          const text = tree.read(file) ?? "";
          return /from ["']ws["']/.test(text) && !/^import type [^\n]*from ["']ws["']/m.test(text)
            || /\bparseServerFrame\b/.test(text);
        })
        .map((file) => `${file} talks to Classify Server directly; call it through ${CLIENT}`);
    },
  },
  {
    id: "old-peer-test",
    rule: "a new protocol method or device request comes with a test against an old peer that lacks it",
    check(tree) {
      if (tree.base === null) return [];
      const { base } = tree;
      const added = PROTOCOL_TABLES.flatMap(({ file, table }) => {
        const before = new Set(tableKeys(base.read(file), table));
        return tableKeys(tree.read(file), table).filter((key) => !before.has(key));
      });
      if (added.length === 0) return [];
      const tests = base.changed.filter(isTest).map((file) => tree.read(file) ?? "");
      return added
        .filter((name) => !tests.some((text) =>
          (text.includes(`"${name}"`) || text.includes(`'${name}'`)) && OLD_PEER_MARKERS.some((marker) => text.includes(marker))))
        .map((name) => `${name} is new but no changed test checks an old peer without it (expect ${OLD_PEER_MARKERS.join(" or ")})`);
    },
  },
  {
    id: "catalog-version",
    rule: `a catalog plugin whose files changed gets a new version in ${CATALOG} and a new record in ${CATALOG_RECORD}`,
    check(tree) {
      if (tree.base === null) return [];
      const { base } = tree;
      const before = catalogVersions(base.read(CATALOG));
      const now = catalogVersions(tree.read(CATALOG));
      const touched = new Set(base.changed
        .map((file) => /^catalog\/([^/]+)\//.exec(file)?.[1])
        .filter((id) => id !== undefined && now.has(id) && before.has(id)));
      const problems = [...touched]
        .filter((id) => now.get(id) === before.get(id))
        .map((id) => `catalog/${id}/ changed but its version is still ${now.get(id)}; bump it in ${CATALOG} and catalog/${id}/plugin.json`);
      if (touched.size > 0 && !base.changed.includes(CATALOG_RECORD)) {
        problems.push(`${CATALOG_RECORD} is unchanged; rerun catalog-versions.test.ts with CLASSIFY_WRITE_CATALOG_VERSIONS=1`);
      }
      return problems;
    },
  },
  {
    id: "provenance",
    rule: "every vendored license file or foreign license header sits under a path listed in docs/PROVENANCE.md, and every full path listed there exists",
    check(tree) {
      const provenance = tree.read("docs/PROVENANCE.md");
      if (provenance === undefined) return ["docs/PROVENANCE.md is missing"];
      const problems = tree.files
        .filter((file) => file.includes("/") && !file.startsWith("docs/") && !file.endsWith(".md"))
        .filter((file) => LICENSE_FILE.test(path.basename(file))
          || (SOURCE.test(file) && LICENSE_HEADER.test((tree.read(file) ?? "").split("\n").slice(0, 10).join("\n"))))
        .filter((file) => {
          const parts = file.split("/");
          return !parts.slice(1).some((_, i) => provenance.includes(`\`${parts.slice(0, i + 1).join("/")}/\``));
        })
        .map((file) => `${file} looks borrowed but no folder of it is listed in docs/PROVENANCE.md`);
      const tableRows = provenance.split("\n").filter((line) => line.startsWith("| `"));
      for (const row of tableRows) {
        for (const [, cited] of row.split("|")[1].matchAll(/`([^`]+)`/g)) {
          if (!/^(apps|packages|workers|skills|catalog|plugins|scripts|images|vendor)\//.test(cited)) continue;
          const prefix = cited.replace(/\/$/, "");
          if (!tree.files.some((file) => file === prefix || file.startsWith(`${prefix}/`))) {
            problems.push(`docs/PROVENANCE.md lists ${cited}, which is not in the tree`);
          }
        }
      }
      return problems;
    },
  },
];

/** @param {Tree} tree */
export function problemsOf(tree) {
  return RULES.flatMap((rule) => rule.check(tree).map((problem) => `${rule.id}: ${problem}`));
}

function git(args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function lines(text) {
  return (text ?? "").split("\n").filter(Boolean);
}

function workingTree() {
  const files = [...new Set([...lines(git(["ls-files"])), ...lines(git(["ls-files", "--others", "--exclude-standard"]))])]
    .filter((file) => existsSync(path.join(root, file)));
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return undefined;
    }
  };
  const baseRef = process.env.CLASSIFY_TEST_BASE ?? "origin/main";
  const since = git(["merge-base", "HEAD", baseRef]);
  if (since === undefined) {
    console.log(`skip old-peer-test: no merge base with ${baseRef}`);
    return { files, read, base: null };
  }
  const changed = [...new Set([...lines(git(["diff", "--name-only", since])), ...lines(git(["ls-files", "--others", "--exclude-standard"]))])];
  return { files, read, base: { read: (file) => git(["show", `${since}:${file}`]), changed } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = problemsOf(workingTree());
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`repo rules: ${RULES.length} rules passed`);
}
