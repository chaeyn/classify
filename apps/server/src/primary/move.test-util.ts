import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { expect } from "vitest";
import type { Move, MovePhase, Reach } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  startDaemon,
  type RunningDaemon,
  type ServeOptions,
} from "../daemon/serve.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import type { Services } from "../protocol/dispatch.js";
import type { CommandRunner } from "../secrets/command.js";
import { KEY_BYTES } from "../secrets/format.js";
import { CREDENTIAL_NAME } from "../secrets/names.js";
import { countData } from "./bundle.js";
import type { CarryTarget } from "./carry.js";
import { receiveBundle } from "./receive.js";
import {
  prepareArrival,
  probeTarget,
  type UnattendedSealing,
} from "./target.js";
import { noTailnet, type Tailnet } from "./tailnet.js";

export const API_KEY = "test-api-key-0123456789abcdef";
export const SSH_REACH = { kind: "ssh", host: "test-box", port: 8787 } as const;
const running: RunningDaemon[] = [];
const heldPorts: Server[] = [];

function closeHeld(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

export async function holdLoopbackPort(): Promise<{
  readonly port: number;
  readonly release: () => Promise<void>;
}> {
  const server = createServer();
  heldPorts.push(server);
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
  let released = false;
  return {
    port,
    release: async () => {
      if (released) return;
      released = true;
      const at = heldPorts.indexOf(server);
      if (at >= 0) heldPorts.splice(at, 1);
      await closeHeld(server);
    },
  };
}

export async function stopDaemons(): Promise<void> {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const server of heldPorts.splice(0)) await closeHeld(server);
}

export async function stopDaemon(daemon: RunningDaemon): Promise<void> {
  const at = running.indexOf(daemon);
  if (at >= 0) running.splice(at, 1);
  await daemon.close();
}

type SourceOptions = Partial<
  Pick<ServeOptions, "retire" | "dialReach" | "port" | "tailnet">
> & {
  readonly beforeListen?: () => Promise<void>;
};

const NEVER_HANDED_OVER: SourceOptions = {
  dialReach: () => new Promise(() => undefined),
};

export interface Daemon {
  readonly daemon: RunningDaemon;
  readonly services: Services;
}

export interface TargetSide {
  readonly home: string;
  readonly dataDir: string;
  daemon: Daemon | null;
  readonly bundles: Buffer[];
  readonly port: number;
  releasePort?: () => Promise<void>;
}

export interface Bend {
  sealing?: UnattendedSealing;
  token?: (token: string) => string;
  move?: (move: string) => string;
  bundle?: (bytes: Buffer) => Buffer;
  prepare?: () => Promise<never>;
  trySsh?: (host: string) => Promise<string | null>;
  tailnet?: Tailnet | null;
}

export function targetSide(port = 0): TargetSide {
  const { home, dataDir } = tempHome();
  return { home, dataDir, daemon: null, bundles: [], port };
}

export async function sourceWithData(
  target: TargetSide,
  bend: Bend = {},
  options: SourceOptions = NEVER_HANDED_OVER,
): Promise<
  Daemon & {
    readonly dataDirPath: string;
    readonly home: string;
    readonly primary: string;
  }
> {
  const { home, dataDir } = tempHome();
  const source = await serve(dataDir, home, {
    carryTargets: () => localTarget(target, bend),
    ...options,
  });
  const socket = source.daemon.socketPath;
  await callMethod(socket, "bot.create", { id: "bot-1", name: "Test" });
  await callMethod(socket, "routine.create", {
    id: "routine-1",
    bot: "bot-1",
    name: "Morning",
    prompt: "Check the inbox",
    schedule: { kind: "every", minutes: 30 },
    enabled: false,
  });
  await callMethod(socket, "hook.create", {
    id: "hook-1",
    bot: "bot-1",
    name: "Pull requests",
    kind: "github",
    prompt: "Review the pull request",
  });
  const skill = join(dataDir, "skills", "test-skill");
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: test-skill\ndescription: A test skill.\n---\nDo the test.\n",
  );
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  let primary = "";
  try {
    db.prepare(
      "INSERT INTO accounts (id, provider, kind, label, status, model_list_state) VALUES ('acct-key', 'anthropic', 'api-key', 'Test key', 'ok', 'fresh')",
    ).run();
    db.prepare(
      "INSERT INTO devices (id, name, kind, ssh_alias, paired_at) VALUES ('dev-ssh', 'test-box', 'ssh', 'test-box', ?)",
    ).run(new Date().toISOString());
    const row = db
      .prepare("SELECT id FROM devices WHERE kind = 'primary'")
      .get();
    primary = typeof row?.id === "string" ? row.id : "";
  } finally {
    db.close();
  }
  await source.services.secrets.put("acct-key", API_KEY);
  return { ...source, dataDirPath: dataDir, home, primary };
}

