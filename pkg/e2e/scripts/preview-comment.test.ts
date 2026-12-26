/**
 * The one preview comment of a pull request (.github/scripts/preview-comment.mjs):
 * what it says, how several workflows share it, and what it says once the pull
 * request has closed. GitHub is a fake that keeps the comments, so every test
 * reads what a person would see; nothing asks the internet.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BOT_LOGIN,
  MARKER,
  commentBody,
  findOpenPullRequests,
  findStickyComment,
  mergeRows,
  parseRows,
  previewRows,
  run,
  runRemoved,
  startCleanup,
  templatePreviews,
  updateComment,
  type IssueComment,
} from "../../../.github/scripts/preview-comment.mjs";

const repoDir = fileURLToPath(new URL("../../..", import.meta.url));
const REPO = "bascikdev/bascik";
const A = "a18dc30c0123456789abcdef0123456789abcdef";
const B = "b27cd41d0123456789abcdef0123456789abcdef";

/** A GitHub that keeps comments, with one open pull request per branch. */
function fakeGitHub({
  comments = [] as IssueComment[],
  pulls = [{ number: 468, head: { repo: { full_name: REPO } } }] as {
    number: number;
    head?: { repo: { full_name: string } };
  }[],
  state = "open",
  dispatchStatus = 204,
} = {}) {
  const calls: { method: string; path: string; body?: any }[] = [];
  let id = Math.max(0, ...comments.map((comment) => comment.id));
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const { pathname, searchParams, origin } = new URL(url);
    expect(origin).toBe("https://api.github.com");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer t0ken",
    );
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: pathname, body });
    const json = (value: unknown, status = 200) =>
      new Response(status === 204 ? null : JSON.stringify(value), { status });
    const one = /\/issues\/comments\/(\d+)$/.exec(pathname);
    const at = comments.findIndex((comment) => comment.id === Number(one?.[1]));
    if (one && method === "PATCH") {
      comments[at] = { ...comments[at], body: body.body };
      return json(comments[at]);
    }
    if (one && method === "DELETE") {
      comments.splice(at, 1);
      return json(undefined, 204);
    }
    if (/\/issues\/\d+\/comments$/.test(pathname)) {
      if (method === "POST") {
        comments.push({
          id: ++id,
          body: body.body,
          user: { login: BOT_LOGIN },
        });
        return json({ id }, 201);
      }
      const page = Number(searchParams.get("page"));
      return json(comments.slice((page - 1) * 100, page * 100));
    }
    if (pathname.endsWith("/dispatches"))
      return json({ message: "x" }, dispatchStatus);
    if (/\/pulls\/\d+$/.test(pathname)) return json({ state });
    if (pathname.endsWith("/pulls")) return json(pulls);
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  const writes = () => calls.filter(({ method }) => method !== "GET");
  return { calls, comments, fetchImpl, writes };
}

const base = {
  GITHUB_TOKEN: "t0ken",
  GITHUB_REPOSITORY: REPO,
  BRANCH: "book-club",
  SHA: A,
};
/** What ci.yml's comment job passes. */
const ci = {
  ...base,
  RUN_URL: "https://github.com/bascikdev/bascik/actions/runs/1",
  DOCS_PREVIEW_URL: "https://pr-468-bascik.example.workers.dev",
  DOCS_DEPLOYED_AT: "2026-12-26T16:44:10Z",
  DEMO_PREVIEW_URL: "https://pr-468-cloudflare-adapter.example.workers.dev",
  DEMO_DEPLOYED_AT: "2026-12-26T16:43:10Z",
  NETLIFY_PREVIEW_URL: "https://pr-468--bascik-netlify-adapter.netlify.app",
  NETLIFY_DEPLOYED_AT: "2026-12-26T16:45:10Z",
};
/** What shop.yml's comment job passes. */
const shop = {
  ...base,
  RUN_URL: "https://github.com/bascikdev/bascik/actions/runs/2",
  PREVIEW_PR: "468",
  SHOP_PREVIEW_URL: "https://bascik-shop-pr-468.example.workers.dev",
  SHOP_DEPLOYED_AT: "2026-12-26T17:11:40Z",
};
const quiet = { log: () => {}, appendSummary: () => {} };

