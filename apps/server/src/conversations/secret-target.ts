import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HTTP_PROVIDERS, WEB_SEARCH_KEY_PROVIDERS, type WebSearchKeyProvider, parse, type Device, id as idSchema, slug as slugSchema } from "@chaeyn/maru-protocol";
import { addAccount, lockedError, readAccount, rethrowSeal } from "../accounts/accounts.js";
import { appendEvent } from "../db/database.js";
import { addConnection, findConnection, readConnector, sealConnectionSecret } from "../connectors/connectors.js";
import { deviceOffline } from "../devices/work-methods.js";
import { listDevices, readDevice } from "../devices/devices.js";
import { secretFilePathProblem, writeSecretFile, writeSecretFileOverSsh } from "../devices/secret-file.js";
import { assertEnvSettingName, putEnvSetting } from "../envsettings/env-settings.js";
import { sshHost } from "../exec/host.js";
import { deviceAsks } from "../join/ask.js";
import { noteAccountAdded } from "../models/refresh.js";
import type { Services } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { apnsIds, APNS_PROVIDER, saveApnsKey } from "../push/key.js";
import { saveSearchKey } from "../websearch/store.js";
import { TYPESAFE_SECRET } from "./typesafe.js";

type HttpProvider = (typeof HTTP_PROVIDERS)[number];

type SecretTarget =
  | { readonly kind: "account"; readonly id: string; readonly provider: HttpProvider | null }
  | { readonly kind: "search"; readonly provider: WebSearchKeyProvider }
  | { readonly kind: "typesafe" }
  | { readonly kind: "apns"; readonly teamId: string; readonly keyId: string }
  | { readonly kind: "connector"; readonly connector: string; readonly label: string; readonly field: string }
  | { readonly kind: "device"; readonly device: string; readonly path: string }
  | { readonly kind: "env"; readonly name: string };

const TARGET_FORMS =
  "a target is account:<id>, account:<provider>/<id>, connector:<connector>/<label>:<field>, device:<device>:<path>, or env:<NAME>";

export function parseSecretTarget(target: string): SecretTarget {
  const split = target.indexOf(":");
  const kind = target.slice(0, split);
  const rest = target.slice(split + 1);
  if (kind === "account") return accountTarget(rest);
  if (kind === "connector") return connectorTarget(rest);
  if (kind === "device") return deviceTarget(rest);
  if (kind === "env") return envTarget(rest);
  throw new MethodError("invalid_params", TARGET_FORMS);
}

function accountTarget(rest: string): SecretTarget {
  const slash = rest.indexOf("/");
  const provider = slash === -1 ? null : rest.slice(0, slash);
  const id = slash === -1 ? rest : rest.slice(slash + 1);
  if (!parse(idSchema, id).ok) throw new MethodError("invalid_params", TARGET_FORMS);
  if (provider === null) return { kind: "account", id, provider: null };
  if (provider === TYPESAFE_SECRET) return { kind: "typesafe" };
  if (provider === APNS_PROVIDER) {
    const ids = apnsIds(id);
    if (ids === null) throw new MethodError("invalid_params", "an APNs key target is account:apns/<TEAM ID>.<KEY ID>, each 10 letters or digits");
    return { kind: "apns", ...ids };
  }
  const search = WEB_SEARCH_KEY_PROVIDERS.find((item) => item === provider);
  if (search !== undefined) return { kind: "search", provider: search };
  if (!isHttpProvider(provider)) {
    throw new MethodError("invalid_params", `unknown provider ${provider}; use one of ${[...HTTP_PROVIDERS, ...WEB_SEARCH_KEY_PROVIDERS, TYPESAFE_SECRET, APNS_PROVIDER].join(", ")}`);
  }
  return { kind: "account", id, provider };
}

function connectorTarget(rest: string): SecretTarget {
  const match = /^([^/]+)\/([^:]+):(.+)$/.exec(rest);
  const [, connector, label, field] = match ?? [];
  if (connector === undefined || label === undefined || field === undefined) {
    throw new MethodError("invalid_params", TARGET_FORMS);
  }
  if (![connector, label, field].every((part) => parse(slugSchema, part).ok)) {
    throw new MethodError("invalid_params", TARGET_FORMS);
  }
  return { kind: "connector", connector, label, field };
}

function deviceTarget(rest: string): SecretTarget {
  const split = rest.indexOf(":");
  const device = split === -1 ? "" : rest.slice(0, split);
  const path = split === -1 ? "" : rest.slice(split + 1);
  if (device.length === 0 || path.length === 0) throw new MethodError("invalid_params", TARGET_FORMS);
  const problem = secretFilePathProblem(path);
  if (problem !== null) throw new MethodError("invalid_params", problem);
  return { kind: "device", device, path };
}

function envTarget(rest: string): SecretTarget {
  assertEnvSettingName(rest);
  return { kind: "env", name: rest };
}

