import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { formatVoice, parseSettingsArgs } from "./settings.js";

describe("classify settings set --name", () => {
  it("sets and clears the person's name", () => {
    expect(parseSettingsArgs(["set", "--name", "Test Person"])).toMatchObject({
      action: "set",
      personName: "Test Person",
    });
    expect(parseSettingsArgs(["set", "--name=Test Person"])).toMatchObject({
      personName: "Test Person",
    });
    expect(parseSettingsArgs(["set", "--no-name"])).toMatchObject({
      personName: null,
    });
  });

  it("refuses an empty, padded, multi-line, or over-long name and a repeated flag", () => {
    for (const bad of ["", " Test", "Test ", "a\nb", "x".repeat(41)]) {
      expect(() => parseSettingsArgs(["set", "--name", bad])).toThrow(
        UsageError,
      );
    }
    expect(() =>
      parseSettingsArgs(["set", "--name", "A", "--no-name"]),
    ).toThrow(UsageError);
    expect(() =>
      parseSettingsArgs(["set", "--name", "A", "--name", "B"]),
    ).toThrow(UsageError);
  });
});

describe("classify settings set --reply-suggest", () => {
  it("sets reply suggestions on and off", () => {
    expect(parseSettingsArgs(["set", "--reply-suggest", "on"])).toMatchObject({ action: "set", replySuggest: true });
    expect(parseSettingsArgs(["set", "--reply-suggest=off"])).toMatchObject({ action: "set", replySuggest: false });
    expect(parseSettingsArgs(["set", "--worktree", "on"])).toMatchObject({ action: "set", worktree: true });
    expect(parseSettingsArgs(["set", "--worktree=off"])).toMatchObject({ action: "set", worktree: false });
    expect(() => parseSettingsArgs(["set", "--worktree", "maybe"])).toThrow(UsageError);
    expect(() => parseSettingsArgs(["set", "--worktree", "on", "--worktree", "off"])).toThrow(UsageError);
  });

  it("refuses a bad value or a repeated flag", () => {
    expect(() => parseSettingsArgs(["set", "--reply-suggest", "maybe"])).toThrow(UsageError);
    expect(() => parseSettingsArgs(["set", "--reply-suggest", "on", "--reply-suggest", "off"])).toThrow(UsageError);
  });
});

