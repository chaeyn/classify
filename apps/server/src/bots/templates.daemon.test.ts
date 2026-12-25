import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseBotArgs } from "../cli/bot.js";
import { callMethod } from "../cli/client.js";
import { UsageError } from "../daemon/errors.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { botFolder } from "../permissions/paths.js";
import { BOT_TEMPLATES, botStart, namedInstructions } from "./templates.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

async function daemonIn(dataDir: string, home: string): Promise<RunningDaemon> {
  const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  return daemon;
}

function instructionsOf(dataDir: string, bot: string): string {
  return readFileSync(join(botFolder(dataDir, bot), "instructions.md"), "utf8");
}

describe("bot templates", () => {
  it("keeps each template a unique slug with the name placeholder in its heading", () => {
    const ids = BOT_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("assistant");
    for (const template of BOT_TEMPLATES) {
      expect(template.instructions.startsWith("# {{name}}\n")).toBe(true);
      expect(template.instructions.endsWith("\n")).toBe(true);
      expect(template.starter).not.toHaveLength(0);
    }
  });

  it("ships the general working rules in the Coder template and shared bot guidance", () => {
    const coder = BOT_TEMPLATES.find((template) => template.id === "coder");
    expect(coder).toBeDefined();
    const instructions = coder?.instructions ?? "";
    for (const line of [
      "AGENTS.md",
      "CONTRIBUTING.md",
      "Commit each logical change",
      "squash or rebase",
      "AI co-author",
      "Generated with",
      "not in `/tmp` or the home folder",
      "worktree",
      "leave the full suite to CI",
      "public repository",
      "cheaper model for routine work",
    ]) {
      expect(instructions, line).toContain(line);
    }
    for (const template of BOT_TEMPLATES) {
      expect(template.instructions).toContain("Keep files you make for the user in `work/` or `artifacts/`");
    }
  });

  it("keeps personal data and secrets out of the product guidance", () => {
    for (const template of BOT_TEMPLATES) {
      const text = `${template.instructions}\n${template.soul.howIWork.join("\n")}`;
      expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
      expect(text).not.toContain("Co-Authored-By:");
    }
  });

  it("tells the Briefer to add at most three concrete items due today as brief todos", () => {
    const briefer = BOT_TEMPLATES.find((template) => template.id === "briefer");
    expect(briefer).toBeDefined();
    const guidance = `${briefer?.instructions ?? ""}\n${briefer?.soul.howIWork.join("\n") ?? ""}`;
    expect(guidance).toContain("classify todo list");
    expect(guidance).toContain("classify todo add --brief <text>");
    expect(guidance).toContain("at most three");
    expect(guidance).toContain("unchecked");
    expect(guidance).toContain("due today");
  });

  it("writes the name on one line in place of the placeholder", () => {
    expect(namedInstructions("# {{name}}\n\nYou are {{name}}.\n", "Test\nBot")).toBe("# Test Bot\n\nYou are Test Bot.\n");
  });

  it("takes the role from the template unless the request names one", () => {
    expect(botStart({ id: "bot-1", name: "Bot", template: "coder" }).params.appearance).toEqual({ role: "Coding lead" });
    const named = botStart({ id: "bot-1", name: "Bot", template: "coder", appearance: { role: "Reviewer", emoji: "🧪" } });
    expect(named.params.appearance).toEqual({ role: "Reviewer", emoji: "🧪" });
    expect(botStart({ id: "bot-1", name: "Bot" })).toEqual({ params: { id: "bot-1", name: "Bot" }, instructions: undefined });
  });

  it("lists the templates and starts a bot from one", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await daemonIn(dataDir, home);

    const { templates } = await callMethod(daemon.socketPath, "bot.templates", {});
    expect(templates).toEqual(BOT_TEMPLATES);

    const bot = await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Test Bot", template: "researcher" });
    expect(bot.appearance.role).toBe("Research");
    const text = instructionsOf(dataDir, "bot-1");
    expect(text.startsWith("# Test Bot\n")).toBe(true);
    expect(text).toContain("You research questions for the user.");
    expect(text).not.toContain("{{name}}");

    const again = await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Test Bot", template: "writer" });
    expect(again.appearance.role).toBe("Research");
    expect(instructionsOf(dataDir, "bot-1")).toBe(text);
  });

  it("puts the request's own instructions before the template's", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await daemonIn(dataDir, home);

    await callMethod(daemon.socketPath, "bot.create", {
      id: "bot-1",
      name: "Test Bot",
      template: "assistant",
      instructions: "# {{name}}\n\nAnswer in one line.",
    });
    expect(instructionsOf(dataDir, "bot-1")).toBe("# Test Bot\n\nAnswer in one line.\n");

    await callMethod(daemon.socketPath, "bot.create", { id: "bot-2", name: "Plain Bot" });
    expect(instructionsOf(dataDir, "bot-2")).toBe("# Plain Bot\n");
  });

  it("refuses a template it does not have and creates nothing", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await daemonIn(dataDir, home);

    await expect(callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot", template: "missing" })).rejects.toMatchObject({
      code: "not_found",
      message: "no bot template missing",
    });
    expect((await callMethod(daemon.socketPath, "bot.list", {})).bots).toEqual([]);
  });

  it("reads --template for bot add only", () => {
    expect(parseBotArgs(["add", "bot-1", "Bot", "--template", "coder"])).toEqual({
      action: "add",
      id: "bot-1",
      name: "Bot",
      fields: { template: "coder" },
    });
    expect(parseBotArgs(["templates"])).toEqual({ action: "templates" });
    expect(() => parseBotArgs(["set", "bot-1", "--template", "coder"])).toThrow(UsageError);
    expect(() => parseBotArgs(["templates", "extra"])).toThrow(UsageError);
  });
});
