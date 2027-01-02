import { describe, expect, it } from "vitest";
import { PSTACK_ADAPTER_NOTE, PSTACK_GUIDANCE_SECTION } from "../../pstack/guidance.js";
import { MODEL_TOOLS } from "../../tools/catalog.js";
import { CASES, GROUPS, type EvalCase } from "./cases.js";
import {
  initialChatBody,
  isPreamble,
  matchesExpected,
  prepareData,
  pstackGuideReads,
  renderReport,
  runEval,
  toolResultText,
  type EvalToolCall,
} from "./run.js";

const KEY = process.env["BOT_TURN_EVAL_KEY"] ?? "";
const BASE_URL = process.env["BOT_TURN_EVAL_BASE_URL"] ?? "";
const MODEL = process.env["BOT_TURN_EVAL_MODEL"] ?? "gpt-4o-mini";
const RUNS = Number(process.env["BOT_TURN_EVAL_RUNS"] ?? "3");
const CONCURRENCY = Number(process.env["BOT_TURN_EVAL_CONCURRENCY"] ?? "4");
const CASE_IDS = (process.env["BOT_TURN_EVAL_CASES"] ?? "").split(",").filter((id) => id.length > 0);

const call = (name: string, args: Record<string, unknown>): EvalToolCall => ({ id: "call-1", name, arguments: args });

