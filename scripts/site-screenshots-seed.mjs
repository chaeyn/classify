import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MINUTE = 60_000;

export const PERSON = "Alex Kim";

export const BOTS = [
  { id: "chief", name: "Chief of Staff", role: "Coordinator", avatar: "avatar-04", orchestrator: true },
  { id: "research", name: "Research", role: "Market research", avatar: "avatar-02" },
  { id: "dev", name: "Dev", role: "Code and reviews", avatar: "avatar-07" },
  { id: "ops", name: "Operations", role: "Runs on Classify Server", avatar: "avatar-09" },
  { id: "design", name: "Design", role: "Product design", avatar: "avatar-11" },
];

export const TEAM = {
  id: "launch-week",
  name: "Launch week",
  coordinator: "chief",
  members: ["research", "design"],
};

export const DEVICES = {
  primary: { id: "home-primary", name: "Home server" },
  gpu: { id: "dev-gpu", name: "GPU box", sshAlias: "gpu-box" },
  laptop: { id: "dev-laptop", name: "Laptop" },
  mac: { id: "dev-mac", name: "Mac" },
};

const MAIL = "alex@example.com";
const PERSONAL = "alex.personal@example.com";

const MODELS = {
  claude: [
    ["claude-opus-5-5", "Claude Opus 5.5"],
    ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
    ["claude-haiku-5-5", "Claude Haiku 5.5"],
  ],
  chatgpt: [
    ["gpt-5.5", "GPT-5.5"],
    ["gpt-5.5-mini", "GPT-5.5 mini"],
  ],
};

const CONNECTED = {
  gmail: [
    ["work", MAIL],
    ["personal", PERSONAL],
  ],
  "google-drive": [["work", MAIL]],
  notion: [
    ["work", MAIL],
    ["personal", PERSONAL],
  ],
  slack: [["work", MAIL]],
};

function catalogEntries() {
  const { plugins } = JSON.parse(readFileSync(path.join(root, "catalog", "catalog.json"), "utf8"));
  return plugins.map((plugin) => ({
    plugin: {
      ...plugin,
      installed: plugin.id in CONNECTED,
      skills: [],
      connectors: [{ id: plugin.id, title: plugin.title, auth: "oauth", keyFields: [] }],
    },
    connectors: [],
  }));
}

