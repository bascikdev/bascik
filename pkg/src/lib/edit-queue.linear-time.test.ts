import { it } from "vitest";
import {
  expectLinearTimeAsync,
  LINEAR_TIME_TIMEOUT_MS,
} from "./linear-time.test-helper.ts";
import { createEditQueue } from "./edit-queue.ts";

it(
  "gathers distinct paths in linear time",
  async () => {
    await expectLinearTimeAsync(
      (size) => Array.from({ length: size }, (_, i) => String(i)),
      20000,
      async (paths) => {
        const queue = createEditQueue(async () => {});
        for (const path of paths) queue.enqueue(path, path);
        await queue.idle();
      },
    );
  },
  LINEAR_TIME_TIMEOUT_MS,
);
