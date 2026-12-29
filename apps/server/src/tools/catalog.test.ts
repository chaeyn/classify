import { describe, expect, it } from "vitest";
import { MODEL_TOOLS } from "./catalog.js";

const DESCRIPTION =
  "Short purpose label shown in the chat progress timeline, in the user's language (3-8 words). Do not include secrets, file contents, or raw commands.";

describe("MODEL_TOOLS", () => {
  it("offers an optional purpose description on the file, search, and shell tools", () => {
    for (const name of ["read", "write", "edit", "search", "shell"]) {
      const tool = MODEL_TOOLS.find((item) => item.name === name);
      if (tool === undefined) throw new Error(`no ${name} tool`);
      const properties = tool.parameters["properties"] as Record<string, { readonly description?: string }>;
      expect(properties["description"], name).toEqual({ type: "string", description: DESCRIPTION });
      const required = tool.parameters["required"] as readonly string[];
      expect(required, name).not.toContain("description");
    }
  });
});
