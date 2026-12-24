import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32 } from "node:zlib";

const SECRET = {
  claudeUser: "token=fixture9claudeuser",
  claudeAssist: "token=fixture9claudeassist",
  claudeTool: "token=fixture9claudetool",
  claudeThink: "token=fixture9claudethink",
  claudeOwner: "token=fixture9claudeowner",
  claudeInstr: "token=fixture9claudeinstr",
  claudeMemory: "token=fixture9claudememory",
  claudeSkill: "token=fixture9claudeskill",
  claudeCommand: "token=fixture9claudecommand",
  claudeCfg: "token=fixture9claudecfg",
  claudeSpill: "token=fixture9claudespill",
  claudeSub: "token=fixture9claudesub",
  claudeSynced: "token=fixture9claudesynced",
  codexUser: "token=fixture9codexuser",
  codexAssist: "token=fixture9codexassist",
  codexTool: "token=fixture9codextool",
  codexCustom: "token=fixture9codexcustom",
  codexInstr: "token=fixture9codexinstr",
  codexMemory: "token=fixture9codexmemory",
  codexSkill: "token=fixture9codexskill",
  codexPrompt: "token=fixture9codexprompt",
  codexAuth: "token=fixture9codexauth",
  codexCfg: "token=fixture9codexcfg",
  codexSystem: "token=fixture9codexsystem",
  grokDesc: "token=fixture9grokdesc",
  grokSkill: "token=fixture9grokskill",
  grokCfg: "token=fixture9grokcfg",
  grokStore: "token=fixture9grokstore",
  grokManaged: "token=fixture9grokmanaged",
  grokPlugin: "token=fixture9grokplugin",
  grokNotes: "token=fixture9groknotes",
  grokMemory: "token=fixture9grokmemory",
  grokFact: "token=fixture9grokfact",
  grokRoutine: "token=fixture9grokroutine",
  grokEpisode: "token=fixture9episode",
  bundleBot: "token=fixture9bundlebot",
  bundleSkill: "token=fixture9bundleskill",
  bundleFile: "token=fixture9bundlefile",
  bundleEscape: "token=fixture9escape",
} as const;

export const SECRETS: readonly string[] = Object.values(SECRET);

export const BOT_ID = "bot-test";
export const DEVICE_ID = "dev-1";

const PARSER = "00000000-0000-4000-8000-000000000001";
const WORKER_CLAUDE = "00000000-0000-4000-8000-000000000003";
const CODEX_GOOD = "00000000-0000-4000-8000-000000000011";
const CODEX_WORKER = "00000000-0000-4000-8000-000000000013";
const DESK = "00000000-0000-4000-8000-0000000000a1";
const QUIET = "00000000-0000-4000-8000-0000000000a2";
const OLD = "00000000-0000-4000-8000-0000000000a3";
const BROKEN = "00000000-0000-4000-8000-0000000000a4";
const LONG_NAME = "a".repeat(33);

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const SKILL = (name: string, body: string): string => `---
name: ${name}
description: A ${name} note.
---

${body}
`;

export interface GrokFixture {
  readonly root: string;
  readonly exportDir: string;
  readonly bundle: string;
}

export interface CountExpectation {
  readonly kind: string;
  readonly source: number;
  readonly imported: number;
}

export const claudeCounts: readonly CountExpectation[] = [
  { kind: "sessions", source: 2, imported: 1 },
  { kind: "messages", source: 4, imported: 4 },
  { kind: "steps", source: 1, imported: 1 },
  { kind: "memory files", source: 5, imported: 2 },
  { kind: "skills", source: 7, imported: 3 },
];

export const codexCounts: readonly CountExpectation[] = [
  { kind: "sessions", source: 4, imported: 1 },
  { kind: "messages", source: 3, imported: 3 },
  { kind: "steps", source: 2, imported: 2 },
  { kind: "memory files", source: 4, imported: 1 },
  { kind: "skills", source: 6, imported: 3 },
];

export const grokCounts: readonly CountExpectation[] = [
  { kind: "bots", source: 8, imported: 5 },
  { kind: "memories", source: 3, imported: 2 },
  { kind: "facts", source: 3, imported: 2 },
  { kind: "episodic days", source: 4, imported: 2 },
  { kind: "routines", source: 6, imported: 2 },
  { kind: "skills", source: 5, imported: 2 },
];

