#!/usr/bin/env node
// Gives a pull request opened after its branch was pushed what the push run
// could not: the comment with the Previews, and the test shop.
//
// CI's push run uploads the Previews and, in its last job (Publish Preview
// URLs), comments them on the branch's open pull request. The Shop workflow's
// deploy job deploys a test shop only for an open pull request. When the pull
// request opened later, both jobs had found none and ended well without it. This
// finds, in each workflow, the branch's newest push run whose job succeeded and
// reruns that job (and the jobs after it), which now finds the pull request.
// Only the newest: when it was a docs-only push, the table starts with the docs
// row, and the other sites join it at their next deploy. The shop's job deploys
// only the branch's newest commit: when the Shop workflow did not run for that
// one (a docs-only push), the rerun ends well without a shop, and the next push
// that starts that workflow deploys it.
//
// A run still on its way to that job is left alone: it will find the pull
// request itself. A run whose job finished while other jobs still
// run cannot be rerun yet (GitHub refuses a rerun inside a running run), so
// this waits for that run to finish first.
//
// Usage (in CI): node .github/scripts/preview-comment-on-open.mjs
// Environment: GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY (owner/name),
// BRANCH (the pull request's head branch), and optionally GITHUB_API_URL.

export const COMMENT_JOB = "Publish Preview URLs";
export const SHOP_JOB = "deploy-preview";

/** The job each workflow reruns; for an unnamed job GitHub shows its id. */
const RERUNS = [
  { file: "ci.yml", name: COMMENT_JOB },
  { file: "shop.yml", name: SHOP_JOB },
];

/** How many of the branch's newest push runs are searched. */
export const RUNS_SEARCHED = 10;

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

/**
 * @typedef {{ id: number; status: string; conclusion: string | null; head_sha: string; html_url?: string }} WorkflowRun
 * @typedef {{ id: number; name: string; status: string; conclusion: string | null }} WorkflowJob
 * @typedef {(url: string, init?: RequestInit) => Promise<any>} Call
 */

/**
 * @param {{ token: string; fetchImpl?: typeof fetch }} input
 * @returns {Call}
 */
function githubClient({ token, fetchImpl = fetch }) {
  if (!token)
    throw new Error("preview-comment-on-open: GITHUB_TOKEN is not set");
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };
  return async (url, init) => {
    const response = await fetchImpl(url, {
      ...init,
      headers: { ...headers, ...init?.headers },
    });
    if (!response.ok)
      throw new Error(
        `preview-comment-on-open: ${init?.method ?? "GET"} ${new URL(url).pathname} answered ${response.status}`,
      );
    // A rerun answers 201 with an empty body.
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
}

/**
 * What to do with the branch's push runs, newest first, each with the job to
 * rerun (undefined when the run has not created it yet).
 *
 * @param {readonly { run: WorkflowRun; job: WorkflowJob | undefined }[]} runs
 * @returns {{ action: "rerun"; run: WorkflowRun; job: WorkflowJob } | { action: "wait"; run: WorkflowRun; job: WorkflowJob } | { action: "none"; reason: string }}
 */
export function choosePreviewRun(runs) {
  for (const { run, job } of runs) {
    const jobDone = job?.status === "completed";
    if (run.status !== "completed") {
      // Still on its way to the job, or in it: it sees the pull request.
      if (!jobDone)
        return {
          action: "none",
          reason: `push run ${run.id} (${run.head_sha.slice(0, 12)}) has not got to its job yet; that will find the pull request`,
        };
      if (job.conclusion === "success") return { action: "wait", run, job };
      continue;
    }
    if (job && jobDone && job.conclusion === "success")
      return { action: "rerun", run, job };
  }
  return {
    action: "none",
    reason: `none of the branch's newest ${RUNS_SEARCHED} push runs deployed a preview`,
  };
}

/**
 * @param {Call} call
 * @param {string} base
 * @param {WorkflowRun} run
 * @param {string} name
 * @returns {Promise<WorkflowJob | undefined>}
 */
async function jobOf(call, base, run, name) {
  /** @type {{ jobs: WorkflowJob[] }} */
  const { jobs } = await call(
    `${base}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  return jobs.find((job) => job.name === name);
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch; log?: (line: string) => void; sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number }} [options]
 * @returns {Promise<number[]>} The ids of the jobs it reran.
 */
export async function run(
  env,
  {
    fetchImpl,
    log = console.log,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs = 30_000,
    maxWaitMs = 30 * 60_000,
  } = {},
) {
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (!REPOSITORY.test(repository))
    throw new Error(
      `preview-comment-on-open: "${repository}" is not an owner/name repository`,
    );
  const branch = env.BRANCH ?? "";
  if (branch.trim() === "")
    throw new Error("preview-comment-on-open: BRANCH is not set");
  const call = githubClient({ token: env.GITHUB_TOKEN ?? "", fetchImpl });
  const base = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}`;

  /** @param {{ file: string; name: string }} job @returns {Promise<number | undefined>} */
  async function rerun({ file, name }) {
    /** @type {{ workflow_runs: WorkflowRun[] }} */
    const { workflow_runs } = await call(
      `${base}/actions/workflows/${file}/runs?branch=${encodeURIComponent(branch)}&event=push&per_page=${RUNS_SEARCHED}`,
    );
    const runs = [];
    for (const pushRun of workflow_runs)
      runs.push({ run: pushRun, job: await jobOf(call, base, pushRun, name) });
    let choice = choosePreviewRun(runs);
    if (choice.action === "none") {
      log(`${file}: ${choice.reason}`);
      return undefined;
    }

    if (choice.action === "wait") {
      const { run: waiting, job } = choice;
      log(
        `push run ${waiting.id} ended its "${name}" job before the pull request opened; waiting for the run to finish to rerun it`,
      );
      let waited = 0;
      for (;;) {
        if (waited >= maxWaitMs) {
          const reason = `push run ${waiting.id} did not finish within ${Math.round(maxWaitMs / 60_000)} minutes; rerun its "${name}" job by hand`;
          throw new Error(`preview-comment-on-open: ${reason}`);
        }
        await sleep(pollMs);
        waited += pollMs;
        /** @type {WorkflowRun} */
        const latest = await call(`${base}/actions/runs/${waiting.id}`);
        if (latest.status === "completed") {
          choice = { action: "rerun", run: latest, job };
          break;
        }
      }
    }

    await call(`${base}/actions/jobs/${choice.job.id}/rerun`, {
      method: "POST",
    });
    log(
      `Reran "${name}" (job ${choice.job.id}) of push run ${choice.run.id} (${choice.run.head_sha.slice(0, 12)}) so it finds the pull request`,
    );
    return choice.job.id;
  }

  // The two workflows are independent: one failing does not stop the other.
  const results = await Promise.allSettled(RERUNS.map(rerun));
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason.message] : [],
  );
  if (errors.length) throw new Error(errors.join("\n"));
  return results.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : [],
  );
}

if (import.meta.main) {
  try {
    await run(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
