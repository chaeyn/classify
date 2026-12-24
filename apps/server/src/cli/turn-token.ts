import { TURN_TOKEN_ENV } from "../approvals/constants.js";
import type { CliResult } from "./run.js";

export function missingTurnToken(env: NodeJS.ProcessEnv, command: string): CliResult | null {
  const token = env[TURN_TOKEN_ENV];
  if (typeof token === "string" && token.length > 0) return null;
  return {
    exitCode: 1,
    stdout: "",
    stderr: `classify: ${command} needs a bot turn token. Run it through the classify MCP shell tool (the shell tool in the classify MCP server) instead.\n`,
  };
}
