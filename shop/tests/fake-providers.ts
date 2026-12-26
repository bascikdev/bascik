/**
 * Cloudflare and Stripe as the preview cleanup sees them, kept in memory: a
 * delete takes the thing away, Cloudflare refuses the orders it refuses in
 * reality, and lists come in pages. Any other request fails the test, so
 * nothing here ever asks the internet. Also used by
 * pkg/e2e/scripts/preview-cleanup.test.ts.
 */
import { ACCOUNT } from "../scripts/preview-resources.ts";

export interface FakeState {
  scripts: string[];
  queues: string[];
  /** Queues with a consumer: jobs queues, whose dead-letter queue is -dead. */
  consumed: string[];
  databases: string[];
  webhooks: {
    id: string;
    livemode: boolean;
    metadata: Record<string, string>;
    url: string;
  }[];
}

export const shopOf = (pr: number | string): FakeState => ({
  scripts: [`bascik-shop-pr-${pr}`],
  queues: [`bascik-shop-pr-${pr}-dead`, `bascik-shop-pr-${pr}-jobs`],
  consumed: [`bascik-shop-pr-${pr}-jobs`],
  databases: [`bascik-shop-pr-${pr}-db`],
  webhooks: [
    {
      id: `we_${pr}`,
      livemode: false,
      metadata: { app: "bascik-shop-preview", pr: String(pr) },
      url: `https://bascik-shop-pr-${pr}.example.workers.dev/api/webhooks/stripe`,
    },
  ],
});

export const join = (...states: FakeState[]): FakeState => ({
  scripts: states.flatMap(({ scripts }) => scripts),
  queues: states.flatMap(({ queues }) => queues),
  consumed: states.flatMap(({ consumed }) => consumed),
  databases: states.flatMap(({ databases }) => databases),
  webhooks: states.flatMap(({ webhooks }) => webhooks),
});

/** Names that nearly match, and what else lives in the same account. */
export const neighbors: FakeState = {
  scripts: [
    "bascik",
    "bascik-shop-production",
    "bascik-shop-sandbox",
    "bascik-shop-pr-",
    "bascik-shop-pr-0468",
    "bascik-shop-pr-468-other",
    "bascik-shop-pr-468-db",
    "x-bascik-shop-pr-468",
    "bascik-template-shop-preview",
  ],
  queues: [
    "bascik-shop-production-jobs",
    "bascik-shop-pr-468",
    "bascik-shop-pr-468-jobs-old",
  ],
  consumed: ["bascik-shop-production-jobs"],
  databases: [
    "bascik-shop-production-db",
    "bascik-shop-pr-468",
    "bascik-shop-pr-468-db2",
    "bascik-template-shop-preview-db",
  ],
  webhooks: [
    { app: "bascik-shop-production", pr: "468" },
    { app: "another-business", pr: "468" },
    { app: "bascik-shop-preview" },
    { app: "bascik-shop-preview", pr: "468 " },
    {},
  ].map((metadata, index) => ({
    id: `we_kept_${index}`,
    livemode: false,
    metadata: metadata as Record<string, string>,
    url: "https://bascik-shop-pr-468.example.workers.dev/api/webhooks/stripe",
  })),
};

export function fakeProviders(
  state: FakeState,
  { broken = () => false }: { broken?: (request: string) => boolean } = {},
) {
  const requests: string[] = [];
  const answer = (body: unknown, status = 200) =>
    new Response(body === undefined ? "" : JSON.stringify(body), { status });
  const drop = (list: string[], name: string) => {
    const at = list.indexOf(name);
    if (at < 0) return answer({ errors: [{ message: "not found" }] }, 404);
    list.splice(at, 1);
    return answer({ success: true, result: null });
  };
  const refuse = (code: number) =>
    answer({ success: false, errors: [{ code, message: "in use" }] }, 409);
  const cloudflare = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/`;

  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const request = `${method} ${url.hostname}${url.pathname}`;
    requests.push(request);
    if (broken(request)) return answer({}, 500);
    const page = Number(url.searchParams.get("page") ?? 1);
    const paged = (list: unknown[]) =>
      answer({
        success: true,
        result: list.slice((page - 1) * 100, page * 100),
      });

    if (input.startsWith(cloudflare)) {
      const path = url.pathname.split(`/accounts/${ACCOUNT}/`)[1];
      const id = decodeURIComponent(path.split("/")[2] ?? path.split("/")[1]);
      if (path === "workers/scripts")
        return answer({
          success: true,
          result: state.scripts.map((name) => ({ id: name })),
        });
      if (path.startsWith("workers/scripts/") && method === "DELETE")
        return state.consumed.includes(`${id}-jobs`)
          ? refuse(10064)
          : drop(state.scripts, id);
      if (path === "queues")
        return paged(
          state.queues.map((name) => ({ queue_id: name, queue_name: name })),
        );
      if (path.startsWith("queues/")) {
        const queue = path.split("/")[1];
        if (path.endsWith("/consumers"))
          return answer({
            success: true,
            result: state.consumed.includes(queue)
              ? [{ consumer_id: "consumer" }]
              : [],
          });
        if (path.includes("/consumers/")) return drop(state.consumed, queue);
        const shop = queue.replace(/-(?:jobs|dead)$/, "");
        return state.scripts.includes(shop) ||
          state.consumed.includes(`${shop}-jobs`)
          ? refuse(11005)
          : drop(state.queues, queue);
      }
      if (path === "d1/database")
        return paged(state.databases.map((name) => ({ name, uuid: name })));
      if (path.startsWith("d1/database/")) return drop(state.databases, id);
    }
    if (url.origin === "https://api.stripe.com") {
      if (
        !new Headers(init?.headers)
          .get("authorization")
          ?.startsWith("Bearer sk_test_")
      )
        throw new Error("A live Stripe key was used");
      const id = url.pathname.split("/")[3];
      if (!id) {
        const after = url.searchParams.get("starting_after");
        const from =
          state.webhooks.findIndex((webhook) => webhook.id === after) + 1;
        return answer({
          data: state.webhooks.slice(from, from + 100),
          has_more: from + 100 < state.webhooks.length,
        });
      }
      const at = state.webhooks.findIndex((webhook) => webhook.id === id);
      if (at < 0) return answer({ error: { code: "resource_missing" } }, 404);
      state.webhooks.splice(at, 1);
      return answer({ id, deleted: true });
    }
    throw new Error(`Unexpected request: ${request}`);
  }) as typeof fetch;
  return { fetchImpl, requests };
}
