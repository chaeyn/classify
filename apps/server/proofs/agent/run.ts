#!/usr/bin/env node
import { adapterCommand, ENGINES, type EngineId } from "./engines.ts";
import { runProof } from "./proof.ts";

if (process.env.CLASSIFY_AGENT_PROOF !== "1") {
  console.log("Set CLASSIFY_AGENT_PROOF=1 to run the agent-CLI proof against the signed-in CLIs. Nothing was run.");
  process.exit(0);
}

const wanted = (process.env.CLASSIFY_AGENT_PROOF_ENGINES ?? "claude-code,codex").split(",").map((id) => id.trim());
let failed = false;
for (const id of wanted) {
  const engine = ENGINES[id as EngineId] as (typeof ENGINES)[EngineId] | undefined;
  if (!engine) {
    console.log(`unknown engine ${id}; known: ${Object.keys(ENGINES).join(", ")}`);
    failed = true;
    continue;
  }
  console.log(`\n${engine.id} through ${engine.adapter.package}@${engine.adapter.version}`);
  const results = await runProof(engine, {
    command: adapterCommand(engine),
    env: process.env,
    turnTimeoutMs: 180_000,
    cancelWithinMs: 15_000,
  });
  for (const result of results) {
    console.log(`  ${result.status.padEnd(4)}  ${result.check.padEnd(10)}  ${result.detail}`);
    if (result.status === "fail") failed = true;
  }
  if (results.some((result) => result.status === "fail")) console.log(`  fallback: ${engine.fallback}`);
}
process.exit(failed ? 1 : 0);
