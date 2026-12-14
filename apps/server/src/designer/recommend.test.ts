import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { DesignCard } from "@chaeyn/maru-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { gateBot } from "../approvals/gate.js";
import { createBot, listBots } from "../bots/bots.js";
import { readSoulSnapshot, writeDesignedSoul } from "../bots/soul.js";
import { BOT_TEMPLATES } from "../bots/templates.js";
import { migrate, openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import type {
  ModelEvent,
  ModelRequest,
  Provider,
  ProviderAccount,
} from "../providers/index.js";
import { designText, recommendDesigner } from "./recommend.js";
import { ensureDesigner, readDesignerBotId } from "./state.js";

const NOW = "2026-01-02T03:04:05.000Z";

afterEach(() => {
  removeTempHomes();
});

describe("designText", () => {
  it("writes a plain text copy of the card", () => {
    const design: DesignCard = {
      origin: "chat",
      packs: [],
      proposals: [
        {
          id: "p1",
          kind: "new",
          state: "proposed",
          name: "Maru coder",
          template: "coder",
          job: "Fix bugs",
          notDo: ["Deploy"],
          teamNames: [],
          projectKeys: [],
          reasons: ["12 sessions", "mostly bug fixes", "uses CLAUDE.md"],
          skills: ["review"],
          connectors: ["github"],
          routine: null,
        },
      ],
    };
    const text = designText(design);
    expect(text).toContain("Maru coder");
    expect(text).toContain("Not for: Deploy");
    expect(text).toContain("Skills: review");
    expect(text).toContain("Connectors: github");
    expect(text).toContain("No routine");
    expect(text).toContain("- 12 sessions");
  });
});

describe("designer.ensure", () => {
  it("creates Designer once with a guarded allowlist and a four-section SOUL", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      const first = await ensureDesigner(services);
      expect(first.created).toBe(true);
      expect(first.bot).toMatchObject({
        id: "maru-designer",
        name: "Designer",
        builtIn: "designer",
        permission: "guarded",
        allowlist: ["maru designer recommend", "maru designer sources"],
      });
      expect(readDesignerBotId(db)).toBe("maru-designer");
      const soul = readSoulSnapshot(dataDir, "maru-designer");
      expect(soul.role).toContain("Proposes bots");
      expect(soul["in-scope"]).toBe(
        "Propose bots from answers and imported signals.",
      );
      expect(soul["out-of-scope"]).toBe(
        "Creating bots, connecting accounts, reading notes or transcripts.",
      );
      expect(soul["how-i-work"]).toContain("maru designer recommend");
      expect(soul["how-i-work"]).toContain("What do you want help with?");
      expect(soul["how-i-work"]).toContain("Which apps do you use?");
      expect(soul["how-i-work"]).toContain("How should a bot reach you?");
      expect(soul["how-i-work"]).toContain("What must a bot never do?");
      const second = await ensureDesigner(services);
      expect(second.created).toBe(false);
      expect(second.bot.id).toBe("maru-designer");
      expect(
        listBots(db).bots.filter((bot) => bot.builtIn === "designer"),
      ).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("takes the next free id when maru-designer is taken", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      createBot(db, { id: "maru-designer", name: "Taken" }, NOW);
      const result = await ensureDesigner(host(db, dataDir));
      expect(result.bot.id).toBe("maru-designer-2");
      expect(result.bot.builtIn).toBe("designer");
    } finally {
      db.close();
    }
  });
});

