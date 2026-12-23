import { randomUUID } from "node:crypto";
import type { Agent, Params } from "@chaeyn/classify-protocol";
import { detectAgents } from "../agents/detect.js";
import type { AgentReport } from "../agents/agents.js";
import { engineRunner } from "../engines/worker.js";
import type { AgentArgs } from "./agent-args.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";

export {  parseAgentArgs,  } from "./agent-args.js";

const DETECT_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

export async function runAgent(args: AgentArgs, socketPath: string, env?: NodeJS.ProcessEnv): Promise<string> {
  if (args.action === "ls") {
    const device = args.device === undefined ? undefined : await deviceIdFor(socketPath, env, args.device);
    const params = { ...(device === undefined ? {} : { device }), ...(args.refresh ? { refresh: true } : {}) };
    const { agents } = await callMethod(socketPath, "agent.list", params, DETECT_TIMEOUT_MS, env);
    return formatAgents(agents);
  }
  if (args.action === "report") {
    const { agents, unread } = await detectAgents(engineRunner(env ?? process.env));
    await callMethod(socketPath, "agent.report", { agents, ...(unread.length === 0 ? {} : { unread }) }, DETECT_TIMEOUT_MS, env);
    return formatReports(agents, unread);
  }
  if (args.action === "install") {
    const name = args.name as Params<"agent.install">["name"];
    const outcome = await callMethod(socketPath, "agent.install", { name }, INSTALL_TIMEOUT_MS, env);
    if (outcome.outcome === "failed") throw new Error(`${outcome.error} Install page: ${outcome.url}`);
    return `installed ${name}\n`;
  }
  const params = { device: args.device, name: args.name, key: randomUUID() };
  if (args.action === "connect") {
    return `connected ${formatAgent(await callMethod(socketPath, "agent.connect", params, undefined, env))}`;
  }
  return `disconnected ${formatAgent(await callMethod(socketPath, "agent.disconnect", params, undefined, env))}`;
}

function formatAgents(agents: readonly Agent[]): string {
  if (agents.length === 0) return "no agents\n";
  return agents.map(formatAgent).join("");
}

function formatAgent(agent: Agent): string {
  return `${agent.device}  ${agent.name}  ${agent.version}  ${signInOf(agent.signedIn)}  ${connectedOf(agent.connected)}\n`;
}

function formatReports(reports: readonly AgentReport[], unread: readonly string[]): string {
  if (reports.length === 0 && unread.length === 0) return "no agents\n";
  const found = reports.map((report) => `${report.name}  ${report.version}  ${signInOf(report.signedIn)}\n`);
  return [...found, ...unread.map((name) => `${name}  did not answer, kept as it was\n`)].join("");
}

function signInOf(signedIn: boolean | null): string {
  return signedIn === null ? "sign-in unknown" : signedIn ? "signed in" : "signed out";
}

function connectedOf(connected: boolean): string {
  return connected ? "connected" : "not connected";
}
