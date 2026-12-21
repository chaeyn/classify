const SECTION_TITLES = new Set([
  "Earlier conversation",
  "Instructions",
  "Soul",
  "Profile",
  "Facts",
  "Vault",
  "Brief",
  "Decisions",
  "Classify",
  "Skills",
  "Routing",
  "Connectors",
  "Reactions",
  "Team memory",
]);

export const SYSTEM_NOTE_HEADER =
  "[system prompt] These sections changed since this conversation started. Use them in place of the earlier ones.";

type Section = {
  readonly key: string;
  readonly heading: string | null;
  readonly text: string;
};

export function changedSystemNote(before: string, after: string): string | null {
  if (before === after) return null;
  const previous = sectionsOf(before);
  const next = sectionsOf(after);
  const previousText = new Map(previous.map((section) => [section.key, section.text]));
  const nextKeys = new Set(next.map((section) => section.key));
  const changed = next.filter((section) => previousText.get(section.key) !== section.text);
  const removed = previous.filter((section) => !nextKeys.has(section.key));
  if (changed.length === 0 && removed.length === 0) return null;
  return [
    SYSTEM_NOTE_HEADER,
    ...changed.map((section) => section.text),
    ...removed.map((section) => `[removed] ${section.heading ?? "the opening text"}`),
  ].join("\n\n");
}

function sectionsOf(system: string): Section[] {
  if (system.length === 0) return [];
  const sections: Section[] = [];
  const seen = new Map<string, number>();
  let name = "preamble";
  let lines: string[] = [];
  const flush = (): void => {
    const text = lines.join("\n").trim();
    if (text.length > 0) {
      const count = seen.get(name) ?? 0;
      seen.set(name, count + 1);
      sections.push({ key: `${name}\0${String(count)}`, heading: name === "preamble" ? null : name, text });
    }
    lines = [];
  };
  for (const line of system.split("\n")) {
    const title = line.startsWith("# ") ? line.slice(2).trim() : "";
    if (title.length > 0 && SECTION_TITLES.has(title)) {
      flush();
      name = `# ${title}`;
    } else if (/^\[(?:budget|cut)\]/.test(line)) {
      flush();
      name = "[budget]";
    }
    lines.push(line);
  }
  flush();
  return sections;
}
