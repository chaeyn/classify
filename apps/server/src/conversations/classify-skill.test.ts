import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACCOUNT_USAGE } from "../cli/account.js";
import { AGENT_USAGE } from "../cli/agent-args.js";
import { ASK_USAGE } from "../cli/ask.js";
import { BACKUP_USAGE } from "../cli/backup.js";
import { BOT_USAGE } from "../cli/bot.js";
import { CONNECTOR_USAGE } from "../cli/connector.js";
import { DEVICE_USAGE } from "../cli/device.js";
import { DEVICE_EXEC_USAGE } from "../cli/device-exec.js";
import { DOC_USAGE } from "../cli/doc.js";
import { ENV_USAGE } from "../cli/env.js";
import { HISTORY_USAGE } from "../cli/history.js";
import { HOOK_USAGE } from "../cli/hook.js";
import { IMPORT_USAGE } from "../cli/import.js";
import { INSPECT_USAGE } from "../cli/inspect.js";
import { LATER_USAGE } from "../cli/later.js";
import { MEMORY_USAGE } from "../cli/memory.js";
import { MODEL_USAGE } from "../cli/model.js";
import { REACT_USAGE } from "../cli/react.js";
import { ROUTINE_USAGE } from "../cli/routine.js";
import { SEND_USAGE } from "../cli/send.js";
import { SETTINGS_USAGE } from "../cli/settings.js";
import { SOUL_USAGE } from "../cli/soul.js";
import { TEAM_USAGE } from "../cli/team.js";
import { TEAM_MEMORY_USAGE } from "../cli/team-memory.js";
import { TEAM_ROUTING_USAGE } from "../cli/team-routing.js";
import { TERMINAL_USAGE } from "../cli/terminal.js";
import { TODO_USAGE } from "../cli/todo.js";
import { WEB_USAGE } from "../cli/web.js";
import { WORKER_USAGE } from "../cli/worker.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const skill = readFileSync(path.join(root, "skills", "classify", "SKILL.md"), "utf8");

interface UsageSource {
  readonly usage: string;
  readonly commands: readonly string[];
  readonly exclude?: readonly string[];
}

interface SkillSection {
  readonly heading: string;
  readonly sources: readonly UsageSource[];
}

const SECTIONS: readonly SkillSection[] = [
  { heading: "## classify send", sources: [{ usage: SEND_USAGE, commands: ["send"] }] },
  { heading: "## classify ask", sources: [{ usage: ASK_USAGE, commands: ["ask"] }] },
  { heading: "## classify device exec", sources: [{ usage: DEVICE_EXEC_USAGE, commands: ["device exec"] }] },
  { heading: "## classify react", sources: [{ usage: REACT_USAGE, commands: ["react"] }] },
  { heading: "## classify connector call", sources: [{ usage: CONNECTOR_USAGE, commands: ["connector call"] }] },
  { heading: "## classify connector search", sources: [{ usage: CONNECTOR_USAGE, commands: ["connector search"] }] },
  { heading: "## classify history", sources: [{ usage: HISTORY_USAGE, commands: ["history"] }] },
  { heading: "## classify memory", sources: [{ usage: MEMORY_USAGE, commands: ["memory"] }] },
  { heading: "## classify web search", sources: [{ usage: WEB_USAGE, commands: ["web search"] }] },
  { heading: "## classify doc text", sources: [{ usage: DOC_USAGE, commands: ["doc text"] }] },
  { heading: "## classify bot", sources: [{ usage: BOT_USAGE, commands: ["bot"], exclude: ["bot message"] }] },
  { heading: "## classify bot message", sources: [{ usage: BOT_USAGE, commands: ["bot message"] }] },
  {
    heading: "## classify team",
    sources: [{ usage: TEAM_USAGE, commands: ["team"], exclude: ["team memory", "team routing"] }],
  },
  { heading: "## classify team memory", sources: [{ usage: TEAM_MEMORY_USAGE, commands: ["team memory"] }] },
  { heading: "## classify team routing", sources: [{ usage: TEAM_ROUTING_USAGE, commands: ["team routing"] }] },
  { heading: "## classify inspect", sources: [{ usage: INSPECT_USAGE, commands: ["inspect"] }] },
  { heading: "## classify env", sources: [{ usage: ENV_USAGE, commands: ["env"] }] },
  { heading: "## classify worker", sources: [{ usage: WORKER_USAGE, commands: ["worker"] }] },
  { heading: "## classify routine", sources: [{ usage: ROUTINE_USAGE, commands: ["routine"] }] },
  { heading: "## classify soul", sources: [{ usage: SOUL_USAGE, commands: ["soul"] }] },
  { heading: "## classify later", sources: [{ usage: LATER_USAGE, commands: ["later"] }] },
  { heading: "## classify todo", sources: [{ usage: TODO_USAGE, commands: ["todo"] }] },
  { heading: "## classify hook", sources: [{ usage: HOOK_USAGE, commands: ["hook"] }] },
  { heading: "## classify device", sources: [{ usage: DEVICE_USAGE, commands: ["device"] }] },
  { heading: "## classify agent", sources: [{ usage: AGENT_USAGE, commands: ["agent"] }] },
  { heading: "## classify account", sources: [{ usage: ACCOUNT_USAGE, commands: ["account"] }] },
  { heading: "## classify model", sources: [{ usage: MODEL_USAGE, commands: ["model"] }] },
  { heading: "## classify settings", sources: [{ usage: SETTINGS_USAGE, commands: ["settings"] }] },
  { heading: "## classify import", sources: [{ usage: IMPORT_USAGE, commands: ["import"] }] },
  { heading: "## classify backup", sources: [{ usage: BACKUP_USAGE, commands: ["backup"] }] },
  { heading: "## classify terminal", sources: [{ usage: TERMINAL_USAGE, commands: ["terminal"] }] },
];

