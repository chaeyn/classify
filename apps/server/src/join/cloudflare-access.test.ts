import { mkdtempSync, rmSync } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../daemon/log.js";
import { FILE_MODE, permissionBits } from "../daemon/paths.js";
import {
  CLOUDFLARE_ACCESS_FILENAME,
  cloudflareAccessFromEnv,
  cloudflareAccessHeaderProvider,
  cloudflareAccessHeaders,
  hasCloudflareAccessSecret,
  readCloudflareAccessSync,
  redactCloudflareAccessText,
  resolveCloudflareAccessSync,
  writeCloudflareAccess,
} from "./cloudflare-access.js";

const CF_ID = "synthetic-client-id.access";
const CF_SECRET = "synthetic-client-secret-value";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "classify-cf-access-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("cloudflareAccessFromEnv", () => {
  it("reads CLASSIFY_CF_ACCESS_* and falls back to MARU_CF_ACCESS_*", () => {
    expect(
      cloudflareAccessFromEnv({
        CLASSIFY_CF_ACCESS_CLIENT_ID: ` ${CF_ID} `,
        CLASSIFY_CF_ACCESS_CLIENT_SECRET: ` ${CF_SECRET} `,
      }),
    ).toEqual({ source: "env", access: { clientId: CF_ID, clientSecret: CF_SECRET } });

    expect(
      cloudflareAccessFromEnv({
        MARU_CF_ACCESS_CLIENT_ID: CF_ID,
        MARU_CF_ACCESS_CLIENT_SECRET: CF_SECRET,
      }),
    ).toEqual({ source: "env", access: { clientId: CF_ID, clientSecret: CF_SECRET } });

    expect(
      cloudflareAccessFromEnv({
        CLASSIFY_CF_ACCESS_CLIENT_ID: "classify-id",
        CLASSIFY_CF_ACCESS_CLIENT_SECRET: "classify-secret",
        MARU_CF_ACCESS_CLIENT_ID: "maru-id",
        MARU_CF_ACCESS_CLIENT_SECRET: "maru-secret",
      }),
    ).toEqual({ source: "env", access: { clientId: "classify-id", clientSecret: "classify-secret" } });
  });

  it("ignores partial or malformed env credentials without leaking values", () => {
    const warnings: string[] = [];
    expect(
      cloudflareAccessFromEnv({ CLASSIFY_CF_ACCESS_CLIENT_ID: CF_ID }, (message) => warnings.push(message)),
    ).toEqual({ source: "env", access: undefined });
    expect(
      cloudflareAccessFromEnv({ CLASSIFY_CF_ACCESS_CLIENT_SECRET: CF_SECRET }, (message) => warnings.push(message)),
    ).toEqual({ source: "env", access: undefined });
    expect(
      cloudflareAccessFromEnv(
        { CLASSIFY_CF_ACCESS_CLIENT_ID: `${CF_ID}\r\nX-Injected: 1`, CLASSIFY_CF_ACCESS_CLIENT_SECRET: CF_SECRET },
        (message) => warnings.push(message),
      ),
    ).toEqual({ source: "env", access: undefined });

    expect(warnings).toHaveLength(3);
    for (const line of warnings) {
      expect(line).not.toContain(CF_ID);
      expect(line).not.toContain(CF_SECRET);
    }
  });
});

