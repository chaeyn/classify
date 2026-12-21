#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { CACHE_READ_PRICE, CACHE_WRITE_PRICE, createCache, estimateTokens } from "./tokens.mjs";

const SECTION_TITLES = new Set(["Instructions", "Soul", "Profile", "Facts", "Vault", "Brief", "Decisions", "Classify", "Skills", "Routing", "Connectors", "Reactions", "Earlier conversation"]);

export const RULE_LINES = [
  "A bot runs classify",
  "classify send",
  "When the user's request needs a tool",
  "Keep progress notes",
  "In replies and progress notes",
  "When the user must pick one",
  "Keep lasting facts",
  "Settings changes that alter",
  "Skills are listed by name",
];

export const COMMAND_INDEX = [
  "Never ask for an API key or token in chat: run classify ask --secret. When the person must run a command, run classify ask --run. When you learn how the person wants you to work or take on a duty, update your SOUL with classify soul set. When you say you will check back, run classify later.",
  "Read skill:classify before the first use of any other classify command in a turn: ask --run, ask --secret, device exec, react, connector call, doc text, bot message, soul, worker, routine, later, hook, settings, import, and clickable .html pages sent with classify send --file.",
].join("\n");

export const SHORT_ROUTING =
  "For a service, use its connector first (connector_search, then classify connector propose), then web_search, then the browser. Report a failing connector with its state; do not route around it.";

export const MOVED_TOOLS = ["web_search", "history", "connector_search", "connector_call"];

