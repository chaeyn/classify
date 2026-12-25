import { describe, expect, it } from "vitest";
import { matchTodoAddPhrase, TODO_ADD_PHRASE_PATTERNS } from "./phrase.js";

describe("todo add phrases", () => {
  it("keeps every supported pattern in one constant", () => {
    expect(TODO_ADD_PHRASE_PATTERNS).toHaveLength(4);
  });

  it("matches the English phrases and keeps the captured text", () => {
    for (const [message, text] of [
      ["add Buy milk to my todo list", "Buy milk"],
      ["add Buy milk to my todo list.", "Buy milk"],
      ["add Buy milk to my todo list!", "Buy milk"],
      ["add Buy milk to todos", "Buy milk"],
      ["Add Buy milk to todos?", "Buy milk"],
      ["ADD Buy Milk TO TODOS", "Buy Milk"],
      ["put Buy milk to todos", "Buy milk"],
      ["Put Buy milk to todos.", "Buy milk"],
      ["add  Buy milk  to  todos", "Buy milk"],
      ["  add Buy milk to todos  ", "Buy milk"],
    ] as const) {
      expect(matchTodoAddPhrase(message), message).toBe(text);
    }
  });

  it("matches the Korean phrases across list words and endings", () => {
    for (const listWord of ["할 일", "할일", "할 일 목록", "할일 목록", "투두", "투두 목록"]) {
      for (const ending of [
        "추가해",
        "추가해줘",
        "추가해 줘",
        "추가해주세요",
        "추가해 주세요",
        "추가해주십시오",
        "추가해 주십시오",
        "추가",
      ]) {
        const message = `${listWord}에 우유 사기 ${ending}`;
        expect(matchTodoAddPhrase(message), message).toBe("우유 사기");
      }
    }
    expect(matchTodoAddPhrase("할 일에 우유 사기 추가해줘!")).toBe("우유 사기");
    expect(matchTodoAddPhrase("투두에 우유 사기 추가해.")).toBe("우유 사기");
    expect(matchTodoAddPhrase("  할일 목록에 우유 사기 추가해 주세요?  ")).toBe("우유 사기");
  });

  it("returns null for near misses and normal messages", () => {
    for (const message of [
      "add milk to my todo list please",
      "please add milk to todos",
      "add milk to todo list",
      "add milk to my todos",
      "put milk in todos",
      "add milk to my todo list and call me",
      "remind me to add milk to todos",
      "add to todos",
      "add   to todos",
      "put milk to todo list",
      "할 일에 우유 사기 추가해줘요",
      "할 일에 우유 사기 추가해라",
      "할 일 목록 우유 사기 추가해",
      "오늘 할 일에 우유 사기 추가해",
      "할 일에 추가해",
      "할 일에 우유 사기 추가해줘요!",
      "투두 목록에 우유 사기 넣어줘",
      "todo list: buy milk",
      "",
      "   ",
    ]) {
      expect(matchTodoAddPhrase(message), message).toBeNull();
    }
  });

  it("returns null when the captured text is empty or over 200 characters", () => {
    expect(matchTodoAddPhrase(`add ${"x".repeat(200)} to todos`)).toBe("x".repeat(200));
    expect(matchTodoAddPhrase(`add ${"x".repeat(201)} to todos`)).toBeNull();
    expect(matchTodoAddPhrase(`add ${"x".repeat(201)} to my todo list`)).toBeNull();
    expect(matchTodoAddPhrase(`할 일에 ${"x".repeat(201)} 추가해줘`)).toBeNull();
  });
});
