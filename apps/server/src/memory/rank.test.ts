import { describe, expect, it } from "vitest";
import { ftsQuery, rank, terms } from "./rank.js";

const doc = (text: string, time = "2026-01-01") => ({ value: text, text, time });

describe("memory ranking", () => {
  it("drops question words and particles and pairs Korean characters", () => {
    expect(terms("What is the Orchid launch date?")).toEqual(["orchid", "launch", "date"]);
    expect(terms("신제품 출시일이 언제야?")).toEqual(["신제", "제품", "출시", "시일"]);
    expect(terms("when?")).toEqual(["when"]);
    expect(terms("3의 수련법")).toEqual(["3", "수련", "련법"]);
    expect(terms("API를 쓰는 법")).toEqual(["api", "쓰는", "법"]);
  });

  it("keeps the plural -들 unless asked to strip it", () => {
    expect(terms("문제들")).toEqual(["문제", "제들"]);
    expect(terms("문제들이")).toEqual(["문제", "제들"]);
    expect(terms("문제들", { plural: true })).toEqual(["문제"]);
    expect(terms("문제들이", { plural: true })).toEqual(["문제"]);
    expect(terms("아들", { plural: true })).toEqual(["아들"]);
    expect(terms("사람들", { plural: true })).toEqual(["사람"]);
  });

  it("orders by score, reports matched terms, and prefers the newer of equal lines", () => {
    const ranked = rank("orchid launch date", [
      doc("The kettle is descaled monthly"),
      doc("Orchid launch date is March 3", "2026-02-01"),
      doc("Orchid launch date is March 3", "2026-05-01"),
      doc("The launch party needs a venue"),
    ]);
    expect(ranked.map((entry) => entry.value)).toEqual([
      "Orchid launch date is March 3",
      "Orchid launch date is March 3",
      "The launch party needs a venue",
    ]);
    expect(ranked[0]).toMatchObject({ matched: 3, coverage: 1 });
    expect(ranked[2]).toMatchObject({ matched: 1 });
    expect(rank("", [doc("x")])).toEqual([]);
  });

  it("builds a search of separate words, with a prefix for Korean", () => {
    expect(ftsQuery("the launch date")).toBe('"launch" OR "date"');
    expect(ftsQuery("출시일이 언제야")).toBe('"출시일"*');
    expect(ftsQuery("???")).toBeNull();
  });
});
