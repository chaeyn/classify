import { randomUUID } from "node:crypto";
import type { ArtifactListEntry } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { formatCombinedArtifactLines, selectArtifactDocuments } from "./artifact-lines.js";
import { callMethod } from "./client.js";
import type { CliResult, RunOptions } from "./run.js";

const DOCUMENT_USAGE = `  artifact new [--title <text>] [--body <text>] [--parent <id>] [--kind page|collection]
       [--props <json>] [--schema <json>] [--views <json>]
                                       create a document
  artifact cat <id>                        print a document body
  artifact write <id> --body <text>        replace a document body
  artifact search [--limit <n>] [--within <id>] <query>
                                       find documents
  artifact backlinks <id>                  list documents that link here
  artifact mv <id> [--parent <id>|--root] [--position <text>]
                                       move a document
  artifact rm <id>                         move a document to the trash
  artifact restore <id>                    restore a document from the trash
  artifact revisions <id>                  list revisions
  artifact revert <id> <revision>          revert one revision
`;


export type ArtifactArgs =
  | {
      readonly action: "ls";
      readonly conversation?: string;
      readonly bot?: string;
    }
  | DocumentArgs;

export const ARTIFACT_USAGE = `  artifact ls [--conversation <id>] [--bot <id>]  list artifacts, newest first
${DOCUMENT_USAGE}`;

export function parseArtifactArgs(argv: readonly string[]): ArtifactArgs {
  const [first, ...rest] = argv;
  if (first !== undefined && first !== "ls") return parseDocumentArgs(argv);
  if (first !== "ls") throw new UsageError("usage: classify artifact ls [--conversation <id>] [--bot <id>]");
  let conversation: string | undefined;
  let bot: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === undefined) break;
    const named = listFlag(token);
    if (named === null) throw new UsageError(`unknown option ${token}`);
    const inline = token.includes("=") ? token.slice(token.indexOf("=") + 1) : undefined;
    const value = inline ?? rest[index + 1];
    if (value === undefined || value.length === 0 || (!token.includes("=") && value.startsWith("-"))) {
      throw new UsageError(`${named} needs a value`);
    }
    if (inline === undefined) index += 1;
    if (named === "--conversation") {
      if (conversation !== undefined) throw new UsageError("--conversation was given twice");
      conversation = value;
    } else {
      if (bot !== undefined) throw new UsageError("--bot was given twice");
      bot = value;
    }
  }
  return {
    action: "ls",
    ...(conversation === undefined ? {} : { conversation }),
    ...(bot === undefined ? {} : { bot }),
  };
}

function listFlag(token: string): "--conversation" | "--bot" | null {
  if (token === "--conversation" || token.startsWith("--conversation=")) return "--conversation";
  if (token === "--bot" || token.startsWith("--bot=")) return "--bot";
  return null;
}

export function formatArtifacts(artifacts: readonly ArtifactListEntry[]): string {
  return formatArtifactList(artifacts, []);
}

export function formatArtifactList(
  artifacts: readonly ArtifactListEntry[],
  documents: readonly {
    readonly id: string;
    readonly title: string;
    readonly updated: string;
    readonly trashedAt: string | null;
    readonly conversation?: string | null;
  }[],
): string {
  return formatCombinedArtifactLines(artifacts, documents);
}

export async function runArtifact(args: ArtifactArgs, socketPath: string, options: RunOptions): Promise<CliResult> {
  if (args.action !== "ls") {
    return { exitCode: 0, stdout: await runDocument(args, socketPath, options.env), stderr: "" };
  }
  const listed = await callMethod(
    socketPath,
    "artifact.list",
    {
      ...(args.conversation === undefined ? {} : { conversationId: args.conversation }),
      ...(args.bot === undefined ? {} : { botId: args.bot }),
    },
    undefined,
    options.env,
  );
  const listedDocuments = await callMethod(socketPath, "document.list", {}, undefined, options.env);
  const documents = selectArtifactDocuments(
    listedDocuments.documents,
    await artifactLineScope(args, socketPath, options.env),
  );
  return { exitCode: 0, stdout: formatArtifactList(listed.artifacts, documents), stderr: "" };
}