describe("classify settings set CLI-only keys", () => {
  it("parses cleanup thresholds and episodic retention", () => {
    expect(
      parseSettingsArgs([
        "set",
        "--cache-max-age-days", "30",
        "--cache-max-mb", "12.5",
        "--logs-max-age-days", "7",
        "--logs-max-mb", "64",
        "--episodic-retention", "90",
      ]),
    ).toMatchObject({
      action: "set",
      cleanup: {
        cacheMaxAgeDays: 30,
        cacheMaxBytes: 13_107_200,
        logsMaxAgeDays: 7,
        logsMaxBytes: 67_108_864,
        episodicRetentionDays: 90,
      },
    });
    expect(parseSettingsArgs(["set", "--episodic-retention", "never"])).toMatchObject({
      cleanup: { episodicRetentionDays: null },
    });
    expect(() => parseSettingsArgs(["set", "--cache-max-age-days", "0"])).toThrow(UsageError);
    expect(() => parseSettingsArgs(["set", "--cache-max-mb", "nope"])).toThrow(UsageError);
  });

  it("parses memory sync opt-in toggles", () => {
    expect(
      parseSettingsArgs(["set", "--memory-aside-sync", "on", "--memory-daily-consolidation", "off"]),
    ).toMatchObject({
      action: "set",
      memorySync: { asideSync: true, dailyConsolidation: false },
    });
    expect(() => parseSettingsArgs(["set", "--memory-aside-sync", "maybe"])).toThrow(UsageError);
    expect(() => parseSettingsArgs(["set", "--memory-daily-consolidation", "on", "--memory-daily-consolidation", "off"])).toThrow(UsageError);
  });

  it("parses task fallbacks, the image model, and per-bot chains", () => {
    expect(
      parseSettingsArgs([
        "set",
        "--task", "fast",
        "--model", "acct-1", "model-a",
        "--chain", "acct-1", "model-b",
        "--chain", "acct-1", "model-c",
      ]),
    ).toMatchObject({
      task: {
        tier: "fast",
        model: { account: "acct-1", model: "model-a" },
        chain: [
          { account: "acct-1", model: "model-b" },
          { account: "acct-1", model: "model-c" },
        ],
      },
    });
    expect(parseSettingsArgs(["set", "--task", "fast", "--no-chain"])).toMatchObject({
      task: { tier: "fast", chain: null },
    });
    expect(parseSettingsArgs(["set", "--image", "acct-1", "image-a"])).toMatchObject({
      image: { account: "acct-1", model: "image-a" },
    });
    expect(parseSettingsArgs(["set", "--no-image"])).toMatchObject({ image: null });
    expect(
      parseSettingsArgs([
        "set",
        "--bot", "bot-1",
        "--chain", "acct-1", "model-a",
        "--bot-effort", "high",
      ]),
    ).toMatchObject({
      bot: {
        id: "bot-1",
        chain: [{ account: "acct-1", model: "model-a" }],
        effort: "high",
      },
    });
    expect(() => parseSettingsArgs(["set", "--chain", "acct-1", "model-a"])).toThrow(UsageError);
    expect(() => parseSettingsArgs(["set", "--task", "fast", "--bot", "bot-1"])).toThrow(UsageError);
  });

  it("parses voice, notes, designer, and reply style reset keys", () => {
    expect(
      parseSettingsArgs([
        "set",
        "--voice-speaker", "minjun",
        "--voice-external", "http://gpu-box:8000",
        "--voice-key",
        "--voice-install",
        "--voice-install-gpu",
      ]),
    ).toMatchObject({
      voice: {
        speaker: "minjun",
        externalUrl: "http://gpu-box:8000",
        keyPrompt: true,
        install: true,
        installGpu: true,
      },
    });
    expect(() => parseSettingsArgs(["set", "--voice-install-gpu", "--voice-install-gpu"])).toThrow(UsageError);
    expect(parseSettingsArgs(["set", "--no-voice-external"])).toMatchObject({
      voice: { externalUrl: null },
    });
    expect(() => parseSettingsArgs(["set", "--voice-speaker", "alloy"])).toThrow(UsageError);
    expect(
      parseSettingsArgs([
        "set",
        "--notes", "/vaults/Notes",
        "--notes-init-git",
        "--notes-bring",
        "--notes-embeddings", "http://embed:8000",
        "--notes-embeddings-model", "text-embedding",
      ]),
    ).toMatchObject({
      vault: {
        path: "/vaults/Notes",
        initGit: true,
        bring: true,
        embeddingsUrl: "http://embed:8000",
        embeddingsModel: "text-embedding",
      },
    });
    expect(() => parseSettingsArgs(["set", "--notes-bring"])).toThrow(UsageError);
    expect(parseSettingsArgs(["set", "--designer-weekly", "on"])).toMatchObject({
      designerWeekly: "on",
    });
    expect(parseSettingsArgs(["set", "--reset-reply-style"])).toMatchObject({
      resetReplyStyle: true,
    });
  });
});

describe("classify settings get voice line", () => {
  it("prints the GPU availability and install state", () => {
    expect(
      formatVoice({
        stt: [],
        ttsVoice: "seoyeon",
        builtin: { phase: "installed" },
        external: null,
        gpu: { available: true, name: "Test GPU", state: { phase: "missing" } },
      }),
    ).toBe("voice: speaker seoyeon external - builtin installed gpu available Test GPU missing\n");
    expect(
      formatVoice({
        stt: [],
        gpu: { available: false, name: null, state: { phase: "unsupported" } },
      }),
    ).toBe("voice: speaker - external - builtin - gpu unavailable unsupported\n");
  });
});
