import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type ProjectIdentityStatus = "resolved" | "outside_repo" | "ambiguous_remote";

export type ProjectIdentityResult =
  | {
      readonly status: Extract<ProjectIdentityStatus, "resolved">;
      readonly projectRef: string;
      readonly source: "file" | "git_origin" | "git_remote";
      readonly repoRoot: string;
    }
  | {
      readonly status: Extract<ProjectIdentityStatus, "outside_repo">;
      readonly projectRef: null;
      readonly repoRoot: null;
    }
  | {
      readonly status: Extract<ProjectIdentityStatus, "ambiguous_remote">;
      readonly projectRef: null;
      readonly repoRoot: string;
      readonly remotes: readonly string[];
    };

const PROJECT_ID_RE = /^prj:([0-9a-fA-F]{32})$/;
const SCHEME_RE = /^(?:git\+)?(https?|ssh|git|file):\/\//i;
const SCP_RE = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(.+)$/;
const SECTION_RE = /^\[\s*([A-Za-z0-9-]+)(?:\s+"((?:\\.|[^"\\])*)")?\s*\]$/;
const KV_RE = /^([A-Za-z0-9-]+)\s*=\s*(.*)$/;
const GITDIR_RE = /^gitdir:\s*(.+)$/m;
const DEFAULT_PORTS = new Set(["22", "80", "443"]);

export function parseProjectId(raw: string): string | null {
  const match = PROJECT_ID_RE.exec(raw.trim());
  if (match === null) return null;
  const hex = match[1];
  return hex === undefined ? null : `prj:${hex.toLowerCase()}`;
}

export function normalizeGitRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const schemeMatch = SCHEME_RE.exec(trimmed);
  if (schemeMatch !== null) {
    const scheme = (schemeMatch[1] ?? "").toLowerCase();
    if (scheme === "file") {
      const rest = trimmed.slice(schemeMatch[0].length).replace(/^localhost(?=\/)/i, "");
      const cleaned = stripGitSuffix(rest.replace(/\/+$/, ""));
      return cleaned.length === 0 ? null : cleaned;
    }
    const normalizedUrl = trimmed.replace(/^git\+/i, "");
    try {
      const parsed = new URL(normalizedUrl);
      const host = parsed.hostname.toLowerCase();
      if (host.length === 0) return null;
      const port = parsed.port.length > 0 && !DEFAULT_PORTS.has(parsed.port) ? `:${parsed.port}` : "";
      const path = stripGitSuffix(parsed.pathname.replace(/^\/+|\/+$/g, "")).toLowerCase();
      if (path.length === 0) return null;
      return `${host}${port}/${path}`;
    } catch {
      return null;
    }
  }

  const scpMatch = SCP_RE.exec(trimmed);
  if (scpMatch !== null) {
    const host = (scpMatch[1] ?? "").toLowerCase();
    const rawPath = scpMatch[2] ?? "";
    if (host.length > 1 && !rawPath.startsWith("//") && !rawPath.startsWith("\\")) {
      const path = stripGitSuffix(rawPath.replace(/^\/+|\/+$/g, "")).toLowerCase();
      if (path.length === 0) return null;
      return `${host}/${path}`;
    }
  }

  const cleaned = stripGitSuffix(trimmed.replace(/\/+$/, ""));
  return cleaned.length === 0 ? null : cleaned;
}

export function hashGitRemoteUrl(raw: string): string | null {
  const normalized = normalizeGitRemoteUrl(raw);
  if (normalized === null) return null;
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
  return `repo:${digest}`;
}