export function splitSections(text) {
  const sections = [];
  let current = { title: null, lines: [] };
  for (const line of text.split("\n")) {
    const title = line.startsWith("# ") ? line.slice(2).trim() : null;
    if (title !== null && SECTION_TITLES.has(title)) {
      sections.push(current);
      current = { title, lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);
  return sections;
}

export function joinSections(sections) {
  return sections
    .filter((section) => section.lines.length > 0)
    .map((section) => section.lines.join("\n"))
    .join("\n");
}

const SECTION_FIXES = {
  skills(section) {
    if (section.title !== "Skills") return section;
    const names = section.lines.slice(1).flatMap((line) => line.match(/^- `([^`]+)`/)?.[1] ?? []);
    return { ...section, lines: ["# Skills", names.join(", "), "Read skill: to list what each one is for."] };
  },
  commands(section) {
    if (section.title === "Routing") return { ...section, lines: ["# Routing", SHORT_ROUTING] };
    if (section.title !== "Classify") return section;
    const kept = section.lines.filter((line, index) => index === 0 || line === "" || RULE_LINES.some((start) => line.startsWith(start)));
    kept.splice(kept.length - 1, 0, COMMAND_INDEX);
    return { ...section, lines: kept };
  },
  facts(section, options) {
    if (section.title !== "Facts") return section;
    const kept = [section.lines[0]];
    let used = 0;
    for (const line of section.lines.slice(1)) {
      used += estimateTokens(line) + 1;
      if (used > options.factsTokens) break;
      kept.push(line);
    }
    return { ...section, lines: kept };
  },
  floor(section) {
    if (section.title === "Classify") {
      return {
        ...section,
        lines: ["# Classify", "A bot runs classify through the shell tool. Read skill:classify before any classify command. Reply directly when no tool is needed; before a tool, post one short sentence with classify send --progress. Never ask for a secret in chat."],
      };
    }
    if (section.title === "Facts" || section.title === "Routing") return { ...section, lines: [] };
    if (section.title === "Skills") return { ...section, lines: ["# Skills", "Read skill: to list the skills."] };
    return section;
  },
};

function mapSystemText(body, change) {
  const apply = (text) => (typeof text === "string" && text.includes("# Instructions\n") ? change(text) : text);
  if (Array.isArray(body.system)) body.system = body.system.map((block) => ({ ...block, text: apply(block.text) }));
  for (const message of body.messages ?? []) {
    if (message.role !== "system") continue;
    if (typeof message.content === "string") message.content = apply(message.content);
    else message.content = message.content.map((block) => ({ ...block, text: apply(block.text) }));
  }
}

function toolResults(body) {
  const found = [];
  for (const message of body.messages ?? []) {
    if (message.role === "tool") {
      found.push({ text: () => message.content, set: (text) => (message.content = text) });
      continue;
    }
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result") continue;
      found.push({
        text: () => (typeof block.content === "string" ? block.content : JSON.stringify(block.content)),
        set: (text) => (block.content = typeof block.content === "string" ? text : [{ type: "text", text }]),
      });
    }
  }
  return found;
}

const BODY_FIXES = {
  results(body, options) {
    const seen = new Map();
    for (const result of toolResults(body)) {
      const text = result.text();
      if (estimateTokens(text) >= 200 && seen.has(text)) {
        result.set(`[Same text as result:${String(seen.get(text))} earlier in this conversation. It has not changed.]`);
        continue;
      }
      seen.set(text, seen.size + 1);
      if (text.length > options.cap) {
        const head = Math.floor((options.cap * 3) / 4);
        const tail = Math.floor(options.cap / 5);
        result.set(`${text.slice(0, head)}\n[Lines are left out. To read them, call read with path result:<id> and an offset.]\n${text.slice(text.length - tail)}`);
      }
    }
  },
  tools(body) {
    body.tools = (body.tools ?? []).filter((tool) => !MOVED_TOOLS.some((name) => (tool.name ?? tool.function?.name ?? "").endsWith(name)));
  },
};

export const FIX_NAMES = ["skills", "commands", "results", "facts", "tools", "floor"];

export function project(body, fixes, options = { cap: 5000, factsTokens: 1600 }) {
  const copy = structuredClone(body);
  const sectionFixes = fixes.filter((name) => SECTION_FIXES[name] !== undefined);
  if (sectionFixes.length > 0) {
    mapSystemText(copy, (text) => joinSections(splitSections(text).map((section) => sectionFixes.reduce((done, name) => SECTION_FIXES[name](done, options), section))));
  }
  for (const name of fixes) if (name === "floor") BODY_FIXES.tools(copy);
  for (const name of fixes) BODY_FIXES[name]?.(copy, options);
  return copy;
}

export function price(bodies) {
  const cache = createCache();
  let input = 0;
  let billed = 0;
  for (const body of bodies) {
    const counted = cache.account(body);
    input += counted.total;
    billed += counted.fresh + CACHE_WRITE_PRICE * counted.write + CACHE_READ_PRICE * counted.read;
  }
  return { input, billed: Math.round(billed) };
}

export function groups(report, files) {
  const out = [];
  let next = 0;
  for (const wire of report.wires) {
    for (const scenario of wire.scenarios) {
      const count = scenario.result.requests;
      out.push({ wire: wire.id, scenario: scenario.id, files: files.slice(next, next + count) });
      next += count * scenario.runs.length;
    }
  }
  if (next !== files.length) throw new Error(`the dump holds ${String(files.length)} requests and the report ${String(next)}`);
  return out;
}

const USAGE = "Use: node bench/tokens-project.mjs <report.json> <dump dir> <fix,...|base> [--cap <chars>] [--facts <tokens>]";

function percent(now, was) {
  return `${(100 * (now / was - 1)).toFixed(1)}%`;
}

function main() {
  const [reportFile, dumpDir, fixList, ...rest] = process.argv.slice(2);
  if (reportFile === undefined || dumpDir === undefined || fixList === undefined) throw new Error(USAGE);
  const options = { cap: 5000, factsTokens: 1600 };
  for (let index = 0; index < rest.length; index += 2) {
    if (rest[index] === "--cap") options.cap = Number(rest[index + 1]);
    else if (rest[index] === "--facts") options.factsTokens = Number(rest[index + 1]);
    else throw new Error(USAGE);
  }
  const fixes = fixList === "base" ? [] : fixList.split(",");
  const unknown = fixes.filter((name) => !FIX_NAMES.includes(name));
  if (unknown.length > 0) throw new Error(`unknown fix ${unknown.join(", ")}. Known: ${FIX_NAMES.join(", ")}`);
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  const files = readdirSync(dumpDir).filter((name) => name.endsWith(".json")).sort();
  const lines = ["| Wire | Scenario | Input, all requests | Billed input, all requests |", "| --- | --- | ---: | ---: |"];
  for (const group of groups(report, files)) {
    const bodies = group.files.map((name) => JSON.parse(readFileSync(path.join(dumpDir, name), "utf8")));
    const before = price(bodies);
    const after = price(bodies.map((body) => project(body, fixes, options)));
    lines.push(`| ${group.wire} | ${group.scenario} | ${String(before.input)} → ${String(after.input)} (${percent(after.input, before.input)}) | ${String(before.billed)} → ${String(after.billed)} (${percent(after.billed, before.billed)}) |`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`tokens-project: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
