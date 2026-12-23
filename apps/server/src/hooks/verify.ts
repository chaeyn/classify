import { createHmac, timingSafeEqual } from "node:crypto";
import type { Hook } from "@chaeyn/classify-protocol";

export type HookKind = Hook["kind"];

export type HookHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

const SLACK_TOLERANCE_SECONDS = 300;

interface SignedRequest {
  readonly kind: HookKind;
  readonly secret: string;
  readonly headers: HookHeaders;
  readonly body: Buffer;
  readonly nowMs: number;
}

export function verifySignature(request: SignedRequest): boolean {
  if (request.kind === "slack") return verifySlack(request);
  const name = request.kind === "github" ? "x-hub-signature-256" : "x-maru-signature";
  return matches(request.secret, request.body, "sha256=", headerOf(request.headers, name));
}

export function headerOf(headers: HookHeaders, name: string): string | null {
  const value = headers[name];
  if (value === undefined) return null;
  if (typeof value === "string") return value;
  return value[0] ?? null;
}

export function sign(secret: string, message: Buffer | string): string {
  return createHmac("sha256", secret).update(message).digest("hex");
}

function verifySlack(request: SignedRequest): boolean {
  const stamp = headerOf(request.headers, "x-slack-request-timestamp");
  if (stamp === null || !/^[0-9]{1,12}$/.test(stamp)) return false;
  const age = Math.abs(Math.floor(request.nowMs / 1000) - Number(stamp));
  if (age > SLACK_TOLERANCE_SECONDS) return false;
  const signed = Buffer.concat([Buffer.from(`v0:${stamp}:`), request.body]);
  return matches(request.secret, signed, "v0=", headerOf(request.headers, "x-slack-signature"));
}

function matches(secret: string, message: Buffer, prefix: string, given: string | null): boolean {
  if (given === null) return false;
  const expected = Buffer.from(`${prefix}${sign(secret, message)}`);
  const offered = Buffer.from(given);
  return offered.length === expected.length && timingSafeEqual(offered, expected);
}
