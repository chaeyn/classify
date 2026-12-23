import { FILTER_OPERATORS } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const OPERATORS = new Set<string>(FILTER_OPERATORS);

interface CollectionFilter {
  readonly property: string;
  readonly operator: (typeof FILTER_OPERATORS)[number];
  readonly value?: unknown;
}

export interface CollectionArgs {
  readonly id: string;
  readonly view?: string;
  readonly filters: readonly CollectionFilter[];
  readonly sorts: readonly { readonly property: string; readonly direction: "asc" | "desc" }[];
  readonly limit?: number;
  readonly cursor?: string;
}

export const COLLECTION_USAGE = `  collection query <id> [--view <id>] [--filter <property> <op> [value]]
       [--sort <property> asc|desc] [--limit <n>] [--cursor <token>]
                                       query a collection
`;

const QUERY_USAGE =
  "usage: classify collection query <id> [--view <id>] [--filter <property> <op> [value]] [--sort <property> asc|desc] [--limit <n>] [--cursor <token>]";

export function parseCollectionArgs(argv: readonly string[]): CollectionArgs {
  if (argv[0] !== "query") throw new UsageError(QUERY_USAGE);
  let id: string | undefined;
  let view: string | undefined;
  let limit: number | undefined;
  let cursor: string | undefined;
  const filters: CollectionFilter[] = [];
  const sorts: { property: string; direction: "asc" | "desc" }[] = [];
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (isFlag(token, "--view")) {
      if (view !== undefined) throw new UsageError("--view was given twice");
      const read = flagValue(argv, index, "--view");
      view = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--limit")) {
      if (limit !== undefined) throw new UsageError("--limit was given twice");
      const read = flagValue(argv, index, "--limit");
      if (!/^[0-9]+$/.test(read.value)) throw new UsageError("--limit is a number");
      const parsed = Number(read.value);
      if (parsed < 1 || parsed > 10_000) throw new UsageError("--limit is a number");
      limit = parsed;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--cursor")) {
      if (cursor !== undefined) throw new UsageError("--cursor was given twice");
      const read = flagValue(argv, index, "--cursor");
      cursor = read.value;
      index = read.next;
      continue;
    }
    if (isFlag(token, "--sort")) {
      const property = flagValue(argv, index, "--sort");
      const direction = argv[property.next + 1];
      if (direction !== "asc" && direction !== "desc") throw new UsageError(QUERY_USAGE);
      sorts.push({ property: property.value, direction });
      index = property.next + 1;
      continue;
    }
    if (isFlag(token, "--filter")) {
      const property = flagValue(argv, index, "--filter");
      const operator = argv[property.next + 1];
      if (operator === undefined || !isOperator(operator)) throw new UsageError(QUERY_USAGE);
      if (operator === "is_empty" || operator === "is_not_empty") {
        filters.push({ property: property.value, operator });
        index = property.next + 1;
        continue;
      }
      const raw = argv[property.next + 2];
      if (raw === undefined || raw.startsWith("--")) throw new UsageError(QUERY_USAGE);
      filters.push({ property: property.value, operator, value: filterValue(raw) });
      index = property.next + 2;
      continue;
    }
    if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
    if (id !== undefined) throw new UsageError(QUERY_USAGE);
    id = token;
  }
  if (id === undefined || id.length === 0) throw new UsageError(QUERY_USAGE);
  return {
    id,
    filters,
    sorts,
    ...(view === undefined ? {} : { view }),
    ...(limit === undefined ? {} : { limit }),
    ...(cursor === undefined ? {} : { cursor }),
  };
}

export async function runCollection(args: CollectionArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const result = await callMethod(
    socketPath,
    "collection.query",
    {
      id: args.id,
      ...(args.view === undefined ? {} : { view: args.view }),
      ...(args.filters.length === 0 ? {} : { filters: args.filters.map((filter) => filterParam(filter)) }),
      ...(args.sorts.length === 0 ? {} : { sorts: args.sorts }),
      ...(args.limit === undefined ? {} : { limit: args.limit }),
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
    },
    undefined,
    env,
  );
  return formatCollection(result);
}

function formatCollection(result: {
  readonly rows: readonly { readonly id: string; readonly title: string }[];
  readonly groups: readonly { readonly name: string; readonly rows: readonly string[] }[] | null;
  readonly nextCursor: string | null;
}): string {
  if (result.rows.length === 0) return "no rows\n";
  const lines: string[] = [];
  if (result.groups !== null) {
    const byId = new Map(result.rows.map((row) => [row.id, row.title]));
    for (const group of result.groups) {
      lines.push(group.name.length === 0 ? "(none)" : group.name);
      for (const id of group.rows) {
        const title = byId.get(id);
        if (title === undefined) continue;
        lines.push(`  ${id} ${title}`);
      }
    }
  } else {
    for (const row of result.rows) lines.push(`${row.id} ${row.title}`);
  }
  if (result.nextCursor !== null) lines.push(`next ${result.nextCursor}`);
  return `${lines.join("\n")}\n`;
}

function filterParam(filter: CollectionFilter): CollectionFilter {
  if (filter.value === undefined) return { property: filter.property, operator: filter.operator };
  return filter;
}

function filterValue(token: string): unknown {
  try {
    return JSON.parse(token) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return token;
  }
}

function isOperator(value: string): value is (typeof FILTER_OPERATORS)[number] {
  return OPERATORS.has(value);
}

function isFlag(token: string, flag: string): boolean {
  return token === flag || token.startsWith(`${flag}=`);
}

function flagValue(argv: readonly string[], index: number, flag: string): { readonly value: string; readonly next: number } {
  const token = argv[index];
  const prefix = `${flag}=`;
  if (token !== undefined && token.startsWith(prefix)) {
    if (token.length === prefix.length) throw new UsageError(QUERY_USAGE);
    return { value: token.slice(prefix.length), next: index };
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) throw new UsageError(QUERY_USAGE);
  return { value, next: index + 1 };
}
