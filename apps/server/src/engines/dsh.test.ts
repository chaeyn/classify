import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import {
  DSH_API_KEY_ENV,
  DSH_VERSION,
  dshAgentsHomePath,
  dshApiForWire,
  dshBaseUrl,
  dshRoute,
  dshHomePath,
  dshNodeProblem,
  dshPatchYaml,
  dshProviderId,
  dshSessionDirectoryName,
  dshVersionProblem,
  ensureDshHome,
  networkOffProfilePatch,
  writeDshPatchFile,
} from "./dsh.js";

const boxes: string[] = [];

afterEach(() => {
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
});

function box(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-test-"));
  boxes.push(dir);
  return dir;
}

describe("DeepSeek Harness preflight", () => {
  it("accepts Node 24.22.3 and 26.13.1 and rejects the versions outside the range", () => {
    expect(dshNodeProblem("24.22.3")).toBeNull();
    expect(dshNodeProblem("24.24.0")).toBeNull();
    expect(dshNodeProblem("26.13.1")).toBeNull();
    expect(dshNodeProblem("27.0.0")).toBeNull();
    expect(dshNodeProblem("24.22.2")).toContain("^24.22.3 || >=26.13.1");
    expect(dshNodeProblem("23.9.0")).toContain("^24.22.3 || >=26.13.1");
    expect(dshNodeProblem("25.0.0")).toContain("^24.22.3 || >=26.13.1");
    expect(dshNodeProblem("26.13.0")).toContain("^24.22.3 || >=26.13.1");
  });

  it("requires the exact pinned dsh version on a supported Node", () => {
    const command = "npm install -g @deepseek-ai/dsh@0.4.0-rc.2";
    expect(dshVersionProblem(DSH_VERSION, "24.24.0", command)).toBeNull();
    expect(dshVersionProblem("0.4.1-alpha.2", "24.24.0", command)).toContain("Install it with npm install -g @deepseek-ai/dsh@0.4.0-rc.2.");
    expect(dshVersionProblem("0.4.1-alpha.2", "24.10.0", command)).toContain("^24.22.3 || >=26.13.1");
    expect(dshVersionProblem(null, "24.24.0", command)).toContain("did not report its version");
  });

  it("maps the Classify wire to the DSH protocol", () => {
    expect(dshApiForWire("messages")).toBe("anthropic-messages");
    expect(dshApiForWire("responses")).toBe("openai-responses");
    expect(dshApiForWire("chat-completions")).toBe("openai-completions");
    expect(dshApiForWire("agent")).toBeNull();
    expect(dshProviderId("acct-key")).toBe("classify-acct-key");
  });

  it("routes a bearer OpenGateway account over chat completions and refuses other bearer messages gateways", () => {
    expect(dshRoute({ wire: "messages", baseUrl: "https://apis.opengateway.ai/v1", bearer: true })).toEqual({
      wire: "chat-completions",
      baseUrl: "https://apis.opengateway.ai/v1",
    });
    for (const baseUrl of ["https://gateway.example.com/v1", "https://apis.opengateway.ai.example.com/v1", "http://apis.opengateway.ai/v1"]) {
      expect(() => dshRoute({ wire: "messages", baseUrl, bearer: true }), baseUrl).toThrow("bearer authorization");
    }
    for (const wire of ["messages", "responses", "chat-completions"]) {
      expect(dshRoute({ wire, baseUrl: "https://gateway.example.com/v1" })).toEqual({ wire, baseUrl: "https://gateway.example.com/v1" });
    }
  });

  it("passes each DSH protocol the base URL it expects", () => {
    expect(dshBaseUrl("anthropic-messages", "https://gateway.example.com/v1")).toBe("https://gateway.example.com");
    expect(dshBaseUrl("anthropic-messages", "https://gateway.example.com/v1/")).toBe("https://gateway.example.com");
    expect(dshBaseUrl("anthropic-messages", "https://gateway.example.com")).toBe("https://gateway.example.com");
    expect(dshBaseUrl("anthropic-messages", "https://gateway.example.com/")).toBe("https://gateway.example.com");
    expect(dshBaseUrl("anthropic-messages", "https://gateway.example.com/anthropic/v1")).toBe("https://gateway.example.com/anthropic");
    expect(dshBaseUrl("anthropic-messages", "https://api.anthropic.com/v1")).toBe("https://api.anthropic.com");
    expect(dshBaseUrl("openai-completions", "https://gateway.example.com/v1")).toBe("https://gateway.example.com/v1");
    expect(dshBaseUrl("openai-completions", "https://gateway.example.com/v1/")).toBe("https://gateway.example.com/v1");
    expect(dshBaseUrl("openai-completions", "https://gateway.example.com")).toBe("https://gateway.example.com");
    expect(dshBaseUrl("openai-completions", "https://api.openai.com/v1")).toBe("https://api.openai.com/v1");
    expect(dshBaseUrl("openai-responses", "https://gateway.example.com/v1")).toBe("https://gateway.example.com/v1");
    expect(dshBaseUrl("openai-responses", "https://gateway.example.com/v1/")).toBe("https://gateway.example.com/v1");
    expect(dshBaseUrl("openai-responses", "https://gateway.example.com")).toBe("https://gateway.example.com");
    expect(dshBaseUrl("openai-responses", "https://api.openai.com/v1")).toBe("https://api.openai.com/v1");
  });
});

