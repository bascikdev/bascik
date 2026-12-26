/**
 * What closing a pull request removes (.github/scripts/preview-cleanup.mts),
 * against Cloudflare, Netlify, Stripe and GitHub kept in memory. Any request
 * the fakes do not know fails the test, so nothing asks the internet. The shop
 * alone is tested in shop/tests/preview-resources.test.ts.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  ALIAS_NAMES,
  cleanUp,
  PREVIEW_WORKERS,
  run,
} from "../../../.github/scripts/preview-cleanup.mts";
import { NETLIFY_SITE_ID } from "../../../.github/scripts/netlify-preview-url.mjs";
import { ACCOUNT } from "../../../shop/scripts/preview-resources.ts";
import {
  fakeProviders,
  join,
  neighbors,
  shopOf,
  type FakeState,
} from "../../../shop/tests/fake-providers.ts";

const repoDir = fileURLToPath(new URL("../../..", import.meta.url));
const REPO = "bascikdev/bascik";
const SHA = "a18dc30c0123456789abcdef0123456789abcdef";

interface Version {
  id: string;
  annotations?: Record<string, string>;
}
interface Pull {
  state: "open" | "closed";
  head: { ref: string; repo: { full_name: string } | null };
}
interface World {
  shops: FakeState;
  versions: Record<string, Version[]>;
  /** The version ids each Worker's listed deployments serve. */
  deployed: Record<string, string[]>;
  deploys: {
    id: string;
    site_id: string;
    branch: string | null;
    context: string;
  }[];
  records: { id: number; ref: string; environment: string }[];
  pulls: Record<string, Pull>;
  /** What Netlify calls the project behind the adapter's id. */
  netlifyName?: string;
}

