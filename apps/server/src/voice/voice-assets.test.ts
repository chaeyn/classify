import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const voiceDir = dirname(fileURLToPath(import.meta.url));
const relayScript = join(voiceDir, "..", "..", "scripts", "copy-relay.ts");

describe("voice worker assets", () => {
  it("copies every Python worker and requirements file used by src/voice into dist", () => {
    const assets = readdirSync(voiceDir).filter((name) => name.endsWith(".py") || name.endsWith("-requirements.txt"));
    expect(assets).toEqual(expect.arrayContaining(["gpu-tts-worker.py", "gpu-tts-requirements.txt", "duplex-worker.py", "duplex-requirements.txt"]));
    const relay = readFileSync(relayScript, "utf8");
    for (const asset of assets) {
      expect(relay, `${asset} is not copied by copy-relay.ts`).toContain(`"${asset}"`);
    }
  });
});