function matchesCommand(trimmed: string, command: string): boolean {
  return trimmed === command || trimmed.startsWith(`${command} `);
}

function flagsFor(source: UsageSource): readonly string[] {
  const picked: string[] = [];
  let active = false;
  for (const line of source.usage.split("\n")) {
    const isEntry = line.startsWith("  ") && !line.startsWith("   ") && line.trim().length > 0;
    if (isEntry) {
      const trimmed = line.trim();
      active =
        source.commands.some((command) => matchesCommand(trimmed, command)) &&
        !(source.exclude ?? []).some((command) => matchesCommand(trimmed, command));
    }
    if (active) picked.push(line);
  }
  return [...new Set([...picked.join("\n").matchAll(/--[a-z][a-z0-9-]*/g)].map((match) => match[0]))];
}

function hasFlag(text: string, flag: string): boolean {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(?![A-Za-z0-9-])`).test(text);
}

function sectionBody(heading: string): string {
  const lines = skill.split("\n");
  const start = lines.findIndex((line) => line === heading);
  if (start < 0) throw new Error(`missing section ${heading}`);
  const next = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  return lines.slice(start, next === -1 ? lines.length : next).join("\n");
}

describe("classify skill", () => {
  it("names the TypeSafe secret target", () => {
    expect(skill).toContain("account:typesafe/");
  });

  it("posts a card instead of sending the person to Settings", () => {
    expect(skill).toContain(
      "When a card can do it, post the card. Do not tell the person to open Settings.",
    );
  });

  it("documents team handoff", () => {
    expect(skill).toContain("classify team handoff <bot>");
  });

  it("keeps the section line index accurate", () => {
    const lines = skill.split("\n");
    const headings = lines
      .map((line, index) => ({ title: line, line: index + 1 }))
      .filter((entry) => entry.title.startsWith("## "));
    const listed = [...skill.matchAll(/^- `(## .+)`: lines (\d+)-(\d+)$/gm)].map((match) => ({
      title: match[1] ?? "",
      start: Number(match[2]),
      end: Number(match[3]),
    }));
    expect(listed.map((entry) => entry.title)).toEqual(headings.map((entry) => entry.title));
    listed.forEach((entry, index) => {
      expect(lines[entry.start - 1]).toBe(entry.title);
      expect(entry.end).toBeGreaterThanOrEqual(entry.start);
      const next = headings[index + 1];
      if (next !== undefined) expect(entry.end).toBe(next.line - 1);
    });
  });

  it("gives every command section a usage block", () => {
    const headings = skill
      .split("\n")
      .filter((line) => line.startsWith("## classify "));
    expect(SECTIONS.map((section) => section.heading)).toEqual(headings);
    for (const section of SECTIONS) {
      expect(sectionBody(section.heading), section.heading).toContain("```text\n");
    }
  });

  it("documents every CLI flag in the section for its command", () => {
    for (const section of SECTIONS) {
      const body = sectionBody(section.heading);
      const missing = [
        ...new Set(
          section.sources.flatMap((source) => flagsFor(source)).filter((flag) => !hasFlag(body, flag)),
        ),
      ];
      expect(missing, `${section.heading} is missing CLI flags`).toEqual([]);
    }
  });
});