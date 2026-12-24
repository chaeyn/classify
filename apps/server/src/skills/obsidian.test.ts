import { describe, expect, it } from "vitest";
import { OBSIDIAN_NOT_RUNNING_NOTE, skillShown, skillUseNote, type ObsidianProbe } from "./obsidian.js";

function probe(platform: NodeJS.Platform, running: boolean, env: NodeJS.ProcessEnv = {}): ObsidianProbe {
  return { platform, env, running: () => Promise.resolve(running) };
}

describe("obsidian-cli skill", () => {
  it("lists on a Mac whether or not the Obsidian app is running", () => {
    expect(skillShown("obsidian-cli", probe("darwin", true))).toBe(true);
    expect(skillShown("obsidian-cli", probe("darwin", false))).toBe(true);
    expect(skillShown("obsidian-cli", probe("linux", true))).toBe(false);
    expect(skillShown("obsidian-markdown", probe("linux", false))).toBe(true);
  });

  it("never asks whether Obsidian runs while listing", () => {
    let asked = 0;
    const counting: ObsidianProbe = {
      ...probe("darwin", true),
      running: () => {
        asked += 1;
        return Promise.resolve(true);
      },
    };
    for (let index = 0; index < 5; index += 1) skillShown("obsidian-cli", counting);
    expect(asked).toBe(0);
  });

  it("stays hidden under the test guard", () => {
    expect(skillShown("obsidian-cli", probe("darwin", true, { CLASSIFY_VAULT_GUARD: "1" }))).toBe(false);
  });

  it("tells the model at use time when Obsidian is closed", async () => {
    await expect(skillUseNote("obsidian-cli", probe("darwin", false))).resolves.toBe(OBSIDIAN_NOT_RUNNING_NOTE);
    await expect(skillUseNote("obsidian-cli", probe("darwin", true))).resolves.toBeNull();
    await expect(skillUseNote("obsidian-markdown", probe("darwin", false))).resolves.toBeNull();
  });
});
