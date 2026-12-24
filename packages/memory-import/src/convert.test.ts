import { describe, expect, it } from "vitest";
import { convert, toDirective } from "./convert.js";
import { parseExport, ExportFormatError } from "./export.js";
import { render } from "./render.js";
import { FAKE_PASSWORD, FAKE_TOKEN, syntheticExport } from "./fixture.test-util.js";

function run() {
  const exports = Object.entries(syntheticExport()).map(([file, raw]) => parseExport(file, raw));
  const conversion = convert(exports);
  return { conversion, files: render(conversion) };
}

describe("convert", () => {
  it("writes profile.md directives in imperative form with observed and status lines", () => {
    const user = run().files.get("profile.md") ?? "";
    expect(user).toContain("- Address the user as 'Captain'.\n  <!-- observed: 2030-01-01 | status: active -->");
    expect(user).toContain("- Use Etc/UTC as the user's time zone.\n  <!-- observed: unknown | status: active -->");
    expect(user).toContain("- Communicate with the user in English.");
    expect(user).not.toContain("hostname");
  });

  it("merges duplicate facts across bots and keeps the latest observation", () => {
    const { conversion, files } = run();
    const short = conversion.directives.filter((d) => /short replies/i.test(d.text));
    expect(short).toHaveLength(1);
    expect(short[0]?.observed).toBe("2030-02-01");
    expect(files.get("profile.md")).toContain("<!-- from: Alpha, Beta -->");
  });

  it("routes non-profile facts to the owning bot's facts file with an as-of date", () => {
    const { files } = run();
    expect(files.get("bots/alpha/memory/facts.md")).toContain("- The user's laptop hostname is test-laptop.local. (2030-01-01)");
    expect(files.get("bots/alpha/memory/facts.md")).toContain("staging server named test-box. (2030-01-02)");
    expect(files.get("bots/beta/memory/facts.md")).toContain("staging server named test-box. (date unknown)");
  });

  it("sends journal entries to the episodic folder of the named bot", () => {
    const { files } = run();
    expect(files.get("bots/alpha/memory/episodic/2030-01-03.md")).toContain("- imported: Ran the nightly sync, exit 0.");
    expect(files.get("bots/alpha/memory/episodic/2030-01-05.md")).toContain("- imported: Shipped the demo build.");
    expect(files.get("bots/alpha/memory/episodic/2030-01-10.md")).toContain("- imported: Ran the nightly sync, exit 0.");
    expect(files.get("bots/alpha/memory/facts.md")).not.toContain("nightly sync");
  });

  it("writes nothing outside the Classify layout", () => {
    const paths = [...run().files.keys()];
    expect(paths.filter((path) => path.endsWith(".md")).every((path) => /^(?:profile|routines|skills|redactions)\.md$|^bots\/[^/]+\/memory\/(?:facts\.md|episodic\/[^/]+\.md)$/.test(path))).toBe(true);
    const all = paths.join("\n");
    expect(all).not.toContain("agents/");
    expect(all).not.toContain("USER.md");
    expect(all).not.toContain("MEMORY.md");
  });

  it("drops secret-bearing entries and reports only file and field", () => {
    const { conversion, files } = run();
    const all = [...files.values()].join("\n");
    expect(all).not.toContain(FAKE_TOKEN);
    expect(all).not.toContain(FAKE_PASSWORD);
    expect(all).not.toContain("deploy token");
    const report = files.get("redactions.md") ?? "";
    expect(report).toContain("| export-alpha-part1.json | bots[0].memories[3] | assigned-credential, openai-style-key |");
    expect(report).toContain("| export-alpha-part1.json | bots[0].apps[0].mcp_url |");
    expect(report).toContain("| export-alpha-part1.json | bots[0].routines[5].instruction | assigned-credential |");
    expect(conversion.counts.droppedForSecrets).toBe(1);
  });

  it("withholds secrets found in names, schedules and skill lists", () => {
    const { files } = run();
    const all = [...files.keys(), ...files.values()].join("\n");
    expect(all).not.toContain(FAKE_TOKEN);
    expect(all).not.toContain(FAKE_PASSWORD);
    expect(all).not.toMatch(/Gamma password|Leaky|key sk-/);
    expect(files.get("bots/agent-4/memory/facts.md")).toContain("- Keeps a test fact.");
    expect(files.get("routines.md")).toContain("## beta: <withheld: looks like a secret>");
  });

  it("proposes a classify routine add command per routine without creating anything", () => {
    const report = run().files.get("routines.md") ?? "";
    expect(report).toContain(
      "`classify routine add --bot alpha --name 'Morning brief' --prompt 'Send the morning brief.' --days mon,tue,wed,thu,fri --at 08:00 --tz Asia/Seoul`",
    );
    expect(report).toContain("--days sun,mon,tue,wed,thu,fri,sat --at 20:00 --tz Etc/UTC --enabled false");
    expect(report).toContain("`classify routine add --bot alpha --name 'Hourly check' --prompt 'Check the queue.' --every 30`");
    expect(report).toContain(
      "`classify routine add --bot alpha --name 'Reminder' --prompt 'Ping me once.' --once '2030-06-01T09:00:00Z'`",
    );
    expect(report).toContain("## alpha: Vague reminder");
    expect(report).toMatch(/## alpha: Vague reminder[\s\S]*?- No command: the Grok schedule text names no time Classify can store/);
    expect(report).toMatch(/## alpha: Secret when[\s\S]*?- No command: the Grok schedule text names no time Classify can store/);
    expect(report).not.toMatch(/## alpha: Secret when[\s\S]*?--once/);
    expect(report).toContain("- No command: a day-of-month or month rule has no Classify form");
    expect(report).toContain("- Grok schedule text: <withheld: looks like a secret>");
    expect(report).toContain("- Prompt summary: withheld, the instruction contains a secret");
    expect(report).toContain("unknown trigger 'carrier-pigeon'");
    expect(report).not.toContain("cron add");
  });

  it("deduplicates skills across bots and split files", () => {
    const { conversion } = run();
    expect(conversion.skills).toContainEqual({ name: "summarize", description: "Summarize a thread.", agents: ["alpha", "beta"], copies: 3 });
  });

  it("counts inputs and outputs", () => {
    expect(run().conversion.counts).toMatchObject({
      files: 4,
      bots: 3,
      input: { memories: 6, userFacts: 7, routines: 11, skillEntries: 4 },
      directives: 4,
      facts: 4,
      journal: 3,
      routines: 11,
      uniqueSkills: 2,
    });
  });
});

describe("toDirective", () => {
  it("keeps the original wording when no rephrase rule matches", () => {
    expect(toDirective("The user prefers PDFs over HWP files.")).toBe("Honor this preference: The user prefers PDFs over HWP files.");
    expect(toDirective("The user's full name is Test Person")).toBe("Remember this about the user: The user's full name is Test Person.");
  });
});

describe("parseExport", () => {
  it("rejects files that are not Grok bot exports", () => {
    expect(() => parseExport("x.json", { format: "other", version: 1 })).toThrow(ExportFormatError);
    expect(() => parseExport("x.json", { format: "grok-bot-export", version: 1, bots: [{ name: "A", memories: [1] }] })).toThrow(
      "bots[0].memories[0] must be a string",
    );
  });
});
