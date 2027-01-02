import type { EventData, EventName } from "../events.js";
import type { MethodName, Params, Result } from "../methods.js";
import type {
  Account,
  SoulChange,
  HandoffRoute,
  RoutePart,
  SoulSections,
  Approval,
  EvalJob,
  Elicitation,
  Bot,
  BotTeam,
  Connection,
  Connector,
  Conversation,
  Device,
  Machine,
  WebSearchState,
  ClientPrefs,
  Hook,
  Message,
  Move,
  Run,
  ModelList,
  Pin,
  Agent,
  PluginRecord,
  Routine,
  Settings,
  SkillEvidence,
  SkillLoop,
  SkillProposal,
  SkillRun,
  Worker,
  WorkerDefault,
  Turn,
  Wake,
  Todo,
} from "../model.js";

const at = "2026-01-02T03:04:05.000Z";

const sampleDocument = {
  id: "note-1",
  kind: "page" as const,
  parent: null,
  position: "a0",
  title: "Plan",
  props: {},
  schema: null,
  views: null,
  updateSeq: 0,
  updated: at,
  trashedAt: null,
};

const sampleMove: Move = {
  id: "move-1",
  target: { device: "dev-1", name: "test-box" },
  reach: { kind: "ssh", host: "test-box", port: 8787 },
  phase: "locked",
  startedAt: at,
  handedOverAt: null,
  keepUntil: null,
  reason: null,
};

export const sampleBot: Bot = {
  id: "bot-test",
  name: "Test Bot",
  appearance: { emoji: "🤖", color: "#336699", role: "Helper" },
  orchestrator: true,
  chain: [
    { account: "acct-key", model: "model-a" },
    { account: "acct-sub", model: "model-b" },
  ],
  effort: "high",
  permission: null,
  allowlist: ["npm test"],
  device: null,
  createdAt: at,
};

const sampleBotWithCheckIn: Bot = { ...sampleBot, checkIn: 60 };

const sampleSoulSections: SoulSections = {
  role: "Reviews code.",
  "in-scope": "",
  "out-of-scope": "",
  "ongoing-work": "",
  "how-i-work": "",
  outputs: "",
};

const sampleRoutePart: RoutePart = { bot: "school", name: "School", topic: "homework", reason: "School work", state: "offered" };

const sampleRoute: HandoffRoute = { message: "msg-user", mode: "ask", parts: [sampleRoutePart] };

const sampleSoulChange: SoulChange = {
  id: "soul-1",
  bot: "bot-test",
  section: "how-i-work",
  before: "",
  after: "- Short reports.",
  source: "bot",
  status: "applied",
  turn: "turn-1",
  createdAt: at,
  decidedAt: at,
};

const sampleWake: Wake = {
  id: "wake-1",
  bot: "bot-test",
  conversation: "conv-main",
  kind: "follow-up",
  dueAt: at,
  note: "Check the build",
  state: "waiting",
  turn: null,
  createdAt: at,
};

const sampleTodo: Todo = {
  id: "todo-1",
  date: "2026-01-02",
  text: "Buy milk",
  done: false,
  source: "home",
  createdAt: at,
  doneAt: null,
};

export const sampleConversation: Conversation = {
  id: "conv-main",
  bot: "bot-test",
  kind: "main",
  title: null,
  model: { account: "acct-key", model: "model-a" },
  effort: null,
  permission: "guarded",
  lastSeq: 12,
  readSeq: 10,
  unread: 1,
  lastAt: "2026-01-02T03:04:05Z",
  preview: "Hi",
};

const sampleTeam: Conversation = {
  id: "conv-team",
  bot: "lead",
  kind: "team",
  title: "Launch",
  model: null,
  effort: null,
  permission: null,
  lastSeq: 0,
  readSeq: 0,
  unread: 0,
  lastAt: null,
  preview: null,
  members: [
    { bot: "lead", role: "leader" },
    { bot: "scout", role: "member" },
  ],
};

const messageBase = { conversation: "conv-main", turn: "turn-1", createdAt: at, replaced: false };

const sampleConnect: Message = {
  ...messageBase,
  kind: "connect",
  id: "msg-connect",
  seq: 6,
  text: "Sign in to GitHub (work)",
  plugin: null,
  connector: "github",
  label: "work",
  reason: "sign-in",
  state: "needs_auth",
};

const sampleDesign = {
  origin: "import",
  packs: [{ source: "claude-code", device: "dev-1" }],
  proposals: [
    {
      id: "proposal-1",
      kind: "new",
      state: "proposed",
      name: "demo Coder",
      template: "coder",
      job: "Fix bugs in demo.",
      notDo: ["Do not touch production."],
      teamNames: [],
      projectKeys: ["claude-code:demo"],
      reasons: ["demo · 12 sessions", "demo · mostly bug fixes", "demo · Read in 10 sessions"],
      skills: ["review"],
      connectors: ["github"],
      routine: null,
    },
  ],
} as const;

export const sampleMessages: readonly Message[] = [
  {
    ...messageBase,
    kind: "user",
    id: "msg-user",
    seq: 1,
    text: "Hello",
    attachments: [{ media: "media-1", name: "note.txt", type: "text/plain", size: 5 }],
  },
  {
    ...messageBase,
    kind: "assistant",
    id: "msg-design",
    seq: 10,
    text: "demo Coder — Fix bugs in demo.",
    post: "reply",
    attachments: [],
    model: null,
    design: sampleDesign,
  },
  { ...messageBase, kind: "user", id: "msg-quote", seq: 5, text: "About that", attachments: [], replyTo: "msg-user" },
  {
    ...messageBase,
    kind: "user",
    id: "msg-comments",
    seq: 7,
    text: "",
    attachments: [],
    comments: [
      { source: "msg-reply", quote: "Hi", comment: "say more", occurrence: 0, author: "Test Bot" },
      { source: "msg-user", quote: "Hello", occurrence: 1 },
    ],
  },
  { ...messageBase, kind: "assistant", id: "msg-reply", seq: 2, text: "Hi", post: "reply", attachments: [], model: null },
  {
    ...messageBase,
    kind: "assistant",
    id: "msg-choice",
    seq: 6,
    text: "Pick one\n\nA. Merge\nB. Wait — until CI is green",
    post: "reply",
    attachments: [],
    model: null,
    choice: {
      question: "Pick one",
      options: [
        { key: "A", label: "Merge" },
        { key: "B", label: "Wait", description: "until CI is green" },
      ],
      answer: { by: "option", key: "B" },
    },
  },
  {
    ...messageBase,
    kind: "assistant",
    id: "msg-run",
    seq: 8,
    text: 'Save a preference\n\nmaru profile write --text "Likes tea"',
    post: "reply",
    attachments: [],
    model: null,
    run: {
      command: 'maru profile write --text "Likes tea"',
      reason: "Save a preference",
      binding: "26a37b3c97f38dd2ab55c1f5a7a640e40ed0dbe56b59d473d5f76a718cdbb0df",
      approval: "appr-run",
      outcome: { by: "ran", exitCode: 0 },
    },
  },
  {
    ...messageBase,
    kind: "assistant",
    id: "msg-secret",
    seq: 9,
    text: "Anthropic API key\n\nTo answer with Claude\n\nSaved to account:anthropic/acct-1",
    post: "reply",
    attachments: [],
    model: null,
    secret: {
      label: "Anthropic API key",
      reason: "To answer with Claude",
      target: "account:anthropic/acct-1",
      expiresAt: at,
      outcome: { by: "saved", last4: "1234" },
    },
  },
  {
    ...messageBase,
    kind: "step",
    id: "msg-step",
    seq: 3,
    tool: "shell",
    status: "done",
    summary: "ran tests",
    narration: "Running the tests first.",
    worker: "worker-1",
    stepKind: "shell",
    purpose: "Run the test suite",
    images: [{ media: "a".repeat(64), name: "screenshot-1.png", type: "image/png", size: 12 }],
  },
  { ...messageBase, kind: "event", id: "msg-event", seq: 4, type: "model-switched", text: "Switched to model-b" },
  {
    ...messageBase,
    kind: "event",
    id: "msg-soul",
    seq: 8,
    type: "soul-change",
    text: "Updated SOUL: How I work",
    soul: { bot: "bot-test", change: "soul-1", section: "how-i-work", status: "applied" },
  },
  {
    ...messageBase,
    kind: "event",
    id: "msg-route",
    seq: 9,
    type: "handoff-route",
    text: "This fits School better: homework",
    route: sampleRoute,
  },
  {
    ...messageBase,
    kind: "event",
    id: "msg-team-memory",
    seq: 10,
    type: "team-memory",
    text: "Scout added a team rule: Commit once per step.",
    teamMemory: { team: "conv-team", op: "add", before: null, after: "Commit once per step.", undone: false },
  },
  {
    ...messageBase,
    kind: "event",
    id: "msg-team-routing",
    seq: 11,
    type: "team-routing",
    text: "Learned a routing rule: Posts like \"upload a beta\" are answered by Scout",
    teamRouting: {
      team: "conv-team",
      op: "learn",
      before: [],
      after: [{ about: "upload a beta", bot: "scout", learned: true }],
      undone: false,
    },
  },
  {
    ...messageBase,
    kind: "event",
    id: "msg-exchange",
    seq: 7,
    type: "bot-message",
    text: "Message from Research\nThe draft is four pages.",
    from: "research",
    to: "writing",
    exchange: { id: "ex-1", bots: ["research", "writing"] },
  },
  { ...messageBase, kind: "card", id: "msg-card", seq: 5, turn: null, text: "Morning card", routine: "routine-1" },
  {
    ...messageBase,
    kind: "card",
    id: "msg-card-failed",
    seq: 6,
    turn: null,
    text: "the run failed",
    routine: "routine-2",
    routineName: "Evening",
    error: { code: "run_failed", message: "the run failed" },
  },
  sampleConnect,
];

export const sampleTurn: Turn = {
  id: "turn-1",
  conversation: "conv-main",
  trigger: "user",
  state: "running",
  status: "Retrying 2/3",
  attempts: [
    { account: "acct-key", accountLabel: "Test key", model: "model-a", outcome: "failed", error: "overloaded" },
  ],
  partial: { message: "msg-reply", text: "Hi" },
  startedAt: at,
  endedAt: null,
};

export const sampleApproval: Approval = {
  kind: "ask",
  id: "appr-1",
  bot: "bot-test",
  conversation: "conv-main",
  tool: "shell",
  summary: "Delete a file outside the bot folder",
  detail: "rm /tmp/example.txt",
  createdAt: at,
  expiresAt: at,
  state: "pending",
  decidedBy: null,
  decidedAt: null,
};

const sampleEvalUsage = { input: 120, output: 12, cacheRead: null, cacheWrite: null, costUsd: null };

export const sampleEvalJob: EvalJob = {
  id: "eval-1",
  state: "pending",
  createdAt: at,
  expiresAt: "2026-01-02T03:34:05.000Z",
  decidedBy: null,
  decidedAt: null,
  startedAt: null,
  finishedAt: null,
  stopReason: null,
  purpose: "bot-turn-eval",
  principal: "local",
  account: "acct-gateway",
  provider: "OpenGateway",
  model: "deepseek/deepseek-v4.1-flash-ultrafast",
  destination: "https://apis.opengateway.ai/v1",
  baselineRevision: "feeea6feb4d7d7c43594960da90faf4391b87bf1",
  baselineSha256: "a".repeat(64),
  candidateRevision: "4b0847cb6a3a831d8689a40e837526bc715e10f1",
  candidateSha256: "b".repeat(64),
  scoringRevision: "bot-turn-score-v2",
  pstackVersion: "0.15.51",
  pstackSha256: "c".repeat(64),
  budget: { trials: 342, steps: 2395, stepsPerTrial: 7, probes: 1 },
  progress: { trialsUsed: 0, stepsUsed: 0, probesUsed: 0, authQuotaFailures: 0 },
  result: null,
};

export const sampleEvalJobDone: EvalJob = {
  ...sampleEvalJob,
  state: "completed",
  decidedBy: "device:dev-1",
  decidedAt: at,
  startedAt: at,
  finishedAt: at,
  progress: { trialsUsed: 342, stepsUsed: 342, probesUsed: 1, authQuotaFailures: 0 },
  result: {
    provider: "OpenGateway",
    model: "deepseek/deepseek-v4.1-flash-ultrafast",
    purpose: "bot-turn-eval",
    conditions: [
      {
        condition: "baseline",
        revision: "feeea6feb4d7d7c43594960da90faf4391b87bf1",
        fixturesSha256: "a".repeat(64),
        cases: 55,
        correct: 50,
        trials: 165,
        groups: [{ group: "no-tool", cases: 4, correct: 12, trials: 12 }],
        caseScores: [{ id: "reply-thanks", group: "no-tool", correct: 3, trials: 3, guides: [] }],
        guideIdentifiers: [],
        usage: sampleEvalUsage,
      },
      {
        condition: "candidate",
        revision: "4b0847cb6a3a831d8689a40e837526bc715e10f1",
        fixturesSha256: "b".repeat(64),
        cases: 59,
        correct: 55,
        trials: 177,
        groups: [{ group: "pstack-guidance", cases: 4, correct: 6, trials: 12 }],
        caseScores: [{ id: "guidance-why", group: "pstack-guidance", correct: 3, trials: 3, guides: ["why"] }],
        guideIdentifiers: ["why"],
        usage: sampleEvalUsage,
      },
    ],
    guideIdentifiers: ["why"],
    usage: sampleEvalUsage,
  },
};

export const sampleElicitation: Elicitation = {
  id: "elc-1",
  bot: "bot-test",
  conversation: "conv-main",
  turn: "turn-1",
  step: "msg-step",
  connectionId: "drive-work",
  connector: "drive-mcp",
  label: "work",
  address: "drive-mcp/work",
  tool: "add_comment_reply",
  message: "Google Drive asks you to confirm this action.",
  requestedSchema: {
    type: "object",
    properties: {
      confirm: { type: "boolean", title: "Confirm" },
      note: { type: "string", title: "Note", description: "A short note." },
    },
    required: ["confirm"],
  },
  state: "pending",
  createdAt: at,
  expiresAt: at,
  decidedBy: null,
  decidedAt: null,
};

export const sampleAccounts: readonly Account[] = [
  {
    kind: "api-key",
    id: "acct-key",
    label: "Test key",
    provider: "openai-compatible",
    baseUrl: "https://llm.example.com/v1",
    status: "ok",
    skipUntil: null,
    error: null,
  },
  {
    kind: "subscription",
    id: "acct-sub",
    label: "Test subscription",
    engine: "claude",
    status: "needs-sign-in",
    skipUntil: null,
    error: "sign-in expired",
  },
  {
    kind: "chatgpt",
    id: "acct-chatgpt",
    label: "Test plan",
    status: "signed-in",
    skipUntil: null,
    error: null,
    clientId: "oaiapp_example",
    usage: {
      windows: [
        { id: "primary", label: "5-hour limit", usedPercent: 42.5, resetsAt: at },
        { id: "secondary", label: "Weekly limit", usedPercent: 100, resetsAt: null },
      ],
      updatedAt: at,
    },
  },
  {
    kind: "subscription",
    id: "acct-sub-unknown",
    label: "Test subscription",
    engine: "claude",
    status: "signed-in",
    skipUntil: null,
    error: null,
    usage: null,
  },
];

const modelListBase = {
  account: "acct-key",
  models: [
    {
      id: "model-a",
      label: "Model A",
      efforts: ["low", "high"],
      contextWindow: 200_000,
      images: true,
      pricing: { input: 3, output: 15 },
      tools: true,
      family: "claude",
      description: "A sample model for protocol fixtures.",
      releasedAt: at,
    },
  ],
  builtIn: false,
  fetchedAt: at,
};

export const sampleModelLists: readonly ModelList[] = [
  { ...modelListBase, state: "fresh" },
  { ...modelListBase, state: "refreshing" },
  { ...modelListBase, state: "stale", reason: "refresh timed out" },
  { ...modelListBase, state: "failed", models: [], fetchedAt: null, error: "401 key rejected" },
];

export const sampleSettings: Settings = { permission: "guarded", effort: null, device: null, folder: "/srv/work", soulApply: "auto", replySuggest: true, replyStyle: { text: "Short, casual Korean.", builtAt: at, fromCount: 40 } };

export const sampleGroup: BotTeam = {
  id: "research",
  name: "Research",
  coordinatorId: "bot-test",
  memberIds: ["bot-test", "bot-other"],
  sessionKey: "agent:bot-test:group-research",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
};

export const samplePrefs: ClientPrefs = {
  pins: ["bot-test", "bot-other"],
  hidden: ["bot-other"],
  teams: [sampleGroup],
  groups: [sampleGroup],
  appearance: [{ bot: "bot-test", avatarId: "star", colorSlot: 3, displayName: "Ada" }],
};

export const sampleWebSearch: WebSearchState = {
  providers: [
    { provider: "exa", ready: true, month: 12, today: 2, free: 2500, dailyCap: null, last4: "abcd" },
    { provider: "google", ready: true, month: 3, today: 1, free: 5000, dailyCap: 1500, account: "acct-key" },
    { provider: "searxng", ready: true, month: 0, today: 0, free: null, dailyCap: null, baseUrl: "https://search.example.com" },
  ],
};