export function writeClaudeFixture(root: string, dataDir: string): void {
  const project = join(root, "projects", "-home-test-demo");
  mkdirSync(join(project, PARSER, "subagents"), { recursive: true });
  mkdirSync(join(project, PARSER, "tool-results"), { recursive: true });
  mkdirSync(join(project, "memory"), { recursive: true });
  writeFileSync(join(project, `${PARSER}.jsonl`), claudeSession());
  writeFileSync(join(project, PARSER, "subagents", "agent-1.jsonl"), `${SECRET.claudeSub}\n`);
  writeFileSync(join(project, PARSER, "tool-results", "spill.txt"), `${SECRET.claudeSpill}\n`);
  writeFileSync(join(project, "memory", "MEMORY.md"), "Index of demo notes.\n");
  writeFileSync(join(project, "memory", "topic.md"), "The parser lives in parse.ts.\n");
  writeFileSync(join(project, "memory", "secret.md"), `${SECRET.claudeMemory}\n`);
  writeFileSync(join(project, "memory", "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const other = join(root, "projects", "-home-test-other");
  mkdirSync(join(other, "memory"), { recursive: true });
  writeFileSync(join(other, `${WORKER_CLAUDE}.jsonl`), claudeWorker(dataDir));
  writeFileSync(join(other, "memory", "NOTE.md"), "Notes from the other folder.\n");
  writeFileSync(join(root, "CLAUDE.md"), `Standing notes.\n${SECRET.claudeInstr}\n`);
  writeFileSync(join(root, "settings.json"), `${SECRET.claudeCfg}\n`);
  writeFileSync(join(root, ".credentials.json"), `${SECRET.claudeCfg}\n`);
  writeSkill(root, "skills/review", SKILL("review", "Read the diff."));
  writeSkill(root, "skills/taken", SKILL("taken", "Imported body."));
  writeSkill(root, "skills/leaky", SKILL("leaky", SECRET.claudeSkill));
  writeSkill(root, "skills/synced/vendor", SKILL("vendor", SECRET.claudeSynced));
  writeText(root, "commands/lint.md", "---\ndescription: Lint the tree.\n---\n\nRun the linter.\n");
  writeText(root, "commands/git/commit.md", "---\ndescription: Commit the work.\nargument-hint: message\n---\n\nCommit $ARGUMENTS.\n");
  writeText(root, "commands/leak.md", `---\ndescription: A leak.\n---\n\n${SECRET.claudeCommand}\n`);
  writeText(root, `commands/${LONG_NAME}.md`, "hello\n");
  seedFile(dataDir, `bots/${BOT_ID}/memory/imported/claude-code/demo/MEMORY.md`, "Hand edited.\n");
  seedFile(dataDir, "skills/taken/SKILL.md", SKILL("taken", "Already here."));
}

export function writeCodexFixture(root: string, dataDir: string): void {
  const good = `sessions/2026/01/02/rollout-2026-01-02T03-04-05-${CODEX_GOOD}.jsonl`;
  const duplicate = `sessions/2026/01/03/rollout-2026-01-03T03-04-05-${CODEX_GOOD}.jsonl`;
  const workerSessions = `sessions/2026/01/04/rollout-2026-01-04T03-04-05-${CODEX_WORKER}.jsonl`;
  writeLines(root, good, codexGood());
  writeLines(root, duplicate, [
    sessionMeta(CODEX_GOOD, "/home/test/demo", "2026-01-03T03:04:05.000Z", "codex-tui"),
    codexMessage("user", "This duplicate must not import", "2026-01-03T03:04:06.000Z"),
  ]);
  writeLines(root, workerSessions, [
    sessionMeta(CODEX_WORKER, "/home/test/demo", "2026-01-04T03:04:05.000Z", "Codex Desktop"),
    codexMessage("user", `See ${join(dataDir, "runs", "20260102-0304-codex", "result.md")}`, "2026-01-04T03:04:06.000Z"),
  ]);
  writeLines(root, "archived_sessions/rollout-2020-01-01T00-00-00-00000000-0000-4000-8000-000000000099.jsonl", [
    "{not-session-meta}",
  ]);
  writeLines(root, "session_index.jsonl", [
    { id: CODEX_GOOD, thread_name: "Build fix", updated_at: "2026-01-02T03:04:05.000Z" },
    "not json",
    { id: CODEX_GOOD, thread_name: "Older name", updated_at: "2026-01-01T00:00:00.000Z" },
  ]);
  writeFileSync(join(root, "AGENTS.md"), `Codex instructions.\n${SECRET.codexInstr}\n`);
  mkdirSync(join(root, "memories", "rollout_summaries"), { recursive: true });
  writeFileSync(join(root, "memories", "MEMORY.md"), "Codex memory.\n");
  writeFileSync(join(root, "memories", "secret.md"), `${SECRET.codexMemory}\n`);
  writeFileSync(join(root, "memories", "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(root, "memories", "rollout_summaries", "note.md"), "A rollout summary.\n");
  writeSkill(root, "skills/mine", SKILL("mine", "A codex skill."));
  writeSkill(root, "skills/taken", SKILL("taken", "Imported body."));
  writeSkill(root, "skills/leaky", SKILL("leaky", SECRET.codexSkill));
  writeSkill(root, "skills/.system/vendor", SKILL("vendor", SECRET.codexSystem));
  writeSkill(root, "memories/skills/generated", SKILL("generated", "A generated skill."));
  writeText(root, "prompts/hello.md", "---\ndescription: Say hello.\n---\n\nSay hello.\n");
  writeText(root, "prompts/leak.md", `${SECRET.codexPrompt}\n`);
  writeFileSync(join(root, "auth.json"), `${SECRET.codexAuth}\n`);
  writeFileSync(join(root, "config.toml"), `${SECRET.codexCfg}\n`);
  seedFile(dataDir, `bots/${BOT_ID}/memory/imported/codex/memories/MEMORY.md`, "Hand edited.\n");
  seedFile(dataDir, "skills/taken/SKILL.md", SKILL("taken", "Already here."));
}

export function writeGrokFixture(home: string, dataDir: string): GrokFixture {
  const root = join(home, "grok-app");
  const exportDir = join(home, "grok-export");
  const bundle = join(home, "bundle.zip");
  writeGrokApp(root);
  writeGrokExport(exportDir);
  writeFileSync(bundle, grokZip());
  seedFile(dataDir, "skills/taken/SKILL.md", SKILL("taken", "Already here."));
  seedFile(dataDir, "bots/archive/memory/facts.md", "Hand edited.\n");
  return { root, exportDir, bundle };
}

function writeGrokApp(root: string): void {
  writeProfile(root, DESK, {
    name: "Desk",
    description: "Tracks the morning desk.",
    title: "Digest",
    avatarShape: "rounded",
    avatarColor: "#336699",
    namedBy: "person",
    serverId: "box",
    harness: "temporal",
  });
  writeProfile(root, QUIET, {
    name: "Quiet",
    description: SECRET.grokDesc,
    title: "Quiet title",
    avatarShape: "rounded",
    avatarColor: "#112233",
    namedBy: "person",
    serverId: "box",
    harness: "temporal",
  });
  writeProfile(root, OLD, {
    name: "Old",
    description: "Retired.",
    title: "",
    avatarShape: "rounded",
    avatarColor: "",
    namedBy: "person",
    serverId: "box",
    harness: "temporal",
  });
  mkdirSync(join(root, "agents", BROKEN), { recursive: true });
  writeFileSync(join(root, "agents", BROKEN, "profile.json"), Buffer.from("not json\0"));
  writeFileSync(
    join(root, "deleted-agents.json"),
    `${JSON.stringify({ version: 1, agents: { [OLD]: { serverId: "box", upstream: "old" } } })}\n`,
  );
  writeFileSync(join(root, "source-map.json"), "{}\n");
  writeFileSync(join(root, "settings.json"), `${SECRET.grokCfg}\n`);
  writeFileSync(join(root, "agents", "active-agent.json"), `${SECRET.grokCfg}\n`);
  writeFileSync(join(root, "agents", DESK, "store.db"), Buffer.from(SECRET.grokStore));
  writeFileSync(join(root, "agents", DESK, "settings.json"), `${SECRET.grokCfg}\n`);
  writeSkill(root, "managed-skills/vendor", SKILL("vendor", SECRET.grokManaged));
  writeSkill(root, "plugin-skills/vendor", SKILL("vendor", SECRET.grokPlugin));
  writeSkill(root, "workflows/desk-note", SKILL("desk-note", "A desk workflow."));
  writeSkill(root, "workflows/taken", SKILL("taken", "Imported body."));
  writeSkill(root, "workflows/leaky", SKILL("leaky", SECRET.grokSkill));
}

function writeGrokExport(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const body = {
    format: "grok-bot-export",
    version: 1,
    bots: [
      {
        name: "Archive",
        memories: ["(2030-01-03) [journal] Ran the nightly sync.", "The desk uses EUR for reports.", SECRET.grokMemory],
        user_facts: ["(2030-01-01) The user prefers short replies.", SECRET.grokFact],
        skills: [{ name: "summarize", description: "Summarize a thread.", instructions: "..." }],
        routines: [
          routine({ name: "Morning brief", schedule_cron: "0 8 * * 1-5", timezone: "Etc/UTC", instruction: "Send the morning brief." }),
          routine({ name: "Mail alert", trigger: "email", instruction: "Sort the mail." }),
          routine({ name: "Vague reminder", schedule_cron: "", schedule_text: "tomorrow morning", instruction: "Remind me." }),
          routine({ name: "Leaky job", schedule_cron: "0 9 * * 1", timezone: "Etc/UTC", instruction: SECRET.grokRoutine }),
        ],
      },
    ],
  };
  writeFileSync(join(dir, "grok-bot-export-archive.json"), `${JSON.stringify(body)}\n`);
  writeFileSync(join(dir, "grok-bot-export-binary.json"), Buffer.from("not text\0"));
  writeFileSync(join(dir, "notes.json"), `${SECRET.grokNotes}\n`);
}

function grokZip(): Buffer {
  const manifest = {
    kind: "classify-export",
    version: 1,
    from: "grok-bot",
    createdAt: "2026-01-02T03:04:05Z",
    timezone: "Etc/UTC",
    bots: [
      {
        key: "research",
        name: "Research",
        title: "Market research",
        color: "#3b82f6",
        avatar: "bots/research/avatar.png",
        instructions: "You track competitors and summarise news every morning.",
        skills: ["weekly-digest"],
        routines: [
          { name: "Morning digest", prompt: "Send the news digest.", schedule: { cron: "0 8 * * 1-5" }, timezone: "Etc/UTC", on: true },
          { name: "Both clocks", prompt: "Do not create this.", schedule: { cron: "0 9 * * 1", everyMinutes: 60 } },
        ],
        triggers: [{ name: "New mail", prompt: "Sort the mail.", when: "a new email arrives" }],
        facts: ["Reports are in EUR.", "Competitors to watch: Acme, Globex."],
        episodes: [
          { date: "2025-12-30", text: "Agreed to drop the weekly call." },
          { date: "2025-13-40", text: "A bad date." },
          { date: "2025-12-31", text: SECRET.grokEpisode },
        ],
        files: true,
      },
      {
        key: "hush",
        name: "Hush",
        instructions: `Stay quiet.\n${SECRET.bundleBot}\n`,
        skills: ["leaky"],
        files: false,
      },
      { key: "ghost" },
    ],
    groups: [
      {
        name: "Launch room",
        topic: "Product launch",
        instructions: "Plan the launch.",
        lead: "research",
        members: ["research"],
        facts: ["Launch date is in March."],
      },
    ],
  };
  return zip([
    { name: "classify-export.json", data: Buffer.from(JSON.stringify(manifest)) },
    { name: "bots/research/avatar.png", data: PNG },
    { name: "bots/research/skills/weekly-digest/SKILL.md", data: Buffer.from(SKILL("weekly-digest", "Summarise the week.")) },
    { name: "bots/hush/skills/leaky/SKILL.md", data: Buffer.from(SKILL("leaky", SECRET.bundleSkill)) },
    { name: "bots/research/files/brief.md", data: Buffer.from("Bring the notes.\n") },
    { name: "bots/research/files/leak.md", data: Buffer.from(`${SECRET.bundleFile}\n`) },
    { name: "bots/research/../../outside.txt", data: Buffer.from(`${SECRET.bundleEscape}\n`) },
    { name: "bots/research/big.bin", data: Buffer.from("x"), uncompressed: 20 * 1024 * 1024 + 1 },
  ]);
}

function claudeSession(): string {
  return lines(
    user(PARSER, "u-1", "2026-01-02T03:04:05.000Z", "/home/test/demo", "Add a test for the parser"),
    user(PARSER, "u-secret", "2026-01-02T03:04:06.000Z", "/home/test/demo", `Please check this.\n${SECRET.claudeUser}`),
    assistant(PARSER, "a-think", "2026-01-02T03:04:07.000Z", {
      id: "msg_think",
      content: [{ type: "thinking", thinking: SECRET.claudeThink }],
      stop_reason: null,
    }),
    assistant(PARSER, "a-1", "2026-01-02T03:04:09.000Z", {
      id: "msg_1",
      content: [{ type: "tool_use", id: "tu_1", name: "Read", input: { file_path: SECRET.claudeTool } }],
      stop_reason: "tool_use",
    }),
    user(PARSER, "u-2", "2026-01-02T03:04:10.000Z", "/home/test/demo", [{ type: "tool_result", tool_use_id: "tu_1", content: "file contents" }]),
    user(PARSER, "u-image", "2026-01-02T03:04:11.000Z", "/home/test/demo", [
      { type: "image", source: { type: "base64", data: "aaaa" } },
      { type: "text", text: "See the diagram." },
    ]),
    assistant(PARSER, "a-2", "2026-01-02T03:04:20.000Z", {
      id: "msg_2",
      content: [{ type: "text", text: `Added parse.test.ts.\n${SECRET.claudeAssist}` }],
      stop_reason: "end_turn",
    }),
    record({ type: "ai-title", sessionId: PARSER, aiTitle: "Old title" }),
    record({ type: "summary", summary: "Older summary", leafUuid: "u-1" }),
    record({ type: "ai-title", sessionId: PARSER, aiTitle: "Parser test" }),
    record({ type: "pr-link", sessionId: PARSER, prNumber: 9, prRepository: "example/demo", prUrl: "https://example.com/pull/9" }),
    record({ type: "user", uuid: "u-meta", sessionId: PARSER, isMeta: true, message: { role: "user", content: "meta note" } }),
    record({ type: "user", uuid: "u-side", sessionId: PARSER, isSidechain: true, message: { role: "user", content: "side note" } }),
    record({
      type: "user",
      uuid: "u-compact",
      sessionId: PARSER,
      isCompactSummary: true,
      timestamp: "2026-01-02T03:04:21.000Z",
      message: { role: "user", content: "compacted away" },
    }),
    record({ type: "user", uuid: "u-cmd", sessionId: PARSER, message: { role: "user", content: "<command-message>lint" } }),
    record({ type: "user", uuid: "u-stop", sessionId: PARSER, message: { role: "user", content: "[Request interrupted by user]" } }),
    record({ type: "attachment", sessionId: PARSER, attachment: { kind: "file" } }),
    record({ type: "system", subtype: "turn_duration", sessionId: PARSER, durationMs: 10 }),
    record({ type: "last-prompt", sessionId: PARSER, prompt: "ignored" }),
    record({ type: "mode", sessionId: PARSER, mode: "plan" }),
    record({ type: "permission-mode", sessionId: PARSER, mode: "default" }),
    record({ type: "queue-operation", sessionId: PARSER, operation: "pop" }),
    record({ type: "file-history-snapshot", sessionId: PARSER }),
    record({ type: "api-request", sessionId: PARSER }),
    record({ type: "session-owner", sessionId: PARSER, account: SECRET.claudeOwner }),
    "not json",
  );
}

function claudeWorker(dataDir: string): string {
  const named = join(dataDir, "runs", "20260102-0304-parser", "result.md");
  return lines(
    user(WORKER_CLAUDE, "u-m", "2026-01-02T03:04:05.000Z", "/home/test/other", `See ${named}`),
    record({ type: "ai-title", sessionId: WORKER_CLAUDE, aiTitle: "Should not import" }),
  );
}

function codexGood(): readonly unknown[] {
  const at = (second: number): string => `2026-01-02T03:04:${String(second).padStart(2, "0")}.000Z`;
  return [
    sessionMeta(CODEX_GOOD, "/home/test/demo", at(5), "codex-tui"),
    { timestamp: at(6), type: "event_msg", payload: { type: "task_started" } },
    { timestamp: at(6), type: "turn_context", payload: { model: "example" } },
    { timestamp: at(6), type: "world_state", payload: {} },
    codexMessage("developer", "Hidden developer instructions", at(6)),
    codexMessage("user", "<environment_context>\n<cwd>/home/test/demo</cwd>\n</environment_context>", at(6)),
    codexMessage("user", "<user_instructions>\nFollow the file.\n</user_instructions>", at(7)),
    codexMessage("user", "Fix the failing build", at(8)),
    codexMessage("user", SECRET.codexUser, at(9)),
    {
      timestamp: at(10),
      type: "response_item",
      ordinal: 10,
      payload: { type: "function_call", name: "exec_command", arguments: `{"cmd":"${SECRET.codexTool}"}`, call_id: "call_1" },
    },
    {
      timestamp: at(11),
      type: "response_item",
      payload: { type: "function_call_output", call_id: "call_1", output: "ok" },
    },
    {
      timestamp: at(12),
      type: "response_item",
      payload: { type: "custom_tool_call", name: "apply_patch", input: SECRET.codexCustom, call_id: "call_2", status: "running" },
    },
    {
      timestamp: at(13),
      type: "response_item",
      payload: { type: "custom_tool_call_output", call_id: "call_2", output: [{ type: "text", text: "patched" }] },
    },
    { timestamp: at(14), type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: "Thinking" }] } },
    { timestamp: at(14), type: "response_item", payload: { type: "additional_tools", tools: [] } },
    { timestamp: at(15), type: "compacted", payload: { replacement_history: [] } },
    { timestamp: at(15), type: "event_msg", payload: { type: "token_count", info: { total_tokens: 10 } } },
    { timestamp: at(15), type: "token_usage_record", payload: { total_tokens: 10 } },
    codexMessage("assistant", `The build passes now.\n${SECRET.codexAssist}`, at(16), "final_answer"),
    { timestamp: at(17), type: "event_msg", payload: { type: "task_complete" } },
    codexMessage("user", "<turn_aborted>\nstopped\n</turn_aborted>", at(18)),
    { timestamp: at(18), type: "event_msg", payload: { type: "turn_aborted" } },
    "not json",
  ];
}

function sessionMeta(id: string, cwd: string, timestamp: string, originator: string): unknown {
  return { timestamp, type: "session_meta", ordinal: 0, payload: { id, timestamp, cwd, originator, cli_version: "0.16.0" } };
}

function codexMessage(role: string, body: string, timestamp: string, phase?: string): unknown {
  const block = role === "assistant" ? "output_text" : "input_text";
  return {
    timestamp,
    type: "response_item",
    payload: {
      type: "message",
      role,
      ...(phase === undefined ? {} : { phase }),
      content: [{ type: block, text: body }],
    },
  };
}

function routine(over: Record<string, unknown>): Record<string, unknown> {
  return {
    name: "Routine",
    instruction: "Do the thing.",
    trigger: "schedule",
    schedule_cron: "",
    schedule_text: "",
    timezone: "Etc/UTC",
    paused: false,
    skills: [],
    ...over,
  };
}

function writeProfile(root: string, uuid: string, profile: Record<string, string>): void {
  mkdirSync(join(root, "agents", uuid), { recursive: true });
  writeFileSync(join(root, "agents", uuid, "profile.json"), `${JSON.stringify(profile)}\n`);
}

function user(sessionId: string, uuid: string, timestamp: string, cwd: string, content: unknown): unknown {
  return { type: "user", uuid, sessionId, timestamp, cwd, message: { role: "user", content } };
}

function assistant(
  sessionId: string,
  uuid: string,
  timestamp: string,
  message: { readonly id: string; readonly content: readonly unknown[]; readonly stop_reason: string | null },
): unknown {
  return {
    type: "assistant",
    uuid,
    sessionId,
    timestamp,
    message: { id: message.id, role: "assistant", content: message.content, stop_reason: message.stop_reason },
  };
}

function record(value: Record<string, unknown>): unknown {
  return value;
}

function lines(...entries: readonly unknown[]): string {
  return `${entries.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).join("\n")}\n`;
}

function writeLines(root: string, relativePath: string, entries: readonly unknown[]): void {
  writeText(root, relativePath, lines(...entries));
}

function writeSkill(root: string, relativeDir: string, body: string): void {
  writeText(root, `${relativeDir}/SKILL.md`, body);
}

function writeText(root: string, relativePath: string, body: string): void {
  const absolute = join(root, ...relativePath.split("/"));
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, body);
}

function seedFile(dataDir: string, relativePath: string, body: string): void {
  const absolute = join(dataDir, ...relativePath.split("/"));
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, body);
}

interface ZipPart {
  readonly name: string;
  readonly data: Buffer;
  readonly uncompressed?: number;
}

function zip(parts: readonly ZipPart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, "utf8");
    const crc = crc32(part.data) >>> 0;
    const size = part.uncompressed ?? part.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(part.data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const chunk = Buffer.concat([local, name, part.data]);
    locals.push(chunk);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(part.data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = (0o100644 & 0xffff) << 16;
    central.writeUInt32LE(mode >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += chunk.length;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, eocd]);
}
