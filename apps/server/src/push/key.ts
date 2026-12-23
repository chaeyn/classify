import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { lockedError, rethrowSeal } from "../accounts/accounts.js";
import type { Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import type { SecretStore } from "../secrets/store.js";

const APNS_SECRET = "apns";
export const APNS_PROVIDER = "apns";

const APPLE_ID = /^[A-Z0-9]{10}$/;
const NOT_A_KEY = "this is not an APNs key; paste the whole .p8 file from the Apple Developer site";

export interface ApnsKey {
  readonly teamId: string;
  readonly keyId: string;
  readonly key: string;
}

export function apnsIds(id: string): { readonly teamId: string; readonly keyId: string } | null {
  const [teamId = "", keyId = "", ...rest] = id.split(".");
  return rest.length === 0 && APPLE_ID.test(teamId) && APPLE_ID.test(keyId) ? { teamId, keyId } : null;
}

function apnsKeyFromText(teamId: string, keyId: string, value: string): ApnsKey {
  const body = value.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) throw new MethodError("invalid_params", NOT_A_KEY);
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: Buffer.from(body, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new MethodError("invalid_params", NOT_A_KEY);
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new MethodError("invalid_params", NOT_A_KEY);
  }
  return { teamId, keyId, key: key.export({ format: "pem", type: "pkcs8" }) };
}

export async function readApnsKey(secrets: SecretStore): Promise<ApnsKey | null> {
  if (secrets.locked()) return null;
  let stored: string | null;
  try {
    stored = await secrets.get(APNS_SECRET);
  } catch {
    return null;
  }
  if (stored === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return null;
  }
  if (!isPlainObject(value)) return null;
  const { teamId, keyId, key } = value;
  if (typeof teamId !== "string" || typeof keyId !== "string" || typeof key !== "string") return null;
  return { teamId, keyId, key };
}

export function signJwt(key: ApnsKey, now: Date): string {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: key.keyId })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ iss: key.teamId, iat: Math.floor(now.getTime() / 1000) })).toString("base64url");
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: createPrivateKey(key.key), dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

export async function saveApnsKey(
  services: Pick<Services, "secrets" | "push">,
  ids: { readonly teamId: string; readonly keyId: string },
  value: string,
): Promise<void> {
  const key = apnsKeyFromText(ids.teamId, ids.keyId, value);
  if (services.push === undefined) throw new MethodError("unavailable", "this server does not send push notifications");
  if (services.secrets.locked()) throw lockedError(services.secrets);
  await services.push.checkKey(key);
  try {
    await services.secrets.put(APNS_SECRET, JSON.stringify(key));
  } catch (error) {
    rethrowSeal(error);
  }
}
