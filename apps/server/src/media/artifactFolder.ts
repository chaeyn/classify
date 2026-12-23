import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { ARTIFACT_FILE_LIMIT, artifactPath, nfc, parse } from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";

interface CollectedArtifactFile {
  readonly path: string;
  readonly absolute: string;
  readonly size: number;
}

interface SecretsIdentity {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
}

export async function collectArtifactFolder(input: {
  readonly root: string;
  readonly limitBytes: number;
  readonly secretsPath: string;
}): Promise<CollectedArtifactFile[]> {
  let root: string;
  try {
    root = await realpath(input.root);
  } catch (error) {
    throw new MethodError("not_found", "the file is not in the bot folder", { cause: error });
  }
  const secrets = await secretsIdentity(input.secretsPath);
  const found: CollectedArtifactFile[] = [];
  let total = 0;
  await walk(root, root, input.limitBytes, secrets, found, () => total, (size) => {
    total += size;
  });
  found.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  if (!found.some((file) => file.path === "index.html")) {
    throw new MethodError("invalid_params", "the folder has no index.html");
  }
  return found;
}

async function walk(
  root: string,
  dir: string,
  limitBytes: number,
  secrets: SecretsIdentity | null,
  found: CollectedArtifactFile[],
  total: () => number,
  add: (size: number) => void,
): Promise<void> {
  const names = await readdir(dir);
  for (const name of names) {
    if (name === "." || name === ".." || name.includes("/") || name.includes("\\") || hasControl(name)) {
      throw new MethodError("invalid_params", "a file name is not allowed");
    }
    const full = join(dir, name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) await refuseLink(root, full, secrets);
    if (info.isDirectory()) {
      await walk(root, full, limitBytes, secrets, found, total, add);
      continue;
    }
    if (!info.isFile()) throw new MethodError("invalid_params", "the folder may only contain regular files");
    if (secrets !== null && info.dev === secrets.dev && info.ino === secrets.ino) {
      throw new MethodError("forbidden", "refusing to copy the secrets file");
    }
    let real: string;
    try {
      real = await realpath(full);
    } catch (error) {
      throw new MethodError("forbidden", "the file is outside the bot folder", { cause: error });
    }
    if (secrets !== null && real === secrets.path) {
      throw new MethodError("forbidden", "refusing to copy the secrets file");
    }
    if (!inside(root, real)) throw new MethodError("forbidden", "the file is outside the bot folder");
    if (found.length >= ARTIFACT_FILE_LIMIT) {
      throw new MethodError("invalid_params", "the folder has more than 200 files");
    }
    if (total() + info.size > limitBytes) {
      throw new MethodError("invalid_params", "the folder is over the size limit");
    }
    const path = relativePosix(root, full);
    found.push({ path, absolute: full, size: info.size });
    add(info.size);
  }
}

async function refuseLink(root: string, full: string, secrets: SecretsIdentity | null): Promise<never> {
  const rel = relativePosix(root, full);
  let real: string;
  try {
    real = await realpath(full);
  } catch {
    throw new MethodError("forbidden", `a symlink points outside the folder: ${rel}`);
  }
  let target;
  try {
    target = await stat(real);
  } catch {
    throw new MethodError("forbidden", `a symlink points outside the folder: ${rel}`);
  }
  if (secrets !== null && (real === secrets.path || (target.dev === secrets.dev && target.ino === secrets.ino))) {
    throw new MethodError("forbidden", "refusing to copy the secrets file");
  }
  if (!inside(root, real)) throw new MethodError("forbidden", `a symlink points outside the folder: ${rel}`);
  throw new MethodError("invalid_params", "the folder may only contain regular files");
}

function relativePosix(root: string, full: string): string {
  const rel = relative(root, full);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new MethodError("forbidden", "the file is outside the bot folder");
  }
  const parts = rel.split(sep).map((part) => nfc(part));
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
    throw new MethodError("invalid_params", "a file path is not allowed");
  }
  for (const part of parts) {
    if (part.includes("\\") || hasControl(part)) throw new MethodError("invalid_params", "a file name is not allowed");
  }
  const path = parts.join("/");
  if (path.length > 1024 || !parse(artifactPath, path).ok) {
    throw new MethodError("invalid_params", "a file path is not allowed");
  }
  return path;
}

async function secretsIdentity(secretsPath: string): Promise<SecretsIdentity | null> {
  try {
    const linked = await lstat(secretsPath);
    if (linked.isSymbolicLink()) {
      const path = await realpath(secretsPath);
      const info = await stat(path);
      return { path, dev: info.dev, ino: info.ino };
    }
    const path = linked.isFile() ? secretsPath : await realpath(secretsPath);
    return { path, dev: linked.dev, ino: linked.ino };
  } catch {
    return null;
  }
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
