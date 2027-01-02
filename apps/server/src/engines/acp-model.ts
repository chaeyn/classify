import { EFFORT_LADDER, closestEffort } from "../models/rank.js";
import { field, list, text } from "../providers/agent/jsonrpc.js";

const ACP_DEFAULT_EFFORT = "high";
const REASONING_CONFIG_ID = "reasoning_effort";

export type AcpModelEntry = {
  readonly value: string;
  readonly provider: string | null;
  readonly model: string;
  readonly name?: string;
};

export type AcpReasoningOption = {
  readonly id: string;
  readonly levels: readonly string[];
};

export function acpEffortLevel(levels: readonly string[], effort: string | null | undefined): string | null {
  const wanted = effort !== null && effort !== undefined && EFFORT_LADDER.includes(effort) ? effort : ACP_DEFAULT_EFFORT;
  return closestEffort(levels.filter((level) => EFFORT_LADDER.includes(level)), wanted);
}

export function acpSessionModel(offered: readonly string[], wanted: string, effort: string | null | undefined): string | null {
  if (offered.includes(wanted)) return wanted;
  const prefix = `${wanted}-`;
  const levels = offered.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
  const level = acpEffortLevel(levels, effort);
  return level === null ? null : `${prefix}${level}`;
}

export function decodeAcpModelValue(value: string): { readonly provider: string; readonly model: string } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      parsed[0].length > 0 &&
      parsed[1].length > 0
    ) {
      return { provider: parsed[0], model: parsed[1] };
    }
  } catch {
    return null;
  }
  return null;
}

export function acpModelEntries(rawOptions: unknown): { readonly grouped: boolean; readonly entries: readonly AcpModelEntry[] } {
  const entries: AcpModelEntry[] = [];
  let grouped = false;
  for (const item of list(rawOptions)) {
    const nested = field(item, "options");
    if (Array.isArray(nested) || field(item, "group") !== undefined) {
      grouped = true;
      for (const option of list(nested)) {
        const entry = acpModelEntry(option);
        if (entry !== null) entries.push(entry);
      }
      continue;
    }
    const entry = acpModelEntry(item);
    if (entry !== null) entries.push(entry);
  }
  return { grouped, entries };
}

function acpModelEntry(option: unknown): AcpModelEntry | null {
  const value = text(field(option, "value"));
  if (value === undefined || value.length === 0) return null;
  const pair = decodeAcpModelValue(value);
  const name = text(field(option, "name"));
  return {
    value,
    provider: pair?.provider ?? null,
    model: pair?.model ?? value,
    ...(name === undefined || name.length === 0 ? {} : { name }),
  };
}

export function acpMatchGroupedModel(
  entries: readonly AcpModelEntry[],
  wanted: string,
  provider: string | undefined,
): AcpModelEntry | null {
  const matches = entries.filter((entry) => entry.model === wanted);
  if (matches.length === 0) return null;
  if (provider !== undefined) {
    const preferred = matches.find((entry) => entry.provider === provider);
    if (preferred !== undefined) return preferred;
  }
  return matches[0] ?? null;
}

export function acpCurrentModelLabel(entries: readonly AcpModelEntry[], current: string | null): string | null {
  if (current === null) return null;
  const matched = entries.find((entry) => entry.value === current);
  if (matched !== undefined) return matched.model;
  return decodeAcpModelValue(current)?.model ?? current;
}

export function acpReasoningOption(configOptions: unknown): AcpReasoningOption | null {
  const options = list(configOptions);
  const option =
    options.find((item) => text(field(item, "id")) === REASONING_CONFIG_ID) ??
    options.find((item) => text(field(item, "category")) === "thought_level");
  if (option === undefined) return null;
  const id = text(field(option, "id")) ?? REASONING_CONFIG_ID;
  const levels = list(field(option, "options"))
    .map((item) => text(field(item, "value")))
    .filter((value): value is string => value !== undefined && value.length > 0);
  return { id, levels };
}
