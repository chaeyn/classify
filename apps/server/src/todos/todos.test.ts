import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { addTodo, listTodos, localDate, removeTodo, setTodo } from "./todos.js";

const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempDirs();
});

function freshDb(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  open.push(db);
  return db;
}

function failure(fn: () => unknown): MethodError {
  try {
    fn();
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a MethodError");
}

const at = (hour: number, minute = 0): Date => new Date(2026, 11, 25, hour, minute);

describe("todos", () => {
  it("lists, adds, updates, and removes today's todos", () => {
    const db = freshDb();
    const now = at(9);
    expect(listTodos(db, {}, now)).toEqual({ date: "2026-12-25", todos: [] });

    const added = addTodo(db, { text: "  Buy milk  " }, now);
    expect(added).toEqual({
      id: added.id,
      date: "2026-12-25",
      text: "Buy milk",
      done: false,
      source: "home",
      createdAt: now.toISOString(),
      doneAt: null,
    });

    const brief = addTodo(db, { text: "Send invoice", source: "brief" }, now);
    expect(brief.source).toBe("brief");
    const chat = addTodo(db, { text: "Call the plumber", source: "chat" }, at(9, 5));
    expect(chat.source).toBe("chat");
    expect(listTodos(db, {}, at(10))).toEqual({
      date: "2026-12-25",
      todos: [added, brief, chat],
    });

    const doneAt = at(11);
    const done = setTodo(db, { id: added.id, done: true }, doneAt);
    expect(done).toEqual({ ...added, done: true, doneAt: doneAt.toISOString() });
    const again = setTodo(db, { id: added.id, done: true }, at(12));
    expect(again).toEqual(done);

    const renamed = setTodo(db, { id: added.id, text: "  Buy oat milk  " }, at(12));
    expect(renamed).toEqual({ ...done, text: "Buy oat milk" });

    const reopened = setTodo(db, { id: added.id, done: false }, at(13));
    expect(reopened).toEqual({ ...renamed, done: false, doneAt: null });

    expect(listTodos(db, { date: "2026-12-25" }, at(14))).toEqual({
      date: "2026-12-25",
      todos: [reopened, brief, chat],
    });
    expect(listTodos(db, { date: "2026-12-24" }, at(14))).toEqual({ date: "2026-12-24", todos: [] });

    expect(removeTodo(db, { id: brief.id })).toEqual({});
    expect(listTodos(db, {}, now).todos.map((item) => item.id)).toEqual([reopened.id, chat.id]);
  });

  it("sorts unfinished items by creation time, then finished items by completion time", () => {
    const db = freshDb();
    const first = addTodo(db, { text: "First" }, at(9));
    const second = addTodo(db, { text: "Second" }, at(10));
    const third = addTodo(db, { text: "Third" }, at(11));
    setTodo(db, { id: second.id, done: true }, at(12));
    setTodo(db, { id: first.id, done: true }, at(13));
    expect(listTodos(db, {}, at(14)).todos.map((item) => item.id)).toEqual([third.id, second.id, first.id]);
  });

  it("returns the existing unchecked item for identical text on the same date and allows it again once done", () => {
    const db = freshDb();
    const first = addTodo(db, { text: "Buy milk" }, at(9));
    expect(addTodo(db, { text: " Buy milk " }, at(10))).toEqual(first);
    setTodo(db, { id: first.id, done: true }, at(11));
    const second = addTodo(db, { text: "Buy milk" }, at(12));
    expect(second.id).not.toBe(first.id);
    expect(second.done).toBe(false);
    expect(listTodos(db, {}, at(13)).todos.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(addTodo(db, { text: "Buy milk" }, at(14)).id).toBe(second.id);
  });

  it("caps a day at 50 todos while still returning an existing unchecked item", () => {
    const db = freshDb();
    const now = at(9);
    for (let index = 0; index < 50; index += 1) {
      addTodo(db, { text: `Item ${String(index)}` }, now);
    }
    expect(listTodos(db, {}, now).todos).toHaveLength(50);
    expect(addTodo(db, { text: "Item 0" }, now).text).toBe("Item 0");
    const error = failure(() => addTodo(db, { text: "Item 50" }, now));
    expect(error.code).toBe("conflict");
    expect(error.message).toContain("50");
    const removed = listTodos(db, {}, now).todos[0];
    if (removed === undefined) throw new Error("no todo to remove");
    removeTodo(db, { id: removed.id });
    expect(addTodo(db, { text: "Item 50" }, now).text).toBe("Item 50");
  });

  it("rejects blank, missing, and overlong text", () => {
    const db = freshDb();
    const now = at(9);
    for (const text of ["", "   ", "\n\t"]) {
      const error = failure(() => addTodo(db, { text }, now));
      expect(error.code).toBe("invalid_params");
      expect(error.message).toBe("a todo needs text");
    }
    const long = failure(() => addTodo(db, { text: "x".repeat(201) }, now));
    expect(long.code).toBe("invalid_params");
    expect(long.message).toBe("a todo is at most 200 characters");
    const added = addTodo(db, { text: "Buy milk" }, now);
    const blankUpdate = failure(() => setTodo(db, { id: added.id, text: "  " }, now));
    expect(blankUpdate.code).toBe("invalid_params");
    const longUpdate = failure(() => setTodo(db, { id: added.id, text: "x".repeat(201) }, now));
    expect(longUpdate.code).toBe("invalid_params");
    expect(failure(() => setTodo(db, { id: "missing", done: true }, now)).code).toBe("not_found");
    expect(failure(() => removeTodo(db, { id: "missing" })).code).toBe("not_found");
    expect(listTodos(db, {}, now).todos).toEqual([added]);
  });

  it("uses the server-local calendar date", () => {
    const db = freshDb();
    const previous = process.env.TZ;
    try {
      process.env.TZ = "Asia/Seoul";
      const instant = new Date("2026-12-25T16:30:00.000Z");
      expect(localDate(instant)).toBe("2026-12-26");
      const korean = addTodo(db, { text: "Seoul item" }, instant);
      expect(korean.date).toBe("2026-12-26");
      expect(listTodos(db, {}, instant)).toEqual({ date: "2026-12-26", todos: [korean] });

      process.env.TZ = "America/Los_Angeles";
      expect(localDate(instant)).toBe("2026-12-25");
      const pacific = addTodo(db, { text: "Pacific item" }, instant);
      expect(pacific.date).toBe("2026-12-25");
      expect(listTodos(db, {}, instant)).toEqual({ date: "2026-12-25", todos: [pacific] });
      expect(listTodos(db, { date: "2026-12-26" }, instant).todos).toEqual([korean]);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("keeps todos across a database reopen", () => {
    const file = tempDatabaseFile();
    let db = openDatabase(file);
    migrate(db);
    const now = at(9);
    const added = addTodo(db, { text: "Keep me", source: "chat" }, now);
    const done = setTodo(db, { id: added.id, done: true }, at(10));
    db.close();
    db = openDatabase(file);
    open.push(db);
    migrate(db);
    expect(listTodos(db, {}, at(11))).toEqual({ date: "2026-12-25", todos: [done] });
  });
});
