import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { formatDate } from "./moment.js";

const LINK_FORMATS = ["shortest", "relative", "absolute"] as const;
export type LinkFormat = (typeof LINK_FORMATS)[number];

interface DailyNoteSettings {
  readonly folder: string;
  readonly format: string;
  readonly template: string;
}

interface TemplateSettings {
  readonly folder: string;
  readonly dateFormat: string;
  readonly timeFormat: string;
}

interface ObsidianSettings {
  readonly linkFormat: LinkFormat;
  readonly daily: DailyNoteSettings;
  readonly templates: TemplateSettings;
}

interface TemplateValues {
  readonly title: string;
  readonly date: Date;
  readonly dateFormat: string;
  readonly timeFormat: string;
}

const TEMPLATE_VARIABLE = /\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/giu;

export async function readObsidianSettings(root: string): Promise<ObsidianSettings> {
  const [app, daily, templates] = await Promise.all(["app.json", "daily-notes.json", "templates.json"].map((name) => readConfig(root, name)));
  const format = text(app?.["newLinkFormat"], "shortest");
  return {
    linkFormat: LINK_FORMATS.find((item) => item === format) ?? "shortest",
    daily: {
      folder: text(daily?.["folder"], ""),
      format: text(daily?.["format"], "YYYY-MM-DD"),
      template: text(daily?.["template"], ""),
    },
    templates: {
      folder: text(templates?.["folder"], ""),
      dateFormat: text(templates?.["dateFormat"], "YYYY-MM-DD"),
      timeFormat: text(templates?.["timeFormat"], "HH:mm"),
    },
  };
}

export function applyTemplate(template: string, values: TemplateValues): string {
  return template.replace(TEMPLATE_VARIABLE, (_match, name: string, format: string | undefined) => {
    const key = name.toLowerCase();
    if (key === "title") return values.title;
    const given = format?.trim();
    const fallback = key === "date" ? values.dateFormat : values.timeFormat;
    return formatDate(values.date, given === undefined || given.length === 0 ? fallback : given);
  });
}

async function readConfig(root: string, name: string): Promise<Readonly<Record<string, unknown>> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(root, ".obsidian", name), "utf8"));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}
