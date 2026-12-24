import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { mcpStdioServer, mcpStdioScriptPath } from "./mcp-config.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-mcp-config-"));
  dirs.push(dir);
  return dir;
}

describe("the maru MCP stdio config", () => {
  it("points at the mcp-stdio script next to the running server", () => {
    const script = mcpStdioScriptPath();
    expect(script).toMatch(/mcp-stdio\.(ts|js)$/);
    expect(existsSync(script)).toBe(true);
    const server = mcpStdioServer("/tmp/classify-mcp.sock");
    expect(server.args).toEqual(["--max-semi-space-size=1", script]);
  });

  it("keeps the MCP config valid when an update moves the install", () => {
    const root = scratch();
    const app = join(root, "app");
    const dir = join(app, "providers", "agent");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "mcp-stdio.js"), "old\n");
    const moduleUrl = pathToFileURL(join(dir, "pool.js")).href;
    const before = mcpStdioServer("/tmp/classify-mcp.sock", moduleUrl);
    expect(before.args[1]).toBe(join(dir, "mcp-stdio.js"));
    expect(existsSync(before.args[1] ?? "")).toBe(true);

    renameSync(app, join(root, "app.previous"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "mcp-stdio.js"), "new\n");

    const after = mcpStdioServer("/tmp/classify-mcp.sock", moduleUrl);
    expect(after).toEqual(before);
    expect(dirname(after.args[1] ?? "")).toBe(dir);
    expect(existsSync(after.args[1] ?? "")).toBe(true);
    expect(readFileSync(after.args[1] ?? "", "utf8")).toBe("new\n");
  });

  it("uses the TypeScript sibling when running from source", () => {
    const root = scratch();
    const file = join(root, "pool.ts");
    writeFileSync(join(root, "mcp-stdio.ts"), "");
    writeFileSync(file, "");
    expect(mcpStdioScriptPath(pathToFileURL(file).href)).toBe(join(root, "mcp-stdio.ts"));
    expect(fileURLToPath(pathToFileURL(file).href)).toBe(file);
  });
});
