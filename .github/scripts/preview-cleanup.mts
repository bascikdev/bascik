/**
 * Removes what was made for a closed pull request: its test shop, its Netlify
 * alias deploys, its Cloudflare Preview versions, and GitHub's deployment
 * records of the shop-preview environment. preview-cleanup.yml runs it on main
 * when a pull request closes (PR is set), and once a day for leftovers: then it
 * takes every pull request number found in the names of what is there, and then
 * what carries the branch name of those pull requests.
 *
 * Nothing is removed unless GitHub says that very pull request is closed.
 * Cloudflare has no way to delete an alias itself; it goes with its version, so
 * the versions are deleted. Production is never touched: only versions CI
 * uploaded as "Preview <alias> at <commit>" that no listed deployment serves,
 * and only Netlify deploys of the alias that are not the published one.
 *
 * One failure never stops the rest; the run ends red and names what is left.
 * Run twice, the second run finds nothing.
 *
 * Usage: node .github/scripts/preview-cleanup.mts
 * Environment: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT, PR (empty for
 * the daily run), CLOUDFLARE_API_TOKEN, SHOP_CLOUDFLARE_API_TOKEN,
 * STRIPE_SECRET_KEY (sandbox) and NETLIFY_AUTH_TOKEN.
 */
import { appendFileSync } from "node:fs";
import {
  attempt,
  cloudflare,
  ProviderError,
  removeShops,
  request,
  type Outcome,
} from "../../shop/scripts/preview-resources.ts";
import { PREVIEW_TEMPLATES } from "./changed-workspaces.mjs";
import { NETLIFY_SITE_ID, NETLIFY_SITE_NAME } from "./netlify-preview-url.mjs";
import { previewAlias } from "./preview-alias.mjs";
import {
  everyPage,
  findOpenPullRequests,
  githubClient,
  type CleanupResult,
} from "./preview-comment.mjs";

/** The names ci.yml passes to preview-alias.mjs, so a branch gets the same alias here. */
export const ALIAS_NAMES = [
  "bascik",
  "cloudflare-adapter",
  "-bascik-netlify-adapter",
  "bascik-template-dashboard-preview",
];

/** Every Worker CI uploads Preview versions of. */
export const PREVIEW_WORKERS = [
  "bascik",
  "cloudflare-adapter",
  ...PREVIEW_TEMPLATES.map((slug) => `bascik-template-${slug}-preview`),
];

interface Pull {
  state: string;
  head: { ref: string; repo: { full_name: string } | null };
}

/** The pull request an alias belongs to, or undefined to leave it alone. */
type OwnerOf = (
  alias: string | null | undefined,
) => Promise<string | undefined>;

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function removeVersions(
  outcomes: Outcome[],
  token: string,
  ownerOf: OwnerOf,
  fetchImpl?: typeof fetch,
) {
  const { cf, list, remove } = cloudflare(token, fetchImpl);
  for (const worker of PREVIEW_WORKERS)
    try {
      const mine: { id: string; pr: string }[] = [];
      for (const version of await list<{
        id: string;
        annotations?: Record<string, string>;
      }>(`workers/workers/${worker}/versions`)) {
        const alias = /^Preview ([a-z][a-z0-9-]*) at [0-9a-f]{40}$/.exec(
          version.annotations?.["workers/message"] ?? "",
        )?.[1];
        const pr = await ownerOf(alias);
        if (pr) mine.push({ id: version.id, pr });
      }
      if (mine.length === 0) continue;
      const { deployments } = await cf<{
        deployments: { versions: { version_id: string }[] }[];
      }>(`workers/scripts/${worker}/deployments`);
      const deployed = new Set(
        deployments.flatMap(({ versions }) =>
          versions.map(({ version_id }) => version_id),
        ),
      );
      if (deployed.size === 0)
        throw new Error("no deployment is listed, so no version was deleted");
      for (const { id, pr } of mine)
        if (!deployed.has(id))
          await attempt(
            outcomes,
            { site: worker, name: `${worker} version ${id}`, pr },
            () => remove(`workers/workers/${worker}/versions/${id}`),
          );
    } catch (error) {
      // A template's preview Worker that was never uploaded has no versions.
      if (error instanceof ProviderError && error.status === 404) continue;
      outcomes.push({
        site: worker,
        name: `${worker} versions`,
        error: message(error),
      });
    }
}

