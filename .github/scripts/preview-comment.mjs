#!/usr/bin/env node
// Writes the one comment each pull request has for its preview sites: a table
// with one row per site (the docs, both adapter demos, the test shop, the
// templates), each saying which commit the site shows and since when.
//
// Two workflows write it, ci.yml and shop.yml, and preview-cleanup.yml edits it
// when the pull request has closed. Each writer changes only its own rows: it
// reads the comment, replaces them and writes it back. Two writers doing that at
// the same moment would lose a row or post twice, and GitHub has no "write only
// if unchanged", so the three jobs share one concurrency group (`preview-comment`,
// `queue: max`): GitHub runs one at a time and keeps the others waiting.
//
// The comment starts with a hidden marker, and only a comment written by the
// workflows' own bot account is ever edited. The older shop comments of the same
// pull request, one per push, are deleted; nothing else is.
//
// Usage (in CI): node .github/scripts/preview-comment.mjs
//   writes the rows of the sites whose URL is set, to the job summary and to the
//   branch's open pull request.
// node .github/scripts/preview-comment.mjs closed
//   starts preview-cleanup.yml for the pull request in PREVIEW_PR.
// node .github/scripts/preview-comment.mjs removed
//   marks the rows of the pull requests in CLEANUP_RESULT as removed.
// Environment: GITHUB_TOKEN, GITHUB_REPOSITORY (owner/name), and optionally
// RUN_URL, GITHUB_STEP_SUMMARY and GITHUB_API_URL. For the rows: BRANCH
// (github.ref_name), SHA (github.sha: the commit the run built), and for each
// site DOCS_, DEMO_, NETLIFY_ or SHOP_ with PREVIEW_URL and DEPLOYED_AT;
// TEMPLATE_PREVIEWS_DIR, a folder of one JSON row per template Preview
// (template-workers.mts branch-preview); PREVIEW_PR, the shop's pull request.
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MARKER = "<!-- bascik-cloudflare-previews -->";

/** The account GITHUB_TOKEN posts as. */
export const BOT_LOGIN = "github-actions[bot]";

export const CLEANUP_WORKFLOW = "preview-cleanup.yml";

/**
 * @typedef {{ label: string; resource: string; links: string; commit: string; updated: string }} Row
 *   One line of the table. `updated` is UTC, "YYYY-MM-DD HH:MM", so two compare as text.
 * @typedef {{ label: string; worker: string; url: string; paths: readonly string[]; deployedAt: string; note?: string }} PreviewLink
 * @typedef {{ id: number; body?: string | null; updated_at?: string; user?: { login?: string } | null }} IssueComment
 * @typedef {{ number: number; head?: { repo?: { full_name?: string } | null } | null }} PullRequest
 * @typedef {{ pr?: string; site: string }} Failure
 * @typedef {{ prs: string[]; at: string; failed: Failure[] }} CleanupResult
 */

const SHA = /^[0-9a-f]{7,40}$/i;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
const DEMO_PATHS = ["/", "/catalog", "/catalog-stream"];
const REMOVED = "Removed";
const NOT_FINISHED = "Removal not finished";

/** The sites with a fixed place at the top of the table; templates follow by name. */
const SITES = [
  {
    env: "DOCS",
    label: "Bascik docs (Cloudflare branch preview)",
    worker: "bascik",
    paths: ["/", "/components", "/deployment/cloudflare"],
    url: /^https:\/\/[a-z][a-z0-9-]*-bascik\.[a-z0-9-]+\.workers\.dev\/?$/,
  },
  {
    env: "DEMO",
    label: "Cloudflare adapter (branch preview)",
    worker: "cloudflare-adapter",
    paths: DEMO_PATHS,
    url: /^https:\/\/[a-z][a-z0-9-]*-cloudflare-adapter\.[a-z0-9-]+\.workers\.dev\/?$/,
  },
  {
    env: "NETLIFY",
    label: "Netlify adapter (branch preview)",
    worker: "Netlify: bascik-netlify-adapter",
    paths: DEMO_PATHS,
    url: /^https:\/\/[a-z][a-z0-9-]*--bascik-netlify-adapter\.netlify\.app\/?$/,
  },
  {
    env: "SHOP",
    label: "Shop (test shop)",
    worker: "",
    paths: ["/"],
    url: /^https:\/\/bascik-shop-pr-[1-9]\d*\.[a-z0-9-]+\.workers\.dev\/?$/,
    note: "Stripe test payments; orders become unconfirmed Printful drafts only. Nothing is charged, made, sent or emailed.",
  },
];