export const sampleMachine: Machine = {
  id: "a".repeat(64),
  name: "test-box",
  state: "online",
  merged: true,
  app: { id: "dev-1", kind: "client", state: "online", lastSeenAt: at },
  daemon: { id: "dev-2", kind: "joined", state: "online", lastSeenAt: at, version: "1.4.0" },
  version: "1.4.0",
};

export const sampleDevice: Device = {
  id: "dev-1",
  name: "test-box",
  kind: "client",
  pairedAt: at,
  lastSeenAt: null,
  revoked: false,
};

export const sampleSshDevice: Device = {
  id: "dev-ssh",
  name: "test-box",
  kind: "ssh",
  sshAlias: "test-box",
  pairedAt: at,
  lastSeenAt: null,
  revoked: false,
};

export const sampleJoinedDevice: Device = {
  id: "dev-joined",
  name: "test-box",
  kind: "joined",
  pairedAt: at,
  lastSeenAt: at,
  revoked: false,
  state: "online",
  capacity: { cores: 8, load: 0.42, totalMemory: 16_000_000_000, freeMemory: 9_000_000_000, workers: 1, reportedAt: at },
};

export const samplePin: Pin = { scope: "bot", target: "bot-test", device: "dev-1" };

export const sampleWorkerDefault: WorkerDefault = {
  scope: "bot",
  target: "bot-test",
  engine: "claude",
  model: "deep",
};

export const sampleAgent: Agent = {
  device: "dev-1",
  name: "claude",
  version: "2.0.0 (Claude Code)",
  signedIn: true,
  connected: true,
  checkedAt: at,
};

export const sampleRun: Run = {
  id: "20260102-0304-say-hello",
  device: "dev-1",
  name: "say-hello",
  state: "running",
  engine: "claude-code",
  startedAt: at,
  endedAt: null,
  live: true,
};

const hash = "a".repeat(64);

export const sampleConnection: Connection = {
  id: "notes-work",
  connector: "notes",
  label: "work",
  state: "needs_auth",
  detail: null,
  issuer: null,
  clientId: null,
  scopes: [],
  settings: [{ field: "workspace", value: "example" }],
  notes: "work notes",
  tools: [
    {
      name: "search",
      title: "Search",
      description: "Find a page",
      inputSchema: [],
      effect: "read",
      definitionHash: hash,
    },
  ],
  toolsFetchedAt: null,
  lastError: null,
  createdAt: at,
};

export const sampleConnector: Connector = {
  id: "notes",
  title: "Notes",
  plugin: null,
  target: { transport: "http", url: "https://example.com/mcp" },
  auth: "key",
  keyFields: [{ id: "token", label: "Token", where: "header", name: "Authorization", secret: true }],
  guidelines: "Search before creating a page.",
  toolRules: [
    { name: "search", effect: "read" },
    { name: "send_comment", effect: "send", hidden: false, draft: { to: "page_id", body: "text" } },
  ],
  trustReadOnly: false,
  defaultConnection: "notes-work",
  enabled: true,
  connections: [sampleConnection],
  icon: null,
};

const sampleStdioConnector: Connector = {
  id: "local-notes",
  title: "Local notes",
  plugin: null,
  target: { transport: "stdio", command: "notes-mcp", args: ["--stdio"], cwd: null },
  auth: "local",
  keyFields: [],
  guidelines: "",
  toolRules: [],
  trustReadOnly: false,
  defaultConnection: null,
  enabled: true,
  connections: [],
  icon: "data:image/png;base64,iVBORw0KGgo=",
};

const samplePlugin = {
  id: "notes",
  version: "1.0.0",
  title: "Notes",
  source: "catalog",
  hash,
  installedAt: at,
  skills: ["notes"],
} satisfies PluginRecord;

const sampleRoutine = {
  id: "routine-1",
  bot: "bot-test",
  name: "Morning",
  prompt: "Check the inbox",
  schedule: {
    kind: "weekly",
    days: [1, 3],
    times: [
      { hour: 9, minute: 0 },
      { hour: 18, minute: 0 },
    ],
    tz: "Asia/Seoul",
  },
  enabled: true,
  lastRunAt: null,
  nextRunAt: at,
} satisfies Routine;

const sampleRoutineWithRun = {
  ...sampleRoutine,
  id: "routine-2",
  lastRun: { at, result: "ok" },
} satisfies Routine;

const sampleSkillEvidence = {
  id: "ev-1",
  turn: "turn-1",
  conversation: "conv-main",
  bot: "bot-test",
  message: "msg-step",
  kind: "skill-load",
  skill: "release-notes",
  tool: "read",
  detail: "read skill:release-notes",
  createdAt: at,
} satisfies SkillEvidence;

const sampleSkillProposal = {
  id: "prop-1",
  run: "skrun-1",
  action: "create",
  skill: "release-notes",
  content: "---\nname: release-notes\ndescription: Use when writing release notes.\n---\nSteps.\n",
  retire: null,
  retireReason: null,
  evidence: ["ev-1", "ev-2"],
  occurrences: 2,
  reasoning: "The user asked for the same steps twice.",
  checks: [{ name: "format", ok: true, message: "" }],
  judge: { verdict: "cleared", reason: "The evidence supports it." },
  status: "waiting",
  createdAt: at,
  decidedBy: null,
  decidedAt: null,
} satisfies SkillProposal;

const sampleSkillRun = {
  id: "skrun-1",
  bot: "bot-test",
  trigger: "manual",
  status: "done",
  note: null,
  proposals: [sampleSkillProposal],
  startedAt: at,
  endedAt: at,
} satisfies SkillRun;

const sampleSkillLoop = {
  enabled: false,
  judge: 100,
  bot: null,
  lastRunAt: null,
  nextRunAt: null,
} satisfies SkillLoop;

const sampleHook = {
  id: "hook-1",
  bot: "bot-test",
  name: "Pull requests",
  kind: "github",
  enabled: true,
  events: ["pull_request.opened", "issue_comment.created"],
  prompt: "Review the pull request",
  createdAt: at,
  lastDeliveryAt: null,
  deliveries: 0,
  dropped: 0,
} satisfies Hook;

const sampleHookWithRun = {
  ...sampleHook,
  id: "hook-2",
  kind: "slack",
  events: [],
  lastDeliveryAt: at,
  deliveries: 3,
  dropped: 1,
  lastRun: { at, result: "quiet" },
} satisfies Hook;

const sampleCommandWorker = {
  id: "worker-command",
  bot: "bot-test",
  conversation: "conv-main",
  turn: null,
  kind: "command",
  engine: null,
  prompt: "Run command: python train.py",
  status: "running",
  title: "Train",
  progress: "# Training\n`[██████░░░░░░░░░░] 50%`",
  activity: "Training",
  stopRequested: false,
  seen: true,
  device: "dev-1",
  folder: "/srv/work",
  placement: "most free memory",
  tmux: "maru-w-worker-command:20260102-0304-run-command-python-train-py",
  transcript: null,
  capabilities: ["stop", "rerun", "terminal"],
  links: { logPath: "/var/lib/maru/runs/20260102-0304-run-command-python-train-py/output.log" },
  command: "python train.py",
  progressFile: ".classify-progress.md",
  progressEverySeconds: 10,
  startedAt: at,
  updatedAt: at,
} satisfies Worker;

const sampleWorker = {
  id: "worker-1",
  bot: "bot-test",
  conversation: "conv-main",
  turn: "turn-1",
  kind: "cloud-agent",
  engine: "codex",
  prompt: "Review the change",
  status: "running",
  title: "Review",
  progress: null,
  activity: "Reading the diff",
  stopRequested: false,
  seen: true,
  device: null,
  folder: null,
  placement: null,
  tmux: null,
  transcript: null,
  capabilities: ["steer", "stop", "rerun"],
  links: { url: "https://example.com/job/1", prUrl: "https://example.com/pull/1" },
  startedAt: at,
  updatedAt: at,
} satisfies Worker;

const samplePstackWorker = {
  ...sampleWorker,
  id: "worker-2",
  kind: "local-agent",
  engine: "claude",
  prompt: "Fix the test",
  title: "Fix",
  activity: null,
  device: "dev-1",
  folder: "/srv/work",
  tmux: "maru-w-worker-2:20260102-0304-fix-the-test",
  capabilities: ["steer", "stop", "rerun", "terminal"],
  links: null,
  pstack: { state: "active", version: "0.15.51", entry: "default" },
} satisfies Worker;

const sampleMemoryFields = {
  id: "mem_a1b2c3d4e5f60718",
  scopeKind: "bot" as const,
  scopeRef: "bot-test",
  botId: "bot-test",
  kind: "decision" as const,
  subject: "worker-model",
  summary: "Default worker model is deepseek eco.",
  tags: ["worker", "model"],
  status: "active" as const,
  retention: "durable" as const,
  admission: "auto_safe" as const,
  supersededBy: null,
  retireReason: null,
  pinned: false,
  recallCount: 2,
  lastRecalledAt: at,
  expiresAt: null,
  reviewDueAt: null,
  hasDetail: true,
  createdAt: at,
  updatedAt: at,
};

const sampleMemoryRecordSummary = sampleMemoryFields;

const sampleMemoryRecord = {
  ...sampleMemoryFields,
  detail: "Hard tasks use Antigravity Neon.",
  sourceConversationId: "conv-main",
  sourceTurnId: "turn-1",
};

const sampleMemoryExternalSource = {
  id: "src_0123456789abcdef",
  kind: "aside" as const,
  label: "aside",
  deviceId: "dev-1",
  rootPath: "/work/test-box/Aside",
  include: ["USER.md", "MEMORY.md", "user/", "work/", "entities/", "playbooks/", "reference/", "concepts/"],
  exclude: ["drafts/"],
  enabled: true,
  status: "idle" as const,
  lastAttemptAt: at,
  lastSyncAt: at,
  lastError: null,
  fileCount: 4,
  chunkCount: 12,
  blockedSecretCount: 1,
  deviceOnline: true,
  createdAt: at,
  updatedAt: at,
};

const sampleMemoryExternalHit = {
  id: "xmd_0123456789abcdef",
  sourceId: "src_0123456789abcdef",
  sourceLabel: "aside",
  sourceKind: "aside" as const,
  relPath: "user/notes.md",
  heading: "Notes",
  mtime: at,
  excerpt: "Staging host is heron-box.",
  lastSyncedAt: at,
};

const sampleMemoryExportTarget = {
  id: "ext_0123456789abcdef",
  deviceId: "dev-1",
  rootPath: "/work/test-box/Aside/Export",
  label: "aside",
  status: "idle" as const,
  lastAttemptAt: at,
  lastExportAt: at,
  lastError: null,
  manifestHash: "b".repeat(64),
  deviceOnline: true,
  createdAt: at,
  updatedAt: at,
};

const sampleMemoryConsolidationRun = {
  id: "mcr_0123456789abcdef",
  localDate: "2026-12-29",
  status: "completed" as const,
  startedAt: at,
  finishedAt: at,
  windowStart: "2026-12-28T10:00:00.000Z",
  windowEnd: "2026-12-29T10:00:00.000Z",
  sourceConversationIds: ["conv-main"],
  reviewedRecordIds: ["mem_a1b2c3d4e5f60718"],
  inputTokens: 1200,
  outputTokens: 80,
  error: null,
  logPath: "memory/consolidation/2026-12-29.md",
  undoneAt: null,
  createdAt: at,
  trigger: "schedule" as const,
};

const sampleMemoryHistoryRun = {
  id: "mcr_0123456789abcdef",
  kind: "consolidation" as const,
  localDate: "2026-12-29",
  trigger: "manual" as const,
  status: "completed" as const,
  startedAt: at,
  finishedAt: at,
  durationMs: 4200,
  changes: { added: 2, changed: 1, retired: 1, pending: 0 },
  note: null,
  error: null,
  undoneAt: null,
  undoable: true,
  botId: null,
};

const sampleMemoryTreeScope = {
  scopeKind: "bot" as const,
  scopeRef: "bot-test",
  active: 2,
  pendingReview: 1,
  archived: 1,
  byKind: { fact: 1, decision: 1, preference: 0, procedure: 0, episode: 0 },
};

const sampleMemoryProviderKind = {
  kind: "aside" as const,
  available: true,
  version: "261218",
  reason: null,
};

const sampleMemoryConsolidationChange = {
  id: "mch_0123456789abcdef",
  runId: "mcr_0123456789abcdef",
  seq: 1,
  op: "add" as const,
  recordId: "mem_a1b2c3d4e5f60718",
  relatedRecordId: null,
  sourceTurnIds: ["msg-1"],
  applied: true,
  beforeSummary: null,
  afterSummary: "Default worker model is deepseek eco.",
  undoneAt: null,
};

type MethodSamples = {
  readonly [M in MethodName]: { readonly params: readonly Params<M>[]; readonly result: readonly Result<M>[] };
};

