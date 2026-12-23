import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { FakeSdk } from "../engines/claude-sdk-fake.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { roomyProbe } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";
import { setWorkerSdk } from "./sdk-workers.js";

export const API_KEY = "sk-ant-api03-WORLDKEY-0123456789abcdef";
const PASSPHRASE = "passphrase-canary-77b3-c1f0";

export type SdkWorld = {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly sdk: FakeSdk;
  readonly home: string;
  readonly dataDir: string;
  readonly work: string;
  readonly logs: string[];
  readonly primary: string;
  readonly box: string;
};

const worlds: SdkWorld[] = [];
const boxes: string[] = [];

export async function bootSdkWorld(): Promise<SdkWorld> {
  const { home, dataDir } = tempHome();
  const box = mkdtempSync(join(tmpdir(), "test-box-"));
  boxes.push(box);
  const work = join(box, "work");
  mkdirSync(work, { recursive: true });
  const logs: string[] = [];
  const held: { services?: Services } = {};
  const fetch = (): Promise<Response> =>
    Promise.resolve(new Response(JSON.stringify({ data: [{ id: "claude-synthetic", display_name: "Claude Synthetic" }] }), { status: 200, headers: { "content-type": "application/json" } }));
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    fetch,
    stderr: (line) => logs.push(line),
    runEnv: { PATH: systemPath(), HOME: home },
    probeCapacity: roomyProbe,
    workerWatchMs: 100,
    ready: (services) => {
      held.services = services;
    },
  });
  if (held.services === undefined) throw new Error("the daemon did not hand over its services");
  const sdk = new FakeSdk();
  setWorkerSdk(sdk);
  const cli = { env: { MARU_HOME: dataDir }, home, platform: "linux" as const };
  const unlocked = await run(["unlock"], { ...cli, stdinText: PASSPHRASE });
  if (unlocked.exitCode !== 0) throw new Error("could not unlock the test daemon");
  await callMethod(daemon.socketPath, "account.add", { kind: "api-key", id: "key-1", label: "Work key", provider: "anthropic", apiKey: API_KEY });
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-1",
    name: "Ada",
    conversation: "conv-1",
    chain: [{ account: "key-1", model: "claude-synthetic" }],
  });
  const { devices } = await callMethod(daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("missing primary");
  const world: SdkWorld = { daemon, services: held.services, sdk, home, dataDir, work, logs, primary: primary.id, box };
  worlds.push(world);
  return world;
}

export async function closeSdkWorlds(): Promise<void> {
  setWorkerSdk(null);
  for (const world of worlds.splice(0)) await world.daemon.close();
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
  removeTempHomes();
}

export async function startSdk(world: SdkWorld, id: string, prompt: string, extra: Record<string, unknown> = {}): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "SDK worker",
    kind: "local-agent",
    prompt,
    bot: "bot-1",
    engine: "claude",
    folder: world.work,
    ...extra,
  } as never);
}

export async function readWorker(world: SdkWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const found = workers.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no worker ${id}`);
  return found;
}