describe("designer.recommend", () => {
  it("turns 'fix bugs and write docs' into a coder and a writer", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "onboarding",
          key: "k-answers",
          answers: { help: "fix bugs and write docs" },
        },
      );
      expect(result.status).toBe("card");
      const design =
        result.message?.kind === "assistant"
          ? result.message.design
          : undefined;
      expect(design?.proposals.map((proposal) => proposal.template)).toEqual([
        "coder",
        "writer",
      ]);
      expect(
        design?.proposals.every((proposal) => proposal.reasons.length === 3),
      ).toBe(true);
      expect(
        design?.proposals.every((proposal) => proposal.kind === "new"),
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  it("gives at most three pack proposals, most sessions first, with three true reasons", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      insertPack(db, "claude-code", "dev-1", [
        project({
          key: "claude-code:alpha",
          name: "alpha",
          sessions: 5,
          taskKinds: kinds({ bugfix: 4 }),
        }),
        project({
          key: "claude-code:beta",
          name: "beta",
          sessions: 9,
          taskKinds: kinds({ docs: 3 }),
        }),
        project({
          key: "claude-code:gamma",
          name: "gamma",
          sessions: 3,
          taskKinds: kinds({ research: 2 }),
        }),
        project({
          key: "claude-code:delta",
          name: "delta",
          sessions: 2,
          taskKinds: kinds({ ui: 2 }),
        }),
      ]);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "import",
          key: "k-pack",
          packs: [{ source: "claude-code", device: "dev-1" }],
        },
      );
      const design =
        result.message?.kind === "assistant"
          ? result.message.design
          : undefined;
      expect(
        design?.proposals.map((proposal) => proposal.projectKeys[0]),
      ).toEqual(["claude-code:beta", "claude-code:alpha", "claude-code:gamma"]);
      expect(design?.proposals.map((proposal) => proposal.template)).toEqual([
        "writer",
        "coder",
        "researcher",
      ]);
      for (const proposal of design?.proposals ?? []) {
        expect(proposal.reasons).toHaveLength(3);
        expect(proposal.reasons[0]).toContain(
          proposal.name.split(" ")[0] ?? "",
        );
      }
      expect(design?.proposals[0]?.reasons[0]).toContain("9 sessions");
      expect(design?.proposals[0]?.reasons[1]).toContain("mostly docs");
    } finally {
      db.close();
    }
  });

  it("turns an overlap of 0.5 into Add to and never picks Designer", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      createBot(db, { id: "existing", name: "Existing" }, NOW);
      await writeDesignedSoul(services, {
        botId: "existing",
        key: "test-existing",
        sections: [{ section: "in-scope", text: "planning code foo bar" }],
      });
      const coder = BOT_TEMPLATES.find((template) => template.id === "coder");
      await writeDesignedSoul(services, {
        botId: "maru-designer",
        key: "test-designer-overlap",
        sections: [
          { section: "in-scope", text: coder?.soul.inScope.join("\n") ?? "" },
        ],
      });
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "chat",
          key: "k-overlap",
          answers: { help: "fix bugs" },
        },
      );
      const proposal =
        result.message?.kind === "assistant"
          ? result.message.design?.proposals[0]
          : undefined;
      expect(proposal?.kind).toBe("existing");
      expect(proposal?.existingBotId).toBe("existing");
      expect(proposal?.name).toBe("Existing");
    } finally {
      db.close();
    }
  });

  it("leaves bots, routines, connect cards, and SOUL changes untouched", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      const before = counts(db);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "onboarding",
          key: "k-empty",
          answers: { help: "fix bugs and write docs" },
        },
      );
      expect(result.status).toBe("card");
      expect(counts(db)).toEqual(before);
    } finally {
      db.close();
    }
  });

  it("returns empty with no answers and no pack above the threshold", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      await ensureDesigner(services);
      insertPack(db, "claude-code", "dev-1", [
        project({
          key: "claude-code:tiny",
          name: "tiny",
          sessions: 2,
          taskKinds: kinds({ bugfix: 2 }),
        }),
      ]);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "import",
          key: "k-empty-pack",
          packs: [{ source: "claude-code", device: "dev-1" }],
        },
      );
      expect(result).toEqual({ status: "empty" });
    } finally {
      db.close();
    }
  });
});

describe("designer gate", () => {
  it("lets only the stored Designer call recommend and sources", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = host(db, dataDir);
      const { bot } = await ensureDesigner(services);
      const designer: Caller = {
        kind: "bot",
        botId: bot.id,
        conversationId: "conv-designer",
        turnId: "turn-1",
        orchestrator: false,
      };
      await expect(
        gateBot(services, designer, "designer.recommend", {
          origin: "chat",
          key: "k",
        }),
      ).resolves.toBeUndefined();
      await expect(
        gateBot(services, designer, "designer.sources", {}),
      ).resolves.toBeUndefined();
      await expect(
        gateBot(services, designer, "designer.ensure", {}),
      ).rejects.toThrow("only Designer can call this");
      const other: Caller = { ...designer, botId: "someone-else" };
      await expect(
        gateBot(services, other, "designer.recommend", {
          origin: "chat",
          key: "k",
        }),
      ).rejects.toThrow("only Designer can call this");
      await expect(
        gateBot(services, other, "designer.sources", {}),
      ).rejects.toThrow("only Designer can call this");
    } finally {
      db.close();
    }
  });
});

