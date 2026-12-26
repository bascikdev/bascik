import { expect, test } from "vitest";
import {
  previewTarget,
  type HeadStatus,
  type OpenPull,
} from "../scripts/preview-target.ts";

const SHA = "a".repeat(40);
const NEWER = "b".repeat(40);
const REPOSITORY = "bascikdev/bascik";

const pull = (sha: string, repo = REPOSITORY, number = 300): OpenPull => ({
  number,
  head: { sha, repo: { full_name: repo } },
});

function lookup(reads: OpenPull[][], status: HeadStatus = "ahead") {
  const waits: number[] = [];
  const compared: [string, string][] = [];
  let index = 0;
  return {
    waits,
    compared,
    options: {
      sha: SHA,
      repository: REPOSITORY,
      openPulls: async () => reads[Math.min(index++, reads.length - 1)],
      compare: async (base: string, head: string) => {
        compared.push([base, head]);
        return status;
      },
      wait: async (ms: number) => {
        waits.push(ms);
      },
      waitMs: 10,
    },
  };
}

test("the pull request's head commit deploys its preview", async () => {
  const { options, compared } = lookup([[pull(SHA)]]);
  await expect(previewTarget(options)).resolves.toEqual({ pr: 300 });
  expect(compared).toEqual([]);
});

test("a commit a newer push replaced skips, naming the newer commit", async () => {
  const { options, compared } = lookup([[pull(NEWER)]], "ahead");
  const target = await previewTarget(options);
  expect(target).toEqual({
    skip: expect.stringContaining(`${NEWER.slice(0, 12)} is newer`),
  });
  // The newer push may start no Shop run, so its push is not said to deploy.
  expect(target).not.toEqual({ skip: expect.stringContaining("its push") });
  expect(compared).toEqual([[SHA, NEWER]]);
});

test("a commit a force-push removed from the branch skips", async () => {
  const { options } = lookup([[pull(NEWER)]], "diverged");
  await expect(previewTarget(options)).resolves.toEqual({
    skip: expect.stringContaining("was rewritten"),
  });
});

test("a push before its pull request opens skips", async () => {
  const { options } = lookup([[]]);
  await expect(previewTarget(options)).resolves.toEqual({
    skip: expect.stringContaining("No open pull request"),
  });
});

test("a pull request GitHub has not moved to this push yet is read again until it has", async () => {
  const { options, waits } = lookup(
    [[pull(NEWER)], [pull(NEWER)], [pull(SHA)]],
    "behind",
  );
  await expect(previewTarget(options)).resolves.toEqual({ pr: 300 });
  expect(waits).toEqual([10, 10]);
});

test("misuse: a pull request that never reaches this push fails instead of skipping", async () => {
  const { options, waits } = lookup([[pull(NEWER)]], "behind");
  await expect(previewTarget({ ...options, attempts: 3 })).rejects.toThrow(
    /still points at bbbbbbbbbbbb, older than this push, after 3 reads/,
  );
  expect(waits).toHaveLength(2);
});

test("misuse: a pull request from a fork never deploys, even at this commit", async () => {
  const { options } = lookup([[pull(SHA, "someone/bascik")]]);
  await expect(previewTarget(options)).rejects.toThrow(
    "Preview requires exactly one open same-repository PR for this branch.",
  );
});

test("misuse: two open pull requests from one branch are ambiguous and fail", async () => {
  const { options } = lookup([[pull(SHA), pull(SHA, REPOSITORY, 301)]]);
  await expect(previewTarget(options)).rejects.toThrow(/exactly one open/);
});
