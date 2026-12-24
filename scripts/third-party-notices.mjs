#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOTICES_PATH = path.join(ROOT, "THIRD_PARTY_NOTICES.md");
const LOCK_PATH = path.join(ROOT, "package-lock.json");
const LICENSE_OVERRIDES = new Map([
  [
    "@xterm/headless@6.0.0",
    path.join(ROOT, "licenses", "xterm-headless-6.0.0.txt"),
  ],
]);

const BUNDLED_START = "<!-- BEGIN GENERATED BUNDLED DEPENDENCIES -->";
const BUNDLED_END = "<!-- END GENERATED BUNDLED DEPENDENCIES -->";
const COPIED_START = "<!-- BEGIN COPIED OR ADAPTED SOURCE -->";
const COPIED_END = "<!-- END COPIED OR ADAPTED SOURCE -->";

const ALLOWED_LICENSES = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Zlib",
  "Unlicense",
  "Python-2.0",
  "EPL-2.0",
  "MPL 2.0",
]);

const DISALLOWED_PATTERN = /\b(GPL|AGPL|LGPL|SSPL|COPYLEFT)\b|UNKNOWN|^$/i;

/**
 * @typedef {{
 *   name: string,
 *   version: string,
 *   license: string,
 *   repository: string,
 *   licenseText: string,
 *   copyrights: string[],
 *   body: string,
 * }} BundledPkg
 */

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function workspacePackageDirs(lock) {
  /** @type {string[]} */
  const dirs = [];
  for (const key of Object.keys(lock.packages ?? {})) {
    if (!key || key.includes("node_modules")) continue;
    if (key.startsWith("apps/") || key.startsWith("packages/")) {
      dirs.push(key);
    }
  }
  return dirs;
}

function isWorkspacePackage(name, lock) {
  for (const [key, pkg] of Object.entries(lock.packages ?? {})) {
    if (!key || key.includes("node_modules")) continue;
    if (pkg.name === name) return true;
  }
  return false;
}

/**
 * @param {string} fromKey
 * @param {string} depName
 * @param {Record<string, object>} packages
 */
function resolveDepKey(fromKey, depName, packages) {
  const nested = fromKey
    ? `${fromKey}/node_modules/${depName}`
    : `node_modules/${depName}`;
  if (packages[nested]) return nested;

  const parts = fromKey.split("/");
  while (parts.length > 0) {
    parts.pop();
    const candidate = [...parts, "node_modules", depName].join("/");
    if (packages[candidate]) return candidate;
  }

  const rootKey = `node_modules/${depName}`;
  if (packages[rootKey]) return rootKey;
  return null;
}

/**
 * @param {object} lock
 * @returns {Map<string, { key: string, pkg: object }>}
 */
function collectProductionDeps(lock) {
  const packages = lock.packages ?? {};
  /** @type {Map<string, { key: string, pkg: object }>} */
  const found = new Map();
  /** @type {Array<{ key: string, name: string }>} */
  const queue = [];

  for (const wsKey of workspacePackageDirs(lock)) {
    const ws = packages[wsKey];
    if (!ws?.dependencies) continue;
    for (const depName of Object.keys(ws.dependencies)) {
      if (isWorkspacePackage(depName, lock)) {
        const targetKey = Object.keys(packages).find(
          (k) => !k.includes("node_modules") && packages[k]?.name === depName,
        );
        if (targetKey && packages[targetKey]?.dependencies) {
          for (const nested of Object.keys(packages[targetKey].dependencies)) {
            queue.push({ key: targetKey, name: nested });
          }
        }
        continue;
      }
      queue.push({ key: wsKey, name: depName });
    }
  }

  while (queue.length > 0) {
    const { key: fromKey, name } = queue.pop();
    if (isWorkspacePackage(name, lock)) continue;

    const depKey = resolveDepKey(fromKey, name, packages);
    if (!depKey) {
      throw new Error(
        `Could not resolve production dependency ${name} from ${fromKey || "(root)"}`,
      );
    }
    const pkg = packages[depKey];
    if (!pkg || pkg.dev === true) continue;

    const id = `${name}@${pkg.version}`;
    if (found.has(id)) continue;
    found.set(id, { key: depKey, pkg });

    for (const child of Object.keys(pkg.dependencies ?? {})) {
      queue.push({ key: depKey, name: child });
    }
  }

  return found;
}

