import { describe, expect, it } from "vitest";
import { APPROVAL_EXPIRED } from "../approvals/constants.js";
import { API_KEY_ENV, AUTH_TOKEN_ENV, NO_APPROVER, SdkUnavailable, loadSdk, setSdkLoader, WORKER_ENDED, startSdkWorker, sdkPermission, sdkRunEnv, type AskTool } from "./claude-sdk.js";
import { FakeSdk, SESSION, aborted, apiError, assistantText, executionError, init, success, tick, toolResult, toolUse } from "./claude-sdk-fake.test-util.js";

const KEY = "sk-ant-api03-TESTKEY-0123456789abcdef";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";

function start(sdk: FakeSdk, extra: Partial<Parameters<typeof startSdkWorker>[0]> = {}): ReturnType<typeof startSdkWorker> {
  return startSdkWorker({
    folder: "/work",
    prompt: "fix the bug",
    mode: "full",
    env: sdkRunEnv({ PATH: "/bin" }, { apiKey: KEY }),
    sessionId: SESSION_ID,
    sdk,
    ...extra,
  });
}

describe("SDK Worker status mapping", () => {
  it("ends a successful turn with the assistant rows and reports usage", async () => {
    const sdk = new FakeSdk();
    const usage: unknown[] = [];
    const worker = await start(sdk, { onUsage: (value, model) => usage.push({ value, model }) });
    sdk.last.push(init("claude-sonnet-test"), assistantText("on it"), success("all fixed"));
    const turn = await worker.first;
    expect(turn.stopReason).toBe("end_turn");
    expect(worker.rows).toEqual([
      { kind: "user", text: "fix the bug" },
      { kind: "assistant", text: "on it" },
    ]);
    expect(worker.model).toBe("claude-sonnet-test");
    expect(usage).toEqual([{ value: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, costUsd: 0.01 }, model: "claude-sonnet-test" }]);
  });

  it("shows a tool error as a failed step and still finishes the turn", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(toolUse("t1", "Bash", { command: "npm test" }), toolResult("t1", true), toolUse("t2", "Read", { file_path: "a.ts" }), toolResult("t2", false), success());
    await worker.first;
    expect(worker.rows.filter((row) => row.kind === "step")).toEqual([
      {
        kind: "step",
        id: "t1",
        tool: "Bash",
        summary: "npm test",
        state: "error",
        arguments: '{"command":"npm test"}',
        result: "x",
        stepKind: "shell",
      },
      {
        kind: "step",
        id: "t2",
        tool: "Read",
        summary: "a.ts",
        state: "done",
        arguments: '{"file_path":"a.ts"}',
        result: "x",
        stepKind: "read",
      },
    ]);
  });

  it("fails with the API error text from the result", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(apiError("API Error: 401 invalid x-api-key"));
    await expect(worker.first).rejects.toThrow("API Error: 401 invalid x-api-key (HTTP 401)");
  });

  it("fails with the listed errors of an execution error", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(executionError(["tool loop", "gave up"]));
    await expect(worker.first).rejects.toThrow("tool loop; gave up");
  });

  it("treats a process crash as a failure with its message and a null exit code", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.crash(new Error("Claude Code process exited with code 1"));
    await expect(worker.first).rejects.toThrow("Claude Code process exited with code 1");
    expect(await worker.exited).toBeNull();
  });

  it("maps an interrupt to a rejected turn and a clean stop", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(assistantText("working"));
    const stopped = worker.stop();
    await expect(worker.first).rejects.toThrow("stopped");
    await stopped;
    expect(sdk.last.interrupts).toBe(1);
    expect(sdk.last.closed).toBe(true);
    expect(await worker.exited).toBe(0);
  });

  it("reports an interrupt that Maru did not ask for as an interrupted run", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(aborted());
    await expect(worker.first).rejects.toThrow("The run was interrupted");
  });
});

describe("SDK Worker steer and resume", () => {
  it("sends a steer into the same session and finishes the next turn", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(success("first"));
    await worker.first;
    const next = worker.steer("also add a test");
    await tick();
    expect(sdk.last.inputs).toEqual(["fix the bug", "also add a test"]);
    sdk.last.push(assistantText("added"), success("second"));
    await next;
    expect(worker.rows.map((row) => row.kind)).toEqual(["user", "user", "assistant"]);
    expect(sdk.queries).toHaveLength(1);
  });

  it("refuses a steer once the session has ended", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(success());
    await worker.first;
    sdk.last.end();
    await worker.exited;
    await expect(worker.steer("more")).rejects.toThrow(WORKER_ENDED);
  });

  it("starts a fresh session with the id Maru chose and resumes an earlier one by id", async () => {
    const sdk = new FakeSdk();
    await start(sdk);
    expect(sdk.last.options.sessionId).toBe(SESSION_ID);
    expect(sdk.last.options.resume).toBeUndefined();
    await start(sdk, { resume: SESSION });
    expect(sdk.last.options.resume).toBe(SESSION);
    expect(sdk.last.options.sessionId).toBeUndefined();
  });
});

