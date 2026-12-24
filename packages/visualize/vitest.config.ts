import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "visualize",
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