describe("cloudflare-access.json persistence and resolution", () => {
  it("writes with mode 0600 and reads back cleanly", async () => {
    await writeCloudflareAccess(root, { clientId: CF_ID, clientSecret: CF_SECRET });
    const file = join(root, CLOUDFLARE_ACCESS_FILENAME);
    expect(permissionBits((await stat(file)).mode)).toBe(FILE_MODE);
    expect(readCloudflareAccessSync(root)).toEqual({ clientId: CF_ID, clientSecret: CF_SECRET });
  });

  it("handles missing, malformed, and partial files safely without logging values", async () => {
    const file = join(root, CLOUDFLARE_ACCESS_FILENAME);
    const warnings: string[] = [];
    expect(readCloudflareAccessSync(root, (message) => warnings.push(message))).toBeUndefined();
    expect(warnings).toEqual([]);

    await writeFile(file, "{not-json", { mode: FILE_MODE });
    expect(readCloudflareAccessSync(root, (message) => warnings.push(message))).toBeUndefined();

    await writeFile(file, JSON.stringify({ clientId: CF_ID }), { mode: FILE_MODE });
    expect(readCloudflareAccessSync(root, (message) => warnings.push(message))).toBeUndefined();

    await writeFile(file, JSON.stringify({ clientSecret: CF_SECRET }), { mode: FILE_MODE });
    expect(readCloudflareAccessSync(root, (message) => warnings.push(message))).toBeUndefined();

    expect(warnings).toHaveLength(3);
    for (const line of warnings) {
      expect(line).not.toContain(CF_ID);
      expect(line).not.toContain(CF_SECRET);
    }
  });

  it("prefers environment over file and does not fall back when env is partial", async () => {
    await writeCloudflareAccess(root, { clientId: "file-id", clientSecret: "file-secret" });
    expect(resolveCloudflareAccessSync(root, {})).toEqual({ clientId: "file-id", clientSecret: "file-secret" });
    expect(
      resolveCloudflareAccessSync(root, {
        CLASSIFY_CF_ACCESS_CLIENT_ID: CF_ID,
        CLASSIFY_CF_ACCESS_CLIENT_SECRET: CF_SECRET,
      }),
    ).toEqual({ clientId: CF_ID, clientSecret: CF_SECRET });
    expect(resolveCloudflareAccessSync(root, { CLASSIFY_CF_ACCESS_CLIENT_ID: CF_ID })).toBeUndefined();
  });

  it("reloads updated and cleared credentials dynamically via cloudflareAccessHeaderProvider", async () => {
    const provider = cloudflareAccessHeaderProvider(root, {});
    expect(provider("wss://classify.example.com/")).toBeUndefined();

    await writeCloudflareAccess(root, { clientId: CF_ID, clientSecret: CF_SECRET });
    expect(provider("wss://classify.example.com/")).toEqual({
      "CF-Access-Client-Id": CF_ID,
      "CF-Access-Client-Secret": CF_SECRET,
    });

    await writeCloudflareAccess(root, { clientId: "rotated-id", clientSecret: "rotated-secret" });
    expect(provider("https://classify.example.com/pair")).toEqual({
      "CF-Access-Client-Id": "rotated-id",
      "CF-Access-Client-Secret": "rotated-secret",
    });

    await rm(join(root, CLOUDFLARE_ACCESS_FILENAME), { force: true });
    expect(provider("wss://classify.example.com/")).toBeUndefined();
  });
});

describe("cloudflareAccessHeaders", () => {
  const access = { clientId: CF_ID, clientSecret: CF_SECRET };

  it("attaches headers only to remote https and wss URLs", () => {
    expect(cloudflareAccessHeaders("https://classify.example.com/pair", access)).toEqual({
      "CF-Access-Client-Id": CF_ID,
      "CF-Access-Client-Secret": CF_SECRET,
    });
    expect(cloudflareAccessHeaders("wss://classify.example.com/", access)).toEqual({
      "CF-Access-Client-Id": CF_ID,
      "CF-Access-Client-Secret": CF_SECRET,
    });
    expect(cloudflareAccessHeaders("http://classify.example.com/pair", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("ws://classify.example.com/", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("https://127.0.0.1:8787/pair", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("wss://127.0.0.1:8443/", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("https://localhost:8787/pair", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("wss://localhost/", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("wss://[::1]:8443/", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("not a url", access)).toBeUndefined();
    expect(cloudflareAccessHeaders("wss://classify.example.com/", undefined)).toBeUndefined();
  });
});

describe("Cloudflare Access redaction in logs", () => {
  it("redacts header and env values in text and daemon logs", async () => {
    const raw = `headers {"CF-Access-Client-Id":"${CF_ID}","CF-Access-Client-Secret":"${CF_SECRET}"} CLASSIFY_CF_ACCESS_CLIENT_SECRET=${CF_SECRET}`;
    expect(hasCloudflareAccessSecret(raw)).toBe(true);
    const cleaned = redactCloudflareAccessText(raw);
    expect(cleaned).not.toContain(CF_ID);
    expect(cleaned).not.toContain(CF_SECRET);
    expect(cleaned).toContain("CF-Access-Client-Secret");

    const logFile = join(root, "daemon.log");
    const stderr: string[] = [];
    const logger = await createLogger(logFile, (line) => stderr.push(line));
    logger.write("error", "join-socket", {
      message: `rejected CF-Access-Client-Secret: ${CF_SECRET} CF-Access-Client-Id=${CF_ID}`,
      "CF-Access-Client-Secret": CF_SECRET,
    });
    await logger.close();
    const written = await readFile(logFile, "utf8");
    expect(written).not.toContain(CF_ID);
    expect(written).not.toContain(CF_SECRET);
    expect(stderr.join("")).not.toContain(CF_ID);
    expect(stderr.join("")).not.toContain(CF_SECRET);
  });
});
