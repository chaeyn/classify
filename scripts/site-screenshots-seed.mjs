import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TEXT } from "./site-screenshots-text.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MINUTE = 60_000;

export const LANGUAGES = Object.keys(TEXT);

export const BOTS = [
  { id: "chief", avatar: "flower", color: 7 },
  { id: "research", avatar: "teardrop", color: 3 },
  { id: "dev", avatar: "cloud", color: 1 },
  { id: "ops", avatar: "square", color: 2 },
  { id: "design", avatar: "gem", color: 4 },
];

export const TEAM = {
  id: "launch-week",
  coordinator: "chief",
  members: ["research", "design", "dev", "ops"],
};

export const DEVICES = {
  primary: { id: "home-primary" },
  gpu: { id: "dev-gpu", sshAlias: "gpu-box" },
  laptop: { id: "dev-laptop" },
  mac: { id: "dev-mac" },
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

export function seat(bot) {
  return `${TEAM.id}-${bot}`;
}

const WORK = ["research", "design"];
const ROLES = [
  { bot: "chief", role: "answer" },
  ...WORK.map((bot) => ({ bot, role: "work" })),
  { bot: "dev", role: "read" },
];

function teamPost(text, done) {
  const over = done.length === WORK.length;
  return {
    teamRoute: { backend: "jev", roles: ROLES, done: over ? ["chief", ...done] : done },
    teamPlan: {
      answerer: "chief",
      source: "jev",
      state: over ? "done" : "running",
      steps: WORK.map((bot) => ({
        id: `step-${bot}`,
        bot,
        task: text.room.tasks[bot],
        after: [],
        ...(done.includes(bot) ? { state: "done", result: text.room.results[bot] } : { state: "running" }),
      })),
    },
  };
}

export async function seed(server, vault, { lang = "en", phase = "done", now = Date.now() } = {}) {
  const text = TEXT[lang];
  const ago = (minutes) => new Date(now - minutes * MINUTE).toISOString();
  const ahead = (minutes) => new Date(now + minutes * MINUTE).toISOString();
  let rows = 0;
  const say = (conversation, kind, words, minutes, extra = {}) => {
    rows += 1;
    const id = extra.id ?? `row-${rows}`;
    server.addRow({
      kind,
      id,
      conversation,
      turn: null,
      text: words,
      attachments: [],
      ...(kind === "assistant" ? { post: "reply", model: null } : {}),
      ...extra,
    });
    server.updateRow(id, { createdAt: ago(minutes) });
    if (!conversation.startsWith(`${TEAM.id}-`))
      server.updateConversation(conversation, { lastAt: ago(minutes), unread: 0 });
    return id;
  };

  server.setSettings({ personName: text.person });
  server.setPrimaryDevice(text.devices.primary, DEVICES.primary.id);
  server.addSshDevice(text.devices.gpu, DEVICES.gpu.sshAlias, DEVICES.gpu.id);
  for (const key of ["laptop", "mac"])
    server.setDevice({
      id: DEVICES[key].id,
      name: text.devices[key],
      kind: "joined",
      pairedAt: ago(60 * 24 * 12),
      lastSeenAt: ago(1),
      revoked: false,
      state: "online",
    });

  for (const bot of BOTS) {
    server.createBot(bot.id, text.bots[bot.id]);
    server.setAppearance({ bot: bot.id, avatarId: bot.avatar, colorSlot: bot.color });
  }

  say("chief-main", "user", text.chief.before, 95);
  say("chief-main", "assistant", text.chief.beforeReply, 94);
  say("chief-main", "user", text.chief.ask, 6);
  say("chief-main", "assistant", text.chief.reply, 5);
  server.requestDraft({
    id: "approval-gmail",
    bot: "chief",
    summary: text.chief.summary,
    createdAt: ago(5),
    expiresAt: ahead(20),
    preview: {
      form: "mapped",
      address: "gmail/work",
      to: text.chief.to,
      subject: text.chief.subject,
      body: text.chief.body,
      attachments: ["q3-report.pdf", "q3-summary.md"],
    },
  });

  say("research-main", "user", text.research.ask, 88);
  say("research-main", "assistant", text.research.reply, 61);
  say("research-main", "user", text.research.more, 40);
  say("research-main", "assistant", text.research.moreReply, 38);

  say("dev-main", "user", text.dev.before, 74);
  say("dev-main", "assistant", text.dev.beforeReply, 45);
  say("dev-main", "user", text.dev.ask, 16);
  say("dev-main", "assistant", text.dev.reply, 15);

  say("ops-main", "assistant", text.ops.digest, 150, { routine: "srv-digest", routineName: text.ops.digestName });
  say("ops-main", "user", text.ops.ask, 44);
  say("ops-main", "assistant", text.ops.reply, 42);

  say("design-main", "user", text.design.ask, 70);
  say("design-main", "assistant", text.design.reply, 68);

  const worker = (key, bot, conversation, device, minutes) => {
    const { title, progress, placement, prompt, notes } = text.workers[key];
    const id = `worker-${key}`;
    if (notes) {
      server.createWorkerConversation(`${id}-chat`, bot, title);
      say(`${id}-chat`, "user", prompt, minutes);
      say(`${id}-chat`, "assistant", notes, 3);
    }
    server.setWorker({
      id,
      bot,
      conversation,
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
      transcript: notes ? `${id}-chat` : null,
      capabilities: ["steer", "stop", "rerun"],
      links: null,
      startedAt: ago(minutes),
      updatedAt: ago(0),
    });
  };
  worker("tests", "dev", "dev-main", DEVICES.gpu.id, 14);
  worker("package", "dev", "dev-main", DEVICES.primary.id, 9);
  worker("screens", "dev", "dev-main", DEVICES.mac.id, 5);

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
    name: text.ops.digestName,
    prompt: text.ops.digestPrompt,
    schedule: { kind: "weekly", days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 0 }], tz: "America/New_York" },
    enabled: true,
    lastRunAt: ago(150),
    nextRunAt: ahead(20 * 60),
    lastRun: { at: ago(150), result: "ok" },
  });
  server.setRoutine({
    id: "srv-backup",
    bot: "ops",
    name: text.ops.backupName,
    prompt: text.ops.backupPrompt,
    schedule: { kind: "weekly", days: [0, 1, 2, 3, 4, 5, 6], times: [{ hour: 3, minute: 30 }], tz: "America/New_York" },
    enabled: true,
    lastRunAt: ago(420),
    nextRunAt: ahead(16 * 60),
    lastRun: { at: ago(420), result: "ok" },
  });

  const members = [TEAM.coordinator, ...TEAM.members];
  const team = server.createTeam(TEAM.id, text.team, TEAM.coordinator, TEAM.members);
  for (const bot of members) {
    server.importTeam(seat(bot), text.team, bot);
    server.updateConversation(seat(bot), { kind: "seat", team: TEAM.id, title: null });
  }
  server.updateConversation(team.id, { seats: members.map((bot) => ({ bot, conversation: seat(bot) })) });
  const asked = (words, minutes, bot, reply, replyMinutes) => {
    const id = say(TEAM.id, "user", words, minutes, {
      teamRoute: { backend: "jev", roles: [{ bot, role: "answer" }], done: [bot] },
    });
    server.updateRow(id, { team: { conversation: TEAM.id, post: id } });
    say(seat(bot), "assistant", reply, replyMinutes, { team: { conversation: TEAM.id, post: id } });
  };
  asked(text.room.copy, 92, "design", text.room.copyReply, 91);
  asked(text.room.status, 53, "ops", text.room.statusReply, 52);

  let post = `${TEAM.id}-post`;
  let done = [];
  const tag = () => ({ team: { conversation: TEAM.id, post } });
  const room = {
    id: TEAM.id,
    open(id = post, minutes = null) {
      post = id;
      server.addRow({ kind: "user", id, conversation: TEAM.id, turn: null, text: text.room.post, attachments: [], ...tag() });
      server.updateRow(id, { createdAt: minutes === null ? new Date().toISOString() : ago(minutes) });
    },
    classify(bot) {
      server.emitTeamClassifying({ conversation: TEAM.id, post, bot });
    },
    route() {
      done = [];
      server.updateRow(post, teamPost(text, done));
    },
    done(bot) {
      done = [...done, bot];
      server.updateRow(post, teamPost(text, done));
    },
    report(turn, id) {
      server.addRow({
        kind: "assistant",
        id,
        conversation: TEAM.id,
        turn,
        text: text.room.report,
        post: "reply",
        attachments: [],
        model: null,
        ...tag(),
      });
      server.updateRow(id, { createdAt: new Date().toISOString() });
      server.endTurn(turn, "done");
    },
  };
  if (phase === "done") {
    room.open(post, 24);
    room.route();
    for (const bot of WORK) room.done(bot);
    say(TEAM.id, "assistant", text.room.report, 6, tag());
  }
  if (phase === "routing") room.open(post, 0);
  if (phase === "working") {
    room.open(post, 6);
    room.route();
    worker("prices", "research", seat("research"), DEVICES.primary.id, 5);
    worker("page", "design", seat("design"), DEVICES.mac.id, 5);
    worker("pictures", "design", seat("design"), DEVICES.mac.id, 21);
  }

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
  return room;
}