function resolveDevice(db: DatabaseSync, ref: string): Device {
  const direct = readDevice(db, ref);
  const wanted = ref.toLowerCase();
  const named = listDevices(db).filter((device) => !device.revoked && device.name.toLowerCase() === wanted);
  const primary = wanted === "primary" ? listDevices(db).filter((device) => device.kind === "primary" && !device.revoked) : [];
  const found = direct ?? (named.length === 1 ? named[0] : named.length === 0 ? primary[0] : undefined);
  if (named.length > 1 && direct === null) throw new MethodError("invalid_params", `more than one device is named ${ref}; use its id`);
  if (found === undefined) throw new MethodError("invalid_params", `no device ${ref}`);
  if (found.revoked) throw new MethodError("invalid_params", `the device ${found.name} is revoked`);
  if (found.kind === "client") throw new MethodError("invalid_params", `${found.name} only shows Maru; it has no files Maru can write`);
  return found;
}

function isHttpProvider(value: string): value is HttpProvider {
  return (HTTP_PROVIDERS as readonly string[]).includes(value);
}

export function assertSecretTarget(db: DatabaseSync, target: SecretTarget): void {
  if (target.kind === "device") {
    resolveDevice(db, target.device);
    return;
  }
  if (target.kind === "env" || target.kind === "search" || target.kind === "typesafe" || target.kind === "apns") return;
  if (target.kind === "account") {
    const existing = readAccount(db, target.id);
    if (existing !== null) {
      if (existing.kind !== "api-key") throw new MethodError("invalid_params", `the account ${target.id} does not take an API key`);
      return;
    }
    if (target.provider === null) {
      throw new MethodError("invalid_params", `no account ${target.id}; name a provider to add one: account:<provider>/${target.id}`);
    }
    if (target.provider === "openai-compatible") {
      throw new MethodError("invalid_params", "an openai-compatible account needs a base URL; add it in Models");
    }
    return;
  }
  const connector = readConnector(db, target.connector);
  if (connector === null) throw new MethodError("invalid_params", `no connector ${target.connector}`);
  if (connector.auth !== "key") throw new MethodError("invalid_params", `the connector ${target.connector} does not take a key`);
  const field = connector.keyFields.find((item) => item.id === target.field);
  if (field === undefined || !field.secret) {
    throw new MethodError("invalid_params", `the connector ${target.connector} has no secret field ${target.field}`);
  }
  if (findConnection(db, target.connector, target.label) !== null) return;
  const secretFields = connector.keyFields.filter((item) => item.secret);
  if (secretFields.length !== 1) {
    throw new MethodError("invalid_params", `no connection ${target.connector}/${target.label}; add it in Connectors first`);
  }
}

export async function writeSecret(
  services: Pick<Services, "db" | "secrets" | "now" | "fetch" | "mcp" | "hub" | "dataDir" | "runEnv" | "push"> &
    Parameters<typeof noteAccountAdded>[0],
  target: SecretTarget,
  label: string,
  value: string,
  asker: string,
): Promise<void> {
  assertSecretTarget(services.db, target);
  const now = services.now().toISOString();
  if (target.kind === "device") return writeDeviceFile(services, resolveDevice(services.db, target.device), target.path, value);
  if (target.kind === "env") return putEnvSetting(services.db, services.secrets, target.name, asker, value, now);
  if (target.kind === "search") return saveSearchKey(services, target.provider, value);
  if (target.kind === "apns") return saveApnsKey(services, target, value);
  if (target.kind === "typesafe") {
    if (services.secrets.locked()) throw lockedError(services.secrets);
    try {
      await services.secrets.put(TYPESAFE_SECRET, value);
    } catch (error) {
      rethrowSeal(error);
    }
    return;
  }
  if (target.kind === "account") {
    const existing = readAccount(services.db, target.id);
    if (existing === null && target.provider !== null) {
      await addAccount(
        services.db,
        services.secrets,
        { kind: "api-key", id: target.id, label: label.slice(0, 80), provider: target.provider, apiKey: value },
        now,
        services.fetch,
      );
    } else {
      if (services.secrets.locked()) throw lockedError(services.secrets);
      try {
        await services.secrets.put(target.id, value);
      } catch (error) {
        rethrowSeal(error);
      }
      appendEvent(services.db, { type: "account", ref: target.id, createdAt: now });
    }
    noteAccountAdded(services, target.id);
    return;
  }
  const connection = findConnection(services.db, target.connector, target.label);
  if (connection !== null) {
    await sealConnectionSecret(services.db, services.secrets, connection.id, target.field, value, now);
    return;
  }
  await addConnection(
    services.db,
    services.secrets,
    { id: randomUUID(), connector: target.connector, label: target.label, fields: [{ field: target.field, value }] },
    now,
    { fetch: services.fetch, mcp: services.mcp },
  );
}

async function writeDeviceFile(
  services: Pick<Services, "db" | "dataDir" | "runEnv">,
  device: Device,
  path: string,
  value: string,
): Promise<void> {
  if (device.kind === "primary") {
    await writeSecretFile({ path, value }, { env: services.runEnv });
    return;
  }
  if (device.kind === "ssh") {
    await writeSecretFileOverSsh(sshHost(device.sshAlias, services.dataDir, services.runEnv), { path, value });
    return;
  }
  const asks = deviceAsks(services.db);
  if (!asks.online(device.id)) throw deviceOffline(device);
  await asks.ask(device.id, "device.secret", { path, value }).catch((error: unknown) => {
    if (error instanceof MethodError && error.code === "unavailable" && /( is offline| disconnected)$/.test(error.message)) {
      throw deviceOffline(device);
    }
    throw error;
  });
}
