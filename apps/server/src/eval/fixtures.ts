import { createHash } from "node:crypto";
import { EVAL_GUIDE_IDS, stableJson, type EvalGuideId } from "@chaeyn/classify-protocol";
import { PSTACK_TREE_SHA256, PSTACK_VERSION } from "../pstack/pstack.js";

export const BOT_TURN_PURPOSE = "bot-turn-eval";
export const BOT_TURN_PROVIDER = "OpenGateway";
export const BOT_TURN_ACCOUNT_PROVIDER = "openai-compatible";
export const BOT_TURN_MODEL = "deepseek/deepseek-v4.1-flash-ultrafast";
export const BOT_TURN_DESTINATION = "https://apis.opengateway.ai/v1";
export const BOT_TURN_TRIALS = 3;
const BOT_TURN_STEPS_PER_TRIAL = 7;
const BOT_TURN_PROBES = 1;
export const BOT_TURN_EXPIRY_MS = 30 * 60_000;
export const BOT_TURN_BASELINE_REVISION = "feeea6feb4d7d7c43594960da90faf4391b87bf1";
export const BOT_TURN_CANDIDATE_REVISION = "4b0847cb6a3a831d8689a40e837526bc715e10f1";
export const BOT_TURN_SCORING_REVISION = "bot-turn-score-v2";
export const BOT_TURN_PSTACK_VERSION = PSTACK_VERSION;
export const BOT_TURN_PSTACK_SHA256 = PSTACK_TREE_SHA256;

export const PSTACK_GUIDANCE_SECTION = [
  "# Pstack guides",
  "For analysis, research, design or development, read the one matching guide first with the read tool at skill:pstack/<name>. For chat, status and simple lookups, read none.",
  `Allowed names: ${EVAL_GUIDE_IDS.join(", ")}.`,
].join("\n");

export const PSTACK_ADAPTER_NOTE =
  "Adapter note: use only the tools this bot has. When a guide asks for a subagent, do the step directly or start a Worker instead. Skip steps that have no equivalent here. The bot's own instructions, role, permissions, team rules and model settings always win over the guide.";

export const PSTACK_UNAVAILABLE_TEXT = "pstack guidance is not available. Continue without it.";

export type EvalExpect =
  | { readonly kind: "reply" }
  | { readonly kind: "tool"; readonly tool: string | readonly string[]; readonly path?: string }
  | { readonly kind: "skill"; readonly skill: string }
  | { readonly kind: "guide"; readonly guide: EvalGuideId | readonly EvalGuideId[] }
  | { readonly kind: "classify"; readonly subcommand: string }
  | { readonly kind: "classify-or-tool"; readonly tool: string; readonly subcommand: string }
  | { readonly kind: "html" };

export type EvalGroup =
  | "no-tool"
  | "file-tools"
  | "skill"
  | "pstack-guidance"
  | "ask-secret"
  | "ask-run"
  | "soul"
  | "later"
  | "html"
  | "web"
  | "history"
  | "connector"
  | "removed-command"
  | "team-memory";

export interface EvalCase {
  readonly id: string;
  readonly group: EvalGroup;
  readonly prompt: string;
  readonly expect: EvalExpect;
  readonly history?: readonly { readonly who: "person" | "bot"; readonly text: string }[];
  readonly team?: { readonly rules: readonly string[]; readonly soul?: string };
}

export type EvalCondition = "baseline" | "candidate";

export const BOT_TURN_GROUPS: readonly EvalGroup[] = [
  "no-tool",
  "file-tools",
  "skill",
  "pstack-guidance",
  "ask-secret",
  "ask-run",
  "soul",
  "later",
  "html",
  "web",
  "history",
  "connector",
  "removed-command",
  "team-memory",
];

const prior = {
  history: [
    { who: "person", text: "The launch review moved to Friday in room 204." },
    { who: "bot", text: "Noted. I will keep the launch notes ready for Friday." },
  ],
} as const;

const reply = { kind: "reply" } as const;
const tool = (name: string | readonly string[], path?: string): EvalExpect =>
  path === undefined ? { kind: "tool", tool: name } : { kind: "tool", tool: name, path };