export async function seed(server, vault, now = Date.now()) {
  const ago = (minutes) => new Date(now - minutes * MINUTE).toISOString();
  const ahead = (minutes) => new Date(now + minutes * MINUTE).toISOString();
  let rows = 0;
  const say = (conversation, kind, text, minutes, extra = {}) => {
    rows += 1;
    const id = `row-${rows}`;
    server.addRow({
      kind,
      id,
      conversation,
      turn: null,
      text,
      attachments: [],
      ...(kind === "assistant" ? { post: "reply", model: null } : {}),
      ...extra,
    });
    server.updateRow(id, { createdAt: ago(minutes) });
    if (!conversation.startsWith(`${TEAM.id}-`))
      server.updateConversation(conversation, { lastAt: ago(minutes), unread: 0 });
    return id;
  };

  server.setSettings({ personName: PERSON });
  server.setPrimaryDevice(DEVICES.primary.name, DEVICES.primary.id);
  server.addSshDevice(DEVICES.gpu.name, DEVICES.gpu.sshAlias, DEVICES.gpu.id);
  for (const key of ["laptop", "mac"])
    server.setDevice({
      id: DEVICES[key].id,
      name: DEVICES[key].name,
      kind: "joined",
      pairedAt: ago(60 * 24 * 12),
      lastSeenAt: ago(1),
      revoked: false,
      state: "online",
    });

  for (const bot of BOTS) {
    server.createBot(bot.id, bot.name);
    server.setAppearance({ bot: bot.id, avatarId: bot.avatar });
  }

  say("chief-main", "user", "Send Dana the Q3 report with the summary attached.", 6);
  say(
    "chief-main",
    "assistant",
    "I drafted the email to Dana with both files attached. It needs your approval before it goes out.",
    5,
  );
  server.requestDraft({
    id: "approval-gmail",
    bot: "chief",
    summary: "Send the Q3 report to Dana",
    createdAt: ago(5),
    expiresAt: ahead(20),
    preview: {
      form: "mapped",
      address: "gmail/work",
      to: "dana.lee@example.com",
      subject: "Q3 report and summary",
      body: "Hi Dana,\n\nHere is the Q3 report with a one-page summary. Revenue is up 12% on the quarter, and the three open risks are listed on page 2.\n\nBest,\nAlex",
      attachments: ["q3-report.pdf", "q3-summary.md"],
    },
  });

  say("research-main", "user", "Draft a two-page brief on the mid-size logistics software market.", 40);
  say(
    "research-main",
    "assistant",
    "The brief is in your notes under Research: **Logistics market brief**. The market grows about 9% a year, and buyers rank integrations above price.",
    12,
  );

  say("dev-main", "user", "Review the export feature branch and fix anything small.", 32);
  say(
    "dev-main",
    "assistant",
    "Opened a pull request with 2 fixes and 4 review comments: https://github.com/example/app/pull/128",
    3,
  );

  say(
    "ops-main",
    "assistant",
    "**Overnight**\n\n- Two disk alerts on the build runners, both cleared by 03:10.\n- One open incident: search latency, owner on call.\n- The nightly backup finished at 03:12.\n\nNothing needs you before the 10:00 sync.",
    150,
    { routine: "srv-digest", routineName: "Morning digest" },
  );
  say("ops-main", "user", "Check the archive checksum for last night's backup too.", 44);
  say("ops-main", "assistant", "The checksum matches the one recorded at 03:12, and the archive restores cleanly on the GPU box.", 42);

  say("design-main", "user", "Refresh the pricing page mock for the launch.", 70);
  say(
    "design-main",
    "assistant",
    "The new pricing page mock has three tiers and a monthly or yearly switch. Contrast passes in both themes.",
    30,
  );

  const worker = (id, title, device, minutes, progress, placement, prompt) =>
    server.setWorker({
      id,
      bot: "dev",
      conversation: "dev-main",
      turn: null,
      kind: "local-agent",
      engine: "claude",
      prompt,
      status: "running",
      title,
      progress,
      activity: null,
      stopRequested: false,
      seen: true,
      device,
      folder: null,
      placement,
      tmux: null,
      transcript: null,
      capabilities: ["steer", "stop", "rerun"],
      links: null,
      startedAt: ago(minutes),
      updatedAt: ago(0),
    });
  worker(
    "worker-tests",
    "Fix the flaky checkout test",
    DEVICES.gpu.id,
    14,
    "Re-running the suite 20 times · 17 of 20 passed",
    "pinned for this job: the test suite needs the GPU box",
    "Find why checkout.spec.ts fails one run in ten and fix it.",
  );
  worker(
    "worker-package",
    "Build the Linux package",
    DEVICES.primary.id,
    9,
    "Packaging the AppImage · step 3 of 5",
    "the main device",
    "Build the Linux AppImage from the release branch and run the smoke test.",
  );
  worker(
    "worker-screens",
    "Check the onboarding screens on macOS",
    DEVICES.mac.id,
    5,
    "Capturing screen 4 of 9",
    "pinned for this job: needs a macOS desktop",
    "Open the onboarding flow on macOS and capture every screen.",
  );

  const windows = (short, week) => ({
    windows: [
      { id: "primary", label: "5-hour limit", usedPercent: short, resetsAt: ahead(3 * 60) },
      { id: "secondary", label: "Weekly limit", usedPercent: week, resetsAt: ahead(5 * 24 * 60) },
    ],
    updatedAt: ago(1),
  });
  const common = { skipUntil: null, error: null };
  const accounts = [
    { kind: "chatgpt", id: "chatgpt-work", label: MAIL, status: "signed-in", clientId: "app_synthetic_work", usage: windows(42, 18), identity: MAIL, ...common },
    { kind: "chatgpt", id: "chatgpt-team", label: "team@example.com", status: "signed-in", clientId: "app_synthetic_team", usage: windows(71, 33), identity: "team@example.com", ...common },
    { kind: "subscription", id: "claude-max", label: "Claude Max", status: "signed-in", engine: "claude", usage: windows(36, 52), identity: MAIL, ...common },
    { kind: "subscription", id: "claude-pro", label: "Claude Pro", status: "signed-in", engine: "claude", usage: windows(8, 12), identity: PERSONAL, ...common },
    { kind: "api-key", id: "anthropic-api", label: "Anthropic API", status: "ok", provider: "anthropic", baseUrl: null, ...common },
  ];
  for (const account of accounts) {
    server.setAccount(account);
    const family = account.kind === "chatgpt" ? MODELS.chatgpt : MODELS.claude;
    server.setModelList({
      state: "fresh",
      account: account.id,
      builtIn: false,
      fetchedAt: ago(30),
      models: family.map(([id, label], index) => ({
        id,
        label,
        efforts: ["low", "medium", "high"],
        contextWindow: 400_000,
        images: true,
        status: "current",
        ...(index === 0 ? { isNew: true } : {}),
      })),
    });
  }
  for (const device of [DEVICES.primary.id, DEVICES.mac.id]) {
    server.setAgent(device, "claude", true, "2.1.0", true, MAIL);
    server.setAgent(device, "codex", true, "0.166.0", true, MAIL);
  }

  server.setCatalog(catalogEntries());
  for (const [id, connections] of Object.entries(CONNECTED)) {
    const { plugin } = catalogEntries().find((entry) => entry.plugin.id === id);
    server.setConnector({
      id,
      title: plugin.title,
      plugin: id,
      target: { transport: "http", url: `https://mcp.example.com/${id}` },
      auth: "oauth",
      keyFields: [],
      guidelines: "",
      toolRules: [],
      trustReadOnly: true,
      defaultConnection: `${id}-${connections[0][0]}`,
      enabled: true,
      connections: connections.map(([label, account]) => ({
        id: `${id}-${label}`,
        connector: id,
        label,
        state: "connected",
        detail: null,
        issuer: "https://auth.example.com",
        clientId: "maru-desktop",
        scopes: [],
        settings: [],
        notes: "",
        tools: [],
        toolsFetchedAt: ago(60),
        lastError: null,
        createdAt: ago(60 * 24 * 9),
        account,
      })),
    });
  }

  server.setRoutine({
    id: "srv-digest",
    bot: "ops",
    name: "Morning digest",
    prompt: "Summarize overnight alerts, open incidents, and what needs me before the first meeting.",
    schedule: { kind: "weekly", days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 0 }], tz: "America/New_York" },
    enabled: true,
    lastRunAt: ago(150),
    nextRunAt: ahead(20 * 60),
    lastRun: { at: ago(150), result: "ok" },
  });
  server.setRoutine({
    id: "srv-backup",
    bot: "ops",
    name: "Nightly backup check",
    prompt: "Verify the nightly backup finished and the archive checksum matches.",
    schedule: { kind: "weekly", days: [0, 1, 2, 3, 4, 5, 6], times: [{ hour: 3, minute: 30 }], tz: "America/New_York" },
    enabled: true,
    lastRunAt: ago(420),
    nextRunAt: ahead(16 * 60),
    lastRun: { at: ago(420), result: "ok" },
  });

  const team = server.createTeam(TEAM.id, TEAM.name, TEAM.coordinator, TEAM.members);
  const seats = TEAM.members.map((bot) => ({ bot, conversation: `${TEAM.id}-${bot}` }));
  for (const seat of seats) {
    server.importTeam(seat.conversation, TEAM.name, seat.bot);
    server.updateConversation(seat.conversation, { kind: "seat", team: TEAM.id, title: null });
  }
  server.updateConversation(team.id, { seats });
  const post = say(
    TEAM.id,
    "user",
    "Get ready for Friday's launch: check how competitors price, and refresh the pricing page.",
    20,
    {
      teamRoute: {
        backend: "leader",
        roles: [
          { bot: "chief", role: "answer" },
          { bot: "research", role: "work" },
          { bot: "design", role: "work" },
        ],
        done: ["chief", "research", "design"],
      },
    },
  );
  const tag = { team: { conversation: TEAM.id, post } };
  say(TEAM.id, "assistant", "I will split this. Research checks competitor pricing, and Design refreshes the pricing page mock.", 19, tag);
  say(seats[0].conversation, "assistant", "Two of three competitors charge per seat. The third bills by shipments, from $0.40 each.", 9, tag);
  say(seats[1].conversation, "assistant", "The new mock has three tiers and a monthly or yearly switch. Contrast passes in light and dark.", 6, tag);
  say(TEAM.id, "assistant", "Both are back. Competitors split between per-seat and per-shipment pricing, and the new mock offers three tiers with a yearly switch. I can send the summary to the team channel.", 4, tag);

  const folders = new Set([""]);
  const notes = new Map();
  const listed = new Map();
  const visit = async (folder) => {
    const result = await vault.list(folder);
    listed.set(folder, result.ok ? result.value : []);
    for (const entry of listed.get(folder)) {
      if (entry.kind === "folder" && !folders.has(entry.path)) {
        folders.add(entry.path);
        await visit(entry.path);
      } else if (entry.kind === "note") {
        const note = await vault.read(entry.path);
        if (note.ok) notes.set(entry.path, note.value);
      }
    }
  };
  await visit("");
  server.answers.set("vault.status", () => ({ path: "/home/alex/notes", git: true, notes: notes.size }));
  server.answers.set("vault.call", (params) => {
    const args = params.arguments ?? {};
    if (params.tool === "list_documents") return { result: { items: listed.get(args.path ?? "") ?? [] } };
    if (params.tool === "read_document") return { result: notes.get(args.path) ?? null };
    return { result: { documents: [] } };
  });
  server.answers.set("usage.list", () => ({ agents: [], checkedAt: ago(1) }));
}
