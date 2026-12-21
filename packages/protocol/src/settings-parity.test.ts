import { describe, expect, it } from "vitest";
import { METHOD_NAMES } from "./methods.js";
import { HANDSHAKE_METHODS, MARU_COMMANDS, missingSettingsCommands, SETTINGS_METHODS } from "./settings-parity.js";

describe("settings parity", () => {
  it("every method except hello has a classify command", () => {
    expect(missingSettingsCommands(SETTINGS_METHODS, MARU_COMMANDS)).toEqual([]);
    expect([...SETTINGS_METHODS, ...HANDSHAKE_METHODS].sort()).toEqual([...METHOD_NAMES].sort());
  });

  it("names a method that has no command", () => {
    expect(
      missingSettingsCommands(
        ["settings.update", "bot.update"],
        [{ command: "classify settings set", method: "settings.update" }],
      ),
    ).toEqual(["bot.update"]);
  });

  it("fails when a command is removed", () => {
    const commands = MARU_COMMANDS.filter((entry) => entry.method !== "settings.update");
    expect(missingSettingsCommands(SETTINGS_METHODS, commands)).toContain("settings.update");
  });

  it("fails when a run or device method has no command", () => {
    const methods = METHOD_NAMES.filter((method) => method.startsWith("run.") || method.startsWith("device."));
    expect(missingSettingsCommands(methods, MARU_COMMANDS)).toEqual([]);
  });

  it("fails when a prefs method has no command", () => {
    const prefs = METHOD_NAMES.filter((method) => method.startsWith("prefs."));
    expect(prefs).toHaveLength(6);
    expect(missingSettingsCommands(prefs, MARU_COMMANDS)).toEqual([]);
    const commands = MARU_COMMANDS.filter((entry) => !entry.method.startsWith("prefs."));
    expect(missingSettingsCommands(SETTINGS_METHODS, commands)).toEqual(prefs);
  });
});
