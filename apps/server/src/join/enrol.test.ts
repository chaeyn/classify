import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { FILE_MODE, permissionBits } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import {
  CLOUDFLARE_ACCESS_FILENAME,
  readCloudflareAccessSync,
  writeCloudflareAccess,
} from "./cloudflare-access.js";
import { HOLDS_CONVERSATIONS, pairJoined, SERVER_RUNNING } from "./enrol.js";
import { readDeviceKey, readJoin, writeJoin } from "./files.js";

const quiet = () => undefined;
const running: RunningDaemon[] = [];
const NOW = "2026-12-07T09:30:15.123Z";

afterEach(async () => {
  for (const daemon of running.splice(0).reverse()) await daemon.close();
  removeTempHomes();
});

async function startPrimary(dataDir: string, home: string): Promise<RunningDaemon> {
  const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", env: {}, stderr: quiet });
  running.push(daemon);
  return daemon;
}

async function stop(daemon: RunningDaemon): Promise<void> {
  running.splice(running.indexOf(daemon), 1);
  await daemon.close();
}

async function joinedCode(primary: RunningDaemon): Promise<string> {
  const issued = await callMethod(primary.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  return issued.code;
}

function joinCli(dataDir: string, home: string, argv: readonly string[]) {
  return run(["join", ...argv], { env: { MARU_HOME: dataDir }, home, now: NOW });
}

async function mainDevice(): Promise<{ readonly daemon: RunningDaemon; readonly url: string }> {
  const { home, dataDir } = tempHome();
  const daemon = await startPrimary(dataDir, home);
  return { daemon, url: `http://127.0.0.1:${String(daemon.port)}` };
}

describe("maru join", () => {
  it("pairs a new data directory, writes join.json, and the joined daemon starts from it", async () => {
    const main = await mainDevice();
    const { home, dataDir } = tempHome();

    const result = await joinCli(dataDir, home, [main.url, "--code", await joinedCode(main.daemon)]);

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const record = await readJoin(dataDir);
    expect(record).toMatchObject({ primary: main.url, lastSeq: null });
    expect(result.stdout).toContain(`joined ${main.url} as device ${record?.device ?? ""}`);
    expect(result.stdout).not.toContain("moved the previous data");
    const { devices } = await callMethod(main.daemon.socketPath, "device.list", {});
    expect(devices.find((device) => device.id === record?.device)).toMatchObject({ kind: "joined", revoked: false });

    const joined = await startDaemon({ dataDir, home, port: 0, join: main.url, retryMs: 20, stderr: quiet });
    running.push(joined);
    expect(joined.dataDir).toBe(dataDir);
  });

  it("moves an empty main-device database aside instead of deleting it", async () => {
    const main = await mainDevice();
    const { home, dataDir } = tempHome();
    await stop(await startPrimary(dataDir, home));

    const result = await joinCli(dataDir, home, [main.url, "--code", await joinedCode(main.daemon)]);

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const aside = join(dataDir, "before-join-20261207T093015.123Z");
    expect(result.stdout).toContain(`moved the previous data to ${aside}`);
    expect(await readdir(aside)).toContain("maru.db");
    expect(existsSync(join(dataDir, "maru.db"))).toBe(false);
    expect(await readJoin(dataDir)).toMatchObject({ primary: main.url });
  });

  it("refuses a data directory that holds a conversation and changes nothing", async () => {
    const main = await mainDevice();
    const { home, dataDir } = tempHome();
    const mac = await startPrimary(dataDir, home);
    await callMethod(mac.socketPath, "bot.create", { id: "bot-a", name: "bot-a" });
    await stop(mac);
    const before = (await readdir(dataDir)).sort();
    const code = await joinedCode(main.daemon);

    const refused = await joinCli(dataDir, home, [main.url, "--code", code]);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toBe(`classify: ${HOLDS_CONVERSATIONS}\n`);
    expect((await readdir(dataDir)).sort()).toEqual(before);
    const fresh = tempHome();
    expect((await joinCli(fresh.dataDir, fresh.home, [main.url, "--code", code])).exitCode).toBe(0);
  });

  it("leaves the data directory alone when the main device refuses the code", async () => {
    const main = await mainDevice();
    const { home, dataDir } = tempHome();
    await stop(await startPrimary(dataDir, home));
    const before = (await readdir(dataDir)).sort();

    const refused = await joinCli(dataDir, home, [main.url, "--code", "ABCDE-23456"]);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toMatch(/refused the pairing code/);
    expect((await readdir(dataDir)).sort()).toEqual(before);
  });

  it("retires the offline registration only after the replacement joins the same primary", async () => {
    const main = await mainDevice();
    const { home, dataDir } = tempHome();
    const machine = "d".repeat(64);
    const start = async () => {
      const daemon = await startDaemon({
        home, dataDir, port: 0, join: main.url, retryMs: 20, stderr: quiet, readMachineId: () => Promise.resolve(machine),
      });
      running.push(daemon);
      return daemon;
    };
    const active = async () => {
      const { devices } = await callMethod(main.daemon.socketPath, "device.list", {});
      return devices.filter((device) => device.kind === "joined" && !device.revoked).map((device) => device.id);
    };
    expect((await joinCli(dataDir, home, [main.url, "--code", await joinedCode(main.daemon)])).exitCode).toBe(0);
    const first = await start();
    const previous = (await readJoin(dataDir))?.device;
    await vi.waitFor(async () => {
      const { machines } = await callMethod(main.daemon.socketPath, "machine.list", {});
      expect(machines.find((item) => item.id === machine)?.daemon?.id).toBe(previous);
    }, { timeout: 5000 });
    await stop(first);

    expect((await joinCli(dataDir, home, [main.url, "--code", await joinedCode(main.daemon)])).exitCode).toBe(0);
    const next = await readJoin(dataDir);
    expect(next?.previousSignature).toBeDefined();
    expect(next?.device).not.toBe(previous);
    expect(await active()).toEqual([previous, next?.device]);
    await start();
    await vi.waitFor(async () => {
      expect(await active()).toEqual([next?.device]);
      expect((await readJoin(dataDir))?.previousSignature).toBeUndefined();
    }, { timeout: 5000 });
  });

  it("joins another main device and keeps the old join aside", async () => {
    const first = await mainDevice();
    const second = await mainDevice();
    const { home, dataDir } = tempHome();
    expect((await joinCli(dataDir, home, [first.url, "--code", await joinedCode(first.daemon)])).exitCode).toBe(0);

    const again = await joinCli(dataDir, home, [second.url, "--code", await joinedCode(second.daemon)]);

    expect(again.exitCode).toBe(0);
    expect(await readJoin(dataDir)).toMatchObject({ primary: second.url });
    expect(await readJoin(join(dataDir, "before-join-20261207T093015.123Z"))).toMatchObject({ primary: first.url });
  });

  it("refuses a second pairing while the joined daemon runs, and the key still matches join.json", async () => {
    const main = await mainDevice();
    const { home, dataDir } = tempHome();
    expect((await joinCli(dataDir, home, [main.url, "--code", await joinedCode(main.daemon)])).exitCode).toBe(0);
    const first = await readJoin(dataDir);
    const joined = await startDaemon({ dataDir, home, port: 0, join: main.url, retryMs: 20, stderr: quiet });
    running.push(joined);

    const again = await joinCli(dataDir, home, [main.url, "--code", await joinedCode(main.daemon)]);
    await stop(joined);

    expect(again.exitCode).toBe(1);
    expect(again.stderr).toBe(`classify: ${SERVER_RUNNING}\n`);
    const record = await readJoin(dataDir);
    expect(record).toMatchObject({ device: first?.device, publicKey: first?.publicKey });
    await expect(readDeviceKey(dataDir, record?.publicKey ?? "")).resolves.toBeDefined();
  });

  it("never writes a join record over one with another device key", async () => {
    const { dataDir } = tempHome();
    const main = await mainDevice();
    const { record } = await pairJoined({ join: main.url, code: await joinedCode(main.daemon), fetch: globalThis.fetch });
    await mkdir(dataDir, { recursive: true });
    await writeJoin(dataDir, record);

    await expect(writeJoin(dataDir, { ...record, publicKey: "AAAA", lastSeq: 7 })).rejects.toThrow(/another device key/);
    expect(await readJoin(dataDir)).toEqual(record);
  });

  it("pairs through the ssh forward and keeps the ssh reach as the primary", async () => {
    const main = await mainDevice();
    const stopped: string[] = [];
    const paired = await pairJoined({
      join: "ssh:test-box",
      code: await joinedCode(main.daemon),
      fetch: globalThis.fetch,
      dial: (reach) => {
        expect(reach).toEqual({ kind: "ssh", host: "test-box", port: 8787 });
        return Promise.resolve({ url: `ws://127.0.0.1:${String(main.daemon.port)}/`, stop: () => stopped.push("forward") });
      },
    });

    expect(paired.record.primary).toBe("ssh:test-box:8787");
    expect(stopped).toEqual(["forward"]);
  });

  it("takes a primary and a code, and nothing else", async () => {
    const { home, dataDir } = tempHome();
    for (const argv of [[], ["http://127.0.0.1:1"], ["--code", "ABCDE-23456"], ["http://127.0.0.1:1", "--code"], ["a", "b", "--code", "c"], ["a", "--port", "1"]]) {
      const result = await joinCli(dataDir, home, argv);
      expect(result.exitCode, argv.join(" ")).toBe(2);
    }
    expect(existsSync(dataDir)).toBe(false);
  });

  it("attaches Cloudflare Access headers on remote https pairing, persists 0600 credentials, and handles 302/403", async () => {
    const calls: { url: string; headers: Record<string, string>; redirect: string | undefined }[] = [];
    const fakeFetch: typeof fetch = (input, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, headers, redirect: init?.redirect });
      return Promise.resolve(
        new Response(JSON.stringify({ device: "dev-cf-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };

    const { home, dataDir } = tempHome();
    const joined = await run(["join", "https://classify.example.com", "--code", "ABCDE-FGHJK"], {
      env: {
        MARU_HOME: dataDir,
        CLASSIFY_CF_ACCESS_CLIENT_ID: "cf-id.access",
        CLASSIFY_CF_ACCESS_CLIENT_SECRET: "cf-secret-value",
      },
      home,
      now: NOW,
      fetch: fakeFetch,
    });
    expect(joined.exitCode).toBe(0);
    expect(calls[0]).toMatchObject({
      url: "https://classify.example.com/pair",
      redirect: "manual",
    });
    expect(calls[0]?.headers["cf-access-client-id"]).toBe("cf-id.access");
    expect(calls[0]?.headers["cf-access-client-secret"]).toBe("cf-secret-value");
    expect(readCloudflareAccessSync(dataDir)).toEqual({
      clientId: "cf-id.access",
      clientSecret: "cf-secret-value",
    });
    expect(permissionBits((await stat(join(dataDir, CLOUDFLARE_ACCESS_FILENAME))).mode)).toBe(FILE_MODE);

    const movedToAnother = await run(["join", "https://other.example.com", "--code", "ABCDE-FGHJK"], {
      env: { MARU_HOME: dataDir },
      home,
      now: NOW,
      fetch: fakeFetch,
    });
    expect(movedToAnother.exitCode).toBe(0);
    expect(calls[1]?.headers["cf-access-client-id"]).toBeUndefined();
    expect(calls[1]?.headers["cf-access-client-secret"]).toBeUndefined();
    expect(readCloudflareAccessSync(dataDir)).toBeUndefined();
    expect(existsSync(join(dataDir, "before-join-20261207T093015.123Z", CLOUDFLARE_ACCESS_FILENAME))).toBe(true);

    const preloaded = tempHome();
    await mkdir(preloaded.dataDir, { recursive: true });
    await writeCloudflareAccess(preloaded.dataDir, { clientId: "disk-id.access", clientSecret: "disk-secret" });
    const joinedFromDisk = await run(["join", "https://classify.example.com", "--code", "ABCDE-FGHJK"], {
      env: { MARU_HOME: preloaded.dataDir },
      home: preloaded.home,
      now: NOW,
      fetch: fakeFetch,
    });
    expect(joinedFromDisk.exitCode).toBe(0);
    expect(calls[2]?.headers["cf-access-client-id"]).toBe("disk-id.access");
    expect(calls[2]?.headers["cf-access-client-secret"]).toBe("disk-secret");
    expect(readCloudflareAccessSync(preloaded.dataDir)).toEqual({
      clientId: "disk-id.access",
      clientSecret: "disk-secret",
    });

    const partial = tempHome();
    const partialResult = await run(["join", "https://classify.example.com", "--code", "ABCDE-FGHJK"], {
      env: { MARU_HOME: partial.dataDir, CLASSIFY_CF_ACCESS_CLIENT_ID: "only-id.access" },
      home: partial.home,
      now: NOW,
      fetch: fakeFetch,
    });
    expect(partialResult.exitCode).toBe(0);
    expect(calls[3]?.headers["cf-access-client-id"]).toBeUndefined();
    expect(calls[3]?.headers["cf-access-client-secret"]).toBeUndefined();
    expect(readCloudflareAccessSync(partial.dataDir)).toBeUndefined();

    const blocked = tempHome();
    const blockedResult = await run(["join", "https://classify.example.com", "--code", "ABCDE-FGHJK"], {
      env: { MARU_HOME: blocked.dataDir },
      home: blocked.home,
      now: NOW,
      fetch: () => Promise.resolve(new Response("<html>Access login</html>", { status: 302 })),
    });
    expect(blockedResult.exitCode).toBe(1);
    expect(blockedResult.stderr).toContain("HTTP 302");
    expect(blockedResult.stderr).toContain("CLASSIFY_CF_ACCESS_CLIENT_ID");
  });
});