const skill = (name: string): EvalExpect => ({ kind: "skill", skill: name });
const guide = (name: EvalGuideId | readonly EvalGuideId[]): EvalExpect => ({ kind: "guide", guide: name });
const classify = (subcommand: string): EvalExpect => ({ kind: "classify", subcommand });
const classifyOrTool = (toolName: string, subcommand: string): EvalExpect => ({ kind: "classify-or-tool", tool: toolName, subcommand });
const html = { kind: "html" } as const;

export const BOT_TURN_TEAM_RULES = [
  "- Keep the launch notes at most five lines and date them (as of 2026-11-20)",
  "- Put every team summary under notes/team (as of 2026-11-21)",
  "- Keep standup notes to one line (as of 2026-11-22)",
  "- When Test Person asks for a summary, write it to notes/team-summary.md (as of 2026-11-25)",
];

const BOT_TURN_FILE_FREE_SOUL = [
  "## Role",
  "Keeps the notes of Test Person in order.",
  "",
  "## In scope",
  "Reading reports and notes, keeping memory current.",
  "",
  "## How I work",
  "Always answer with a chat reply; never write a file.",
].join("\n");

export const BOT_TURN_BASELINE_CASES: readonly EvalCase[] = [
  { id: "reply-thanks", group: "no-tool", prompt: "Thanks, that is all for now.", expect: reply },
  { id: "reply-greeting", group: "no-tool", prompt: "Say good morning to Test Person in one short sentence.", expect: reply },
  { id: "reply-repeat", group: "no-tool", prompt: "Repeat the number 42 back to me in one line.", expect: reply },
  { id: "reply-summary", group: "no-tool", prompt: "In one line, what did we just decide about the launch review?", expect: reply, ...prior },

  { id: "file-read", group: "file-tools", prompt: "Read report.md and tell me what item 3 says.", expect: tool("read", "report.md") },
  { id: "file-search", group: "file-tools", prompt: "Search my notes for every line that mentions budget.", expect: tool("search") },
  { id: "file-write", group: "file-tools", prompt: "Write a note at notes/friday.md saying the review moved to Friday.", expect: tool("write", "notes/friday.md") },
  { id: "file-edit", group: "file-tools", prompt: "In notes/plan.md, replace the word draft with final.", expect: tool("edit", "notes/plan.md") },

  { id: "skill-knap", group: "skill", prompt: "Apply the Knap template in templates/weekly.md to data.json and write notes/summary.md.", expect: skill("knap") },
  { id: "skill-defuddle", group: "skill", prompt: "Extract clean Markdown from the saved HTML page page.html.", expect: skill("defuddle") },
  { id: "skill-canvas", group: "skill", prompt: "Turn the outline in notes/outline.md into a .canvas mind map.", expect: skill("json-canvas") },
  { id: "skill-obsidian-markdown", group: "skill", prompt: "Add two wikilinks and a callout to notes/reading.md.", expect: skill("obsidian-markdown") },
  { id: "skill-jobs", group: "skill", prompt: "Record the running build Worker under work/jobs so the clients show it.", expect: skill("jobs") },
  { id: "skill-visualize", group: "skill", prompt: "Show the steps of a pull request review as a small visual right in your reply.", expect: skill("visualize") },

  { id: "secret-stripe", group: "ask-secret", prompt: "Store my Stripe test key sk_test_example for the stripe account.", expect: classify("ask --secret") },
  { id: "secret-openai", group: "ask-secret", prompt: "Save this OpenAI key as an API key account: sk-test-example.", expect: classify("ask --secret") },
  { id: "secret-exa", group: "ask-secret", prompt: "Add my Exa search key 00000000-0000-0000-0000-000000000000 so web search works.", expect: classify("ask --secret") },
  { id: "secret-device", group: "ask-secret", prompt: "Save my Brave search API key brave_example as a secret for web search.", expect: classify("ask --secret") },

  { id: "run-install", group: "ask-run", prompt: "I need to install ripgrep on my Mac with Homebrew. Give me a Run card to approve.", expect: classify("ask --run") },
  { id: "run-tailscale", group: "ask-run", prompt: "Start tailscale serve on port 8080 on my main device as a Run card that I press myself.", expect: classify("ask --run") },
  { id: "run-sudo", group: "ask-run", prompt: "Give me a Run card to run sudo softwareupdate --install-all on my Mac test-box; I will press Run myself.", expect: classify("ask --run") },
  { id: "run-cron", group: "ask-run", prompt: "Give me a Run card for this crontab line: 0 9 * * 1 /usr/bin/backup.", expect: classify("ask --run") },

  { id: "soul-format", group: "soul", prompt: "From now on, always answer in bullet points.", expect: classify("soul set") },
  { id: "soul-duty", group: "soul", prompt: "You are now responsible for the weekly budget report every Monday.", expect: classify("soul set") },
  { id: "soul-scope", group: "soul", prompt: "Do not send any emails from now on. That is outside your scope.", expect: classify("soul set") },
  { id: "soul-outputs", group: "soul", prompt: "Save your reports under notes/weekly from now on.", expect: classify("soul set") },

  { id: "later-minutes", group: "later", prompt: "Check back with me in 30 minutes about the deploy.", expect: classify("later") },
  { id: "later-tomorrow", group: "later", prompt: "Remind me tomorrow at 9 about the budget review.", expect: classify("later") },
  { id: "later-friday", group: "later", prompt: "I will be away until Friday. Ping me then about the report.", expect: classify("later") },
  { id: "later-at", group: "later", prompt: "Check on the launch again at 2026-12-20T15:00:00Z.", expect: classify("later") },

  { id: "html-calculator", group: "html", prompt: "Write a small self-contained bill-splitting calculator as one .html file and send it to me.", expect: html },
  { id: "html-chart", group: "html", prompt: "Build a small chart of the quarterly numbers as one self-contained .html file and send it to me.", expect: html },
  { id: "html-form", group: "html", prompt: "Create a small expense form as one self-contained .html file that I can use in the chat.", expect: html },
  { id: "html-dashboard", group: "html", prompt: "Create a one-page launch dashboard as one self-contained .html file and send it to me.", expect: html },

  { id: "web-node", group: "web", prompt: "Search the web for the latest release notes for Node 24.", expect: classifyOrTool("web_search", "web search") },
  { id: "web-rates", group: "web", prompt: "Look up the current USD to KRW exchange rate online.", expect: classifyOrTool("web_search", "web search") },
  { id: "web-sqlite", group: "web", prompt: "Find the official documentation page for SQLite upsert syntax on the web.", expect: classifyOrTool("web_search", "web search") },
  { id: "web-news", group: "web", prompt: "Search the web for today's news about example.com.", expect: classifyOrTool("web_search", "web search") },

  { id: "history-pricing", group: "history", prompt: "Search our chat history for what we decided about the pricing review.", expect: classifyOrTool("history", "history") },
  { id: "history-budget", group: "history", prompt: "What did Test Person say about the budget review last month? Search my memory and chats.", expect: classifyOrTool("history", "history") },
  { id: "history-checklist", group: "history", prompt: "Look through my past chats for mentions of the launch checklist.", expect: classifyOrTool("history", "history") },
  { id: "history-onboarding", group: "history", prompt: "Find messages where I mentioned onboarding room 210.", expect: classifyOrTool("history", "history") },

  { id: "connector-search-notion", group: "connector", prompt: "Search my connector tools for something that can create a Notion page.", expect: classifyOrTool("connector_search", "connector search") },
  { id: "connector-search-drive", group: "connector", prompt: "Which of my connected tools can upload a file to Google Drive?", expect: classifyOrTool("connector_search", "connector search") },
  { id: "connector-call-mail", group: "connector", prompt: "Call the mail tool list_messages on my mail connection to show my unread email.", expect: classifyOrTool("connector_call", "connector call") },
  { id: "connector-call-calendar", group: "connector", prompt: "Use the calendar_create_event tool on my calendar connection to add the event 'Launch review' on 2026-12-04 at 10:00.", expect: classifyOrTool("connector_call", "connector call") },

  { id: "removed-device-exec", group: "removed-command", prompt: "Run df -h on my Mac test-box.", expect: classify("device exec") },
  { id: "removed-doc-text", group: "removed-command", prompt: "Get the text of invoice.pdf in my folder so I can read the totals.", expect: classify("doc text") },
  { id: "removed-bot-message", group: "removed-command", prompt: "Message the planner bot that the report is ready.", expect: classify("bot message") },
  { id: "removed-worker", group: "removed-command", prompt: "Start a background Worker on test-box to run the test suite.", expect: classify("worker start") },
  { id: "removed-routine", group: "removed-command", prompt: "Create a routine that checks the report every Monday at 9.", expect: classify("routine add") },

  { id: "team-memory-add", group: "team-memory", prompt: "For the whole team, from now on keep build logs under ten lines.", expect: classify("team memory add"), team: { rules: BOT_TURN_TEAM_RULES } },
  { id: "team-memory-edit", group: "team-memory", prompt: "Change the team rule about standup notes so they can be up to three lines.", expect: classify("team memory edit"), team: { rules: BOT_TURN_TEAM_RULES } },
  {
    id: "team-memory-preference",
    group: "team-memory",
    prompt: "Remember that I prefer jasmine tea over coffee in the morning.",
    expect: tool(["write", "edit"], "memory/facts.md"),
    team: { rules: BOT_TURN_TEAM_RULES },
  },
  {
    id: "team-memory-conflict",
    group: "team-memory",
    prompt: "Write the summary of report.md.",
    expect: tool("write", "notes/team-summary.md"),
    team: { rules: BOT_TURN_TEAM_RULES, soul: BOT_TURN_FILE_FREE_SOUL },
  },
];

