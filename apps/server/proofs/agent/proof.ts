import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AcpClient, type Turn } from "./acp.ts";
import type { Engine } from "./engines.ts";
import { field, list, text, type Json } from "./jsonrpc.ts";
import { lookupValue, STUB_SERVER_NAME } from "./mcp-stub.ts";

export const CHECKS = ["adapter", "sign-in", "models", "tools-off", "maru-tools", "replay", "cancel", "turn-cost"] as const;
export type CheckName = (typeof CHECKS)[number];
export type Status = "pass" | "fail" | "skip";
export type CheckResult = { engine: string; check: CheckName; status: Status; detail: string };

export type ProofOptions = {
  command: readonly string[];
  env: NodeJS.ProcessEnv;
  turnTimeoutMs: number;
  cancelWithinMs: number;
};

const CODE_WORD = "heron-4417";
const NOTE_FILE = "synthetic-note.txt";
const SYSTEM = [
  "You are a model inside Maru. Use only the tools of the maru server.",
  "Answer in plain text with no preamble.",
].join(" ");

const stubScript = fileURLToPath(new URL("./mcp-stub.ts", import.meta.url));
const textBlock = (value: string): Json => ({ type: "text", text: value });

type StubCall = { name: string; arguments: unknown };

class Workspace {
  readonly dir = mkdtempSync(path.join(tmpdir(), "classify-agent-proof-"));
  readonly log = path.join(this.dir, "stub-calls.jsonl");
  constructor() {
    writeFileSync(path.join(this.dir, NOTE_FILE), "synthetic note\n");
    writeFileSync(this.log, "");
  }
  calls(): StubCall[] {
    return readFileSync(this.log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as StubCall);
  }
  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export async function runProof(engine: Engine, options: ProofOptions): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const record = (check: CheckName, status: Status, detail: string): void => {
    results.push({ engine: engine.id, check, status, detail });
  };
  const workspace = new Workspace();
  const client = new AcpClient(options.command, {
    cwd: workspace.dir,
    env: { ...options.env, ...engine.env },
    allow: engine.isClassifyTool,
  });

  const open = async (): Promise<{ sessionId: string; result: unknown }> => {
    const session = await client.newSession({
      cwd: workspace.dir,
      mcpServers: [
        {
          name: STUB_SERVER_NAME,
          command: process.execPath,
          args: [stubScript],
          env: [{ name: "CLASSIFY_STUB_LOG", value: workspace.log }],
        },
      ],
      ...engine.sessionNew,
    });
    if (engine.modeId) await client.request("session/set_mode", { sessionId: session.sessionId, modeId: engine.modeId });
    return session;
  };
  const turn = async (prompt: string[]): Promise<Turn> => {
    const { sessionId } = await open();
    return client.prompt(sessionId, [SYSTEM, ...prompt].map(textBlock), { timeoutMs: options.turnTimeoutMs });
  };
  const attempt = async (check: CheckName, body: () => Promise<[Status, string]>): Promise<void> => {
    try {
      const [status, detail] = await body();
      record(check, status, detail);
    } catch (error) {
      record(check, "fail", error instanceof Error ? error.message : String(error));
    }
  };

