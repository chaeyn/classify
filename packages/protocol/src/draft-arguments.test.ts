import { describe, expect, it } from "vitest";
import { isIdArgument, splitDraftRows } from "./draft-arguments.js";

describe("id-like draft arguments", () => {
  it("finds camelCase, snake_case, and plural id keys", () => {
    for (const name of ["roomId", "channelId", "chatId", "threadId", "page_id", "file_ids", "id", "IDs"]) {
      expect(isIdArgument(name), name).toBe(true);
    }
  });

  it("keeps ordinary argument names", () => {
    for (const name of ["contents", "text", "subject", "channel", "valid", "paid", "grid"]) {
      expect(isIdArgument(name), name).toBe(false);
    }
  });

  it("splits id rows from readable rows", () => {
    const rows = [
      { name: "roomId", value: "room-1" },
      { name: "contents", value: "Hello" },
      { name: "thread_id", value: "thread-2" },
    ];
    expect(splitDraftRows(rows)).toEqual({
      visible: [{ name: "contents", value: "Hello" }],
      ids: [
        { name: "roomId", value: "room-1" },
        { name: "thread_id", value: "thread-2" },
      ],
    });
  });
});