/** @param {string} time An ISO time. @returns {string} UTC, to the minute. */
function minute(time) {
  const date = new Date(time);
  if (!time || Number.isNaN(date.getTime()))
    throw new Error(`preview-comment: "${time}" is not a time`);
  return date.toISOString().slice(0, 16).replace("T", " ");
}

/**
 * The rows this run deployed. A push run builds the branch's own commit,
 * `github.sha`, so that is the commit each row names.
 *
 * @param {{ sha: string; previews: readonly PreviewLink[]; runUrl?: string }} input
 * @returns {Row[]}
 */
export function previewRows({ sha, previews, runUrl }) {
  if (typeof sha !== "string" || !SHA.test(sha))
    throw new Error(`preview-comment: "${sha}" is not a commit SHA`);
  const short = sha.slice(0, 12);
  const commit = runUrl ? `[${short}](${runUrl})` : short;
  return previews.map(({ label, worker, url, paths, deployedAt, note }) => {
    if (!/^https:\/\/[^\s<>|]+$/.test(url))
      throw new Error(`preview-comment: "${url}" is not an https URL`);
    const base = url.replace(/\/$/, "");
    const links = paths.map((path) => `[${path}](${base}${path})`).join(" · ");
    return {
      label,
      resource: `\`${worker}\``,
      links: note ? `${links}<br>${note}` : links,
      commit,
      updated: minute(deployedAt),
    };
  });
}

/**
 * The rows a comment holds. The older form had no commit or time per row: its
 * first line named one commit for all, and the comment's own time stands in.
 *
 * @param {IssueComment | undefined} comment
 * @returns {Row[]}
 */
export function parseRows(comment) {
  const body = comment?.body ?? "";
  const oldCommit = /^Built from ([0-9a-f]{7,12}) on /m.exec(body)?.[1];
  const rows = [];
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith("| ") || !line.endsWith(" |")) continue;
    const [label, resource, links, commit, updated, ...rest] = line
      .slice(2, -2)
      .split(" | ");
    if (!/^`[^`]+`$/.test(resource ?? "") || !links || rest.length) continue;
    if (updated !== undefined && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(updated))
      rows.push({ label, resource, links, commit, updated });
    else if (commit === undefined && oldCommit && comment?.updated_at)
      rows.push({
        label,
        resource,
        links,
        commit: oldCommit,
        updated: minute(comment.updated_at),
      });
  }
  return rows;
}

/**
 * The table after a writer put its rows in: every other row stays as it is,
 * and a row never goes back to an older deploy (a rerun of an older run).
 *
 * @param {readonly Row[]} current
 * @param {readonly Row[]} fresh
 * @returns {Row[]}
 */
export function mergeRows(current, fresh) {
  const rows = new Map(current.map((row) => [row.label, row]));
  for (const row of fresh) {
    const known = rows.get(row.label);
    if (!known || row.updated >= known.updated) rows.set(row.label, row);
  }
  /** @param {Row} row */
  const place = (row) => {
    const index = SITES.findIndex(({ label }) => label === row.label);
    return index < 0 ? SITES.length : index;
  };
  return [...rows.values()].sort(
    (a, b) => place(a) - place(b) || a.label.localeCompare(b.label, "en"),
  );
}

const OPEN_NOTE =
  "Each row is one site, the commit it shows and since when. A site that was not deployed again, or whose newest build failed, keeps its older row. None of them is production. They are removed when the pull request closes.";

/**
 * @param {readonly Row[]} rows
 * @param {string} [note]
 * @returns {string}
 */
export function commentBody(rows, note = OPEN_NOTE) {
  if (rows.length === 0)
    throw new Error("preview-comment: no Preview URLs to list");
  return [
    MARKER,
    "### Site Previews",
    "",
    note,
    "",
    "| Site | Hosting resource | Links | Commit | Updated (UTC) |",
    "| :--- | :--- | :--- | :--- | :--- |",
    ...rows.map(
      ({ label, resource, links, commit, updated }) =>
        `| ${label} | ${resource} | ${links} | ${commit} | ${updated} |`,
    ),
  ].join("\n");
}

/**
 * The comment of a closed pull request after a cleanup. A site of which
 * something could not be removed loses its links too: they may be dead (the
 * shop's Worker went, its database did not). The daily run does not find
 * everything, so the comment names the command that does.
 *
 * @param {readonly Row[]} rows
 * @param {{ pr: string; at: string; failed: readonly Failure[]; runUrl?: string }} cleanup
 * @returns {string}
 */
export function removedBody(rows, { pr, at, failed, runUrl }) {
  const updated = minute(at);
  /** @param {Row} row */
  const siteOf = ({ resource }) =>
    /^`bascik-shop-pr-\d+`$/.test(resource) ? "shop" : resource.slice(1, -1);
  const failedSites = new Set(failed.map(({ site }) => site));
  const after = rows.map((row) => {
    const links = failedSites.has(siteOf(row)) ? NOT_FINISHED : REMOVED;
    return row.links === links || row.updated > updated
      ? row
      : { ...row, links, updated };
  });
  const left = [...failedSites].map(
    (site) => rows.find((row) => siteOf(row) === site)?.label ?? site,
  );
  const run = runUrl ? `[cleanup run](${runUrl})` : "cleanup run";
  const notes = [
    left.length
      ? `This pull request is closed. The removal of its previews did not finish for: ${left.join(", ")}. The ${run} says why. To try again: \`gh workflow run ${CLEANUP_WORKFLOW} --ref main -f pr=${pr}\`.`
      : "This pull request is closed and its previews were removed.",
    "If it is reopened, each site comes back with its next deploy.",
  ];
  if (rows.some((row) => siteOf(row) === "shop"))
    notes.push(
      "What stays: the Stripe test payments and unconfirmed Printful drafts that test orders made.",
    );
  return commentBody(after, notes.join(" "));
}

