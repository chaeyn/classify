import { execFile } from "node:child_process";

const OBSIDIAN_CLI_SKILL = "obsidian-cli";

export const OBSIDIAN_NOT_RUNNING_NOTE =
  "Note: the Obsidian app is not running, so the obsidian CLI will fail. Ask the user to open Obsidian first.";

export interface ObsidianProbe {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly running: () => Promise<boolean>;
}

const systemProbe: ObsidianProbe = {
  platform: process.platform,
  env: process.env,
  running: () =>
    new Promise((resolve) => {
      execFile("pgrep", ["-x", "Obsidian"], { timeout: 2000 }, (error) => {
        resolve(error === null);
      });
    }),
};

export function skillShown(name: string, probe: Pick<ObsidianProbe, "platform" | "env"> = systemProbe): boolean {
  if (name !== OBSIDIAN_CLI_SKILL) return true;
  return probe.platform === "darwin" && probe.env["CLASSIFY_VAULT_GUARD"] !== "1";
}

export async function skillUseNote(name: string, probe: ObsidianProbe = systemProbe): Promise<string | null> {
  if (name !== OBSIDIAN_CLI_SKILL || !skillShown(name, probe)) return null;
  return (await probe.running()) ? null : OBSIDIAN_NOT_RUNNING_NOTE;
}
