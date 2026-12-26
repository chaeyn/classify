import { engineName, type Params, type SignInEngineName, type Result } from "@chaeyn/classify-protocol";
import type { SpawnPty } from "@chaeyn/classify-runner";
import { refreshOwnAgents, type DetectHost } from "../agents/detect.js";
import { newestSeq } from "../db/database.js";
import { readDevice, readPrimary } from "../devices/devices.js";
import { ACP_ENGINES, ACP_ENGINE_NAMES, acpEngineEntry, acpEngineName } from "../engines/acp-engines.js";
import { installEngine } from "../engines/install.js";
import { ENGINES, type WorkerEngine } from "../engines/worker.js";
import { noteAccountSignedIn } from "../models/refresh.js";
import { MethodError } from "../protocol/errors.js";
import type { Hub } from "../protocol/hub.js";
import type { FetchLike } from "../providers/index.js";
import type { SecretStore } from "../secrets/store.js";
import { loadNodePty } from "../terminal/attach.js";
import { usageChanged } from "../usage/list.js";
import {
  cancelSignInAccount,
  lockedError,
  noteEngineSignedIn,
  recordAccountIdentity,
  rethrowSeal,
  resolveAntigravitySignInAccount,
  signInAccount,
  signInAccountCode,
} from "./accounts.js";
import { readAntigravityAccountIdentity } from "./antigravity-auth.js";
import { antigravityAccountArgs } from "./antigravity-homes.js";
import { hasClaudeHome } from "./claude-homes.js";
import { CODEX_DEVICE_CODE, signInCodexWithKey } from "./codex-login.js";
import {
  cancelDeviceCodeLogin,
  finishPasteCodeLogin,
  startDeviceCodeLogin,
  startPasteCodeLogin,
  waitDeviceCodeLogin,
  type DeviceCodeHost,
  type DeviceCodeRecipe,
} from "./device-code-login.js";
import { engineTokenId } from "./engine-token.js";
import { requireEngineCommand, signInProgress, type SignInEvent, type SignInOutcome, type SignInProgress } from "./sign-in.js";

interface SignInServices extends DetectHost {
  readonly secrets: SecretStore;
  readonly hub: Hub;
  readonly fetch: FetchLike;
  readonly loadPty?: () => Promise<SpawnPty>;
}

type SignInEngine = SignInEngineName;

const KEY_ENGINES: readonly string[] = [
  ENGINES.codex.label,
  ...ACP_ENGINE_NAMES.filter((name) => ACP_ENGINES[name].signIn.tokenEnv !== null).map((name) => ACP_ENGINES[name].label),
];

