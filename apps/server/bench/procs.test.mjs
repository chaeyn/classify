import { describe, expect, it } from "vitest";
import { categorizeProcess, parseArgs, sumByCategory, treeRows } from "./procs.mjs";

const ROOT = 100;

function row(pid, ppid, argv, rssMb = 0, pssMb = 0) {
  return { pid, ppid, argv, rssBytes: rssMb * 1048576, pssBytes: pssMb * 1048576 };
}

describe("server process bench", () => {
  it("reads options and rejects bad ones", () => {
    expect(parseArgs([])).toEqual({ conversations: 3, json: null, home: null });
    expect(parseArgs(["--conversations", "2", "--json", "out.json", "--home", "/tmp/classify-home"])).toEqual({
      conversations: 2,
      json: "out.json",
      home: "/tmp/classify-home",
    });
    expect(() => parseArgs(["--conversations", "0"])).toThrow(/at least 1/);
    expect(() => parseArgs(["--conversations", "1.5"])).toThrow(/whole number/);
    expect(() => parseArgs(["--home", ""])).toThrow(/needs a path/);
    expect(() => parseArgs(["--fast"])).toThrow(/unknown argument/);
  });

  it("categorizes daemon, adapter, Claude Code, mcp-stdio, and other rows", () => {
    expect(categorizeProcess(row(ROOT, 1, ["node", "/srv/dist/cli/bin.js", "serve"]), ROOT)).toBe("daemon");
    expect(
      categorizeProcess(
        row(101, ROOT, ["node", "/home/maru/engines/claude-agent-acp-0.108.1/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"]),
        ROOT,
      ),
    ).toBe("adapter");
    expect(
      categorizeProcess(
        row(102, 101, [
          "/home/maru/engines/claude-agent-acp-0.108.1/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude",
          "--output-format",
          "stream-json",
        ]),
        ROOT,
      ),
    ).toBe("claude-code");
    expect(
      categorizeProcess(row(103, 102, ["node", "/srv/dist/providers/agent/mcp-stdio.js"]), ROOT),
    ).toBe("mcp-stdio");
    expect(categorizeProcess(row(104, ROOT, ["sh", "-c", "sleep 10"]), ROOT)).toBe("other");
  });

  it("keeps only the descendants of the daemon and sums each category", () => {
    const rows = [
      row(1, 0, ["systemd"], 9, 9),
      row(ROOT, 1, ["node", "/srv/dist/cli/bin.js", "serve"], 120, 80),
      row(101, ROOT, ["node", "/engines/claude-agent-acp-0.108.1/dist/index.js"], 140, 90),
      row(102, 101, ["/engines/claude-agent-acp-0.108.1/vendor/claude"], 200, 150),
      row(103, 102, ["node", "/srv/dist/providers/agent/mcp-stdio.js"], 50, 10),
      row(104, ROOT, ["sh", "-c", "cat"], 5, 1),
    ];
    const tree = treeRows(rows, ROOT);
    expect(tree.map((item) => item.pid)).toEqual([ROOT, 101, 102, 103, 104]);
    const totals = sumByCategory(tree, ROOT);
    expect(totals.map((item) => [item.category, item.count, item.rssBytes / 1048576, item.pssBytes / 1048576])).toEqual([
      ["daemon", 1, 120, 80],
      ["adapter", 1, 140, 90],
      ["claude-code", 1, 200, 150],
      ["mcp-stdio", 1, 50, 10],
      ["other", 1, 5, 1],
    ]);
  });
});
