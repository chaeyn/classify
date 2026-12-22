import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acpSessionState } from "./acp-session-probe.js";

describe("ACP session probe", () => {
  it("runs in a scratch folder under the data directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "acp-probe-"));
    try {
      const dataDir = join(root, "data");
      const cwdFile = join(root, "cwd.txt");
      const agent = join(root, "agent.mjs");
      writeFileSync(
        agent,
        `import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = message.method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} } : message.method === "session/new" ? { sessionId: "synthetic-session" } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});
`,
      );
      const state = await acpSessionState(process.execPath, [agent], process.env, "Test", dataDir);
      expect(state).toBe("signed-in");
      const expected = join(dataDir, "tmp", "probes", "acp-session");
      expect(readFileSync(cwdFile, "utf8")).toBe(expected);
      expect(statSync(expected).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