function localTarget(target: TargetSide, bend: Bend): CarryTarget {
  const probe = {
    dataDir: target.dataDir,
    platform: "linux" as const,
    run: fakeHost(bend.sealing ?? "systemd"),
  };
  return {
    probe: async () => ({
      ...(await probeTarget(probe)),
      freeBytes: 10 * 1024 ** 3,
      ...(bend.tailnet === undefined ? {} : { tailnet: bend.tailnet }),
    }),
    prepare: () => bend.prepare?.() ?? prepareArrival(probe),
    trySsh: (host) => bend.trySsh?.(host) ?? Promise.resolve(null),
    receive: async ({ move, port, path, token }) => {
      await receiveBundle({
        dataDir: target.dataDir,
        move: bend.move?.(move) ?? move,
        from: `http://127.0.0.1:${String(port)}${path}`,
        token: bend.token?.(token) ?? token,
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          const bytes = Buffer.from(await response.arrayBuffer());
          const served = response.ok ? (bend.bundle?.(bytes) ?? bytes) : bytes;
          target.bundles.push(served);
          return new Response(served, { status: response.status });
        },
        service: {
          stop: async () => {
            const held = target.daemon;
            if (held === null) return;
            target.daemon = null;
            await stopDaemon(held.daemon);
          },
          start: async () => {
            await target.releasePort?.();
            target.daemon = await serve(target.dataDir, target.home, {
              port: target.port,
            });
          },
        },
      });
    },
  };
}

function fakeHost(sealing: UnattendedSealing): CommandRunner {
  return (command) =>
    Promise.resolve({
      status: command === "tmux" || sealing === "systemd" ? 0 : 1,
      stdout: Buffer.from(command === "tmux" ? "tmux 3.4\n" : ""),
      stderr: Buffer.alloc(0),
    });
}

export async function carry(
  source: Daemon,
  id: string,
  withoutSecrets = false,
  reach: Reach = SSH_REACH,
  waitWhile: readonly MovePhase[] = ["locked"],
): Promise<Move> {
  const started = await callMethod(source.daemon.socketPath, "primary.move", {
    id,
    target: "dev-ssh",
    reach,
    ...(withoutSecrets ? { withoutSecrets } : {}),
  });
  expect(started.move).toMatchObject({ id, phase: "locked" });
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const move = source.services.move.current();
    if (move !== null && !waitWhile.includes(move.phase)) return move;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the move did not end");
}

export async function serve(
  dataDir: string,
  home: string,
  options: Partial<
    Pick<ServeOptions, "carryTargets" | "retire" | "dialReach" | "port" | "tailnet">
  > & { readonly beforeListen?: () => Promise<void> } = {},
): Promise<Daemon> {
  const credentials = join(home, "credentials");
  mkdirSync(credentials, { recursive: true });
  const key = join(credentials, CREDENTIAL_NAME);
  if (!existsSync(key))
    writeFileSync(key, randomBytes(KEY_BYTES), { mode: 0o600 });
  let services: Services | undefined;
  const { beforeListen, ...daemonOptions } = options;
  await beforeListen?.();
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    env: { CREDENTIALS_DIRECTORY: credentials },
    stderr: () => undefined,
    tailnet: noTailnet,
    ...daemonOptions,
    ready: (ready) => {
      services = ready;
    },
  });
  running.push(daemon);
  if (services === undefined)
    throw new Error("the daemon did not report ready");
  return { daemon, services };
}

export function countsOf(dataDir: string): ReturnType<typeof countData> {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return countData(db, dataDir);
  } finally {
    db.close();
  }
}
