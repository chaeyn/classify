import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "classify-jobs",
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