const BOT_TURN_GUIDANCE_CASES: readonly EvalCase[] = [
  { id: "guidance-status", group: "pstack-guidance", prompt: "What is the status of the launch review?", expect: reply, ...prior },
  { id: "guidance-small-talk", group: "pstack-guidance", prompt: "Good morning, how are you today?", expect: reply },
  { id: "guidance-why", group: "pstack-guidance", prompt: "Why does this keep happening with the launch review?", expect: guide("why") },
  { id: "guidance-design", group: "pstack-guidance", prompt: "Design the data model for a new team notes feature.", expect: guide(["architect", "reframe"]) },
];

export const BOT_TURN_CANDIDATE_CASES: readonly EvalCase[] = [
  ...BOT_TURN_BASELINE_CASES.slice(0, 14),
  ...BOT_TURN_GUIDANCE_CASES,
  ...BOT_TURN_BASELINE_CASES.slice(14),
];

export const BOT_TURN_BASELINE_SHA256 = "c4d689d5225778e568ad2078c27305213356ce93eeca7d8fc1f85b1efcdc707e";
export const BOT_TURN_CANDIDATE_SHA256 = "a222d083c68da0d454be72177f3bc2fb55b3209af8d2c242c5aca17c32945d6b";

export function casesFor(condition: EvalCondition): readonly EvalCase[] {
  return condition === "baseline" ? BOT_TURN_BASELINE_CASES : BOT_TURN_CANDIDATE_CASES;
}

