import { afterEach, describe, expect, it } from "vitest";
import { unavailableMcpClient } from "../connectors/connectors.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { freePort, removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { callMethod } from "./client.js";
import { readDepsStatus } from "../deps/background.js";
import { ASK_USAGE } from "./ask.js";
import { CONVERSATION_USAGE } from "./conversation.js";
import { CONNECTOR_USAGE } from "./connector.js";
import { DEVICE_USAGE } from "./device.js";
import { HISTORY_USAGE } from "./history.js";
import { MEMORY_USAGE } from "./memory.js";
import { ROUTINE_USAGE } from "./routine.js";
import { SEND_USAGE } from "./send.js";
import { SETTINGS_USAGE } from "./settings.js";
import { SKILL_USAGE } from "./skill.js";
import { TEAM_USAGE } from "./team.js";
import { WORKER_USAGE } from "./worker.js";
import { COMMANDS, parseArgs, run } from "./run.js";

const CANARY = "synthetic-key-do-not-log-0123456789";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("classify commands", () => {
  it("keeps backup, restore, import, doc, join, and service on the host, and other commands on the socket", () => {
    expect(COMMANDS.serve).toBe("daemon");
    expect(COMMANDS.service).toBe("local");
    expect(COMMANDS.backup).toBe("local");
    expect(COMMANDS.restore).toBe("local");
    expect(COMMANDS.import).toBe("local");
    expect(COMMANDS.doc).toBe("local");
    expect(COMMANDS.join).toBe("local");
    expect(COMMANDS.relay).toBe("local");
    for (const [name, kind] of Object.entries(COMMANDS)) {
      if (name === "serve") expect(kind).toBe("daemon");
      else if (name === "service" || name === "backup" || name === "restore" || name === "import" || name === "doc" || name === "join" || name === "relay") {
        expect(kind).toBe("local");
      }
      else expect(kind).toBe("client");
    }
  });

  it("re-execs serve with the semi-space flag once and passes argv and env through", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const program = { execPath: "/usr/bin/node", scriptPath: "/opt/maru/bin.js" };
    const calls: { readonly file: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv }[] = [];
    const execve = (file: string, args: readonly string[], passed: NodeJS.ProcessEnv): void => {
      calls.push({ file, args, env: passed });
    };
    const first = await run(["serve", "--host", "192.0.2.10"], {
      env,
      home,
      platform: "linux",
      signal: AbortSignal.abort(),
      program,
      execArgv: [],
      execve,
    });
    expect(first.exitCode).toBe(1);
    expect(first.stderr).toMatch(/loopback/);
    expect(calls).toEqual([
      {
        file: "/usr/bin/node",
        args: ["/usr/bin/node", "--max-semi-space-size=1", "/opt/maru/bin.js", "serve", "--host", "192.0.2.10"],
        env,
      },
    ]);

    const second = await run(["serve", "--host", "192.0.2.10"], {
      env,
      home,
      platform: "linux",
      signal: AbortSignal.abort(),
      program,
      execArgv: ["--max-semi-space-size=1"],
      execve,
    });
    expect(second.exitCode).toBe(1);
    expect(calls).toHaveLength(1);

    const logged: string[] = [];
    const failed = await run(["serve", "--host", "192.0.2.10"], {
      env,
      home,
      platform: "linux",
      signal: AbortSignal.abort(),
      program,
      execArgv: [],
      stderr: (line) => logged.push(line),
      execve: () => {
        throw new Error("execve unavailable");
      },
    });
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toMatch(/loopback/);
    expect(logged.join("")).toContain("--max-semi-space-size=1");
  });

  it("parses serve flags and rejects a bad port", () => {
    expect(parseArgs(["serve", "--port", "8787", "--host=127.0.0.1"])).toEqual({
      command: "serve",
      port: 8787,
      host: "127.0.0.1",
    });
    expect(parseArgs(["serve", "--port=1"])).toEqual({ command: "serve", port: 1 });
    expect(() => parseArgs(["serve", "--port", "0"])).toThrow(/1 to 65535/);
    expect(() => parseArgs(["serve", "--host", "0.0.0.0", "--nope"])).toThrow(/unknown option/);
    expect(parseArgs(["bot", "ls"])).toEqual({ command: "bot", bot: { action: "ls" } });
    expect(parseArgs(["device", "add", "Box", "test-box"])).toEqual({
      command: "device",
      device: { action: "add", name: "Box", host: "test-box" },
    });
    expect(parseArgs(["device", "rename", "dev-1", "Home"])).toEqual({
      command: "device",
      device: { action: "rename", id: "dev-1", name: "Home" },
    });
    expect(() => parseArgs(["device", "add", "Box"])).toThrow(/classify device add/);
    expect(() => parseArgs(["device", "rename", "dev-1"])).toThrow(/classify device rename/);
    expect(parseArgs(["settings", "get"])).toEqual({ command: "settings", settings: { action: "get" } });
    expect(parseArgs(["settings", "set", "--permission", "read-only", "--no-device"])).toEqual({
      command: "settings",
      settings: { action: "set", ignored: true, device: null },
    });
    expect(parseArgs(["settings", "set", "--permission", "full"])).toEqual({
      command: "settings",
      settings: { action: "set", ignored: true },
    });
    expect(() => parseArgs(["settings", "set", "--permission", "nope"])).toThrow(/permission must be one of/);
    expect(() => parseArgs(["settings", "set"])).toThrow(/needs a setting/);
    expect(parseArgs(["settings", "set", "--no-resume"])).toEqual({
      command: "settings",
      settings: { action: "set", resume: false },
    });
    expect(() => parseArgs(["settings", "set", "--resume", "--no-resume"])).toThrow(/given twice/);
    expect(() => parseArgs(["settings", "set", "--effort", "high", "--no-effort"])).toThrow(/cannot be combined/);
    expect(parseArgs(["bot", "add", "bot-1", "Ada", "--emoji", "tea", "--chain", "work", "model/a"])).toEqual({
      command: "bot",
      bot: {
        action: "add",
        id: "bot-1",
        name: "Ada",
        fields: { appearance: { emoji: "tea" }, chain: [{ account: "work", model: "model/a" }] },
      },
    });
    expect(parseArgs(["profile", "read"])).toEqual({ command: "profile", profile: { action: "read" } });
    expect(parseArgs(["skill", "ls"])).toEqual({ command: "skill", skill: { action: "ls" } });
    expect(parseArgs(["approval", "resolve", "appr-1", "deny"])).toEqual({
      command: "approval",
      approval: { action: "resolve", id: "appr-1", decision: "deny" },
    });
    expect(parseArgs(["conversation", "mark-read", "conv-1", "3"])).toEqual({
      command: "conversation",
      conversation: { action: "mark-read", id: "conv-1", seq: 3 },
    });
    expect(parseArgs(["conversation", "edit", "conv-1", "msg-1", "new", "words"])).toEqual({
      command: "conversation",
      conversation: { action: "edit", id: "conv-1", message: "msg-1", text: "new words" },
    });
    expect(
      parseArgs([
        "conversation",
        "edit",
        "conv-1",
        "msg-1",
        "new",
        "--attachments",
        '[{"media":"m1","name":"a.txt","type":"text/plain","size":3}]',
      ]),
    ).toEqual({
      command: "conversation",
      conversation: {
        action: "edit",
        id: "conv-1",
        message: "msg-1",
        text: "new",
        attachments: [{ media: "m1", name: "a.txt", type: "text/plain", size: 3 }],
      },
    });
    expect(() => parseArgs(["conversation", "edit", "conv-1", "msg-1", "new", "--attachments", "nope"])).toThrow(
      /--attachments needs a JSON array/,
    );
    expect(parseArgs(["--help"])).toEqual({ command: "help" });
    expect(parseArgs(["unlock"])).toEqual({ command: "unlock" });
    expect(parseArgs(["service", "install"])).toEqual({ command: "service-install" });
    expect(parseArgs(["service", "install", "--update"])).toEqual({ command: "service-install", update: true });
    expect(parseArgs(["account", "ls"])).toEqual({ command: "account", account: { action: "ls" } });
    expect(parseArgs(["model", "ls"])).toEqual({ command: "model", model: { action: "ls" } });
    expect(parseArgs(["model", "refresh", "work"])).toEqual({ command: "model", model: { action: "refresh", account: "work" } });
    expect(() => parseArgs(["model", "ls", "work", "extra"])).toThrow(/classify model ls/);
    expect(parseArgs(["account", "add", "work", "--provider", "openai", "--label", "Work", "--base-url", "https://example.test/v1"])).toEqual({
      command: "account",
      account: { action: "add", id: "work", provider: "openai", label: "Work", baseUrl: "https://example.test/v1" },
    });
    expect(() => parseArgs(["account", "add", "work", "--provider", "anthropic", "--label", "Work", "--key", "secret-value"])).toThrow(
      /not from an argument/,
    );
    expect(parseArgs(["connector", "ls"])).toEqual({ command: "connector", connector: { action: "ls" } });
    expect(parseArgs(["plugin", "search"])).toEqual({ command: "plugin", plugin: { action: "search" } });
    expect(parseArgs(["plugin", "search", "notes"])).toEqual({ command: "plugin", plugin: { action: "search", query: "notes" } });
    expect(parseArgs(["plugin", "ls"])).toEqual({ command: "plugin", plugin: { action: "ls" } });
    expect(parseArgs(["plugin", "install", "notion"])).toEqual({ command: "plugin", plugin: { action: "install-catalog", id: "notion" } });
    expect(parseArgs(["plugin", "install", "--folder", "plugins/notion"])).toEqual({
      command: "plugin",
      plugin: { action: "install-folder", folder: "plugins/notion" },
    });
    expect(parseArgs(["plugin", "rm", "notion"])).toEqual({ command: "plugin", plugin: { action: "rm", id: "notion" } });
    expect(() => parseArgs(["plugin", "install", "notion", "--key", "secret-value"])).toThrow(/not from an argument/);
    expect(() => parseArgs(["plugin", "rm", "notion", "--token=secret-value"])).toThrow(/not from an argument/);
    expect(() => parseArgs(["plugin", "search", "--secret", "secret-value"])).toThrow(/not from an argument/);
    expect(parseArgs(["connector", "add", "notes", "--title", "Notes", "--url", "https://example.com/mcp"])).toEqual({
      command: "connector",
      connector: {
        action: "add",
        id: "notes",
        title: "Notes",
        auth: "none",
        target: { transport: "http", url: "https://example.com/mcp" },
        keyFields: [],
      },
    });
    expect(
      parseArgs([
        "connector",
        "add",
        "desk",
        "--title",
        "Desk",
        "--command",
        "notes-bin",
        "--arg",
        "-n",
        "--arg",
        "--flag",
        "--cwd",
        "/tmp/notes",
        "--field",
        "token:header:Authorization:secret",
      ]),
    ).toEqual({
      command: "connector",
      connector: {
        action: "add",
        id: "desk",
        title: "Desk",
        auth: "local",
        target: { transport: "stdio", command: "notes-bin", args: ["-n", "--flag"], cwd: "/tmp/notes" },
        keyFields: [{ id: "token", label: "token", where: "header", name: "Authorization", secret: true }],
      },
    });
    expect(parseArgs(["connector", "set", "notes", "--enabled", "false", "--tool-rule", "search:read"])).toEqual({
      command: "connector",
      connector: { action: "set-connector", id: "notes", enabled: false, toolRules: [{ name: "search", effect: "read" }] },
    });
    expect(parseArgs(["connector", "set", "notes/work", "--label", "desk", "--default", "--setting", "workspace=example"])).toEqual({
      command: "connector",
      connector: {
        action: "set-connection",
        connector: "notes",
        label: "work",
        nextLabel: "desk",
        default: true,
        settings: [{ field: "workspace", value: "example" }],
      },
    });
    expect(parseArgs(["connector", "rm", "notes"])).toEqual({ command: "connector", connector: { action: "rm", id: "notes" } });
    expect(parseArgs(["connector", "signin", "notes", "--label", "work"])).toEqual({
      command: "connector",
      connector: { action: "signin", connector: "notes", label: "work" },
    });
    expect(parseArgs(["connector", "signin", "notes", "--label", "work", "--client-id", "client"])).toEqual({
      command: "connector",
      connector: { action: "signin", connector: "notes", label: "work", clientId: "client" },
    });
    expect(parseArgs(["connector", "signin", "notes", "--label", "work", "--paste"])).toEqual({
      command: "connector",
      connector: { action: "signin", connector: "notes", label: "work", paste: true },
    });
    expect(parseArgs(["connector", "signout", "notes/work"])).toEqual({
      command: "connector",
      connector: { action: "signout", connector: "notes", label: "work" },
    });
    expect(parseArgs(["connector", "test", "notes/work"])).toEqual({
      command: "connector",
      connector: { action: "test", connector: "notes", label: "work" },
    });
    expect(parseArgs(["connector", "propose", "notes", "--label", "work"])).toEqual({
      command: "connector",
      connector: { action: "propose", connector: "notes", label: "work" },
    });
    expect(() => parseArgs(["connector", "add", "notes", "--title", "Notes", "--url", "https://example.com/mcp", "--key", "secret-value"])).toThrow(
      /not from an argument/,
    );
    expect(() => parseArgs(["connector", "signin", "notes", "--label", "work", "--token=secret-value"])).toThrow(/not from an argument/);
    expect(() => parseArgs(["connector", "set", "notes", "--secret", "secret-value"])).toThrow(/not from an argument/);
    expect(() => parseArgs(["connector", "set", "notes/"])).toThrow("usage: classify connector set <connector>/<label>");
    expect(() => parseArgs(["connector", "set", "/work"])).toThrow("usage: classify connector set <connector>/<label>");
    expect(() => parseArgs(["unlock", "secret"])).toThrow(/not from an argument/);
    expect(() => parseArgs(["service"])).toThrow(/classify service install/);
    expect(() => parseArgs(["service", "install", "--now"])).toThrow(/no arguments/);
    expect(parseArgs(["backup", "snap.tar"])).toEqual({ command: "backup", file: "snap.tar" });
    expect(parseArgs(["backup", "status"])).toEqual({ command: "backup-status" });
    expect(parseArgs(["backup", "schedule", "--off"])).toEqual({ command: "backup-schedule", off: true });
    expect(parseArgs(["backup", "schedule", "--folder", "backups", "--at", "03:00", "--keep", "2"])).toEqual({
      command: "backup-schedule",
      folder: "backups",
      at: "03:00",
      keep: 2,
    });
    expect(parseArgs(["restore", "snap.tar"])).toEqual({ command: "restore", file: "snap.tar" });
    expect(() => parseArgs(["backup"])).toThrow(/usage: classify backup <file>/);
    expect(() => parseArgs(["backup", "snap.tar", "extra"])).toThrow(/usage: classify backup <file>/);
    expect(() => parseArgs(["backup", "status", "extra"])).toThrow(/no arguments/);
    expect(() => parseArgs(["backup", "schedule"])).toThrow(/--folder/);
    expect(() => parseArgs(["backup", "schedule", "--off", "--folder", "backups"])).toThrow(/--off/);
    expect(() => parseArgs(["backup", "schedule", "--folder", "backups", "--at", "25:00"])).toThrow(/HH:MM/);
    expect(() => parseArgs(["backup", "schedule", "--folder", "backups", "--keep", "0"])).toThrow(/1 to 1000/);
    expect(() => parseArgs(["restore"])).toThrow(/usage: classify restore <file>/);
    expect(() => parseArgs(["restore", "snap.tar", "extra"])).toThrow(/usage: classify restore <file>/);
    expect(parseArgs(["run", "ls"])).toEqual({ command: "run", run: { action: "ls" } });
    expect(parseArgs(["run", "ls", "--device", "dev-1"])).toEqual({
      command: "run",
      run: { action: "ls", device: "dev-1" },
    });
    expect(parseArgs(["run", "ls", "--device=dev-1"])).toEqual({
      command: "run",
      run: { action: "ls", device: "dev-1" },
    });
    expect(parseArgs(["run", "start", "--folder", "/srv/work", "--engine", "claude-code", "--prompt", "Say hello"])).toEqual({
      command: "run",
      run: { action: "start", folder: "/srv/work", engine: "claude-code", prompt: "Say hello" },
    });
    expect(parseArgs([
      "run",
      "start",
      "--device",
      "dev-1",
      "--folder",
      "/srv/work",
      "--engine",
      "cursor",
      "--prompt",
      "Say hello",
      "--notify",
      "false",
    ])).toEqual({
      command: "run",
      run: {
        action: "start",
        device: "dev-1",
        folder: "/srv/work",
        engine: "cursor",
        prompt: "Say hello",
        notify: false,
      },
    });
    expect(parseArgs(["run", "stop", "20260102-0304-say-hello"])).toEqual({
      command: "run",
      run: { action: "stop", id: "20260102-0304-say-hello" },
    });
    expect(parseArgs(["run", "stop", "--device", "dev-1", "20260102-0304-say-hello"])).toEqual({
      command: "run",
      run: { action: "stop", device: "dev-1", id: "20260102-0304-say-hello" },
    });
    expect(() => parseArgs(["run"])).toThrow(/classify run ls \| start \| stop/);
    expect(() => parseArgs(["run", "start", "--folder", "/srv/work"])).toThrow(/--folder, --engine, and --prompt/);
    expect(() => parseArgs(["run", "start", "--folder", "/srv/work", "--engine", "codex", "--prompt", "Say hello"])).toThrow(
      /claude-code or cursor/,
    );
    expect(() => parseArgs(["run", "stop"])).toThrow(/classify run stop/);
  });

  it("prints usage for help and unknown commands", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const help = await run(["--help"], { env, home });
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("usage: classify");
    expect(help.stdout).toContain("unlock");
    expect(help.stdout).toContain("service install");
    expect(help.stdout).toContain("backup <file>");
    expect(help.stdout).toContain("restore <file>");
    expect(help.stdout).toContain("account ls");
    expect(help.stdout).toContain("connector ls");
    expect(help.stdout).toContain("plugin search");
    expect(help.stdout).toContain("model ls");
    expect(help.stdout).toContain("settings get");
    expect(help.stdout).toContain("profile read");
    expect(help.stdout).toContain("import openclaw");
    expect(help.stdout).toContain("run ls");
    expect(help.stdout).toContain("run start");
    expect(help.stdout).toContain("run stop");

    const unknown = await run(["nope"], { env, home });
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toMatch(/unknown command/);
    expect((await run(["backup"], { env, home })).exitCode).toBe(2);
    expect((await run(["restore", "snap.tar", "extra"], { env, home })).exitCode).toBe(2);

    const refused = await run(["serve", "--host", "192.0.2.10"], {
      env,
      home,
      platform: "linux",
      signal: AbortSignal.abort(),
    });
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toMatch(/loopback/);

    const join = await run(["serve", "--join", "primary.example"], {
      env,
      home,
      platform: "linux",
      signal: AbortSignal.abort(),
    });
    expect(join.exitCode).toBe(1);
    expect(join.stderr).toMatch(/main device's URL/);
  });

  it("prints per-command usage for --help and subcommand --help", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const cases: readonly { readonly argv: readonly string[]; readonly usage: string }[] = [
      { argv: ["routine", "--help"], usage: ROUTINE_USAGE },
      { argv: ["routine", "add", "--help"], usage: ROUTINE_USAGE },
      { argv: ["routine", "run", "--help"], usage: ROUTINE_USAGE },
      { argv: ["memory", "--help"], usage: MEMORY_USAGE },
      { argv: ["memory", "save", "--help"], usage: MEMORY_USAGE },
      { argv: ["team", "--help"], usage: TEAM_USAGE },
      { argv: ["team", "memory", "--help"], usage: TEAM_USAGE },
      { argv: ["device", "--help"], usage: DEVICE_USAGE },
      { argv: ["device", "exec", "--help"], usage: DEVICE_USAGE },
      { argv: ["conversation", "--help"], usage: CONVERSATION_USAGE },
      { argv: ["conversation", "edit", "--help"], usage: CONVERSATION_USAGE },
      { argv: ["send", "--help"], usage: SEND_USAGE },
      { argv: ["worker", "start", "--help"], usage: WORKER_USAGE },
      { argv: ["history", "--help"], usage: HISTORY_USAGE },
      { argv: ["skill", "proposal", "ls", "--help"], usage: SKILL_USAGE },
      { argv: ["connector", "call", "--help"], usage: CONNECTOR_USAGE },
      { argv: ["settings", "set", "--help"], usage: SETTINGS_USAGE },
      { argv: ["ask", "--help"], usage: ASK_USAGE },
    ];
    for (const item of cases) {
      const result = await run(item.argv, { env, home });
      expect(result.exitCode, item.argv.join(" ")).toBe(0);
      expect(result.stderr, item.argv.join(" ")).toBe("");
      expect(result.stdout, item.argv.join(" ")).toBe(item.usage.endsWith("\n") ? item.usage : `${item.usage}\n`);
    }
    const unknown = await run(["nope", "--help"], { env, home });
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toMatch(/unknown command/);
    const top = await run(["--help"], { env, home });
    expect(top.exitCode).toBe(0);
    expect(top.stdout).toContain("usage: classify");
  });

  it("installs missing host tools in the background once the daemon is up, only when the process asks for it", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const asked: string[] = [];
    const runCommand = (command: string, args: readonly string[]) => {
      asked.push([command, ...args].join(" "));
      return Promise.resolve({ code: command === "sudo" ? 1 : 0, stdout: asked.length === 1 ? "" : "tmux 3.4", stderr: "" });
    };
    const stop = new AbortController();
    const served = run(["serve", "--port", String(await freePort())], {
      env,
      home,
      platform: "linux",
      signal: stop.signal,
      stderr: () => undefined,
      backgroundDeps: { run: runCommand, uid: 1000 },
    });
    const until = Date.now() + 10_000;
    let status = await readDepsStatus(dataDir);
    while ((status === null || status.tools.length === 0) && Date.now() < until) {
      await new Promise((done) => setTimeout(done, 20));
      status = await readDepsStatus(dataDir);
    }
    stop.abort();
    expect((await served).exitCode).toBe(0);
    expect(status?.tools[0]?.id).toBe("tmux");
    expect(asked.length).toBeGreaterThan(0);

    const quiet = tempHome();
    const idle = new AbortController();
    const plain = run(["serve", "--port", String(await freePort())], { env: { MARU_HOME: quiet.dataDir }, home: quiet.home, platform: "linux", signal: idle.signal, stderr: () => undefined });
    await new Promise((done) => setTimeout(done, 200));
    idle.abort();
    await plain;
    expect(await readDepsStatus(quiet.dataDir)).toBeNull();
  });

  it("signs in with stdin, lists no secret, and refuses a connect card", async () => {
    const { home, dataDir } = tempHome();
    const env = { MARU_HOME: dataDir };
    const proposed = await run(["connector", "propose", "notes", "--label", "work"], {
      env,
      home,
      platform: "linux",
      stdinText: CANARY,
    });
    expect(proposed.exitCode).toBe(1);
    expect(proposed.stderr).toBe("classify: classify connector propose needs a bot turn token. Run it through the classify MCP shell tool (the shell tool in the classify MCP server) instead.\n");
    expect(proposed.stdout).not.toContain(CANARY);
    expect(proposed.stderr).not.toContain(CANARY);

    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      env: {},
      platform: "linux",
      mcp: unavailableMcpClient,
      stderr: () => undefined,
    });
    running.push(daemon);
    const cli = (argv: string[], stdinText?: string) =>
      run(argv, { env, home, platform: "linux", ...(stdinText === undefined ? {} : { stdinText }) });
    const added = await cli([
      "connector",
      "add",
      "desk",
      "--title",
      "Notes",
      "--url",
      "https://example.com/mcp",
      "--auth",
      "key",
      "--field",
      "token:header:Authorization:secret",
      "--field",
      "extra:env:EXTRA:secret",
    ]);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toBe("added desk\n");

    const locked = await cli(["connector", "signin", "desk", "--label", "work"], `token=${CANARY}\nextra=side-value\n`);
    expect(locked.exitCode).toBe(1);
    expect(locked.stderr).toMatch(/no sealing key/);
    expect(locked.stdout).not.toContain(CANARY);
    expect(locked.stderr).not.toContain(CANARY);

    expect((await cli(["unlock"], PASSPHRASE)).exitCode).toBe(0);
    const signed = await cli(["connector", "signin", "desk", "--label", "work"], `token=${CANARY}\nextra=side-value\n`);
    expect(signed.exitCode).toBe(0);
    expect(signed.stdout).toBe("signed in desk/work\n");
    expect(signed.stdout).not.toContain(CANARY);
    expect(signed.stderr).not.toContain(CANARY);

    const listed = await cli(["connector", "ls"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toBe(
      "calendar  Google Calendar  oauth  http  enabled\ncalendar-mcp  Google Calendar (Google MCP)  oauth  http  enabled\ndesk  Notes  key  http  enabled\n  work  needs_auth  default\ndesktop  Desktop  none  stdio  enabled\n  desktop  loading  default\ndocs-mcp  Google Docs (Google MCP)  oauth  http  enabled\ndocuments  Notes  none  stdio  enabled\ndrive  Google Drive  oauth  http  enabled\ndrive-mcp  Google Drive (Google MCP)  oauth  http  enabled\ngmail  Gmail  oauth  http  enabled\ngmail-mcp  Gmail (Google MCP)  oauth  http  enabled\nsheets-mcp  Google Sheets (Google MCP)  oauth  http  enabled\nslides-mcp  Google Slides (Google MCP)  oauth  http  enabled\n",
    );
    expect(listed.stdout).not.toContain(CANARY);
    expect(listed.stdout).not.toContain("example.com");
    expect(await daemon.secrets.get("desk-work")).toBeNull();
    expect(await daemon.secrets.get("connection/desk-work")).toContain(CANARY);

    const tested = await cli(["connector", "test", "desk/work"]);
    expect(tested.exitCode).toBe(1);
    expect(tested.stdout).toBe("failed: the MCP client is not available yet\n");
    expect(tested.stdout).not.toContain(CANARY);

    const wholeLine = `${CANARY}=more`;
    expect((await cli([
      "connector",
      "add",
      "solo",
      "--title",
      "Solo",
      "--url",
      "https://example.com/mcp",
      "--auth",
      "key",
      "--field",
      "token:header:Authorization:secret",
    ])).exitCode).toBe(0);
    const solo = await cli(["connector", "signin", "solo", "--label", "work"], wholeLine);
    expect(solo.exitCode).toBe(0);
    expect(solo.stdout).toBe("signed in solo/work\n");
    expect(solo.stdout).not.toContain(CANARY);
    expect(await daemon.secrets.get("solo-work")).toBeNull();
    expect(await daemon.secrets.get("connection/solo-work")).toContain(wholeLine);
    const again = await cli(["connector", "ls"]);
    expect(again.stdout).not.toContain(CANARY);
    expect((await cli(["connector", "signout", "solo/work"])).stdout).toBe("signed out solo/work\n");

    const email = "ada@example.com";
    const appPassword = "synthetic-app-password";
    expect((await cli([
      "connector",
      "add",
      "mail",
      "--title",
      "Mail",
      "--url",
      "https://example.com/mcp",
      "--auth",
      "key",
      "--field",
      "apple-id:env:ICLOUD_APPLE_ID:plain",
      "--field",
      "app-password:env:ICLOUD_APP_PASSWORD:secret",
    ])).exitCode).toBe(0);
    const mail = await cli(
      ["connector", "signin", "mail", "--label", "personal"],
      `apple-id=${email}\napp-password=${appPassword}\n`,
    );
    expect(mail.exitCode).toBe(0);
    expect(mail.stdout).toBe("signed in mail/personal\n");
    expect(mail.stdout).not.toContain(appPassword);
    expect(mail.stderr).not.toContain(appPassword);
    const seal = await daemon.secrets.get("connection/mail-personal");
    expect(seal).toContain(appPassword);
    expect(seal).not.toContain(email);
    const listedMail = await callMethod(daemon.socketPath, "connector.list", {});
    const stored = listedMail.connectors.find((item) => item.id === "mail")?.connections.find((item) => item.label === "personal");
    expect(stored?.settings).toEqual([{ field: "apple-id", value: email }]);
  });
});
