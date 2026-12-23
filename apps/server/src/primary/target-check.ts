import type { DatabaseSync } from "node:sqlite";
import {
  parseReleaseVersion,
  PROTOCOL_VERSION,
  type Device,
  type MoveBlocker,
  type MoveSsh,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { SCHEMA_VERSION } from "../db/schema.js";
import { listDevices, readDevice, readPrimary } from "../devices/devices.js";
import { serverVersion } from "../release/version.js";
import type { SecretStore } from "../secrets/store.js";
import type { CarryTarget, CarryTargets } from "./carry.js";
import { checkMove, type CheckSource } from "./check.js";
import { outsideFolders, walkData } from "./outside.js";
import { appAddress, exposureNotes, type Exposure, type Tailnet } from "./tailnet.js";
import type { TargetFacts } from "./target.js";

const GIB = 1024 ** 3;

interface FullCheckSource extends CheckSource {
  readonly dataDir: string;
  readonly secrets: SecretStore;
  readonly targets: CarryTargets | null;
  readonly port: number;
  readonly tailnet: () => Promise<Tailnet | null>;
}

interface CheckedMove {
  readonly check: Result<"primary.check">;
  readonly apps: string | null;
}

export async function checkWithTarget(
  source: FullCheckSource,
  params: Params<"primary.check">,
): Promise<Result<"primary.check">> {
  return (await checkMoveTarget(source, params)).check;
}

export async function checkMoveTarget(
  source: FullCheckSource,
  params: Params<"primary.check">,
): Promise<CheckedMove> {
  const base = checkMove(source, params);
  const lost = source.secretsLocked
    ? []
    : lostSecretNames(source.db, await source.secrets.ids());
  const device = readDevice(source.db, params.target);
  const walk = await walkData(source.dataDir);
  const folders =
    device === null
      ? []
      : await outsideFolders({
          db: source.db,
          dataDir: source.dataDir,
          links: walk.links,
          primary: readPrimary(source.db),
          to: device.kind === "ssh" ? device.sshAlias : device.name,
        });
  const blocked = (extra: MoveBlocker[]): CheckedMove => ({
    check: {
      ...base,
      blockers: [...base.blockers, ...extra],
      secrets: { carry: false, lost },
      folders,
      ssh: [],
    },
    apps: null,
  });
  if (device === null || base.blockers.some((entry) => entry.on === "target"))
    return blocked([]);
  const carry = source.targets?.(device) ?? null;
  if (carry === null)
    return blocked([
      on(
        `Moving to ${device.name} is not built yet. Add it as an ssh device and move to that.`,
      ),
    ]);
  let facts: TargetFacts;
  try {
    facts = await carry.probe();
  } catch (error) {
    return blocked([
      on(
        error instanceof Error
          ? error.message
          : `${device.name} did not answer.`,
      ),
    ]);
  }
  const needed = 2 * walk.bytes + GIB;
  const carrySecrets = facts.sealing !== "none";
  const exposure: Exposure = {
    source: {
      name: primaryName(source.db),
      port: source.port,
      tailnet: await source.tailnet(),
    },
    target: {
      name: device.name,
      port: params.reach.kind === "ssh" ? params.reach.port : source.port,
      tailnet: facts.tailnet ?? null,
    },
  };
  return {
    check: {
      ...base,
      blockers: [
        ...base.blockers,
        ...factBlockers(device.name, facts, needed, installCommand(serverVersion())),
      ],
      notes: [
        ...base.notes,
        ...lingerNotes(device.name, facts),
        ...exposureNotes(exposure),
      ],
      secrets: { carry: carrySecrets, lost: carrySecrets ? [] : lost },
      folders,
      ssh: await sshFromTarget(source.db, device, carry),
    },
    apps: appAddress(exposure),
  };
}

export function installCommand(version: string): string {
  const channel = parseReleaseVersion(version)?.channel === "beta" ? "beta" : "stable";
  return `curl -fsSL https://maru.chaeyn.com/install.sh | MARU_CHANNEL=${channel} sh -s -- --server --service`;
}

export function lingerNotes(name: string, facts: TargetFacts): string[] {
  return facts.linger === false
    ? [
        `Classify Server on ${name} stops when you sign out of it. The move turns on lingering there; if that is refused, run on ${name}: ${LINGER_FIX}`,
      ]
    : [];
}

const LINGER_FIX = "sudo loginctl enable-linger $USER";

async function sshFromTarget(
  db: DatabaseSync,
  target: Device,
  carry: CarryTarget,
): Promise<MoveSsh[]> {
  const devices = listDevices(db).filter(
    (device): device is Extract<Device, { kind: "ssh" }> =>
      device.kind === "ssh" && !device.revoked && device.id !== target.id,
  );
  return Promise.all(
    devices.map(async (device) => {
      const reason = await carry
        .trySsh(device.sshAlias)
        .catch((error: unknown) =>
          error instanceof Error ? error.message : "ssh did not run",
        );
      return {
        device: device.id,
        name: device.name,
        host: device.sshAlias,
        reached: reason === null,
        reason,
        fix:
          reason === null ? null : sshFix(target.name, device.sshAlias, reason),
      };
    }),
  );
}

export function sshFix(target: string, host: string, reason: string): string {
  if (/could not resolve hostname/i.test(reason))
    return `Add the Host ${host} entry of ~/.ssh/config on this computer to ~/.ssh/config on ${target}.`;
  if (/host key verification failed/i.test(reason))
    return `Run ssh ${host} once on ${target} and accept its host key.`;
  if (/permission denied/i.test(reason))
    return `On ${target}, run ssh-copy-id ${host}, or copy the key this computer uses for ${host} to ${target}.`;
  if (/timed out|refused|no route|unreachable/i.test(reason))
    return `${target} cannot reach ${host} on the network. Check its address and firewall from ${target}.`;
  return `Run ssh ${host} on ${target} to see why it fails.`;
}

export function factBlockers(
  name: string,
  facts: TargetFacts,
  neededBytes: number,
  install = installCommand(serverVersion()),
): MoveBlocker[] {
  const blockers: MoveBlocker[] = [];
  const add = (text: string, fix?: string): void => {
    blockers.push(fix === undefined ? on(text) : { ...on(text), fix });
  };
  const mac = facts.platform === "darwin";
  if (facts.platform !== "linux" && facts.platform !== "darwin")
    add(`${name} runs ${facts.platform}. The main device must run Linux or macOS.`);
  if (major(facts.node) < 24)
    add(
      `${name} has Node ${facts.node}. Classify needs Node 24 or newer.`,
      mac ? "brew install node@24" : "nvm install 24 && nvm alias default 24",
    );
  if (facts.tmux === null || older(facts.tmux, [3, 2]))
    add(
      `${name} needs tmux 3.2 or newer.`,
      mac ? "brew install tmux" : "sudo apt install tmux",
    );
  if (facts.freeBytes < neededBytes)
    add(`${name} has ${gib(facts.freeBytes)} free. The move needs ${gib(neededBytes)}.`);
  if (facts.protocol !== PROTOCOL_VERSION || facts.schema < SCHEMA_VERSION)
    add(
      `Classify on ${name} is another version. Install the same line there, then check again.`,
      install,
    );
  if (facts.holds === "primary")
    add(`${name} already holds a main device with its own data. Classify never overwrites it.`);
  if (facts.holds === "joined")
    add(`${name} runs as a joined device. Moving to a joined device is not built yet.`);
  return blockers;
}

function primaryName(db: DatabaseSync): string {
  const id = readPrimary(db);
  return (id === null ? null : readDevice(db, id)?.name) ?? "the main device";
}

function lostSecretNames(
  db: DatabaseSync,
  ids: readonly string[],
): string[] {
  return ids.map((secret) => {
    const hook = /^hook:(.+)$/.exec(secret)?.[1];
    if (hook !== undefined)
      return `hook ${nameOf(db, "SELECT name AS n FROM hooks WHERE id = ?", hook) ?? hook}`;
    const connection = /^connection\/(.+)$/.exec(secret)?.[1];
    if (connection !== undefined)
      return `connection ${nameOf(db, "SELECT label AS n FROM connections WHERE id = ?", connection) ?? connection}`;
    const account = nameOf(
      db,
      "SELECT label AS n FROM accounts WHERE id = ?",
      secret,
    );
    return account === null ? secret : `account ${account}`;
  });
}

function nameOf(db: DatabaseSync, sql: string, key: string): string | null {
  const value = db.prepare(sql).get(key)?.n;
  return typeof value === "string" ? value : null;
}

function major(version: string): number {
  return Number(/^v?(\d+)/.exec(version)?.[1] ?? 0);
}

function older(version: string, minimum: readonly [number, number]): boolean {
  const [, a = "0", b = "0"] = /^(\d+)\.(\d+)/.exec(version) ?? [];
  return (
    Number(a) < minimum[0] ||
    (Number(a) === minimum[0] && Number(b) < minimum[1])
  );
}

function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`;
}

function on(text: string): MoveBlocker {
  return { on: "target", text };
}