async function removeNetlifyDeploys(
  outcomes: Outcome[],
  token: string,
  ownerOf: OwnerOf,
  fetchImpl?: typeof fetch,
) {
  const site = `Netlify: ${NETLIFY_SITE_NAME}`;
  const api = `https://api.netlify.com/api/v1/sites/${NETLIFY_SITE_ID}`;
  const call = <T,>(url: string, method?: string) =>
    request<T>(url, token, undefined, method, fetchImpl);
  try {
    const { name, published_deploy } = await call<{
      name?: string;
      published_deploy?: { id?: string };
    }>(api);
    if (name !== NETLIFY_SITE_NAME || !published_deploy?.id)
      throw new Error("not the adapter project, or it has no published deploy");
    const mine: { id: string; pr: string }[] = [];
    for (const deploy of await everyPage(call, `${api}/deploys`)) {
      if (
        deploy.site_id !== NETLIFY_SITE_ID ||
        deploy.context === "production" ||
        deploy.id === published_deploy.id
      )
        continue;
      const pr = await ownerOf(deploy.branch);
      if (pr) mine.push({ id: deploy.id, pr });
    }
    for (const { id, pr } of mine)
      await attempt(outcomes, { site, name: `Netlify deploy ${id}`, pr }, () =>
        call(`${api}/deploys/${id}`, "DELETE"),
      );
  } catch (error) {
    outcomes.push({ site, name: "Netlify deploys", error: message(error) });
  }
}

