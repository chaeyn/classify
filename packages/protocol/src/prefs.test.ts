import { describe, expect, it } from "vitest";
import { FeatureMissingError, supports } from "./features.js";
import { parseEventData } from "./frames.js";
import {
  MAX_APPEARANCE_OVERRIDES,
  botAppearance,
  botTeams,
  clientPrefs,
  pinnedBots,
} from "./model.js";
import { array, object, parse } from "./schema.js";
import { samplePrefs } from "./test/samples.js";

describe("hidden bots compatibility", () => {
  it("lets an old app ignore the hidden field in prefs.get", () => {
    const oldPrefs = object(
      {
        pins: pinnedBots,
        groups: botTeams,
        appearance: array(botAppearance, { max: MAX_APPEARANCE_OVERRIDES }),
      },
      { teams: botTeams },
    );
    const parsed = parse(oldPrefs, samplePrefs, "open");
    expect(parsed.ok).toBe(true);
    expect(parsed.ok ? parsed.value.pins : null).toEqual(samplePrefs.pins);
  });

  it("lets a new app read prefs.get from an old server that lacks hidden", () => {
    const parsed = parse(
      clientPrefs,
      { pins: ["bot-test"], groups: [], appearance: [] },
      "open",
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.ok ? parsed.value.hidden : ["unexpected"]).toBeUndefined();
    expect(supports(["prefs.get", "prefs.pins.set"], "prefs.hidden.set")).toBe(false);
    const missing = new FeatureMissingError({ side: "server", feature: "prefs.hidden.set" });
    expect(missing.message).toBe("This needs a newer Classify Server. Update Classify Server.");
  });

  it("parses the hidden prefs event", () => {
    expect(parseEventData("prefs", { change: "hidden", hidden: ["bot-other"] }, "closed")).toEqual({
      ok: true,
      value: { change: "hidden", hidden: ["bot-other"] },
    });
  });
});
