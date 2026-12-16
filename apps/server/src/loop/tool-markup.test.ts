import { describe, expect, it } from "vitest";
import { hasRawToolCallMarkup } from "./tool-markup.js";

describe("raw tool-call markup", () => {
  it("finds raw invoke, function-call, and tool-call blocks", () => {
    expect(hasRawToolCallMarkup('<invoke name="shell">\n<parameter name="command">echo hi</parameter>\n</invoke>')).toBe(true);
    expect(hasRawToolCallMarkup("<function_calls>\n<invoke name=\"read\"></invoke>\n</function_calls>")).toBe(true);
    expect(hasRawToolCallMarkup('Let me check.\n<tool_call>{"name":"shell"}</tool_call>')).toBe(true);
    expect(hasRawToolCallMarkup('<antml:invoke name="shell"></antml:invoke>')).toBe(true);
  });

  it("leaves ordinary prose and code alone", () => {
    expect(hasRawToolCallMarkup("The screenshot shows `<invoke …>` as plain text.")).toBe(false);
    expect(hasRawToolCallMarkup("Use the invoke helper in the test.")).toBe(false);
    expect(hasRawToolCallMarkup("<div>hello</div>")).toBe(false);
  });
});
