import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/**/*.integration.test.ts"],
        },
      },
      {
        test: {
          name: "integration",
          // Each test drives a real Worker and database. On a busy machine that takes longer than the 5-second
          // default, and a test that times out keeps running into the next one.
          testTimeout: 60_000,
          include: ["tests/**/*.integration.test.ts"],
        },
      },
    ],
  },
});