function packageDirFromLockKey(lockKey) {
  return path.join(ROOT, lockKey);
}

function findLicenseFile(dir) {
  if (!fs.existsSync(dir)) return null;
  const names = fs.readdirSync(dir);
  const preferred = names
    .filter((n) => /^(licen[cs]e|copying)(\.|$)/i.test(n))
    .sort((a, b) => {
      const score = (n) => {
        if (/^licence?$/i.test(n)) return 0;
        if (/^licence?\./i.test(n)) return 1;
        if (/^copying$/i.test(n)) return 2;
        return 3;
      };
      return score(a) - score(b) || a.localeCompare(b);
    });
  return preferred[0] ? path.join(dir, preferred[0]) : null;
}

function normalizeRepoUrl(repo) {
  if (!repo) return "";
  if (typeof repo === "string") {
    return tidyRepoUrl(repo);
  }
  if (typeof repo === "object" && repo.url) {
    let url = tidyRepoUrl(repo.url);
    if (repo.directory) {
      url = `${url.replace(/\.git$/, "")}/tree/HEAD/${repo.directory}`;
    }
    return url;
  }
  return "";
}

function tidyRepoUrl(url) {
  let u = String(url).trim();
  u = u.replace(/^git\+/, "");
  u = u.replace(/^git:\/\//, "https://");
  u = u.replace(/^ssh:\/\/git@/, "https://");
  u = u.replace(/^git@github\.com:/, "https://github.com/");
  u = u.replace(/\.git$/, "");
  return u;
}

function isCopyrightLine(line) {
  const trimmed = line.trim();
  return (
    /^copyright\s+(\(c\)|©|\d{4}\b)/i.test(trimmed) ||
    /^\(c\)\s+\d{4}\b/i.test(trimmed)
  );
}

function extractCopyrights(text) {
  /** @type {string[]} */
  const copyrights = [];
  for (const line of text.split(/\r?\n/)) {
    if (isCopyrightLine(line)) copyrights.push(line.trim());
  }
  return copyrights;
}

function licenseBody(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      return !isCopyrightLine(line);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function licenseChoices(raw) {
  if (/\bAND\b/.test(raw)) return [raw];
  return raw
    .replace(/[()]/g, " ")
    .split(/\s+OR\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function licenseTokens(raw) {
  return raw
    .replace(/[()]/g, "")
    .split(/\s+(?:OR|AND)\s+|\/|\s+/)
    .filter(Boolean);
}

function chooseLicense(raw, licenseText) {
  if (ALLOWED_LICENSES.has(raw)) return raw;
  const tokens = licenseTokens(raw);
  const already =
    !DISALLOWED_PATTERN.test(raw) &&
    tokens.length > 0 &&
    tokens.every((token) => ALLOWED_LICENSES.has(token));
  if (already) return raw;
  const allowed = licenseChoices(raw).find((choice) =>
    ALLOWED_LICENSES.has(choice),
  );
  if (allowed) return allowed;
  if (
    raw === "UNKNOWN" &&
    /MIT License/i.test(licenseText) &&
    /Permission is hereby granted/i.test(licenseText)
  ) {
    return "MIT";
  }
  return raw;
}

function spdxOf(pkg, packageJson) {
  const raw =
    packageJson.license ??
    pkg.license ??
    (Array.isArray(packageJson.licenses)
      ? packageJson.licenses.map((l) => l.type || l).join(" OR ")
      : null);
  if (!raw) return "UNKNOWN";
  if (typeof raw === "object" && raw.type) return String(raw.type);
  return String(raw).trim();
}

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

function authorName(packageJson) {
  const author = packageJson.author;
  const raw = typeof author === "object" && author ? author.name : author;
  return typeof raw === "string"
    ? raw.replace(/<[^>]*>|\([^)]*\)/g, "").trim()
    : "";
}

function standardLicenseText(id, license, packageJson) {
  const holder = authorName(packageJson);
  if (license !== "MIT" || !holder) {
    throw new Error(`Missing LICENSE file for ${id}`);
  }
  return `MIT License\n\nCopyright (c) ${holder}\n\n${MIT_TEXT}`;
}

/**
 * @param {Map<string, { key: string, pkg: object }>} deps
 * @returns {BundledPkg[]}
 */
function enrichPackages(deps) {
  /** @type {BundledPkg[]} */
  const out = [];
  for (const [id, { key, pkg }] of [...deps.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const name = id.slice(0, id.lastIndexOf("@"));
    const dir = packageDirFromLockKey(key);
    const packageJsonPath = path.join(dir, "package.json");
    if (!fs.existsSync(packageJsonPath)) {
      throw new Error(`Missing package.json for ${id} at ${dir}`);
    }
    const packageJson = readJson(packageJsonPath);
    const licenseFile =
      findLicenseFile(dir) ?? LICENSE_OVERRIDES.get(id) ?? null;
    const licenseText =
      licenseFile && fs.existsSync(licenseFile)
        ? fs
            .readFileSync(licenseFile, "utf8")
            .replace(/\r\n/g, "\n")
            .trimEnd() + "\n"
        : null;
    const license = chooseLicense(spdxOf(pkg, packageJson), licenseText ?? "");
    const text = licenseText ?? standardLicenseText(id, license, packageJson);
    const repository =
      normalizeRepoUrl(packageJson.repository) ||
      (packageJson.homepage ? String(packageJson.homepage) : "");
    out.push({
      name,
      version: pkg.version,
      license,
      repository,
      licenseText: text,
      copyrights: extractCopyrights(text),
      body: licenseBody(text),
    });
  }
  return out;
}

function assertAllowedLicenses(packages) {
  /** @type {string[]} */
  const bad = [];
  for (const p of packages) {
    const id = `${p.name}@${p.version}`;
    if (
      DISALLOWED_PATTERN.test(p.license) &&
      !ALLOWED_LICENSES.has(p.license)
    ) {
      bad.push(`${id}: disallowed or unknown license "${p.license}"`);
      continue;
    }
    const tokens = licenseTokens(p.license);
    const ok =
      ALLOWED_LICENSES.has(p.license) ||
      (tokens.length > 0 && tokens.every((t) => ALLOWED_LICENSES.has(t)));
    if (!ok) {
      bad.push(`${id}: license "${p.license}" is outside the allowlist`);
    }
  }
  if (bad.length > 0) {
    const msg = [
      "License allowlist check failed:",
      ...bad.map((b) => `  - ${b}`),
    ].join("\n");
    throw new Error(msg);
  }
}

/**
 * @param {BundledPkg[]} packages
 */
function groupPackages(packages) {
  /** @type {Map<string, { license: string, body: string, copyrights: Set<string>, pkgs: BundledPkg[] }>} */
  const groups = new Map();
  for (const p of packages) {
    const key = `${p.license}\n${p.body}`;
    let g = groups.get(key);
    if (!g) {
      g = { license: p.license, body: p.body, copyrights: new Set(), pkgs: [] };
      groups.set(key, g);
    }
    g.pkgs.push(p);
    for (const c of p.copyrights) g.copyrights.add(c);
  }
  return [...groups.values()].sort((a, b) => {
    const an = a.pkgs[0].name;
    const bn = b.pkgs[0].name;
    return an.localeCompare(bn);
  });
}

function renderBundledSection(packages) {
  const groups = groupPackages(packages);
  const lines = [];
  lines.push("## Bundled dependencies");
  lines.push("");
  lines.push(
    "Production (non-dev) npm dependencies that ship with Classify product packages (`apps/*`, `packages/*`), collected transitively from `package-lock.json`. Regenerated by `npm run notices`.",
  );
  lines.push("");

  let index = 1;
  for (const g of groups) {
    lines.push(`### ${index}. ${g.license}`);
    lines.push("");
    lines.push("| Package | Version | License | Repository |");
    lines.push("| --- | --- | --- | --- |");
    for (const p of g.pkgs.sort((a, b) => a.name.localeCompare(b.name))) {
      const repo = p.repository || "—";
      lines.push(
        `| \`${p.name}\` | ${p.version} | ${p.license} | ${repo === "—" ? "—" : `[${repo}](${repo})`} |`,
      );
    }
    lines.push("");
    if (g.copyrights.size > 0) {
      lines.push("Copyright notices:");
      lines.push("");
      for (const c of [...g.copyrights].sort((a, b) => a.localeCompare(b))) {
        lines.push(`- ${c.replace(/(?<![<\w])https?:\/\/[^\s)>]+/g, "<$&>").replace(/(?<![<\w:/.+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "<$1>")}`);
      }
      lines.push("");
    }
    lines.push("<pre>");
    lines.push(escapeHtml(g.body));
    lines.push("</pre>");
    lines.push("");
    index += 1;
  }

  if (groups.length === 0) {
    lines.push("_(no production dependencies)_");
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function defaultCopiedSection() {
  return [
    "## Copied or adapted source code",
    "",
    "Source files copied or adapted into this repository (distinct from npm packages above). For Apache-2.0 upstreams, include the upstream NOTICE text when one exists.",
    "",
    "| Classify path | Upstream project | Upstream path | Commit | License | Copyright |",
    "| --- | --- | --- | --- | --- | --- |",
    "| (none yet) | | | | | |",
    "",
  ].join("\n");
}

function extractMarkedSection(markdown, start, end) {
  const startIdx = markdown.indexOf(start);
  const endIdx = markdown.indexOf(end);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return null;
  }
  return markdown
    .slice(startIdx + start.length, endIdx)
    .replace(/^\n/, "")
    .replace(/\n$/, "");
}

function buildDocument(bundledMarkdown, copiedMarkdown) {
  return [
    "# Third-party notices",
    "",
    "This file lists third-party software included with Classify.",
    "",
    BUNDLED_START,
    bundledMarkdown.trimEnd(),
    BUNDLED_END,
    "",
    COPIED_START,
    copiedMarkdown.trimEnd(),
    COPIED_END,
    "",
  ].join("\n");
}

function main() {
  const check = process.argv.includes("--check");
  if (!fs.existsSync(LOCK_PATH)) {
    throw new Error("package-lock.json not found; run npm install first");
  }

  const lock = readJson(LOCK_PATH);
  const deps = collectProductionDeps(lock);
  const packages = enrichPackages(deps);
  assertAllowedLicenses(packages);

  const bundledMarkdown = renderBundledSection(packages);

  let copiedMarkdown = defaultCopiedSection();
  if (fs.existsSync(NOTICES_PATH)) {
    const existing = fs.readFileSync(NOTICES_PATH, "utf8");
    const preserved = extractMarkedSection(existing, COPIED_START, COPIED_END);
    if (preserved !== null && preserved.trim() !== "") {
      copiedMarkdown = preserved.endsWith("\n") ? preserved : `${preserved}\n`;
    }
  }

  const next = buildDocument(bundledMarkdown, copiedMarkdown);

  if (check) {
    if (!fs.existsSync(NOTICES_PATH)) {
      console.error("THIRD_PARTY_NOTICES.md is missing; run npm run notices");
      process.exit(1);
    }
    const current = fs.readFileSync(NOTICES_PATH, "utf8");
    if (current !== next) {
      console.error(
        "THIRD_PARTY_NOTICES.md is stale or was edited outside the generator markers.\nRun: npm run notices",
      );
      process.exit(1);
    }
    console.log(
      `notices:check ok (${packages.length} bundled packages, licenses allowlisted)`,
    );
    return;
  }

  fs.writeFileSync(NOTICES_PATH, next);
  console.log(
    `Wrote ${path.relative(ROOT, NOTICES_PATH)} (${packages.length} bundled packages)`,
  );
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
