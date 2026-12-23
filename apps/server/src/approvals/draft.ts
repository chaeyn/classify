import type { DraftPreview } from "@chaeyn/classify-protocol";

const PREVIEW_LIMIT = 4_000;
const NAME_LIMIT = 128;
const ROW_LIMIT = 64;
const ATTACHMENT_LIMIT = 20;

export interface DraftMapping {
  readonly to: string;
  readonly body: string;
  readonly subject?: string;
  readonly attachments?: string;
}

export interface DraftSubject {
  readonly address: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly mapping: DraftMapping | null;
}

export function buildDraftPreview(subject: DraftSubject): DraftPreview {
  if (subject.mapping === null) {
    return { form: "table", address: subject.address, rows: tableRows(subject.arguments) };
  }
  return {
    form: "mapped",
    address: subject.address,
    to: textField(subject.arguments, subject.mapping.to),
    subject: subject.mapping.subject === undefined ? null : textField(subject.arguments, subject.mapping.subject),
    body: textField(subject.arguments, subject.mapping.body),
    attachments: attachmentField(subject.arguments, subject.mapping.attachments),
  };
}

function tableRows(args: Readonly<Record<string, unknown>>): { readonly name: string; readonly value: string }[] {
  const names = Object.keys(args)
    .filter((name) => name.length > 0 && name.length <= NAME_LIMIT)
    .sort();
  return names.slice(0, ROW_LIMIT).map((name) => ({ name, value: cell(args[name]) }));
}

function textField(args: Readonly<Record<string, unknown>>, field: string): string | null {
  const value = args[field];
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) return clip(value.join(", "));
  return typeof value === "string" ? clip(value) : null;
}

function attachmentField(args: Readonly<Record<string, unknown>>, field: string | undefined): string[] {
  if (field === undefined) return [];
  const value = args[field];
  if (typeof value === "string") return [clip(value)];
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    items.push(clip(item));
    if (items.length === ATTACHMENT_LIMIT) break;
  }
  return items;
}

function cell(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return clip(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return clip(String(value));
  return clip(JSON.stringify(value));
}

function clip(value: string): string {
  return value.length <= PREVIEW_LIMIT ? value : value.slice(0, PREVIEW_LIMIT);
}
