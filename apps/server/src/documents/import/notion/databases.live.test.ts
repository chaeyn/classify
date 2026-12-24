import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../../../cli/run.js";
import { dataPaths } from "../../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../../daemon/temp-home.test-util.js";
import { KEY_BYTES } from "../../../secrets/format.js";
import { CREDENTIAL_NAME } from "../../../secrets/names.js";
import { storedZip } from "./inventory.test-util.js";
import { startRelatedNotion, type RelatedNotion } from "./related-fake.test-util.js";

const SECRET = "secret-canary-notion-7f3a";
const LABEL = "Example";
const AUTHORS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOOKS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DUNE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const running: RunningDaemon[] = [];
const servers: RelatedNotion[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const server of servers.splice(0)) await server.close();
  removeTempHomes();
});

describe("maru import notion databases", () => {
  it("imports two related databases and queries the paired rows", async () => {
    const { home, dataDir } = tempHome();
    const creds = join(home, "credentials");
    await mkdir(creds, { recursive: true });
    const zip = join(home, "export.zip");
    await writeFile(
      zip,
      storedZip([
        `Authors ${plain(AUTHORS)}.csv`,
        `Books ${plain(BOOKS)}.csv`,
        `Ada ${plain(ADA)}.md`,
        `Dune ${plain(DUNE)}.md`,
      ]),
    );
    await writeFile(join(creds, CREDENTIAL_NAME), randomBytes(KEY_BYTES), { mode: 0o600 });
    const server = await startRelatedNotion(SECRET);
    servers.push(server);
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      home,
      platform: "linux",
      env: { CREDENTIALS_DIRECTORY: creds },
      stderr: () => undefined,
    });
    running.push(daemon);
    const env = {
      MARU_HOME: dataDir,
      HOME: home,
      CREDENTIALS_DIRECTORY: creds,
      CLASSIFY_NOTION_API_ORIGIN: server.origin,
    };
    const argvUsed: string[][] = [];
    const cli = (argv: string[], stdinText?: string): ReturnType<typeof run> => {
      argvUsed.push(argv);
      return run(argv, { env, home, ...(stdinText === undefined ? {} : { stdinText }) });
    };

    const first = await cli(["import", "notion", "--label", LABEL, "--inventory", zip], `${SECRET}\n`);
    expect(first.exitCode).toBe(0);
    expect(first.stdout.endsWith("PASS\n")).toBe(true);

    const second = await cli(["import", "notion", "--label", LABEL, "--inventory", zip]);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain("Created: 0");
    expect(second.stdout).toContain("Updated: 0");
    expect(second.stdout.endsWith("PASS\n")).toBe(true);

    const listed = await cli(["artifact", "ls"]);
    const booksId = idOf(listed.stdout, "Books");
    const adaId = idOf(listed.stdout, "Ada");
    const queried = await cli(["collection", "query", booksId, "--filter", "authors", "contains", adaId]);
    expect(queried.exitCode).toBe(0);
    expect(queried.stdout.trim()).toMatch(/^[0-9a-f-]+ Dune$/);

    const reports = await readReports(dataDir);
    const log = await readFile(dataPaths(dataDir).logFile, "utf8");
    const surfaces = [first.stdout, first.stderr, second.stdout, second.stderr, listed.stdout, queried.stdout, ...reports, log, argvUsed.flat().join("\n")];
    for (const surface of surfaces) expect(surface).not.toContain(SECRET);
  }, 90_000);
});

function plain(id: string): string {
  return id.replaceAll("-", "");
}

function idOf(stdout: string, title: string): string {
  for (const line of stdout.split("\n")) {
    const parts = line.split("  ");
    if (parts[0] === "document" && parts[1] === title && parts[2] !== undefined) return parts[2];
  }
  throw new Error(`missing ${title}`);
}

async function readReports(dataDir: string): Promise<string[]> {
  const root = join(dataDir, "import");
  const folders = await readdir(root);
  const texts: string[] = [];
  for (const folder of folders) {
    texts.push(await readFile(join(root, folder, "report.md"), "utf8"));
    texts.push(await readFile(join(root, folder, "report.json"), "utf8"));
  }
  return texts;
}