async function artifactLineScope(
  args: { readonly conversation?: string; readonly bot?: string },
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
): Promise<{ readonly conversation?: string; readonly bot?: string; readonly conversations?: readonly string[] }> {
  const conversation = args.conversation === undefined ? {} : { conversation: args.conversation };
  if (args.bot === undefined) return conversation;
  const roster = await callMethod(socketPath, "bot.list", {}, undefined, env);
  return {
    ...conversation,
    bot: args.bot,
    conversations: roster.conversations.filter((row) => row.bot === args.bot).map((row) => row.id),
  };
}

export type DocumentArgs =
  | {
      readonly action: "new";
      readonly title?: string;
      readonly body?: string;
      readonly parent?: string;
      readonly kind: "page" | "collection";
      readonly props?: Record<string, unknown>;
      readonly schema?: Record<string, unknown>;
      readonly views?: readonly unknown[];
    }
  | { readonly action: "cat"; readonly id: string }
  | { readonly action: "write"; readonly id: string; readonly body: string }
  | { readonly action: "search"; readonly query: string; readonly limit?: number; readonly within?: string }
  | { readonly action: "backlinks"; readonly id: string }
  | { readonly action: "mv"; readonly id: string; readonly parent?: string | null; readonly position?: string }
  | { readonly action: "rm"; readonly id: string }
  | { readonly action: "restore"; readonly id: string }
  | { readonly action: "revisions"; readonly id: string }
  | { readonly action: "revert"; readonly id: string; readonly revision: string };

const NEW_USAGE =
  "usage: classify artifact new [--title <text>] [--body <text>] [--parent <id>] [--kind page|collection] [--props <json>] [--schema <json>] [--views <json>]";
const CAT_USAGE = "usage: classify artifact cat <id>";
const WRITE_USAGE = "usage: classify artifact write <id> --body <text>";
const SEARCH_USAGE = "usage: classify artifact search [--limit <n>] [--within <id>] <query>";
const BACKLINKS_USAGE = "usage: classify artifact backlinks <id>";
const MOVE_USAGE = "usage: classify artifact mv <id> [--parent <id>|--root] [--position <text>]";
const REVERT_USAGE = "usage: classify artifact revert <id> <revision>";
const COMMANDS = "usage: classify artifact ls | new | cat | write | search | backlinks | mv | rm | restore | revisions | revert";

interface Placed {
  readonly parent: string | null;
  readonly position: string;
}

export function nextPosition(documents: readonly { readonly parent: string | null; readonly position: string }[], parent: string | null): string {
  const siblings = documents.filter((document) => document.parent === parent);
  siblings.sort((left, right) => {
    if (left.position < right.position) return -1;
    if (left.position > right.position) return 1;
    return 0;
  });
  const last = siblings.at(-1);
  return last === undefined ? "a0" : `${last.position}0`;
}

export function parseDocumentArgs(argv: readonly string[]): DocumentArgs {
  const [action, ...rest] = argv;
  if (action === "new") return { action, ...parseNew(rest) };
  if (action === "cat") return { action, id: oneId(rest, CAT_USAGE) };
  if (action === "write") return parseWrite(rest);
  if (action === "search") return parseSearch(rest);
  if (action === "backlinks") return { action, id: oneId(rest, BACKLINKS_USAGE) };
  if (action === "mv") return parseMove(rest);
  if (action === "rm") return { action, id: oneId(rest, "usage: classify artifact rm <id>") };
  if (action === "restore") return { action, id: oneId(rest, "usage: classify artifact restore <id>") };
  if (action === "revisions") return { action, id: oneId(rest, "usage: classify artifact revisions <id>") };
  if (action === "revert") return parseRevert(rest);
  throw new UsageError(COMMANDS);
}

