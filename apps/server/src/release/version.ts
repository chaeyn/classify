import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseReleaseVersion } from "@chaeyn/classify-protocol";

/** Written by `install.sh --server` and the Beta build: the release this tree was built as. */
const RELEASE_STAMP_FILE = "release-version";

let cached: string | null = null;

/**
 * The release this server was built as. `install.sh --server` and the Beta build write it
 * to `apps/server/release-version`. Without that stamp the server is a checkout of an
 * unknown commit, so it reports its `package.json` line as `X.Y.Z-beta.0`, below every
 * Beta build of that line. The same path works from `src/` and from `dist/`.
 */
export function serverVersion(): string {
  if (cached !== null) return cached;
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  cached = versionFrom(
    readStamp(join(root, RELEASE_STAMP_FILE)),
    readPackageVersion(join(root, "package.json")),
  );
  return cached;
}

export function versionFrom(
  stamp: string | null,
  packageVersion: string,
): string {
  if (stamp !== null && parseReleaseVersion(stamp)) return stamp;
  const parsed = parseReleaseVersion(packageVersion);
  if (!parsed || parsed.channel !== null) return packageVersion;
  return `${String(parsed.major)}.${String(parsed.minor)}.${String(parsed.patch)}-beta.0`;
}

function readStamp(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

function readPackageVersion(path: string): string {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("version" in raw) ||
    typeof raw.version !== "string"
  ) {
    throw new Error("server package.json has no version");
  }
  return raw.version;
}
