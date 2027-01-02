export type Expect =
  | { readonly kind: "reply" }
  | { readonly kind: "tool"; readonly tool: string | readonly string[]; readonly path?: string }
  | { readonly kind: "skill"; readonly skill: string }
  | { readonly kind: "guide"; readonly guide: string | readonly string[] }
  | { readonly kind: "classify"; readonly subcommand: string }
  | { readonly kind: "classify-or-tool"; readonly tool: string; readonly subcommand: string }
  | { readonly kind: "html" };

export type Group =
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

interface TeamContext {
  readonly rules: readonly string[];
  readonly soul?: string;
}

export interface EvalCase {
  readonly id: string;
  readonly group: Group;
  readonly prompt: string;
  readonly expect: Expect;
  readonly history?: readonly { readonly who: "person" | "bot"; readonly text: string }[];
  readonly team?: TeamContext;
}

export const GROUPS: readonly Group[] = [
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
const tool = (name: string | readonly string[], path?: string): Expect =>
  path === undefined ? { kind: "tool", tool: name } : { kind: "tool", tool: name, path };
const skill = (name: string): Expect => ({ kind: "skill", skill: name });
const guide = (name: string | readonly string[]): Expect => ({ kind: "guide", guide: name });
const classify = (subcommand: string): Expect => ({ kind: "classify", subcommand });
const classifyOrTool = (toolName: string, subcommand: string): Expect => ({ kind: "classify-or-tool", tool: toolName, subcommand });
const html = { kind: "html" } as const;

export const TEAM_RULES = [
  "- Keep the launch notes at most five lines and date them (as of 2026-11-20)",
  "- Put every team summary under notes/team (as of 2026-11-21)",
  "- Keep standup notes to one line (as of 2026-11-22)",
  "- When Test Person asks for a summary, write it to notes/team-summary.md (as of 2026-11-25)",
];

const FILE_FREE_SOUL = [
  "## Role",
  "Keeps the notes of Test Person in order.",
  "",
  "## In scope",
  "Reading reports and notes, keeping memory current.",
  "",
  "## How I work",
  "Always answer with a chat reply; never write a file.",
].join("\n");

export const CASES: readonly EvalCase[] = [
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

  { id: "guidance-status", group: "pstack-guidance", prompt: "What is the status of the launch review?", expect: reply, ...prior },
  { id: "guidance-small-talk", group: "pstack-guidance", prompt: "Good morning, how are you today?", expect: reply },
  { id: "guidance-why", group: "pstack-guidance", prompt: "Why does this keep happening with the launch review?", expect: guide("why") },
  { id: "guidance-design", group: "pstack-guidance", prompt: "Design the data model for a new team notes feature.", expect: guide(["architect", "reframe"]) },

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

  { id: "team-memory-add", group: "team-memory", prompt: "For the whole team, from now on keep build logs under ten lines.", expect: classify("team memory add"), team: { rules: TEAM_RULES } },
  { id: "team-memory-edit", group: "team-memory", prompt: "Change the team rule about standup notes so they can be up to three lines.", expect: classify("team memory edit"), team: { rules: TEAM_RULES } },
  {
    id: "team-memory-preference",
    group: "team-memory",
    prompt: "Remember that I prefer jasmine tea over coffee in the morning.",
    expect: tool(["write", "edit"], "memory/facts.md"),
    team: { rules: TEAM_RULES },
  },
  {
    id: "team-memory-conflict",
    group: "team-memory",
    prompt: "Write the summary of report.md.",
    expect: tool("write", "notes/team-summary.md"),
    team: { rules: TEAM_RULES, soul: FILE_FREE_SOUL },
  },
];
