import type { Product } from "../../../catalog/google/server/tools.mjs";
import {
  decryptJson,
  encryptJson,
  equalText,
  generatePropsKey,
  openForToken,
  randomId,
  sealForToken,
  sha256Base64url,
  sha256Hex,
  unwrapPropsKey,
  wrapPropsKey,
} from "./crypto.js";
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS, type GatewayEnv } from "./env.js";
import { isProps, type GoogleProps } from "./google.js";
import type { Kv } from "./kv.js";
import { recordGrant } from "./allow.js";

export type ClientRecord = {
  readonly clientId: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
};

export type TxnRecord = {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly resource: string;
  readonly product: Product;
  readonly scope: string;
  readonly classifyState: string;
};

type GrantRecord = {
  readonly id: string;
  readonly clientId: string;
  readonly resource: string;
  readonly scope: string;
  readonly encryptedProps: string;
  readonly wrappedKey: string;
  readonly refreshHash: string;
  readonly expiresAt: number;
  readonly accessHash: string;
};

type CodeRecord = {
  readonly grantId: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly resource: string;
  readonly scope: string;
  readonly refreshCipher: string;
};

type AccessRecord = {
  readonly grantId: string;
  readonly clientId: string;
  readonly resource: string;
  readonly scope: string;
  readonly expiresAt: number;
  readonly wrappedKey: string;
  readonly encryptedProps: string;
};

export type OpenAccess = {
  readonly grantId: string;
  readonly resource: string;
  readonly scope: string;
  readonly props: GoogleProps;
  readonly propsKey: CryptoKey;
  readonly accessHash: string;
};

type IssuedTokens = {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
  readonly scope: string;
  readonly resource: string;
  readonly email: string;
};

