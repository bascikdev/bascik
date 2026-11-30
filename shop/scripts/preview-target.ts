/**
 * Which pull request a branch push previews, or why it previews none.
 *
 * A preview belongs to a pull request, and only the commit at its head may
 * deploy it. Two things used to fail the deploy job on an ordinary branch:
 * a second push landing before the first push's job ran (the first commit is
 * no longer the head), and a push made before its pull request was opened.
 * Neither is a fault, and the newer push, or the next one, deploys the
 * preview, so both skip with a notice instead.
 */

export interface OpenPull {
  number: number;
  head: { sha: string; repo: { full_name: string } };
}

/**
 * How the pull request's head commit relates to this push's commit, as
 * GitHub's compare API names it with this commit as the base.
 */
export type HeadStatus = "identical" | "ahead" | "behind" | "diverged";

export type PreviewTarget = { pr: number } | { skip: string };

export interface PreviewLookup {
  /** This push's commit. */
  sha: string;
  /** The repository the preview deploys from. */
  repository: string;
  /** The open pull requests whose head is this push's branch. */
  openPulls: () => Promise<OpenPull[]>;
  /** How `head` relates to `base`. */
  compare: (base: string, head: string) => Promise<HeadStatus>;
  wait: (ms: number) => Promise<void>;
  /** Reads of the pull request before giving up on it reaching this commit. */
  attempts?: number;
  waitMs?: number;
}

export async function previewTarget({
  sha,
  repository,
  openPulls,
  compare,
  wait,
  attempts = 6,
  waitMs = 10_000,
}: PreviewLookup): Promise<PreviewTarget> {
  for (let attempt = 1; ; attempt++) {
    const pulls = await openPulls();
    if (pulls.length === 0)
      return {
        skip: "No open pull request has this branch as its head, so there is no preview to deploy. The first push after one opens deploys it.",
      };
    if (pulls.length !== 1 || pulls[0].head.repo.full_name !== repository)
      throw new Error(
        "Preview requires exactly one open same-repository PR for this branch.",
      );
    const [pull] = pulls;
    if (pull.head.sha === sha) return { pr: pull.number };
    const status = await compare(sha, pull.head.sha);
    if (status === "ahead")
      return {
        skip: `This commit is no longer the head of pull request #${pull.number}: ${pull.head.sha.slice(0, 12)} is newer, and its push deploys the preview.`,
      };
    if (status === "diverged")
      return {
        skip: `The branch of pull request #${pull.number} was rewritten and no longer holds this commit; the push of ${pull.head.sha.slice(0, 12)} deploys the preview.`,
      };
    // "behind": GitHub has not moved the pull request to this push yet.
    if (attempt >= attempts)
      throw new Error(
        `Pull request #${pull.number} still points at ${pull.head.sha.slice(0, 12)}, older than this push, after ${attempts} reads.`,
      );
    await wait(waitMs);
  }
}