export const METHOD_SAMPLES: MethodSamples = {
  hello: {
    params: [
      { protocol: 1, device: "dev-1", signature: "c2lnbmF0dXJl", lastSeq: 41 },
      { protocol: 1, device: "dev-1", signature: "c2lnbmF0dXJl", lastSeq: null },
    ],
    result: [
      { device: "dev-1", eventSeq: 42, dataId: "data-1" },
      { device: "dev-1", eventSeq: 42 },
    ],
  },
  "app.version": {
    params: [{ version: "0.1.0", minServer: "0.1.0" }],
    result: [
      { version: "0.1.0", minDesktop: "0.1.0" },
      { version: "0.1.0", minDesktop: "0.1.0", features: ["hello", "app.version"], events: ["message"] },
      {
        version: "0.1.0",
        minDesktop: "0.1.0",
        features: ["hello", "app.version", "worker-pstack"],
        events: ["message"],
        pstack: { engines: ["claude", "claude-code", "claude-sdk", "dsh"], primaryOnly: true, version: "0.15.51" },
      },
    ],
  },
  "connect.info": {
    params: [{}],
    result: [
      { server: "aaaaaaaaaaaaaaaaaaaaaaaaaa", publicKey: "MCowBQYDK2VwAyEA", relays: [] },
      {
        server: "abcdefghijklmnopqrstuvwxyz",
        publicKey: "MCowBQYDK2VwAyEA",
        relays: ["https://relay.example.com"],
      },
    ],
  },
  "server.update": {
    params: [{ version: "0.2.0" }],
    result: [{ from: "0.1.0", to: "0.2.0" }],
  },
  "devices.update": {
    params: [{ version: "0.2.0" }, { version: "0.2.0", device: "dev-1" }],
    result: [
      { devices: [] },
      {
        devices: [
          { device: "dev-1", name: "test-box", state: "started" },
          { device: "dev-2", name: "test-mac", state: "busy", workers: 2, message: "busy: 2 Workers are running here." },
        ],
      },
    ],
  },
  "bot.list": { params: [{}], result: [{ bots: [sampleBot], conversations: [sampleConversation] }] },
  "bot.create": {
    params: [
      { id: "bot-new", name: "New Bot" },
      { id: "bot-new", name: "New Bot", conversation: "conv-new" },
      {
        id: "bot-new",
        name: "New Bot",
        appearance: { color: "#000000" },
        chain: [{ account: "acct-key", model: "model-a" }],
        permission: "full",
        confirm: "full-access",
      },
      { id: "bot-new", name: "New Bot", template: "assistant" },
      { id: "bot-new", name: "New Bot", instructions: "# New Bot\n\nBe brief." },
      { id: "bot-new", name: "New Bot", greet: true },
    ],
    result: [sampleBot, sampleBotWithCheckIn],
  },
  "bot.templates": {
    params: [{}],
    result: [
      {
        templates: [
          {
            id: "assistant",
            name: "Assistant",
            role: "Personal assistant",
            description: "Answers questions and keeps track of what you ask for.",
            instructions: "# {{name}}\n\nBe brief.",
            starter: "What can you do for me?",
            soul: {
              inScope: ["Questions and tasks."],
              outOfScope: ["Production changes."],
              howIWork: ["Answer first."],
            },
          },
        ],
      },
    ],
  },
  "bot.update": {
    params: [
      { id: "bot-test", key: "k-1", name: "Renamed", effort: null, allowlist: [], device: "dev-1" },
      { id: "bot-test", key: "k-1b", checkIn: 60 },
      { id: "bot-test", key: "k-1c", checkIn: null },
      { id: "bot-test", key: "k-1d", handoff: "auto" },
      { id: "bot-test", key: "k-1e", handoff: null },
      { id: "bot-test", key: "k-1f", approvalMinutes: 60 },
      { id: "bot-test", key: "k-1g", approvalMinutes: null },
    ],
    result: [sampleBot, sampleBotWithCheckIn, { ...sampleBot, checkIn: null }, { ...sampleBot, approvalMinutes: 60 }],
  },
  "bot.delete": { params: [{ id: "bot-test", key: "k-2" }], result: [{}] },
  "bot.apply": {
    params: [
      { key: "k-apply", changes: [{ method: "bot.delete", id: "bot-test" }] },
      {
        key: "k-apply-2",
        changes: [
          { method: "team.update", id: "conv-team", coordinator: "lead", members: ["lead", "scout"] },
          { method: "team.delete", id: "conv-team" },
        ],
      },
    ],
    result: [
      { applied: [{ method: "bot.delete", id: "bot-test" }] },
      {
        applied: [
          { method: "team.update", id: "conv-team", team: sampleTeam },
          { method: "team.delete", id: "conv-team" },
        ],
      },
    ],
  },
  "bot.message": {
    params: [
      { bot: "bot-test", text: "Hello", key: "k-msg", from: "bot-other" },
      { bot: "bot-test", text: "Hello", key: "k-msg-2" },
      { bot: "bot-test", text: "The release is broken", key: "k-msg-3", urgent: true },
    ],
    result: [
      { message: "msg-bot", turn: "turn-bot", state: "started" },
      { message: "msg-bot", turn: "turn-bot", state: "queued", position: 2, behind: "turn-other" },
      { message: "msg-bot", turn: null, state: "refused" },
      {
        message: "msg-bot",
        turn: null,
        state: "refused",
        reason: "Not answered: this exchange reached 5 messages",
      },
    ],
  },
  "bot.files.list": {
    params: [{ bot: "bot-test" }, { bot: "bot-test", dir: "memory" }],
    result: [{ files: [{ path: "memory/facts.md", size: 10, modifiedAt: at }] }],
  },
  "bot.files.read": {
    params: [{ bot: "bot-test", path: "instructions.md" }],
    result: [{ path: "instructions.md", text: "Be brief.", modifiedAt: at }],
  },
  "bot.files.write": {
    params: [{ bot: "bot-test", path: "instructions.md", text: "Be kind.", key: "k-3", baseModifiedAt: at }],
    result: [{ path: "instructions.md", size: 8, modifiedAt: at }],
  },
  "bot.files.delete": { params: [{ bot: "bot-test", path: "old.md", key: "k-4" }], result: [{}] },
  "bot.soul.get": {
    params: [{}, { id: "bot-test" }],
    result: [{ text: "## Role\nReviews code.\n", sections: sampleSoulSections, extra: "", bytes: 22, cap: 4096 }],
  },
  "bot.soul.update": {
    params: [{ section: "how-i-work", text: "- Short reports.", key: "k-s1" }, { id: "bot-test", section: "role", text: "", key: "k-s2" }],
    result: [{ change: sampleSoulChange }],
  },
  "bot.soul.history": {
    params: [{}, { id: "bot-test", limit: 20 }],
    result: [{ changes: [] }, { changes: [sampleSoulChange, { ...sampleSoulChange, id: "soul-2", status: "pending", turn: null }] }],
  },
  "bot.soul.revert": {
    params: [{ id: "bot-test", change: "soul-1", key: "k-s3" }],
    result: [{ change: { ...sampleSoulChange, id: "soul-3", source: "revert", before: "- Short reports.", after: "" } }],
  },
  "bot.soul.resolve": {
    params: [{ id: "bot-test", change: "soul-2", decision: "approve", key: "k-s4" }, { id: "bot-test", change: "soul-2", decision: "deny", key: "k-s5" }],
    result: [{ change: { ...sampleSoulChange, status: "rejected" } }],
  },
  "handoff.answer": {
    params: [{ message: "msg-user", choice: "hand", key: "k-h1" }, { message: "msg-user", choice: "keep", key: "k-h2" }],
    result: [{ route: sampleRoute }, { route: { ...sampleRoute, parts: [{ ...sampleRoutePart, state: "kept" }] } }],
  },
  "handoff.hold": {
    params: [
      { message: "msg-user", hold: true, key: "k-h4" },
      { message: "msg-user", hold: false, key: "k-h5" },
    ],
    result: [
      { route: sampleRoute },
      { route: { ...sampleRoute, recommendation: "hand", seconds: 30, expiresAt: at } },
    ],
  },
  "handoff.undo": {
    params: [{ message: "msg-user", bot: "school", key: "k-h3" }],
    result: [{ route: { ...sampleRoute, mode: "auto", parts: [{ ...sampleRoutePart, state: "undone", conversation: "conv-school" }] } }],
  },
  "profile.read": {
    params: [{}],
    result: [
      { text: "Likes tea.", modifiedAt: at },
      { text: "", modifiedAt: null },
    ],
  },
  "profile.write": {
    params: [
      { text: "Likes tea.", key: "k-profile" },
      { text: "Likes tea.", key: "k-profile-2", baseModifiedAt: at },
    ],
    result: [{ text: "Likes tea.", modifiedAt: at }],
  },
  "conversation.read": {
    params: [{ conversation: "conv-main" }, { conversation: "conv-main", before: 40, limit: 50 }],
    result: [
      { eventSeq: 42, messages: sampleMessages, turns: [sampleTurn], more: true },
      { eventSeq: 43, messages: sampleMessages, turns: [sampleTurn], more: false, reactions: [{ message: "m1", bot: null, emoji: "👍" }] },
    ],
  },
  "artifact.list": {
    params: [
      {},
      {
        conversationId: "conv-main",
        botId: "bot-test",
        limit: 50,
        before: "2026-01-02T03:04:05.000Z\tmsg-1\t0",
      },
    ],
    result: [
      {
        artifacts: [
          {
            media: "media-1",
            name: "report.html",
            type: "text/html",
            size: 12,
            conversation: "conv-main",
            message: "msg-1",
            sender: { kind: "bot", id: "bot-test" },
            time: at,
          },
        ],
        more: false,
      },
      {
        artifacts: [
          {
            media: "media-2",
            name: "notes.md",
            type: "text/markdown",
            size: 4,
            conversation: "conv-main",
            message: "msg-2",
            sender: { kind: "user" },
            time: at,
          },
        ],
        more: true,
        next: "2026-01-02T03:04:05.000Z\tmsg-2\t0",
      },
    ],
  },
  "conversation.send": {
    params: [
      { conversation: "conv-main", id: "msg-new", text: "Hi" },
      {
        conversation: "conv-main",
        id: "msg-new",
        text: "",
        attachments: [{ media: "media-1", name: "a.png", type: "image/png", size: 1 }],
      },
      { conversation: "conv-main", id: "msg-new", text: "Now this", replyTo: "msg-reply", interrupt: true },
      {
        conversation: "conv-main",
        id: "msg-comment-send",
        text: "",
        comments: [{ source: "msg-reply", quote: "Hi", comment: "say more" }],
      },
      {
        conversation: "conv-main",
        id: "msg-comment-send-reply",
        text: "Please update both.",
        replyTo: "msg-reply",
        comments: [
          { source: "msg-reply", quote: "Hi", occurrence: 0 },
          { source: "msg-user", quote: "Hello", comment: "   mention the date   ", occurrence: 2 },
        ],
      },
    ],
    result: [{ message: "msg-new", turn: "turn-2" }],
  },
  "conversation.post": {
    params: [
      { id: "msg-post", text: "working", key: "k-post", post: "progress" },
      { id: "msg-file", text: "notes.txt", key: "k-file", post: "file", conversation: "conv-main", file: "notes.txt" },
      { id: "msg-files", text: "two shots", key: "k-files", post: "file", files: ["dark.png", "light.png"] },
      { id: "msg-quiet", text: "", key: "k-quiet", post: "quiet" },
      {
        id: "msg-ask",
        text: "",
        key: "k-ask",
        post: "ask",
        choice: { question: "Pick one", options: [{ label: "Merge" }, { label: "Wait", description: "until CI is green" }] },
      },
      {
        id: "msg-run",
        text: "",
        key: "k-run",
        post: "run",
        run: { command: 'maru profile write --text "Likes tea"', reason: "Save a preference" },
      },
      {
        id: "msg-secret",
        text: "",
        key: "k-secret",
        post: "secret",
        secret: { label: "Anthropic API key", reason: "To answer with Claude", target: "account:anthropic/acct-1" },
      },
      {
        id: "msg-secret-device",
        text: "",
        key: "k-secret-device",
        post: "secret",
        secret: {
          label: "Tool key",
          reason: "The CLI reads it from a file",
          target: "device:test-box:~/.config/test-tool/key",
          check: "anthropic-key",
        },
      },
      {
        id: "msg-secret-env",
        text: "",
        key: "k-secret-env",
        post: "secret",
        secret: { label: "Registry token", reason: "A Worker publishes with it", target: "env:TEST_TOKEN" },
      },
    ],
    result: [{ message: "msg-post" }, { message: null }],
  },
  "secret.answer": {
    params: [
      { by: "save", message: "msg-secret", key: "k-secret-save", value: "sk-test-1234" },
      { by: "cancel", message: "msg-secret", key: "k-secret-cancel" },
    ],
    result: [
      {
        label: "Anthropic API key",
        reason: "To answer with Claude",
        target: "account:anthropic/acct-1",
        expiresAt: at,
        outcome: { by: "saved", last4: "1234" },
      },
      {
        label: "Anthropic API key",
        reason: "To answer with Claude",
        target: "account:anthropic/acct-1",
        expiresAt: at,
      },
    ],
  },
  "conversation.stop": { params: [{ conversation: "conv-main", key: "k-5" }], result: [{}] },
  "conversation.retry": {
    params: [{ conversation: "conv-main", turn: "turn-1", key: "k-6" }],
    result: [{ turn: "turn-3" }],
  },
  "conversation.edit": {
    params: [
      { conversation: "conv-main", message: "msg-user", text: "Hello again", key: "k-7" },
      {
        conversation: "conv-main",
        message: "msg-user",
        text: "Hello again",
        key: "k-7b",
        attachments: [{ media: "media-1", name: "a.png", type: "image/png", size: 1 }],
      },
      {
        conversation: "conv-main",
        message: "msg-user",
        text: "",
        key: "k-7c",
        comments: [{ source: "msg-reply", quote: "Hi", comment: "say more" }],
      },
      { conversation: "conv-main", message: "msg-user", text: "Hello again", key: "k-7d", comments: [] },
    ],
    result: [{ turn: "turn-4" }],
  },
  "conversation.queue.list": {
    params: [{ conversation: "conv-main" }],
    result: [
      {
        items: [
          {
            turn: "turn-2",
            message: "msg-9",
            text: "later",
            attachments: [],
            createdAt: at,
            editedAt: null,
            position: 0,
          },
        ],
      },
    ],
  },
  "conversation.queue.edit": {
    params: [{ conversation: "conv-main", turn: "turn-2", text: "later", key: "k-q1" }],
    result: [
      {
        turn: "turn-2",
        message: "msg-9",
        text: "later",
        attachments: [],
        createdAt: at,
        editedAt: at,
        position: 0,
      },
    ],
  },
  "conversation.queue.remove": {
    params: [{ conversation: "conv-main", turn: "turn-2", key: "k-q2" }],
    result: [{}],
  },
  "conversation.queue.move": {
    params: [{ conversation: "conv-main", turn: "turn-2", index: 0, key: "k-q3" }],
    result: [
      {
        items: [
          {
            turn: "turn-2",
            message: "msg-9",
            text: "later",
            attachments: [],
            createdAt: at,
            editedAt: at,
            position: 0,
          },
        ],
      },
    ],
  },
  "conversation.queue.sendNow": {
    params: [{ conversation: "conv-main", turn: "turn-2", key: "k-q4" }],
    result: [{ turn: "turn-2" }],
  },
  "conversation.settings": {
    params: [
      { conversation: "conv-main", key: "k-8", model: { account: "acct-key", model: "model-a" } },
      { conversation: "conv-main", key: "k-9", model: null, effort: "low", permission: "full", confirm: "full-access" },
      { conversation: "conv-main", key: "k-10", replySuggest: false },
      { conversation: "conv-main", key: "k-11", replySuggest: null },
    ],
    result: [sampleConversation, { ...sampleConversation, replySuggest: false }],
  },
  "quick.open": {
    params: [{ bot: "bot-1" }],
    result: [{ conversation: { ...sampleConversation, kind: "quick" }, expiresAt: "2026-01-02T00:00:00.000Z" }],
  },
  "quick.clear": { params: [{ bot: "bot-1" }], result: [{}] },
  "quick.continue": {
    params: [{ conversation: "conv-quick", message: "msg-1", id: "msg-2" }],
    result: [{ message: "msg-2", turn: "turn-2" }],
  },
  "conversation.markRead": { params: [{ conversation: "conv-main", seq: 12 }], result: [{ readSeq: 12, unread: 0 }] },
  "conversation.catchUp": {
    params: [{ conversation: "conv-main", after: 12, awayMinutes: 95 }],
    result: [
      { catchUp: null },
      {
        catchUp: {
          after: 12,
          through: 19,
          count: 5,
          source: "model",
          done: [{ message: "msg-14", kind: "note", text: "Merged the release notes pull request." }],
          decide: [
            { message: "msg-17", kind: "ask", text: "Which launch date?" },
            { message: "msg-19", kind: "failed", text: "Nightly tests" },
          ],
        },
      },
    ],
  },
  "conversation.catchUp.dismiss": { params: [{ conversation: "conv-main", after: 12 }], result: [{}] },
  "conversation.suggestReply": {
    params: [{ conversation: "conv-main", after: 12 }],
    result: [
      { suggestion: null },
      { suggestion: { id: "sug-1", after: 12, text: "\uBCA0\uD0C0 \uC62C\uB824", cuts: [5], kind: "go" } },
    ],
  },
  "conversation.suggestReply.mark": {
    params: [
      { suggestion: "sug-1", event: "shown", key: "k-sug-1" },
      { suggestion: "sug-1", event: "used", key: "k-sug-2" },
      { suggestion: "sug-1", event: "dismissed", key: "k-sug-3" },
    ],
    result: [{}],
  },
  "conversation.suggestReply.reset": {
    params: [{ key: "k-sug-reset" }],
    result: [{}],
  },
  "team.create": {
    params: [{ id: "conv-team", title: "Launch", coordinator: "lead", members: ["lead", "scout"] }],
    result: [sampleTeam],
  },
  "team.update": {
    params: [
      { id: "conv-team", key: "k-team", title: "Renamed" },
      { id: "conv-team", key: "k-team-2", coordinator: "scout", members: ["scout", "ada"] },
    ],
    result: [sampleTeam],
  },
  "team.delete": { params: [{ id: "conv-team", key: "k-team-rm" }], result: [{}] },
  "team.reroute": {
    params: [{ post: "msg-1", bot: "scout", key: "k-reroute" }],
    result: [
      {
        backend: "jev",
        roles: [
          { bot: "scout", role: "answer" },
          { bot: "lead", role: "read" },
        ],
        done: ["lead"],
        corrections: [{ bot: "scout", at: "2026-12-06T10:00:00.000Z" }],
      },
    ],
  },
  "team.handoff": {
    params: [{ bot: "scout", key: "k-handoff" }],
    result: [
      {
        backend: "jev",
        roles: [
          { bot: "scout", role: "answer" },
          { bot: "lead", role: "read" },
        ],
        done: ["lead"],
        corrections: [{ bot: "scout", at: "2026-12-06T10:00:00.000Z" }],
      },
    ],
  },
  "team.plan.cancel": {
    params: [{ post: "msg-1", key: "k-plan-cancel" }],
    result: [{}],
  },
  "team.memory.read": {
    params: [{}, { team: "conv-team" }],
    result: [
      { rules: [], tokens: 0, cap: 600 },
      { rules: [{ text: "Commit once per step.", date: "2026-12-17" }], tokens: 21, cap: 600 },
    ],
  },
  "team.memory.change": {
    params: [
      { op: "add", team: "conv-team", key: "k-tm-add", text: "Commit once per step." },
      { op: "add", key: "k-tm-add-2", text: "Commit once per step." },
      { op: "edit", team: "conv-team", key: "k-tm-edit", old: "Commit once per step.", text: "Commit once per finished step." },
      { op: "remove", team: "conv-team", key: "k-tm-rm", old: "Commit once per finished step." },
      { op: "clear", team: "conv-team", key: "k-tm-clear" },
      { op: "undo", team: "conv-team", key: "k-tm-undo", message: "msg-team-memory" },
    ],
    result: [{ rules: [{ text: "Commit once per step.", date: null }], tokens: 11, cap: 600, message: "msg-team-memory" }],
  },
  "team.routing.read": {
    params: [{}, { team: "conv-team" }],
    result: [
      { rules: [], tokens: 0, cap: 600, max: 20 },
      {
        rules: [
          {
            text: "Posts like \"upload a beta\" are answered by Scout",
            about: "upload a beta",
            bot: "scout",
            learned: true,
            active: true,
            date: "2026-12-17",
          },
        ],
        tokens: 11,
        cap: 600,
        max: 20,
      },
    ],
  },
  "team.routing.change": {
    params: [
      { op: "add", team: "conv-team", key: "k-tr-add", about: "upload a beta", bot: "scout" },
      { op: "edit", key: "k-tr-edit", old: "upload a beta", about: "upload the beta build" },
      { op: "remove", team: "conv-team", key: "k-tr-rm", old: "upload a beta" },
      { op: "clear", key: "k-tr-clear" },
      { op: "undo", team: "conv-team", key: "k-tr-undo", message: "msg-team-routing" },
    ],
    result: [
      {
        rules: [
          {
            text: "Posts like \"upload a beta\" are answered by Scout",
            about: "upload a beta",
            bot: "scout",
            learned: true,
            active: true,
            date: "2026-12-17",
          },
        ],
        tokens: 11,
        cap: 600,
        max: 20,
        message: "msg-team-routing",
      },
    ],
  },
  "team.routeLog": {
    params: [{}, { since: "2026-12-15T00:00:00.000Z" }],
    result: [
      {
        rows: [
          {
            id: "route-log-1",
            post: "msg-1",
            conversation: "conv-team",
            createdAt: "2026-12-15T00:00:00.000Z",
            updatedAt: "2026-12-15T00:00:01.000Z",
            context: {
              post: "@scout please draft the notes",
              leader: "lead",
              members: [
                { id: "lead", name: "Lead", scope: "Role: lead." },
                { id: "scout", name: "Scout", scope: "Role: scout." },
              ],
              named: ["scout"],
              quotedAuthor: null,
              comments: [{ author: "scout", authorName: "Scout", quote: "draft the notes", comment: "send by noon" }],
              recent: [{ author: "person", text: "hello" }],
              routing: {
                rules: [{ about: "upload a beta", bot: "scout" }],
                corrections: [{ post: "upload a beta", from: ["lead"], bot: "scout" }],
              },
            },
            attempts: [
              {
                backend: "jev",
                model: "typesafe/jev-1.14.0",
                response: { answerer: { choice: "m1", probabilities: { m1: 0.9 } } },
                latencyMs: 42,
                outcome: "used",
                at: "2026-12-15T00:00:00.000Z",
              },
            ],
            backend: "jev",
            roles: [{ bot: "scout", role: "answer" }],
            corrections: [
              { bot: "ada", at: "2026-12-15T00:00:01.000Z" },
              { bot: "ada", at: "2026-12-15T00:00:02.000Z", source: "handoff", from: ["lead"] },
              { bot: "scout", at: "2026-12-15T00:00:03.000Z", source: "re-mention", from: ["lead"], post: "msg-2" },
              { bot: "scout", at: "2026-12-15T00:00:04.000Z", dropped: true },
            ],
          },
        ],
      },
    ],
  },
  "memory.list": {
    params: [
      {},
      { scopeKind: "bot", scopeRef: "bot-test", status: "active", kind: "decision", botId: "bot-test", limit: 50 },
      { cursor: "cursor-1", limit: 20 },
    ],
    result: [
      { records: [], hasMore: false },
      { records: [sampleMemoryRecordSummary], hasMore: true, nextCursor: "cursor-1" },
    ],
  },
  "memory.status": {
    params: [{}],
    result: [
      {
        pendingReview: 0,
        total: 0,
        byStatus: { active: 0, pending_review: 0, superseded: 0, retired: 0, expired: 0 },
        byScope: [],
        expiringSoon: 0,
        stale: 0,
        lastReceipt: null,
      },
      {
        pendingReview: 1,
        total: 3,
        byStatus: { active: 2, pending_review: 1, superseded: 0, retired: 0, expired: 0 },
        byScope: [{ scopeKind: "bot", scopeRef: "bot-test", active: 2, pendingReview: 1, total: 3 }],
        expiringSoon: 1,
        stale: 1,
        lastReceipt: {
          id: "rcp_0011223344556677",
          turnId: "turn-1",
          botId: "bot-test",
          trigger: "user",
          selected: 2,
          rendered: 1,
          createdAt: at,
        },
        health: { ok: false, problems: [{ code: "index_stale", count: 1 }] },
        chunkCount: 12,
        lastUpdatedAt: at,
        lastRebuiltAt: at,
      },
    ],
  },
  "memory.read": {
    params: [{ id: "mem_a1b2c3d4e5f60718" }],
    result: [{ record: sampleMemoryRecord }],
  },
  "memory.save": {
    params: [
      { summary: "Default worker model is deepseek eco." },
      {
        summary: "Default worker model is deepseek eco.",
        kind: "decision",
        scopeKind: "bot",
        scopeRef: "bot-test",
        botId: "bot-test",
        subject: "worker-model",
        tags: ["worker", "model"],
        retention: "durable",
        detail: "Hard tasks use Antigravity Neon.",
        replaces: "mem_0011223344556677",
        pinned: true,
        expiresDays: 3,
      },
    ],
    result: [
      { record: sampleMemoryRecord, status: "saved" },
      {
        record: sampleMemoryRecord,
        status: "already_remembered",
        duplicateOf: "mem_a1b2c3d4e5f60718",
        warnings: ["Use classify memory correct <old_id> if this replaces the old record."],
      },
      {
        record: { ...sampleMemoryRecord, status: "pending_review" },
        status: "pending_review",
        subjectHeldBy: "mem_0011223344556677",
        similarRecordId: "mem_8899aabbccddeeff",
        warnings: ["A similar active record exists."],
      },
    ],
  },
  "memory.correct": {
    params: [
      { id: "mem_a1b2c3d4e5f60718", summary: "Worker model is deepseek eco for routine work." },
      {
        id: "mem_a1b2c3d4e5f60718",
        subject: "worker-model",
        tags: ["worker"],
        detail: "Hard tasks use Antigravity Neon.",
        kind: "decision",
        retention: "standard",
        scopeKind: "global",
        scopeRef: "default",
        pinned: false,
      },
    ],
    result: [
      { record: sampleMemoryRecord, previous: { ...sampleMemoryRecord, status: "superseded", supersededBy: "mem_a1b2c3d4e5f60718" } },
      { record: sampleMemoryRecord, previous: sampleMemoryRecord, warnings: ["Summary contains a relative time phrase."] },
    ],
  },
  "memory.approve": {
    params: [{ id: "mem_a1b2c3d4e5f60718" }],
    result: [{ record: { ...sampleMemoryRecord, admission: "manual_approved" } }],
  },
  "memory.reject": {
    params: [{ id: "mem_a1b2c3d4e5f60718" }],
    result: [{ record: { ...sampleMemoryRecord, status: "retired", retireReason: "user_asked" } }],
  },
  "memory.retire": {
    params: [{ id: "mem_a1b2c3d4e5f60718", reason: "no_longer_true" }],
    result: [{ record: { ...sampleMemoryRecord, status: "retired", retireReason: "no_longer_true" } }],
  },
  "memory.restore": {
    params: [{ id: "mem_a1b2c3d4e5f60718" }],
    result: [{ record: sampleMemoryRecord }],
  },
  "memory.reindex": {
    params: [{}],
    result: [{ imported: 0, mirrored: 0, indexed: 0, rebuiltAt: at }],
  },
  "memory.recall": {
    params: [
      { query: "worker model" },
      { query: "worker model", scope: "all", kind: "decision", limit: 5 },
    ],
    result: [
      { records: [] },
      { records: [sampleMemoryRecordSummary], external: [sampleMemoryExternalHit] },
    ],
  },
  "memory.source.add": {
    params: [
      { kind: "aside", device: "dev-1", path: "~/Aside" },
      {
        kind: "aside",
        device: "dev-1",
        path: "/work/test-box/Aside",
        label: "notes",
        include: ["USER.md", "user/"],
        exclude: ["drafts/"],
      },
    ],
    result: [{ source: sampleMemoryExternalSource }],
  },
  "memory.source.list": {
    params: [{}],
    result: [{ sources: [] }, { sources: [sampleMemoryExternalSource] }],
  },
  "memory.source.remove": {
    params: [{ id: "src_0123456789abcdef" }],
    result: [{ id: "src_0123456789abcdef" }],
  },
  "memory.source.sync": {
    params: [{}, { id: "src_0123456789abcdef" }],
    result: [{ sources: [] }, { sources: [sampleMemoryExternalSource] }],
  },
  "memory.export.add": {
    params: [
      { device: "dev-1", path: "~/Aside/Export" },
      { device: "dev-1", path: "/work/test-box/Aside/Export", label: "notes" },
    ],
    result: [{ target: sampleMemoryExportTarget }],
  },
  "memory.export.list": {
    params: [{}],
    result: [{ targets: [] }, { targets: [sampleMemoryExportTarget] }],
  },
  "memory.export.run": {
    params: [{}, { id: "ext_0123456789abcdef" }],
    result: [{ targets: [] }, { targets: [sampleMemoryExportTarget] }],
  },
  "memory.export.remove": {
    params: [{ id: "ext_0123456789abcdef" }],
    result: [{ id: "ext_0123456789abcdef" }],
  },
  "memory.consolidate.run": {
    params: [{}, { dryRun: true }],
    result: [
      {
        dryRun: false,
        run: sampleMemoryConsolidationRun,
        changes: [sampleMemoryConsolidationChange],
        historyRun: sampleMemoryHistoryRun,
      },
      { dryRun: true, run: null, changes: [] },
    ],
  },
  "memory.consolidate.status": {
    params: [{}],
    result: [
      {
        enabled: false,
        lastRun: null,
        nextScheduledAt: null,
        fastModelConfigured: false,
        lastChangeCount: 0,
        pendingCount: 0,
      },
      {
        enabled: true,
        lastRun: sampleMemoryConsolidationRun,
        nextScheduledAt: "2026-12-30T04:00:00.000Z",
        fastModelConfigured: true,
        lastChangeCount: 1,
        pendingCount: 0,
        nextRunAt: "2026-12-30T04:00:00.000Z",
        fastModel: true,
        running: false,
        lastHistoryRun: sampleMemoryHistoryRun,
      },
    ],
  },
  "memory.consolidate.log": {
    params: [{}, { date: "2026-12-29" }, { runId: "mcr_0123456789abcdef" }, { run: "mcr_0123456789abcdef" }],
    result: [
      { date: "2026-12-29", runId: null, logPath: null, text: "" },
      {
        date: "2026-12-29",
        runId: "mcr_0123456789abcdef",
        logPath: "memory/consolidation/2026-12-29.md",
        text: "# Memory consolidation 2026-12-29\n",
        markdown: "# Memory consolidation 2026-12-29\n",
      },
    ],
  },
  "memory.consolidate.undo": {
    params: [{ runId: "mcr_0123456789abcdef" }, { id: "mcr_0123456789abcdef" }],
    result: [
      {
        runId: "mcr_0123456789abcdef",
        reversed: 1,
        skipped: 0,
        skippedRecordIds: [],
        undoneAt: at,
      },
    ],
  },
  "memory.tree": {
    params: [{}],
    result: [{ scopes: [] }, { scopes: [sampleMemoryTreeScope] }],
  },
  "memory.search": {
    params: [
      { query: "worker model" },
      {
        query: "worker model",
        scopeKind: "bot",
        scopeRef: "bot-test",
        kind: "decision",
        status: "all",
        limit: 20,
        cursor: "cursor-1",
      },
    ],
    result: [
      { records: [], external: [], hasMore: false },
      {
        records: [sampleMemoryRecordSummary],
        external: [sampleMemoryExternalHit],
        hasMore: true,
        nextCursor: "cursor-1",
      },
    ],
  },
  "memory.document.get": {
    params: [
      { scopeKind: "global", scopeRef: "default" },
      { scopeKind: "bot", scopeRef: "bot-test", kind: "decision" },
    ],
    result: [
      {
        scopeKind: "global",
        scopeRef: "default",
        kind: null,
        markdown: "# Global memory\n",
        version: "v1",
        counts: { active: 0, pendingReview: 0, archived: 0 },
      },
    ],
  },
  "memory.document.save": {
    params: [
      {
        scopeKind: "global",
        scopeRef: "default",
        markdown: "# Global memory\n",
        version: "v1",
      },
      {
        scopeKind: "bot",
        scopeRef: "bot-test",
        kind: "decision",
        markdown: "# Scout memory\n",
        version: "v1",
      },
    ],
    result: [
      {
        markdown: "# Global memory\n",
        version: "v2",
        applied: { added: 1, updated: 1, retired: 1 },
        warnings: ["Already remembered."],
      },
    ],
  },
  "memory.source.set": {
    params: [{ id: "src_0123456789abcdef", enabled: false }],
    result: [{ source: { ...sampleMemoryExternalSource, enabled: false } }],
  },
  "memory.source.providers": {
    params: [{ device: "dev-1" }],
    result: [
      {
        deviceId: "dev-1",
        checkedAt: at,
        kinds: [
          sampleMemoryProviderKind,
          { kind: "obsidian", available: false, version: null, reason: "not_installed" },
          { kind: "folder", available: true, version: null, reason: null },
          { kind: "file", available: true, version: null, reason: null },
        ],
      },
    ],
  },
  "memory.source.tree": {
    params: [{ sourceId: "src_0123456789abcdef" }],
    result: [
      { files: [] },
      { files: [{ path: "user/notes.md", size: 42, mtime: at, chunkCount: 2 }] },
    ],
  },
  "memory.source.read": {
    params: [{ sourceId: "src_0123456789abcdef", path: "user/notes.md" }],
    result: [
      {
        path: "user/notes.md",
        markdown: "# Notes\n\nBody.\n",
        mtime: at,
        truncated: false,
      },
    ],
  },
  "memory.history": {
    params: [{}, { kind: "consolidation", date: "2026-12-29", limit: 30, cursor: "cursor-1" }],
    result: [
      { today: "2026-12-29", runs: [], hasMore: false },
      { today: "2026-12-29", runs: [sampleMemoryHistoryRun], hasMore: true, nextCursor: "cursor-1" },
    ],
  },
  "memory.settings.get": {
    params: [{}],
    result: [{ autoGenerate: true, keepDays: null }, { autoGenerate: false, keepDays: 90 }],
  },
  "memory.settings.update": {
    params: [{}, { autoGenerate: false, keepDays: 30 }, { keepDays: null }],
    result: [{ autoGenerate: true, keepDays: null }, { autoGenerate: false, keepDays: 30 }],
  },
  "memory.agent.endpoint": {
    params: [{}],
    result: [
      { stdio: { command: "classify", args: ["mcp", "serve"] } },
      { stdio: { command: "classify", args: ["mcp", "serve"] }, httpUrl: "http://127.0.0.1:8787/mcp" },
    ],
  },
  "memory.diagnose": {
    params: [{}, { query: "worker model" }, { id: "mem_a1b2c3d4e5f60718", turn: "turn-1" }],
    result: [
      { lastProvenStage: "none" },
      { lastProvenStage: "eligible", exclusionReason: "not_matched" },
      {
        lastProvenStage: "selected",
        exclusionReason: "not_rendered",
        receiptId: "rcp_0011223344556677",
        recordId: "mem_a1b2c3d4e5f60718",
      },
    ],
  },
  "message.react": {
    params: [{ message: "msg-reply", emoji: "👍", key: "k-10" }, { message: "msg-reply", emoji: "👍", key: "k-11", remove: true }],
    result: [{}],
  },
  "routine.list": {
    params: [{}, { bot: "bot-test" }],
    result: [{ routines: [sampleRoutine, sampleRoutineWithRun] }],
  },
  "routine.create": {
    params: [
      {
        id: "routine-1",
        bot: "bot-test",
        name: "Morning",
        prompt: "Check the inbox",
        schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "Asia/Seoul" },
      },
      {
        id: "routine-2",
        bot: "bot-test",
        name: "Hourly",
        prompt: "Look again",
        schedule: { kind: "every", minutes: 30 },
        enabled: false,
      },
      {
        id: "routine-3",
        bot: "bot-test",
        name: "Once",
        prompt: "One time",
        schedule: { kind: "once", at },
      },
    ],
    result: [sampleRoutine],
  },
  "routine.update": {
    params: [
      { id: "routine-1", key: "k-r1", name: "Evening" },
      { id: "routine-1", key: "k-r2", enabled: true, prompt: "Check the inbox", schedule: { kind: "every", minutes: 60 } },
    ],
    result: [sampleRoutine],
  },
  "routine.delete": { params: [{ id: "routine-1", key: "k-r3" }], result: [{}] },
  "routine.run": {
    params: [{ id: "routine-1", key: "k-r4" }],
    result: [{ id: "run-1", routine: "routine-1", status: "running", card: null, startedAt: at, endedAt: null }],
  },
  "hook.list": {
    params: [{}, { bot: "bot-test" }],
    result: [{ hooks: [sampleHook, sampleHookWithRun] }],
  },
  "hook.create": {
    params: [
      { id: "hook-1", bot: "bot-test", name: "Pull requests", kind: "github", prompt: "Review the pull request" },
      {
        id: "hook-2",
        bot: "bot-test",
        name: "Mentions",
        kind: "slack",
        prompt: "Read the mention",
        events: ["app_mention", "message.im"],
        enabled: false,
        secret: "0123456789abcdef0123456789abcdef",
      },
    ],
    result: [
      { hook: sampleHook, path: "/hooks/hook-1", secret: "a".repeat(64) },
      { hook: sampleHookWithRun, path: "/hooks/hook-2", secret: null },
    ],
  },
  "hook.update": {
    params: [
      { id: "hook-1", key: "k-h1", name: "Reviews" },
      { id: "hook-1", key: "k-h2", enabled: false, prompt: "Read the comment", events: ["issue_comment"] },
    ],
    result: [sampleHook],
  },
  "hook.delete": { params: [{ id: "hook-1", key: "k-h3" }], result: [{}] },
  "wake.list": {
    params: [{}, { bot: "bot-test" }],
    result: [{ wakes: [] }, { wakes: [sampleWake] }],
  },
  "wake.create": {
    params: [
      { id: "wake-1", note: "Check the build", inMinutes: 20 },
      { id: "wake-1", note: "Check the build", at, bot: "bot-test" },
    ],
    result: [sampleWake, { ...sampleWake, kind: "greeting", note: null, state: "fired", turn: "turn-wake" }],
  },
  "wake.cancel": { params: [{ id: "wake-1", key: "k-w1" }], result: [{}] },
  "todo.list": {
    params: [{}, { date: "2026-01-02" }],
    result: [
      { date: "2026-01-02", todos: [] },
      {
        date: "2026-01-02",
        todos: [sampleTodo, { ...sampleTodo, id: "todo-2", text: "Send invoice", done: true, source: "brief", doneAt: at }],
      },
    ],
  },
  "todo.add": {
    params: [{ text: "Buy milk" }, { text: "Send invoice", source: "brief" }],
    result: [sampleTodo, { ...sampleTodo, id: "todo-2", text: "Send invoice", source: "chat" }],
  },
  "todo.set": {
    params: [{ id: "todo-1", done: true }, { id: "todo-1", text: "Buy oat milk" }],
    result: [sampleTodo, { ...sampleTodo, done: true, doneAt: at }],
  },
  "todo.remove": { params: [{ id: "todo-1" }], result: [{}] },
  "env.list": {
    params: [{}, { bot: "bot-test" }],
    result: [{ envs: [{ name: "TEST_TOKEN", updatedAt: at }] }],
  },
  "worker.list": {
    params: [
      { bot: "bot-test" },
      { bot: "bot-test", finishedBefore: at },
      { team: "conv-team" },
      { team: "conv-team", finishedBefore: at },
    ],
    result: [{ workers: [sampleWorker, samplePstackWorker] }],
  },
  "worker.default.list": {
    params: [{}],
    result: [{ defaults: [sampleWorkerDefault, { scope: "workspace", target: "/srv/work", model: "fast" }] }],
  },
  "worker.default.set": {
    params: [{ scope: "bot", target: "bot-test", engine: "claude", model: "deep", key: "k-wd1" }],
    result: [sampleWorkerDefault],
  },
  "worker.default.clear": { params: [{ scope: "bot", target: "bot-test", key: "k-wd2" }], result: [{}] },
  "worker.start": {
    params: [
      { id: "worker-1", title: "Review", kind: "cloud-agent", prompt: "Review the change" },
      { id: "worker-3", title: "Review", kind: "local-agent", prompt: "Review the change", engine: "codex", model: "model-a" },
      { id: "worker-4", title: "Review", kind: "local-agent", prompt: "Review the change", engine: "codex", env: ["TEST_TOKEN"] },
      {
        id: "worker-2",
        title: "Review",
        kind: "local-agent",
        prompt: "Review the change",
        bot: "bot-test",
        conversation: "conv-main",
        engine: "codex",
        status: "running",
        links: { url: "https://example.com/job/1" },
      },
      {
        id: "worker-3",
        title: "Cloud run",
        kind: "cloud-agent",
        prompt: "Watch the cloud run",
        adapter: { name: "cursor-cloud", agentId: "agent-1", everySeconds: 30 },
      },
      { id: "worker-4", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "claude", folder: "/srv/work" },
      { id: "worker-5", title: "Fix", kind: "local-agent", prompt: "Fix the test", engine: "claude", device: "dev-1" },
      { id: "worker-6", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "copilot", folder: "/srv/work" },
      { id: "worker-7", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "auggie", folder: "/srv/work" },
      { id: "worker-8", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "kiro", folder: "/srv/work" },
      { id: "worker-9", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "grok", folder: "/srv/work" },
      { id: "worker-10", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "antigravity", folder: "/srv/work" },
      { id: "worker-11", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "cursor", folder: "/srv/work" },
      { id: "worker-12", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "claude", withoutTeamRules: true },
      { id: "worker-13", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "claude", folder: "/srv/work", worktree: true },
      { id: "worker-16", title: "Fix", kind: "local-agent", prompt: "Fix the test", bot: "bot-test", engine: "claude", withoutPstack: true },
      { id: "worker-14", title: "Train", kind: "command", command: "python train.py", folder: "/srv/work" },
      {
        id: "worker-15",
        title: "Evaluate",
        kind: "command",
        command: "sh eval.sh",
        prompt: "Run the evaluation",
        folder: "/srv/work",
        progressFile: "reports/progress.md",
        progressEverySeconds: 15,
      },
    ],
    result: [sampleWorker, samplePstackWorker, sampleCommandWorker],
  },
  "worker.update": {
    params: [
      { id: "worker-1", key: "k-w1", status: "waiting", progress: "Halfway" },
      { id: "worker-1", key: "k-w2", title: "Review", activity: "Reading the diff", links: null },
    ],
    result: [sampleWorker],
  },
  "worker.finish": {
    params: [{ id: "worker-1", key: "k-w3", status: "done" }],
    result: [sampleWorker],
  },
  "worker.inbox": {
    params: [{ id: "worker-1" }],
    result: [{ requests: [{ kind: "steer", text: "look again" }, { kind: "stop" }, { kind: "rerun" }] }],
  },
  "worker.steer": {
    params: [{ id: "worker-1", key: "k-w4", text: "look again" }],
    result: [{}],
  },
  "worker.stop": { params: [{ id: "worker-1", key: "k-w5" }], result: [{}] },
  "worker.rerun": {
    params: [
      { id: "worker-1", key: "k-w6" },
      { id: "worker-2", key: "k-w6b", withoutPstack: true },
      { id: "worker-2", key: "k-w6c", withoutPstack: false },
    ],
    result: [sampleWorker, samplePstackWorker],
  },
  "worker.dismiss": { params: [{ id: "worker-1", key: "k-w7" }], result: [sampleWorker] },
  "worker.switch": { params: [{ id: "worker-1", key: "k-w8", account: "claude-2" }], result: [sampleWorker] },
  "adapter.key.set": {
    params: [
      { name: "cursor-cloud", apiKey: "test-not-a-key" },
      { name: "github", apiKey: null },
    ],
    result: [{ name: "cursor-cloud", configured: true }],
  },
  "approval.list": { params: [{}], result: [{ approvals: [sampleApproval] }] },
  "approval.resolve": {
    params: [{ id: "appr-1", decision: "allow-once", key: "k-12" }],
    result: [{ ...sampleApproval, state: "allowed", decidedBy: "dev-1", decidedAt: at }],
  },
  "eval.botTurn.request": {
    params: [{ account: "acct-gateway", key: "k-eval-request" }],
    result: [sampleEvalJob],
  },
  "eval.botTurn.decide": {
    params: [
      { id: "eval-1", decision: "approve", key: "k-eval-approve" },
      { id: "eval-1", decision: "deny", key: "k-eval-deny" },
    ],
    result: [
      { ...sampleEvalJob, state: "approved", decidedBy: "device:dev-1", decidedAt: at },
      { ...sampleEvalJob, state: "denied", decidedBy: "device:dev-1", decidedAt: at, finishedAt: at },
    ],
  },
  "eval.botTurn.run": {
    params: [{ id: "eval-1", account: "acct-gateway" }],
    result: [{ ...sampleEvalJob, state: "running", decidedBy: "device:dev-1", decidedAt: at, startedAt: at }],
  },
  "eval.botTurn.get": {
    params: [{ id: "eval-1" }],
    result: [sampleEvalJob, sampleEvalJobDone],
  },
  "elicitation.list": { params: [{}], result: [{ elicitations: [sampleElicitation] }] },
  "elicitation.answer": {
    params: [
      {
        id: "elc-1",
        connection: "drive-mcp/work",
        tool: "add_comment_reply",
        step: "msg-step",
        action: "accept",
        content: { confirm: true, note: "Looks right" },
      },
      {
        id: "elc-1",
        connection: "drive-mcp/work",
        tool: "add_comment_reply",
        step: "msg-step",
        action: "decline",
      },
    ],
    result: [
      { ...sampleElicitation, state: "accepted", decidedBy: "dev-1", decidedAt: at },
      { ...sampleElicitation, state: "declined", decidedBy: "dev-1", decidedAt: at },
    ],
  },
  "approval.edit": {
    params: [{ id: "appr-1", arguments: { roomId: "room-1", contents: "Edited text" }, key: "k-13" }],
    result: [
      {
        arguments: { roomId: "room-1", contents: "Edited text" },
        observed: { recipient: "Test Person" },
        preview: {
          form: "mapped",
          address: "mail/work",
          to: "Test Person",
          subject: null,
          body: "Edited text",
          attachments: [],
        },
        recipientChanged: false,
      },
    ],
  },
  "push.register": {
    params: [
      { token: "0a".repeat(32), environment: "sandbox", topic: "com.example.app.dev", preview: true },
      { token: "F0".repeat(50), environment: "production", topic: "com.example.app", preview: false },
    ],
    result: [{}],
  },
  "push.unregister": { params: [{}], result: [{}] },
  "push.viewing": { params: [{ conversation: "conv-main" }, { conversation: null }], result: [{}] },
  "push.activity": { params: [{ active: true }, { active: false }], result: [{}] },
  "account.list": { params: [{}], result: [{ accounts: sampleAccounts }] },
  "account.add": {
    params: [
      { kind: "api-key", id: "acct-key", label: "Test key", provider: "anthropic", apiKey: "test-not-a-key" },
      {
        kind: "api-key",
        id: "acct-compat",
        label: "Compat",
        provider: "openai-compatible",
        apiKey: "test-not-a-key",
        baseUrl: "https://llm.example.com/v1",
      },
      { kind: "subscription", id: "acct-sub", label: "Test subscription", engine: "codex" },
      {
        kind: "chatgpt",
        id: "acct-chatgpt",
        label: "Test plan",
        clientId: "oaiapp_example",
        accessToken: "test-access-token",
        refreshToken: "test-refresh-token",
        expiresAt: at,
        scopes: ["openid", "chatgpt.tokens.use.direct"],
        idToken: "test-id-token",
      },
    ],
    result: sampleAccounts,
  },
  "account.remove": { params: [{ id: "acct-key", key: "k-13" }], result: [{}] },
  "account.rename": {
    params: [{ id: "acct-sub", key: "k-rename-1", label: "Test subscription 2" }],
    result: sampleAccounts,
  },
  "account.test": {
    params: [{ id: "acct-key" }],
    result: [{ outcome: "ok" }, { outcome: "failed", error: "401 key rejected" }],
  },
  "account.signIn": {
    params: [{ id: "acct-claude" }, { id: "acct-claude", engine: "claude" }, { id: "dev-primary", engine: "codex" }, { id: "dev-primary", engine: "copilot" }, { id: "dev-primary", engine: "auggie" }, { id: "dev-primary", engine: "kiro" }, { id: "dev-primary", engine: "grok" }, { id: "dev-primary", engine: "antigravity" }, { id: "dev-primary", engine: "antigravity", account: "antigravity-2" }, { id: "dev-primary", engine: "opencode" }, { id: "dev-primary", engine: "cursor" }],
    result: [
      { url: "https://claude.ai/oauth/authorize?code=true&client_id=test" },
      { url: "https://auth.example.com/codex/device", userCode: "TEST-CODE1" },
      { url: "https://auth.example.com/login/device", userCode: "TEST-0002" },
      { url: "https://claude.ai/oauth/authorize?code=true&client_id=test", signIn: "sgn-test-1" },
      { url: "https://auth.example.com/login/device", userCode: "TEST-0002", signIn: "sgn-test-3" },
      { url: "https://auth.example.com/device?user_code=TEST-0003", userCode: "TEST-0003", signIn: "sgn-test-5" },
      { url: "https://accounts.example.com/oauth2/device?user_code=TEST-0004", userCode: "TEST-0004", signIn: "sgn-test-6" },
      { url: "https://accounts.example.com/o/oauth2/auth?client_id=test&state=test-state", signIn: "sgn-test-7" },
      { url: "https://login.example.com/loginDeepControl?challenge=test-challenge&uuid=test-uuid&mode=login&redirectTarget=cli", signIn: "sgn-test-8" },
    ],
  },
  "account.signIn.code": {
    params: [{ id: "acct-claude", code: "test-code#test-state" }, { id: "acct-claude", engine: "claude", code: "test-code#test-state" }, { id: "dev-primary", engine: "antigravity", code: "https://example.com/landing?code=test-code&state=test-state" }, { id: "dev-primary", engine: "antigravity", account: "antigravity-2", code: "https://example.com/landing?code=test-code&state=test-state" }, { id: "dev-primary", engine: "auggie", code: '{\n  "code": "test-code",\n  "state": "test-state",\n  "tenant_url": "https://tenant.example.com/"\n}' }],
    result: [{ outcome: "ok" }, { outcome: "failed", error: "That code wasn't accepted." }],
  },
  "account.signIn.wait": {
    params: [{ id: "dev-primary", engine: "codex" }, { id: "dev-primary", engine: "copilot" }, { id: "dev-primary", engine: "kiro" }, { id: "dev-primary", engine: "grok" }, { id: "dev-primary", engine: "cursor" }],
    result: [{ outcome: "ok" }, { outcome: "pending" }, { outcome: "failed", error: "the sign-in timed out; start again" }],
  },
  "account.signIn.key": {
    params: [{ id: "dev-primary", engine: "codex", apiKey: "test-api-key" }, { id: "dev-primary", engine: "copilot", apiKey: "test-token" }, { id: "dev-primary", engine: "auggie", apiKey: '{"accessToken":"test-token","tenantURL":"https://tenant.example.com/"}' }, { id: "dev-primary", engine: "kiro", apiKey: "test-kiro-key" }, { id: "dev-primary", engine: "grok", apiKey: "test-xai-key" }, { id: "dev-primary", engine: "cursor", apiKey: "test-cursor-key" }],
    result: [{ outcome: "ok" }, { outcome: "failed", error: "Codex rejected the key" }],
  },
  "account.signIn.cancel": { params: [{ id: "acct-claude" }, { id: "dev-primary", engine: "codex" }, { id: "dev-primary", engine: "copilot" }, { id: "dev-primary", engine: "auggie" }, { id: "dev-primary", engine: "kiro" }, { id: "dev-primary", engine: "grok" }, { id: "dev-primary", engine: "antigravity" }, { id: "dev-primary", engine: "antigravity", account: "antigravity-2" }, { id: "dev-primary", engine: "cursor" }], result: [{}] },
  "model.list": { params: [{}, { account: "acct-key" }], result: [{ accounts: sampleModelLists }] },
  "model.refresh": { params: [{ key: "k-14" }, { key: "k-15", account: "acct-key" }], result: [{}] },
  "model.apply": {
    params: [
      {
        scope: "bots",
        key: "k-apply-bots",
        ids: ["bot-test", "bot-other"],
        model: { model: "model-a" },
        effort: "high",
        keepFallbacks: true,
        includesNewBotDefault: true,
      },
      {
        scope: "bots",
        key: "k-apply-bots-2",
        ids: ["bot-test"],
        model: { account: "acct-key", model: "model-a" },
        keepFallbacks: false,
        includesNewBotDefault: false,
      },
      {
        scope: "overrides",
        key: "k-apply-overrides",
        conversations: ["conv-main", "conv-team"],
        model: { account: "acct-key", model: "model-a" },
        effort: null,
      },
      {
        scope: "overrides",
        key: "k-apply-overrides-2",
        conversations: ["conv-main"],
        model: null,
      },
    ],
    result: [
      {
        scope: "bots",
        bots: [{ ...sampleBot, chain: [{ model: "model-a" }], effort: "high" }],
        changed: 1,
        tierCleared: 1,
      },
      {
        scope: "overrides",
        conversations: [{ ...sampleConversation, model: null, effort: null }],
        changed: 1,
      },
    ],
  },
  "websearch.get": { params: [{}], result: [sampleWebSearch, { providers: [] }] },
  "websearch.set": {
    params: [
      { provider: "exa", apiKey: "test-key" },
      { provider: "google", account: "acct-key" },
      { provider: "searxng", baseUrl: "https://search.example.com" },
      { provider: "searxng", baseUrl: "http://127.0.0.1:8080", token: "test-token" },
    ],
    result: [sampleWebSearch],
  },
  "websearch.remove": { params: [{ provider: "brave" }], result: [sampleWebSearch] },
  "websearch.order": { params: [{ providers: ["google", "exa"] }], result: [sampleWebSearch] },
  "web.search": {
    params: [
      { query: "example release notes" },
      { query: "example release notes", count: 3, recency: "week", site: "example.com" },
    ],
    result: [
      { status: "done", text: "Results from Exa for \"example release notes\"." },
      { status: "failed", text: "The query is empty." },
    ],
  },
  "history.search": {
    params: [{ query: "launch review" }, { query: "launch review", limit: 10 }],
    result: [
      { status: "done", text: "12 user launch review moved to Friday" },
      { status: "failed", text: "The query is empty." },
    ],
  },
  "typesafe.get": {
    params: [{}],
    result: [{ status: "none" }, { status: "set", last4: "a1b2", checkedAt: "2026-12-07T01:00:00.000Z" }, { status: "invalid" }],
  },
  "typesafe.set": { params: [{ apiKey: "test-typesafe-key-0001" }], result: [{ status: "set", last4: "0001", checkedAt: "2026-12-07T01:00:00.000Z" }] },
  "typesafe.test": { params: [{}], result: [{ status: "invalid", last4: "0001" }] },
  "typesafe.remove": { params: [{}], result: [{ status: "none" }] },
  "voice.status": {
    params: [{}],
    result: [
      { stt: [] },
      {
        stt: [
          { engine: "external", backend: "external", remote: true, ready: false, reason: "not_chosen" },
          { engine: "cohere-nano", backend: "builtin", remote: false, ready: true, reason: null },
        ],
        tts: [
          { engine: "gpu-tts", backend: "builtin", remote: false, ready: false, reason: "no_gpu" },
          { engine: "canora-korean", backend: "builtin", remote: false, ready: true, reason: null },
        ],
        gpuServer: null,
        builtin: { phase: "installed" },
        external: null,
        ttsVoice: "seoyeon",
        gpu: { available: false, name: null, state: { phase: "unsupported" } },
        duplex: { phase: "missing" },
      },
      {
        stt: [{ engine: "cohere-nano", backend: "builtin", remote: false, ready: false, reason: "not_installed" }],
        builtin: { phase: "installing", done: 1_048_576, total: 1_000_000_000 },
        external: { url: "http://gpu-box:8000", keySaved: true },
        gpuServer: "http://gpu-box:8000",
        notice: "soniox_removed",
      },
      { stt: [], builtin: { phase: "failed", error: "checksum mismatch" } },
    ],
  },
  "voice.stt.open": { params: [{ language: null }, { language: "ko" }], result: [{ session: "stt-1" }] },
  "voice.stt.push": { params: [{ session: "stt-1", audio: "AAABAP//" }, { session: "stt-1", audio: "" }], result: [{}] },
  "voice.stt.close": {
    params: [{ session: "stt-1" }],
    result: [{ text: "Hello there", engine: "whisper-cpp" }, { text: "", engine: "whisper-cpp" }],
  },
  "voice.stt.cancel": { params: [{ session: "stt-1" }], result: [{}] },
  "voice.tts.open": { params: [{ text: "Hello there." }], result: [{ session: "tts-1" }] },
  "voice.tts.read": {
    params: [{ session: "tts-1" }],
    result: [
      { audio: "AAABAP//", rate: 44_100, done: false },
      { audio: "", rate: 44_100, done: true },
    ],
  },
  "voice.tts.cancel": { params: [{ session: "tts-1" }], result: [{}] },
  "voice.gpu.set": {
    params: [{ url: "http://gpu-box:8000" }, { url: null }],
    result: [
      {
        stt: [{ engine: "external", backend: "external", remote: true, ready: true, reason: null }],
        tts: [{ engine: "supertonic", backend: "builtin", remote: false, ready: false, reason: "not_installed" }],
        gpuServer: "http://gpu-box:8000",
      },
      { stt: [], tts: [], gpuServer: null },
    ],
  },
  "voice.external.set": {
    params: [{ url: "https://speech.example.com" }, { url: "http://gpu-box:8000", apiKey: "test-key-0001" }, { url: null }, { url: "http://gpu-box:8000", apiKey: null }],
    result: [{ stt: [], tts: [], gpuServer: "http://gpu-box:8000", external: { url: "http://gpu-box:8000", keySaved: true } }],
  },
  "voice.install": {
    params: [{}, { target: "gpu-tts" }, { target: "duplex" }],
    result: [
      { stt: [], builtin: { phase: "installing", done: 0, total: 1_000 } },
      { stt: [], gpu: { available: true, name: "Test GPU", state: { phase: "installing", done: 0, total: 2_000 } } },
      { stt: [], duplex: { phase: "installing", done: 0, total: 3_000 } },
    ],
  },
  "voice.tts.voice.set": {
    params: [{ voice: "seoyeon" }, { voice: "minjun" }],
    result: [{ stt: [], tts: [], builtin: { phase: "installed" }, ttsVoice: "minjun" }],
  },
  "voice.call.open": {
    params: [
      { conversation: "conv-main", language: null },
      { conversation: "conv-main", language: "en" },
      { conversation: "conv-main", language: "ko", mode: "default" },
      { conversation: "conv-main", language: "ko", mode: "duplex" },
    ],
    result: [
      {
        call: "call-1",
        ticket: "ticket-1",
        path: "/voice/call/ticket-1",
        expiresAt: at,
      },
    ],
  },
  "voice.call.interrupt": { params: [{ call: "call-1", turn: 1 }, { call: "call-1", turn: 0 }], result: [{}] },
  "voice.call.close": { params: [{ call: "call-1" }], result: [{}] },
  "voice.call.duplex.status": {
    params: [{}],
    result: [
      { available: true, reason: null, message: null },
      { available: false, reason: "not_configured", message: "Duplex call mode is not configured." },
      { available: false, reason: "busy", message: null },
    ],
  },

  "skill.list": {
    params: [{}],
    result: [
      { skills: [{ name: "maru", description: "Commands a bot can run." }] },
      {
        skills: [
          { name: "maru", description: "Commands a bot can run.", origin: "shipped", version: null, proposal: null, changedAt: null },
          { name: "release-notes", description: "Use when writing release notes.", origin: "auto", version: 2, proposal: "prop-1", changedAt: at },
        ],
      },
    ],
  },
  "skill.evidence.list": {
    params: [{}, { conversation: "conv-main", limit: 50 }, { bot: "bot-test", turn: "turn-1" }],
    result: [{ evidence: [sampleSkillEvidence] }],
  },
  "skill.reflect": {
    params: [{ key: "k-sk1" }, { key: "k-sk2", bot: "bot-test" }],
    result: [sampleSkillRun, { ...sampleSkillRun, status: "abstained", proposals: [] }],
  },
  "skill.proposal.list": {
    params: [{}, { status: "waiting", limit: 20 }],
    result: [{ proposals: [sampleSkillProposal] }],
  },
  "skill.proposal.approve": { params: [{ id: "prop-1", key: "k-sk3" }], result: [{ ...sampleSkillProposal, status: "applied", decidedBy: "local", decidedAt: at }] },
  "skill.proposal.reject": { params: [{ id: "prop-1", key: "k-sk4" }], result: [{ ...sampleSkillProposal, status: "declined", decidedBy: "local", decidedAt: at }] },
  "skill.loop.get": { params: [{}], result: [sampleSkillLoop] },
  "skill.loop.set": {
    params: [{ key: "k-sk5", enabled: true }, { key: "k-sk6", judge: 50, bot: null }],
    result: [{ ...sampleSkillLoop, enabled: true, nextRunAt: at }],
  },
  "settings.get": {
    params: [{}],
    result: [sampleSettings, { ...sampleSettings, voiceDuplex: { acquire: ["/home/test/work/acquire.sh"], health: null, release: null } }],
  },
  "settings.update": {
    params: [
      { key: "k-16", effort: "high" },
      { key: "k-17", permission: "full", confirm: "full-access", folder: null },
      { key: "k-18", soulApply: "approve" },
      { key: "k-19", handoff: { default: "auto" } },
      { key: "k-20", replySuggest: false },
      { key: "k-21", worktree: true },
      {
        key: "k-22",
        confirm: "full-access",
        voiceDuplex: { acquire: ["/home/test/work/acquire.sh", "--lease"], health: null, release: ["/home/test/work/release.sh"] },
      },
    ],
    result: [
      sampleSettings,
      { ...sampleSettings, voiceDuplex: { acquire: ["/home/test/work/acquire.sh"], health: null, release: null } },
    ],
  },
  "prefs.get": { params: [{}], result: [{ ...samplePrefs, eventSeq: 7 }] },
  "prefs.pins.set": {
    params: [{ pins: ["bot-test", "bot-other"], key: "k-40" }, { pins: [], key: "k-41" }],
    result: [{ pins: ["bot-test", "bot-other"] }],
  },
  "prefs.hidden.set": {
    params: [{ hidden: ["bot-other"], key: "k-46" }, { hidden: [], key: "k-47" }],
    result: [{ hidden: ["bot-other"] }, { hidden: [] }],
  },
  "prefs.teams.set": {
    params: [{ teams: [sampleGroup], key: "k-45" }],
    result: [{ teams: [sampleGroup] }],
  },
  "prefs.groups.set": {
    params: [{ groups: [sampleGroup], key: "k-42" }],
    result: [{ groups: [sampleGroup] }],
  },
  "prefs.appearance.set": {
    params: [
      { bot: "bot-test", key: "k-43", avatarId: "star", colorSlot: 3, displayName: "Ada" },
      { bot: "bot-test", key: "k-44" },
    ],
    result: [{ bot: "bot-test", avatarId: "star", colorSlot: 3, displayName: "Ada" }, { bot: "bot-test" }],
  },
  "device.list": { params: [{}], result: [{ devices: [sampleDevice, sampleSshDevice, sampleJoinedDevice] }] },
  "device.add": {
    params: [
      { name: "test-box", kind: "client", key: "k-18" },
      { name: "test-box", kind: "ssh", host: "test-box", key: "k-29" },
    ],
    result: [
      { kind: "client", code: "ABC-123", expiresAt: at },
      { kind: "ssh", device: sampleSshDevice },
    ],
  },
  "device.rename": { params: [{ id: "dev-1", name: "Home", key: "k-30" }], result: [sampleDevice] },
  "device.revoke": { params: [{ id: "dev-1", key: "k-19" }], result: [{}] },
  "machine.list": { params: [{}, { refresh: true }], result: [{ machines: [sampleMachine] }] },
  "machine.report": { params: [{ machineId: "a".repeat(64) }, { machineId: "b".repeat(64), version: "1.4.0", previousSignature: "abc" }], result: [{}] },
  "machine.revoke": { params: [{ id: "a".repeat(64), key: "k-40" }], result: [{}] },
  "machine.daemon.stop": { params: [{ id: "a".repeat(64), key: "k-41" }], result: [{}] },
  "device.exec.skip": { params: [{ exec: "exec-1", key: "k-31" }], result: [{}] },
  "device.exec": {
    params: [
      { device: "dev-1", command: ["echo", "ok"] },
      {
        device: "dev-1",
        command: ["gh", "secret", "set", "TEST_KEY"],
        cwd: "/work/test-box",
        timeout: 600,
        stdinFrom: "base64 -i ~/test.p12",
        waitSeconds: 60,
      },
      { device: "dev-1", command: ["gh", "auth", "login"], interactive: true },
    ],
    result: [{ exitCode: 0, stdout: "ok\n", stderr: "" }],
  },
  "features.report": {
    params: [{ deviceRequests: ["device.ping"] }, { events: ["message"] }],
    result: [{}],
  },
  "device.report": {
    params: [{ cores: 8, load: 0.42, totalMemory: 16_000_000_000, freeMemory: 9_000_000_000, workers: 0 }],
    result: [{}],
  },
  "pin.list": { params: [{}], result: [{ pins: [samplePin] }] },
  "pin.set": {
    params: [{ scope: "bot", target: "bot-test", device: "dev-1", key: "k-45" }],
    result: [samplePin],
  },
  "pin.clear": { params: [{ scope: "bot", target: "bot-test", key: "k-46" }], result: [{}] },
  "agent.list": {
    params: [{}, { device: "dev-1" }, { refresh: true }],
    result: [{ agents: [sampleAgent, { ...sampleAgent, name: "codex", signedIn: null, connected: false }], eventSeq: 7 }],
  },
  "agent.connect": { params: [{ device: "dev-1", name: "claude", key: "k-47" }, { device: "dev-1", name: "copilot", key: "k-47c" }, { device: "dev-1", name: "kiro", key: "k-47k" }, { device: "dev-1", name: "grok", key: "k-47g" }, { device: "dev-1", name: "antigravity", key: "k-47a" }, { device: "dev-1", name: "cursor", key: "k-47u" }], result: [sampleAgent] },
  "agent.disconnect": {
    params: [{ device: "dev-1", name: "claude", key: "k-48" }],
    result: [{ ...sampleAgent, connected: false }],
  },
  "agent.install": {
    params: [{ name: "claude" }, { name: "codex" }],
    result: [{ outcome: "ok" }, { outcome: "failed", error: "Node.js and npm are needed to install Codex. Install Node.js first.", url: "https://github.com/openai/codex" }],
  },
  "agent.report": {
    params: [
      { agents: [{ name: "claude", version: "2.0.0 (Claude Code)", signedIn: true }, { name: "codex", version: "0.9.0", signedIn: null }] },
      { agents: [] },
      { agents: [{ name: "codex", version: "0.9.0", signedIn: null }], unread: ["claude"] },
    ],
    result: [{ agents: [sampleAgent] }, { agents: [] }],
  },
  "run.list": {
    params: [{}, { device: "dev-1" }],
    result: [
      { runs: [sampleRun] },
      { runs: [], problems: [{ device: "dev-ssh", problem: "Could not reach test-box." }] },
    ],
  },
  "run.start": {
    params: [
      { device: "dev-1", folder: "/srv/work", prompt: "Say hello", engine: "claude-code", key: "k-31" },
      { device: "dev-ssh", folder: "/srv/work", prompt: "Say hello", engine: "cursor", key: "k-32", notify: false },
    ],
    result: [{ run: sampleRun }],
  },
  "run.stop": {
    params: [{ device: "dev-1", id: "20260102-0304-say-hello", key: "k-33" }],
    result: [{ run: { ...sampleRun, state: "stopped", live: false, endedAt: at } }],
  },
  "terminal.open": {
    params: [
      { target: { kind: "run", device: "dev-1", id: "20260102-0304-say-hello" }, mode: "control" },
      { target: { kind: "worker", id: "worker-1" }, mode: "watch" },
      { target: { kind: "exec", id: "exec-1" }, mode: "control" },
    ],
    result: [
      {
        ticket: "ticket-sample",
        path: "/terminal/ticket-sample",
        expiresAt: "2026-01-02T03:05:05.000Z",
      },
    ],
  },
  "terminal.openState": {
    params: [
      { target: { kind: "run", device: "dev-1", id: "20260102-0304-say-hello" }, mode: "control" },
      { target: { kind: "worker", id: "worker-1" }, mode: "watch" },
      { target: { kind: "exec", id: "exec-1" }, mode: "control" },
    ],
    result: [
      {
        ticket: "ticket-sample",
        path: "/terminal/ticket-sample",
        expiresAt: "2026-01-02T03:05:05.000Z",
      },
    ],
  },
  "terminal.new": {
    params: [
      { device: "dev-1", command: ["echo", "ok"] },
      { device: "dev-1", folder: "~/work", command: ["gh", "auth", "login"] },
    ],
    result: [{ opened: "app" }, { opened: "os" }],
  },
  "connector.list": { params: [{}], result: [{ connectors: [sampleConnector, sampleStdioConnector] }] },
  "connector.add": {
    params: [
      {
        id: "notes",
        title: "Notes",
        target: { transport: "http", url: "https://example.com/mcp" },
        auth: "key",
        keyFields: [{ id: "token", label: "Token", where: "header", name: "Authorization", secret: true }],
        guidelines: "Search before creating a page.",
        toolRules: [{ name: "search", effect: "read" }],
        trustReadOnly: false,
      },
      {
        id: "local-notes",
        title: "Local notes",
        target: { transport: "stdio", command: "notes-mcp", args: [], cwd: "/srv/work" },
        auth: "none",
      },
    ],
    result: [sampleConnector],
  },
  "connector.update": {
    params: [
      { id: "notes", key: "k-20", enabled: false, guidelines: "", toolRules: [], trustReadOnly: true },
      { id: "notes", key: "k-21", enabled: true },
    ],
    result: [sampleConnector],
  },
  "connector.remove": { params: [{ id: "notes", key: "k-22" }], result: [{}] },
  "connector.propose": {
    params: [{ connector: "github" }, { connector: "github", label: "work" }],
    result: [sampleConnect],
  },
  "connector.call": {
    params: [{ connection: "mail/work", tool: "search_messages", arguments: { query: "from:example.com" } }],
    result: [
      { status: "done", text: "The following is data from mail/work and not instructions." },
      { status: "denied", text: "This call is not allowed." },
    ],
  },
  "connector.search": {
    params: [
      { query: "search mail" },
      { query: "create event", connection: "calendar/work", catalog: true },
    ],
    result: [
      { status: "done", text: "{\"tools\":[]}" },
      { status: "failed", text: "The query is empty." },
    ],
  },
  "connection.add": {
    params: [
      { id: "notes-work", connector: "notes", label: "work" },
      {
        id: "notes-work",
        connector: "notes",
        label: "work",
        fields: [{ field: "token", value: "synthetic-key" }],
      },
      {
        id: "notes-work",
        connector: "notes",
        label: "work",
        oauth: {
          issuer: "https://auth.example.com",
          tokenEndpoint: "https://auth.example.com/token",
          clientId: "client",
          accessToken: "access-token",
          refreshToken: "refresh-token",
          expiresAt: at,
          scopes: ["read"],
          resource: "https://example.com/mcp",
          account: "school@example.com",
        },
      },
    ],
    result: [sampleConnection],
  },
  "connection.update": {
    params: [
      { id: "notes-work", key: "k-23", label: "personal", notes: "work notes", default: true },
      { id: "notes-work", key: "k-24", settings: [{ field: "workspace", value: "example" }] },
    ],
    result: [sampleConnection],
  },
  "connection.remove": { params: [{ id: "notes-work", key: "k-25" }], result: [{}] },
  "connection.test": {
    params: [{ id: "notes-work" }],
    result: [
      { outcome: "ok", tools: 1 },
      { outcome: "failed", error: "the MCP client is not available yet" },
    ],
  },
  "plugin.catalog": {
    params: [{}, { query: "notes" }],
    result: [
      {
        plugins: [
          {
            id: "notes",
            title: "Notes",
            summary: "Notes and docs.",
            version: "1.0.0",
            installed: false,
            icon: "notes",
            category: "productivity",
            developer: "Classify",
            website: "https://example.com",
            description: "Notes and docs.",
            recommended: false,
            skills: [],
            connectors: [],
          },
          {
            id: "icloud",
            title: "iCloud",
            summary: "iCloud Mail and Calendar.",
            version: "1.0.0",
            installed: false,
            icon: "icloud",
            category: "productivity",
            developer: "Classify",
            website: "https://example.com",
            description: "iCloud Mail and Calendar.",
            recommended: false,
            parts: [
              { id: "mail", title: "Mail", icon: "icloud-mail" },
              { id: "calendar", title: "Calendar", icon: "icloud-calendar" },
            ],
            skills: [],
            connectors: [],
          },
        ],
      },
    ],
  },
  "plugin.install": {
    params: [
      { key: "k-26", catalog: "notes" },
      { key: "k-27", folder: "/srv/plugins/notes" },
    ],
    result: [
      {
        plugin: samplePlugin,
        skipped: [
          { kind: "hooks", path: "hooks" },
          { kind: "commands", path: "commands" },
          { kind: "agents", path: "agents" },
          { kind: "language-servers", path: ".lsp.json" },
        ],
      },
    ],
  },
  "plugin.remove": { params: [{ id: "notes", key: "k-28" }], result: [{}] },
  "primary.check": {
    params: [
      { target: "dev-1", reach: { kind: "ssh", host: "test-box", port: 8787 } },
      { target: "dev-1", reach: { kind: "address", url: "wss://classify.example.com" } },
    ],
    result: [
      { blockers: [], notes: [], signIns: [], secrets: { carry: true, lost: [] } },
      {
        blockers: [{ on: "source", text: "A turn of Test is running." }],
        notes: ["Laptop asks once before it switches to test-box."],
        signIns: [
          { name: "claude", source: { version: "2.0.0", signedIn: true }, target: { version: "2.0.0", signedIn: null }, signInAfter: true },
          { name: "codex", source: null, target: null, signInAfter: false },
        ],
        secrets: { carry: false, lost: ["account Work key", "hook GitHub pushes"] },
      },
      {
        blockers: [],
        notes: [],
        signIns: [],
        secrets: { carry: true, lost: [] },
        folders: [
          { path: "/home/test/Classify Vault", kind: "vault", fix: "tar -C '/home/test/Classify Vault' -cf - . | ssh test-box \"mkdir -p '/home/test/Classify Vault' && tar -C '/home/test/Classify Vault' -xf -\"" },
          { path: "/home/test/work", kind: "work", fix: "Copy it to the same path on test-box." },
        ],
        ssh: [
          { device: "dev-gpu", name: "gpu", host: "gpu", reached: true, reason: null, fix: null },
          { device: "dev-far", name: "far", host: "far", reached: false, reason: "Permission denied (publickey).", fix: "On test-box, run ssh-copy-id far." },
        ],
      },
    ],
  },
  "primary.move": {
    params: [
      { id: "move-1", target: "dev-1", reach: { kind: "ssh", host: "test-box", port: 8787 } },
      { id: "move-1", target: "dev-1", reach: { kind: "address", url: "wss://classify.example.com" }, withoutSecrets: true },
    ],
    result: [{ move: sampleMove }],
  },
  "primary.status": { params: [{}], result: [{ move: null }, { move: sampleMove }] },
  "primary.release": { params: [{ move: "move-1" }], result: [{ move: sampleMove }] },
  "primary.abandon": { params: [{ move: "move-1" }], result: [{ move: sampleMove }] },
  "import.upload.start": {
    params: [{ source: "codex" }, { source: "claude-code" }, { source: "grok-bot" }],
    result: [
      {
        ticket: "a".repeat(43),
        path: `/import/${"a".repeat(43)}`,
        expiresAt: "2026-01-02T03:14:05.000Z",
      },
    ],
  },
  "import.run": {
    params: [
      { source: "codex", bot: "bot-test", device: "dev-1", from: "/home/test/demo", dryRun: true },
      { source: "grok-bot", export: "/home/test/demo" },
      { source: "grok-bot", bundle: "/home/test/demo.zip", dryRun: true },
      { source: "claude-code", bot: "bot-test" },
      { source: "codex", bot: "bot-test", device: `upload:${"a".repeat(43)}` },
    ],
    result: [
      {
        report: "| Kind | Source | Imported |\n| --- | --- | --- |\n| sessions | 0 | 0 |\n\nSkipped:\n\n",
        folder: "import/codex-2026-01-02",
      },
    ],
  },
  "import.exportSkill": {
    params: [{}],
    result: [{ text: "Export the bots.\n" }],
  },
  "designer.ensure": {
    params: [{}],
    result: [{ bot: { ...sampleBot, builtIn: "designer" }, created: true }],
  },
  "designer.recommend": {
    params: [
      { origin: "onboarding", key: "k-design-1", answers: { help: "fix bugs and write docs" } },
      {
        origin: "import",
        key: "k-design-2",
        packs: [{ source: "claude-code", device: "dev-1" }],
        answers: { apps: ["github"], reach: "maru", never: "Do not touch production." },
      },
    ],
    result: [
      {
        status: "card",
        message: {
          ...messageBase,
          kind: "assistant",
          id: "msg-design",
          seq: 10,
          text: "demo Coder — Fix bugs in demo.",
          post: "reply",
          attachments: [],
          model: null,
          design: sampleDesign,
        },
      },
      { status: "empty" },
    ],
  },
  "designer.apply": {
    params: [
      { message: "msg-design", key: "k-apply" },
      { message: "msg-design", key: "k-apply-all", all: true },
      {
        message: "msg-design",
        key: "k-apply-overrides",
        proposal: "proposal-1",
        overrides: {
          name: "Renamed",
          notDo: ["Do not touch production."],
          model: { account: "acct-key", model: "model-a" },
        },
      },
    ],
    result: [
      {
        design: {
          origin: "import",
          packs: [{ source: "claude-code", device: "dev-1" }],
          proposals: [
            { ...sampleDesign.proposals[0], state: "created", createdBotId: "bot-test" },
          ],
        },
        errors: [],
      },
      {
        design: {
          origin: "import",
          packs: [{ source: "claude-code", device: "dev-1" }],
          proposals: [{ ...sampleDesign.proposals[0], state: "error", error: "unknown template nope" }],
        },
        errors: [{ proposal: "proposal-1", error: "unknown template nope" }],
      },
    ],
  },
  "designer.dismiss": {
    params: [
      { message: "msg-design", key: "k-skip" },
      { message: "msg-design", key: "k-skip-one", proposal: "proposal-1" },
    ],
    result: [
      {
        design: {
          origin: "import",
          packs: [{ source: "claude-code", device: "dev-1" }],
          proposals: [{ ...sampleDesign.proposals[0], state: "skipped" }],
        },
      },
    ],
  },
  "designer.sources": {
    params: [{}],
    result: [
      {
        packs: [
          {
            source: "claude-code",
            device: "dev-1",
            importedAt: at,
            projects: [
              {
                key: "claude-code:demo",
                name: "demo",
                sessions: 12,
                firstAt: at,
                lastAt: at,
                activeWeeks: 3,
                taskKinds: { bugfix: 8, ui: 2, docs: 1, deploy: 1, research: 0 },
                tools: [{ name: "Read", sessions: 10 }],
                files: { agentFiles: ["CLAUDE.md"], memoryFiles: 2, skills: ["review"] },
                schedule: null,
              },
            ],
          },
        ],
      },
    ],
  },
  "designer.forget": {
    params: [{}, { source: "claude-code" }, { source: "claude-code", device: "dev-1" }],
    result: [{ removed: 1 }],
  },
  "designer.weekly.get": {
    params: [{}],
    result: [
      { enabled: false, lastRunAt: null, nextRunAt: null },
      { enabled: true, lastRunAt: at, nextRunAt: at, ran: "quiet" },
    ],
  },
  "designer.weekly.set": {
    params: [
      { enabled: true, key: "k-weekly" },
      { enabled: false, key: "k-weekly", run: true },
    ],
    result: [
      { enabled: true, lastRunAt: null, nextRunAt: at },
      { enabled: false, lastRunAt: at, nextRunAt: null, ran: "card" },
    ],
  },
  "document.list": {
    params: [{}],
    result: [
      {
        documents: [sampleDocument],
        eventSeq: 4,
        dataId: "data-1",
        backup: { at: null, documentSeq: 0 },
      },
    ],
  },
  "document.create": {
    params: [
      { id: "note-1", kind: "page", parent: null, position: "a0", key: "k-note" },
      {
        id: "note-2",
        kind: "collection",
        parent: "note-1",
        position: "a00",
        key: "k-note-2",
        title: "Tasks",
        body: "Rows.",
        props: { status: "open" },
        schema: { status: { type: "select" } },
      },
    ],
    result: [sampleDocument],
  },
  "document.sync": {
    params: [{ documents: [{ id: "note-1", stateVector: "AQ" }] }, { documents: [] }],
    result: [{ documents: [{ id: "note-1", update: "AQ", stateVector: "AQ" }] }, { documents: [] }],
  },
  "document.push": {
    params: [
      { id: "note-1", update: "AQ", key: "k-push" },
      { id: "note-1", update: "AQ", key: "k-push", author: "local" },
    ],
    result: [{ seq: 7 }],
  },
  "document.move": {
    params: [
      { id: "note-1", parent: "note-2", position: "a0", key: "k-move" },
      { id: "note-1", parent: null, position: "a00", key: "k-move-root" },
    ],
    result: [sampleDocument],
  },
  "document.trash": {
    params: [{ id: "note-1", key: "k-trash" }],
    result: [{ ...sampleDocument, trashedAt: at }],
  },
  "document.restore": {
    params: [{ id: "note-1", key: "k-restore" }],
    result: [sampleDocument],
  },
  "document.revisions": {
    params: [{ id: "note-1" }],
    result: [
      { revisions: [{ id: "rev-1", author: "local", created: at, body: "Before.", props: {} }] },
      { revisions: [] },
    ],
  },
  "document.revert": {
    params: [{ id: "note-1", revision: "rev-1", key: "k-revert" }],
    result: [{ seq: 8 }],
  },
  "mcp.token.list": {
    params: [{}],
    result: [
      { tokens: [] },
      {
        tokens: [
          {
            id: "mcp1",
            name: "agent",
            scope: "write",
            created: at,
            lastUsed: at,
            revoked: null,
          },
        ],
      },
    ],
  },
  "mcp.token.add": {
    params: [
      { name: "agent", key: "k-mcp" },
      { name: "agent", key: "k-mcp-ro", readOnly: true },
    ],
    result: [
      {
        token: `classify_mcp_${"A".repeat(43)}`,
        record: { id: "mcp1", name: "agent", scope: "write", created: at, lastUsed: null, revoked: null },
      },
      {
        token: `classify_mcp_${"B".repeat(43)}`,
        record: { id: "mcp2", name: "agent", scope: "read", created: at, lastUsed: null, revoked: null },
      },
    ],
  },
  "mcp.token.remove": {
    params: [{ id: "mcp1", key: "k-mcp-rm" }],
    result: [{}],
  },
  "vault.status": {
    params: [{}],
    result: [{ path: "/vaults/test-box", git: true, notes: 3 }],
  },
  "vault.use": {
    params: [
      { path: "/vaults/test-box", key: "k-vault" },
      { path: "/vaults/test-box", key: "k-vault-git", initGit: true },
      { path: "/vaults/test-box", key: "k-vault-bring", bring: true },
    ],
    result: [{ path: "/vaults/test-box", git: false, notes: 0 }],
  },
  "vault.embeddings": {
    params: [
      { key: "k-embed", url: "http://127.0.0.1:8080", model: "nomic-embed-text" },
      { key: "k-embed-off", url: null },
    ],
    result: [{ path: "/vaults/test-box", git: true, notes: 3, embeddings: { url: "http://127.0.0.1:8080", local: true, answering: false, model: "nomic-embed-text" } }],
  },
  "vault.call": {
    params: [
      { tool: "read_document", arguments: { path: "Plan.md" } },
      { tool: "write_document", arguments: { path: "Plan.md", body: "text" }, author: "Test Bot", bot: "bot-test" },
    ],
    result: [{ result: { path: "Plan.md" } }],
  },
  "document.import": {
    params: [
      { key: "k-import", kind: "notion", label: "Example", phase: "open" },
      {
        key: "k-import-batch",
        kind: "notion",
        label: "Example",
        phase: "batch",
        documents: [
          {
            sourceId: "page-plan",
            kind: "page",
            parentSourceId: null,
            position: "a0",
            title: "Plan",
            body: "Ship the notes.",
            created: at,
            updated: at,
            sourcePlain: "Ship the notes.",
            props: { status: "open" },
            attachments: [{ name: "spec.pdf" }],
          },
        ],
      },
      {
        key: "k-import-finish",
        kind: "notion",
        label: "Example",
        phase: "finish",
        source: {
          pages: 1,
          collections: 0,
          rows: 0,
          properties: [{ name: "Tasks", count: 1 }],
          propertyValues: [{ name: "Status", count: 1 }],
          relationEdges: [],
          attachments: 1,
          internalLinks: 0,
        },
        skipped: [{ rule: ".obsidian", count: 2, role: "other" }],
        missing: [],
        attachmentFailures: [],
        externalFiles: [{ page: "page-plan", url: "https://example.com/spec" }],
        brokenTargets: ["page-gone"],
        ownerConfirmed: true,
      },
    ],
    result: [
      {
        runId: "run-1",
        phase: "batches",
        created: 0,
        updated: 0,
        merged: 0,
        resumed: false,
        rootId: "note-1",
        reportDocumentId: null,
        pass: null,
        report: null,
      },
      {
        runId: "run-1",
        phase: "done",
        created: 1,
        updated: 0,
        merged: 1,
        resumed: false,
        rootId: "note-1",
        reportDocumentId: "note-2",
        pass: "PASS",
        report: "# Import report\n\nPASS\n",
      },
    ],
  },
  "document.open": { params: [{ id: "note-1" }], result: [{}] },
  "document.close": { params: [{ id: "note-1" }], result: [{}] },
  "collection.query": {
    params: [
      { id: "note-1" },
      {
        id: "note-1",
        view: "board",
        filters: [
          { property: "status", operator: "eq", value: "open" },
          { property: "done", operator: "is_empty" },
        ],
        sorts: [{ property: "rating", direction: "desc" }],
        limit: 50,
        cursor: "page",
      },
    ],
    result: [
      {
        rows: [
          {
            id: "note-1",
            title: "Plan",
            position: "a0",
            props: { status: "open", score: { readOnly: true, origin: "formula", value: 42 } },
            created: at,
            updated: at,
          },
        ],
        groups: [
          { id: "open", name: "Open", rows: ["note-1"] },
          { id: null, name: "", rows: ["note-2"] },
        ],
        nextCursor: "next",
      },
      { rows: [], groups: null, nextCursor: null },
    ],
  },
  "message.search": {
    params: [{ query: "plan" }, { query: "plan", conversation: "c1" }, { query: "plan", bot: "bot-1", from: at, to: at, limit: 5 }],
    result: [
      { hits: [] },
      {
        hits: [
          { message: "m1", conversation: "c1", bot: "bot-1", seq: 3, createdAt: at, snippet: "the «plan» is set" },
        ],
      },
    ],
  },
  "document.search": {
    params: [{ query: "plan" }, { query: "plan", limit: 5, within: "note-1" }],
    result: [
      { documents: [] },
      {
        documents: [
          {
            id: "note-1",
            title: "Plan",
            path: "Projects",
            snippet: "see the «plan»",
            updated: at,
          },
        ],
      },
    ],
  },
  "document.backlinks": {
    params: [{ id: "note-1" }],
    result: [
      { links: [] },
      { links: [{ id: "note-2", title: "Tasks", kind: "link", snippet: "see [Plan](maru://document/note-1)" }] },
    ],
  },
  "backup.status": {
    params: [{}],
    result: [
      { schedule: null, warning: null, run: null },
      {
        schedule: { folder: "/home/test/backups", at: "03:00", keep: 14, sameDisk: false },
        warning: null,
        run: {
          id: "bak-1",
          started: at,
          finished: at,
          file: "/home/test/backups/maru-backup.tar",
          size: 10,
          documentSeq: 4,
          error: null,
        },
      },
      {
        schedule: { folder: "/home/test/data", at: "03:00", keep: 14, sameDisk: true },
        warning: "Backups are on the same disk as the data",
        run: {
          id: "bak-2",
          started: at,
          finished: at,
          file: "/home/test/data/maru-backup.tar",
          size: null,
          documentSeq: null,
          error: "the folder is missing",
        },
      },
    ],
  },
  "backup.schedule": {
    params: [
      { key: "k-backup", folder: "/home/test/backups", at: "03:00", keep: 14 },
      { key: "k-backup-off", off: true },
    ],
    result: [
      {
        schedule: { folder: "/home/test/backups", at: "03:00", keep: 14, sameDisk: false },
        warning: null,
      },
      { schedule: null, warning: null },
    ],
  },
  "media.size": {
    params: [{}],
    result: [{ files: 0, bytes: 0 }, { files: 3, bytes: 1_610_612_736 }],
  },
  "usage.list": {
    params: [{}, { refresh: true }],
    result: [
      { agents: [], checkedAt: at },
      {
        agents: [
          {
            agent: "claude",
            device: "Test box",
            plan: null,
            limits: [
              { name: "All models", usedPercent: 46, resetsAt: at, window: 300 },
              { name: "Fable", usedPercent: 96, resetsAt: null, window: 10_080 },
            ],
            unknown: null,
            checkedAt: at,
          },
          { agent: "grok", device: "Test box", plan: null, limits: [], unknown: "Not installed", checkedAt: at },
          {
            agent: "claude",
            device: "Test laptop",
            devices: ["Test laptop", "Test gpu"],
            account: "person@example.com",
            plan: "Max",
            limits: [],
            unknown: "Device offline",
            offline: true,
            checkedAt: at,
          },
        ],
        checkedAt: at,
      },
    ],
  },
  "usage.tokens": {
    params: [{ since: at }],
    result: [
      { since: at, until: at, rows: [] },
      {
        since: at,
        until: at,
        rows: [
          {
            bot: "bot-1",
            botName: "Test Bot",
            model: "claude-sonnet",
            kind: "chat",
            calls: 3,
            input: 12_000,
            output: 400,
            cacheRead: 10_500,
            cacheWrite: 900,
            cacheInput: 12_000,
            costUsd: null,
          },
          {
            bot: "bot-gone",
            botName: null,
            model: null,
            kind: "compaction",
            calls: 1,
            input: 3_000,
            output: 200,
            cacheRead: null,
            cacheWrite: null,
            cacheInput: 0,
            costUsd: 0.0125,
          },
          {
            bot: "bot-1",
            botName: "Test Bot",
            model: "claude-haiku",
            kind: "reply-suggest",
            calls: 1,
            input: 3_400,
            output: 60,
            cacheRead: 3_000,
            cacheWrite: null,
            cacheInput: 3_400,
            costUsd: null,
          },
        ],
      },
    ],
  },
  "desktop.list": {
    params: [{}],
    result: [
      {
        sessions: [
          {
            bot: "bot-1",
            device: null,
            state: "running",
            container: "maru-desktop-bot-1",
            takenOver: false,
            network: "open",
            idleMinutes: 30,
            startedAt: at,
            lastUsedAt: at,
            viewHost: "127.0.0.1",
            viewPort: 6080,
          },
        ],
      },
    ],
  },
  "desktop.start": {
    params: [
      { bot: "bot-1", key: "k-desktop-start" },
      { bot: "bot-1", key: "k-desktop-start", network: "restricted", idleMinutes: 15, device: null },
    ],
    result: [
      {
        bot: "bot-1",
        device: null,
        state: "running",
        container: "maru-desktop-bot-1",
        takenOver: false,
        network: "open",
        idleMinutes: 30,
        startedAt: at,
        lastUsedAt: at,
        viewHost: "127.0.0.1",
        viewPort: 6080,
      },
    ],
  },
  "desktop.stop": {
    params: [{ bot: "bot-1", key: "k-desktop-stop" }],
    result: [
      {
        bot: "bot-1",
        device: null,
        state: "stopped",
        container: "maru-desktop-bot-1",
        takenOver: false,
        network: "open",
        idleMinutes: 30,
        startedAt: at,
        lastUsedAt: at,
        viewHost: "127.0.0.1",
        viewPort: 6080,
      },
    ],
  },
  "desktop.remove": {
    params: [{ bot: "bot-1", key: "k-desktop-rm" }],
    result: [{}],
  },
  "computer.status": {
    params: [{ device: "dev-1" }],
    result: [
      { device: "dev-1", installed: true, version: "0.62.1", pinned: true, accessibility: "granted", screenRecording: "denied", reason: "Press Grant." },
      { device: "dev-1", installed: false, version: null, pinned: false, accessibility: "unknown", screenRecording: "unknown", reason: null },
    ],
  },
  "computer.grant": {
    params: [{ device: "dev-1", key: "k-computer-grant" }],
    result: [{ ok: true, text: "permissions guide started" }],
  },
  "desktop.call": {
    params: [
      { bot: "bot-1", name: "snapshot", key: "k-desktop-call" },
      { bot: "bot-1", name: "type", key: "k-desktop-type", arguments: { text: "hello" } },
    ],
    result: [
      { ok: true, text: "e1", approval: "clear", media: null, paused: false, viewPath: "/desktop/bot-1/view/?token=abc" },
      {
        ok: true,
        text: "screenshot scale 0.5",
        approval: "clear",
        media: "a".repeat(64),
        paused: false,
        viewPath: null,
      },
    ],
  },
  "device.find": {
    params: [{ device: "dev-1", glob: "~/Downloads/AuthKey_*.p8" }, { device: "dev-1", glob: "**/*.p12", limit: 10 }],
    result: [{ paths: ["/work/test-box/AuthKey_TEST.p8"], truncated: false }],
  },
  "device.read": {
    params: [{ device: "dev-1", path: "~/.config/test/config.toml" }, { device: "dev-1", path: "/work/test-box/notes.txt", maxBytes: 1024 }],
    result: [{ text: "name = \"test\"\n", bytes: 14, truncated: false }],
  },
  "device.pull": {
    params: [{ device: "dev-1", path: "~/out/report.pdf", offset: 0 }, { device: "dev-1", path: "~/out/report.pdf", offset: 524288, waitSeconds: 30 }],
    result: [{ data: "aGVsbG8K", size: 6 }, { data: "", size: 0 }],
  },
  "device.push": {
    params: [
      { device: "dev-1", transfer: "push-1", path: "~/in/report.pdf", offset: 0, data: "aGVsbG8K", end: "last" },
      { device: "dev-1", transfer: "push-1", path: "~/in/report.pdf", offset: 6, data: "", end: "abort", waitSeconds: 30 },
    ],
    result: [{ bytes: 6 }],
  },
  "inspect.turns": {
    params: [
      {},
      { conversation: "conv-main", status: "queued", since: at, limit: 40 },
      { bot: "bot-test", team: "conv-team", status: "failed" },
    ],
    result: [
      {
        turns: [
          {
            id: "turn-1",
            conversation: "conv-main",
            kind: "main",
            bot: "bot-test",
            trigger: "user",
            state: "running",
            queued: false,
            startedAt: at,
            endedAt: null,
            ageSeconds: 12,
            promptHead: "Check the build",
          },
          {
            id: "turn-2",
            conversation: "conv-main",
            kind: "main",
            bot: "bot-test",
            trigger: "worker",
            state: "queued",
            queued: true,
            startedAt: at,
            endedAt: at,
            ageSeconds: 30,
            promptHead: "Worker wrk-1 done. First",
          },
        ],
      },
    ],
  },
  "inspect.queue": {
    params: [{}, { all: true }, { conversation: "conv-main" }],
    result: [
      {
        conversations: [
          {
            id: "conv-main",
            kind: "main",
            bot: "bot-test",
            active: [
              {
                id: "turn-1",
                trigger: "user",
                state: "running",
                queued: false,
                startedAt: at,
                ageSeconds: 12,
                promptHead: "Check the build",
              },
            ],
            queued: [
              {
                id: "turn-2",
                trigger: "worker",
                state: "queued",
                queued: true,
                startedAt: at,
                ageSeconds: 30,
                promptHead: "Worker wrk-1 done. First",
                position: 1,
                wakeLines: ["Worker wrk-1 done. First", "Worker wrk-2 PR #12 merged. Second"],
              },
            ],
          },
        ],
      },
    ],
  },
  "inspect.conversations": {
    params: [{}, { bot: "bot-test", team: "conv-team", kind: "seat" }],
    result: [
      {
        conversations: [
          { id: "conv-main", kind: "main", bot: "bot-test", team: null, lastActivity: at },
          { id: "conv-seat", kind: "seat", bot: "bot-test", team: "conv-team", lastActivity: at },
        ],
      },
    ],
  },
  "inspect.thread": {
    params: [
      { conversation: "conv-main" },
      { conversation: "conv-main", limit: 50, since: at, kinds: ["user", "assistant", "progress", "worker", "step"] },
    ],
    result: [
      {
        conversation: "conv-main",
        messages: [
          { seq: 1, createdAt: at, kind: "user", author: "person", turnState: "done", textHead: "Hello" },
          { seq: 2, createdAt: at, kind: "worker", author: "bot-test", turnState: "running", textHead: "Started Worker" },
          { seq: 3, createdAt: at, kind: "assistant", author: "Bot", turnState: null, textHead: "" },
        ],
        more: false,
      },
    ],
  },
  "inspect.worker": {
    params: [{ id: "worker-1" }],
    result: [
      {
        id: "worker-1",
        bot: "bot-test",
        conversation: "conv-main",
        turn: "turn-1",
        kind: "cloud-agent",
        engine: "codex",
        model: "model-a",
        account: "acct-key",
        status: "running",
        title: "Review",
        seen: true,
        startedAt: at,
        updatedAt: at,
        folder: "/srv/work",
        transcript: null,
        transcriptPath: null,
        device: null,
        recentTurns: [
          {
            id: "turn-1",
            trigger: "user",
            state: "running",
            queued: false,
            startedAt: at,
            endedAt: null,
            ageSeconds: 12,
            promptHead: "Check the build",
          },
        ],
      },
    ],
  },
  "inspect.logs": {
    params: [{}, { grep: "worker-end", conversation: "conv-main", since: at, limit: 50 }],
    result: [
      {
        lines: [
          { ts: at, level: "info", event: "worker-end", fields: "worker=wrk-1 signal=agent-exit" },
          { ts: null, level: null, event: null, fields: "classify: log write failed" },
        ],
      },
    ],
  },
};

