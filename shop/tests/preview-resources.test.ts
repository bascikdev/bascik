import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  attempt,
  ProviderError,
  removeShops,
  shopPullRequest,
  stripeSandbox,
  type Outcome,
} from "../scripts/preview-resources.ts";
import {
  fakeProviders,
  join,
  neighbors,
  shopOf,
  type FakeState,
} from "./fake-providers.ts";

const keys = { cfToken: "cloudflare", stripeKey: "sk_test_books" };
const errors = (outcomes: Outcome[]) =>
  outcomes.filter(({ error }) => error).map(({ name }) => name);

test("removes the whole shop of one pull request and nothing beside it", async () => {
  const kept = join(neighbors, shopOf(46), shopOf(4680));
  const state = join(shopOf(468), structuredClone(kept));
  const { fetchImpl } = fakeProviders(state);
  const outcomes = await removeShops({
    ...keys,
    wanted: (pr) => pr === "468",
    fetchImpl,
  });
  expect(errors(outcomes)).toEqual([]);
  // The fake refuses the orders Cloudflare refuses, so this order works.
  expect(outcomes.map(({ name }) => name)).toEqual([
    "consumer of bascik-shop-pr-468-jobs",
    "bascik-shop-pr-468",
    "bascik-shop-pr-468-dead",
    "bascik-shop-pr-468-jobs",
    "bascik-shop-pr-468-db",
    "Stripe webhook we_468",
  ]);
  expect(outcomes.every(({ pr }) => pr === "468")).toBe(true);
  expect(state).toEqual(kept);
});

test("a second run finds nothing to remove", async () => {
  const state = shopOf(468);
  const { fetchImpl, requests } = fakeProviders(state);
  const input = { ...keys, wanted: (pr: string) => pr === "468", fetchImpl };
  await removeShops(input);
  requests.length = 0;
  await expect(removeShops(input)).resolves.toEqual([]);
  expect(requests.some((request) => request.startsWith("DELETE"))).toBe(false);
});

test("never takes a name that only looks like a shop's", () => {
  expect(shopPullRequest("bascik-shop-pr-12", "")).toBe("12");
  expect(shopPullRequest("bascik-shop-pr-12-db", "-db")).toBe("12");
  // A Worker named like a database is not this script's.
  expect(shopPullRequest("bascik-shop-pr-12-db", "")).toBeUndefined();
  for (const name of [
    "bascik-shop",
    "bascik-shop-production",
    "bascik-shop-pr-12-other",
    "x-bascik-shop-pr-12",
    "bascik-shop-pr-12\n",
    "bascik-shop-pr-012",
    "Bascik-shop-pr-12",
    "bascik-docs-pr-12",
  ])
    expect(shopPullRequest(name, ""), name).toBeUndefined();
});

test("finds a shop behind more than one page of databases, queues and webhooks", async () => {
  const many: FakeState = join(
    ...Array.from({ length: 120 }, (_, index) => shopOf(1000 + index)),
    shopOf(468),
  );
  const { fetchImpl } = fakeProviders(many);
  await removeShops({ ...keys, wanted: (pr) => pr === "468", fetchImpl });
  expect(JSON.stringify(many)).not.toContain("468");
  expect(many.databases).toHaveLength(120);
  expect(many.webhooks).toHaveLength(120);
});

test("one failure stops nothing else and is named", async () => {
  const state = shopOf(468);
  const { fetchImpl } = fakeProviders(state, {
    broken: (request) =>
      request.startsWith("DELETE") && request.includes("/d1/database/"),
  });
  const outcomes = await removeShops({
    ...keys,
    wanted: () => true,
    fetchImpl,
  });
  expect(errors(outcomes)).toEqual(["bascik-shop-pr-468-db"]);
  expect(state).toEqual({
    ...shopOf(468),
    scripts: [],
    queues: [],
    consumed: [],
    webhooks: [],
  });
});

test("a delete Cloudflare answers with HTTP 200 and success: false counts as a failure", async () => {
  const { fetchImpl } = fakeProviders(shopOf(468));
  const outcomes = await removeShops({
    ...keys,
    wanted: () => true,
    fetchImpl: (async (input: string, init?: RequestInit) =>
      init?.method === "DELETE" && input.includes("/d1/database/")
        ? new Response(JSON.stringify({ success: false, result: null }))
        : fetchImpl(input, init)) as typeof fetch,
  });
  expect(errors(outcomes)).toEqual(["bascik-shop-pr-468-db"]);
});