describe("DeepSeek Harness launch patch", () => {
  it("names the credential reference without a secret and sets the ACP route defaults", () => {
    const secret = "test-dsh-secret-canary-4a1f";
    const text = dshPatchYaml({
      accountId: "acct-key",
      wire: "responses",
      baseUrl: "https://gateway.example.com/v1",
      model: "deepseek-v4-test",
      models: [
        {
          id: "deepseek-v4-test",
          name: "DeepSeek V4 Test",
          contextWindow: 128000,
          reasoningEfforts: { low: "low", high: "high" },
        },
        { id: "deepseek-v4-eco", compat: { thinkingFormat: "deepseek" } },
      ],
    });
    expect(text).not.toContain(secret);
    const parsed = parse(text) as unknown[];
    expect(parsed).toEqual([
      {
        insert: [
          {
            id: "classify-dsh-provider",
            name: "@deepseek-ai/dsh-llm-pi-ai/provider",
            config: {
              provider: "classify-acct-key",
              displayName: "Classify",
              apiKeyEnv: DSH_API_KEY_ENV,
              api: "openai-responses",
              baseURL: "https://gateway.example.com/v1",
              models: [
                {
                  id: "deepseek-v4-test",
                  name: "DeepSeek V4 Test",
                  contextWindow: 128000,
                  reasoningEfforts: { low: "low", high: "high" },
                },
                { id: "deepseek-v4-eco", compat: { thinkingFormat: "deepseek" } },
              ],
            },
          },
        ],
      },
      { id: "acp", config: { provider: "classify-acct-key", model: "deepseek-v4-test" } },
    ]);
  });

  it("strips the trailing v1 from the patch base URL for anthropic-messages", () => {
    const text = dshPatchYaml({
      accountId: "acct-key",
      wire: "messages",
      baseUrl: "https://gateway.example.com/v1/",
      models: [{ id: "deepseek-v4-test" }],
      model: "deepseek-v4-test",
    });
    const parsed = parse(text) as unknown[];
    expect(parsed).toEqual([
      {
        insert: [
          {
            id: "classify-dsh-provider",
            name: "@deepseek-ai/dsh-llm-pi-ai/provider",
            config: {
              provider: "classify-acct-key",
              displayName: "Classify",
              apiKeyEnv: DSH_API_KEY_ENV,
              api: "anthropic-messages",
              baseURL: "https://gateway.example.com",
              models: [{ id: "deepseek-v4-test" }],
            },
          },
        ],
      },
      { id: "acp", config: { provider: "classify-acct-key", model: "deepseek-v4-test" } },
    ]);
  });

  it("turns the profile's network-facing rows off and keeps dsh owned paths under the data directory", () => {
    const root = box();
    expect(dshHomePath(root)).toBe(join(root, "agents", "dsh", DSH_VERSION, "home"));
    expect(dshAgentsHomePath(root)).toBe(join(root, "agents", "dsh", DSH_VERSION, "agents-home"));
    expect(dshSessionDirectoryName("dsh-session-1")).toBe("dsh-session-1");
    const parsed = parse(networkOffProfilePatch()) as { id: string; disabled?: boolean; config?: { enabled?: boolean } }[];
    expect(parsed.find((row) => row.id === "session-log-deepseek")?.config?.enabled).toBe(false);
    expect(parsed.find((row) => row.id === "session-telemetry-otel")?.disabled).toBe(true);
    expect(parsed.find((row) => row.id === "tool-web")?.disabled).toBe(true);
  });
});

describe("DeepSeek Harness owned home", () => {
  it("seeds the profile once, keeps private modes, and writes no credential into the profile", async () => {
    const root = box();
    const home = dshHomePath(root);
    const calls: string[][] = [];
    const run = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => {
      calls.push([command, ...args]);
      expect(env["DSH_HOME"]).toBe(home);
      expect(env[DSH_API_KEY_ENV]).toBeUndefined();
      const profile = join(home, "profiles", "classify-acp");
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, "package.json"), "{}\n");
      return Promise.resolve({ code: 0 });
    };
    const first = await Promise.all([
      ensureDshHome(root, { bin: "/fake/dsh", env: { HOME: root }, run }),
      ensureDshHome(root, { bin: "/fake/dsh", env: { HOME: root }, run }),
    ]);
    expect(first).toEqual([home, home]);
    expect(calls).toEqual([["/fake/dsh", "--profile", "classify-acp", "--from-default-profile", "acp", "--help"]]);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    const patchPath = join(home, "profiles", "classify-acp", "cordis.patch.yml");
    expect(statSync(patchPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(patchPath, "utf8")).toContain("session-log-deepseek");
    expect(existsSync(join(home, "..", "agents-home"))).toBe(true);
  });

  it("skips seeding when the profile already exists and fails clear when seeding fails", async () => {
    const root = box();
    const profile = join(dshHomePath(root), "profiles", "classify-acp");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, "package.json"), "{}\n");
    const never = (): Promise<{ code: number }> => Promise.reject(new Error("must not seed an existing profile"));
    await ensureDshHome(root, { bin: "/fake/dsh", env: {}, run: never });
    const other = box();
    await expect(
      ensureDshHome(other, { bin: "/fake/dsh", env: {}, run: () => Promise.resolve({ code: 1 }) }),
    ).rejects.toThrow("could not create its Classify profile");
  });

  it("writes the per-launch patch in the run folder with mode 0600", async () => {
    const root = box();
    const path = await writeDshPatchFile(join(root, "runs", "acp-1"), "[]\n");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "runs", "acp-1")).mode & 0o777).toBe(0o700);
  });
});
