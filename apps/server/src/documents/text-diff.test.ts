import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyTextDiff } from "@chaeyn/classify-protocol";

describe("applyTextDiff", () => {
  it("replaces only the span that changed", () => {
    const text = new Y.Doc({ gc: true }).getText("body");
    text.insert(0, "abcdef");
    applyTextDiff(text, "abXYef");
    expect(text.toJSON()).toBe("abXYef");
    applyTextDiff(text, "abXYef");
    expect(text.toJSON()).toBe("abXYef");
  });

  it("keeps a concurrent edit outside the replaced span", () => {
    const origin = new Y.Doc({ gc: true });
    origin.getText("body").insert(0, "hello world");
    const snapshot = Y.encodeStateAsUpdate(origin);
    const other = new Y.Doc({ gc: true });
    const writer = new Y.Doc({ gc: true });
    Y.applyUpdate(other, snapshot);
    Y.applyUpdate(writer, snapshot);
    other.getText("body").insert(other.getText("body").length, "!");
    applyTextDiff(writer.getText("body"), "hi world");
    Y.applyUpdate(other, Y.encodeStateAsUpdate(writer, Y.encodeStateVector(other)));
    Y.applyUpdate(writer, Y.encodeStateAsUpdate(other, Y.encodeStateVector(writer)));
    expect(other.getText("body").toJSON()).toBe("hi world!");
    expect(writer.getText("body").toJSON()).toBe("hi world!");
  });
});