const TEMPLATE_WORKER = /^bascik-template-([a-z]+)-preview$/;

/**
 * The template rows in `directory`. Only the template Preview Workers' own
 * rows are accepted.
 *
 * @param {string | undefined} directory
 * @returns {PreviewLink[]}
 */
export function templatePreviews(directory) {
  if (!directory || !existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const row = JSON.parse(readFileSync(join(directory, name), "utf8"));
      const slug = TEMPLATE_WORKER.exec(row?.worker ?? "")?.[1];
      if (
        !slug ||
        row.label !== `Template: ${slug} (branch preview)` ||
        typeof row.deployedAt !== "string" ||
        !Array.isArray(row.paths) ||
        !row.paths.every((path) => /^\/[\w./-]*$/.test(path)) ||
        !new RegExp(
          `^https://[a-z][a-z0-9-]*-${row.worker}\\.[a-z0-9-]+\\.workers\\.dev$`,
        ).test(row.url)
      )
        throw new Error(
          `preview-comment: ${name} is not a template Preview row`,
        );
      const { label, worker, url, paths, deployedAt } = row;
      return { label, worker, url, paths, deployedAt };
    });
}

/**
 * @param {readonly IssueComment[]} comments
 * @returns {IssueComment | undefined}
 */
export function findStickyComment(comments) {
  return comments.find(
    (comment) =>
      comment.user?.login === BOT_LOGIN &&
      typeof comment.body === "string" &&
      comment.body.startsWith(MARKER),
  );
}

