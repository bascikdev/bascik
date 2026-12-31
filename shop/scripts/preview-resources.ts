/**
 * What a pull request's test shop is made of, and how it is removed: the
 * Worker bascik-shop-pr-<number>, its -db database, its -jobs and -dead
 * queues, and one Stripe sandbox webhook endpoint.
 *
 * Two callers share it: every shop preview deploy first removes the shops of
 * closed pull requests (deploy-preview.ts), and closing a pull request removes
 * its own (.github/scripts/preview-cleanup.mts). The same Cloudflare account
 * holds production shops, so only the exact names above are ever touched.
 */

export const ACCOUNT = "8572c3fcc06b71dbf05fe590e8b3f74e";

export class ProviderError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * One thing that was removed, or could not be: `error` says why. `site` is the
 * hosting resource its row in the pull request's comment names ("shop" for the
 * test shop). A list that could not be read has no `pr`: it may hide things of
 * any pull request.
 */
export interface Outcome {
  site: string;
  name: string;
  pr?: string;
  error?: string;
}

/** Whether this pull request's previews may be removed. */
export type Wanted = (pr: string) => boolean | Promise<boolean>;

/** Removes one thing. A 404 means another run removed it first. */
export async function attempt(
  outcomes: Outcome[],
  thing: Outcome,
  remove: () => Promise<unknown>,
): Promise<void> {
  try {
    await remove();
    outcomes.push(thing);
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 404)
      outcomes.push(thing);
    else
      outcomes.push({
        ...thing,
        error: error instanceof Error ? error.message : String(error),
      });
  }
}

/** The pull request a shop resource belongs to; undefined for any other name. */
export function shopPullRequest(
  name: string,
  suffix: "" | "-db" | "-jobs" | "-dead",
): string | undefined {
  const match = /^bascik-shop-pr-([1-9]\d*)(-db|-jobs|-dead)?$/.exec(name);
  return match && (match[2] ?? "") === suffix ? match[1] : undefined;
}

export async function request<T>(
  url: string,
  token: string,
  data?: unknown,
  method?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const form = data instanceof URLSearchParams;
  const response = await fetchImpl(url, {
    method: method ?? (data === undefined ? "GET" : "POST"),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": form
        ? "application/x-www-form-urlencoded"
        : "application/json",
    },
    body: data === undefined ? undefined : form ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(30_000),
  });
  const { hostname, pathname } = new URL(url);
  const text = await response.text();
  if (!response.ok)
    throw new ProviderError(
      `Preview provider request failed: ${hostname}${pathname} HTTP ${response.status}${providerReason(hostname, text)}`,
      response.status,
    );
  // Some deletes answer with no body.
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Stripe's or Cloudflare's own one-line reason for a refused request, so a
 * failed run says why (Stripe answers `error`, Cloudflare `errors[]`).
 */
function providerReason(host: string, text: string): string {
  if (host !== "api.stripe.com" && host !== "api.cloudflare.com") return "";
  try {
    const body = JSON.parse(text) as {
      error?: { code?: string; message?: string };
      errors?: { code?: number; message?: string }[];
    };
    const reason = [body.error, ...(body.errors ?? [])]
      .flatMap((entry) => (entry ? [entry.code, entry.message] : []))
      .filter((part) => part !== undefined && part !== "")
      .join(": ");
    return reason ? ` (${reason.slice(0, 300)})` : "";
  } catch {
    return "";
  }
}