test("names every list it could not read when all providers answer errors", async () => {
  const { fetchImpl, requests } = fakeProviders(shopOf(468), {
    broken: () => true,
  });
  const outcomes = await removeShops({
    ...keys,
    wanted: () => true,
    fetchImpl,
  });
  expect(errors(outcomes)).toEqual([
    "the list of queues",
    "the list of Workers",
    "the list of databases",
    "the list of Stripe webhooks",
  ]);
  expect(requests.some((request) => request.startsWith("DELETE"))).toBe(false);
});

test("a live Stripe key is refused before any request, and a live endpoint is never listed", async () => {
  const state = join(shopOf(468));
  const { fetchImpl, requests } = fakeProviders(state);
  const outcomes = await removeShops({
    cfToken: "cloudflare",
    stripeKey: "sk_live_books",
    wanted: () => true,
    fetchImpl,
  });
  expect(errors(outcomes)).toEqual(["the list of Stripe webhooks"]);
  expect(requests.some((request) => request.includes("stripe"))).toBe(false);

  const live = shopOf(468);
  live.webhooks[0].livemode = true;
  await expect(
    stripeSandbox("sk_test_books", fakeProviders(live).fetchImpl).webhooks(),
  ).resolves.toEqual([]);
});

test("a thing another run removed first counts as removed; a refusal keeps the provider's reason", async () => {
  const outcomes: Outcome[] = [];
  const thing = { site: "shop", name: "we_1" };
  await attempt(outcomes, thing, async () => {
    throw new ProviderError("gone", 404);
  });
  expect(outcomes).toEqual([thing]);

  const refused = await removeShops({
    ...keys,
    wanted: () => true,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 10064, message: "consumes a queue" }],
        }),
        { status: 409 },
      )) as typeof fetch,
  });
  expect(refused[0].error).toMatch(/HTTP 409 \(10064: consumes a queue\)$/);
});

test("a preview deploy removes the shops of pull requests that are not open before it makes its own", () => {
  // The safety net for a closing that removed nothing, and Stripe refuses a
  // seventeenth endpoint. The rules themselves are tested above.
  const deploy = readFileSync("scripts/deploy-preview.ts", "utf8");
  const order = [
    "pulls?state=open&per_page=100",
    "if (!openPulls.has(String(pr)))",
    "await removeShops({",
    "wanted: (number) => !openPulls.has(number)",
    'await cf<{ name: string; uuid: string }>("d1/database", {',
    '"metadata[app]": "bascik-shop-preview"',
  ].map((text) => deploy.indexOf(text));
  expect(order.every((index) => index > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // A leftover that cannot be removed warns, escaped as a workflow command value.
  expect(deploy).toContain("::warning title=Shop preview cleanup::");
  expect(deploy).toContain('.replaceAll("\\n", "%0A")');
  // Every page, or an existing queue looks missing (HTTP 409).
  expect(deploy).toContain(
    'cfList<{ name: string; uuid: string }>("d1/database")',
  );
  expect(deploy).toContain('cfList<{ queue_name: string }>("queues")');
});

test("the deploy leaves the comment to the job after it, and tells it the pull request first", () => {
  const deploy = readFileSync("scripts/deploy-preview.ts", "utf8");
  expect(deploy).not.toMatch(/"gh"|pr.*comment"/);
  const at = (text: string) => {
    const index = deploy.indexOf(text);
    expect(index, text).toBeGreaterThan(-1);
    return index;
  };
  // Before anything is made, so a half-made shop is found when its pull
  // request closed; the address only once the new code is up.
  expect(at("await output(`pr=${pr}\\n`)")).toBeLessThan(
    at("await removeShops({"),
  );
  expect(at('wrangler("deploy", "--secrets-file"')).toBeLessThan(
    at("url=${origin}\\ndeployed-at="),
  );
  expect(at("url=${origin}\\ndeployed-at=")).toBeLessThan(
    at("Preview smoke check failed"),
  );

  const workflow = readFileSync("../.github/workflows/shop.yml", "utf8");
  const [, job, comment] = workflow
    .split("  deploy-sandbox:")[0]
    .split(/^ {2}(?:deploy-preview|preview-comment):\n/m);
  // The secrets without a deployment record on every push.
  expect(job).toContain(
    "environment:\n      name: shop-preview\n      deployment: false\n",
  );
  expect(job).not.toContain("pull-requests: write");
  for (const output of [
    "pr: ${{ steps.deploy.outputs.pr }}",
    "preview-url: ${{ steps.deploy.outputs.url }}",
    "deployed-at: ${{ steps.deploy.outputs.deployed-at }}",
  ])
    expect(job).toContain(output);
  expect(comment).toContain("needs: deploy-preview\n");
  expect(comment).toContain(
    `if: "!cancelled() && needs.deploy-preview.outputs.pr != ''"`,
  );
  expect(comment).not.toMatch(/secrets\.|environment:/);
});