/** A folder of its own, removed when the test ends. */
function temporaryFolder(): string {
  const folder = mkdtempSync(path(tmpdir(), "bascik-preview-cleanup-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const preview = (id: string, alias: string): Version => ({
  id,
  annotations: { "workers/message": `Preview ${alias} at ${SHA}` },
});
const deploy = (id: string, branch: string | null, extra = {}) => ({
  id,
  site_id: NETLIFY_SITE_ID,
  branch,
  context: "deploy-preview",
  ...extra,
});
const pull = (
  state: Pull["state"],
  ref: string,
  full_name: string | null = REPO,
): Pull => ({ state, head: { ref, repo: full_name ? { full_name } : null } });

/** #468 (branch book-club) closed, #46 open, and everything that must stay. */
function world(): { all: World; kept: World } {
  const kept: World = {
    shops: join(structuredClone(neighbors), shopOf(46)),
    versions: {
      bascik: [
        { id: "main", annotations: { "workers/message": `main at ${SHA}` } },
        // A Preview version someone deployed is production now.
        preview("deployed-preview", "pr-468"),
        preview("open", "pr-46"),
        preview("prefix", "pr-4680"),
        preview("other-branch", "book-club-2"),
        // Branches whose own names hold the alias of #468.
        preview("alias-first", "pr-468-authors"),
        preview("alias-last", "my-pr-468"),
        {
          id: "text",
          annotations: { "workers/message": `Preview pr-468 at ${SHA} again` },
        },
        {
          id: "text-before",
          annotations: { "workers/message": `Not a Preview pr-468 at ${SHA}` },
        },
        { id: "bare" },
      ],
      "cloudflare-adapter": [
        { id: "main", annotations: { "workers/message": `main at ${SHA}` } },
      ],
    },
    deployed: {
      bascik: ["main", "deployed-preview"],
      "cloudflare-adapter": ["main"],
      "bascik-template-blog-preview": ["setup"],
    },
    deploys: [
      deploy("published", "pr-468"),
      deploy("production", "pr-468", { context: "production" }),
      deploy("other-project", "pr-468", { site_id: "another" }),
      deploy("open", "pr-46"),
      deploy("prefix", "pr-4680"),
      deploy("alias-first", "pr-468-authors"),
      deploy("alias-last", "my-pr-468"),
      deploy("draft", null),
    ],
    records: [
      { id: 1, ref: "book-club-2", environment: "shop-preview" },
      { id: 2, ref: "book-club", environment: "shop-production" },
    ],
    pulls: {
      46: pull("open", "reading-list"),
      468: pull("closed", "book-club"),
      4680: pull("open", "authors"),
    },
  };
  const all = structuredClone(kept);
  all.shops = join(shopOf(468), all.shops);
  all.versions.bascik.unshift(
    preview("v1", "pr-468"),
    preview("v2", "book-club"),
  );
  all.versions["cloudflare-adapter"].push(preview("v3", "pr-468"));
  all.versions["bascik-template-blog-preview"] = [preview("v4", "pr-468")];
  kept.versions["bascik-template-blog-preview"] = [];
  all.deploys.push(deploy("d1", "pr-468"), deploy("d2", "book-club"));
  all.records.push({ id: 3, ref: "book-club", environment: "shop-preview" });
  return { all, kept };
}

function fakeWorld(
  state: World,
  { broken = () => false }: { broken?: (request: string) => boolean } = {},
) {
  const providers = fakeProviders(state.shops, { broken });
  const requests = providers.requests;
  const inactive = new Set<number>();
  const answer = (body: unknown, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status });
  const drop = <T extends { id: unknown }>(list: T[], id: string) => {
    const at = list.findIndex((entry) => String(entry.id) === id);
    if (at < 0) return answer({}, 404);
    list.splice(at, 1);
    return answer(undefined, 204);
  };
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const request = `${method} ${url.hostname}${url.pathname}`;
    const page = Number(url.searchParams.get("page") ?? 1);
    const paged = <T>(list: T[]) => list.slice((page - 1) * 100, page * 100);

    const worker =
      /\/accounts\/(\w+)\/workers\/(workers|scripts)\/([\w-]+)\/(versions|deployments)(?:\/(.+))?$/.exec(
        url.pathname,
      );
    const github = url.pathname.split(`/repos/${REPO}/`)[1];
    if (!worker && !github && url.hostname !== "api.netlify.com")
      return providers.fetchImpl(input, init);
    requests.push(request);
    if (broken(request)) return answer({}, 500);

    if (worker) {
      expect(worker[1]).toBe(ACCOUNT);
      const [, , api, name, what, id] = worker;
      if (api === "scripts" && what === "deployments" && method === "GET")
        return answer({
          success: true,
          result: {
            deployments: (state.deployed[name] ?? []).map((version_id) => ({
              versions: [{ version_id, percentage: 100 }],
            })),
          },
        });
      if (api === "workers" && what === "versions") {
        if (!state.versions[name]) return answer({ errors: [] }, 404);
        if (!id && method === "GET")
          return answer({ success: true, result: paged(state.versions[name]) });
        if (method === "DELETE") return drop(state.versions[name], id);
      }
    }
    if (url.hostname === "api.netlify.com") {
      const site = `/api/v1/sites/${NETLIFY_SITE_ID}`;
      if (url.pathname === site && method === "GET")
        return answer({
          name: state.netlifyName ?? "bascik-netlify-adapter",
          published_deploy: { id: "published" },
        });
      if (url.pathname === `${site}/deploys` && method === "GET")
        return answer(paged(state.deploys));
      if (url.pathname.startsWith(`${site}/deploys/`) && method === "DELETE")
        return drop(state.deploys, url.pathname.split("/").at(-1)!);
    }
    if (github) {
      const [kind, id, statuses] = github.split("/");
      if (kind === "pulls" && id)
        return state.pulls[id]
          ? answer(state.pulls[id])
          : answer({ message: "Not Found" }, 404);
      if (kind === "pulls") {
        const [, ref] = url.searchParams.get("head")!.split(":");
        return answer(
          Object.entries(state.pulls)
            .filter(
              ([, { state, head }]) => state === "open" && head.ref === ref,
            )
            .map(([number, { head }]) => ({ number: Number(number), head })),
        );
      }
      if (kind === "deployments" && statuses && method === "POST") {
        expect(JSON.parse(String(init!.body))).toEqual({ state: "inactive" });
        inactive.add(Number(id));
        return answer({}, 201);
      }
      if (kind === "deployments" && method === "DELETE")
        return inactive.has(Number(id))
          ? drop(state.records, id)
          : answer({}, 422);
      if (kind === "deployments" && !id)
        // Left unfiltered on purpose: the script checks each record itself.
        return answer(paged(state.records));
    }
    throw new Error(`Unexpected request: ${request}`);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const env = {
  GITHUB_TOKEN: "github",
  GITHUB_REPOSITORY: REPO,
  PR: "468",
  CLOUDFLARE_API_TOKEN: "cloudflare",
  SHOP_CLOUDFLARE_API_TOKEN: "cloudflare-shop",
  STRIPE_SECRET_KEY: "sk_test_books",
  NETLIFY_AUTH_TOKEN: "netlify",
};
const now = () => new Date("2026-12-27T09:30:00Z");
const clean = (
  fake: ReturnType<typeof fakeWorld>,
  extra: Record<string, string> = {},
) =>
  cleanUp({ ...env, ...extra }, { fetchImpl: fake.fetchImpl, log() {}, now });
const changes = ({ requests }: { requests: string[] }) =>
  requests.filter((request) => !request.startsWith("GET"));

describe("closing a pull request", () => {
  it("removes everything made for it, and nothing else", async () => {
    const { all, kept } = world();
    const { result, outcomes } = await clean(fakeWorld(all));
    expect(outcomes.filter(({ error }) => error)).toEqual([]);
    expect(all).toEqual(kept);
    expect(result).toEqual({
      prs: ["468"],
      at: "2026-12-27T09:30:00.000Z",
      failed: [],
    });
  });

  it("changes nothing the second time", async () => {
    const { all, kept } = world();
    await clean(fakeWorld(all));
    const again = fakeWorld(all);
    const { result, outcomes } = await clean(again);
    expect(outcomes).toEqual([]);
    expect(changes(again)).toEqual([]);
    expect(all).toEqual(kept);
    // Named all the same, so a comment the first run could not write is written.
    expect(result?.prs).toEqual(["468"]);
  });

  it("does nothing for an open pull request, a fork's, or something that is no number", async () => {
    const { all } = world();
    all.pulls[7] = pull("closed", "book-club", "someone/bascik");
    all.pulls[8] = pull("closed", "book-club", null);
    const before = structuredClone(all);
    for (const PR of ["46", "7", "8"]) {
      const fake = fakeWorld(all);
      expect(await clean(fake, { PR }), PR).toEqual({ outcomes: [] });
      expect(fake.requests).toHaveLength(1);
    }
    for (const PR of ["468 ", "0468", "468-db", "main", "../46"])
      await expect(clean(fakeWorld(all), { PR }), PR).rejects.toThrow(
        /not a pull request number/,
      );
    expect(all).toEqual(before);
  });

  it("does not take 46 for 468 or 468 for 46", async () => {
    const { all } = world();
    all.pulls[46].state = "closed";
    await clean(fakeWorld(all), { PR: "46" });
    const left = JSON.stringify([all.shops, all.versions, all.deploys]);
    expect(left).not.toMatch(/pr-46\b/);
    for (const name of [
      "bascik-shop-pr-468-jobs",
      "Preview pr-468 at",
      "Preview pr-4680 at",
      '"d1"',
    ])
      expect(left).toContain(name.replaceAll('"d1"', '"id":"d1"'));
  });

  it("keeps what carries the branch's name when the branch has another open pull request, or is named like a number", async () => {
    const shared = world().all;
    shared.pulls[500] = pull("open", "book-club");
    await clean(fakeWorld(shared));
    expect(shared.versions.bascik.map(({ id }) => id)).toContain("v2");
    expect(shared.versions.bascik.map(({ id }) => id)).not.toContain("v1");
    expect(shared.deploys.map(({ id }) => id)).toContain("d2");
    expect(shared.records.map(({ id }) => id)).toContain(3);

    // A branch called pr-46 would have pull request 46's alias.
    const named = world().all;
    named.pulls[468].head.ref = "pr-46";
    await clean(fakeWorld(named));
    expect(named.versions.bascik.map(({ id }) => id)).toContain("open");
    expect(named.deploys.map(({ id }) => id)).toContain("open");
  });

  it("deletes nothing of a Netlify project with another name", async () => {
    const { all } = world();
    all.netlifyName = "bascik-books";
    const before = structuredClone(all.deploys);
    const fake = fakeWorld(all);
    const { result } = await clean(fake);
    expect(changes(fake).filter((line) => line.includes("netlify"))).toEqual(
      [],
    );
    expect(all.deploys).toEqual(before);
    expect(result?.failed).toEqual([
      { site: "Netlify: bascik-netlify-adapter" },
    ]);
  });

  it("keeps what carries main's name when main was the pull request's head", async () => {
    const { all } = world();
    all.pulls[468].head.ref = "main";
    all.versions.bascik.push(preview("on-main", "main"));
    all.deploys.push(deploy("on-main", "main"));
    all.records.push({ id: 9, ref: "main", environment: "shop-preview" });
    await clean(fakeWorld(all));
    expect(all.versions.bascik.map(({ id }) => id)).toContain("on-main");
    expect(all.versions.bascik.map(({ id }) => id)).not.toContain("v1");
    expect(all.deploys.map(({ id }) => id)).toContain("on-main");
    expect(all.records.map(({ id }) => id)).toContain(9);
  });

  it("deletes no version of a Worker whose deployments it cannot see", async () => {
    for (const hide of ["empty", "error"]) {
      const { all } = world();
      const before = structuredClone(all.versions.bascik);
      if (hide === "empty") all.deployed.bascik = [];
      const { result } = await clean(
        fakeWorld(all, {
          broken: (request) =>
            hide === "error" && request.endsWith("scripts/bascik/deployments"),
        }),
      );
      expect(all.versions.bascik, hide).toEqual(before);
      expect(result?.failed).toEqual([{ site: "bascik" }]);
      // The other Workers' versions still went.
      expect(all.versions["cloudflare-adapter"]).toHaveLength(1);
    }
  });

  it("finds versions, deploys and records behind the first page", async () => {
    const { all } = world();
    const filler = Array.from({ length: 230 }, (_, index) => index);
    all.versions.bascik.unshift(
      ...filler.map((n) => preview(`f${n}`, `pr-${n + 1000}`)),
    );
    all.deploys.unshift(
      ...filler.map((n) => deploy(`f${n}`, `pr-${n + 1000}`)),
    );
    all.records.unshift(
      ...filler.map((n) => ({
        id: n + 1000,
        ref: `branch-${n}`,
        environment: "shop-preview",
      })),
    );
    await clean(fakeWorld(all));
    expect(all.versions.bascik.map(({ id }) => id)).not.toContain("v1");
    expect(all.deploys.map(({ id }) => id)).not.toContain("d1");
    expect(all.records.map(({ id }) => id)).not.toContain(3);
    expect(all.versions.bascik.length).toBeGreaterThan(230);
  });

  it("goes on after a failure and names what is left", async () => {
    const { all, kept } = world();
    const { result, outcomes } = await clean(
      fakeWorld(all, {
        broken: (request) =>
          /^DELETE .*(?:\/deploys\/d1|pr-468-db)$/.test(request),
      }),
    );
    expect(
      outcomes.filter(({ error }) => error).map(({ name }) => name),
    ).toEqual(["bascik-shop-pr-468-db", "Netlify deploy d1"]);
    expect(result?.failed).toEqual([
      { pr: "468", site: "shop" },
      { pr: "468", site: "Netlify: bascik-netlify-adapter" },
    ]);
    expect(all.versions).toEqual(kept.versions);
    expect(all.records).toEqual(kept.records);
  });

  it("removes nothing and names every site when all providers answer errors, or a key is a live one", async () => {
    const { all } = world();
    const before = structuredClone(all);
    const dead = fakeWorld(all, {
      // A request reads "GET host/path".
      broken: (request) => request.split(/[ /]/)[1] !== "api.github.com",
    });
    const { result } = await clean(dead);
    expect(new Set(result?.failed.map(({ site }) => site))).toEqual(
      new Set(["shop", "Netlify: bascik-netlify-adapter", ...PREVIEW_WORKERS]),
    );
    expect(all).toEqual({
      ...before,
      records: before.records.filter(({ id }) => id !== 3),
    });

    const live = world().all;
    const { outcomes } = await clean(fakeWorld(live), {
      STRIPE_SECRET_KEY: "sk_live_books",
    });
    expect(outcomes.filter(({ error }) => error)).toMatchObject([
      { name: "the list of Stripe webhooks" },
    ]);
    expect(live.shops.webhooks.map(({ id }) => id)).toContain("we_468");

    // GitHub not answering: the pull request is not known to be closed.
    const blind = world().all;
    const fake = fakeWorld(blind, {
      broken: (request) => request.includes("/pulls/"),
    });
    await expect(clean(fake)).rejects.toThrow(/pulls\/468 answered 500/);
    expect(changes(fake)).toEqual([]);
  });
});

describe("the step's exit code, output and error line", () => {
  const step = async (broken?: (request: string) => boolean) => {
    const lines: string[] = [];
    const output: string[] = [];
    const code = await run(env, {
      fetchImpl: fakeWorld(world().all, { broken }).fetchImpl,
      log: (line) => lines.push(line),
      writeOutput: (line) => output.push(line),
    });
    expect(output).toHaveLength(1);
    const [, json] = /^result=(.*)\n$/.exec(output[0])!;
    return {
      code,
      errors: lines.filter((line) => line.startsWith("::error")),
      result: JSON.parse(json),
    };
  };

  it("ends green after a clean run, with the result for the comment", async () => {
    expect(await step()).toEqual({
      code: 0,
      errors: [],
      result: { prs: ["468"], at: expect.any(String), failed: [] },
    });
  });

  it("ends red after a failed delete and names what is left, with the result all the same", async () => {
    expect(
      await step((request) =>
        /^DELETE .*(?:\/deploys\/d1|pr-468-db)$/.test(request),
      ),
    ).toEqual({
      code: 1,
      errors: [
        "::error title=Previews not removed::bascik-shop-pr-468-db, Netlify deploy d1",
      ],
      result: {
        prs: ["468"],
        at: expect.any(String),
        failed: [
          { pr: "468", site: "shop" },
          { pr: "468", site: "Netlify: bascik-netlify-adapter" },
        ],
      },
    });
  });
});

describe("the step as GitHub starts it", () => {
  it("writes the result to the file GitHub names", async () => {
    const file = path(temporaryFolder(), "output");
    const code = await run(
      { ...env, GITHUB_OUTPUT: file },
      { fetchImpl: fakeWorld(world().all).fetchImpl, log: () => {} },
    );
    expect(code).toBe(0);
    const [, result] = /^result=(.+)\n$/.exec(readFileSync(file, "utf8"))!;
    expect(JSON.parse(result)).toMatchObject({ prs: ["468"], failed: [] });
  });

  it("starts from the workflow's own checkout and command, and ends red when it cannot remove anything", () => {
    const workflow = readFileSync(
      path(repoDir, ".github/workflows/preview-cleanup.yml"),
      "utf8",
    );
    const [, folders] = /sparse-checkout: \|\n((?: {12}\S+\n)+)/.exec(
      workflow,
    )!;
    const [, script] = /run: node (\S+preview-cleanup\.mts)\n/.exec(workflow)!;
    const checkout = temporaryFolder();
    for (const folder of folders.trim().split(/\s+/))
      cpSync(path(repoDir, folder), path(checkout, folder), {
        recursive: true,
      });
    // Without a token it stops before its first request.
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], {
      cwd: checkout,
      env: { PR: "468", GITHUB_REPOSITORY: REPO },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(stdout + stderr).toContain("GITHUB_TOKEN is not set");
    expect(status).toBe(1);
  });
});

describe("the daily run", () => {
  it("removes the leftovers of every closed pull request and leaves the open ones", async () => {
    const { all } = world();
    all.pulls[300] = pull("closed", "old-books");
    all.shops = join(all.shops, shopOf(300));
    all.deploys.push(deploy("d300", "pr-300"));
    const { result } = await clean(fakeWorld(all), { PR: "" });
    expect(result?.failed).toEqual([]);
    expect(result?.prs.toSorted()).toEqual(["300", "468"]);
    const left = JSON.stringify([all.shops, all.deploys]);
    expect(left).not.toMatch(/bascik-shop-pr-300|d300|"d1"/);
    expect(left).toContain("bascik-shop-pr-46-db");
    expect(all.versions.bascik.map(({ id }) => id)).toContain("open");
  });

  it("removes what carries the branch's name of a pull request it found, too, so the comment is true", async () => {
    const { all, kept } = world();
    const { outcomes } = await clean(fakeWorld(all), { PR: "" });
    expect(all).toEqual(kept);
    const names = outcomes.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);

    // Not while the branch has another open pull request.
    const shared = world().all;
    shared.pulls[500] = pull("open", "book-club");
    await clean(fakeWorld(shared), { PR: "" });
    expect(shared.versions.bascik.map(({ id }) => id)).toContain("v2");
    expect(shared.deploys.map(({ id }) => id)).toContain("d2");
    expect(shared.records.map(({ id }) => id)).toContain(3);
  });

  it("names the pull request whose branch GitHub did not tell, and still removes the rest", async () => {
    const { all } = world();
    const { result } = await clean(
      fakeWorld(all, { broken: (request) => /\/pulls$/.test(request) }),
      { PR: "" },
    );
    expect(result?.failed).toEqual([
      { pr: "468", site: "Previews under the branch's name" },
    ]);
    expect(all.versions.bascik.map(({ id }) => id)).not.toContain("v1");
    expect(all.versions.bascik.map(({ id }) => id)).toContain("v2");
  });

  it("leaves a number alone that is no pull request, or that GitHub does not answer for", async () => {
    const { all } = world();
    all.shops = shopOf(999);
    const { outcomes } = await clean(fakeWorld(all), { PR: "" });
    expect(all.shops).toEqual(shopOf(999));
    // Nor does it fail the run every day.
    expect(outcomes.filter(({ error }) => error)).toEqual([]);

    const { all: silent } = world();
    const before = structuredClone(silent);
    const fake = fakeWorld(silent, {
      broken: (request) => request.includes("/pulls/"),
    });
    const { result } = await clean(fake, { PR: "" });
    expect(silent).toEqual(before);
    expect(changes(fake)).toEqual([]);
    expect(result?.failed.length).toBeGreaterThan(0);
  });
});

