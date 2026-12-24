import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readObsidianVault } from "./obsidian.js";
import { pageMarkdown, type PageFile } from "./page-file.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("page markdown", () => {
  it("writes a markdown file that the vault import reads back", async () => {
    const page: PageFile = {
      title: "Field report",
      props: {
        place: "north",
        published: true,
        count: 3,
        tags: ["alpha", "beta"],
        aliases: ["Nickname"],
        when: { start: "2026-01-02" },
        site: "https://example.com/spec",
        contact: "person@example.com",
      },
      body: "The river is high.\n",
    };
    const file = await pageMarkdown(page);
    const root = mkdtempSync(join(tmpdir(), "classify-page-"));
    roots.push(root);
    writeFileSync(join(root, file.fileName), file.markdown);

    const vault = await readObsidianVault(root, "Example");
    const imported = vault.reader.documents().find((document) => document.title === page.title);
    expect(imported?.body).toBe(page.body);
    expect(imported?.props).toEqual(page.props);
  });

  it("keeps a page with no properties as the body alone", async () => {
    const page: PageFile = { title: "Untitled", props: {}, body: "Only the river.\n" };
    const file = await pageMarkdown(page);
    expect(file.fileName).toBe("Untitled.md");
    expect(file.markdown.startsWith("---")).toBe(false);
    const root = mkdtempSync(join(tmpdir(), "classify-page-"));
    roots.push(root);
    writeFileSync(join(root, file.fileName), file.markdown);
    const vault = await readObsidianVault(root, "Example");
    const imported = vault.reader.documents().find((document) => document.title === "Untitled");
    expect(imported?.body).toBe(page.body);
    expect(imported?.props).toEqual({});
  });
});
