import { describe, expect, it } from "vitest";
import { FeatureMissingError, supports } from "./features.js";
import { METHODS } from "./methods.js";
import { TODO_DAILY_LIMIT, TODO_TEXT_MAX, TODO_TEXT_MIN, todo, todoDate, todoSource, todoText } from "./model.js";
import { parse } from "./schema.js";

const AT = "2026-01-02T03:04:05.000Z";

const todoRow = {
  id: "todo-1",
  date: "2026-01-02",
  text: "Buy milk",
  done: false,
  source: "home",
  createdAt: AT,
  doneAt: null,
};

describe("todo protocol", () => {
  it("fixes the text and daily limits", () => {
    expect(TODO_TEXT_MIN).toBe(1);
    expect(TODO_TEXT_MAX).toBe(200);
    expect(TODO_DAILY_LIMIT).toBe(50);
    expect(parse(todoText, "x").ok).toBe(true);
    expect(parse(todoText, "x".repeat(200)).ok).toBe(true);
    expect(parse(todoText, "").ok).toBe(false);
    expect(parse(todoText, "x".repeat(201)).ok).toBe(false);
  });

  it("accepts the three sources and rejects any other", () => {
    for (const source of ["home", "chat", "brief"]) expect(parse(todoSource, source).ok, source).toBe(true);
    expect(parse(todoSource, "cli").ok).toBe(false);
  });

  it("accepts a YYYY-MM-DD date and rejects other forms", () => {
    expect(parse(todoDate, "2026-12-25").ok).toBe(true);
    for (const bad of ["2026/12/25", "2026-1-2", "20261225", "2026-12-25T00:00:00Z", ""]) {
      expect(parse(todoDate, bad).ok, bad).toBe(false);
    }
  });

  it("parses an open todo and a done todo with doneAt", () => {
    expect(parse(todo, todoRow)).toEqual({ ok: true, value: todoRow });
    const done = { ...todoRow, done: true, doneAt: AT };
    expect(parse(todo, done)).toEqual({ ok: true, value: done });
    expect(parse(todo, { ...todoRow, done: true }).ok).toBe(false);
    expect(parse(todo, { ...todoRow, doneAt: AT }).ok).toBe(false);
    expect(parse(todo, { ...todoRow, source: "cli" }).ok).toBe(false);
  });

  it("parses todo.list, todo.add, todo.set, and todo.remove", () => {
    const list = METHODS["todo.list"].params;
    expect(parse(list, {}).ok).toBe(true);
    expect(parse(list, { date: "2026-01-02" }).ok).toBe(true);
    expect(parse(list, { date: "today" }).ok).toBe(false);
    const listed = METHODS["todo.list"].result;
    expect(parse(listed, { date: "2026-01-02", todos: [todoRow] }).ok).toBe(true);
    expect(parse(listed, { date: "2026-01-02", todos: Array.from({ length: 50 }, () => todoRow) }).ok).toBe(true);
    expect(parse(listed, { date: "2026-01-02", todos: Array.from({ length: 51 }, () => todoRow) }).ok).toBe(false);

    const add = METHODS["todo.add"].params;
    expect(parse(add, { text: "Buy milk" }).ok).toBe(true);
    expect(parse(add, { text: "Buy milk", source: "brief" }).ok).toBe(true);
    expect(parse(add, { text: "Buy milk", source: "home" }).ok).toBe(true);
    expect(parse(add, { text: "" }).ok).toBe(false);
    expect(parse(add, { text: "x".repeat(201) }).ok).toBe(false);
    expect(parse(add, { text: "Buy milk", source: "cli" }).ok).toBe(false);
    expect(parse(METHODS["todo.add"].result, todoRow).ok).toBe(true);

    const set = METHODS["todo.set"].params;
    expect(parse(set, { id: "todo-1" }).ok).toBe(true);
    expect(parse(set, { id: "todo-1", done: true }).ok).toBe(true);
    expect(parse(set, { id: "todo-1", done: false, text: "Buy oat milk" }).ok).toBe(true);
    expect(parse(set, { id: "todo-1", text: "" }).ok).toBe(false);
    expect(parse(set, { id: "todo-1", text: "x".repeat(201) }).ok).toBe(false);
    expect(parse(set, { id: "todo-1", done: "yes" }).ok).toBe(false);

    expect(parse(METHODS["todo.remove"].params, { id: "todo-1" }).ok).toBe(true);
    expect(parse(METHODS["todo.remove"].params, {}).ok).toBe(false);
    expect(parse(METHODS["todo.remove"].result, {}).ok).toBe(true);
  });

  it("names the server update when the server predates todos", () => {
    const oldServer = METHODS["app.version"].result;
    const answer = parse(oldServer, { version: "0.2.0", minDesktop: "0.1.0", features: ["hello", "app.version"] });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    for (const method of ["todo.list", "todo.add", "todo.set", "todo.remove"] as const) {
      expect(supports(answer.value.features ?? null, method)).toBe(false);
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
    }
  });
});