describe("shop.yml", () => {
  it("tests the cleanup whenever the shop's own part of it changes", () => {
    expect(
      readFileSync(path(repoDir, ".github/workflows/shop.yml"), "utf8"),
    ).toContain(
      "run: yarn shop:unit && yarn pkg:unit e2e/scripts/preview-cleanup.test.ts\n",
    );
  });
});

describe("preview-cleanup.yml", () => {
  const workflow = readFileSync(
    path(repoDir, ".github/workflows/preview-cleanup.yml"),
    "utf8",
  );
  const ci = readFileSync(path(repoDir, ".github/workflows/ci.yml"), "utf8");
  const [, remove, comment] = workflow
    .split(/^jobs:$/m)[1]
    .split(/^ {2}(?:remove|comment):$/m);

  it("runs main's own code with the secrets, never a pull request's", () => {
    const on = /^on:\n([\s\S]*?)(?=^\S)/m.exec(workflow)![1];
    expect([...on.matchAll(/^ {2}(\w+):/gm)].map(([, event]) => event)).toEqual(
      ["workflow_dispatch", "schedule"],
    );
    expect(remove).toContain(
      "if: github.ref == 'refs/heads/main' && github.repository == 'bascikdev/bascik'",
    );
    expect(workflow).not.toMatch(/^\s+ref:/m);
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    expect(remove).toMatch(
      /permissions:\n {6}contents: read\n {6}pull-requests: read\n {6}deployments: write\n {4}\S/,
    );
    expect(comment).toMatch(
      /permissions:\n {6}contents: read\n {6}pull-requests: write\n {4}\S/,
    );
    expect(comment).not.toMatch(/secrets\.|environment:/);
    // The input reaches the script as a value, never as part of a command.
    expect(workflow.match(/\$\{\{ inputs\.pr \}\}/g)).toHaveLength(1);
    expect(remove).toContain("PR: ${{ inputs.pr }}");
  });

  it("gives the removal its keys, and the comment its result and command", () => {
    for (const line of [
      "GITHUB_TOKEN: ${{ github.token }}",
      "CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
      "SHOP_CLOUDFLARE_API_TOKEN: ${{ secrets.SHOP_CLOUDFLARE_API_TOKEN }}",
      "STRIPE_SECRET_KEY: ${{ secrets.STRIPE_SECRET_KEY }}",
      "NETLIFY_AUTH_TOKEN: ${{ secrets.NETLIFY_AUTH_TOKEN }}",
      "run: node .github/scripts/preview-cleanup.mts",
    ])
      expect(remove).toContain(` ${line}\n`);
    expect(remove).toContain("result: ${{ steps.remove.outputs.result }}\n");
    expect(remove).toContain("id: remove\n");
    expect(comment).toContain("needs: remove\n");
    expect(comment).toContain(
      "CLEANUP_RESULT: ${{ needs.remove.outputs.result }}\n",
    );
    expect(comment).toContain(
      "run: node .github/scripts/preview-comment.mjs removed\n",
    );
  });

  it("queues instead of dropping, leaves no deployment record, and updates the comment after a failure too", () => {
    expect(remove).toContain(
      "concurrency:\n      group: preview-cleanup\n      queue: max\n",
    );
    expect(remove).toContain(
      "environment:\n      name: shop-preview\n      deployment: false\n",
    );
    expect(comment).toContain(
      `if: "!cancelled() && needs.remove.outputs.result != ''"`,
    );
  });

  it("gives a branch the alias CI gives it", () => {
    const calls = [
      ...ci.matchAll(/preview-alias\.mjs "\$name" ([^)]*)\)/g),
    ].map(([, names]) => names);
    expect(calls).toHaveLength(4);
    for (const names of calls) expect(names.split(" ")).toEqual(ALIAS_NAMES);
  });
});
