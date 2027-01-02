import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { ENGINES, type WorkerEngineName } from "./worker.js";
import { resolveEngine } from "./resolve.js";

interface EngineInstall {
  readonly command: string | null;
  readonly url: string;
}

export const ENGINE_INSTALL: Readonly<Record<WorkerEngineName, EngineInstall>> =
  {
    claude: {
      command: "curl -fsSL https://claude.ai/install.sh | bash",
      url: "https://docs.claude.com/en/docs/claude-code/setup",
    },
    codex: {
      command: "npm install -g @openai/codex",
      url: "https://github.com/openai/codex",
    },
    copilot: {
      command: "npm install -g @github/copilot",
      url: "https://docs.github.com/en/copilot/how-tos/copilot-cli",
    },
    kiro: {
      command: "curl -fsSL https://cli.kiro.dev/install | bash",
      url: "https://kiro.dev/docs/cli/",
    },
    auggie: {
      command: "npm install -g @augmentcode/auggie",
      url: "https://docs.augmentcode.com/cli/overview",
    },
    grok: { command: null, url: "https://x.ai/cli" },
    antigravity: { command: null, url: "https://antigravity.google/download" },
    qwen: {
      command: "npm install -g @qwen-code/qwen-code",
      url: "https://qwenlm.github.io/qwen-code-docs/",
    },
    opencode: {
      command: "npm install -g opencode-ai",
      url: "https://opencode.ai/docs/",
    },
    pi: {
      command: "npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.35",
      url: "https://github.com/svkozak/pi-acp",
    },
    dsh: {
      command: "npm install -g @deepseek-ai/dsh@0.4.0-rc.2",
      url: "https://github.com/deepseek-ai/deepseek-harness",
    },
  };

type InstallOutcome =
  | { readonly outcome: "ok" }
  | {
      readonly outcome: "failed";
      readonly error: string;
      readonly url: string;
    };

export type InstallRun = (
  command: string,
  env: NodeJS.ProcessEnv,
) => Promise<{ readonly code: number | null; readonly output: string }>;

const INSTALL_TIMEOUT_MS = 4 * 60 * 1000;
const OUTPUT_LIMIT = 8_192;

function shortenHome(text: string, home: string = homedir()): string {
  return home.length > 1 ? text.split(home).join("~") : text;
}

const runInstallCommand: InstallRun = (command, env) =>
  new Promise((resolve) => {
    let output = "";
    const child = spawn("sh", ["-c", command], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_LIMIT);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGKILL"), INSTALL_TIMEOUT_MS);
    timer.unref();
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });

export function installFailure(
  label: string,
  output: string,
  code: number | null,
  home?: string,
): string {
  const last = shortenHome(output, home)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1);
  if (
    /npm: (command )?not found|npm: No such file|npm.*command not found/i.test(
      output,
    )
  )
    return `Node.js and npm are needed to install ${label}. Install Node.js first.`;
  if (/EACCES|permission denied/i.test(output))
    return `The installer for ${label} has no permission to write there.`;
  if (
    /could not resolve host|ENOTFOUND|network|timed out|curl: \(\d+\)/i.test(
      output,
    )
  )
    return `The installer for ${label} could not reach the network.`;
  if (code === null)
    return `The installer for ${label} did not finish in time.`;
  return last === undefined
    ? `The installer for ${label} failed.`
    : `The installer for ${label} failed: ${last.slice(0, 300)}`;
}

export async function installEngine(
  name: WorkerEngineName,
  env: NodeJS.ProcessEnv,
  run: InstallRun = runInstallCommand,
): Promise<InstallOutcome> {
  const engine = ENGINES[name];
  const plan = ENGINE_INSTALL[name];
  if (plan.command === null)
    return {
      outcome: "failed",
      error: `${engine.label} has no command Classify can run. Use the vendor's install page.`,
      url: plan.url,
    };
  const found = await resolveEngine(engine, env);
  if (found.found) return { outcome: "ok" };
  const result = await run(plan.command, env);
  if (result.code !== 0)
    return {
      outcome: "failed",
      error: installFailure(
        engine.label,
        result.output,
        result.code,
        env["HOME"],
      ),
      url: plan.url,
    };
  const after = await resolveEngine(engine, env);
  if (!after.found)
    return {
      outcome: "failed",
      error: `${engine.label} was installed but Classify could not find it.`,
      url: plan.url,
    };
  return { outcome: "ok" };
}
