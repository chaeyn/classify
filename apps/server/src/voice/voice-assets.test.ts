import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

  it("copies the Korean voice reference next to the duplex worker", () => {
    const reference = join(voiceDir, "duplex-reference.wav");
    expect(existsSync(reference)).toBe(true);
    expect(statSync(reference).size).toBeGreaterThan(0);
    expect(readFileSync(relayScript, "utf8")).toContain('"duplex-reference.wav"');
  });
});
