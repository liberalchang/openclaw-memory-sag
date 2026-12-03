import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Worker-backed storage tests spawn and tear down a Storage Worker per case.
    testTimeout: 20_000,
  },
});
