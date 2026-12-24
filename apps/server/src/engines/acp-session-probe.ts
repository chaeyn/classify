import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureScratchDir } from "../daemon/paths.js";
import { field, Peer, RpcError, text } from "../providers/agent/jsonrpc.js";
import { localAcpTransport } from "./acp-transport.js";
import { resolveEngine, withBinDir, type EngineBinary } from "./resolve.js";

type AcpSessionState = "signed-in" | "signed-out" | "unknown";

const PROBE_MARK = "classify-acp-session";

const PROBE_TIMEOUT_MS = 8_000;
const AUTH_REQUIRED = -32000;

export function acpSessionProbeArgs(acpArgs: readonly string[]): readonly string[] {
  return [PROBE_MARK, ...acpArgs];
}

export function isAcpSessionProbe(args: readonly string[]): boolean {
  return args[0] === PROBE_MARK;
}

export function parseAcpSessionProbe(stdout: string): AcpSessionState | null {
  const state = /^state (signed-in|signed-out|unknown)$/.exec(stdout.trim())?.[1];
  return state === "signed-in" || state === "signed-out" || state === "unknown" ? state : null;
}

export async function acpSessionProbeStdout(engine: EngineBinary, probeArgs: readonly string[], env: NodeJS.ProcessEnv, dataDir?: string): Promise<string> {
  try {
    const located = await resolveEngine(engine, env);
    if (!located.found) return "state unknown\n";
    return `state ${await acpSessionState(located.path, probeArgs.slice(1), withBinDir(env, located.path), engine.label, dataDir)}\n`;
  } catch {
    return "state unknown\n";
  }
}

export async function acpSessionState(command: string, args: readonly string[], env: NodeJS.ProcessEnv, label: string, dataDir?: string): Promise<AcpSessionState> {
  const cwd = dataDir === undefined ? join(tmpdir(), "classify-acp-session") : await ensureScratchDir(dataDir, "probes", "acp-session");
  if (dataDir === undefined) await mkdir(cwd, { recursive: true });
  const transport = localAcpTransport({ command, args, cwd, env });
  transport.stderr?.resume();
  const peer = new Peer(transport.stdout, transport.stdin);
  const timeout = setTimeout(() => {
    peer.fail(new Error(`${label} status check timed out`));
  }, PROBE_TIMEOUT_MS);
  try {
    const initialized = await peer.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "classify", version: "0.0.0" },
    });
    if (field(initialized, "protocolVersion") !== 1) return "unknown";
    const session = await peer.request("session/new", { cwd, mcpServers: [] });
    return text(field(session, "sessionId")) ? "signed-in" : "unknown";
  } catch (error) {
    return error instanceof RpcError && error.code === AUTH_REQUIRED && /authentication required|not signed in/i.test(error.message)
      ? "signed-out"
      : "unknown";
  } finally {
    clearTimeout(timeout);
    await transport.stop();
  }
}
