import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogPlugin } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { formatPlugins, readInstalledPluginVersions } from "./plugin.js";

const directories: string[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("plugin ls versions", () => {
  it("prints the installed folder version beside the shipped catalog version", () => {
    const google = plugin({ id: "google", title: "Google", summary: "Mail, calendar, and files.", version: "1.1.0", installed: true });
    const slack = plugin({ id: "slack", title: "Slack", summary: "Team chat.", version: "1.0.0", installed: false });
    const notes = plugin({ id: "notes", title: "Notes", summary: "Notes", version: "0.9.0", installed: true });
    const catalog = new Set(["google", "slack"]);
    const installed = new Map([["google", "1.0.0"]]);
    expect(formatPlugins([google, notes, slack], installed, catalog, true)).toBe(
      [
        storeBlock("google  Google  Mail, calendar, and files.  installed 1.0.0  shipped 1.1.0", "google", "Mail, calendar, and files.", true),
        storeBlock("notes  Notes  Notes  installed", "notes", "Notes", true),
        storeBlock("slack  Slack  Team chat.  shipped 1.0.0", "slack", "Team chat.", false),
      ].join("\n") + "\n",
    );
    expect(formatPlugins([google], new Map(), catalog, true)).toBe(
      `${storeBlock("google  Google  Mail, calendar, and files.  installed  shipped 1.1.0", "google", "Mail, calendar, and files.", true)}\n`,
    );
    expect(formatPlugins([notes], new Map([["notes", "0.9.0"]]), catalog, true)).toBe(
      `${storeBlock("notes  Notes  Notes  installed 0.9.0", "notes", "Notes", true)}\n`,
    );
    expect(formatPlugins([notes], new Map(), new Set(), true)).toBe(
      `${storeBlock("notes  Notes  Notes  installed", "notes", "Notes", true)}\n`,
    );
    expect(formatPlugins([google], installed, catalog, false)).toBe("google  Google  Mail, calendar, and files.  installed\n");
    expect(formatPlugins([slack], installed, catalog, false)).toBe("slack  Slack  Team chat.\n");
    expect(formatPlugins([], installed, catalog, true)).toBe("no plugins\n");
  });

  it("reads plugin.json versions and skips links and unreadable files", () => {
    const root = tempRoot();
    expect(readInstalledPluginVersions(join(root, "missing"))).toEqual(new Map());
    const plugins = join(root, "plugins");
    writeVersion(plugins, "demo", "1.2.3");
    writeVersion(plugins, "linked-target", "9.9.9");
    symlinkSync(join(plugins, "linked-target"), join(plugins, "linked"));
    mkdirSync(join(plugins, "file-link"));
    symlinkSync(join(plugins, "demo", "plugin.json"), join(plugins, "file-link", "plugin.json"));
    writeVersion(plugins, "long", "1".repeat(65));
    writeVersion(plugins, "empty", "");
    mkdirSync(join(plugins, "broken"));
    writeFileSync(join(plugins, "broken", "plugin.json"), "not-json");
    mkdirSync(join(plugins, "Bad"));
    writeFileSync(join(plugins, "Bad", "plugin.json"), JSON.stringify({ version: "1.0.0" }));
    expect(readInstalledPluginVersions(root)).toEqual(
      new Map([
        ["demo", "1.2.3"],
        ["linked-target", "9.9.9"],
      ]),
    );
  });

  it("prints store fields on ls and keeps search to one line", () => {
    const text = formatPlugins([gmail], new Map([["gmail", "1.0.0"]]), new Set(["gmail"]), true);
    expect(text).toContain("gmail  Gmail  Mail.  installed 1.0.0  shipped 1.0.0");
    expect(text).toContain("icon: gmail");
    expect(text).toContain("category: communication");
    expect(text).toContain("developer: Maru");
    expect(text).toContain("recommended: yes");
    expect(text).toContain("installed: yes");
    expect(text).toContain("website: https://mail.google.com");
    expect(text).toContain("Read mail and leave replies as drafts.");
    expect(text).toContain("skill: gmail  Read mail and leave replies as drafts.");
    expect(text).toContain("connector: gmail  Gmail  oauth");
    expect(formatPlugins([gmail], new Map(), new Set(), false)).toBe("gmail  Gmail  Mail.  installed\n");
  });
});

const gmail: CatalogPlugin = {
  id: "gmail",
  title: "Gmail",
  summary: "Mail.",
  version: "1.0.0",
  installed: true,
  icon: "gmail",
  category: "communication",
  developer: "Maru",
  website: "https://mail.google.com",
  description: "Read mail and leave replies as drafts.",
  recommended: true,
  skills: [{ name: "gmail", description: "Read mail and leave replies as drafts." }],
  connectors: [{ id: "gmail", title: "Gmail", auth: "oauth", keyFields: [] }],
};

function plugin(
  value: Pick<CatalogPlugin, "id" | "title" | "summary" | "version" | "installed"> & Partial<CatalogPlugin>,
): CatalogPlugin {
  return {
    icon: value.id,
    category: "more",
    developer: "",
    website: "",
    description: value.summary,
    recommended: false,
    skills: [],
    connectors: [],
    ...value,
  };
}

function storeBlock(head: string, id: string, summary: string, installed: boolean): string {
  return [
    head,
    `icon: ${id}`,
    "category: more",
    "developer: ",
    "recommended: no",
    `installed: ${installed ? "yes" : "no"}`,
    "website: ",
    summary,
  ].join("\n");
}

function writeVersion(plugins: string, id: string, version: string): void {
  const dir = join(plugins, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({ version }));
}

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-plugin-ls-"));
  directories.push(dir);
  return dir;
}
