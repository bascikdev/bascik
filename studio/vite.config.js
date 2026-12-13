import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "src/**/*.test.ts",
      "app/src/**/*.test.ts",
      "trials/**/*.test.ts",
    ],
  },
});
