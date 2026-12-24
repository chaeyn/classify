import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOW_PREFIX, addEntry, normalizeEntry, readRecord, removeEntry, type AllowKv } from "../src/allow.ts";

const WORKER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = `Usage: node scripts/allow-list.ts <command> [--local]

  add <email or @domain> [--note <text>]   invite an account or a whole domain
  remove <email or @domain>                remove it and revoke its grants
  list                                     print the hashed entries and notes`;

type ListKv = AllowKv & { list(prefix: string): Promise<string[]> };

function wranglerKv(location: "--local" | "--remote"): ListKv {
  const [command = "npx", ...prefix] = (process.env.CLASSIFY_WRANGLER ?? "npx wrangler").split(" ").filter(Boolean);
  const run = (args: readonly string[]): string =>
    execFileSync(command, [...prefix, "kv", "key", ...args, "--binding", "OAUTH_KV", location], {
      cwd: WORKER_DIR,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
  return {
    get: (key) => {
      const out = run(["get", key, "--text"]);
      return Promise.resolve(out.trim() === "Value not found" ? null : out.replace(/\n$/, ""));
    },
    put: (key, value) => {
      run(["put", key, value]);
      return Promise.resolve();
    },
    delete: (key) => {
      run(["delete", key]);
      return Promise.resolve();
    },
    list: (prefix) => {
      const parsed: unknown = JSON.parse(run(["list", "--prefix", prefix]));
      if (!Array.isArray(parsed)) return Promise.resolve([]);
      return Promise.resolve(
        parsed.flatMap((item: unknown) =>
          typeof item === "object" && item !== null && "name" in item && typeof item.name === "string" ? [item.name] : [],
        ),
      );
    },
  };
}

function takeNote(args: readonly string[]): { readonly note: string; readonly rest: readonly string[] } {
  const at = args.indexOf("--note");
  if (at < 0) return { note: "", rest: args };
  const value = args[at + 1];
  if (value === undefined) throw new Error("--note needs a value");
  const note = value.trim().slice(0, 80);
  if (note.includes("@")) throw new Error("a note must not contain an email address");
  return { note, rest: [...args.slice(0, at), ...args.slice(at + 2)] };
}

function entryArg(args: readonly string[]): string {
  if (args.length !== 1) throw new Error(USAGE);
  const entry = normalizeEntry(args[0]);
  if (entry === null) throw new Error("give an email address or @domain");
  return entry;
}

async function main(argv: readonly string[]): Promise<void> {
  const args = argv.filter((arg) => arg !== "--local");
  const kv = wranglerKv(argv.includes("--local") ? "--local" : "--remote");
  const [command, ...rest] = args;
  if (command === "add") {
    const { note, rest: positional } = takeNote(rest);
    const hash = await addEntry(kv, entryArg(positional), note, new Date().toISOString());
    console.log(`Added ${hash.slice(0, 12)}${note ? ` (${note})` : ""}.`);
    return;
  }
  if (command === "remove") {
    const { hash, revoked } = await removeEntry(kv, entryArg(rest));
    console.log(`Removed ${hash.slice(0, 12)} and revoked ${String(revoked)} ${revoked === 1 ? "grant" : "grants"}.`);
    return;
  }
  if (command === "list" && rest.length === 0) {
    const keys = await kv.list(ALLOW_PREFIX);
    if (keys.length === 0) console.log("The allow list is empty. Nobody can sign in.");
    for (const key of keys) {
      const record = readRecord(await kv.get(key)) ?? {};
      const note = typeof record.note === "string" && record.note.length > 0 ? record.note : "-";
      const added = typeof record.added === "string" ? record.added.slice(0, 10) : "-";
      console.log(`${key.slice(ALLOW_PREFIX.length, ALLOW_PREFIX.length + 12)}  ${added}  ${note}`);
    }
    return;
  }
  throw new Error(USAGE);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
