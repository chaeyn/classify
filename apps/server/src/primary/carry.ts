import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Device, Move } from "@chaeyn/classify-protocol";
import { DaemonError } from "../daemon/errors.js";
import { FILE_MODE } from "../daemon/paths.js";
import { readPrimary } from "../devices/devices.js";
import { newDeviceKey } from "../join/files.js";
import type { SecretStore } from "../secrets/store.js";
import { countData, writeBundle } from "./bundle.js";
import { joinedKeyFile } from "./record.js";
import { sealEntries } from "./seal.js";
import type { Prepared, TargetFacts } from "./target.js";

export interface CarryTarget {
  readonly probe: () => Promise<TargetFacts>;
  readonly prepare: (move: string) => Promise<Prepared>;
  readonly trySsh: (host: string) => Promise<string | null>;
  readonly receive: (request: {
    readonly move: string;
    readonly port: number;
    readonly path: string;
    readonly token: string;
  }) => Promise<void>;
}

export type CarryTargets = (device: Device) => CarryTarget | null;

function bundlePath(move: string): string {
  return `/move/${move}/bundle`;
}

export class BundleOffer {
  #offer: {
    readonly move: string;
    readonly file: string;
    readonly hash: Buffer;
  } | null = null;

  offer(move: string, file: string): string {
    const token = randomBytes(32).toString("base64url");
    this.#offer = { move, file, hash: digest(token) };
    return token;
  }

  take(move: string, token: string): string | null {
    const offer = this.#offer;
    if (offer?.move !== move || !timingSafeEqual(offer.hash, digest(token)))
      return null;
    this.#offer = null;
    return offer.file;
  }

  has(move: string): boolean {
    return this.#offer?.move === move;
  }

  withdraw(): void {
    this.#offer = null;
  }
}

interface CarrySource {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly secrets: SecretStore;
  readonly port: () => number;
  readonly bundle: BundleOffer;
}

export async function carryMove(
  source: CarrySource,
  move: Move,
  target: CarryTarget,
  withoutSecrets: boolean,
): Promise<void> {
  const prepared = await target.prepare(move.id);
  if (prepared.holds === "primary")
    throw new DaemonError(
      "refused",
      `${move.target.name} already holds a main device with its own data`,
    );
  const sealed =
    prepared.sealing === "none"
      ? null
      : sealEntries(
          await readEntries(source.secrets),
          prepared.publicKey,
          move.id,
        );
  if (
    sealed === null &&
    !withoutSecrets &&
    (await source.secrets.ids()).length > 0
  )
    throw new DaemonError(
      "refused",
      `${move.target.name} cannot seal secrets unattended, and the move was not started without them`,
    );
  const primary = readPrimary(source.db);
  if (primary === null) throw new DaemonError("internal", "no main device");
  const file = `${resolve(source.dataDir)}.move.bundle`;
  await writeBundle({
    dataDir: source.dataDir,
    file,
    manifest: {
      version: 1,
      move,
      counts: countData(source.db, source.dataDir),
      source: { device: primary, publicKey: await joinedKey(source.dataDir) },
      sealKey: sealed?.publicKey ?? null,
    },
    sealed: sealed?.blob ?? null,
  });
  try {
    const token = source.bundle.offer(move.id, file);
    await target.receive({
      move: move.id,
      port: source.port(),
      path: bundlePath(move.id),
      token,
    });
  } finally {
    source.bundle.withdraw();
    await rm(file, { force: true });
  }
}

async function readEntries(secrets: SecretStore): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  for (const id of await secrets.ids()) {
    const value = await secrets.get(id);
    if (value !== null) entries.set(id, value);
  }
  return entries;
}

async function joinedKey(dataDir: string): Promise<string> {
  const key = newDeviceKey();
  await writeFile(
    joinedKeyFile(dataDir),
    key.privateKey.export({ format: "pem", type: "pkcs8" }),
    { mode: FILE_MODE },
  );
  return key.publicKey;
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}
