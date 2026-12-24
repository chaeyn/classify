#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATH, PROVIDERS, requestBody, requestHeaders, type Provider } from "./providers.ts";
import { readSse, type SseFrame } from "./sse.ts";
import { errorSignal, reduce, type ErrorSignal, type Turn } from "./wires.ts";

type Check = { name: string; ok: boolean; detail: string };

const saveIndex = process.argv.indexOf("--save");
const saveDir = saveIndex === -1 ? undefined : process.argv[saveIndex + 1];

function save(provider: Provider, name: string, text: string): void {
  if (!saveDir) return;
  mkdirSync(saveDir, { recursive: true });
  writeFileSync(path.join(saveDir, `${provider.id}-${name}`), text);
}

function post(provider: Provider, key: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(provider.baseUrl + PATH[provider.wire], {
    method: "POST",
    headers: requestHeaders(provider.wire, key),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
}

async function streamTurn(provider: Provider, key: string, body: Record<string, unknown>, name: string) {
  const started = performance.now();
  const response = await post(provider, key, body);
  if (!response.ok || !response.body) {
    const text = await response.text();
    save(provider, name, text);
    throw new Error(`HTTP ${String(response.status)}: ${describe(signalOf(response, text))}`);
  }
  const [live, copy] = response.body.tee();
  const raw = new Response(copy).text();
  const frames: SseFrame[] = [];
  let firstEventMs: number | undefined;
  for await (const frame of readSse(live)) {
    firstEventMs ??= Math.round(performance.now() - started);
    frames.push(frame);
  }
  save(provider, name, await raw);
  const turn = reduce[provider.wire](frames);
  return { turn, ms: `first event ${String(firstEventMs)} ms, end ${String(Math.round(performance.now() - started))} ms` };
}

function signalOf(response: Response, text: string): ErrorSignal {
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {} // oxlint-disable-line no-empty
  return errorSignal(response.status, Object.fromEntries(response.headers), body);
}

function describe(signal: ErrorSignal): string {
  return JSON.stringify({ ...signal, message: signal.message?.slice(0, 160) });
}

function summary(turn: Turn): string {
  return JSON.stringify({
    stop: turn.stop,
    rawStop: turn.rawStop,
    text: turn.text.slice(0, 80),
    toolCalls: turn.toolCalls.map((call) => ({ name: call.name, arguments: call.arguments })),
    usage: turn.usage,
    error: turn.error,
  });
}

async function attempt(name: string, run: () => Promise<Check>): Promise<Check> {
  try {
    return await run();
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

const modelFor = (provider: Provider): string =>
  process.env[`CLASSIFY_WIRE_MODEL_${provider.id.toUpperCase().replaceAll("-", "_")}`] ?? provider.defaultModel;

async function prove(provider: Provider, key: string): Promise<Check[]> {
  const model = modelFor(provider);
  const checks: Check[] = [];

  let first: Turn | undefined;
  checks.push(
    await attempt("streamed tool call", async () => {
      const { turn, ms } = await streamTurn(provider, key, requestBody(provider.wire, model), "tool-turn.sse");
      first = turn;
      const call = turn.toolCalls[0];
      const args = call ? (JSON.parse(call.arguments) as Record<string, unknown>) : {};
      return {
        name: "streamed tool call",
        ok: turn.stop === "tool_use" && call?.name === "get_weather" && typeof args["city"] === "string" && call.id !== "",
        detail: `${ms} ${summary(turn)}`,
      };
    }),
  );

  checks.push(
    await attempt("answer after tool result", async () => {
      const call = first?.toolCalls[0];
      if (!first || !call) return { name: "answer after tool result", ok: false, detail: "no tool call to answer" };
      const body = requestBody(provider.wire, model, { text: first.text, call, output: first.output });
      const { turn, ms } = await streamTurn(provider, key, body, "final-turn.sse");
      return { name: "answer after tool result", ok: turn.stop === "end" && turn.text !== "", detail: `${ms} ${summary(turn)}` };
    }),
  );

  for (const [name, badKey, badModel] of [
    ["rejected key", "maru-wire-proof-invalid-key", model],
    ["unknown model", key, "maru-wire-proof-no-such-model"],
  ] as const) {
    checks.push(
      await attempt(name, async () => {
        const response = await post(provider, badKey, requestBody(provider.wire, badModel));
        const text = await response.text();
        save(provider, `${name.replace(" ", "-")}.json`, JSON.stringify({ status: response.status, headers: Object.fromEntries(response.headers), body: text }, null, 2));
        const signal = signalOf(response, text);
        return { name, ok: response.status >= 400 && response.status < 500, detail: describe(signal) };
      }),
    );
  }
  return checks;
}

if (process.env["CLASSIFY_WIRE_PROOF"] !== "1") {
  console.log("skip: set CLASSIFY_WIRE_PROOF=1 and a provider key to run the wire proof (see proofs/wire/README.md)");
  process.exit(0);
}

let failed = 0;
for (const provider of PROVIDERS) {
  const key = process.env[provider.keyEnv];
  if (!key || !provider.baseUrl || !modelFor(provider)) {
    console.log(`- ${provider.id} (${provider.wire}): skip, ${provider.keyEnv}, base URL, or model not set`);
    continue;
  }
  console.log(`- ${provider.id} (${provider.wire})`);
  for (const check of await prove(provider, key)) {
    if (!check.ok) failed += 1;
    console.log(`  ${check.ok ? "pass" : "FAIL"} ${check.name}: ${check.detail.replaceAll(key, "<key>")}`);
  }
}
process.exit(failed > 0 ? 1 : 0);