export function resolveProjectIdentity(cwd: string): ProjectIdentityResult {
  const start = startingDirectory(cwd);
  if (start === null) {
    return { status: "outside_repo", projectRef: null, repoRoot: null };
  }

  let current = start;
  let gitRoot: string | null = null;

  for (;;) {
    const fromFile = readProjectIdFile(current);
    if (fromFile !== null) {
      return {
        status: "resolved",
        projectRef: fromFile,
        source: "file",
        repoRoot: current,
      };
    }

    if (existsSync(join(current, ".git"))) {
      gitRoot = current;
      break;
    }

    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  if (gitRoot === null) {
    return { status: "outside_repo", projectRef: null, repoRoot: null };
  }

  const remotes = readGitRemotes(gitRoot);
  const originUrls = remotes.get("origin");
  if (originUrls !== undefined && originUrls.length > 0) {
    const normalized = uniqueNormalized(originUrls);
    if (normalized.length === 1) {
      const url = normalized[0];
      if (url !== undefined) {
        const digest = createHash("sha256").update(url).digest("hex").slice(0, 32);
        return {
          status: "resolved",
          projectRef: `repo:${digest}`,
          source: "git_origin",
          repoRoot: gitRoot,
        };
      }
    }
    return {
      status: "ambiguous_remote",
      projectRef: null,
      repoRoot: gitRoot,
      remotes: ["origin"],
    };
  }

  const allUrls: string[] = [];
  for (const urls of remotes.values()) {
    allUrls.push(...urls);
  }
  const unique = uniqueNormalized(allUrls);
  if (unique.length === 1) {
    const url = unique[0];
    if (url !== undefined) {
      const digest = createHash("sha256").update(url).digest("hex").slice(0, 32);
      return {
        status: "resolved",
        projectRef: `repo:${digest}`,
        source: "git_remote",
        repoRoot: gitRoot,
      };
    }
  }

  return {
    status: "ambiguous_remote",
    projectRef: null,
    repoRoot: gitRoot,
    remotes: [...remotes.keys()].sort(),
  };
}

function startingDirectory(cwd: string): string | null {
  if (cwd.trim().length === 0) return null;
  const absolute = resolve(cwd);
  try {
    const info = statSync(absolute);
    return info.isDirectory() ? absolute : dirname(absolute);
  } catch {
    return absolute;
  }
}

function readProjectIdFile(dir: string): string | null {
  const file = join(dir, ".classify", "project-id");
  try {
    if (!statSync(file).isFile()) return null;
    return parseProjectId(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readGitRemotes(gitRoot: string): Map<string, string[]> {
  const dirs = resolveGitDirs(gitRoot);
  if (dirs === null) return new Map();

  const merged = new Map<string, string[]>();
  const configFiles = [join(dirs.commonDir, "config")];
  if (dirs.gitDir !== dirs.commonDir) {
    configFiles.push(join(dirs.gitDir, "config.worktree"));
  }

  for (const configFile of configFiles) {
    let text: string;
    try {
      text = readFileSync(configFile, "utf8");
    } catch {
      continue;
    }
    const parsed = parseGitConfigRemotes(text);
    for (const [name, urls] of parsed) {
      const existing = merged.get(name);
      if (existing === undefined) {
        merged.set(name, [...urls]);
      } else {
        existing.push(...urls);
      }
    }
  }
  return merged;
}

function resolveGitDirs(gitRoot: string): { readonly gitDir: string; readonly commonDir: string } | null {
  const dotGit = join(gitRoot, ".git");
  let info;
  try {
    info = lstatSync(dotGit);
  } catch {
    return null;
  }

  if (info.isDirectory()) {
    return { gitDir: dotGit, commonDir: dotGit };
  }

  if (!info.isFile()) return null;
  let content: string;
  try {
    content = readFileSync(dotGit, "utf8");
  } catch {
    return null;
  }
  const match = GITDIR_RE.exec(content);
  const rawGitDir = match?.[1]?.trim();
  if (rawGitDir === undefined || rawGitDir.length === 0) return null;

  const gitDir = resolve(gitRoot, rawGitDir);
  const commonFile = join(gitDir, "commondir");
  try {
    if (statSync(commonFile).isFile()) {
      const commonRaw = readFileSync(commonFile, "utf8").trim();
      if (commonRaw.length > 0) {
        return { gitDir, commonDir: resolve(gitDir, commonRaw) };
      }
    }
  } catch {
    return { gitDir, commonDir: gitDir };
  }
  return { gitDir, commonDir: gitDir };
}

function parseGitConfigRemotes(configText: string): Map<string, string[]> {
  const remotes = new Map<string, string[]>();
  let currentRemote: string | null = null;

  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith(";")) continue;

    if (line.startsWith("[")) {
      const section = SECTION_RE.exec(line);
      if (section !== null && (section[1] ?? "").toLowerCase() === "remote" && section[2] !== undefined) {
        currentRemote = unescapeQuoted(section[2]);
      } else {
        currentRemote = null;
      }
      continue;
    }

    if (currentRemote === null) continue;
    const kv = KV_RE.exec(line);
    if (kv === null) continue;
    if ((kv[1] ?? "").toLowerCase() !== "url") continue;

    const value = parseConfigValue(kv[2] ?? "");
    if (value.length === 0) continue;
    const list = remotes.get(currentRemote);
    if (list === undefined) {
      remotes.set(currentRemote, [value]);
    } else {
      list.push(value);
    }
  }

  return remotes;
}

function parseConfigValue(raw: string): string {
  let out = "";
  let inQuotes = false;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index] ?? "";
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === "#" || ch === ";")) break;
    out += ch;
  }
  return out.trim();
}

function unescapeQuoted(raw: string): string {
  return raw.replace(/\\(.)/g, "$1");
}

function stripGitSuffix(path: string): string {
  return path.replace(/\.git$/i, "").replace(/\/+$/, "");
}

function uniqueNormalized(urls: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const url of urls) {
    const normalized = normalizeGitRemoteUrl(url);
    if (normalized !== null) seen.add(normalized);
  }
  return [...seen];
}