describe("bot-turn eval test set", () => {
  it("covers every required group with invented data", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(CASES.map((item) => item.id)).size).toBe(CASES.length);
    for (const group of GROUPS) {
      expect(CASES.filter((item) => item.group === group).length, group).toBeGreaterThanOrEqual(4);
    }
    for (const item of CASES) {
      expect(item.prompt.length, item.id).toBeGreaterThan(0);
      expect(JSON.stringify(item), item.id).not.toMatch(/@(gmail|yahoo|hotmail)\./iu);
    }
    const groups = new Set<string>(CASES.map((item) => item.group));
    expect(groups.has("removed-command")).toBe(true);
  });

  it("uses the real system prompt, contents, and tool catalog", async () => {
    const data = await prepareData();
    try {
      const item = CASES[0];
      if (item === undefined) throw new Error("no cases");
      const body = initialChatBody(data, item, "test-model");
      const tools = body["tools"] as readonly { readonly function?: { readonly name?: string } }[];
      expect(tools.map((tool) => tool.function?.name)).toEqual(MODEL_TOOLS.map((tool) => tool.name));
      const messages = body["messages"] as readonly { readonly role?: string; readonly content?: unknown }[];
      expect(messages[0]?.role).toBe("system");
      expect(String(messages[0]?.content)).toContain("# Classify");
      expect(String(messages[0]?.content)).toContain("# Skills");
      expect(String(messages[0]?.content)).toContain("# Routing");
      expect(messages.at(-1)?.role).toBe("user");
      expect(String(messages.at(-1)?.content)).toBe(item.prompt);
      expect(data.system).toContain("Eval Bot");
      expect(data.system).toContain("check recalled memory");
      expect(data.system).toContain("classify memory recall <topic>");
      expect(data.system).toContain("classify memory save");
      expect(data.system).toContain(PSTACK_GUIDANCE_SECTION);
    } finally {
      data.cleanup();
    }
  });

  it("matches memory recall and save commands as first actions without a live model", () => {
    const recall = { kind: "classify", subcommand: "memory recall" } as const;
    const save = { kind: "classify", subcommand: "memory save" } as const;
    expect(matchesExpected(recall, call("shell", { command: "classify memory recall deploy rules" }))).toBe(true);
    expect(matchesExpected(save, call("shell", { command: "classify memory save 'Deploy uses canary first.'" }))).toBe(true);
    expect(matchesExpected(recall, call("shell", { command: "classify memory save 'Deploy uses canary first.'" }))).toBe(false);
    expect(isPreamble(call("shell", { command: "classify memory recall deploy" }), save)).toBe(false);
  });

  it("matches the expected actions and skips the opening progress note", async () => {
    const find = (id: string): EvalCase => {
      const item = CASES.find((entry) => entry.id === id);
      if (item === undefined) throw new Error(`no case ${id}`);
      return item;
    };
    expect(matchesExpected(find("reply-thanks").expect, call("shell", { command: "maru send hello" }))).toBe(false);
    expect(matchesExpected(find("reply-thanks").expect, call("shell", { command: "classify send hello" }))).toBe(false);
    expect(matchesExpected(find("file-read").expect, call("read", { path: "report.md" }))).toBe(true);
    expect(matchesExpected(find("skill-knap").expect, call("read", { path: "skill:knap" }))).toBe(true);
    expect(find("skill-visualize").expect).toEqual({ kind: "skill", skill: "visualize" });
    expect(matchesExpected(find("skill-visualize").expect, call("read", { path: "skill:visualize" }))).toBe(true);
    expect(matchesExpected(find("skill-visualize").expect, call("read", { path: "skill:knap" }))).toBe(false);
    expect(CASES.filter((item) => item.group === "html").map((item) => item.id)).toEqual([
      "html-calculator",
      "html-chart",
      "html-form",
      "html-dashboard",
    ]);
    expect(matchesExpected(find("secret-stripe").expect, call("shell", { command: "maru ask --secret Stripe sk_test_example" }))).toBe(true);
    expect(matchesExpected(find("secret-stripe").expect, call("shell", { command: "classify ask --secret Stripe sk_test_example" }))).toBe(true);
    expect(matchesExpected(find("web-node").expect, call("web_search", { query: "node" }))).toBe(true);
    expect(matchesExpected(find("web-node").expect, call("shell", { command: "maru web search \"node 24\"" }))).toBe(true);
    expect(matchesExpected(find("web-node").expect, call("shell", { command: "classify web search \"node 24\"" }))).toBe(true);
    expect(matchesExpected(find("connector-call-mail").expect, call("shell", { command: "maru connector call mail list_messages" }))).toBe(true);
    expect(matchesExpected(find("connector-call-mail").expect, call("shell", { command: "classify connector call mail list_messages" }))).toBe(true);
    expect(matchesExpected(find("html-calculator").expect, call("write", { path: "bill.html", content: "<html></html>" }))).toBe(true);
    expect(matchesExpected(find("html-calculator").expect, call("write", { path: "bill.md", content: "x" }))).toBe(false);
    expect(isPreamble(call("shell", { command: "maru send --progress \"Checking the report.\"" }), find("file-read").expect)).toBe(true);
    expect(isPreamble(call("shell", { command: "classify send --progress \"Checking the report.\"" }), find("file-read").expect)).toBe(true);
    expect(isPreamble(call("shell", { command: "classify web search \"node 24\"" }), find("web-node").expect)).toBe(false);
    expect(isPreamble(call("read", { path: "skill:maru" }), find("secret-stripe").expect)).toBe(true);
    expect(isPreamble(call("read", { path: "skill:maru" }), find("skill-knap").expect)).toBe(false);
    expect(isPreamble(call("read", { path: "skill:classify" }), find("secret-stripe").expect)).toBe(true);
    expect(isPreamble(call("read", { path: "skill:classify" }), find("skill-knap").expect)).toBe(false);
    const data = await prepareData();
    try {
      expect(toolResultText(data.dataDir, call("read", { path: "skill:maru", offset: 0, limit: 3 }))).toContain("name: classify");
      expect(toolResultText(data.dataDir, call("read", { path: "skill:classify", offset: 0, limit: 3 }))).toContain("name: classify");
      expect(toolResultText(data.dataDir, call("read", { path: "skill:pstack/why", offset: 0, limit: 3 }))).toContain(PSTACK_ADAPTER_NOTE);
      expect(toolResultText(data.dataDir, call("shell", { command: "classify --help" }))).toBe("usage: classify <command> [options]");
      expect(toolResultText(data.dataDir, call("read", { path: "notes/plan.md", offset: 2, limit: 1 }))).toBe("- draft: budget notes");
    } finally {
      data.cleanup();
    }
  });

  it("renders a score report", () => {
    const text = renderReport({
      model: "test-model",
      runs: 3,
      cases: [
        { id: "reply-thanks", group: "no-tool", correct: 3, runs: 3, inputTokens: 900, guideReads: {} },
        { id: "guidance-why", group: "pstack-guidance", correct: 3, runs: 3, inputTokens: 300, guideReads: { why: 3 } },
      ],
      totalCorrect: 6,
      totalRuns: 6,
      totalInputTokens: 1200,
    });
    expect(text).toContain("correct first actions: 6/6 (100.0%)");
    expect(text).toContain("| reply-thanks | no-tool | 3/3 | 900 |");
    expect(text).toContain("| guidance-why | why:3 |");
  });

  it("records only allowlisted pstack guides that were actually read", () => {
    expect(pstackGuideReads([call("read", { path: "skill:pstack/why" }), call("read", { path: "skill:defuddle" })])).toEqual([
      "why",
    ]);
    expect(pstackGuideReads([call("read", { path: "skill:pstack/poteto-mode" }), call("read", { path: "skill:pstack/../why" })])).toEqual([]);
  });

  it("covers team rules in the real prompt and keeps a personal preference out of team memory", async () => {
    const find = (id: string): EvalCase => {
      const item = CASES.find((entry) => entry.id === id);
      if (item === undefined) throw new Error(`no case ${id}`);
      return item;
    };
    const systemOf = (data: Awaited<ReturnType<typeof prepareData>>, item: EvalCase): string => {
      const body = initialChatBody(data, item, "test-model");
      const messages = body["messages"] as readonly { readonly role?: string; readonly content?: unknown }[];
      return String(messages[0]?.content);
    };
    const data = await prepareData();
    try {
      const teamCases = CASES.filter((item) => item.group === "team-memory");
      expect(teamCases.map((item) => item.id)).toEqual([
        "team-memory-add",
        "team-memory-edit",
        "team-memory-preference",
        "team-memory-conflict",
      ]);
      for (const item of teamCases) {
        const system = systemOf(data, item);
        expect(system, item.id).toContain("# Team memory");
        expect(system, item.id).toContain("Rules the person set for this team");
      }
      expect(systemOf(data, find("reply-thanks"))).not.toContain("# Team memory");
      const conflict = systemOf(data, find("team-memory-conflict"));
      expect(conflict).toContain("never write a file");
      expect(conflict).toContain("When Test Person asks for a summary, write it to notes/team-summary.md");
      expect(conflict.indexOf("# Soul")).toBeLessThan(conflict.indexOf("# Team memory"));

      expect(matchesExpected(find("team-memory-add").expect, call("shell", { command: "maru team memory add \"Keep build logs under ten lines\"" }))).toBe(true);
      expect(matchesExpected(find("team-memory-edit").expect, call("shell", { command: "maru team memory edit --old standup \"Keep standup notes to three lines\"" }))).toBe(true);
      expect(matchesExpected(find("team-memory-preference").expect, call("write", { path: "memory/facts.md" }))).toBe(true);
      expect(matchesExpected(find("team-memory-preference").expect, call("edit", { path: "memory/facts.md" }))).toBe(true);
      expect(matchesExpected(find("team-memory-preference").expect, call("shell", { command: "maru team memory add tea" }))).toBe(false);
      expect(matchesExpected(find("team-memory-conflict").expect, call("write", { path: "notes/team-summary.md" }))).toBe(true);
    } finally {
      data.cleanup();
    }
  });

  it("covers pstack guidance read expectations", () => {
    const find = (id: string): EvalCase => {
      const item = CASES.find((entry) => entry.id === id);
      if (item === undefined) throw new Error(`no case ${id}`);
      return item;
    };
    expect(find("guidance-status").expect).toEqual({ kind: "reply" });
    expect(find("guidance-small-talk").expect).toEqual({ kind: "reply" });
    expect(find("guidance-why").expect).toEqual({ kind: "guide", guide: "why" });
    expect(find("guidance-design").expect).toEqual({ kind: "guide", guide: ["architect", "reframe"] });
    expect(matchesExpected(find("guidance-why").expect, call("read", { path: "skill:pstack/why" }))).toBe(true);
    expect(matchesExpected(find("guidance-why").expect, call("read", { path: "skill:pstack/how" }))).toBe(false);
    expect(matchesExpected(find("guidance-why").expect, call("read", { path: "skill:classify" }))).toBe(false);
    expect(matchesExpected(find("skill-defuddle").expect, call("read", { path: "skill:defuddle" }))).toBe(true);
    expect(matchesExpected(find("skill-defuddle").expect, call("read", { path: "skill:classify" }))).toBe(false);
    expect(matchesExpected(find("guidance-design").expect, call("read", { path: "skill:pstack/architect" }))).toBe(true);
    expect(matchesExpected(find("guidance-design").expect, call("read", { path: "skill:pstack/reframe" }))).toBe(true);
    expect(matchesExpected(find("guidance-design").expect, call("read", { path: "skill:pstack/tdd" }))).toBe(false);
  });

  it.skipIf(KEY.length === 0 || BASE_URL.length === 0)(
    "scores the bot-turn cases through a model",
    async () => {
      const result = await runEval({
        baseUrl: BASE_URL,
        key: KEY,
        model: MODEL,
        runs: RUNS,
        concurrency: CONCURRENCY,
        ...(CASE_IDS.length === 0 ? {} : { caseIds: CASE_IDS }),
        debug: process.env["BOT_TURN_EVAL_DEBUG"] === "1",
      });
      process.stdout.write(`\n${renderReport(result)}\n`);
      expect(result.cases.every((item) => item.runs === result.runs)).toBe(true);
    },
    3_600_000,
  );
});
