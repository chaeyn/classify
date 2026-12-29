import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../../cli/client.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { AUTHOR_META } from "./meta.js";
import { serveNotesMcp } from "./stdio.js";

const running: RunningDaemon[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("notes MCP over stdio", () => {
  it("runs each tool through maru mcp on the vault and commits as the author in the request", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    const vault = join(home, "Classify Vault");
    expect(existsSync(join(vault, "README.md"))).toBe(true);
    const client = await connectStdio(daemon.socketPath);
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "add_to_inbox",
      "daily_note",
      "delete_document",
      "edit_document",
      "list_documents",
      "list_memory",
      "move_document",
      "read_document",
      "read_memory",
      "search_documents",
      "search_memory",
      "write_document",
    ]);

    const plan = await call(client, "write_document", { path: "Plan", body: "alpha" }, "Test Bot");
    expect(plan.isError).toBe(false);
    expect(readFileSync(join(vault, "Plan.md"), "utf8")).toBe("alpha");
    await call(client, "write_document", { title: "Source", parent: "Projects", body: "see [[Plan]]" });
    const read = JSON.parse((await call(client, "read_document", { path: "Plan" })).text) as { version: string; backlinks: string[] };
    expect(read.backlinks).toEqual(["Projects/Source.md"]);
    expect((await call(client, "search_documents", { query: "alpha" })).text).toContain("\"path\":\"Plan.md\"");
    expect((await call(client, "list_documents", {})).text).toContain("\"kind\":\"children\"");
    const edited = await call(client, "edit_document", { path: "Plan", old_text: "alpha", new_text: "beta", version: read.version }, "Test Bot");
    expect(edited.isError).toBe(false);
    const stale = await call(client, "write_document", { path: "Plan", body: "gamma", version: read.version });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain("changed since you read it");
    const day = new Date().toISOString().slice(0, 10);
    const inbox = await call(client, "add_to_inbox", { text: "captured" });
    expect(inbox.text).toContain(`## ${day}`);

    const status = await callMethod(daemon.socketPath, "vault.status", {});
    expect(status).toMatchObject({ git: true, notes: 6 });
    const authors = execFileSync("git", ["-C", vault, "log", "--format=%an %s", "--", "Plan.md"], { encoding: "utf8" });
    expect(authors.trim().split("\n")).toEqual(["Test Bot edit Plan.md", "Test Bot write Plan.md"]);
  }, 60_000);
});

async function connectStdio(socketPath: string): Promise<Client> {
  const input = new PassThrough();
  const output = new PassThrough();
  const serving = serveNotesMcp({ socketPath, stdin: input, stdout: output });
  serving.catch(() => undefined);
  const client = new Client({ name: "classify-test", version: "0.0.0" });
  clients.push(client);
  await client.connect(new LineTransport(input, output));
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  author?: string,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const result = await client.callTool({ name, arguments: args, ...(author === undefined ? {} : { _meta: { [AUTHOR_META]: author } }) });
  const block = result.content[0];
  const text = block !== undefined && "text" in block && typeof block.text === "string" ? block.text : "";
  return { isError: result.isError === true, text };
}

class LineTransport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: unknown) => void;
  readonly #input: PassThrough;
  readonly #output: PassThrough;
  #buffer = "";

  constructor(input: PassThrough, output: PassThrough) {
    this.#input = input;
    this.#output = output;
  }

  start(): Promise<void> {
    this.#output.setEncoding("utf8");
    this.#output.on("data", (chunk: string) => {
      this.#buffer += chunk;
      let newline = this.#buffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.#buffer.slice(0, newline).replace(/\r$/, "");
        this.#buffer = this.#buffer.slice(newline + 1);
        if (line.trim().length > 0) {
          try {
            this.onmessage?.(JSON.parse(line) as unknown);
          } catch (error) {
            this.onerror?.(error instanceof Error ? error : new Error("bad line"));
          }
        }
        newline = this.#buffer.indexOf("\n");
      }
    });
    this.#output.on("close", () => {
      this.onclose?.();
    });
    return Promise.resolve();
  }

  async send(message: unknown): Promise<void> {
    const ready = this.#input.write(`${JSON.stringify(message)}\n`);
    if (ready) return;
    await new Promise((resolve) => {
      this.#input.once("drain", resolve);
    });
  }

  close(): Promise<void> {
    this.#input.end();
    return Promise.resolve();
  }
}
