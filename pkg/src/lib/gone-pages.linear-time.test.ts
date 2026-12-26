/**
 * The cost of one look for gone pages (gone-pages.ts), apart from the file
 * checks: gone-pages.test.ts counts those, one for each page. The dev server
 * looks after each build of pages, so the cost must grow with the number of
 * pages only, not with the number of folders times pages.
 */
import { expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const lstat = async (path: string) => {
    if (Number(/shelf-(\d+)/.exec(path)![1]) % 2 === 0) return {};
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };
  return { ...actual, lstat };
});

import { pagesWithoutFile } from "./gone-pages.ts";
import {
  expectLinearTimeAsync,
  LINEAR_TIME_TIMEOUT_MS,
} from "./linear-time.test-helper.ts";

it(
  "looks for the pages of a site with half its folders gone in time that grows with the pages",
  async () => {
    const pagesUpTo = (size: number) =>
      new Set(
        Array.from(
          { length: size },
          (_, i) =>
            `/site/src/pages/shelf-${Math.floor(i / 10)}/book-${i}.html`,
        ),
      );
    expect(await pagesWithoutFile(pagesUpTo(1_000))).toHaveLength(500);
    await expectLinearTimeAsync(pagesUpTo, 20_000, pagesWithoutFile);
  },
  LINEAR_TIME_TIMEOUT_MS,
);