/** The table's rows by site: "links | commit | updated". */
const table = (body: string | null | undefined) =>
  Object.fromEntries(
    parseRows({ id: 1, body, updated_at: "2026-12-26T00:00:00Z" }).map(
      (row) => [row.label, row],
    ),
  );
const DOCS = "Bascik docs (Cloudflare branch preview)";
const DEMO = "Cloudflare adapter (branch preview)";
const NETLIFY = "Netlify adapter (branch preview)";
const SHOP = "Shop (test shop)";

/** The comment as it was written before each row had its own commit. */
const oldComment = (): IssueComment => ({
  id: 7,
  user: { login: BOT_LOGIN },
  updated_at: "2026-12-26T14:45:13Z",
  body: [
    MARKER,
    "### Site Previews",
    "",
    "Built from fa16527dc33b on `book-club`. Preview URLs stay the same for this pull request and show its newest successful build.",
    "",
    "| Site | Hosting resource | Links |",
    "| :--- | :----- | :------ |",
    `| ${DOCS} | \`bascik\` | [/](https://pr-468-bascik.example.workers.dev/) · [/components](https://pr-468-bascik.example.workers.dev/components) |`,
    "| Template: blog (branch preview) | `bascik-template-blog-preview` | [/](https://pr-468-bascik-template-blog-preview.example.workers.dev/) |",
    "",
    "[Deploy run](https://github.com/bascikdev/bascik/actions/runs/9)",
  ].join("\n"),
});