export function cloudflare(token: string, fetchImpl?: typeof fetch) {
  async function cf<T>(
    path: string,
    data?: unknown,
    method?: string,
  ): Promise<T> {
    const response = await request<{ success?: boolean; result: T }>(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/${path}`,
      token,
      data,
      method,
      fetchImpl,
    );
    // A delete may answer with no body; any other answer says success.
    if (response.success !== true && method !== "DELETE")
      throw new Error(`Cloudflare preview operation failed: ${path}`);
    if (response.success === false)
      throw new Error(`Cloudflare preview cleanup failed: ${path}`);
    return response.result;
  }
  // Every open pull request's preview has its own database and two queues, so
  // the account holds more than one page of each: read every page, or an
  // existing queue looks missing and creating it again answers HTTP 409.
  async function list<T>(path: string): Promise<T[]> {
    const found: T[] = [];
    for (let page = 1; ; ++page) {
      const batch = await cf<T[]>(`${path}?per_page=100&page=${page}`);
      found.push(...batch);
      if (batch.length < 100) return found;
      if (page === 100)
        throw new Error(`Incomplete Cloudflare pagination: ${path}`);
    }
  }
  const remove = (path: string) => cf<unknown>(path, undefined, "DELETE");
  return { cf, list, remove };
}

export interface PreviewWebhook {
  id: string;
  livemode: boolean;
  metadata: Record<string, string>;
  url: string;
}

/** The Stripe sandbox endpoints the previews made. A live key is refused. */
export function stripeSandbox(key: string, fetchImpl?: typeof fetch) {
  if (!key.startsWith("sk_test_"))
    throw new Error("Preview requires a Stripe sandbox key.");
  const endpoints = "https://api.stripe.com/v1/webhook_endpoints";
  async function webhooks(): Promise<PreviewWebhook[]> {
    const found: PreviewWebhook[] = [];
    for (let starting_after = ""; ;) {
      const page = await request<{ data: PreviewWebhook[]; has_more: boolean }>(
        `${endpoints}?limit=100${starting_after ? `&starting_after=${starting_after}` : ""}`,
        key,
        undefined,
        undefined,
        fetchImpl,
      );
      for (const entry of page.data)
        if (
          entry.livemode === false &&
          entry.metadata.app === "bascik-shop-preview"
        )
          found.push(entry);
      if (!page.has_more) return found;
      if (!page.data.length)
        throw new Error("Incomplete Stripe webhook pagination.");
      starting_after = page.data.at(-1)!.id;
    }
  }
  const remove = (id: string) =>
    request(`${endpoints}/${id}`, key, undefined, "DELETE", fetchImpl);
  return { webhooks, remove };
}

/**
 * Removes the test shops of the pull requests `wanted` names. One failure
 * never stops the rest. Cloudflare refuses to delete a Worker that consumes a
 * queue (10064), a queue a Worker binds (11005), and a dead-letter queue a
 * consumer names (11005), so the queue consumers go first, then the Worker,
 * then its queues and database.
 */
export async function removeShops({
  cfToken,
  stripeKey,
  wanted,
  fetchImpl,
}: {
  cfToken: string;
  stripeKey: string;
  wanted: Wanted;
  fetchImpl?: typeof fetch;
}): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  const { cf, list, remove } = cloudflare(cfToken, fetchImpl);
  /** The listed things of wanted pull requests, each with its number. */
  async function owned<T>(
    what: string,
    read: () => Promise<T[]>,
    owner: (entry: T) => string | undefined,
  ): Promise<{ entry: T; pr: string }[]> {
    try {
      const found = [];
      for (const entry of await read()) {
        const pr = owner(entry);
        if (pr !== undefined && (await wanted(pr))) found.push({ entry, pr });
      }
      return found;
    } catch (error) {
      outcomes.push({
        site: "shop",
        name: `the list of ${what}`,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  const queues = await owned(
    "queues",
    () => list<{ queue_id: string; queue_name: string }>("queues"),
    ({ queue_name }) =>
      shopPullRequest(queue_name, "-jobs") ??
      shopPullRequest(queue_name, "-dead"),
  );
  for (const { entry: queue, pr } of queues) {
    const consumers = await owned(
      `consumers of ${queue.queue_name}`,
      () => cf<{ consumer_id: string }[]>(`queues/${queue.queue_id}/consumers`),
      () => pr,
    );
    for (const { entry } of consumers)
      await attempt(
        outcomes,
        { site: "shop", name: `consumer of ${queue.queue_name}`, pr },
        () => remove(`queues/${queue.queue_id}/consumers/${entry.consumer_id}`),
      );
  }
  const workers = await owned(
    "Workers",
    () => cf<{ id: string }[]>("workers/scripts"),
    ({ id }) => shopPullRequest(id, ""),
  );
  for (const { entry, pr } of workers)
    await attempt(outcomes, { site: "shop", name: entry.id, pr }, () =>
      remove(`workers/scripts/${entry.id}?force=true`),
    );
  for (const { entry, pr } of queues)
    await attempt(outcomes, { site: "shop", name: entry.queue_name, pr }, () =>
      remove(`queues/${entry.queue_id}`),
    );
  const databases = await owned(
    "databases",
    () => list<{ name: string; uuid: string }>("d1/database"),
    ({ name }) => shopPullRequest(name, "-db"),
  );
  for (const { entry, pr } of databases)
    await attempt(outcomes, { site: "shop", name: entry.name, pr }, () =>
      remove(`d1/database/${entry.uuid}`),
    );
  const webhooks = await owned(
    "Stripe webhooks",
    async () => stripeSandbox(stripeKey, fetchImpl).webhooks(),
    ({ metadata }) =>
      /^[1-9]\d*$/.test(metadata.pr ?? "") ? metadata.pr : undefined,
  );
  for (const { entry, pr } of webhooks)
    await attempt(
      outcomes,
      { site: "shop", name: `Stripe webhook ${entry.id}`, pr },
      () => stripeSandbox(stripeKey, fetchImpl).remove(entry.id),
    );
  return outcomes;
}