export class GitHubError extends Error {
  /** @param {string} message @param {number} status */
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {{ token: string; fetchImpl?: typeof fetch }} input
 * @returns {(url: string, init?: RequestInit) => Promise<any>}
 */
export function githubClient({ token, fetchImpl = fetch }) {
  if (!token) throw new Error("preview-comment: GITHUB_TOKEN is not set");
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
      throw new GitHubError(
        `preview-comment: ${init?.method ?? "GET"} ${new URL(url).pathname} answered ${response.status}`,
        response.status,
      );
    // A delete or a dispatch answers with no body.
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
}

/** @param {string} repository */
function checkRepository(repository) {
  if (typeof repository !== "string" || !REPOSITORY.test(repository))
    throw new Error(
      `preview-comment: "${repository}" is not an owner/name repository`,
    );
}

/**
 * The open pull requests whose head is `branch` in `repository` itself. A
 * fork's branch of the same name has another owner, so `head=<owner>:<branch>`
 * never matches it.
 *
 * @param {{ apiUrl?: string; repository: string; branch: string; token: string; fetchImpl?: typeof fetch }} input
 * @returns {Promise<number[]>} Pull request numbers, oldest first.
 */
export async function findOpenPullRequests({
  apiUrl = "https://api.github.com",
  repository,
  branch,
  token,
  fetchImpl,
}) {
  checkRepository(repository);
  if (typeof branch !== "string" || branch.trim() === "")
    throw new Error("preview-comment: a branch name is required");
  const call = githubClient({ token, fetchImpl });
  const owner = repository.split("/")[0];
  const head = encodeURIComponent(`${owner}:${branch}`);
  /** @type {PullRequest[]} */
  const pulls = await call(
    `${apiUrl}/repos/${repository}/pulls?head=${head}&state=open&per_page=100`,
  );
  return pulls
    .filter((pull) => (pull.head?.repo?.full_name ?? repository) === repository)
    .map((pull) => pull.number)
    .sort((a, b) => a - b);
}

/**
 * Every page of a GitHub list.
 *
 * @param {(url: string) => Promise<any>} call
 * @param {string} url Without `per_page` and `page`.
 * @returns {Promise<any[]>}
 */
export async function everyPage(call, url) {
  const found = [];
  for (let page = 1; ; page++) {
    const batch = await call(
      `${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    found.push(...batch);
    if (batch.length < 100) return found;
  }
}

/**
 * Reads the pull request's comments, lets `change` make the new text out of
 * the preview comment (undefined when there is none), and writes it. Holds the
 * `preview-comment` concurrency group in CI, or a row can be lost.
 *
 * @param {{ apiUrl?: string; repository: string; issue: number; token: string; change: (comment: IssueComment | undefined) => string | undefined; removeShopComments?: boolean; fetchImpl?: typeof fetch }} input
 *   `change` returns undefined to leave the comment as it is.
 * @returns {Promise<{ action: "created" | "updated" | "unchanged"; id?: number }>}
 */
export async function updateComment({
  apiUrl = "https://api.github.com",
  repository,
  issue,
  token,
  change,
  removeShopComments = false,
  fetchImpl,
}) {
  checkRepository(repository);
  if (!Number.isInteger(issue) || issue <= 0)
    throw new Error(`preview-comment: "${issue}" is not a pull request number`);
  const call = githubClient({ token, fetchImpl });
  const base = `${apiUrl}/repos/${repository}/issues`;
  /** @type {IssueComment[]} */
  const comments = await everyPage(call, `${base}/${issue}/comments`);
  const existing = findStickyComment(comments);
  const body = change(existing);
  /** @type {{ action: "created" | "updated" | "unchanged"; id?: number }} */
  let result = { action: "unchanged", id: existing?.id };
  if (body !== undefined && body !== existing?.body) {
    const written = await call(
      existing
        ? `${base}/comments/${existing.id}`
        : `${base}/${issue}/comments`,
      {
        method: existing ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body }),
      },
    );
    result = existing
      ? { action: "updated", id: existing.id }
      : { action: "created", id: written.id };
  }
  // The shop used to post a new comment on every push.
  if (removeShopComments)
    for (const comment of comments)
      if (
        comment.user?.login === BOT_LOGIN &&
        comment.body?.startsWith(
          `Shop preview: https://bascik-shop-pr-${issue}.`,
        )
      )
        await call(`${base}/comments/${comment.id}`, { method: "DELETE" });
  return result;
}

/**
 * Starts preview-cleanup.yml on main for one closed pull request. It runs
 * there, not here, because it needs the hosting secrets: main's own code uses
 * them, never a pull request's.
 *
 * @param {{ apiUrl?: string; repository: string; token: string; pr: string; log?: (line: string) => void; fetchImpl?: typeof fetch }} input
 * @returns {Promise<boolean>} False while main has no such workflow yet.
 */
export async function startCleanup({
  apiUrl = "https://api.github.com",
  repository,
  token,
  pr,
  log = console.log,
  fetchImpl,
}) {
  checkRepository(repository);
  if (!/^[1-9]\d*$/.test(pr))
    throw new Error(`preview-comment: "${pr}" is not a pull request number`);
  const call = githubClient({ token, fetchImpl });
  try {
    await call(
      `${apiUrl}/repos/${repository}/actions/workflows/${CLEANUP_WORKFLOW}/dispatches`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { pr } }),
      },
    );
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 404) throw error;
    log(
      `::warning title=Previews not removed::main has no ${CLEANUP_WORKFLOW} yet, so the previews of #${pr} stay until it does.`,
    );
    return false;
  }
  log(`Started ${CLEANUP_WORKFLOW} for the closed pull request #${pr}.`);
  return true;
}

/** @param {string} url @returns {string | undefined} The pull request in a preview's address. */
const pullRequestOf = (url) =>
  /^https:\/\/pr-([1-9]\d*)--?(?:bascik|cloudflare-adapter|bascik-netlify-adapter|bascik-template-[a-z]+-preview)\./.exec(
    url,
  )?.[1];

/**
 * What the comment jobs of ci.yml and shop.yml run.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch; log?: (line: string) => void; appendSummary?: (path: string, text: string) => void }} [options]
 * @returns {Promise<{ rows: Row[]; comments: { pr: number; action: string; id?: number }[] }>}
 */
