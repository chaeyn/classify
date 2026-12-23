import { verify } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MEDIA_URL_TTL_SECONDS, mediaSignedText, type MediaSignedMethod } from "@chaeyn/classify-protocol";
import { textOrNull } from "../db/rows.js";
import { parsePublicKey } from "../devices/devices.js";
import { MethodError } from "../protocol/errors.js";

type MediaAuth =
  | { readonly ok: true; readonly deviceId: string }
  | { readonly ok: false; readonly code: "unauthorized" | "revoked"; readonly message: string };

const UNAUTHORIZED: MediaAuth = { ok: false, code: "unauthorized", message: "unknown device or bad signature" };
const REVOKED: MediaAuth = { ok: false, code: "revoked", message: "this device was revoked" };

export function authorizeMedia(
  db: DatabaseSync,
  input: {
    readonly method: MediaSignedMethod;
    readonly pathname: string;
    readonly device: string | undefined;
    readonly expires: string | undefined;
    readonly signature: string | undefined;
    readonly now: Date;
  },
): MediaAuth {
  if (input.device === undefined) return UNAUTHORIZED;
  const row = db.prepare("SELECT public_key, revoked_at FROM devices WHERE id = ?").get(input.device);
  if (row === undefined) return UNAUTHORIZED;
  const publicKey = textOrNull(row, "public_key");
  if (publicKey === null) return UNAUTHORIZED;
  if (textOrNull(row, "revoked_at") !== null) return REVOKED;
  const expires = canonicalExpires(input.expires, input.now);
  if (expires === null || input.signature === undefined) return UNAUTHORIZED;
  try {
    const key = parsePublicKey(publicKey);
    const payload = Buffer.from(
      mediaSignedText({ method: input.method, pathname: input.pathname, expires, device: input.device }),
      "utf8",
    );
    const signature = Buffer.from(input.signature, "base64url");
    if (!verify(null, payload, key, signature)) return UNAUTHORIZED;
  } catch (error) {
    if (error instanceof MethodError && error.code === "revoked") return REVOKED;
    return UNAUTHORIZED;
  }
  return { ok: true, deviceId: input.device };
}

function canonicalExpires(raw: string | undefined, now: Date): number | null {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return null;
  const expires = Number(raw);
  if (!Number.isSafeInteger(expires) || String(expires) !== raw) return null;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (expires <= nowSeconds || expires > nowSeconds + MEDIA_URL_TTL_SECONDS) return null;
  return expires;
}