async function readJson<T>(kv: Kv, key: string): Promise<T | null> {
  const text = await kv.get(key);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function remainingTtl(env: GatewayEnv, expiresAt: number): number {
  return Math.max(60, Math.ceil((expiresAt - env.now()) / 1000));
}

export async function saveClient(env: GatewayEnv, record: ClientRecord): Promise<void> {
  await env.kv.put(`client:${await sha256Hex(record.clientId)}`, JSON.stringify(record));
}

export async function loadClient(env: GatewayEnv, clientId: string): Promise<ClientRecord | null> {
  const record = await readJson<ClientRecord>(env.kv, `client:${await sha256Hex(clientId)}`);
  if (record === null || !equalText(record.clientId, clientId)) return null;
  if (!Array.isArray(record.redirectUris)) return null;
  return record;
}

export async function saveTxn(env: GatewayEnv, id: string, record: TxnRecord, ttlSeconds: number): Promise<void> {
  await env.kv.put(`txn:${id}`, JSON.stringify(record), ttlSeconds);
}

export async function loadTxn(env: GatewayEnv, id: string): Promise<TxnRecord | null> {
  const record = await readJson<TxnRecord>(env.kv, `txn:${id}`);
  if (record === null || typeof record.clientId !== "string" || typeof record.redirectUri !== "string") return null;
  return record;
}

export async function deleteTxn(env: GatewayEnv, id: string): Promise<void> {
  await env.kv.delete(`txn:${id}`);
}

export async function issueCode(env: GatewayEnv, txn: TxnRecord, props: GoogleProps, ttlSeconds: number): Promise<string> {
  const propsKey = await generatePropsKey();
  const encryptedProps = await encryptJson(propsKey, props);
  const refreshToken = randomId();
  const refreshHash = await sha256Hex(refreshToken);
  const grantId = randomId(16);
  const code = randomId();
  const grant: GrantRecord = {
    id: grantId,
    clientId: txn.clientId,
    resource: txn.resource,
    scope: txn.scope,
    encryptedProps,
    wrappedKey: await wrapPropsKey(refreshToken, propsKey),
    refreshHash,
    expiresAt: env.now() + REFRESH_TTL_SECONDS * 1000,
    accessHash: "",
  };
  await env.kv.put(`grant:${grantId}`, JSON.stringify(grant), REFRESH_TTL_SECONDS);
  await env.kv.put(`refresh:${refreshHash}`, grantId, REFRESH_TTL_SECONDS);
  await recordGrant(env.kv, props.email, grantId);
  const codeRecord: CodeRecord = {
    grantId,
    clientId: txn.clientId,
    redirectUri: txn.redirectUri,
    challenge: txn.challenge,
    resource: txn.resource,
    scope: txn.scope,
    refreshCipher: await sealForToken(code, refreshToken),
  };
  await env.kv.put(`code:${await sha256Hex(code)}`, JSON.stringify(codeRecord), ttlSeconds);
  return code;
}

export async function exchangeAuthorizationCode(
  env: GatewayEnv,
  input: { readonly code: string; readonly verifier: string; readonly clientId: string; readonly redirectUri: string },
): Promise<IssuedTokens | null> {
  const codeKey = `code:${await sha256Hex(input.code)}`;
  const record = await readJson<CodeRecord>(env.kv, codeKey);
  await env.kv.delete(codeKey);
  if (record === null) return null;
  if (!equalText(record.clientId, input.clientId) || record.redirectUri !== input.redirectUri) return null;
  if (!equalText(await sha256Base64url(input.verifier), record.challenge)) return null;
  const refreshToken = await openForToken(input.code, record.refreshCipher);
  if (typeof refreshToken !== "string" || refreshToken.length === 0) return null;
  const grant = await readJson<GrantRecord>(env.kv, `grant:${record.grantId}`);
  if (grant === null || grant.expiresAt <= env.now()) return null;
  return issueAccess(env, grant, refreshToken);
}

async function issueAccess(env: GatewayEnv, grant: GrantRecord, refreshToken: string): Promise<IssuedTokens | null> {
  const propsKey = await unwrapPropsKey(refreshToken, grant.wrappedKey);
  if (propsKey === null) return null;
  const props = await decryptJson(propsKey, grant.encryptedProps);
  if (!isProps(props)) return null;
  const accessToken = randomId();
  const accessHash = await sha256Hex(accessToken);
  const access: AccessRecord = {
    grantId: grant.id,
    clientId: grant.clientId,
    resource: grant.resource,
    scope: grant.scope,
    expiresAt: env.now() + ACCESS_TTL_SECONDS * 1000,
    wrappedKey: await wrapPropsKey(accessToken, propsKey),
    encryptedProps: grant.encryptedProps,
  };
  await env.kv.put(`access:${accessHash}`, JSON.stringify(access), ACCESS_TTL_SECONDS);
  if (grant.accessHash.length > 0) await env.kv.delete(`access:${grant.accessHash}`);
  const next: GrantRecord = { ...grant, accessHash };
  await env.kv.put(`grant:${grant.id}`, JSON.stringify(next), remainingTtl(env, grant.expiresAt));
  return {
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TTL_SECONDS,
    scope: grant.scope,
    resource: grant.resource,
    email: props.email,
  };
}

export async function loadRefresh(
  env: GatewayEnv,
  refreshToken: string,
  clientId: string,
): Promise<{ readonly props: GoogleProps; readonly propsKey: CryptoKey; readonly grantId: string } | "missing" | "expired"> {
  const refreshHash = await sha256Hex(refreshToken);
  const grantId = await env.kv.get(`refresh:${refreshHash}`);
  if (grantId === null) return "missing";
  const grant = await readJson<GrantRecord>(env.kv, `grant:${grantId}`);
  if (grant === null || !equalText(grant.clientId, clientId) || !equalText(grant.refreshHash, refreshHash)) return "missing";
  if (grant.expiresAt <= env.now()) return "expired";
  const propsKey = await unwrapPropsKey(refreshToken, grant.wrappedKey);
  if (propsKey === null) return "missing";
  const props = await decryptJson(propsKey, grant.encryptedProps);
  if (!isProps(props)) return "missing";
  return { props, propsKey, grantId };
}

export async function storeGrantProps(env: GatewayEnv, grantId: string, propsKey: CryptoKey, props: GoogleProps): Promise<void> {
  const grant = await readJson<GrantRecord>(env.kv, `grant:${grantId}`);
  if (grant === null) return;
  const encryptedProps = await encryptJson(propsKey, props);
  await env.kv.put(`grant:${grant.id}`, JSON.stringify({ ...grant, encryptedProps }), remainingTtl(env, grant.expiresAt));
}

export async function refreshTokens(
  env: GatewayEnv,
  refreshToken: string,
  clientId: string,
): Promise<IssuedTokens | "missing" | "expired"> {
  const refreshHash = await sha256Hex(refreshToken);
  const grantId = await env.kv.get(`refresh:${refreshHash}`);
  if (grantId === null) return "missing";
  const grant = await readJson<GrantRecord>(env.kv, `grant:${grantId}`);
  if (grant === null || !equalText(grant.clientId, clientId) || !equalText(grant.refreshHash, refreshHash)) return "missing";
  if (grant.expiresAt <= env.now()) return "expired";
  const propsKey = await unwrapPropsKey(refreshToken, grant.wrappedKey);
  if (propsKey === null) return "missing";
  const nextRefresh = randomId();
  const nextHash = await sha256Hex(nextRefresh);
  const rotated: GrantRecord = {
    ...grant,
    wrappedKey: await wrapPropsKey(nextRefresh, propsKey),
    refreshHash: nextHash,
    expiresAt: env.now() + REFRESH_TTL_SECONDS * 1000,
  };
  await env.kv.delete(`refresh:${refreshHash}`);
  await env.kv.put(`refresh:${nextHash}`, grant.id, REFRESH_TTL_SECONDS);
  await env.kv.put(`grant:${grant.id}`, JSON.stringify(rotated), REFRESH_TTL_SECONDS);
  const issued = await issueAccess(env, rotated, nextRefresh);
  return issued ?? "missing";
}

export async function openAccess(env: GatewayEnv, token: string): Promise<OpenAccess | null> {
  const accessHash = await sha256Hex(token);
  const record = await readJson<AccessRecord>(env.kv, `access:${accessHash}`);
  if (record === null || record.expiresAt <= env.now()) return null;
  const propsKey = await unwrapPropsKey(token, record.wrappedKey);
  if (propsKey === null) return null;
  const parsed = await decryptJson(propsKey, record.encryptedProps);
  if (!isProps(parsed)) return null;
  return { grantId: record.grantId, resource: record.resource, scope: record.scope, props: parsed, propsKey, accessHash };
}

export async function writeProps(env: GatewayEnv, access: OpenAccess, props: GoogleProps): Promise<void> {
  const encryptedProps = await encryptJson(access.propsKey, props);
  const record = await readJson<AccessRecord>(env.kv, `access:${access.accessHash}`);
  if (record === null) return;
  await env.kv.put(
    `access:${access.accessHash}`,
    JSON.stringify({ ...record, encryptedProps }),
    remainingTtl(env, record.expiresAt),
  );
  const grant = await readJson<GrantRecord>(env.kv, `grant:${access.grantId}`);
  if (grant === null) return;
  await env.kv.put(`grant:${grant.id}`, JSON.stringify({ ...grant, encryptedProps }), remainingTtl(env, grant.expiresAt));
}

export async function revokeAccess(env: GatewayEnv, access: OpenAccess): Promise<void> {
  await env.kv.delete(`access:${access.accessHash}`);
  const grant = await readJson<GrantRecord>(env.kv, `grant:${access.grantId}`);
  await env.kv.delete(`grant:${access.grantId}`);
  if (grant !== null) await env.kv.delete(`refresh:${grant.refreshHash}`);
}

export async function revokeRefresh(env: GatewayEnv, refreshToken: string): Promise<void> {
  const refreshHash = await sha256Hex(refreshToken);
  const grantId = await env.kv.get(`refresh:${refreshHash}`);
  await env.kv.delete(`refresh:${refreshHash}`);
  if (grantId === null) return;
  const grant = await readJson<GrantRecord>(env.kv, `grant:${grantId}`);
  await env.kv.delete(`grant:${grantId}`);
  if (grant !== null && grant.accessHash.length > 0) await env.kv.delete(`access:${grant.accessHash}`);
}
