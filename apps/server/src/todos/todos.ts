import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { TODO_DAILY_LIMIT, TODO_TEXT_MAX, type Params, type Result, type Todo, type TodoSource } from "@chaeyn/classify-protocol";
import { withTransaction } from "../db/database.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";

const COLUMNS = "id, date, text, done, source, created_at, done_at";
const ORDER = "done ASC, CASE WHEN done = 0 THEN created_at ELSE done_at END ASC, created_at ASC, rowid ASC";

export function localDate(now: Date): string {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function listTodos(db: DatabaseSync, params: Params<"todo.list">, now: Date): Result<"todo.list"> {
  const date = params.date ?? localDate(now);
  const rows = db.prepare(`SELECT ${COLUMNS} FROM todos WHERE date = ? ORDER BY ${ORDER}`).all(date);
  return { date, todos: rows.map(toTodo) };
}

export function addTodo(db: DatabaseSync, params: Params<"todo.add">, now: Date): Todo {
  const todoText = normalizeText(params.text);
  const date = localDate(now);
  const createdAt = now.toISOString();
  return withTransaction(db, () => {
    const existing = db
      .prepare(`SELECT ${COLUMNS} FROM todos WHERE date = ? AND done = 0 AND text = ? ORDER BY ${ORDER} LIMIT 1`)
      .get(date, todoText);
    if (existing !== undefined) return toTodo(existing);
    const total = db.prepare("SELECT count(*) AS n FROM todos WHERE date = ?").get(date);
    if (total !== undefined && int(total, "n") >= TODO_DAILY_LIMIT) {
      throw new MethodError("conflict", `a day holds at most ${String(TODO_DAILY_LIMIT)} todos`);
    }
    const id = randomUUID();
    db.prepare(
      "INSERT INTO todos (id, date, text, done, source, created_at, done_at) VALUES (?, ?, ?, 0, ?, ?, NULL)",
    ).run(id, date, todoText, params.source ?? "home", createdAt);
    return readTodoOrThrow(db, id);
  });
}

export function setTodo(db: DatabaseSync, params: Params<"todo.set">, now: Date): Todo {
  return withTransaction(db, () => {
    const current = readTodo(db, params.id);
    if (current === null) throw new MethodError("not_found", `no todo ${params.id}`);
    const text = params.text === undefined ? current.text : normalizeText(params.text);
    const done = params.done ?? current.done;
    const doneAt = done ? (current.done ? current.doneAt : now.toISOString()) : null;
    if (text === current.text && done === current.done && doneAt === current.doneAt) return current;
    db.prepare("UPDATE todos SET text = ?, done = ?, done_at = ? WHERE id = ?").run(
      text,
      done ? 1 : 0,
      doneAt,
      current.id,
    );
    return readTodoOrThrow(db, current.id);
  });
}

export function removeTodo(db: DatabaseSync, params: Params<"todo.remove">): Record<string, never> {
  return withTransaction(db, () => {
    const result = db.prepare("DELETE FROM todos WHERE id = ?").run(params.id);
    if (Number(result.changes) === 0) throw new MethodError("not_found", `no todo ${params.id}`);
    return {};
  });
}

function normalizeText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new MethodError("invalid_params", "a todo needs text");
  if (trimmed.length > TODO_TEXT_MAX) {
    throw new MethodError("invalid_params", `a todo is at most ${String(TODO_TEXT_MAX)} characters`);
  }
  return trimmed;
}

function readTodo(db: DatabaseSync, id: string): Todo | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM todos WHERE id = ?`).get(id);
  return row === undefined ? null : toTodo(row);
}

function readTodoOrThrow(db: DatabaseSync, id: string): Todo {
  const row = readTodo(db, id);
  if (row === null) throw new Error("todo query did not return a row");
  return row;
}

function toTodo(row: Row): Todo {
  return {
    id: text(row, "id"),
    date: text(row, "date"),
    text: text(row, "text"),
    done: int(row, "done") === 1,
    source: text(row, "source") as TodoSource,
    createdAt: text(row, "created_at"),
    doneAt: textOrNull(row, "done_at"),
  };
}
