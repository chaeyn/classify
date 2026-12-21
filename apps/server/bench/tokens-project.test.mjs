import { describe, expect, it } from "vitest";
import { groups, joinSections, price, project, splitSections } from "./tokens-project.mjs";

const SYSTEM = [
  "# Instructions",
  "You are Test Bot.",
  "",
  "# Facts",
  "- The launch review is in room 41. (as of 2026-12-01)",
  "- The budget review moved to Friday. (as of 2026-12-02)",
  "",
  "# Classify",
  "A bot runs classify through the shell tool.",
  "classify send <text> posts in this conversation.",
  "classify routine ls, add, edit, rm, and run manage routines.",
  "",
  "Skills are listed by name. Read one with the read tool as skill:<name>.",
  "",
  "# Skills",
  "- `alpha`: Do the alpha thing for the person when asked about alpha.",
  "- `beta`: Do the beta thing.",
  "",
  "# Routing",
  "For a task about a service, use its connector first and then the web.",
].join("\n");

const REPORT = Array.from({ length: 200 }, (_unused, index) => `${String(index + 1)}. The launch team closed item ${String(1000 + index)}.`).join("\n");

function chatBody(results) {
  return {
    model: "fake-model",
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: "Read the report." },
      ...results.flatMap((text, index) => [
        { role: "assistant", content: "", tool_calls: [{ id: `c${String(index)}`, type: "function", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: `c${String(index)}`, content: text },
      ]),
    ],
    tools: ["read", "web_search", "history", "connector_search", "connector_call"].map((name) => ({ type: "function", function: { name, description: name, parameters: { type: "object" } } })),
  };
}

const systemOf = (body) => body.messages[0].content;
const resultsOf = (body) => body.messages.filter((message) => message.role === "tool").map((message) => message.content);

describe("token projection", () => {
  it("leaves a request unchanged with no fix", () => {
    expect(joinSections(splitSections(SYSTEM))).toBe(SYSTEM);
    const body = chatBody([REPORT]);
    expect(project(body, [])).toEqual(body);
  });

  it("keeps only skill names and the pointer to the full list", () => {
    const skills = systemOf(project(chatBody([]), ["skills"]));
    expect(skills).toContain("# Skills\nalpha, beta\nRead skill: to list what each one is for.");
    expect(skills).not.toContain("Do the alpha thing");
    expect(skills).toContain("# Classify\nA bot runs classify");
  });

  it("keeps the rule lines of the commands and replaces the reference with the index", () => {
    const system = systemOf(project(chatBody([]), ["commands"]));
    expect(system).toContain("classify send <text> posts in this conversation.");
    expect(system).not.toContain("classify routine ls");
    expect(system).toContain("Read skill:classify before the first use of any other classify command");
    expect(system).toContain("# Routing\nFor a service, use its connector first");
  });

  it("sends a repeated result once and caps a long one", () => {
    const after = resultsOf(project(chatBody([REPORT, REPORT]), ["results"], { cap: 4000, factsTokens: 1600 }));
    expect(after[0].length).toBeLessThan(4000 + 200);
    expect(after[0]).toContain("call read with path result:");
    expect(after[1]).toBe("[Same text as result:1 earlier in this conversation. It has not changed.]");
  });

  it("cuts the facts to the token budget and moves the rare tools out", () => {
    const body = project(chatBody([]), ["facts", "tools"], { cap: 5000, factsTokens: 15 });
    expect(systemOf(body)).toContain("room 41");
    expect(systemOf(body)).not.toContain("Friday");
    expect(body.tools.map((tool) => tool.function.name)).toEqual(["read"]);
  });

  it("prices fewer input tokens after the fixes", () => {
    const bodies = [chatBody([REPORT]), chatBody([REPORT, REPORT])];
    const before = price(bodies);
    const after = price(bodies.map((body) => project(body, ["skills", "commands", "results"])));
    expect(after.input).toBeLessThan(before.input);
    expect(after.billed).toBeLessThan(before.billed);
  });

  it("splits the dump by the report's request counts and refuses a mismatch", () => {
    const report = { wires: [{ id: "chat", scenarios: [{ id: "chat", result: { requests: 2 }, runs: [{}, {}] }, { id: "tools", result: { requests: 1 }, runs: [{}, {}] }] }] };
    const split = groups(report, ["1", "2", "3", "4", "5", "6"]);
    expect(split).toEqual([
      { wire: "chat", scenario: "chat", files: ["1", "2"] },
      { wire: "chat", scenario: "tools", files: ["5"] },
    ]);
    expect(() => groups(report, ["1", "2"])).toThrow(/the dump holds 2 requests and the report 6/);
  });
});
