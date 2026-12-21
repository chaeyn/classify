import { afterEach, describe, expect, it } from "vitest";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { callMethod } from "./client.js";
import { parseCollectionArgs } from "./collection.js";
import { parseArgs, run, USAGE } from "./run.js";

const running: RunningDaemon[] = [];
const quiet = (): void => undefined;

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

function openHome() {
  const { home, dataDir } = tempHome();
  const daemon = startDaemon({ dataDir, port: 0, home, platform: "linux", stderr: quiet });
  return { daemon, home, dataDir, cli: (argv: string[]) => run(argv, { env: { MARU_HOME: dataDir }, home }) };
}

function createdId(stdout: string): string {
  const id = /^created (\S+)\n$/.exec(stdout)?.[1];
  if (id === undefined) throw new Error("artifact new did not print an id");
  return id;
}

describe("classify collection query", () => {
  it("parses a view, filters, and sorts", () => {
    expect(USAGE).toContain("collection query <id>");
    expect(
      parseArgs([
        "collection",
        "query",
        "note-1",
        "--view",
        "board",
        "--filter",
        "status",
        "eq",
        "open",
        "--filter",
        "done",
        "is_empty",
        "--sort",
        "rating",
        "desc",
        "--limit",
        "10",
      ]),
    ).toEqual({
      command: "collection",
      collection: {
        id: "note-1",
        view: "board",
        filters: [
          { property: "status", operator: "eq", value: "open" },
          { property: "done", operator: "is_empty" },
        ],
        sorts: [{ property: "rating", direction: "desc" }],
        limit: 10,
      },
    });
    expect(parseCollectionArgs(["query", "--filter", "rating", "gte", "5", "note-1"]).filters).toEqual([
      { property: "rating", operator: "gte", value: 5 },
    ]);
    expect(() => parseCollectionArgs(["query"])).toThrow(/collection query/);
    expect(() => parseCollectionArgs(["query", "note-1", "--limit", "nope"])).toThrow(/--limit/);
  });

  it("groups a board from a temporary daemon", async () => {
    const world = openHome();
    const daemon = await world.daemon;
    running.push(daemon);
    const schema = JSON.stringify({
      status: {
        type: "select",
        name: "Status",
        options: [
          { id: "reading", name: "Reading", color: "blue" },
          { id: "read", name: "Read", color: "green" },
        ],
      },
    });
    const views = JSON.stringify([{ id: "board", name: "Board", type: "board", group: "status" }]);
    const created = await world.cli(["artifact", "new", "--kind", "collection", "--title", "Shelf", "--schema", schema, "--views", views]);
    expect(created.exitCode).toBe(0);
    const id = createdId(created.stdout);
    const alpha = createdId((await world.cli(["artifact", "new", "--parent", id, "--title", "Alpha", "--props", "{\"status\":\"reading\"}"])).stdout);
    const beta = createdId((await world.cli(["artifact", "new", "--parent", id, "--title", "Beta", "--props", "{\"status\":\"reading\"}"])).stdout);
    const gamma = createdId((await world.cli(["artifact", "new", "--parent", id, "--title", "Gamma", "--props", "{\"status\":\"read\"}"])).stdout);
    const deadline = Date.now() + 8_000;
    let derived = false;
    while (Date.now() < deadline) {
      const listed = await callMethod(daemon.socketPath, "document.list", {});
      const document = listed.documents.find((item) => item.id === id);
      if (Array.isArray(document?.views) && document.views.length > 0) {
        derived = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(derived).toBe(true);
    const queried = await world.cli(["collection", "query", id, "--view", "board"]);
    expect(queried.exitCode).toBe(0);
    expect(queried.stdout).toBe(`Reading\n  ${alpha} Alpha\n  ${beta} Beta\nRead\n  ${gamma} Gamma\n`);
  }, 30_000);
});