export async function run(
  env,
  {
    fetchImpl,
    log = console.log,
    appendSummary = (path, text) => appendFileSync(path, text),
  } = {},
) {
  for (const name of ["SHA", "BRANCH"])
    if (!env[name]) throw new Error(`preview-comment: ${name} is not set`);
  const branch = env.BRANCH ?? "";
  /** @type {PreviewLink[]} */
  const previews = [];
  for (const site of SITES) {
    const url = env[`${site.env}_PREVIEW_URL`];
    if (!url) continue;
    if (!site.url.test(url))
      throw new Error(
        `preview-comment: ${site.env}_PREVIEW_URL is not a preview of ${site.label}`,
      );
    previews.push({
      label: site.label,
      worker: site.worker || new URL(url).hostname.split(".")[0],
      url,
      paths: site.paths,
      deployedAt: env[`${site.env}_DEPLOYED_AT`] ?? "",
      note: site.note,
    });
  }
  previews.push(...templatePreviews(env.TEMPLATE_PREVIEWS_DIR));
  const rows = previewRows({
    sha: env.SHA ?? "",
    previews,
    runUrl: env.RUN_URL,
  });
  if (rows.length && env.GITHUB_STEP_SUMMARY)
    appendSummary(env.GITHUB_STEP_SUMMARY, `${commentBody(rows)}\n`);

  const target = {
    apiUrl: env.GITHUB_API_URL,
    repository: env.GITHUB_REPOSITORY ?? "",
    token: env.GITHUB_TOKEN ?? "",
    fetchImpl,
  };
  const pulls = await findOpenPullRequests({ ...target, branch });
  // Deployed for a pull request that has closed meanwhile: its cleanup may have
  // run before this deploy ended, so it is started once more.
  const deployedFor = new Set(
    [env.PREVIEW_PR, ...previews.map(({ url }) => pullRequestOf(url))].filter(
      (pr) => pr !== undefined && pr !== "",
    ),
  );
  for (const pr of deployedFor)
    if (!pulls.includes(Number(pr)))
      await startCleanup({ ...target, pr: String(pr), log });

  const comments = [];
  if (rows.length === 0) log("This run deployed no preview; no row changes.");
  else if (pulls.length === 0)
    log(
      `No open pull request from ${branch}; the Preview URLs are in the job summary.`,
    );
  else
    for (const pr of pulls) {
      const result = await updateComment({
        ...target,
        issue: pr,
        change: (comment) => commentBody(mergeRows(parseRows(comment), rows)),
        removeShopComments: Boolean(env.SHOP_PREVIEW_URL),
      });
      log(`Preview comment ${result.action} on #${pr} (id ${result.id})`);
      comments.push({ pr, ...result });
    }
  return { rows, comments };
}

/**
 * What preview-cleanup.yml runs last: the comment of each cleaned pull request
 * says that its previews are gone. A pull request without the comment gets
 * none, and one reopened meanwhile is left to its next deploys.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch; log?: (line: string) => void }} [options]
 */
export async function runRemoved(env, { fetchImpl, log = console.log } = {}) {
  /** @type {CleanupResult} */
  const { prs, at, failed } = JSON.parse(env.CLEANUP_RESULT ?? "");
  const apiUrl = env.GITHUB_API_URL ?? "https://api.github.com";
  const repository = env.GITHUB_REPOSITORY ?? "";
  checkRepository(repository);
  const token = env.GITHUB_TOKEN ?? "";
  const call = githubClient({ token, fetchImpl });
  for (const pr of prs) {
    const pull = await call(`${apiUrl}/repos/${repository}/pulls/${pr}`);
    if (pull.state !== "closed") {
      log(`#${pr} is open again; its comment stays.`);
      continue;
    }
    const mine = failed.filter((failure) => (failure.pr ?? pr) === pr);
    const { action } = await updateComment({
      apiUrl,
      repository,
      token,
      fetchImpl,
      issue: Number(pr),
      change: (comment) => {
        const rows = parseRows(comment);
        return rows.length
          ? removedBody(rows, { pr, at, failed: mine, runUrl: env.RUN_URL })
          : undefined;
      },
    });
    log(`Preview comment ${action} on #${pr}`);
  }
}

if (import.meta.main) {
  try {
    const { env, argv } = process;
    if (argv[2] === "closed")
      await startCleanup({
        apiUrl: env.GITHUB_API_URL,
        repository: env.GITHUB_REPOSITORY ?? "",
        token: env.GITHUB_TOKEN ?? "",
        pr: env.PREVIEW_PR ?? "",
      });
    else if (argv[2] === "removed") await runRemoved(env);
    else await run(env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
