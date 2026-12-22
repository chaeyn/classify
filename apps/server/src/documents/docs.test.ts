import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_CACHE_LIMIT, DOC_IDLE_MS, DocCache } from "./docs.js";

function saved(text: string): Y.Doc {
  const doc = new Y.Doc({ gc: true });
  doc.getText("body").insert(0, text);
  return doc;
}

describe("DocCache", () => {
  it("drops the least recently used document past 64", () => {
    const cache = new DocCache();
    for (let index = 0; index < DOC_CACHE_LIMIT; index += 1) {
      cache.insert(`n${String(index)}`, saved("a"), 0);
    }
    cache.get("n0", 1, () => saved("reloaded"));
    cache.insert("extra", saved("e"), 2);
    expect(cache.peek("n0", 2)?.getText("body").toJSON()).toBe("a");
    expect(cache.peek("n1", 2)).toBeNull();
    expect(cache.peek("extra", 2)?.getText("body").toJSON()).toBe("e");
  });

  it("returns the same document until it has been idle for 10 minutes", () => {
    const cache = new DocCache();
    const first = cache.get("n1", 0, () => saved("saved"));
    expect(cache.peek("n1", DOC_IDLE_MS - 1)).toBe(first);
  });

  it("evicts idle documents on a sweep without waiting for a read", () => {
    const cache = new DocCache();
    cache.insert("n1", saved("old"), 0);
    cache.insert("n2", saved("recent"), DOC_IDLE_MS - 1);
    expect(cache.evictIdle(DOC_IDLE_MS)).toBe(1);
    expect(cache.peek("n1", DOC_IDLE_MS)).toBeNull();
    expect(cache.peek("n2", DOC_IDLE_MS + 1)?.getText("body").toJSON()).toBe("recent");
  });

  it("reloads a document after 10 idle minutes and drops unsaved edits", () => {
    const cache = new DocCache();
    let loads = 0;
    const first = cache.get("n1", 0, () => {
      loads += 1;
      return saved("saved");
    });
    first.getText("body").insert(0, "DIRTY");
    expect(cache.peek("n1", DOC_IDLE_MS)).toBeNull();
    const again = cache.get("n1", DOC_IDLE_MS, () => {
      loads += 1;
      return saved("saved");
    });
    expect(again).not.toBe(first);
    expect(again.getText("body").toJSON()).toBe("saved");
    expect(loads).toBe(2);
  });
});
