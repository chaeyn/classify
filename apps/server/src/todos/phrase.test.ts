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
    for (const listWord of ["\uD560 \uC77C", "\uD560\uC77C", "\uD560 \uC77C \uBAA9\uB85D", "\uD560\uC77C \uBAA9\uB85D", "\uD22C\uB450", "\uD22C\uB450 \uBAA9\uB85D"]) {
      for (const ending of [
        "\uCD94\uAC00\uD574",
        "\uCD94\uAC00\uD574\uC918",
        "\uCD94\uAC00\uD574 \uC918",
        "\uCD94\uAC00\uD574\uC8FC\uC138\uC694",
        "\uCD94\uAC00\uD574 \uC8FC\uC138\uC694",
        "\uCD94\uAC00\uD574\uC8FC\uC2ED\uC2DC\uC624",
        "\uCD94\uAC00\uD574 \uC8FC\uC2ED\uC2DC\uC624",
        "\uCD94\uAC00",
      ]) {
        const message = `${listWord}\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 ${ending}`;
        expect(matchTodoAddPhrase(message), message).toBe("\uC6B0\uC720 \uC0AC\uAE30");
      }
    }
    expect(matchTodoAddPhrase("\uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574\uC918!")).toBe("\uC6B0\uC720 \uC0AC\uAE30");
    expect(matchTodoAddPhrase("\uD22C\uB450\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574.")).toBe("\uC6B0\uC720 \uC0AC\uAE30");
    expect(matchTodoAddPhrase("  \uD560\uC77C \uBAA9\uB85D\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574 \uC8FC\uC138\uC694?  ")).toBe("\uC6B0\uC720 \uC0AC\uAE30");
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
      "\uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574\uC918\uC694",
      "\uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574\uB77C",
      "\uD560 \uC77C \uBAA9\uB85D \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574",
      "\uC624\uB298 \uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574",
      "\uD560 \uC77C\uC5D0 \uCD94\uAC00\uD574",
      "\uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574\uC918\uC694!",
      "\uD22C\uB450 \uBAA9\uB85D\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uB123\uC5B4\uC918",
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
    expect(matchTodoAddPhrase(`\uD560 \uC77C\uC5D0 ${"x".repeat(201)} \uCD94\uAC00\uD574\uC918`)).toBeNull();
  });
});
