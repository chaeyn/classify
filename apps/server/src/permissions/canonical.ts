import { createHash } from "node:crypto";
import { isPlainObject } from "@chaeyn/classify-protocol";

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("json number must be finite");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("json value is not supported");
}

export function approvalBinding(subject: {
  readonly address: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}): string {
  const body = canonicalJson({
    address: subject.address,
    tool: subject.tool,
    arguments: subject.arguments,
  });
  return createHash("sha256").update(body).digest("hex");
}
