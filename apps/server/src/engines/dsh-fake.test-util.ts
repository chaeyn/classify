export function fakeDshCli(agent: string, node: string = process.execPath): string {
  return `#!/bin/sh
dir="\${ACP_FAKE_MARK:-}"
if [ -n "$dir" ]; then mkdir -p "$dir"; printf '%s\\n' "$*" >> "$dir/argv"; fi
if [ "$1" = "--version" ]; then printf '%s\\n' "\${DSH_FAKE_VERSION:-0.4.0-rc.2}"; exit 0; fi
case " $* " in
  *" --from-default-profile "*)
    if [ "\${DSH_FAKE_SEED_FAIL:-0}" = "1" ]; then printf 'seed failed\\n' >&2; exit 1; fi
    profile="\${DSH_HOME}/profiles/classify-acp"
    mkdir -p "$profile"
    printf '{"name":"dsh-profile-classify-acp","private":true,"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-acp-app"]}}}\\n' > "$profile/package.json"
    if [ -n "$dir" ]; then printf '%s\\n' "$*" > "$dir/seed-argv"; fi
    exit 0 ;;
esac
exec ${JSON.stringify(node)} ${JSON.stringify(agent)} "$@"
`;
}

export const FAKE_DSH_AGENT = String.raw`
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const marker = process.env.ACP_FAKE_MARK ?? "";
const provider = process.env.DSH_FAKE_PROVIDER ?? "classify-acct-key";
const models = (process.env.DSH_FAKE_MODELS ?? "deepseek-v4-test,deepseek-v4-eco").split(",").filter((item) => item.length > 0);
const initialModel = process.env.DSH_FAKE_MODEL ?? models[0] ?? "deepseek-v4-test";
const efforts = (process.env.DSH_FAKE_EFFORTS ?? "low,high").split(",").filter((item) => item.length > 0);
const reasoningMap = process.env.DSH_FAKE_REASONING_MODELS;
const reasoningFor = (model) => {
  if (process.env.DSH_FAKE_NO_REASONING === "1") return [];
  if (reasoningMap !== undefined && reasoningMap.length > 0) {
    return reasoningMap.split(",").includes(model) ? efforts : [];
  }
  return efforts;
};
const mark = (name, value) => {
  if (marker.length === 0) return;
  writeFileSync(join(marker, name), value);
};
const append = (name, line) => {
  if (marker.length === 0) return;
  appendFileSync(join(marker, name), line + "\n");
};
if (marker.length > 0) {
  append("argv", process.argv.slice(2).join(" "));
  if (process.env.DSH_FAKE_CAPTURE_ENV === "1") {
    writeFileSync(join(marker, "env.json"), JSON.stringify({
      DSH_HOME: process.env.DSH_HOME,
      DSH_AGENTS_HOME: process.env.DSH_AGENTS_HOME,
      DSH_PERMISSION_MODE: process.env.DSH_PERMISSION_MODE,
      DSH_TELEMETRY_DISABLED: process.env.DSH_TELEMETRY_DISABLED,
      CLASSIFY_DSH_API_KEY: process.env.CLASSIFY_DSH_API_KEY,
    }));
  }
}
writeSyncError("diagnostic on stderr");
function writeSyncError(message) {
  process.stderr.write(message + "\n");
}
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const notify = (method, params) => write({ jsonrpc: "2.0", method, params });
const sessions = new Map();
const clientPending = new Map();
let nextSession = 1;
let nextClient = 1;

const modelValue = (group, model) => JSON.stringify([group, model]);
const update = (sessionId, value) => notify("session/update", { sessionId, update: value });
const chunk = (sessionId, value) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });

function configOptions(state) {
  const value = modelValue(provider, state.model);
  const groups = [
    {
      group: "other-provider",
      name: "Other",
      options: models.map((model) => ({ value: modelValue("other-provider", model), name: model })),
    },
    {
      group: provider,
      name: "Classify",
      options: models.map((model) => ({ value: modelValue(provider, model), name: model })),
    },
  ];
  const options = [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: value, options: groups },
  ];
  const levels = reasoningFor(state.model);
  if (levels.length > 0) {
    const reasoning = { id: "reasoning_effort", name: "Reasoning effort", category: "thought_level", type: "select", currentValue: "", options: [{ value: "", name: "Provider default" }, ...levels.map((level) => ({ value: level, name: level }))] };
    if (state.effort !== undefined) reasoning.currentValue = state.effort;
    options.push(reasoning);
  }
  return options;
}

function ask(method, params) {
  const id = "c" + String(nextClient);
  nextClient += 1;
  return new Promise((resolve, reject) => {
    clientPending.set(id, { resolve, reject });
    write({ jsonrpc: "2.0", id, method, params });
  });
}

function writeSessionLog(state) {
  if (process.env.DSH_FAKE_SESSION_LOG !== "1") return;
  const root = process.env.DSH_HOME;
  if (root === undefined || root.length === 0) return;
  const dir = join(root, "sessions", "--synthetic--", state.sessionId);
  mkdirSync(dir, { recursive: true });
  const providerId = state.provider;
  const model = state.model;
  const lines = [
    { type: "session", version: 4, id: state.sessionId, createdAt: 1, cwd: "/synthetic", isSeeded: false, delegationDepth: 0 },
    { type: "request/context", seq: 1, time: 1, data: { provider: providerId, model } },
    {
      type: "assistant/attempt",
      seq: 2,
      time: 2,
      data: {
        turn: 1,
        step: 1,
        stream: [{ type: "chunk", time: 1, chunk: { type: "usage", usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 5, cacheWriteTokens: 1 } } }],
      },
    },
    {
      type: "assistant/message",
      seq: 3,
      time: 3,
      data: {
        turn: 1,
        step: 2,
        message: { source: { provider: providerId, model }, content: [{ type: "text", text: "done" }] },
        stream: [{ type: "chunk", time: 1, chunk: { type: "usage", usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 7, cacheWriteTokens: 2 } } }],
        usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 7, cacheWriteTokens: 2 },
      },
    },
  ];
  writeFileSync(join(dir, "session.v4.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
}

async function handle(method, params, id) {
  append("methods", method);
  if (method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
  if (method === "authenticate") return {};
  if (method === "session/new") {
    const sessionId = "dsh-session-" + String(nextSession) + "-" + String(process.pid);
    nextSession += 1;
    const state = { sessionId, provider, model: initialModel, effort: undefined, prompts: 0 };
    sessions.set(sessionId, state);
    append("sessions", sessionId);
    return { sessionId, configOptions: configOptions(state) };
  }
  if (method === "session/set_config_option") {
    const session = sessions.get(params.sessionId);
    if (session === undefined) throw new Error("unknown session");
    append("config-options", String(params.configId) + "=" + String(params.value));
    if (params.configId === "model") {
      const parsed = JSON.parse(String(params.value));
      session.provider = parsed[0];
      session.model = parsed[1];
    } else if (params.configId === "reasoning_effort") {
      session.effort = String(params.value);
    }
    return { configOptions: configOptions(session) };
  }
  if (method === "session/prompt") return prompt(params, id);
  throw new Error("the fake dsh agent has no " + method);
}

async function prompt(params, id) {
  const session = sessions.get(params.sessionId);
  if (session === undefined) throw new Error("unknown session");
  session.prompts += 1;
  session.cancelled = false;
  append("prompts", String(session.prompts));
  const said = params.prompt.map((block) => block.text ?? "").join("\n");
  append("prompt-log", said);
  chunk(session.sessionId, "working ");
  if (said.includes("DIE")) process.exit(3);
  if (said.includes("PROVIDER_FAIL")) {
    write({ jsonrpc: "2.0", id, error: { code: -32603, message: "turn failed: synthetic provider failure" } });
    return undefined;
  }
  if (said.includes("SLOW")) {
    await new Promise((resolve) => {
      if (session.cancelled) {
        resolve();
        return;
      }
      session.wake = resolve;
    });
    return { stopReason: "cancelled" };
  }
  if (said.includes("PERMISSION")) {
    const choice = await ask("session/request_permission", {
      sessionId: session.sessionId,
      toolCall: { toolCallId: "call-perm" },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    });
    mark("permission", String(choice?.outcome?.optionId ?? ""));
  }
  if (said.includes("TOOL")) {
    update(session.sessionId, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Read", kind: "read", status: "in_progress", rawInput: { path: "note.txt" } });
    update(session.sessionId, { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" });
  }
  writeSessionLog(session);
  update(session.sessionId, { sessionUpdate: "usage_update", used: 12, size: 100 });
  chunk(session.sessionId, "done");
  return { stopReason: "end_turn" };
}

process.on("SIGTERM", () => process.exit(0));

if (process.env.ACP_FAKE_STDERR_HANG === "1") {
  setInterval(() => undefined, 1000);
} else {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === undefined) {
      const pending = message.id === undefined ? undefined : clientPending.get(message.id);
      if (pending === undefined) return;
      clientPending.delete(message.id);
      if (message.error === undefined) pending.resolve(message.result);
      else pending.reject(new Error("the client rejected the request"));
      return;
    }
    if (message.id === undefined) {
      if (message.method !== "session/cancel") return;
      const session = sessions.get(message.params.sessionId);
      if (session === undefined) return;
      session.cancelled = true;
      mark("cancel", "cancel");
      if (session.wake !== undefined) session.wake();
      return;
    }
    handle(message.method, message.params, message.id).then(
      (result) => {
        if (result === undefined) return;
        write({ jsonrpc: "2.0", id: message.id, result });
      },
      (error) => write({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: error instanceof Error ? error.message : "error" } }),
    );
  });
}
`;
