/**
 * After a tool changes the project, its answer says what the review finds on
 * a page the change reached, so the agent learns of a defect without having
 * to remember to ask, and fixes it before the person looks.
 *
 * The rules:
 * - One page is reviewed per change: of the pages the first file written
 *   reaches (`pagesOf`: a page file is that page; a component's file is
 *   every page using it), the home page (`index.html`) when it is one of
 *   them, else the first by name. A template (blog/[slug]/index.html) makes
 *   many pages and review_page takes one plain page, so it is never the one
 *   reviewed, and the answer says to open a page it makes. The other pages the change reaches are
 *   named as not checked. One review, whatever the change, is
 *   what keeps the cost flat (measured in the README, "Checked after every
 *   change").
 * - The review is of a build made after the change, not an older one:
 *   the page's build version (the number Bascik's dev server stamps on each
 *   compiled page) is read just before each file is written, and the review
 *   starts only once the served page has another than the last one read.
 *   If it has not changed after REBUILD_WAIT_MS, nothing is reviewed and
 *   the answer says so. A change of several files (a new component and the
 *   page that uses it) may be built once per file, and the dev server does
 *   not say which files a build holds, so the review then also waits for
 *   the version to stay the same for SETTLE_MS. What this cannot tell: a
 *   build of the same page that another change (an editor's save, another
 *   agent's call) started just before this one and that finishes after it
 *   counts as this change's build. Bascik's dev server does not say which
 *   sources a build holds; until it does, that window stays.
 * - A read of the version that fails (the dev server did not answer) is
 *   not "no build yet": the page is then not checked.
 * - A change is never undone or failed by its check. Whatever stops the
 *   check (the canvas is not running, the page did not rebuild, no browser)
 *   is said in one line that starts "Not checked", with what to do.
 * - A change that reaches no page (a new component no page uses yet, a
 *   shared script) is not checked and its answer is left as it is.
 * - A tool that writes nothing pays nothing: the first read happens at the
 *   first write.
 */
import { readFile } from "node:fs/promises";
import { pagesOf } from "./changes.ts";
import { isTemplate } from "./page-order.ts";
import {
  routeOf,
  serverFile,
  watchingWrites,
  type Project,
} from "./project.ts";
import { reviewPage, type Review } from "./review/review.ts";

/** How long the dev server has to rebuild the page before the check gives up. */
export const REBUILD_WAIT_MS = 3_000;
/** The most findings an answer lists; the rest are counted. */
export const MAX_LISTED = 10;
const POLL_MS = 50;
/** How long a page's build must stay the same after a change of several files. */
const SETTLE_MS = 200;
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const sleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

/** What a check needs of the world; tests give their own. */
export interface Checker {
  /** The project's dev server, or null when the canvas is not running. */
  url(project: Project): Promise<string | null>;
  /**
   * The build version of the page as served now, or null when it has none.
   * Throws when it cannot be read.
   */
  version(url: string, page: string): Promise<string | null>;
  review(project: Project, page: string, url: string): Promise<Review>;
  waitMs: number;
}

/** Where the project's dev server is, as the running canvas wrote it down, or null. */
export async function runningUrl(project: Project): Promise<string | null> {
  try {
    const { projectUrl: url } = JSON.parse(
      await readFile(serverFile(project), "utf8"),
    ) as { projectUrl?: unknown };
    // The project's dev server listens on 127.0.0.1 behind the studio's
    // gateway (gateway.ts); a canvas before that wrote localhost.
    return typeof url === "string" &&
      /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(url)
      ? url
      : null;
  } catch {
    // No file, or not the studio's: the same answer.
    return null;
  }
}

/**
 * The version on the page's live-reload script (Bascik's
 * `data-bascik-live-reload-version`, a number unique to each compile), or
 * null when the page that is served carries none (no such page yet, or an
 * error page: the site's own not-found page has a version too, and it is not
 * this page's). Throws when the dev server does not answer: a read that
 * failed is not a page without a build.
 */
