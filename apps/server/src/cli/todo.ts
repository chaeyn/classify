import { FeatureMissingError, type Params, type Result } from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import type { CliResult } from "./run.js";

export type TodoArgs =
  | { readonly action: "add"; readonly text: string; readonly brief: boolean }
  | { readonly action: "list" }
  | { readonly action: "done"; readonly id: string }
  | { readonly action: "rm"; readonly id: string };

export const TODO_USAGE = `  todo add [--brief] <text>            add a todo for today; --brief marks it from a briefing
  todo list                            list today's todos
  todo done <id>                       mark a todo done
  todo rm <id>                         remove a todo
`;

export function parseTodoArgs(argv: readonly string[]): TodoArgs {
  const [action, ...rest] = argv;
  if (action === "add") {
    let brief = false;
    const words: string[] = [];
    for (const token of rest) {
      if (token === "--brief") {
        brief = true;
        continue;
      }
      if (token.startsWith("-")) throw new UsageError(`unknown option ${token}`);
      words.push(token);
    }
    const text = words.join(" ").trim();
    if (text.length === 0) throw new UsageError("usage: classify todo add [--brief] <text>");
    return { action, text, brief };
  }
  if (action === "list") {
    if (rest.length > 0) throw new UsageError("todo list takes no arguments");
    return { action };
  }
  if (action === "done" || action === "rm") {
    const [id, ...extra] = rest;
    if (id === undefined || id.startsWith("-") || extra.length > 0) {
      throw new UsageError(`usage: classify todo ${action} <id>`);
    }
    return { action, id };
  }
  throw new UsageError("usage: classify todo add|list|done|rm");
}

export async function runTodo(args: TodoArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<CliResult> {
  if (args.action === "add") {
    const added = await todoCall(
      socketPath,
      "todo.add",
      { text: args.text, source: args.brief ? "brief" : "chat" },
      env,
    );
    return { exitCode: 0, stdout: `added ${added.id}  ${added.text}\n`, stderr: "" };
  }
  if (args.action === "list") {
    const listed = await todoCall(socketPath, "todo.list", {}, env);
    return { exitCode: 0, stdout: formatTodos(listed), stderr: "" };
  }
  if (args.action === "done") {
    const done = await todoCall(socketPath, "todo.set", { id: args.id, done: true }, env);
    return { exitCode: 0, stdout: `done ${done.id}  ${done.text}\n`, stderr: "" };
  }
  await todoCall(socketPath, "todo.remove", { id: args.id }, env);
  return { exitCode: 0, stdout: `removed ${args.id}\n`, stderr: "" };
}

export function formatTodos(result: Result<"todo.list">): string {
  if (result.todos.length === 0) return `${result.date}\nno todos\n`;
  const lines = result.todos.map((todo) => `${todo.done ? "[x]" : "[ ]"}  ${todo.id}  ${todo.text}\n`);
  return `${result.date}\n${lines.join("")}`;
}

async function todoCall<M extends "todo.list" | "todo.add" | "todo.set" | "todo.remove">(
  socketPath: string,
  method: M,
  params: Params<M>,
  env: NodeJS.ProcessEnv | undefined,
): Promise<Result<M>> {
  try {
    return await callMethod(socketPath, method, params, undefined, env);
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unknown_method") {
      throw new FeatureMissingError({ side: "server", feature: method });
    }
    throw error;
  }
}
