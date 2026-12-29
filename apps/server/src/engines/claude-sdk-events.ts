import { redactStoredText } from "../tools/redact.js";
import { deriveStepMeta } from "../tools/step-meta.js";
import { bounded, clip, type TranscriptRow } from "./transcript.js";

export type SdkMessage = { readonly type: string } & Readonly<Record<string, unknown>>;

export type SdkUsage = {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly costUsd: number;
};

type SdkOutcome =
  | { readonly kind: "done"; readonly text: string; readonly usage: SdkUsage }
  | { readonly kind: "failed"; readonly error: string; readonly usage: SdkUsage }
  | { readonly kind: "interrupted"; readonly usage: SdkUsage };

const SUMMARY_MAX = 200;
const ARGUMENTS_MAX = 4000;
const RESULT_MAX = 8000;
const ERROR_MAX = 600;
const MIN_SECRET = 8;
const ABORTED = new Set(["aborted_streaming", "aborted_tools"]);

const FIELD_BY_TOOL: Readonly<Record<string, readonly string[]>> = {
  Bash: ["command"],
  Read: ["file_path"],
  Edit: ["file_path"],
  Write: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Glob: ["pattern"],
  Grep: ["pattern"],
  WebFetch: ["url"],
  WebSearch: ["query"],
  Task: ["description"],
  Agent: ["description"],
};

export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let next = text;
  for (const secret of secrets) {
    if (secret.length >= MIN_SECRET) next = next.split(secret).join("[redacted]");
  }
  return next;
}

export function toolSummary(tool: string, input: unknown, secrets: readonly string[] = []): string {
  const record = asRecord(input);
  for (const name of FIELD_BY_TOOL[tool] ?? []) {
    const value = record[name];
    if (typeof value === "string" && value.length > 0) return safe(value, secrets);
  }
  if (Object.keys(record).length === 0) return "";
  return safe(JSON.stringify(record), secrets);
}

export class SdkRows {
  private all: TranscriptRow[] = [];
  private readonly steps = new Map<string, number>();
  private readonly secrets: readonly string[];

  constructor(secrets: readonly string[] = []) {
    this.secrets = secrets;
  }

  get rows(): readonly TranscriptRow[] {
    return this.all;
  }

  user(text: string): void {
    this.all = [...this.all, { kind: "user", text: safeBlock(text, this.secrets) }];
  }

  apply(message: SdkMessage): boolean {
    if (asRecord(message)["parent_tool_use_id"] !== null && asRecord(message)["parent_tool_use_id"] !== undefined) return false;
    if (message.type === "assistant") return this.assistant(message);
    if (message.type === "user") return this.toolResults(message);
    return false;
  }

  private assistant(message: SdkMessage): boolean {
    let changed = false;
    for (const block of blocksOf(message)) {
      const type = block["type"];
      if (type === "text" && typeof block["text"] === "string" && block["text"].trim().length > 0) {
        this.all = [...this.all, { kind: "assistant", text: safeBlock(block["text"], this.secrets) }];
        changed = true;
      }
      if (type === "tool_use" && typeof block["id"] === "string") {
        const tool = typeof block["name"] === "string" ? block["name"] : "tool";
        const input = block["input"] ?? null;
        const inputJson = JSON.stringify(input);
        const meta = deriveStepMeta({ tool, arguments: input });
        this.steps.set(block["id"], this.all.length);
        this.all = [
          ...this.all,
          {
            kind: "step",
            id: block["id"],
            tool,
            summary: toolSummary(tool, block["input"], this.secrets),
            state: "running",
            arguments: bounded(safeBlock(inputJson, this.secrets), ARGUMENTS_MAX),
            stepKind: meta.kind,
            ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
          },
        ];
        changed = true;
      }
    }
    return changed;
  }

  private toolResults(message: SdkMessage): boolean {
    let changed = false;
    for (const block of blocksOf(message)) {
      if (block["type"] !== "tool_result" || typeof block["tool_use_id"] !== "string") continue;
      const index = this.steps.get(block["tool_use_id"]);
      const row = index === undefined ? undefined : this.all[index];
      if (index === undefined || row === undefined || row.kind !== "step") continue;
      const state = block["is_error"] === true ? "error" : "done";
      const output = toolResultText(block["content"]);
      const result = output.length === 0 ? {} : { result: bounded(safeBlock(output, this.secrets), RESULT_MAX) };
      this.all = this.all.map((item, at) => (at === index ? { ...row, state, ...result } : item));
      changed = true;
    }
    return changed;
  }

  closeOpenSteps(state: "done" | "error"): boolean {
    let changed = false;
    this.all = this.all.map((row) => {
      if (row.kind !== "step" || row.state !== "running") return row;
      changed = true;
      return { ...row, state };
    });
    return changed;
  }
}

export function outcomeOf(message: SdkMessage, secrets: readonly string[] = []): SdkOutcome | null {
  if (message.type !== "result") return null;
  const record = asRecord(message);
  const usage = usageOf(record);
  const reason = record["terminal_reason"];
  if (typeof reason === "string" && ABORTED.has(reason)) return { kind: "interrupted", usage };
  const subtype = typeof record["subtype"] === "string" ? record["subtype"] : "";
  if (subtype === "success" && record["is_error"] !== true) {
    return { kind: "done", text: typeof record["result"] === "string" ? record["result"] : "", usage };
  }
  return { kind: "failed", error: errorText(record, subtype, secrets), usage };
}

export function sessionOf(message: SdkMessage): string | null {
  const id = asRecord(message)["session_id"];
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function modelOf(message: SdkMessage): string | null {
  if (message.type !== "system" || asRecord(message)["subtype"] !== "init") return null;
  const model = asRecord(message)["model"];
  return typeof model === "string" && model.length > 0 ? model : null;
}

function errorText(record: Record<string, unknown>, subtype: string, secrets: readonly string[]): string {
  const errors = record["errors"];
  const listed = Array.isArray(errors) ? errors.filter((item): item is string => typeof item === "string") : [];
  const result = typeof record["result"] === "string" ? record["result"] : "";
  const status = typeof record["api_error_status"] === "number" ? ` (HTTP ${String(record["api_error_status"])})` : "";
  const text = listed.length > 0 ? listed.join("; ") : result.length > 0 ? result : subtype.replaceAll("_", " ");
  const named = text.length > 0 ? text : "the Claude Agent SDK reported an error";
  return safeBlock(`${named}${status}`, secrets).slice(0, ERROR_MAX);
}

function usageOf(record: Record<string, unknown>): SdkUsage {
  const usage = asRecord(record["usage"]);
  return {
    input: count(usage["input_tokens"]),
    output: count(usage["output_tokens"]),
    cacheRead: count(usage["cache_read_input_tokens"]),
    cacheWrite: count(usage["cache_creation_input_tokens"]),
    costUsd: typeof record["total_cost_usd"] === "number" && Number.isFinite(record["total_cost_usd"]) ? record["total_cost_usd"] : 0,
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") parts.push(record["text"]);
  }
  return parts.join("\n");
}

function blocksOf(message: SdkMessage): readonly Record<string, unknown>[] {
  const content = asRecord(asRecord(message)["message"])["content"];
  if (!Array.isArray(content)) return [];
  return content.map((item) => asRecord(item));
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function safe(text: string, secrets: readonly string[]): string {
  return clip(redactStoredText(scrubSecrets(text, secrets)).replace(/\s+/g, " ").trim(), SUMMARY_MAX);
}

function safeBlock(text: string, secrets: readonly string[]): string {
  return redactStoredText(scrubSecrets(text, secrets));
}