export async function cleanUp(
  env: Record<string, string | undefined>,
  {
    fetchImpl,
    log = console.log,
    now = () => new Date(),
  }: {
    fetchImpl?: typeof fetch;
    log?: (line: string) => void;
    now?: () => Date;
  } = {},
): Promise<{ result?: CleanupResult; outcomes: Outcome[] }> {
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw new Error(`"${repository}" is not an owner/name repository`);
  const token = env.GITHUB_TOKEN ?? "";
  const github = githubClient({ token, fetchImpl });
  const base = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}`;
  const only = env.PR ?? "";
  if (only && !/^[1-9]\d*$/.test(only))
    throw new Error(`"${only}" is not a pull request number`);

  /** The branch whose name goes with this closed pull request, if any. */
  const branchOf = async (pull: Pull): Promise<string | undefined> => {
    const { ref, repo } = pull.head;
    if (repo?.full_name !== repository || ref === "main") return undefined;
    // It can be the head of another open pull request, whose previews made
    // before that one opened, and deployment records, carry its name.
    const open = await findOpenPullRequests({
      apiUrl: env.GITHUB_API_URL,
      repository,
      branch: ref,
      token,
      fetchImpl,
    });
    return open.length === 0 ? ref : undefined;
  };
  /** Each such branch with its pull request, and the same by alias. */
  const branches = new Map<string, string>();
  const aliases = new Map<string, string>();
  const addBranch = async (pr: string, pull: Pull) => {
    const branch = await branchOf(pull);
    if (!branch) return;
    branches.set(branch, pr);
    aliases.set(previewAlias(branch, ALIAS_NAMES), pr);
  };

  if (only) {
    const pull: Pull = await github(`${base}/pulls/${only}`);
    if (pull.state !== "closed") {
      log(`#${only} is open; its previews stay.`);
      return { outcomes: [] };
    }
    if (pull.head.repo?.full_name !== repository) {
      log(`#${only} came from a fork, which gets no previews.`);
      return { outcomes: [] };
    }
    await addBranch(only, pull);
  }

  const pulls = new Map<string, Promise<Pull | undefined>>();
  const wanted = async (pr: string): Promise<boolean> => {
    if (only) return pr === only;
    if (!pulls.has(pr))
      pulls.set(
        pr,
        github(`${base}/pulls/${pr}`).catch((error) => {
          // No such pull request: a branch that only looks like one.
          if (error?.status === 404) return undefined;
          throw error;
        }),
      );
    return (await pulls.get(pr))?.state === "closed";
  };
  // Previews uploaded before the pull request opened carry the branch's alias.
  // A branch that is itself named pr-<number> has another pull request's.
  const ownerOf: OwnerOf = async (alias) => {
    const pr = /^pr-([1-9]\d*)$/.exec(alias ?? "")?.[1];
    if (pr) return (await wanted(pr)) ? pr : undefined;
    return aliases.get(alias ?? "");
  };

  const outcomes = await removeShops({
    cfToken: env.SHOP_CLOUDFLARE_API_TOKEN ?? "",
    stripeKey: env.STRIPE_SECRET_KEY ?? "",
    wanted,
    fetchImpl,
  });
  const removePreviews = async (owner: OwnerOf) => {
    const netlifyToken = env.NETLIFY_AUTH_TOKEN ?? "";
    await removeNetlifyDeploys(outcomes, netlifyToken, owner, fetchImpl);
    const cloudflareToken = env.CLOUDFLARE_API_TOKEN ?? "";
    await removeVersions(outcomes, cloudflareToken, owner, fetchImpl);
  };
  await removePreviews(ownerOf);
  if (!only) {
    // The numbers found so far tell the branches. Without this second look the
    // comment would call a Preview removed that carries its branch's name.
    for (const pr of new Set(outcomes.flatMap(({ pr }) => pr ?? [])))
      try {
        await addBranch(pr, (await pulls.get(pr))!);
      } catch (error) {
        const site = "Previews under the branch's name";
        const name = `${site} of #${pr}`;
        outcomes.push({ site, name, pr, error: message(error) });
      }
    if (aliases.size)
      await removePreviews(async (alias) =>
        /^pr-[1-9]\d*$/.test(alias ?? "")
          ? undefined
          : aliases.get(alias ?? ""),
      );
  }
  for (const [branch, pr] of branches) {
    const site = "GitHub deployment records";
    try {
      const records = await everyPage(
        github,
        `${base}/deployments?environment=shop-preview&ref=${encodeURIComponent(branch)}`,
      );
      for (const { id, environment, ref } of records)
        if (environment === "shop-preview" && ref === branch)
          await attempt(
            outcomes,
            { site, name: `GitHub deployment ${id}`, pr },
            async () => {
              // GitHub deletes only an inactive deployment.
              await github(`${base}/deployments/${id}/statuses`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ state: "inactive" }),
              });
              await github(`${base}/deployments/${id}`, { method: "DELETE" });
            },
          );
    } catch (error) {
      outcomes.push({ site, name: site, pr, error: message(error) });
    }
  }

  for (const { name, error } of outcomes)
    log(error ? `Not removed: ${name}: ${error}` : `Removed ${name}`);
  const failed = outcomes.filter(({ error }) => error);
  const prs = only
    ? [only]
    : [...new Set(outcomes.flatMap(({ pr }) => pr ?? []))];
  return {
    outcomes,
    result: {
      prs,
      at: now().toISOString(),
      // The comment names the sites; the providers' own words stay in this log.
      failed: [
        ...new Map(
          failed.map(({ site, pr }) => [`${pr} ${site}`, { pr, site }]),
        ).values(),
      ],
    },
  };
}

/**
 * The whole step: cleans up, writes `result=` for the comment job, names what
 * is left in an error annotation, and answers with the exit code.
 */
export async function run(
  env: Record<string, string | undefined>,
  {
    fetchImpl,
    log = console.log,
    writeOutput = (line) => {
      if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, line);
    },
  }: {
    fetchImpl?: typeof fetch;
    log?: (line: string) => void;
    writeOutput?: (line: string) => void;
  } = {},
): Promise<number> {
  try {
    const { result, outcomes } = await cleanUp(env, { fetchImpl, log });
    if (result?.prs.length) writeOutput(`result=${JSON.stringify(result)}\n`);
    const failed = outcomes.filter(({ error }) => error);
    if (failed.length === 0) return 0;
    log(
      `::error title=Previews not removed::${failed.map(({ name }) => name).join(", ")}`,
    );
  } catch (error) {
    log(message(error));
  }
  return 1;
}

if (import.meta.main) process.exitCode = await run(process.env);