function listText(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function progressFor(services: SignInServices, account: string, engine: SignInEvent["engine"]): SignInProgress {
  return signInProgress(account, engine, (data) => {
    services.hub.pass({ event: "account.signIn", seq: newestSeq(services.db), data });
  });
}

function agentsChanged(services: SignInServices): () => Promise<void> {
  return () => refreshOwnAgents(services).then(() => undefined);
}

function engineSignedIn(services: SignInServices, engine: string): () => Promise<void> {
  return async () => {
    await chatAccountSignedIn(services, engine);
    await refreshOwnAgents(services);
  };
}

async function chatAccountSignedIn(services: SignInServices, engine: string): Promise<void> {
  const id = await noteEngineSignedIn(services.db, engine, services.now().toISOString());
  if (id === null) return;
  services.hub.flush();
  noteAccountSignedIn(services, id);
}

function currentEngine<T extends { readonly engine?: Params<"account.signIn">["engine"] }>(params: T): Omit<T, "engine"> & { readonly engine: Exclude<T["engine"], "cursor"> } {
  return { ...params, engine: (params.engine === undefined ? undefined : engineName(params.engine)) as Exclude<T["engine"], "cursor"> };
}

function isAccountEngine(engine: SignInEngine | undefined): boolean {
  return engine === undefined || engine === "claude";
}

function engineOf(engine: SignInEngine): WorkerEngine {
  const name = engine === "claude" ? null : (acpEngineName(engine) ?? engine);
  if (name === null) throw new MethodError("invalid_params", "Claude Code signs in through its account");
  return ENGINES[name];
}

function pasteCodeRecipe(engine: SignInEngine | undefined): DeviceCodeRecipe | null {
  const signIn = acpEngineEntry(engine)?.signIn;
  if (signIn?.pasteCodeArgs === undefined || engine === undefined) return null;
  return {
    engine: engineOf(engine),
    args: signIn.pasteCodeArgs,
    ...(signIn.pasteCodeFormat === undefined ? {} : { paste: signIn.pasteCodeFormat }),
  };
}

function deviceRecipe(engine: SignInEngine): DeviceCodeRecipe {
  if (engine === "codex") return CODEX_DEVICE_CODE;
  const pasted = pasteCodeRecipe(engine);
  if (pasted !== null) return pasted;
  const entry = acpEngineEntry(engine);
  const args = entry?.signIn.deviceArgs ?? null;
  if (entry !== null && args !== null) return acpDeviceRecipe(engineOf(engine), args);
  throw new MethodError("invalid_params", `${engineOf(engine).label} has no device-code sign-in`);
}

function acpDeviceRecipe(engine: WorkerEngine, args: readonly string[]): DeviceCodeRecipe {
  return { engine, args };
}

async function refuseOnDeviceSignIn(services: SignInServices, id: string, engine: SignInEngine): Promise<void> {
  const command = acpEngineEntry(engine)?.signIn.onDevice;
  if (command === undefined) return;
  const device = readDevice(services.db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  if (readPrimary(services.db) === id) await requireEngineCommand(engineOf(engine), services.runEnv);
  throw new MethodError("unavailable", `${engineOf(engine).label} has no sign-in that Classify Server can run; run ${command} on ${device.name}`);
}

function requirePrimaryDevice(services: SignInServices, id: string, engine: WorkerEngine): void {
  if (readPrimary(services.db) === id) return;
  const device = readDevice(services.db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  throw new MethodError(
    "unavailable",
    `${engine.label} signs in through Classify Server on the main device only; run ${loginCommandText(engine)} on ${device.name}`,
  );
}

function loginCommandText(engine: WorkerEngine): string {
  const args = acpEngineEntry(engine.name)?.signIn.pasteCodeArgs;
  return args === undefined ? `${engine.bin} login` : [engine.bin, ...args].join(" ");
}

function signInHost(
  services: SignInServices,
  id: string,
  engine: SignInEngine,
  signedIn: () => Promise<void> = engineSignedIn(services, engine),
): DeviceCodeHost {
  return {
    runEnv: services.runEnv,
    ...(services.dataDir === undefined ? {} : { dataDir: services.dataDir }),
    loadPty: services.loadPty ?? loadNodePty,
    progress: progressFor(services, id, engine),
    signedIn,
  };
}

function refuseAccount(params: { readonly engine?: SignInEngine | undefined; readonly account?: string | undefined }): void {
  if (params.account !== undefined && params.engine !== "antigravity") {
    throw new MethodError("invalid_params", "account is only for Antigravity sign-in");
  }
}

function signInTarget(services: SignInServices, engine: SignInEngine, account: string | undefined): string | undefined {
  if (engine !== "antigravity") return undefined;
  return resolveAntigravitySignInAccount(services.db, account);
}

function withAccountArgs(recipe: DeviceCodeRecipe, accountId: string | undefined): DeviceCodeRecipe {
  if (accountId === undefined || recipe.engine.name !== "antigravity") return recipe;
  return { ...recipe, args: [...recipe.args, ...antigravityAccountArgs(accountId)] };
}

function antigravityAccountSignedIn(services: SignInServices, accountId: string): () => Promise<void> {
  return async () => {
    const now = services.now();
    const at = now.toISOString();
    const id = await noteEngineSignedIn(services.db, "antigravity", at, accountId);
    if (id === null) {
      await refreshOwnAgents(services).catch(() => undefined);
      return;
    }
    const identity = readAntigravityAccountIdentity(id, services.runEnv, now.getTime());
    if (identity !== null) recordAccountIdentity(services.db, id, identity, at);
    services.hub.flush();
    noteAccountSignedIn(services, id);
    await refreshOwnAgents(services).catch(() => undefined);
  };
}

async function noteOutcome<T extends SignInOutcome | { readonly outcome: "pending" }>(services: SignInServices, outcome: T): Promise<T> {
  if (outcome.outcome !== "ok") return outcome;
  await refreshOwnAgents(services).catch(() => undefined);
  return outcome;
}

export async function signIn(services: SignInServices, raw: Params<"account.signIn">): Promise<Result<"account.signIn">> {
  const params = currentEngine(raw);
  refuseAccount(params);
  if (params.engine === undefined || isAccountEngine(params.engine)) {
    return signInAccount(services.db, params.id, services.runEnv, progressFor(services, params.id, "claude"));
  }
  const target = signInTarget(services, params.engine, params.account);
  await refuseOnDeviceSignIn(services, params.id, params.engine);
  const recipe = withAccountArgs(deviceRecipe(params.engine), target);
  requirePrimaryDevice(services, params.id, recipe.engine);
  const account = target ?? params.id;
  const host = signInHost(services, account, params.engine, target === undefined ? undefined : antigravityAccountSignedIn(services, target));
  if (pasteCodeRecipe(params.engine) !== null) return startPasteCodeLogin(host, recipe, account);
  return startDeviceCodeLogin(host, recipe, account);
}

export async function signInCode(services: SignInServices, raw: Params<"account.signIn.code">): Promise<Result<"account.signIn.code">> {
  const params = currentEngine(raw);
  refuseAccount(params);
  const pasted = pasteCodeRecipe(params.engine);
  if (pasted !== null) {
    const target = params.engine === undefined ? undefined : signInTarget(services, params.engine, params.account);
    const recipe = withAccountArgs(pasted, target);
    requirePrimaryDevice(services, params.id, recipe.engine);
    const account = target ?? params.id;
    const signedIn = target === undefined ? engineSignedIn(services, recipe.engine.name) : antigravityAccountSignedIn(services, target);
    return finishPasteCodeLogin(recipe, account, params.code, signedIn);
  }
  if (params.engine !== undefined && !isAccountEngine(params.engine)) {
    throw new MethodError("invalid_params", `the ${engineOf(params.engine).label} device sign-in takes no code; wait for it with account.signIn.wait`);
  }
  const result = await signInAccountCode(services.db, params.id, params.code, () => services.now().toISOString(), services.runEnv);
  if (result.outcome === "ok") {
    services.hub.flush();
    noteAccountSignedIn(services, params.id);
    if (!hasClaudeHome(params.id)) await refreshOwnAgents(services).catch(() => undefined);
    usageChanged(services);
  }
  return result;
}

export async function signInWait(services: SignInServices, raw: Params<"account.signIn.wait">): Promise<Result<"account.signIn.wait">> {
  const params = currentEngine(raw);
  if (isAccountEngine(params.engine)) {
    throw new MethodError("invalid_params", "a Claude Code sign-in finishes with account.signIn.code");
  }
  const pasted = pasteCodeRecipe(params.engine);
  if (pasted !== null) throw new MethodError("invalid_params", `the ${pasted.engine.label} sign-in finishes with account.signIn.code`);
  const recipe = deviceRecipe(params.engine);
  requirePrimaryDevice(services, params.id, recipe.engine);
  return noteOutcome(services, await waitDeviceCodeLogin(recipe, params.id));
}

export async function signInWithKey(services: SignInServices, raw: Params<"account.signIn.key">): Promise<Result<"account.signIn.key">> {
  const params = currentEngine(raw);
  const tokenEnv = acpEngineEntry(params.engine)?.signIn.tokenEnv ?? null;
  const pasted = pasteCodeRecipe(params.engine);
  if (pasted !== null && tokenEnv === null) {
    throw new MethodError("invalid_params", `${pasted.engine.label} takes no key in Classify Server; start its sign-in with account.signIn and paste the code with account.signIn.code`);
  }
  if (params.engine !== "codex" && tokenEnv === null) {
    throw new MethodError("invalid_params", `only ${listText(KEY_ENGINES)} sign in with a key`);
  }
  const engine = engineOf(params.engine);
  requirePrimaryDevice(services, params.id, engine);
  const progress = progressFor(services, params.id, params.engine);
  if (params.engine === "codex") {
    return noteOutcome(services, await signInCodexWithKey(services.runEnv, params.id, params.apiKey, progress, agentsChanged(services), services.dataDir));
  }
  return sealEngineToken(services, engine, tokenOf(params.engine, params.apiKey), progress);
}

function tokenOf(engine: SignInEngine, value: string): string | Error {
  const entry = acpEngineEntry(engine);
  if (entry?.signIn.tokenFormat !== "json") return value;
  const problem = new MethodError("invalid_params", `the ${entry.label} token is ${entry.signIn.tokenSource ?? "a JSON object"}`);
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return problem;
    return JSON.stringify(parsed);
  } catch {
    return problem;
  }
}

async function sealEngineToken(services: SignInServices, engine: WorkerEngine, token: string | Error, progress: SignInProgress): Promise<SignInOutcome> {
  progress.emit("preparing");
  try {
    if (token instanceof Error) throw token;
    await storeEngineToken(services.secrets, engine.name, token);
  } catch (error) {
    progress.emit("failed", { reason: error instanceof Error ? error.message : `${engine.label} could not keep the token` });
    throw error;
  }
  await chatAccountSignedIn(services, engine.name);
  progress.emit("done");
  return { outcome: "ok" };
}

async function storeEngineToken(secrets: SecretStore, engine: string, token: string): Promise<void> {
  if (secrets.locked()) throw lockedError(secrets);
  try {
    await secrets.put(engineTokenId(engine), token);
  } catch (error) {
    rethrowSeal(error);
  }
}

export function signInCancel(services: SignInServices, raw: Params<"account.signIn.cancel">): Record<string, never> {
  const params = currentEngine(raw);
  refuseAccount(params);
  if (params.engine === undefined || isAccountEngine(params.engine)) return cancelSignInAccount(services.db, params.id);
  const target = signInTarget(services, params.engine, params.account);
  const recipe = withAccountArgs(deviceRecipe(params.engine), target);
  requirePrimaryDevice(services, params.id, recipe.engine);
  cancelDeviceCodeLogin(recipe, target ?? params.id);
  return {};
}

export async function installAgent(services: SignInServices, params: Params<"agent.install">): Promise<Result<"agent.install">> {
  const outcome = await installEngine(engineName(params.name), services.runEnv);
  if (outcome.outcome === "ok") await refreshOwnAgents(services);
  return outcome;
}
