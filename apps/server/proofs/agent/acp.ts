import { spawn, type ChildProcess } from "node:child_process";
import { field, list, Peer, RpcError, text, type Json, type Params } from "./jsonrpc.ts";

export const ACP_PROTOCOL_VERSION = 1;

export type ToolCall = { id: string; title: string; kind: string | undefined; rawInput: unknown };
export type PermissionAsk = { title: string; allowed: boolean };

export type Turn = {
  stopReason: string;
  text: string;
  toolCalls: ToolCall[];
  permissionAsks: PermissionAsk[];
  usage: unknown;
  ms: number;
  requestBytes: number;
};

type Collector = {
  text: string;
  toolCalls: Map<string, ToolCall>;
  permissionAsks: PermissionAsk[];
  usage: unknown;
};

export type PermissionPolicy = (title: string) => boolean;

export class AcpClient {
  readonly stderr: string[] = [];
  private readonly child: ChildProcess;
  private readonly peer: Peer;
  private readonly sessions = new Map<string, Collector>();

  constructor(command: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; allow: PermissionPolicy }) {
    const [bin, ...args] = command;
    if (!bin) throw new Error("empty agent command");
    this.child = spawn(bin, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
    const { stdin, stdout, stderr } = this.child;
    if (!stdin || !stdout || !stderr) throw new Error("agent stdio is not piped");
    stderr.setEncoding("utf8");
    stderr.on("data", (chunk: string) => {
      this.stderr.push(chunk);
    });
    this.peer = new Peer(stdout, stdin, {
      notify: (method, params) => {
        if (method === "session/update") this.update(params);
      },
      request: (method, params) => this.answer(method, params, options.allow),
    });
    this.child.on("exit", (code, signal) => {
      this.peer.fail(new Error(`agent exited (${signal ?? String(code)})`));
    });
    this.child.on("error", (error) => {
      this.peer.fail(error);
    });
  }

  initialize(): Promise<unknown> {
    return this.peer.request("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "classify-agent-proof", version: "0.0.0" },
    });
  }

  request(method: string, params: Params): Promise<unknown> {
    return this.peer.request(method, params);
  }

  async newSession(params: Params): Promise<{ sessionId: string; result: unknown }> {
    const result = await this.peer.request("session/new", params);
    const sessionId = text(field(result, "sessionId"));
    if (!sessionId) throw new Error("session/new returned no sessionId");
    return { sessionId, result };
  }

  async prompt(sessionId: string, prompt: Json[], options: { timeoutMs: number }): Promise<Turn> {
    const collector: Collector = { text: "", toolCalls: new Map(), permissionAsks: [], usage: undefined };
    this.sessions.set(sessionId, collector);
    const params = { sessionId, prompt };
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`no prompt response in ${String(options.timeoutMs)} ms`));
      }, options.timeoutMs);
    });
    try {
      const result = await Promise.race([this.peer.request("session/prompt", params), timeout]);
      return {
        stopReason: text(field(result, "stopReason")) ?? "missing",
        text: collector.text,
        toolCalls: [...collector.toolCalls.values()],
        permissionAsks: collector.permissionAsks,
        usage: field(result, "usage") ?? collector.usage,
        ms: Math.round(performance.now() - started),
        requestBytes: Buffer.byteLength(JSON.stringify(params)),
      };
    } finally {
      clearTimeout(timer);
      this.sessions.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    this.peer.notify("session/cancel", { sessionId });
  }

  close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const term = setTimeout(() => this.child.kill("SIGTERM"), 1000);
      const kill = setTimeout(() => this.child.kill("SIGKILL"), 4000);
      this.child.once("exit", () => {
        clearTimeout(term);
        clearTimeout(kill);
        resolve();
      });
      this.child.stdin?.end();
    });
  }

  private update(params: unknown): void {
    const collector = this.sessions.get(text(field(params, "sessionId")) ?? "");
    if (!collector) return;
    const update = field(params, "update");
    const kind = text(field(update, "sessionUpdate"));
    if (kind === "agent_message_chunk") {
      const content = field(update, "content");
      if (field(content, "type") === "text") collector.text += text(field(content, "text")) ?? "";
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      const id = text(field(update, "toolCallId")) ?? "";
      const known = collector.toolCalls.get(id);
      collector.toolCalls.set(id, {
        id,
        title: text(field(update, "title")) ?? known?.title ?? "",
        kind: text(field(update, "kind")) ?? known?.kind,
        rawInput: field(update, "rawInput") ?? known?.rawInput,
      });
    } else if (kind === "usage_update") {
      collector.usage = update;
    }
  }

  private answer(method: string, params: unknown, allow: PermissionPolicy): Promise<unknown> {
    if (method !== "session/request_permission") {
      return Promise.reject(new RpcError(-32601, `the proof client does not serve ${method}`));
    }
    const title = text(field(params, "toolCall", "title")) ?? "";
    const allowed = allow(title);
    this.sessions.get(text(field(params, "sessionId")) ?? "")?.permissionAsks.push({ title, allowed });
    const options = list(field(params, "options"));
    const wanted = allowed ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
    const option = options.find((candidate) => wanted.includes(text(field(candidate, "kind")) ?? ""));
    const optionId = text(field(option, "optionId"));
    return Promise.resolve(
      optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } },
    );
  }
}
