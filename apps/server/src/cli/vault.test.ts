import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FeatureMissingError } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { embeddingsLines, parseVaultArgs, runLine, runVault, SEMANTIC_DOWN } from "./vault.js";

describe("classify vault", () => {
  it("prints the status with no arguments and resolves a relative folder for use", () => {
    expect(parseVaultArgs([])).toEqual({ action: "status" });
    expect(parseVaultArgs(["use", "notes", "--init-git"], "/home/test-box")).toEqual({
      action: "use",
      path: "/home/test-box/notes",
      initGit: true,
      bring: false,
    });
    expect(parseVaultArgs(["use", "/vaults/test-box"])).toEqual({ action: "use", path: "/vaults/test-box", initGit: false, bring: false });
    expect(parseVaultArgs(["use", "/vaults/test-box", "--bring"])).toEqual({ action: "use", path: "/vaults/test-box", initGit: false, bring: true });
  });

  it("refuses a missing folder and unknown options", () => {
    expect(() => parseVaultArgs(["use"])).toThrow(UsageError);
    expect(() => parseVaultArgs(["use", "a", "--force"])).toThrow(UsageError);
    expect(() => parseVaultArgs(["open"])).toThrow(UsageError);
  });

  it("sets and clears the embeddings server", () => {
    expect(parseVaultArgs(["embeddings", "http://127.0.0.1:11434", "--model", "nomic-embed-text"])).toEqual({
      action: "embeddings",
      url: "http://127.0.0.1:11434",
      model: "nomic-embed-text",
    });
    expect(parseVaultArgs(["embeddings", "off"])).toEqual({ action: "embeddings", url: null, model: null });
    expect(() => parseVaultArgs(["embeddings"])).toThrow(UsageError);
    expect(() => parseVaultArgs(["embeddings", "127.0.0.1:11434"])).toThrow(UsageError);
    expect(() => parseVaultArgs(["embeddings", "off", "--model", "x"])).toThrow(UsageError);
    expect(() => parseVaultArgs(["embeddings", "http://127.0.0.1", "--model"])).toThrow(UsageError);
  });

  it("prints the semantic search line only when a server is set", () => {
    expect(embeddingsLines(undefined)).toBe("");
    expect(embeddingsLines({ url: "http://127.0.0.1:11434", local: true, answering: true, model: "nomic-embed-text" })).toBe("Semantic search: http://127.0.0.1:11434 (local, model nomic-embed-text)\n");
    expect(embeddingsLines({ url: "https://embed.example.com", local: false, answering: false })).toBe(
      `Semantic search: https://embed.example.com (external; private folders and local-only sources are not sent)\n${SEMANTIC_DOWN}\n`,
    );
  });

  it("prints the last tidy run in one line", () => {
    const run = { kind: "tidy", started: "2026-12-12T03:00:00.000Z", ended: "2026-12-12T03:00:02.000Z", seen: 12, written: 1, proposals: 2, inputTokens: 0, outputTokens: 0 } as const;
    expect(runLine(undefined)).toBe("Tidying has not run yet");
    expect(runLine(run)).toBe("Last tidy run 2026-12-12 03:00 UTC: 12 notes seen, 1 note written, 2 proposals");
    expect(runLine({ ...run, kind: "lint", proposals: 1, error: "disk full" })).toBe("Last lint run 2026-12-12 03:00 UTC: 12 notes seen, 1 note written, 1 proposal; failed: disk full");
  });

  it("says a newer Classify Server is needed when the server has no vault.embeddings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-vault-old-"));
    const socketPath = join(dir, "daemon.sock");
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        methods.push(method);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id, ok: false, error: { code: "unknown_method", message: `unknown method ${method}` } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(socketPath, resolve);
    });
    try {
      const refused = runVault({ action: "embeddings", url: "http://127.0.0.1:11434", model: null }, socketPath);
      await expect(refused).rejects.toThrow(FeatureMissingError);
      await expect(refused).rejects.toThrow("This needs a newer Classify Server. Update Classify Server.");
      expect(methods).toEqual(["vault.embeddings"]);
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
      });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
