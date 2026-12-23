import type { DatabaseSync } from "node:sqlite";
import { shellQuote } from "@chaeyn/classify-runner";
import { text } from "../db/rows.js";
import { runSshScript, type SshScriptResult } from "../devices/ssh.js";
import { remoteAgentPathPrelude } from "../engines/acp-transport.js";
import { antigravityRemoteProbeScript, isAntigravityAuthProbe } from "../accounts/antigravity-auth.js";
import { isAcpSessionProbe } from "../engines/acp-session-probe.js";
import type { RunResult, Runner } from "../engines/worker.js";
import { applyAgentReport } from "./agents.js";
import { detectAgents } from "./detect.js";

export type SshScript = (host: string, script: string) => Promise<SshScriptResult>;

export interface SshAgentsHost {
  readonly db: DatabaseSync;
  readonly hub: { flush(): void };
  readonly now: () => Date;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
}

class SshUnanswered extends Error {}

const MARK = "classify-agent";
const NOT_FOUND = 127;
const PATH_PRELUDE = `${remoteAgentPathPrelude()}\n`;

const refreshing = new WeakMap<DatabaseSync, Map<string, Promise<void>>>();
const looked = new WeakMap<DatabaseSync, Set<string>>();

export function agentCheckScript(bin: string, args: readonly string[]): string {
  if (isAntigravityAuthProbe(bin, args)) return `${PATH_PRELUDE}\n${antigravityRemoteProbeScript()}`;
  if (isAcpSessionProbe(args)) return `echo 'state unknown'\necho '${MARK} 0'\n`;
  const command = [bin, ...args].map(shellQuote).join(" ");
  return `${PATH_PRELUDE}command -v ${shellQuote(bin)} >/dev/null 2>&1 || { echo '${MARK} ${String(NOT_FOUND)}'; exit 0; }
out=$(${command} 2>/dev/null </dev/null); code=$?
printf '%s\\n' "$out"
echo "${MARK} $code"
`;
}

export function parseAgentCheck(stdout: string, bin: string): RunResult | null {
  const lines = stdout.split("\n");
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const match = /^classify-agent (\d{1,3})$/.exec(lines.pop() ?? "");
  if (match === null) return null;
  const code = Number(match[1]);
  if (code === NOT_FOUND) return { code: null, stdout: "", checked: [`${bin} on the ssh host`] };
  return { code, stdout: lines.join("\n") };
}

export function sshEngineRunner(host: string, run: SshScript): Runner {
  let last: Promise<unknown> = Promise.resolve();
  let unanswered: SshUnanswered | null = null;
  return (engine, args) => {
    const next = last.then(async () => {
      if (unanswered !== null) throw unanswered;
      const result = await run(host, agentCheckScript(engine.bin, args));
      const parsed = result.ok ? parseAgentCheck(result.stdout, engine.bin) : null;
      if (parsed === null) {
        unanswered = new SshUnanswered(result.ok ? "the ssh host gave no answer" : result.problem);
        throw unanswered;
      }
      return parsed;
    });
    last = next.catch(() => undefined);
    return next;
  };
}

export async function refreshSshAgents(
  host: SshAgentsHost,
  only?: string,
  run?: SshScript,
  options: { readonly firstTimeOnly?: boolean } = {},
): Promise<void> {
  const script = run ?? ((alias: string, body: string) => runSshScript(alias, host.dataDir, host.runEnv, body));
  const rows = host.db.prepare("SELECT id, ssh_alias FROM devices WHERE kind = 'ssh' AND revoked_at IS NULL").all();
  const seen = looked.get(host.db) ?? new Set<string>();
  looked.set(host.db, seen);
  const wanted = rows.filter((row) => {
    const id = text(row, "id");
    return (only === undefined || id === only) && !(options.firstTimeOnly === true && seen.has(id));
  });
  for (const row of wanted) seen.add(text(row, "id"));
  await Promise.all(wanted.map((row) => refreshOne(host, text(row, "id"), text(row, "ssh_alias"), script)));
}

function refreshOne(host: SshAgentsHost, id: string, alias: string, run: SshScript): Promise<void> {
  const current = refreshing.get(host.db) ?? new Map<string, Promise<void>>();
  refreshing.set(host.db, current);
  const running = current.get(id);
  if (running !== undefined) return running;
  const next = detectAgents(sshEngineRunner(alias, run))
    .then(({ agents, unread }) => {
      const still = host.db.prepare("SELECT id FROM devices WHERE id = ? AND kind = 'ssh' AND revoked_at IS NULL").get(id);
      if (still === undefined) return;
      applyAgentReport(host.db, id, agents, host.now().toISOString(), unread);
      host.hub.flush();
    })
    .catch(() => undefined)
    .finally(() => {
      current.delete(id);
    });
  current.set(id, next);
  return next;
}