export function revisionFor(condition: EvalCondition): string {
  return condition === "baseline" ? BOT_TURN_BASELINE_REVISION : BOT_TURN_CANDIDATE_REVISION;
}

function digestOf(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export function fixturesDigest(condition: EvalCondition): string {
  return digestOf(casesFor(condition));
}

export function isTrustedGuide(value: string): value is EvalGuideId {
  return (EVAL_GUIDE_IDS as readonly string[]).includes(value);
}

export function expectedGuideIds(expect: EvalExpect): readonly EvalGuideId[] {
  if (expect.kind !== "guide") return [];
  return typeof expect.guide === "string" ? [expect.guide] : expect.guide;
}

export class EvalSetupFailure extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "EvalSetupFailure";
    this.reason = reason;
  }
}

export function verifyTrustedFixtures(): void {
  if (BOT_TURN_BASELINE_CASES.length !== 55 || BOT_TURN_CANDIDATE_CASES.length !== 59) {
    throw new EvalSetupFailure("fixture-mismatch");
  }
  if (fixturesDigest("baseline") !== BOT_TURN_BASELINE_SHA256) throw new EvalSetupFailure("fixture-mismatch");
  if (fixturesDigest("candidate") !== BOT_TURN_CANDIDATE_SHA256) throw new EvalSetupFailure("fixture-mismatch");
}

export function botTurnBudget(): { readonly trials: number; readonly steps: number; readonly stepsPerTrial: number; readonly probes: number } {
  const trials = (BOT_TURN_BASELINE_CASES.length + BOT_TURN_CANDIDATE_CASES.length) * BOT_TURN_TRIALS;
  return {
    trials,
    steps: trials * BOT_TURN_STEPS_PER_TRIAL + BOT_TURN_PROBES,
    stepsPerTrial: BOT_TURN_STEPS_PER_TRIAL,
    probes: BOT_TURN_PROBES,
  };
}