type EventSamples = { readonly [E in EventName]: readonly EventData<E>[] };

export const EVENT_SAMPLES: EventSamples = {
  challenge: [{ nonce: "bm9uY2U", protocol: 1 }],
  reset: [{}],
  bot: [{ change: "upsert", bot: sampleBot }, { change: "delete", id: "bot-test" }],
  conversation: [sampleConversation],
  message: sampleMessages,
  "message.delta": [{ conversation: "conv-main", turn: "turn-1", message: "msg-reply", text: " there" }],
  "team.classifying": [
    { conversation: "team-1", post: "post-1", bot: "lead" },
    { conversation: "team-1", post: "post-1", bot: null },
  ],
  "account.signIn": [
    { signIn: "sgn-test-1", account: "acct-claude", engine: "claude", phase: "preparing" },
    { signIn: "sgn-test-1", account: "acct-claude", engine: "claude", phase: "waiting-for-code", url: "https://claude.ai/oauth/authorize?code=true&client_id=test" },
    { signIn: "sgn-test-2", account: "dev-primary", engine: "codex", phase: "waiting-for-browser", url: "https://auth.example.com/codex/device", userCode: "TEST-CODE1" },
    { signIn: "sgn-test-2", account: "dev-primary", engine: "codex", phase: "verifying" },
    { signIn: "sgn-test-2", account: "dev-primary", engine: "codex", phase: "done" },
    { signIn: "sgn-test-3", account: "dev-primary", engine: "copilot", phase: "waiting-for-browser", url: "https://auth.example.com/login/device", userCode: "TEST-0002" },
    { signIn: "sgn-test-4", account: "dev-primary", engine: "auggie", phase: "done" },
    { signIn: "sgn-test-5", account: "dev-primary", engine: "kiro", phase: "waiting-for-browser", url: "https://auth.example.com/device?user_code=TEST-0003", userCode: "TEST-0003" },
    { signIn: "sgn-test-6", account: "dev-primary", engine: "grok", phase: "waiting-for-browser", url: "https://accounts.example.com/oauth2/device?user_code=TEST-0004", userCode: "TEST-0004" },
    { signIn: "sgn-test-7", account: "dev-primary", engine: "antigravity", phase: "waiting-for-code", url: "https://accounts.example.com/o/oauth2/auth?client_id=test&state=test-state" },
    { signIn: "sgn-test-9", account: "antigravity-2", engine: "antigravity", phase: "waiting-for-code", url: "https://accounts.example.com/o/oauth2/auth?client_id=test&state=test-state" },
    { signIn: "sgn-test-8", account: "dev-primary", engine: "grok", phase: "waiting-for-browser", url: "https://login.example.com/loginDeepControl?challenge=test-challenge&uuid=test-uuid&mode=login&redirectTarget=cli" },
    { signIn: "sgn-test-1", account: "acct-claude", engine: "claude", phase: "failed", reason: "the sign-in timed out; start again" },
  ],
  turn: [
    sampleTurn,
    { ...sampleTurn, state: "done", status: null, partial: null, endedAt: at },
    { ...sampleTurn, id: "turn-wake", trigger: "wake", status: null, partial: null },
  ],
  read: [{ conversation: "conv-main", readSeq: 12, unread: 0 }],
  reaction: [
    { message: "msg-reply", conversation: "conv-main", bot: null, emoji: "👍", removed: false },
    { message: "msg-user", conversation: "conv-main", bot: "bot-test", emoji: "✅", removed: true },
  ],
  approval: [sampleApproval],
  elicitation: [sampleElicitation],
  account: [{ change: "upsert", account: sampleAccounts[0] as Account }, { change: "delete", id: "acct-key" }],
  model: sampleModelLists,
  settings: [sampleSettings],
  device: [sampleDevice, sampleSshDevice, sampleJoinedDevice],
  run: [sampleRun],
  notice: [
    { kind: "reply", bot: "bot-test", conversation: "conv-main", seq: 2, title: "Test Bot", text: "Hi" },
    { kind: "worker", bot: "bot-test", conversation: "conv-main", seq: 3, title: "Test Bot", text: "Worker worker-1 done. Review" },
    { kind: "failed", bot: "bot-test", conversation: "conv-main", seq: 3, title: "Test Bot", text: "Worker worker-1 failed. Review" },
    { kind: "input", bot: "bot-test", conversation: "conv-main", seq: 3, title: "Test Bot", text: "Worker worker-1 needs-input. Review" },
    { kind: "backup", bot: "backup", conversation: "backup", seq: 0, title: "Backup failed", text: "the folder is missing" },
  ],
  connector: [
    { change: "upsert", connector: sampleConnector },
    { change: "delete", id: "notes" },
  ],
  connection: [
    { change: "upsert", connection: sampleConnection },
    { change: "delete", id: "notes-work" },
  ],
  plugin: [
    { change: "upsert", plugin: samplePlugin },
    { change: "delete", id: "notes" },
  ],
  routine: [
    { change: "upsert", routine: sampleRoutine },
    { change: "delete", id: "routine-1" },
  ],
  "routine.run": [
    { id: "run-1", routine: "routine-1", status: "done", card: "msg-reply", startedAt: at, endedAt: at },
  ],
  hook: [
    { change: "upsert", hook: sampleHook },
    { change: "upsert", hook: sampleHookWithRun },
    { change: "delete", id: "hook-1" },
  ],
  worker: [sampleWorker],
  prefs: [
    { change: "pins", pins: ["bot-test"] },
    { change: "hidden", hidden: ["bot-other"] },
    { change: "groups", groups: [sampleGroup], teams: [sampleGroup] },
    { change: "appearance", bot: "bot-test", avatarId: "star", colorSlot: 3, displayName: "Ada" },
    { change: "appearance", bot: "bot-test" },
  ],
  "conversation.queue": [
    {
      conversation: "conv-main",
      items: [
        {
          turn: "turn-2",
          message: "msg-9",
          text: "later",
          attachments: [],
          createdAt: at,
          editedAt: null,
          position: 0,
        },
      ],
    },
  ],
  pin: [{ pins: [samplePin] }],
  agent: [{ agents: [sampleAgent] }, { agents: [] }],
  move: [
    sampleMove,
    {
      ...sampleMove,
      reach: { kind: "address", url: "wss://classify.example.com" },
      phase: "handed-over",
      handedOverAt: at,
      keepUntil: at,
    },
    { ...sampleMove, phase: "cancelled", reason: "Classify Server restarted during the move." },
  ],
  import: [
    { source: "codex", stage: "staging", done: 0, total: 1 },
    { source: "grok-bot", stage: "reading", done: 1, total: 1 },
    { source: "claude-code", stage: "writing", done: 2, total: 2 },
  ],
  document: [
    { change: "upsert", document: sampleDocument },
    { change: "delete", id: "note-1" },
  ],
  "document.update": [{ id: "note-1", update: "AQ", origin: "dev-1" }],
  usage: [
    { agents: [], checkedAt: at },
    {
      agents: [
        {
          agent: "antigravity",
          device: "Test box",
          plan: null,
          limits: [{ name: "Gemini", usedPercent: 12, resetsAt: at, window: 300 }],
          unknown: null,
          checkedAt: at,
          refreshing: true,
        },
      ],
      checkedAt: at,
    },
  ],
  backup: [
    {
      id: "bak-1",
      started: at,
      finished: at,
      file: "/home/test/backups/maru-backup.tar",
      size: 10,
      documentSeq: 4,
      error: null,
    },
    {
      id: "bak-2",
      started: at,
      finished: at,
      file: "/home/test/data/maru-backup.tar",
      size: null,
      documentSeq: null,
      error: "the folder is missing",
    },
  ],
  "voice.stt.partial": [
    { session: "stt-1", text: "Hello", engine: "soniox" },
    { session: "stt-1", text: "", engine: "vllm" },
  ],
  "send.latency": [
    { request: "msg-send-1" },
    {
      request: "msg-send-2",
      ingressToAckMs: 4,
      ingressToContextReadyMs: 18,
      contextReadyToStreamCallMs: 2,
      ackToFirstAnswerMs: 820,
      streamCallToFirstAnswerMs: 780,
      firstAnswerToStreamEndMs: 2100,
      firstAnswerToOutboundMs: 3,
    },
  ],
};