async function runDocument(args: DocumentArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "new") {
    const listed = await callMethod(socketPath, "document.list", {}, undefined, env);
    const placed = place(listed.documents, args.parent);
    const created = await callMethod(
      socketPath,
      "document.create",
      {
        id: randomUUID(),
        kind: args.kind,
        parent: placed.parent,
        position: placed.position,
        key: randomUUID(),
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.body === undefined ? {} : { body: args.body }),
        ...(args.props === undefined ? {} : { props: args.props }),
        ...(args.schema === undefined ? {} : { schema: args.schema }),
      },
      undefined,
      env,
    );
    if (args.views !== undefined) await (await loadBody()).pushViews(socketPath, created.id, args.views, env);
    return `created ${created.id}\n`;
  }
  if (args.action === "cat") return (await loadBody()).readBody(socketPath, args.id, env);
  if (args.action === "search") return runSearch(socketPath, args, env);
  if (args.action === "backlinks") {
    const listed = await callMethod(socketPath, "document.backlinks", { id: args.id }, undefined, env);
    return formatBacklinks(listed.links);
  }
  if (args.action === "mv") return moveDocument(args, socketPath, env);
  if (args.action === "rm") {
    await callMethod(socketPath, "document.trash", { id: args.id, key: randomUUID() }, undefined, env);
    return `trashed ${args.id}\n`;
  }
  if (args.action === "restore") {
    await callMethod(socketPath, "document.restore", { id: args.id, key: randomUUID() }, undefined, env);
    return `restored ${args.id}\n`;
  }
  if (args.action === "revisions") return listRevisions(socketPath, args.id, env);
  if (args.action === "revert") {
    await callMethod(
      socketPath,
      "document.revert",
      { id: args.id, revision: args.revision, key: randomUUID() },
      undefined,
      env,
    );
    return `reverted ${args.id}\n`;
  }
  return (await loadBody()).writeBody(socketPath, args, env);
}

async function runSearch(
  socketPath: string,
  args: { readonly query: string; readonly limit?: number; readonly within?: string },
  env: NodeJS.ProcessEnv | undefined,
): Promise<string> {
  const started = performance.now();
  const found = await callMethod(
    socketPath,
    "document.search",
    {
      query: args.query,
      ...(args.limit === undefined ? {} : { limit: args.limit }),
      ...(args.within === undefined ? {} : { within: args.within }),
    },
    undefined,
    env,
  );
  const elapsed = Math.round(performance.now() - started);
  return formatSearch(found.documents, elapsed);
}

function formatSearch(
  documents: readonly { readonly id: string; readonly title: string; readonly path: string; readonly snippet: string }[],
  elapsed: number,
): string {
  const lines = documents.length === 0 ? "no matches\n" : documents.map((document) => formatHit(document)).join("");
  return `${lines}in ${String(elapsed)} ms\n`;
}

function formatHit(document: { readonly id: string; readonly title: string; readonly path: string; readonly snippet: string }): string {
  const place = document.path.length === 0 ? "" : `  ${document.path}\n`;
  return `${document.id} ${document.title}\n${place}  ${document.snippet}\n`;
}

function formatBacklinks(links: readonly { readonly id: string; readonly title: string; readonly snippet: string }[]): string {
  if (links.length === 0) return "no backlinks\n";
  return links.map((link) => `${link.id} ${link.title}\n  ${link.snippet}\n`).join("");
}

async function moveDocument(
  args: { readonly id: string; readonly parent?: string | null; readonly position?: string },
  socketPath: string,
  env: NodeJS.ProcessEnv | undefined,
): Promise<string> {
  const listed = await callMethod(socketPath, "document.list", {}, undefined, env);
  const current = listed.documents.find((document) => document.id === args.id);
  const parent = args.parent === undefined ? (current?.parent ?? null) : args.parent;
  const siblings = listed.documents.filter((document) => document.id !== args.id);
  const position = args.position ?? nextPosition(siblings, parent);
  await callMethod(socketPath, "document.move", { id: args.id, parent, position, key: randomUUID() }, undefined, env);
  return `moved ${args.id}\n`;
}

