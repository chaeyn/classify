import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { FeatureMissingError, type VaultStatus } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

export type VaultArgs =
  | { readonly action: "status" }
  | { readonly action: "use"; readonly path: string; readonly initGit: boolean; readonly bring: boolean }
  | { readonly action: "embeddings"; readonly url: string | null; readonly model: string | null };

export const VAULT_USAGE = `  vault                                print the notes vault folder
  vault use <folder> [--init-git] [--bring]
                                       use an existing folder as the notes vault; --bring copies the current notes into it
  vault embeddings <url> [--model <name>]  search notes by meaning with an OpenAI-compatible embeddings server
  vault embeddings off                 search notes by keywords only
`;

export const SEMANTIC_DOWN = "Notes semantic search: the embeddings server does not answer; keyword search is used.";

const EMBEDDINGS_USAGE = "usage: classify vault embeddings <url> [--model <name>] | classify vault embeddings off";

export function parseVaultArgs(argv: readonly string[], cwd: string = process.cwd()): VaultArgs {
  const [action, ...rest] = argv;
  if (action === undefined || action === "status") {
    if (rest.length > 0) throw new UsageError("classify vault takes no arguments");
    return { action: "status" };
  }
  if (action === "embeddings") return parseEmbeddingsArgs(rest);
  if (action !== "use") throw new UsageError("usage: classify vault | classify vault use <folder> [--init-git] [--bring] | classify vault embeddings <url>");
  let path: string | undefined;
  let initGit = false;
  let bring = false;
  for (const token of rest) {
    if (token === "--init-git") {
      initGit = true;
      continue;
    }
    if (token === "--bring") {
      bring = true;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (path !== undefined) throw new UsageError("give one folder");
    path = token;
  }
  if (path === undefined || path.length === 0) throw new UsageError("usage: classify vault use <folder> [--init-git] [--bring]");
  return { action: "use", path: isAbsolute(path) ? path : resolve(cwd, path), initGit, bring };
}

function parseEmbeddingsArgs(rest: readonly string[]): VaultArgs {
  let url: string | undefined;
  let model: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? "";
    if (token === "--model") {
      const name = rest[index + 1]?.trim();
      if (name === undefined || name.length === 0 || name.startsWith("-")) throw new UsageError("--model needs a model name");
      model = name;
      index += 1;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (url !== undefined) throw new UsageError(EMBEDDINGS_USAGE);
    url = token;
  }
  if (url === undefined) throw new UsageError(EMBEDDINGS_USAGE);
  if (url === "off") {
    if (model !== null) throw new UsageError("classify vault embeddings off takes no --model");
    return { action: "embeddings", url: null, model: null };
  }
  if (!/^https?:\/\/\S+$/u.test(url)) throw new UsageError("the embeddings server must be an http or https URL");
  return { action: "embeddings", url, model };
}

export async function runVault(args: VaultArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "status") return describe(await callMethod(socketPath, "vault.status", {}, undefined, env));
  if (args.action === "embeddings") {
    const params = { key: randomUUID(), url: args.url, ...(args.model === null ? {} : { model: args.model }) };
    const status = await callMethod(socketPath, "vault.embeddings", params, undefined, env).catch((error: unknown) => {
      if (error instanceof DaemonError && error.code === "unknown_method") throw new FeatureMissingError({ side: "server", feature: "vault.embeddings" });
      throw error;
    });
    return describe(status);
  }
  const status = await callMethod(
    socketPath,
    "vault.use",
    { path: args.path, key: randomUUID(), ...(args.initGit ? { initGit: true } : {}), ...(args.bring ? { bring: true } : {}) },
    undefined,
    env,
  );
  return describe(status);
}

function describe(status: VaultStatus): string {
  const git = status.git ? "every change is a git commit" : "changes are not committed (git is not available)";
  return `${status.path}\n${String(status.notes)} notes, ${git}\n${runLine(status.lastRun)}\n${embeddingsLines(status.embeddings)}`;
}

export function embeddingsLines(embeddings: VaultStatus["embeddings"]): string {
  if (embeddings === undefined) return "";
  const where = embeddings.local ? "local" : "external; private folders and local-only sources are not sent";
  const model = embeddings.model === undefined ? "" : `, model ${embeddings.model}`;
  return `Semantic search: ${embeddings.url} (${where}${model})\n${embeddings.answering ? "" : `${SEMANTIC_DOWN}\n`}`;
}

export function runLine(run: VaultStatus["lastRun"]): string {
  if (run === undefined) return "Tidying has not run yet";
  const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? "" : "s"}`;
  const tokens = run.inputTokens + run.outputTokens;
  const parts = [`${plural(run.seen, "note")} seen`, `${plural(run.written, "note")} written`, plural(run.proposals, "proposal")];
  if (tokens > 0) parts.push(plural(tokens, "token"));
  const when = `${run.ended.slice(0, 16).replace("T", " ")} UTC`;
  return `Last ${run.kind} run ${when}: ${parts.join(", ")}${run.error === undefined ? "" : `; failed: ${run.error}`}`;
}
