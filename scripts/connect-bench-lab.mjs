#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bench = path.join(root, "scripts", "connect-bench.mjs");
const LAB_DELAY_MS = 150;
const LAB_LOSS_PCT = 5;

export function labArgs(argv) {
  const has = (flag) => argv.some((token) => token === flag || token.startsWith(`${flag}=`));
  const next = [...argv];
  if (!has("--delay-ms")) next.push("--delay-ms", String(LAB_DELAY_MS));
  if (!has("--loss-pct")) next.push("--loss-pct", String(LAB_LOSS_PCT));
  return next;
}

export function namespaceCheck() {
  const probe = spawnSync("unshare", ["-rn", "true"], { encoding: "utf8" });
  if (probe.error !== undefined) return { ok: false, reason: probe.error.message };
  if (probe.status !== 0) {
    const detail = (probe.stderr || probe.stdout || `exit ${String(probe.status)}`).trim().split("\n")[0];
    return { ok: false, reason: detail };
  }
  return { ok: true, reason: "unprivileged network namespaces are available" };
}

function main() {
  const ns = namespaceCheck();
  const note = ns.ok
    ? "lab: unprivileged network namespaces are available on this host; this runner still uses the harness's frame-level netem so the run is repeatable without privileges"
    : `lab: Linux network namespaces with tc netem need CAP_NET_ADMIN (${ns.reason}); using the harness's unprivileged frame-level netem: ${String(LAB_DELAY_MS)} ms delay and ${String(LAB_LOSS_PCT)}% loss per direction, 200 ms retransmit stall`;
  process.stderr.write(`${note}\n`);
  const child = spawn(process.execPath, [bench, ...labArgs(process.argv.slice(2))], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });
  child.on("exit", (code, signal) => {
    if (signal !== null) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
