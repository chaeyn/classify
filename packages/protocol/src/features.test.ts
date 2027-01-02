import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ACCOUNTS_FEATURE,
  BOT_TURN_EVAL_FEATURE,
  DSH_WORKER_FEATURE,
  FeatureMissingError,
  MEMORY_AGENT_MCP_FEATURE,
  MEMORY_CONSOLIDATION_FEATURE,
  MEMORY_DOCUMENTS_FEATURE,
  MEMORY_EXTERNAL_SYNC_FEATURE,
  MEMORY_HISTORY_FEATURE,
  MEMORY_SOURCE_KINDS_FEATURE,
  MESSAGE_COMMENTS_FEATURE,
  MODEL_APPLY_FEATURE,
  MODEL_METADATA_FEATURE,
  SEND_LATENCY_EVENT,
  SEND_LATENCY_FEATURE,
  TEAM_BOT_RECORD_FEATURE,
  TERMINAL_APP_ONLY_FEATURE,
  WORKER_PSTACK_FEATURE,
  WORKER_PSTACK_ENGINES,
  featureMissingText,
  VOICE_CALL_FEATURE,
  VOICE_CALL_TEAM_FEATURE,
  supports,
  supportsAppOnlyTerminal,
  supportsWorkerPstackEngine,
} from "./features.js";
import { METHODS } from "./methods.js";
import { EVENTS } from "./events.js";
import { isNewerMessage, message } from "./model.js";
import { parse } from "./schema.js";