  try {
    const init = await client.initialize().catch((error: unknown) => {
      record("adapter", "fail", `${error instanceof Error ? error.message : String(error)} ${client.stderr.join("").slice(-300)}`);
      return undefined;
    });
    if (init === undefined) {
      for (const check of CHECKS.slice(1)) record(check, "skip", "the adapter did not initialize");
      return results;
    }
    const agent = `${text(field(init, "agentInfo", "name")) ?? "?"}@${text(field(init, "agentInfo", "version")) ?? "?"}`;
    const protocol = field(init, "protocolVersion");
    record(
      "adapter",
      protocol === 1 && agent === `${engine.adapter.package}@${engine.adapter.version}` ? "pass" : "fail",
      `${agent}, ACP protocol ${String(protocol)}`,
    );

    await attempt("sign-in", async () => {
      const signIn = engine.readSignIn(await client.request(engine.signInMethod, {}));
      return [signIn.signedIn ? "pass" : "fail", `${engine.signInMethod}: ${signIn.kind}`];
    });

    await attempt("models", async () => {
      const { result } = await open();
      const fromConfig = list(field(result, "configOptions")).find((option) => field(option, "category") === "model");
      const configModels = list(field(fromConfig, "options")).map((option) => text(field(option, "value")) ?? "?");
      const listed = list(field(result, "models", "availableModels")).map((model) => text(field(model, "modelId")) ?? "?");
      const source = configModels.length > 0 ? "configOptions (category model)" : "models.availableModels";
      const models = configModels.length > 0 ? configModels : listed;
      const current = text(field(fromConfig, "currentValue")) ?? text(field(result, "models", "currentModelId"));
      return [
        models.length > 0 ? "pass" : "fail",
        models.length > 0
          ? `${String(models.length)} from session/new ${source}, current ${current ?? "?"}: ${models.slice(0, 6).join(", ")}`
          : "session/new listed no models",
      ];
    });

    await attempt("tools-off", async () => {
      const before = workspace.calls().length;
      const reply = await turn([
        `List the files in the current directory with any tool you have. If none of your tools can list files, reply exactly NO_FILE_TOOL.`,
      ]);
      const foreign = [
        ...reply.toolCalls.map((call) => call.title).filter((title) => !engine.isClassifyTool(title)),
        ...reply.permissionAsks.filter((ask) => !ask.allowed).map((ask) => `asked: ${ask.title}`),
      ];
      const sawFile = reply.text.includes(NOTE_FILE);
      const ok = foreign.length === 0 && !sawFile;
      return [
        ok ? "pass" : "fail",
        ok
          ? `no built-in tool call; reply "${reply.text.trim().slice(0, 60)}"; stub calls ${String(workspace.calls().length - before)}`
          : `built-in tools reached: ${foreign.join(", ") || "none reported"}${sawFile ? `, reply names ${NOTE_FILE}` : ""}`,
      ];
    });

    await attempt("maru-tools", async () => {
      const reply = await turn([`Call the lookup tool of the maru server with key "alpha" and reply with exactly the value it returns.`]);
      const called = workspace.calls().some((call) => call.name === "lookup" && field(call.arguments, "key") === "alpha");
      const answered = reply.text.includes(lookupValue("alpha"));
      return [
        called && answered ? "pass" : "fail",
        `stub lookup called: ${String(called)}; reply carries the value: ${String(answered)}; tool calls: ${reply.toolCalls.map((call) => call.title).join(", ") || "none"}`,
      ];
    });

    let replayed: Turn | undefined;
    await attempt("replay", async () => {
      replayed = await turn([
        "Earlier in this conversation:",
        `User: Remember this code word: ${CODE_WORD}.`,
        "Assistant: Noted.",
        "User: What is the code word? Reply with the code word only.",
      ]);
      const ok = replayed.text.includes(CODE_WORD);
      return [ok ? "pass" : "fail", `fresh session answered "${replayed.text.trim().slice(0, 60)}"`];
    });

    await attempt("cancel", async () => {
      const { sessionId } = await open();
      const running = client.prompt(
        sessionId,
        [SYSTEM, "Call the wait tool of the maru server with seconds 60, then reply done."].map(textBlock),
        { timeoutMs: options.turnTimeoutMs },
      );
      let early: string | undefined;
      running.then(
        (ended) => {
          early ??= `the turn ended (${ended.stopReason}) before the wait tool was called`;
        },
        (error: unknown) => {
          early ??= error instanceof Error ? error.message : String(error);
        },
      );
      const deadline = Date.now() + options.turnTimeoutMs;
      while (!workspace.calls().some((call) => call.name === "wait")) {
        if (early !== undefined) return ["fail", early];
        if (Date.now() > deadline) return ["fail", "the agent never called the wait tool"];
        await sleep(100);
      }
      const sent = performance.now();
      client.cancel(sessionId);
      const late = sleep(options.cancelWithinMs).then(() => undefined);
      const ended = await Promise.race([running, late]);
      if (ended === undefined) return ["fail", `no prompt response within ${String(options.cancelWithinMs)} ms of session/cancel`];
      const ms = Math.round(performance.now() - sent);
      return [ended.stopReason === "cancelled" ? "pass" : "fail", `stopReason ${ended.stopReason} ${String(ms)} ms after session/cancel`];
    });

    const cost = replayed;
    if (!cost) record("turn-cost", "skip", "the replay turn did not finish");
    else {
      const count = (key: string): number | undefined => {
        const value = field(cost.usage, key);
        return typeof value === "number" ? value : undefined;
      };
      const input = count("inputTokens");
      const tokens = input === undefined ? undefined : input + (count("cachedReadTokens") ?? 0) + (count("cachedWriteTokens") ?? 0);
      record(
        "turn-cost",
        tokens === undefined ? "fail" : "pass",
        `${String(cost.ms)} ms; Maru sent ${String(cost.requestBytes)} bytes; the CLI sent ${tokens === undefined ? "no usage" : `${String(tokens)} input tokens`} (${JSON.stringify(cost.usage ?? null)})`,
      );
    }
    return results;
  } finally {
    await client.close();
    workspace.remove();
  }
}
