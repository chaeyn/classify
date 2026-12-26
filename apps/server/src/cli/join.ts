import { parsePairingLink, type KeyPairingLink } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";

export const JOIN_USAGE = `  join <link|primary> [--code <c>]     join a main device by pairing link or URL and exit
                                       set CLASSIFY_CF_ACCESS_CLIENT_ID and CLASSIFY_CF_ACCESS_CLIENT_SECRET
                                       (or MARU_CF_ACCESS_*) when the main device is behind Cloudflare Access
`;

const USAGE = "usage: classify join <link|primary> [--code <code>]";

export interface JoinArgs {
  readonly primary: string;
  readonly code: string;
  readonly link?: KeyPairingLink;
}

export function parseJoinArgs(argv: readonly string[]): JoinArgs {
  let primary: string | undefined;
  let code: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (token === "--code") {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("-")) throw new UsageError("missing value for --code");
      code = next;
      index += 1;
      continue;
    }
    if (token.startsWith("--code=")) {
      code = token.slice("--code=".length);
      if (code.length === 0) throw new UsageError("missing value for --code");
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (primary !== undefined) throw new UsageError(`unexpected argument ${token}`);
    primary = token;
  }
  if (primary === undefined) throw new UsageError(USAGE);
  const parsed = parsePairingLink(primary);
  const link = parsed?.kind === "key" ? parsed : null;
  if (link !== null) return { primary, code: link.code, link };
  if (code === undefined) throw new UsageError(USAGE);
  return { primary, code };
}