function home(): { home: string; dataDir: string } {
  const { home, dataDir } = tempHome();
  mkdirSync(dataDir, { recursive: true });
  return { home, dataDir };
}

function joinData(dataDir: string): string {
  return `${dataDir}/${DATABASE_FILENAME}`;
}

function host(db: DatabaseSync, dataDir: string): Services {
  return {
    db,
    dataDir,
    now: () => new Date(NOW),
    hub: { flush() {} },
  } as unknown as Services;
}

function kinds(
  input: Partial<
    Record<"bugfix" | "ui" | "docs" | "deploy" | "research", number>
  >,
): {
  bugfix: number;
  ui: number;
  docs: number;
  deploy: number;
  research: number;
} {
  return { bugfix: 0, ui: 0, docs: 0, deploy: 0, research: 0, ...input };
}

function project(input: {
  key: string;
  name: string;
  sessions: number;
  taskKinds: ReturnType<typeof kinds>;
}): Record<string, unknown> {
  return {
    key: input.key,
    name: input.name,
    sessions: input.sessions,
    firstAt: NOW,
    lastAt: NOW,
    activeWeeks: 1,
    taskKinds: input.taskKinds,
    tools: [{ name: "Read", sessions: input.sessions }],
    files: { agentFiles: ["CLAUDE.md"], memoryFiles: 1, skills: [] },
    schedule: null,
    attach: { sessions: [], memory: [], routines: [] },
  };
}

function insertPack(
  db: DatabaseSync,
  source: string,
  device: string,
  projects: readonly Record<string, unknown>[],
): void {
  db.prepare(
    "INSERT INTO import_signals (source, device, created_at, payload) VALUES (?, ?, ?, ?)",
  ).run(
    source,
    device,
    NOW,
    JSON.stringify({ source, device, skills: [], projects }),
  );
}

function counts(db: DatabaseSync): Record<string, number> {
  const count = (table: string): number =>
    (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    bots: count("bots"),
    routines: count("routines"),
    connect: count("messages WHERE kind = 'connect'"),
    soulChanges: count("soul_changes"),
  };
}

