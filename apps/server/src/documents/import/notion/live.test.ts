import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../../../cli/run.js";
import { dataPaths } from "../../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../../daemon/temp-home.test-util.js";
import { KEY_BYTES } from "../../../secrets/format.js";
import { CREDENTIAL_NAME, notionSecretId } from "../../../secrets/names.js";
import { openSecretStore, secretsFile } from "../../../secrets/store.js";
import { startFakeNotion, type FakeNotion } from "./fake-server.test-util.js";

const SECRET = "secret-canary-notion-7f3a";
const LABEL = "Example";

const running: RunningDaemon[] = [];
const servers: FakeNotion[] = [];
const quiet = (): void => undefined;

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const server of servers.splice(0)) await server.close();
  removeTempHomes();
});

describe("maru import notion", () => {
  it("imports the fake workspace and leaves the secret out of the report", async () => {
    const { home, dataDir } = tempHome();
    const creds = join(home, "credentials");
    await mkdir(creds, { recursive: true });
    await writeFile(join(creds, CREDENTIAL_NAME), randomBytes(KEY_BYTES), { mode: 0o600 });
    const server = await startFakeNotion(SECRET);
    servers.push(server);
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      home,
      platform: "linux",
      env: { CREDENTIALS_DIRECTORY: creds },
      stderr: quiet,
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

    const dry = await cli(["import", "notion", "--label", LABEL, "--dry-run"], `${SECRET}\n`);
    expect({ exitCode: dry.exitCode, stderr: dry.stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(dry.stdout).toBe(
      `Pages: ${String(server.pages)}\nAttachments: ${String(server.attachments)}\nExternal files: 1\ndry-run\n`,
    );
    const listed = await cli(["artifact", "ls"]);
    expect(listed.stdout).toBe("no artifacts\n");

    const first = await cli(["import", "notion", "--label", LABEL]);
    const pages = `| Pages | ${String(server.pages)} | ${String(server.pages)} |`;
    const attachments = `| Attachments | ${String(server.attachments)} | ${String(server.attachments)} |`;
    expect(first.stdout).toContain(pages);
    expect(first.stdout).toContain(attachments);
    expect(first.stdout).toContain("No failed download.");
    expect(first.stdout).toContain("## Text check\n\nNone.");
    expect({ exitCode: first.exitCode, stderr: first.stderr }).toEqual({ exitCode: 1, stderr: "" });

    const second = await cli(["import", "notion", "--label", LABEL]);
    expect(second.stderr).toBe("");
    expect(second.stdout).toContain("Created: 0");
    expect(second.stdout).toContain("Updated: 0");
    expect(second.stdout).toContain(pages);
    expect(second.stdout).toContain(attachments);

    const forgotten = await cli(["import", "notion", "--label", LABEL, "--forget"]);
    expect(forgotten.exitCode).toBe(0);
    const store = await openSecretStore({
      filePath: secretsFile(dataDir),
      env: { CREDENTIALS_DIRECTORY: creds },
      platform: "linux",
    });
    expect(await store.ids()).not.toContain(notionSecretId(LABEL));
    await store.close();

    const reports = await readReports(dataDir);
    expect(reports.length).toBeGreaterThan(0);
    const log = await readFile(dataPaths(dataDir).logFile, "utf8");
    const sealed = await readFile(secretsFile(dataDir), "latin1");
    const surfaces = [
      dry.stdout,
      dry.stderr,
      first.stdout,
      first.stderr,
      second.stdout,
      second.stderr,
      forgotten.stdout,
      forgotten.stderr,
      listed.stdout,
      listed.stderr,
      ...reports,
      log,
      sealed,
      argvUsed.flat().join("\n"),
      process.argv.join("\n"),
    ];
    for (const surface of surfaces) expect(surface).not.toContain(SECRET);
    expect(server.secretSeenOnFile()).toBe(false);
  }, 90_000);
});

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