describe("the preview comment", () => {
  it("has one table with one row for each site, its commit, its run and when it was updated", async () => {
    const github = fakeGitHub();
    await run(ci, { ...quiet, fetchImpl: github.fetchImpl });
    await run({ ...shop, SHA: B }, { ...quiet, fetchImpl: github.fetchImpl });
    expect(github.comments).toHaveLength(1);
    const { body } = github.comments[0];
    expect(body!.startsWith(`${MARKER}\n### Site Previews\n`)).toBe(true);
    const rows = table(body);
    expect(Object.keys(rows)).toEqual([DOCS, DEMO, NETLIFY, SHOP]);
    expect(rows[DOCS]).toMatchObject({
      resource: "`bascik`",
      commit:
        "[a18dc30c0123](https://github.com/bascikdev/bascik/actions/runs/1)",
      updated: "2026-12-26 16:44",
    });
    expect(rows[DOCS].links).toContain(
      "[/components](https://pr-468-bascik.example.workers.dev/components)",
    );
    expect(rows[NETLIFY].links).toContain(
      "[/catalog-stream](https://pr-468--bascik-netlify-adapter.netlify.app/catalog-stream)",
    );
    // The shop's row says what its own comment used to say.
    expect(rows[SHOP]).toMatchObject({
      resource: "`bascik-shop-pr-468`",
      commit:
        "[b27cd41d0123](https://github.com/bascikdev/bascik/actions/runs/2)",
      updated: "2026-12-26 17:11",
    });
    expect(rows[SHOP].links).toBe(
      "[/](https://bascik-shop-pr-468.example.workers.dev/)<br>Stripe test payments; orders become unconfirmed Printful drafts only. Nothing is charged, made, sent or emailed.",
    );
    expect(body).toContain("None of them is production.");
  });

  it("keeps the older commit and time of a site that failed or was not deployed", async () => {
    const github = fakeGitHub();
    await run(ci, { ...quiet, fetchImpl: github.fetchImpl });
    const before = table(github.comments[0].body);
    await run(
      {
        ...base,
        SHA: B,
        DOCS_PREVIEW_URL: ci.DOCS_PREVIEW_URL,
        DOCS_DEPLOYED_AT: "2026-12-26T18:00:00Z",
        DEMO_PREVIEW_URL: "",
        DEMO_DEPLOYED_AT: "",
      },
      { ...quiet, fetchImpl: github.fetchImpl },
    );
    const after = table(github.comments[0].body);
    expect(after[DOCS]).toMatchObject({
      commit: "b27cd41d0123",
      updated: "2026-12-26 18:00",
    });
    expect(after[DEMO]).toEqual(before[DEMO]);
    expect(after[NETLIFY]).toEqual(before[NETLIFY]);
  });

  it("does not put an older deploy back when an older run's job is run again", async () => {
    const github = fakeGitHub();
    const newer = {
      ...ci,
      SHA: B,
      DOCS_DEPLOYED_AT: "2026-12-26T19:00:00Z",
      DEMO_DEPLOYED_AT: "2026-12-26T19:00:00Z",
      NETLIFY_DEPLOYED_AT: "2026-12-26T19:00:00Z",
    };
    await run(newer, { ...quiet, fetchImpl: github.fetchImpl });
    const { body } = github.comments[0];
    const { comments } = await run(ci, {
      ...quiet,
      fetchImpl: github.fetchImpl,
    });
    expect(github.comments[0].body).toBe(body);
    expect(comments[0].action).toBe("unchanged");
  });

  it("takes over the rows of the older form with their commit and the comment's time", async () => {
    const github = fakeGitHub({ comments: [oldComment()] });
    await run(shop, { ...quiet, fetchImpl: github.fetchImpl });
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0].id).toBe(7);
    const rows = table(github.comments[0].body);
    expect(Object.keys(rows)).toEqual([
      DOCS,
      SHOP,
      "Template: blog (branch preview)",
    ]);
    expect(rows[DOCS]).toMatchObject({
      commit: "fa16527dc33b",
      updated: "2026-12-26 14:45",
    });
    expect(github.comments[0].body).not.toContain("Built from");
  });

  it("deletes the shop's older comments of this pull request when it writes the shop's row, and nothing else", async () => {
    const text = (pr: number) =>
      `Shop preview: https://bascik-shop-pr-${pr}.example.workers.dev\n\nStripe sandbox payments are enabled.`;
    const kept: IssueComment[] = [
      { id: 1, body: text(468), user: { login: "reader" } },
      { id: 2, body: text(46), user: { login: BOT_LOGIN } },
      { id: 3, body: text(4680), user: { login: BOT_LOGIN } },
      { id: 4, body: `Quoting: ${text(468)}`, user: { login: BOT_LOGIN } },
      { id: 5, body: null, user: null },
    ];
    const filler = Array.from({ length: 120 }, (_, i) => ({
      id: 100 + i,
      body: "lgtm",
      user: { login: "reader" },
    }));
    const all = () => [
      { id: 10, body: text(468), user: { login: BOT_LOGIN } },
      ...kept,
      ...filler,
      { id: 300, body: text(468), user: { login: BOT_LOGIN } },
    ];
    // Another workflow's row leaves them alone.
    const other = fakeGitHub({ comments: all() });
    await run(ci, { ...quiet, fetchImpl: other.fetchImpl });
    expect(other.writes().map(({ method }) => method)).toEqual(["POST"]);

    const github = fakeGitHub({ comments: all() });
    await run(shop, { ...quiet, fetchImpl: github.fetchImpl });
    expect(
      github
        .writes()
        .filter(({ method }) => method === "DELETE")
        .map(({ path }) => path.split("/").at(-1)),
    ).toEqual(["10", "300"]);
    expect(github.comments.map(({ id }) => id)).toEqual([
      ...kept.map(({ id }) => id),
      ...filler.map(({ id }) => id),
      301,
    ]);
  });

  it("only treats the bot's own marker comment as the one to edit, on any page", async () => {
    const comments = [
      { id: 1, body: `Quoting it: ${MARKER}`, user: { login: BOT_LOGIN } },
      { id: 2, body: `${MARKER} spoof`, user: { login: "someone" } },
      { id: 3, body: null, user: null },
      { id: 4, body: `${MARKER}\nold`, user: { login: BOT_LOGIN } },
    ];
    expect(findStickyComment(comments)?.id).toBe(4);
    expect(findStickyComment(comments.slice(0, 3))).toBeUndefined();

    const github = fakeGitHub({
      comments: Array.from({ length: 150 }, (_, i) =>
        i === 120
          ? { id: 121, body: `${MARKER}\nold`, user: { login: BOT_LOGIN } }
          : { id: i + 1, body: "lgtm", user: { login: "reader" } },
      ),
    });
    const result = await updateComment({
      repository: REPO,
      issue: 468,
      token: "t0ken",
      change: () => `${MARKER}\nnew`,
      fetchImpl: github.fetchImpl,
    });
    expect(result).toEqual({ action: "updated", id: 121 });
    expect(github.comments).toHaveLength(150);
  });

  it("writes the summary only, and succeeds, when the branch has no pull request", async () => {
    const github = fakeGitHub({ pulls: [] });
    const summary: string[] = [];
    const lines: string[] = [];
    const branchUrls = {
      ...base,
      GITHUB_STEP_SUMMARY: "/summary.md",
      DOCS_PREVIEW_URL: "https://book-club-bascik.example.workers.dev",
      DOCS_DEPLOYED_AT: ci.DOCS_DEPLOYED_AT,
    };
    const { comments } = await run(branchUrls, {
      fetchImpl: github.fetchImpl,
      log: (line) => lines.push(line),
      appendSummary: (path, text) => summary.push(path, text),
    });
    expect(comments).toEqual([]);
    expect(github.writes()).toEqual([]);
    expect(summary[0]).toBe("/summary.md");
    expect(summary[1]).toContain(branchUrls.DOCS_PREVIEW_URL);
    expect(lines.join()).toMatch(/No open pull request/);
  });

  it("starts the cleanup again when the pull request closed while its previews were deployed", async () => {
    for (const env of [
      ci,
      shop,
      // The shop's deploy failed half way: no address, but things may be there.
      { ...shop, SHOP_PREVIEW_URL: "", SHOP_DEPLOYED_AT: "" },
    ]) {
      const github = fakeGitHub({ pulls: [] });
      await run(env, { ...quiet, fetchImpl: github.fetchImpl });
      expect(github.writes()).toEqual([
        {
          method: "POST",
          path: `/repos/${REPO}/actions/workflows/preview-cleanup.yml/dispatches`,
          body: { ref: "main", inputs: { pr: "468" } },
        },
      ]);
    }
    // Open: no cleanup. A branch that only looks like a number: none either.
    const open = fakeGitHub();
    await run(ci, { ...quiet, fetchImpl: open.fetchImpl });
    const lookalike = fakeGitHub({ pulls: [] });
    await run(
      {
        ...base,
        DOCS_PREVIEW_URL: "https://pr-46-fix-bascik.example.workers.dev",
        DOCS_DEPLOYED_AT: ci.DOCS_DEPLOYED_AT,
      },
      { ...quiet, fetchImpl: lookalike.fetchImpl },
    );
    for (const { calls } of [open, lookalike])
      expect(calls.some(({ path }) => path.endsWith("/dispatches"))).toBe(
        false,
      );
  });

  it("warns, and does not fail, while main has no cleanup workflow yet; any other refusal fails", async () => {
    const input = { repository: REPO, token: "t0ken", pr: "468" };
    const lines: string[] = [];
    await expect(
      startCleanup({
        ...input,
        fetchImpl: fakeGitHub({ dispatchStatus: 404 }).fetchImpl,
        log: (line) => lines.push(line),
      }),
    ).resolves.toBe(false);
    expect(lines[0]).toMatch(/^::warning title=.*#468 stay/);
    await expect(
      startCleanup({
        ...input,
        fetchImpl: fakeGitHub({ dispatchStatus: 403 }).fetchImpl,
      }),
    ).rejects.toThrow(/dispatches answered 403/);
    await expect(startCleanup({ ...input, pr: "" })).rejects.toThrow(
      /not a pull request number/,
    );
  });

  it("finds the branch's open pull requests in this repository only", async () => {
    const urls: string[] = [];
    const { fetchImpl } = fakeGitHub({
      pulls: [
        { number: 120, head: { repo: { full_name: REPO } } },
        { number: 113, head: { repo: { full_name: REPO } } },
        // GitHub filters by owner already; a stray fork entry is still ignored.
        { number: 7, head: { repo: { full_name: "someone/bascik" } } },
      ],
    });
    const found = await findOpenPullRequests({
      repository: REPO,
      branch: "feature/book club",
      token: "t0ken",
      fetchImpl: ((url: string, init?: RequestInit) => {
        urls.push(url);
        return fetchImpl(url, init);
      }) as typeof fetch,
    });
    expect(found).toEqual([113, 120]);
    const { searchParams } = new URL(urls[0]);
    expect(searchParams.get("head")).toBe("bascikdev:feature/book club");
    expect(searchParams.get("state")).toBe("open");
  });

  it("refuses an address that is production or another project, a bad commit and a missing time", async () => {
    for (const [name, urls] of Object.entries({
      NETLIFY_PREVIEW_URL: [
        "https://netlify-adapter.bascik.dev",
        "https://bascik-netlify-adapter.netlify.app",
        "https://pr-1--some-other-site.netlify.app",
        "http://pr-1--bascik-netlify-adapter.netlify.app",
      ],
      DOCS_PREVIEW_URL: [
        "https://bascik.dev",
        "http://pr-1-bascik.x.workers.dev",
      ],
      SHOP_PREVIEW_URL: [
        "https://shop.bascik.dev",
        "https://bascik-shop-production.x.workers.dev",
      ],
    }))
      for (const url of urls)
        await expect(
          run(
            { ...ci, [name]: url },
            { ...quiet, fetchImpl: fakeGitHub().fetchImpl },
          ),
          url,
        ).rejects.toThrow(/is not a preview of/);
    await expect(run({ ...ci, SHA: "main" }, quiet)).rejects.toThrow(/SHA/);
    await expect(run({ ...ci, BRANCH: "" }, quiet)).rejects.toThrow(/BRANCH/);
    await expect(run({ ...ci, DOCS_DEPLOYED_AT: "" }, quiet)).rejects.toThrow(
      /not a time/,
    );
    expect(() =>
      previewRows({
        sha: A,
        previews: [
          {
            label: "Docs",
            worker: "bascik",
            url: "https://x|y",
            paths: ["/"],
            deployedAt: ci.DOCS_DEPLOYED_AT,
          },
        ],
      }),
    ).toThrow(/https/);
    expect(() => commentBody([])).toThrow(/no Preview/);
  });

  it("fails on an API error without printing the token", async () => {
    const denied = (async () =>
      new Response("{}", { status: 403 })) as typeof fetch;
    const input = {
      repository: REPO,
      issue: 468,
      token: "t0ken",
      change: () => "x",
    };
    const error = await updateComment({ ...input, fetchImpl: denied }).catch(
      (caught: Error) => caught,
    );
    expect(String(error)).toMatch(/GET .*comments answered 403/);
    expect(String(error)).not.toContain("t0ken");
    await expect(updateComment({ ...input, token: "" })).rejects.toThrow(
      /GITHUB_TOKEN/,
    );
    await expect(updateComment({ ...input, issue: NaN })).rejects.toThrow(
      /pull request number/,
    );
    await expect(
      updateComment({ ...input, repository: "bascik" }),
    ).rejects.toThrow(/owner\/name/);
  });

  it("lists template rows by name after the sites, and refuses a foreign row", () => {
    const row = (slug: string) => ({
      label: `Template: ${slug} (branch preview)`,
      worker: `bascik-template-${slug}-preview`,
      url: `https://pr-295-bascik-template-${slug}-preview.example.workers.dev`,
      paths: ["/", "/x"],
      deployedAt: "2026-12-26T16:44:10Z",
    });
    const dir = mkdtempSync(join(tmpdir(), "bascik-template-previews-"));
    try {
      expect(templatePreviews(undefined)).toEqual([]);
      expect(templatePreviews(join(dir, "missing"))).toEqual([]);
      for (const slug of ["shop", "blog"])
        writeFileSync(join(dir, `${slug}.json`), JSON.stringify(row(slug)));
      const rows = previewRows({ sha: A, previews: templatePreviews(dir) });
      const docs = parseRows(oldComment()).slice(0, 1);
      expect(mergeRows(rows, docs).map(({ label }) => label)).toEqual([
        DOCS,
        "Template: blog (branch preview)",
        "Template: shop (branch preview)",
      ]);
      expect(rows[1].links).toContain(
        "[/x](https://pr-295-bascik-template-shop-preview.example.workers.dev/x)",
      );
      for (const bad of [
        { ...row("docs"), worker: "bascik-template-docs" },
        { ...row("docs"), url: "https://pr-1-bascik.example.workers.dev" },
        { ...row("docs"), label: "Template: shop (branch preview)" },
        { ...row("docs"), paths: ["javascript:alert(1)"] },
        { ...row("docs"), deployedAt: undefined },
      ]) {
        writeFileSync(join(dir, "docs.json"), JSON.stringify(bad));
        expect(() => templatePreviews(dir), JSON.stringify(bad)).toThrow(
          /not a template Preview row/,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("several workflows writing the one comment", () => {
  const template = {
    ...base,
    SHA: B,
    DOCS_PREVIEW_URL: "https://pr-468-bascik.example.workers.dev",
    DOCS_DEPLOYED_AT: "2026-12-26T19:00:00Z",
  };

  /**
   * Runs the writers against one fake GitHub, letting one request through at a
   * time in the given order of writers, and tells which writers could go next
   * at each step, so a caller can walk every order there is.
   */
  async function interleave(envs: (typeof base)[], order: readonly number[]) {
    const github = fakeGitHub();
    const waiting = new Map<number, () => void>();
    let running = envs.length;
    let settle: () => void = () => {};
    const check = () => {
      if (waiting.size === running) settle();
    };
    const writers = envs.map((env, index) =>
      run(env, {
        ...quiet,
        fetchImpl: (async (url: string, init?: RequestInit) => {
          await new Promise<void>((go) => {
            waiting.set(index, go);
            check();
          });
          return github.fetchImpl(url, init);
        }) as typeof fetch,
      }).finally(() => {
        running--;
        check();
      }),
    );
    const choices: number[][] = [];
    for (let step = 0; ; step++) {
      await new Promise<void>((resolve) => {
        settle = resolve;
        check();
      });
      if (running === 0) break;
      const ready = [...waiting.keys()].sort();
      choices.push(ready);
      const next = order[step] ?? ready[0];
      const go = waiting.get(next)!;
      waiting.delete(next);
      settle = () => {};
      go();
    }
    await Promise.all(writers);
    return { comments: github.comments, choices };
  }

  /** Every order in which the writers' requests can reach GitHub. */
  async function everyOrder(envs: (typeof base)[]) {
    const ends: IssueComment[][] = [];
    const pending: number[][] = [[]];
    while (pending.length) {
      const order = pending.pop()!;
      const { comments, choices } = await interleave(envs, order);
      ends.push(comments);
      for (let step = order.length; step < choices.length; step++)
        for (const other of choices[step].slice(1))
          pending.push([
            ...order,
            ...choices.slice(order.length, step).map(([first]) => first),
            other,
          ]);
    }
    return ends;
  }

  it("would lose rows or post twice if two ran at once, which is why they share a concurrency group", async () => {
    const ends = await everyOrder([ci, shop]);
    // 3 requests each: find the pull request, read the comments, write.
    expect(ends).toHaveLength(20);
    expect(ends.some((comments) => comments.length === 2)).toBe(true);
    const three = await everyOrder([ci, shop, template]);
    expect(three).toHaveLength(1680);
    expect(three.some((comments) => comments.length === 3)).toBe(true);
  }, 60_000);

  it("keeps every row in one comment in whatever order GitHub lets them in, the first comment included", async () => {
    const orders = [
      [ci, shop],
      [shop, ci],
      [ci, shop, template],
      [ci, template, shop],
      [shop, ci, template],
      [shop, template, ci],
      [template, ci, shop],
      [template, shop, ci],
    ];
    for (const order of orders) {
      const github = fakeGitHub();
      for (const env of order)
        await run(env, { ...quiet, fetchImpl: github.fetchImpl });
      expect(github.comments).toHaveLength(1);
      const rows = table(github.comments[0].body);
      expect(Object.keys(rows)).toEqual([DOCS, DEMO, NETLIFY, SHOP]);
      // The newest deploy of a site wins, whichever wrote last.
      expect(rows[DOCS].updated).toBe(
        order.includes(template) ? "2026-12-26 19:00" : "2026-12-26 16:44",
      );
    }
  });

  it("gives every job that writes the comment the same group, which drops no waiting job", () => {
    const groups = [];
    for (const file of ["ci", "shop", "preview-cleanup"]) {
      const text = readFileSync(
        join(repoDir, `.github/workflows/${file}.yml`),
        "utf8",
      );
      for (const job of text.split(/^ {2}(?=[\w-]+:$)/m))
        if (
          /preview-comment\.mjs(?: removed)?$/m.test(
            job.replace(/^ *#.*$/gm, ""),
          )
        )
          groups.push([
            file,
            /^ {4}concurrency:\n {6}group: (.*)\n {6}queue: (.*)$/m
              .exec(job)
              ?.slice(1),
            /pull-requests: write/.test(job),
          ]);
    }
    expect(groups).toEqual([
      ["ci", ["preview-comment", "max"], true],
      ["shop", ["preview-comment", "max"], true],
      ["preview-cleanup", ["preview-comment", "max"], true],
    ]);
  });
});

describe("the comment of a closed pull request", () => {
  const at = "2026-12-27T09:30:00.000Z";
  const removed = (
    failed: { pr?: string; site: string }[] = [],
    time = at,
  ) => ({
    ...base,
    RUN_URL: "https://github.com/bascikdev/bascik/actions/runs/3",
    CLEANUP_RESULT: JSON.stringify({ prs: ["468"], at: time, failed }),
  });
  async function written() {
    const github = fakeGitHub();
    await run(ci, { ...quiet, fetchImpl: github.fetchImpl });
    await run(shop, { ...quiet, fetchImpl: github.fetchImpl });
    return github.comments;
  }

  it("says that the previews were removed, what stays, and what a reopening does", async () => {
    const github = fakeGitHub({ comments: await written(), state: "closed" });
    await runRemoved(removed(), { ...quiet, fetchImpl: github.fetchImpl });
    const { body } = github.comments[0];
    expect(body).toContain(
      "This pull request is closed and its previews were removed. If it is reopened, each site comes back with its next deploy. What stays: the Stripe test payments and unconfirmed Printful drafts that test orders made.",
    );
    expect(body).not.toMatch(/workers\.dev|netlify\.app/);
    for (const row of Object.values(table(body)))
      expect(row).toMatchObject({
        links: "Removed",
        updated: "2026-12-27 09:30",
      });
    expect(table(body)[DOCS].commit).toContain("a18dc30c0123");
  });

  it("changes nothing when the cleanup runs twice", async () => {
    const github = fakeGitHub({ comments: await written(), state: "closed" });
    await runRemoved(removed(), { ...quiet, fetchImpl: github.fetchImpl });
    const writes = github.writes().length;
    await runRemoved(removed([], "2026-12-28T09:30:00.000Z"), {
      ...quiet,
      fetchImpl: github.fetchImpl,
    });
    expect(github.writes()).toHaveLength(writes);
  });

  it("names a site whose removal did not finish and the command for it, then marks it when a later run could", async () => {
    const github = fakeGitHub({ comments: await written(), state: "closed" });
    await runRemoved(
      removed([
        { pr: "468", site: "shop" },
        // A list that could not be read may hide things of any pull request.
        { site: "bascik-template-blog-preview" },
        { pr: "46", site: "bascik" },
      ]),
      { ...quiet, fetchImpl: github.fetchImpl },
    );
    const { body } = github.comments[0];
    expect(body).toContain(
      "The removal of its previews did not finish for: Shop (test shop), bascik-template-blog-preview. The [cleanup run](https://github.com/bascikdev/bascik/actions/runs/3) says why. To try again: `gh workflow run preview-cleanup.yml --ref main -f pr=468`.",
    );
    // The daily run does not find everything, so nothing is promised of it.
    expect(body).not.toMatch(/every day|were removed/);
    // No link: the shop's Worker may be gone although its database is not.
    expect(table(body)[SHOP].links).toBe("Removal not finished");
    expect(body).not.toContain("https://bascik-shop-pr-468.");
    expect(table(body)[DOCS].links).toBe("Removed");
    await runRemoved(removed(), { ...quiet, fetchImpl: github.fetchImpl });
    expect(table(github.comments[0].body)[SHOP].links).toBe("Removed");
    expect(github.comments[0].body).not.toContain("not finish");
  });

  it("names what has no row of its own: deployment records, or a list that could not be read", async () => {
    for (const failure of [
      { pr: "468", site: "GitHub deployment records" },
      { site: "bascik-template-blog-preview" },
    ]) {
      const github = fakeGitHub({ comments: await written(), state: "closed" });
      await runRemoved(removed([failure]), {
        ...quiet,
        fetchImpl: github.fetchImpl,
      });
      const { body } = github.comments[0];
      expect(body).toContain(`did not finish for: ${failure.site}. The`);
      expect(body).toContain("-f pr=468`");
      for (const row of Object.values(table(body)))
        expect(row.links).toBe("Removed");
    }
  });

  it("keeps the links of a row that was deployed after the cleanup", async () => {
    const github = fakeGitHub({ comments: await written(), state: "closed" });
    const before = table(github.comments[0].body);
    // Between the docs' 16:44 and the shop's 17:11.
    await runRemoved(removed([], "2026-12-26T17:00:00.000Z"), {
      ...quiet,
      fetchImpl: github.fetchImpl,
    });
    const after = table(github.comments[0].body);
    expect(after[DOCS].links).toBe("Removed");
    expect(after[SHOP]).toEqual(before[SHOP]);
  });

  it("writes no comment where there was none, and leaves one of a reopened pull request alone", async () => {
    const none = fakeGitHub({ state: "closed" });
    await runRemoved(removed(), { ...quiet, fetchImpl: none.fetchImpl });
    expect(none.writes()).toEqual([]);
    const reopened = fakeGitHub({ comments: await written(), state: "open" });
    await runRemoved(removed(), { ...quiet, fetchImpl: reopened.fetchImpl });
    expect(reopened.writes()).toEqual([]);
  });

  it("shows new rows again after a reopening and a push, and keeps the others as removed", async () => {
    const github = fakeGitHub({ comments: await written(), state: "closed" });
    await runRemoved(removed(), { ...quiet, fetchImpl: github.fetchImpl });
    await run(
      { ...shop, SHA: B, SHOP_DEPLOYED_AT: "2026-12-27T11:00:00Z" },
      { ...quiet, fetchImpl: github.fetchImpl },
    );
    const rows = table(github.comments[0].body);
    expect(rows[SHOP].links).toContain("https://bascik-shop-pr-468.");
    expect(rows[DOCS].links).toBe("Removed");
    expect(github.comments[0].body).not.toContain("is closed");
  });
});