describe("designer.recommend model wording", () => {
  it("sends only the listed view keys and no secret or path", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const requests: ModelRequest[] = [];
      const provider = fakeProvider(requests, [
        JSON.stringify({
          answers: [{ name: "Bug fixer", template: "coder" }],
          projects: [{ name: "Alpha Coder", template: "coder" }],
        }),
      ]);
      const services = wordingHost(db, dataDir, provider);
      await ensureDesigner(services);
      setFastModel(db);
      insertPack(db, "claude-code", "dev-1", [
        {
          ...project({
            key: "claude-code:alpha",
            name: "alpha",
            sessions: 4,
            taskKinds: kinds({ bugfix: 3 }),
          }),
          attach: {
            sessions: ["/home/test/private/session.jsonl"],
            memory: ["/home/test/private/memory.md"],
            routines: [],
          },
        },
      ]);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "onboarding",
          key: "k-wording-view",
          answers: {
            help: "fix bugs",
            never: "api_key = sk-live-fixture-0000",
          },
          packs: [{ source: "claude-code", device: "dev-1" }],
        },
      );
      expect(result.status).toBe("card");
      expect(requests).toHaveLength(1);
      const body = requests[0]?.messages[0]?.text ?? "";
      expect(
        Object.keys(JSON.parse(body) as Record<string, unknown>).sort(),
      ).toEqual(["answers", "bots", "connectors", "projects", "skills"]);
      expect(body).not.toContain("sk-live-fixture-0000");
      expect(body).not.toContain("/home/test/private");
      expect(body).not.toContain("attach");
      const design =
        result.message?.kind === "assistant"
          ? result.message.design
          : undefined;
      expect(design?.proposals[0]).toMatchObject({
        name: "Bug fixer",
        template: "coder",
      });
      expect(
        db
          .prepare("SELECT kind FROM model_usage WHERE kind = 'designer'")
          .get(),
      ).toMatchObject({ kind: "designer" });
    } finally {
      db.close();
    }
  });

  it("falls back to the local card when the answer is invalid", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      const services = wordingHost(
        db,
        dataDir,
        fakeProvider(
          [],
          [
            JSON.stringify({
              answers: [{ name: "Bad", template: "not-a-template" }],
              projects: [],
            }),
          ],
        ),
      );
      await ensureDesigner(services);
      const local = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "onboarding",
          key: "k-local",
          answers: { help: "fix bugs" },
        },
      );
      setFastModel(db);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "onboarding",
          key: "k-invalid",
          answers: { help: "fix bugs" },
        },
      );
      const localName =
        local.message?.kind === "assistant"
          ? local.message.design?.proposals[0]?.name
          : undefined;
      const fallback =
        result.message?.kind === "assistant"
          ? result.message.design
          : undefined;
      expect(fallback?.proposals[0]?.name).toBe(localName);
      expect(fallback?.proposals[0]?.template).toBe("coder");
    } finally {
      db.close();
    }
  });

  it("uses the local card without a Fast model", async () => {
    const { dataDir } = home();
    const db = openDatabase(joinData(dataDir));
    migrate(db);
    try {
      let calls = 0;
      const provider: Provider = {
        ...fakeProvider([], ["unused"]),
        stream: () => {
          calls += 1;
          throw new Error("no model should be called");
        },
      };
      const services = wordingHost(db, dataDir, provider);
      await ensureDesigner(services);
      const result = await recommendDesigner(
        services,
        { kind: "local" },
        {
          origin: "onboarding",
          key: "k-no-fast",
          answers: { help: "fix bugs" },
        },
      );
      expect(result.status).toBe("card");
      expect(calls).toBe(0);
      const design =
        result.message?.kind === "assistant"
          ? result.message.design
          : undefined;
      expect(design?.proposals[0]?.template).toBe("coder");
    } finally {
      db.close();
    }
  });
});

function setFastModel(db: DatabaseSync): void {
  const empty = {
    model: null,
    effort: null,
    chain: [],
    source: "auto",
    change: null,
    followChat: false,
  };
  const fast = {
    model: { account: "acct-1", model: "model-a" },
    effort: null,
    chain: [],
    source: "manual",
    change: null,
    followChat: false,
  };
  db.prepare("INSERT INTO settings (key, value) VALUES ('tasks', ?)").run(
    JSON.stringify({
      default: empty,
      fast,
      standard: empty,
      deep: empty,
      visual: empty,
    }),
  );
}

function fakeProvider(requests: ModelRequest[], answers: string[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (request) => {
      requests.push(request);
      const body = answers.shift() ?? "{}";
      const events: ModelEvent[] = [
        { type: "text", text: body },
        {
          type: "usage",
          input: 10,
          output: 5,
          cacheRead: null,
          cacheWrite: null,
        },
        {
          type: "done",
          stop: "end",
          rawStop: "end",
          refusal: "",
          output: [],
          error: undefined,
        },
      ];
      return {
        [Symbol.asyncIterator]() {
          let index = 0;
          return {
            next: (): Promise<IteratorResult<ModelEvent>> => {
              const value = events[index];
              index += 1;
              return Promise.resolve(
                value === undefined
                  ? { done: true, value: undefined }
                  : { done: false, value },
              );
            },
          };
        },
      };
    },
    classify: () => ({
      failure: "network",
      action: "retry",
      retryAfterSeconds: null,
      message: "failed",
    }),
  };
}

function wordingHost(
  db: DatabaseSync,
  dataDir: string,
  provider: Provider,
): Services {
  const account: ProviderAccount = {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
  };
  return {
    db,
    dataDir,
    now: () => new Date(NOW),
    hub: { flush() {} },
    secrets: {},
    fetch: () => Promise.reject(new Error("no fetch in this test")),
    loadProvider: () => Promise.resolve({ provider, account }),
  } as unknown as Services;
}
