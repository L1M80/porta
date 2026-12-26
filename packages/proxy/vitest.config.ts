import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: "src",
    include: ["**/__tests__/**/*.test.ts"],
    // Starting other programs takes long on a machine that is busy.
    testTimeout: 15_000,
  },
});