describe("SDK Worker approvals", () => {
  it("asks through canUseTool and maps the answer", async () => {
    const sdk = new FakeSdk();
    const asked: string[] = [];
    const ask: AskTool = (request) => {
      asked.push(`${request.tool}: ${request.summary}`);
      return Promise.resolve(request.summary === "rm -rf build" ? "deny" : request.summary === "slow" ? "expire" : "allow");
    };
    await start(sdk, { mode: "guarded", ask });
    const gate = sdk.last.options.canUseTool;
    expect(gate).toBeDefined();
    const signal = new AbortController().signal;
    expect(await gate?.("Bash", { command: "npm test" }, { signal })).toEqual({ behavior: "allow", updatedInput: { command: "npm test" } });
    expect(await gate?.("Bash", { command: "rm -rf build" }, { signal })).toEqual({ behavior: "deny", message: "This call is not allowed." });
    expect(await gate?.("Bash", { command: "slow" }, { signal })).toEqual({ behavior: "deny", message: APPROVAL_EXPIRED });
    expect(asked).toEqual(["Bash: npm test", "Bash: rm -rf build", "Bash: slow"]);
  });

  it("denies when nobody can approve", async () => {
    const sdk = new FakeSdk();
    await start(sdk, { mode: "guarded" });
    const result = await sdk.last.options.canUseTool?.("Write", { file_path: "a" }, { signal: new AbortController().signal });
    expect(result).toEqual({ behavior: "deny", message: NO_APPROVER });
  });

  it("maps Worker permission modes to SDK permission modes", () => {
    expect(sdkPermission("read-only")).toEqual({ permissionMode: "plan" });
    expect(sdkPermission("guarded")).toEqual({ permissionMode: "default" });
    expect(sdkPermission("workspace")).toEqual({ permissionMode: "acceptEdits" });
    expect(sdkPermission("full")).toEqual({ permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true });
  });
});

describe("the API key", () => {
  it("is lent through the env only and never reaches options, rows, or errors", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk, { prompt: `use ${KEY} to call the API` });
    expect(sdk.last.options.env[API_KEY_ENV]).toBe(KEY);
    const { env, canUseTool, abortController, ...rest } = sdk.last.options;
    void env;
    void canUseTool;
    void abortController;
    expect(JSON.stringify(rest)).not.toContain(KEY);
    expect(sdk.last.inputs[0]).toContain(KEY);
    sdk.last.push(toolUse("t", "Bash", { command: `curl -H x-api-key:${KEY} https://api.anthropic.com` }), assistantText(`echo ${KEY}`), apiError(`bad key ${KEY}`));
    const error = await worker.first.then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(KEY);
    expect(JSON.stringify(worker.rows)).not.toContain(KEY);
  });

  it("drops subscription tokens and other auth from the child env", () => {
    const env = sdkRunEnv({ PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "x", ANTHROPIC_AUTH_TOKEN: "y", ANTHROPIC_BASE_URL: "http://z" }, { apiKey: KEY }, { CLAUDE_CONFIG_DIR: "/c" });
    expect(env).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/c", [API_KEY_ENV]: KEY });
  });

  it("goes to a gateway as a bearer token alone, with no inherited or lent API key beside it", () => {
    const env = sdkRunEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "x" }, { apiKey: KEY, bearer: true }, { ANTHROPIC_API_KEY: "y", ANTHROPIC_BASE_URL: "https://gateway.example.com" });
    expect(env).toEqual({ PATH: "/bin", ANTHROPIC_BASE_URL: "https://gateway.example.com", [AUTH_TOKEN_ENV]: KEY });
  });

  it("is kept out of rows and errors when it is lent as a bearer token", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk, { env: sdkRunEnv({ PATH: "/bin" }, { apiKey: KEY, bearer: true }) });
    sdk.last.push(assistantText(`echo ${KEY}`), apiError(`bad key ${KEY}`));
    const error = await worker.first.then(() => null, (caught: unknown) => caught);
    expect((error as Error).message).not.toContain(KEY);
    expect(JSON.stringify(worker.rows)).not.toContain(KEY);
  });
});

describe("exit code", () => {
  it("is null after a failed turn so the error text becomes the Worker's progress", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(apiError("API Error: 529 overloaded", 529));
    await worker.first.catch(() => undefined);
    await worker.stop();
    expect(await worker.exited).toBeNull();
  });

  it("is zero after a clean finish", async () => {
    const sdk = new FakeSdk();
    const worker = await start(sdk);
    sdk.last.push(success());
    await worker.first;
    await worker.stop();
    expect(await worker.exited).toBe(0);
  });
});

describe("loading the SDK", () => {
  it("refuses the installed SDK under the engine guard and uses a loader when one is set", async () => {
    setSdkLoader(null);
    await expect(loadSdk()).rejects.toBeInstanceOf(SdkUnavailable);
    const sdk = new FakeSdk();
    setSdkLoader(() => Promise.resolve(sdk));
    expect(await loadSdk()).toBe(sdk);
    setSdkLoader(null);
  });
});