export async function buildVersion(
  url: string,
  page: string,
): Promise<string | null> {
  const response = await fetch(url + routeOf(page), {
    signal: AbortSignal.timeout(2_000),
  });
  // The not-found page itself answers 404.
  if (response.status !== (page === "404.html" ? 404 : 200)) {
    await response.body?.cancel();
    return null;
  }
  const versions = [
    ...(await response.text()).matchAll(
      /data-bascik-live-reload-version=["']?(\d+)/g,
    ),
  ];
  return versions.at(-1)?.[1] ?? null;
}

export const CHECKER: Checker = {
  url: runningUrl,
  version: buildVersion,
  review: (project, page, url) =>
    reviewPage(project, page, url, { screenshots: false }),
  waitMs: REBUILD_WAIT_MS,
};

/** The review as a few lines for a change's answer. O(findings listed). */
export function findingsNote(review: Review): string {
  const lines = [`Checked ${review.page} after this change: ${review.summary}`];
  for (const finding of review.findings.slice(0, MAX_LISTED)) {
    lines.push(
      `- ${finding.status ? `[${finding.status}] ` : ""}${finding.rule}, widths ${finding.widths}: ${finding.fact} (${finding.at ?? "no source position"}; ${finding.scope})`,
    );
  }
  const more =
    review.findings.length - Math.min(review.findings.length, MAX_LISTED);
  if (more + review.more.count > 0) {
    lines.push(
      `- and ${more + review.more.count} more: review_page lists them.`,
    );
  }
  if (review.findings.length > 0) {
    lines.push(
      "Fix each at its source before saying it is done. review_page gives each rule's meaning and the screenshots.",
    );
  }
  return lines.join("\n");
}

const list = (pages: readonly string[]): string =>
  pages.length > 5
    ? `${pages.slice(0, 5).join(", ")} and ${pages.length - 5} more`
    : pages.join(", ");

/**
 * Run a tool's change, and return what to add to its answer: the findings
 * for one page it changed, or why none was checked, or null when the change
 * reached no page.
 */
export async function checked<T>(
  project: Project,
  run: () => Promise<T>,
  checker: Checker = CHECKER,
): Promise<{ value: T; note: string | null }> {
  const files: string[] = [];
  const seen: {
    url: string | null;
    /** `version` is undefined while the last read before a write failed. */
    first: { page: string; version: string | null | undefined } | null;
  } = { url: null, first: null };
  const value = await watchingWrites(async (path) => {
    files.push(path);
    try {
      if (files.length === 1) seen.url = await checker.url(project);
      if (!seen.url) return;
      if (!seen.first) {
        const reached = (await pagesOf(project, [path])).filter(
          (each) => !isTemplate(each),
        );
        const page = reached.includes("index.html") ? "index.html" : reached[0];
        if (!page) return;
        seen.first = { page, version: undefined };
      }
      // Read again before each later write: the build to wait for is the
      // one after the last.
      seen.first.version = undefined;
      seen.first.version = await checker.version(seen.url, seen.first.page);
    } catch {
      // The write goes on; the answer will say the page was not checked.
    }
  }, run);
  if (files.length === 0) return { value, note: null };
  let pages: string[];
  try {
    pages = await pagesOf(project, files);
  } catch (error) {
    return {
      value,
      note: `Not checked: the pages this changed could not be worked out (${messageOf(error)}). Run review_page on the pages it shows on.`,
    };
  }
  if (pages.length === 0) return { value, note: null };
  const templates = pages.filter(isTemplate);
  pages = pages.filter((page) => !isTemplate(page));
  const openOne =
    templates.length > 0
      ? `${list(templates)} makes many pages, and none of them was checked: list_routes names them, and open_page shows one. Look at one before saying it is done.`
      : "";
  if (pages.length === 0) return { value, note: `Not checked: ${openOne}` };
  const unchecked = (why: string): string =>
    `Not checked: ${why} Run review_page on ${list(pages)} before saying it is done.${openOne && `\n${openOne}`}`;
  const { url, first: target } = seen;
  if (!url) {
    return {
      value,
      note: unchecked(
        "the studio's canvas is not running, so no page was looked at. Start it with bascik-studio.",
      ),
    };
  }
  const before = target?.version;
  if (!target || before === undefined) {
    return {
      value,
      note: unchecked(
        "the page's build could not be read from the dev server before the change, so a build after it could not be told from one before.",
      ),
    };
  }
  const others = pages.filter((page) => page !== target.page);
  const also =
    others.length > 0
      ? `\nAlso changed and not checked: ${list(others)}. Run review_page on them.`
      : "";
  const deadline = Date.now() + checker.waitMs;
  try {
    // A change of several files can be built more than once, and the dev
    // server does not say which change a build holds: wait until the
    // version has stayed the same for SETTLE_MS.
    let settled: string | null = null;
    for (;;) {
      const now = await checker.version(url, target.page);
      const built = now !== null && now !== before;
      if (built && (files.length === 1 || now === settled)) break;
      if (Date.now() >= deadline) {
        return {
          value,
          note: unchecked(
            `the dev server had not finished rebuilding ${target.page} ${checker.waitMs / 1000} s after the change, so the build may have failed: render_page shows its error.`,
          ),
        };
      }
      settled = built ? now : null;
      await sleep(built ? SETTLE_MS : POLL_MS);
    }
    return {
      value,
      note:
        findingsNote(await checker.review(project, target.page, url)) +
        also +
        (openOne && `\n${openOne}`),
    };
  } catch (error) {
    return {
      value,
      note: unchecked(`${messageOf(error).replace(/\.$/, "")}.`),
    };
  }
}
