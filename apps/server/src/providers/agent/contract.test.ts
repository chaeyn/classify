import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closeAgentProcesses, createAgentProvider } from "./index.js";

const enabled = process.env.CLASSIFY_AGENT_CONTRACT === "1";

describe.skipIf(!enabled)("claude agent contract", () => {
  it("streams a short reply through the pinned adapter", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "classify-agent-contract-"));
    const provider = createAgentProvider();
    const events = [];
    try {
      for await (const event of provider.stream(
        {
          model: "",
          messages: [{ role: "user", text: "Reply with the single word ok." }],
          signal: AbortSignal.timeout(60_000),
        },
        { id: "contract-claude", provider: "claude", wire: "agent" },
        { cwd },
      )) {
        events.push(event);
      }
      expect(events.some((event) => event.type === "done")).toBe(true);
    } finally {
      await closeAgentProcesses();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
