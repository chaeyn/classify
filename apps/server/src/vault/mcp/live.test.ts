import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../../cli/client.js";
import { run } from "../../cli/run.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe.skipIf(process.env["CLASSIFY_DOCUMENTS_MCP_LIVE"] !== "1")("Claude Code against the documents endpoint", () => {
  it("searches a synthetic document and appends to the inbox", async () => {
    const { home, dataDir } = tempHome();
    const project = join(home, "project");
    mkdirSync(project);
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await callMethod(daemon.socketPath, "document.create", {
      id: "documentplan",
      kind: "page",
      parent: null,
      position: "a0",
      key: "k-plan",
      title: "Plan",
      body: "marigold grows here",
    });
    const added = await callMethod(daemon.socketPath, "mcp.token.add", { name: "claude", key: "k-live" });
    const url = `http://127.0.0.1:${String(daemon.port)}/mcp`;
    const env = {
      ...process.env,
      HOME: home,
      MARU_HOME: dataDir,
      CLAUDE_CONFIG_DIR: join(home, "claude"),
    };
    mkdirSync(env.CLAUDE_CONFIG_DIR);
    await command(
      "claude",
      ["mcp", "add", "--transport", "http", "--scope", "user", "documents", url, "--header", `Authorization: Bearer ${added.token}`],
      project,
      env,
    );
    const answer = await command(
      "claude",
      [
        "-p",
        "Use search_documents to find the document that mentions marigold, then use add_to_inbox with the text synthetic capture. Reply with the document id.",
        "--dangerously-skip-permissions",
      ],
      project,
      env,
    );
    expect(answer).toContain("documentplan");
    const inbox = await run(["artifact", "cat", "Inbox"], { env: { MARU_HOME: dataDir }, home });
    expect(inbox.exitCode).toBe(0);
    expect(inbox.stdout).toContain("synthetic capture");
  }, 180_000);
});

function command(file: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${file} exited ${String(code)}: ${stderr.slice(0, 500)}`));
    });
  });
}
