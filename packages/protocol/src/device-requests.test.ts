import { describe, expect, it } from "vitest";
import {
  DEVICE_REQUEST_NAMES,
  DEVICE_REQUESTS,
  isDeviceFrame,
  isPrimaryFrame,
  parseDeviceFrame,
  parsePrimaryFrame,
  type DeviceRequestName,
} from "./device-requests.js";
import { parse, type Schema } from "./schema.js";
import { DEVICE_REQUEST_SAMPLES } from "./test/device-samples.js";

type Case = { readonly name: string; readonly schema: Schema<unknown>; readonly sample: unknown };

const SHAPES = ["params", "part", "result"] as const;

const cases: Case[] = DEVICE_REQUEST_NAMES.flatMap((request) =>
  SHAPES.flatMap((shape) =>
    DEVICE_REQUEST_SAMPLES[request][shape].map((sample, index) => ({
      name: `${request} ${shape} #${String(index)}`,
      schema: DEVICE_REQUESTS[request][shape],
      sample,
    })),
  ),
);

const open = new Map<number, DeviceRequestName>([[7, "device.ping"]]);
const nameOf = (ask: number) => open.get(ask);
const pong = { device: "dev-1", time: "2026-01-02T03:04:05.000Z" };

describe("device request registry", () => {
  it("has samples for every request and every shape", () => {
    expect(Object.keys(DEVICE_REQUEST_SAMPLES).sort()).toEqual([...DEVICE_REQUEST_NAMES].sort());
    for (const request of DEVICE_REQUEST_NAMES) {
      expect(DEVICE_REQUEST_SAMPLES[request].params.length).toBeGreaterThan(0);
      expect(DEVICE_REQUEST_SAMPLES[request].result.length).toBeGreaterThan(0);
    }
  });

  describe.each(cases)("$name", ({ schema, sample }) => {
    it("accepts the valid sample, also after a JSON round trip", () => {
      expect(parse(schema, sample)).toEqual({ ok: true, value: sample });
      expect(parse(schema, JSON.parse(JSON.stringify(sample))).ok).toBe(true);
    });

    it("rejects a value that is not an object and an unknown field", () => {
      for (const value of [null, [], "x", 1]) expect(parse(schema, value).ok).toBe(false);
      const result = parse(schema, { ...(sample as object), zzUnknown: 1 });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues).toContainEqual({ path: "zzUnknown", message: "unknown field" });
    });
  });
});

describe("device request schemas", () => {
  it("carries a 4000-character Worker progress report in worker.events", () => {
    const result = {
      events: [
        {
          id: 1,
          worker: "wrk-1",
          tmux: "maru-w-wrk-1:20260102-0304-train",
          time: "2026-01-02T03:04:05.000Z",
          run: "running",
          turnEnded: false,
          progress: "x".repeat(4000),
        },
      ],
    };
    expect(parse(DEVICE_REQUESTS["worker.events"].result, result).ok).toBe(true);
    expect(parse(DEVICE_REQUESTS["worker.events"].result, { events: [{ ...result.events[0], progress: "x".repeat(4001) }] }).ok).toBe(false);
  });

  it("accepts the Aside install status with an optional version", () => {
    const schema = DEVICE_REQUESTS["memory.aside.status"].result;
    expect(parse(schema, { installed: false }).ok).toBe(true);
    expect(parse(schema, { installed: false, version: null }).ok).toBe(true);
    expect(parse(schema, { installed: true, version: "261218" }).ok).toBe(true);
    expect(parse(schema, { installed: true, version: "" }).ok).toBe(false);
  });

  it("caps memory export upload chunks and manifest files", () => {
    const put = {
      targetId: "ext_0123456789abcdef",
      root: "~/Aside/Export",
      path: "global/default.md",
      offset: 0,
      data: "a".repeat(349_528),
      end: "more",
    };
    expect(parse(DEVICE_REQUESTS["memory.export.put"].params, put).ok).toBe(true);
    expect(parse(DEVICE_REQUESTS["memory.export.put"].params, { ...put, data: "a".repeat(349_529) }).ok).toBe(false);
    expect(parse(DEVICE_REQUESTS["memory.export.put"].params, { ...put, data: "not base64!" }).ok).toBe(false);
    expect(parse(DEVICE_REQUESTS["memory.export.put"].params, { ...put, offset: 10 * 1024 * 1024 + 1 }).ok).toBe(false);
    const finish = {
      targetId: "ext_0123456789abcdef",
      root: "~/Aside/Export",
      exportedAt: "2026-01-02T03:04:05.000Z",
      recordCount: 1,
      manifestHash: "a".repeat(64),
      files: [{ path: "global/default.md", sha256: "b".repeat(64), size: 128 }],
    };
    expect(parse(DEVICE_REQUESTS["memory.export.finish"].params, finish).ok).toBe(true);
    expect(
      parse(DEVICE_REQUESTS["memory.export.finish"].params, {
        ...finish,
        files: Array.from({ length: 5_001 }, () => finish.files[0]),
      }).ok,
    ).toBe(false);
    expect(parse(DEVICE_REQUESTS["memory.export.finish"].params, { ...finish, manifestHash: "short" }).ok).toBe(false);
  });
});