describe("features", () => {
  it("trusts a peer that does not list its features and checks one that does", () => {
    expect(VOICE_CALL_FEATURE).toBe("voice-call");
    expect(supports(null, "vault.call")).toBe(true);
    expect(supports(["vault.call"], "vault.call")).toBe(true);
    expect(supports(["hello"], "vault.call")).toBe(false);
  });

  it("distinguishes team calls from the voice call capability", () => {
    expect(VOICE_CALL_TEAM_FEATURE).toBe("voice-call-team");
    expect(VOICE_CALL_TEAM_FEATURE).not.toBe(VOICE_CALL_FEATURE);
    expect(supports(["hello", "voice-call", "voice.call.open"], VOICE_CALL_TEAM_FEATURE)).toBe(false);
    expect(supports(["hello", "voice-call", VOICE_CALL_TEAM_FEATURE], VOICE_CALL_TEAM_FEATURE)).toBe(true);
  });

  it("gates multiple Antigravity accounts on the server feature list", () => {
    expect(ANTIGRAVITY_ACCOUNTS_FEATURE).toBe("antigravity-accounts");
    expect(supports(["hello"], ANTIGRAVITY_ACCOUNTS_FEATURE)).toBe(false);
    expect(supports(["hello", ANTIGRAVITY_ACCOUNTS_FEATURE], ANTIGRAVITY_ACCOUNTS_FEATURE)).toBe(true);
  });

  it("gates team bot-message records on the server feature list", () => {
    expect(TEAM_BOT_RECORD_FEATURE).toBe("team-bot-record");
    expect(supports(["hello"], TEAM_BOT_RECORD_FEATURE)).toBe(false);
    expect(supports(["hello", TEAM_BOT_RECORD_FEATURE], TEAM_BOT_RECORD_FEATURE)).toBe(true);
  });

  it("gates pstack Worker support on the server feature list and names the engines", () => {
    expect(WORKER_PSTACK_FEATURE).toBe("worker-pstack");
    expect(WORKER_PSTACK_ENGINES).toEqual(["claude", "claude-code", "claude-sdk", "dsh"]);
    expect(supports(["hello"], WORKER_PSTACK_FEATURE)).toBe(false);
    expect(supports(["hello", WORKER_PSTACK_FEATURE], WORKER_PSTACK_FEATURE)).toBe(true);
    for (const engine of WORKER_PSTACK_ENGINES) expect(supportsWorkerPstackEngine(engine)).toBe(true);
    for (const engine of ["codex", "copilot", "auggie", "kiro", "grok", "cursor", "nope", ""]) {
      expect(supportsWorkerPstackEngine(engine)).toBe(false);
    }
    const schema = METHODS["app.version"].result;
    const old = parse(schema, { version: "0.2.0", minDesktop: "0.1.0", features: ["hello"], events: ["message"] });
    expect(old.ok).toBe(true);
    if (old.ok) expect(supports(old.value.features ?? null, WORKER_PSTACK_FEATURE)).toBe(false);
    const newer = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", WORKER_PSTACK_FEATURE],
      events: ["message"],
      pstack: { engines: ["claude", "claude-code", "claude-sdk"], primaryOnly: true, version: "0.15.51" },
    });
    expect(newer.ok).toBe(true);
    expect(parse(schema, { version: "0.2.0", minDesktop: "0.1.0", pstack: { engines: ["claude"], primaryOnly: true } }).ok).toBe(false);
  });

  it("gates the DeepSeek Harness Worker engine on the server feature list", () => {
    expect(DSH_WORKER_FEATURE).toBe("dsh-worker");
    expect(supports(["hello"], DSH_WORKER_FEATURE)).toBe(false);
    expect(supports(["hello", DSH_WORKER_FEATURE], DSH_WORKER_FEATURE)).toBe(true);
  });

  it("gates model metadata on the server feature list", () => {
    expect(MODEL_METADATA_FEATURE).toBe("model-metadata");
    expect(supports(["hello"], MODEL_METADATA_FEATURE)).toBe(false);
    expect(supports(["hello", MODEL_METADATA_FEATURE], MODEL_METADATA_FEATURE)).toBe(true);
  });

  it("reads model.list rows without metadata from an old server", () => {
    const schema = METHODS["model.list"].result;
    const old = parse(schema, {
      accounts: [
        {
          state: "fresh",
          account: "acct-key",
          models: [{ id: "model-a", label: null, efforts: [], contextWindow: null, images: false }],
          builtIn: false,
          fetchedAt: null,
        },
      ],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    expect(supports(["hello"], MODEL_METADATA_FEATURE)).toBe(false);
    expect(old.value.accounts[0]?.models[0]).not.toHaveProperty("pricing");
  });

  it("gates external memory sync on the server feature list", () => {
    expect(MEMORY_EXTERNAL_SYNC_FEATURE).toBe("memory-external-sync");
    expect(supports(["hello"], MEMORY_EXTERNAL_SYNC_FEATURE)).toBe(false);
    expect(supports(["hello", MEMORY_EXTERNAL_SYNC_FEATURE], MEMORY_EXTERNAL_SYNC_FEATURE)).toBe(true);
  });

  it("gates daily memory consolidation on the server feature list", () => {
    expect(MEMORY_CONSOLIDATION_FEATURE).toBe("memory-consolidation");
    expect(supports(["hello"], MEMORY_CONSOLIDATION_FEATURE)).toBe(false);
    expect(supports(["hello", MEMORY_CONSOLIDATION_FEATURE], MEMORY_CONSOLIDATION_FEATURE)).toBe(true);
  });

  it("gates message comments on the server feature list", () => {
    expect(MESSAGE_COMMENTS_FEATURE).toBe("message-comments");
    expect(supports(["hello"], MESSAGE_COMMENTS_FEATURE)).toBe(false);
    expect(supports(["hello", MESSAGE_COMMENTS_FEATURE], MESSAGE_COMMENTS_FEATURE)).toBe(true);
  });

  it("gates consolidation methods on an old server that lacks them", () => {
    const schema = METHODS["app.version"].result;
    const old = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "app.version"],
      events: ["message"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    for (const method of ["memory.consolidate.run", "memory.consolidate.status", "memory.consolidate.log", "memory.consolidate.undo"]) {
      expect(supports(old.value.features ?? null, method)).toBe(false);
      expect(featureMissingText({ side: "server", feature: method })).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toContain(
        "This needs a newer Classify Server",
      );
    }
    expect(supports(old.value.features ?? null, MEMORY_CONSOLIDATION_FEATURE)).toBe(false);
  });

  it("gates scoped bot-turn eval methods on the server feature list", () => {
    expect(BOT_TURN_EVAL_FEATURE).toBe("bot-turn-eval");
    const schema = METHODS["app.version"].result;
    const old = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "approval.list"],
      events: ["message"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    expect(supports(old.value.features ?? null, BOT_TURN_EVAL_FEATURE)).toBe(false);
    for (const method of ["eval.botTurn.request", "eval.botTurn.decide", "eval.botTurn.run", "eval.botTurn.get"]) {
      expect(supports(old.value.features ?? null, method)).toBe(false);
      expect(featureMissingText({ side: "server", feature: method })).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toContain(
        "This needs a newer Classify Server",
      );
    }
    expect(supports(["hello", "eval.botTurn.request", BOT_TURN_EVAL_FEATURE], "eval.botTurn.request")).toBe(true);
    expect(supports(["hello", BOT_TURN_EVAL_FEATURE], BOT_TURN_EVAL_FEATURE)).toBe(true);
  });

  it("gates atomic model apply on the server feature list", () => {
    expect(MODEL_APPLY_FEATURE).toBe("model-apply");
    expect(supports(["hello"], MODEL_APPLY_FEATURE)).toBe(false);
    expect(supports(["hello", MODEL_APPLY_FEATURE], MODEL_APPLY_FEATURE)).toBe(true);
    const schema = METHODS["app.version"].result;
    const old = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "model.list", "model.refresh"],
      events: ["message"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    expect(supports(old.value.features ?? null, "model.apply")).toBe(false);
    expect(supports(old.value.features ?? null, MODEL_APPLY_FEATURE)).toBe(false);
    expect(featureMissingText({ side: "server", feature: "model.apply" })).toBe(
      "This needs a newer Classify Server. Update Classify Server.",
    );
    expect(new FeatureMissingError({ side: "server", feature: "model.apply" }).message).toContain(
      "This needs a newer Classify Server",
    );
  });

  it("gates memory management features on the server feature list", () => {
    expect(MEMORY_SOURCE_KINDS_FEATURE).toBe("memory-source-kinds");
    expect(MEMORY_DOCUMENTS_FEATURE).toBe("memory-documents");
    expect(MEMORY_HISTORY_FEATURE).toBe("memory-history");
    expect(MEMORY_AGENT_MCP_FEATURE).toBe("memory-agent-mcp");
    for (const feature of [
      MEMORY_SOURCE_KINDS_FEATURE,
      MEMORY_DOCUMENTS_FEATURE,
      MEMORY_HISTORY_FEATURE,
      MEMORY_AGENT_MCP_FEATURE,
    ]) {
      expect(supports(["hello"], feature)).toBe(false);
      expect(supports(["hello", feature], feature)).toBe(true);
    }
  });

  it("gates new memory management methods and the device probe on old peers", () => {
    const schema = METHODS["app.version"].result;
    const old = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "app.version", "memory.consolidate.status"],
      events: ["message"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    const methods = [
      "memory.tree",
      "memory.search",
      "memory.document.get",
      "memory.document.save",
      "memory.source.set",
      "memory.source.providers",
      "memory.source.tree",
      "memory.source.read",
      "memory.history",
      "memory.settings.get",
      "memory.settings.update",
      "memory.agent.endpoint",
      "memory.source.probe",
    ];
    for (const method of methods) {
      expect(supports(old.value.features ?? null, method)).toBe(false);
      expect(featureMissingText({ side: "server", feature: method })).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toContain(
        "This needs a newer Classify Server",
      );
    }
    for (const feature of [
      MEMORY_SOURCE_KINDS_FEATURE,
      MEMORY_DOCUMENTS_FEATURE,
      MEMORY_HISTORY_FEATURE,
      MEMORY_AGENT_MCP_FEATURE,
    ]) {
      expect(supports(old.value.features ?? null, feature)).toBe(false);
    }
  });

  it("requires an explicit server guarantee even when terminal.new is present", () => {
    expect(TERMINAL_APP_ONLY_FEATURE).toBe("terminal-app-only");
    expect(supportsAppOnlyTerminal(undefined)).toBe(false);
    expect(supportsAppOnlyTerminal(null)).toBe(false);
    expect(supportsAppOnlyTerminal(["terminal.new"])).toBe(false);
    expect(supportsAppOnlyTerminal(["terminal.new", TERMINAL_APP_ONLY_FEATURE])).toBe(true);
  });

  it("gates send latency on the server feature list and validates its event", () => {
    expect(SEND_LATENCY_FEATURE).toBe("send-latency");
    expect(SEND_LATENCY_EVENT).toBe("send.latency");
    expect(supports(["hello"], SEND_LATENCY_FEATURE)).toBe(false);
    expect(supports(["hello", SEND_LATENCY_FEATURE], SEND_LATENCY_FEATURE)).toBe(true);
    const schema = EVENTS["send.latency"];
    expect(
      parse(schema, {
        request: "msg-1",
        ingressToContextReadyMs: 12,
        contextReadyToStreamCallMs: 2,
        ackToFirstAnswerMs: 800,
      }).ok,
    ).toBe(true);
    expect(parse(schema, { request: "msg-1", ingressToContextReadyMs: -1 }).ok).toBe(false);
    expect(parse(schema, { request: "msg-1", contextReadyToStreamCallMs: -1 }).ok).toBe(false);
    expect(parse(schema, { request: "msg-1", composeSystemMs: 12 }).ok).toBe(false);
    expect(parse(schema, { request: "msg-1", draft: "text" }).ok).toBe(false);
  });

  it("names the side to update in a fixed sentence", () => {
    expect(featureMissingText({ side: "server", feature: "vault.call" })).toBe(
      "This needs a newer Classify Server. Update Classify Server.",
    );
    expect(featureMissingText({ side: "app", feature: "x" })).toBe("This needs a newer Classify app. Update Classify.");
    const error = new FeatureMissingError({ side: "device", feature: "desktop.run", deviceName: "test-box" });
    expect(error.message).toBe("This needs a newer Classify on test-box. Update Classify there.");
    expect(error.missing.feature).toBe("desktop.run");
  });

  it("hides approval.edit on an old server that does not list it", () => {
    const schema = METHODS["app.version"].result;
    const old = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "approval.list", "approval.resolve"],
      events: ["message"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    expect(supports(old.value.features ?? null, "approval.edit")).toBe(false);
    expect(featureMissingText({ side: "server", feature: "approval.edit" })).toBe(
      "This needs a newer Classify Server. Update Classify Server.",
    );
  });

  it("hides elicitation methods and events on an old server that does not list them", () => {
    const schema = METHODS["app.version"].result;
    const old = parse(schema, {
      version: "0.2.0",
      minDesktop: "0.1.0",
      features: ["hello", "approval.list", "approval.resolve", "connector.call"],
      events: ["message", "approval"],
    });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    for (const method of ["elicitation.list", "elicitation.answer"]) {
      expect(supports(old.value.features ?? null, method)).toBe(false);
      expect(featureMissingText({ side: "server", feature: method })).toBe(
        "This needs a newer Classify Server. Update Classify Server.",
      );
      expect(new FeatureMissingError({ side: "server", feature: method }).message).toContain(
        "This needs a newer Classify Server",
      );
    }
    expect(old.value.events ?? []).not.toContain("elicitation");
  });

  it("reads an app.version answer with and without feature lists", () => {
    const schema = METHODS["app.version"].result;
    expect(parse(schema, { version: "0.2.0", minDesktop: "0.1.0" }).ok).toBe(true);
    expect(parse(schema, { version: "0.2.0", minDesktop: "0.1.0", features: ["vault.call"], events: ["message"] }).ok).toBe(true);
    expect(parse(schema, { version: "0.2.0", minDesktop: "0.1.0", features: [""] }).ok).toBe(false);
  });

  it("keeps a message of a kind this build does not know only when reading a newer peer", () => {
    const row = {
      kind: "poll",
      id: "m1",
      conversation: "c1",
      seq: 4,
      turn: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      replaced: false,
      question: "Lunch?",
    };
    const open = parse(message, row, "open");
    expect(open.ok).toBe(true);
    if (open.ok) expect(isNewerMessage(open.value)).toBe(true);
    expect(parse(message, row).ok).toBe(false);
    expect(parse(message, { ...row, seq: "4" }, "open").ok).toBe(false);
    const { question: _question, ...common } = row;
    const known = parse(message, { ...common, kind: "card", text: "done", routine: null }, "open");
    expect(known.ok && isNewerMessage(known.value)).toBe(false);
  });
});
