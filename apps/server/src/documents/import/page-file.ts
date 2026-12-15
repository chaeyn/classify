export interface PageFile {
  readonly title: string;
  readonly props: Record<string, unknown>;
  readonly body: string;
}

export async function pageMarkdown(page: PageFile): Promise<{
  readonly fileName: string;
  readonly markdown: string;
}> {
  const fileName = pageFileName(page.title);
  const props = exportedProps(page.props);
  if (Object.keys(props).length === 0) return { fileName, markdown: page.body };
  const { stringify } = await import("yaml");
  const front = stringify(props).trimEnd();
  return { fileName, markdown: `---\n${front}\n---\n${page.body}` };
}

function pageFileName(title: string): string {
  const base =
    title
      .split(/[/\\]/)
      .pop()
      ?.replace(/[\r\n]/g, " ")
      .trim() || "Untitled";
  return base.toLowerCase().endsWith(".md") ? base : `${base}.md`;
}

function exportedProps(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(props).sort()) {
    const value = exportValue(props[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function exportValue(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "start" && typeof value.start === "string") {
    return value.start;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