describe("frames from the primary", () => {
  it("parses an ask and a cancel", () => {
    const ask = { ask: 7, name: "device.ping", params: { count: 2 } };
    expect(parsePrimaryFrame(ask)).toEqual({ ok: true, value: { kind: "ask", frame: ask } });
    expect(parsePrimaryFrame({ cancel: 7 })).toEqual({ ok: true, value: { kind: "cancel", frame: { cancel: 7 } } });
  });

  it("answers a broken envelope with bad_frame and keeps the id when it can", () => {
    expect(parsePrimaryFrame({ ask: 7, name: "device.ping" })).toMatchObject({ ok: false, code: "bad_frame", id: 7 });
    expect(parsePrimaryFrame({ ask: -1, name: "device.ping", params: {} })).toMatchObject({ code: "bad_frame", id: null });
    expect(parsePrimaryFrame({ ask: 7, name: "device.ping", params: {}, extra: 1 })).toMatchObject({ code: "bad_frame", id: 7 });
    expect(parsePrimaryFrame({ cancel: "7" })).toMatchObject({ ok: false, code: "bad_frame", id: null });
  });

  it("answers an unknown request with unknown_method and bad params with invalid_params", () => {
    expect(parsePrimaryFrame({ ask: 1, name: "bot.list", params: {} })).toMatchObject({ code: "unknown_method", id: 1 });
    expect(parsePrimaryFrame({ ask: 1, name: "toString", params: {} })).toMatchObject({ code: "unknown_method", id: 1 });
    const result = parsePrimaryFrame({ ask: 2, name: "device.ping", params: { count: 99 } });
    expect(result).toMatchObject({ ok: false, code: "invalid_params", id: 2 });
    if (!result.ok) expect(result.issues[0]?.path).toBe("params.count");
  });
});

describe("frames from a device", () => {
  it("checks a part and a result against the request of the open ask", () => {
    const part = { part: 7, data: { index: 0 } };
    expect(parseDeviceFrame(part, nameOf, "closed")).toEqual({ ok: true, value: { kind: "part", name: "device.ping", frame: part } });
    const answer = { answer: 7, ok: true, result: pong };
    expect(parseDeviceFrame(answer, nameOf, "closed")).toEqual({ ok: true, value: { kind: "answer", name: "device.ping", frame: answer } });
    expect(parseDeviceFrame({ part: 7, data: { index: -1 } }, nameOf, "closed")).toMatchObject({ ok: false, id: 7 });
    expect(parseDeviceFrame({ answer: 7, ok: true, result: { device: "dev-1" } }, nameOf, "closed")).toMatchObject({ ok: false, id: 7 });
  });

  it("reads a part and a result from a newer device when open", () => {
    const answer = { answer: 7, ok: true, result: { ...pong, later: 1 }, took: 3 };
    expect(parseDeviceFrame(answer, nameOf, "open")).toMatchObject({ ok: true, value: { kind: "answer", name: "device.ping" } });
    expect(parseDeviceFrame(answer, nameOf, "closed")).toMatchObject({ ok: false, id: 7 });
    const part = { part: 7, data: { index: 0, later: 1 } };
    expect(parseDeviceFrame(part, nameOf, "open")).toMatchObject({ ok: true, value: { kind: "part" } });
    expect(parseDeviceFrame(part, nameOf, "closed")).toMatchObject({ ok: false, id: 7 });
  });

  it("parses an error answer", () => {
    const frame = { answer: 7, ok: false, error: { code: "unavailable", message: "busy" } };
    expect(parseDeviceFrame(frame, nameOf, "closed")).toEqual({ ok: true, value: { kind: "answer", name: "device.ping", frame } });
  });

  it("rejects a frame with no open ask, an unknown error code, or both result and error", () => {
    expect(parseDeviceFrame({ answer: 99, ok: true, result: pong }, nameOf, "closed")).toMatchObject({ ok: false, id: null });
    expect(parseDeviceFrame({ part: 99, data: { index: 0 } }, nameOf, "closed")).toMatchObject({ ok: false, id: null });
    expect(parseDeviceFrame({ answer: 7, ok: false, error: { code: "teapot", message: "" } }, nameOf, "closed")).toMatchObject({ ok: false, id: 7 });
    expect(
      parseDeviceFrame({ answer: 7, ok: false, result: pong, error: { code: "internal", message: "" } }, nameOf, "closed"),
    ).toMatchObject({ ok: false, id: 7 });
    expect(parseDeviceFrame({ answer: 7, ok: true }, nameOf, "closed")).toMatchObject({ ok: false, id: 7 });
  });
});

describe("telling the two directions apart", () => {
  it("keys a frame by its first field name", () => {
    expect(isPrimaryFrame({ ask: 1, name: "device.ping", params: {} })).toBe(true);
    expect(isPrimaryFrame({ cancel: 1 })).toBe(true);
    expect(isPrimaryFrame({ id: 1, ok: true, result: {} })).toBe(false);
    expect(isPrimaryFrame({ event: "reset", seq: 1, data: {} })).toBe(false);
    expect(isDeviceFrame({ part: 1, data: {} })).toBe(true);
    expect(isDeviceFrame({ answer: 1, ok: true, result: {} })).toBe(true);
    expect(isDeviceFrame({ id: 1, method: "bot.list", params: {} })).toBe(false);
    expect(isDeviceFrame("answer")).toBe(false);
  });
});
