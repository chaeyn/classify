import { describe, expect, it } from "vitest";
import { activeFolderWorker, PLACEMENT_REASONS, placeWorker, workspacePinFor, type PlaceDevice, type PlaceInput } from "./place.js";

const primary: PlaceDevice = { id: "primary", primary: true, problem: null, freeMemory: null };
const big: PlaceDevice = { id: "big", primary: false, problem: null, freeMemory: 64 };
const small: PlaceDevice = { id: "small", primary: false, problem: null, freeMemory: 8 };
const gone: PlaceDevice = { id: "gone", primary: false, problem: "the device gone is revoked", freeMemory: 128 };

const base: PlaceInput = {
  devices: [primary, big, small, gone],
  folder: "/work/app",
  jobDevice: null,
  workspacePins: [],
  botPin: null,
  botChoice: null,
  defaultDevice: null,
};

describe("placeWorker", () => {
  it.each([
    {
      name: "a pin for this job wins over every standing pin",
      input: { jobDevice: "small", workspacePins: [{ folder: "/work/app", device: "big" }], botPin: "primary", botChoice: "big" },
      expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.job },
    },
    {
      name: "a workspace pin wins over the bot pin",
      input: { workspacePins: [{ folder: "/work/app", device: "small" }], botPin: "big", botChoice: "primary" },
      expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.workspace },
    },
    {
      name: "a workspace pin covers a folder inside it",
      input: { folder: "/work/app/src", workspacePins: [{ folder: "/work/app/", device: "small" }] },
      expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.workspace },
    },
    {
      name: "a workspace pin for another folder does not apply",
      input: { folder: "/work/application", workspacePins: [{ folder: "/work/app", device: "small" }], botPin: "primary" },
      expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.bot },
    },
    {
      name: "the bot pin wins over the bot's choice",
      input: { botPin: "small", botChoice: "big" },
      expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.bot },
    },
    {
      name: "the bot's choice is used when no pin names a device",
      input: { botChoice: "small" },
      expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.choice },
    },
    {
      name: "a job pin that cannot run the job never moves",
      input: { jobDevice: "gone", botPin: "big", botChoice: "small" },
      expected: {
        placed: false,
        device: "gone",
        reason: "pinned for this job, but the device gone is revoked",
        choices: ["the device gone is revoked", "choose another device"],
      },
    },
    {
      name: "a workspace pin that cannot run the job never moves",
      input: { workspacePins: [{ folder: "/work", device: "gone" }], botPin: "big" },
      expected: {
        placed: false,
        device: "gone",
        reason: "pinned to the workspace, but the device gone is revoked",
        choices: ["the device gone is revoked", "choose another device"],
      },
    },
    {
      name: "a bot pin that cannot run the job never moves",
      input: { botPin: "gone", botChoice: "big" },
      expected: {
        placed: false,
        device: "gone",
        reason: "pinned to the bot, but the device gone is revoked",
        choices: ["the device gone is revoked", "choose another device"],
      },
    },
    {
      name: "a pin to an unknown device never moves",
      input: { jobDevice: "nowhere" },
      expected: {
        placed: false,
        device: null,
        reason: "pinned for this job, but the device nowhere is not registered",
        choices: ["the device gone is revoked", "choose another device"],
      },
    },
    {
      name: "a bot's choice that cannot run the job falls to the automatic choice",
      input: { botChoice: "gone" },
      expected: { placed: true, device: "big", reason: PLACEMENT_REASONS.memory },
    },
    {
      name: "nothing named runs on the device with the most free memory",
      input: {},
      expected: { placed: true, device: "big", reason: PLACEMENT_REASONS.memory },
    },
    {
      name: "with no known free memory the default device is used",
      input: { devices: [primary, { ...small, freeMemory: null }], defaultDevice: "small" },
      expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.default },
    },
    {
      name: "with no known free memory and no default the primary is used",
      input: { devices: [{ ...small, freeMemory: null }, primary] },
      expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.primary },
    },
    {
      name: "a default device that cannot run the job falls to the primary",
      input: { devices: [primary, { ...gone, freeMemory: null }], defaultDevice: "gone" },
      expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.primary },
    },
    {
      name: "equal free memory prefers the primary",
      input: { devices: [small, { ...primary, freeMemory: 8 }] },
      expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.memory },
    },
    {
      name: "no device left places nothing",
      input: { devices: [gone] },
      expected: { placed: false, device: null, reason: "no device can run this job", choices: ["the device gone is revoked"] },
    },
  ] as const)("$name", ({ input, expected }) => {
    expect(placeWorker({ ...base, ...input })).toEqual(expected);
  });

  it("follows the whole decision order", () => {
    const rows = [
      {
        name: "job pin wins over workspace pin",
        input: { jobDevice: "small", workspacePins: [{ folder: "/work/app", device: "big" }] },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.job },
      },
      {
        name: "workspace pin wins over bot pin",
        input: { workspacePins: [{ folder: "/work/app", device: "small" }], botPin: "big" },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.workspace },
      },
      {
        name: "bot pin wins over the bot's choice",
        input: { botPin: "small", botChoice: "big" },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.bot },
      },
      {
        name: "the bot's choice is used when it passes the filter",
        input: { botChoice: "small" },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.choice },
      },
      {
        name: "the bot's choice is skipped when it fails the filter",
        input: { botChoice: "gone" },
        expected: { placed: true, device: "big", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "a pinned offline device is not replaced",
        input: { jobDevice: "laptop", devices: [{ id: "laptop", name: "Laptop", primary: false, problem: null, freeMemory: 64, online: false }, primary] },
        expected: {
          placed: false,
          device: "laptop",
          reason: "pinned for this job, but the device Laptop is offline",
          choices: ["the device Laptop is offline", "choose another device"],
        },
      },
      {
        name: "an offline device is dropped",
        input: { devices: [{ ...big, online: false }, small] },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "a device with an engine problem is dropped",
        input: { devices: [{ ...big, engineProblem: "the agent codex is not connected on the device big" }, small] },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "a device below the memory floor is dropped and unknown memory is kept",
        input: { devices: [{ ...big, freeMemory: 4 }, { ...primary, freeMemory: null }], memoryFloor: 8 },
        expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.primary },
      },
      {
        name: "the primary below the memory floor waits when no other device can run the job",
        input: { devices: [{ ...big, freeMemory: 4 }, { ...primary, freeMemory: 2 }], memoryFloor: 8 },
        expected: {
          placed: false,
          device: null,
          reason: "no device can run this job",
          choices: ["the device big has too little free memory", "the device primary has too little free memory"],
        },
      },
      {
        name: "a device at its Worker limit is skipped",
        input: { devices: [{ ...big, activeWorkers: 3, workerLimit: 3 }, { ...small, activeWorkers: 1, workerLimit: 3 }] },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "the primary at its Worker limit waits when it is the only device",
        input: { devices: [{ ...primary, activeWorkers: 2, workerLimit: 2 }] },
        expected: {
          placed: false,
          device: null,
          reason: "no device can run this job",
          choices: ["the device primary is already running 2 Workers"],
        },
      },
      {
        name: "a pin to a device at its Worker limit still wins",
        input: { jobDevice: "big", devices: [{ ...big, activeWorkers: 3, workerLimit: 3 }, small] },
        expected: { placed: true, device: "big", reason: PLACEMENT_REASONS.job },
      },
      {
        name: "the workspace beats more free memory",
        input: { devices: [{ ...small, workspace: true }, big] },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.workspaceHere },
      },
      {
        name: "the most free memory wins",
        input: { devices: [small, big] },
        expected: { placed: true, device: "big", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "equal memory is decided by the lower load per core",
        input: { devices: [{ ...small, freeMemory: 8, loadPerCore: 2 }, { ...big, freeMemory: 8, loadPerCore: 1 }] },
        expected: { placed: true, device: "big", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "a full tie goes to the primary",
        input: { devices: [{ ...small, freeMemory: 8, loadPerCore: 1 }, { ...primary, freeMemory: 8, loadPerCore: 1 }] },
        expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.memory },
      },
      {
        name: "nothing known goes to the default device",
        input: { devices: [{ ...small, freeMemory: null }, primary], defaultDevice: "small" },
        expected: { placed: true, device: "small", reason: PLACEMENT_REASONS.default },
      },
      {
        name: "nothing known and no default goes to the primary",
        input: { devices: [{ ...small, freeMemory: null }, primary] },
        expected: { placed: true, device: "primary", reason: PLACEMENT_REASONS.primary },
      },
      {
        name: "no device left gives the reason and the choices",
        input: { devices: [gone, { ...big, online: false }] },
        expected: {
          placed: false,
          device: null,
          reason: "no device can run this job",
          choices: ["the device gone is revoked", "the device big is offline"],
        },
      },
    ];
    for (const row of rows) {
      expect(placeWorker({ ...base, ...row.input }), row.name).toEqual(row.expected);
    }
  });

  it("picks the deepest workspace pin that covers the folder", () => {    const pins = [
      { folder: "/work", device: "big" },
      { folder: "/work/app", device: "small" },
    ];
    expect(workspacePinFor(pins, "/work/app/src")).toBe("small");
    expect(workspacePinFor(pins, "/work/other")).toBe("big");
    expect(workspacePinFor(pins, "/home")).toBeNull();
  });

  it("finds a Worker already using the folder on the same device", () => {
    const workers = [
      { id: "wrk-a", device: "primary", folder: "/work/app" },
      { id: "wrk-b", device: "big", folder: "/work/app/" },
    ];
    expect(activeFolderWorker(workers, "primary", "/work/app/")).toEqual(workers[0]);
    expect(activeFolderWorker(workers, "primary", "/work/other")).toBeNull();
    expect(activeFolderWorker(workers, "small", "/work/app")).toBeNull();
    expect(activeFolderWorker(workers, "big", "/work/app")).toEqual(workers[1]);
  });
});