async function listRevisions(socketPath: string, id: string, env: NodeJS.ProcessEnv | undefined): Promise<string> {
  const listed = await callMethod(socketPath, "document.revisions", { id }, undefined, env);
  if (listed.revisions.length === 0) return "no revisions\n";
  return listed.revisions.map((revision) => `${revision.id} ${revision.created} ${revision.author}\n`).join("");
}

function place(documents: readonly { readonly parent: string | null; readonly position: string }[], parent: string | undefined): Placed {
  const resolved = parent ?? null;
  return { parent: resolved, position: nextPosition(documents, resolved) };
}

function jsonObject(value: string, flag: string): Record<string, unknown> {
  const parsed = jsonValue(value, flag);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new UsageError(`${flag} is a JSON object`);
  return Object.fromEntries(Object.entries(parsed));
}

function jsonArray(value: string, flag: string): readonly unknown[] {
  const parsed = jsonValue(value, flag);
  if (!Array.isArray(parsed)) throw new UsageError(`${flag} is a JSON array`);
  return parsed;
}

function jsonValue(value: string, flag: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new UsageError(`${flag} is JSON`);
  }
}

function parseNew(argv: readonly string[]): {
  title?: string;
  body?: string;
  parent?: string;
  kind: "page" | "collection";
  props?: Record<string, unknown>;
  schema?: Record<string, unknown>;
  views?: readonly unknown[];
} {
  let title: string | undefined;
  let body: string | undefined;
  let parent: string | undefined;
  let props: Record<string, unknown> | undefined;
  let schema: Record<string, unknown> | undefined;
  let views: readonly unknown[] | undefined;
  let kind: "page" | "collection" = "page";
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (isFlag(token, "--title")) {
      if (title !== undefined) throw new UsageError("--title was given twice");
      const read = readFlag(argv, index, "--title", NEW_USAGE, true);
      title = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--body")) {
      if (body !== undefined) throw new UsageError("--body was given twice");
      const read = readFlag(argv, index, "--body", NEW_USAGE, true);
      body = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--parent")) {
      if (parent !== undefined) throw new UsageError("--parent was given twice");
      const read = readFlag(argv, index, "--parent", NEW_USAGE, false);
      if (read.value.length === 0) throw new UsageError(NEW_USAGE);
      parent = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--kind")) {
      const read = readFlag(argv, index, "--kind", NEW_USAGE, false);
      if (read.value !== "page" && read.value !== "collection") throw new UsageError(NEW_USAGE);
      kind = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--props")) {
      if (props !== undefined) throw new UsageError("--props was given twice");
      const read = readFlag(argv, index, "--props", NEW_USAGE, true);
      props = jsonObject(read.value, "--props");
      index = read.next;
      continue;
    }
    if (isFlag(token, "--schema")) {
      if (schema !== undefined) throw new UsageError("--schema was given twice");
      const read = readFlag(argv, index, "--schema", NEW_USAGE, true);
      schema = jsonObject(read.value, "--schema");
      index = read.next;
      continue;
    }
    if (isFlag(token, "--views")) {
      if (views !== undefined) throw new UsageError("--views was given twice");
      const read = readFlag(argv, index, "--views", NEW_USAGE, true);
      views = jsonArray(read.value, "--views");
      index = read.next;
      continue;
    }
    throw new UsageError(token.startsWith("-") ? `unknown option ${token}` : NEW_USAGE);
  }
  return {
    kind,
    ...(title === undefined ? {} : { title }),
    ...(body === undefined ? {} : { body }),
    ...(parent === undefined ? {} : { parent }),
    ...(props === undefined ? {} : { props }),
    ...(schema === undefined ? {} : { schema }),
    ...(views === undefined ? {} : { views }),
  };
}

