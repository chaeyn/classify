import { defineConfig } from "vitest/config";
import { keychainResolutionFile } from "./src/test/keychain-resolution-file.js";

const resolutionFile = keychainResolutionFile();

export default defineConfig({
  test: {
    name: "classify-server",
    include: ["src/**/*.test.ts", "proofs/**/*.test.ts", "bench/**/*.test.mjs"],
    environment: "node",
    globalSetup: ["./src/test/global-setup.ts", "./src/test/keychain-guard.global.ts", "./src/test/run-folder.global.ts"],
    setupFiles: ["./src/test/platform.setup.ts", "./src/test/host-isolation.setup.ts"],
    env: {
      MARU_KEYCHAIN_GUARD: "1",
      MARU_ENGINE_GUARD: "1",
      MARU_VAULT_GUARD: "1",
      MARU_KEYCHAIN_RESOLUTION_FILE: resolutionFile,
    },
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
