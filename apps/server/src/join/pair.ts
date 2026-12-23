import { pairResponse, parse } from "@chaeyn/classify-protocol";
import { DaemonError } from "../daemon/errors.js";
import type { PrimaryAddress } from "./primary.js";

const PAIR_TIMEOUT_MS = 15_000;

interface PairInput {
  readonly primary: PrimaryAddress;
  readonly code: string;
  readonly publicKey: string;
  readonly name: string;
  readonly fetch: typeof fetch;
}

export async function pairWithPrimary(input: PairInput): Promise<string> {
  let response: Response;
  try {
    response = await input.fetch(`${input.primary.httpOrigin}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: input.code, publicKey: input.publicKey, name: input.name, kind: "joined" }),
      signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "no answer";
    throw new DaemonError("unreachable", `cannot reach the main device at ${input.primary.origin}: ${detail}`, { cause: error });
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new DaemonError("refused", `the main device refused the pairing code: ${errorMessage(body) ?? `HTTP ${String(response.status)}`}`);
  }
  const parsed = parse(pairResponse, body);
  if (!parsed.ok) throw new DaemonError("bad-response", "the main device answered the pairing with an unexpected body");
  return parsed.value.device;
}

function errorMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  const error = body.error;
  if (typeof error !== "object" || error === null || !("message" in error)) return null;
  return typeof error.message === "string" ? error.message : null;
}