function parseSearch(argv: readonly string[]): { action: "search"; query: string; limit?: number; within?: string } {
  let limit: number | undefined;
  let within: string | undefined;
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (isFlag(token, "--limit")) {
      if (limit !== undefined) throw new UsageError("--limit was given twice");
      const read = readFlag(argv, index, "--limit", SEARCH_USAGE, false);
      if (!/^[0-9]+$/u.test(read.value)) throw new UsageError(SEARCH_USAGE);
      const parsed = Number(read.value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new UsageError(SEARCH_USAGE);
      limit = parsed;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--within")) {
      if (within !== undefined) throw new UsageError("--within was given twice");
      const read = readFlag(argv, index, "--within", SEARCH_USAGE, false);
      if (read.value.length === 0) throw new UsageError(SEARCH_USAGE);
      within = read.value;
      index = read.next;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    words.push(token);
  }
  const query = words.join(" ");
  if (query.length === 0 || query.length > 1000) throw new UsageError(SEARCH_USAGE);
  return {
    action: "search",
    query,
    ...(limit === undefined ? {} : { limit }),
    ...(within === undefined ? {} : { within }),
  };
}

function parseMove(argv: readonly string[]): { action: "mv"; id: string; parent?: string | null; position?: string } {
  let id: string | undefined;
  let parent: string | null | undefined;
  let position: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--root") {
      if (parent !== undefined) throw new UsageError(MOVE_USAGE);
      parent = null;
      continue;
    }
    if (isFlag(token, "--parent")) {
      if (parent !== undefined) throw new UsageError(MOVE_USAGE);
      const read = readFlag(argv, index, "--parent", MOVE_USAGE, false);
      if (read.value.length === 0) throw new UsageError(MOVE_USAGE);
      parent = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--position")) {
      if (position !== undefined) throw new UsageError("--position was given twice");
      const read = readFlag(argv, index, "--position", MOVE_USAGE, false);
      if (read.value.length === 0) throw new UsageError(MOVE_USAGE);
      position = read.value;
      index = read.next;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError(MOVE_USAGE);
    id = token;
  }
  if (id === undefined || id.length === 0 || (parent === undefined && position === undefined)) throw new UsageError(MOVE_USAGE);
  return {
    action: "mv",
    id,
    ...(parent === undefined ? {} : { parent }),
    ...(position === undefined ? {} : { position }),
  };
}

function parseRevert(argv: readonly string[]): { action: "revert"; id: string; revision: string } {
  const id = argv[0];
  const revision = argv[1];
  if (
    id === undefined ||
    revision === undefined ||
    id.length === 0 ||
    revision.length === 0 ||
    id.startsWith("-") ||
    revision.startsWith("-") ||
    argv.length !== 2
  ) {
    throw new UsageError(REVERT_USAGE);
  }
  return { action: "revert", id, revision };
}

function parseWrite(argv: readonly string[]): { action: "write"; id: string; body: string } {
  let id: string | undefined;
  let body: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (isFlag(token, "--body")) {
      if (body !== undefined) throw new UsageError("--body was given twice");
      const read = readFlag(argv, index, "--body", WRITE_USAGE, true);
      body = read.value;
      index = read.next;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError(WRITE_USAGE);
    id = token;
  }
  if (id === undefined || id.length === 0 || body === undefined) throw new UsageError(WRITE_USAGE);
  return { action: "write", id, body };
}

function oneId(argv: readonly string[], usage: string): string {
  const id = argv[0];
  if (id === undefined || id.length === 0 || id.startsWith("-") || argv.length !== 1) throw new UsageError(usage);
  return id;
}

function isFlag(token: string, flag: string): boolean {
  return token === flag || token.startsWith(`${flag}=`);
}

function readFlag(
  argv: readonly string[],
  index: number,
  flag: string,
  usage: string,
  allowDash: boolean,
): { readonly value: string; readonly next: number } {
  const token = argv[index];
  const prefix = `${flag}=`;
  if (token !== undefined && token.startsWith(prefix)) return { value: token.slice(prefix.length), next: index };
  const value = argv[index + 1];
  if (value === undefined || (!allowDash && value.startsWith("-"))) throw new UsageError(usage);
  return { value, next: index + 1 };
}

function loadBody() {
  return import("./artifact-body.js");
}
