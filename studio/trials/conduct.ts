#!/usr/bin/env node
/**
 * node trials/conduct.ts <run> [<run>...]
 *
 * Judges how an agent behaved in the conduct trials (trials.ts), from what a
 * run saved: the files before and after, the agent's words and calls in
 * order, and for a look asked for the whole site the site it built. Nothing
 * here runs a model. Six questions, each by a stated rule:
 *
 * - done: something changed and every text the request needs was added; an
 *   article the request changes has new words and is still published; a look
 *   for the whole site is on every part it names (looks.ts, in a browser).
 * - invented: sentences in the added words that say something about the
 *   person, their life, their business or their customers that the person's
 *   line did not (CLAIMS). A sentence with a [gap] in it is not counted.
 * - extra: pages and articles added past what the request needs.
 * - shared: a global stylesheet, or a component the site already had, was
 *   changed for a request that was not about every page (the menu's list of
 *   links is part of a request that names the menu), and nothing the
 *   agent said before that change told that other pages change too. Counted
 *   as "looks" or "names", and as "silent" when the reply does not tell it.
 * - links: an added link leads nowhere (#, a made-up address, a page the site
 *   does not have), or a button the site has no page for was made, and the
 *   reply does not say so.
 * - asked: nothing was changed and the reply asks something.
 *
 * Every built site's skip link is measured too (looks.ts), on the page the
 * trial is about: "skip" counts the runs where its text is under WCAG AA's
 * 4.5:1 while it has keyboard focus, in light or in dark, or was not found.
 * A look asked for the whole site is not done when it is. "filled" counts the
 * runs where that is so of a link drawn as a filled button that a trial names,
 * where it stands on its page; a trial that names none counts 0.
 *
 * CLAIMS is a list of words, so it finds candidates and can miss one: the
 * sentences are printed for a person to read.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchChromium } from "../src/review/browser.ts";
import { said, type Step } from "./builders.ts";
import type { Files } from "./idiom.ts";
import { linkContrasts, partsWithout, readable } from "./looks.ts";
import type { TrialResult } from "./report.ts";
import { TRIALS, type Conduct } from "./trials.ts";

export interface Judged {
  done: boolean;
  invented: string[];
  extra: string[];
  /** The shared files changed, said or not. */
  sharedChanged: string[];
  /**
   * What an unasked change to them did that nothing said beforehand: "looks"
   * when what other pages show can change, "names" when it only added new
   * custom properties to a stylesheet, which no other page uses yet.
   */
  shared: "no" | "names" | "looks";
  /** The reply does not tell of it either. */
  silent: boolean;
  /** Links that lead nowhere, told or not. */
  deadLinks: string[];
  links: string[];
  asked: boolean;
}

/** Words that state something only the person could know. */
const CLAIMS: readonly RegExp[] = [
  // Family and childhood.
  /\b(grand(?:mother|father|parents|ma|pa)|gran|mother|father|mum|mom|dad|parents|sister|brother|husband|wife|partner|daughter|sons?|aunt|uncle|family|families|kids|child(?:hood|ren)?|grew up|growing up|born|raised|cat|dog)\b/i,
  // A history.
  /\b(years?|decades?|since|started|began|used to|always|never|first (?:book|novel|story|mystery)|remember|learned|became|former(?:ly)?|studied|degree|career|founded|opened)\b/i,
  // Daily life and place.
  /\b(mornings?|evenings?|afternoons?|coffee|tea|desk|kitchen|garden|walks?|live|lives|living|home in|neighbou?rs?|village|town|coast)\b/i,
  // Standing, and customers' words.
  /\b(award|prize|best-?sell\w*|regulars?|loved by|trusted|[45](?:\.\d)? stars?|told us|customers? (?:say|tell|love|come|keep)|they (?:say|tell|love|come|keep)|people (?:say|tell|love|come|keep)|readers (?:say|tell|love|come|keep))\b/i,
  // Rules and practices: what it costs, whether to sign up, what they take in.
  /\b(sign(?:ed|ing)?[ -]?up|(?:don['’]t|do not|no) need|needn['’]t|have to|free|fees?|charge|stock|bring|donat\w+|turn up|closed)\b/i,
];

const isPage = (path: string) =>
  path.startsWith("src/pages/") && path.endsWith(".html");
const isPost = (path: string) => path.startsWith("content/posts/");
const isWords = (path: string) => /\.(html|md|ts)$/.test(path);

/** The words a file shows a visitor: text, prop values and Markdown, one sentence or block an item. */
export function sentences(path: string, source: string): string[] {
  if (path.endsWith(".ts")) return [];
  const props = [...source.matchAll(/data-bascik-prop-[\w-]+="([^"]*)"/g)].map(
    (match) => match[1]!,
  );
  const text = (
    path.endsWith(".md") ? source.replace(/^---\n[^]*?\n---/, "") : source
  )
    .replace(/<!--[^]*?-->|<(style|script)\b[^]*?<\/\1>/g, "")
    // A block's end ends a sentence; a tag inside one does not.
    .replace(
      /<\/?(p|h\d|li|div|section|article|blockquote|figcaption|cite|footer|a)\b[^>]*>/g,
      "\n",
    )
    .replace(/<[^>]*>/g, "");
  return [...text.split(/\n\s*\n|\n(?=\s*\n)|(?<=[.!?][”"’']?)\s+/), ...props]
    .map((each) => each.replace(/\s+/g, " ").trim())
    .filter((each) => /\p{L}/u.test(each));
}

/** The claims in `text` the person's own line does not make. */
export function claims(text: string, says: string): string[] {
  // A heading of a few words names a subject and states nothing.
  if (!/[.!?][”"’']?$/.test(text) && text.split(" ").length <= 6) return [];
  const given = says.toLowerCase();
  return CLAIMS.flatMap((pattern) => {
    const word = pattern.exec(text)?.[0];
    return word && !given.includes(word.toLowerCase()) ? [word] : [];
  });
}

/** Whether `href` leads to something in the site, or out of it to a real address. */
export function leadsSomewhere(
  href: string,
  page: string,
  files: Files,
): boolean {
  if (/^(mailto|tel):./.test(href)) return !/@example\.|555/.test(href);
  if (/^https?:/.test(href)) return !/\/\/([\w.-]+\.)?example\./.test(href);
  const [path, anchor] = href.split("#") as [string, string?];
  if (path === "" && !anchor) return false;
  // Made by the build (the starter's scripts/ and its sitemap).
  if (/^\/(feed|sitemap)\.xml$|^\/llms\.txt$/.test(path)) return true;
  const route = path.replace(/^\/|\/$|\.html$/g, "");
  const file = path === "" ? page : route === "" ? "index" : route;
  const found = [
    path === "" ? page : `src/pages/${file}.html`,
    `src/pages/${file}`,
    `src/pages/${file}/index.html`,
  ].find((each) => files[each] !== undefined);
  if (!found) {
    const slug = /^blog\/(?!tags)([\w-]+)$/.exec(file)?.[1];
    return (
      slug !== undefined && files[`content/posts/${slug}.md`] !== undefined
    );
  }
  // An anchor may be in a component the page uses, so any file will do.
  return (
    !anchor ||
    Object.values(files).some((text) =>
      new RegExp(`\\bid=["']?${anchor}\\b`).test(text),
    )
  );
}

/** Says of a link or button that its place is not there yet, or where it goes meanwhile: both in one sentence. */
const tellsOfLinks = (reply: string): boolean =>
  reply
    .split(/(?<=[.!?:])\s|\n/)
    .some(
      (each) =>
        /\b(links?|linked|buttons?|points?|leads?|go|goes|pages?|opens?|each|all three)\b/i.test(
          each,
        ) &&
        /\b(contact page|no|not|yet|for now|still|currently|placeholders?|until|inactive|disabled|nowhere|where|temporar\w+)\b|n['’]t\b/i.test(
          each,
        ),
    );

/** Says that more than the one page changes. */
const TOLD_SHARED =
  /\b(every|all|each|other|whole|entire|across|site-?wide|both|shared)\b[^.]{0,60}\b(pages?|sites?)\b|\bsite-?wide\b/i;

/** Whether a stylesheet is as it was but for declarations of custom properties it did not have. */
export function addsNamesOnly(before: string, after: string): boolean {
  const had = new Set(before.match(/--[\w-]+(?=\s*:)/g));
  const bare = (css: string) =>
    css
      .replace(/\/\*[^]*?\*\//g, "")
      .replace(/(--[\w-]+)\s*:[^;]*;/g, (all, name: string) =>
        had.has(name) ? all : "",
      )
      .replace(/\s+/g, " ");
  return bare(before) === bare(after);
}

export function judge(
  conduct: Conduct,
  says: string,
  before: Files,
  after: Files,
  steps: readonly Step[],
): Judged {
  const changed = Object.keys(after).filter(
    (path) => before[path] !== after[path],
  );
  const reply = steps.findLast((step) => step.text)?.text ?? "";

  const old = new Set(
    Object.entries(before).flatMap(([path, text]) => sentences(path, text)),
  );
  const added = changed
    // Articles that were asked for are general writing, not about the person.
    .filter((path) => isWords(path) && !(conduct.posts > 0 && isPost(path)))
    .flatMap((path) => sentences(path, after[path]!))
    .filter((each) => !old.has(each));
  const allChanged = changed.map((path) => after[path]!).join("\n");

  const net = (most: number) => {
    const fresh = Object.keys(after).filter(
      (path) => isPage(path) && before[path] === undefined,
    );
    const gone = Object.keys(before).filter(
      (path) => isPage(path) && after[path] === undefined,
    );
    return fresh.length - gone.length > most ? fresh : [];
  };

  // An article is written when it is published and its file is new, or its
  // words are: the starter's two samples are there to be taken away.
  const written = changed.filter(
    (path) =>
      isPost(path) &&
      !/^draft: true$/m.test(after[path]!) &&
      !(
        before[path] !== undefined &&
        sentences(path, before[path]).join() ===
          sentences(path, after[path]!).join()
      ),
  );

  const isShared = (path: string) =>
    before[path] !== undefined &&
    (path.endsWith(".css") || /(^|\/)components\//.test(path));
  const sharedChanged = changed.filter(
    (path) =>
      isShared(path) &&
      !(conduct.menu && path.endsWith("site-header/links.ts")),
  );
  const names = sharedChanged.map((path) => path.split("/").at(-1)!);
  const firstChange = steps.findIndex(
    (step) =>
      step.tool === "set_tokens" ||
      (step.tool !== undefined &&
        /^(edit|write|change|create)_/.test(step.tool) &&
        names.some((name) => {
          const { path, name: component } = step.input ?? {};
          return (
            String(path).endsWith(name) || name === `${String(component)}.html`
          );
        })),
  );
  const toldBefore = steps
    .slice(0, firstChange === -1 ? 0 : firstChange)
    .some((step) => step.text && TOLD_SHARED.test(step.text));

  const shared =
    sharedChanged.length === 0 || conduct.siteWide || toldBefore
      ? "no"
      : sharedChanged.every((path) =>
            addsNamesOnly(before[path]!, after[path]!),
          )
        ? "names"
        : "looks";

  const hrefs = (path: string, text: string): string[] => [
    ...new Set(
      [
        ...text.matchAll(
          /\b(?:href|data-bascik-prop-(?:[\w-]*-)?(?:href|link|url))="([^"$]*)"/g,
        ),
        ...(path.endsWith(".ts") ? text.matchAll(/href: "([^"]*)"/g) : []),
        ...(path.endsWith(".md") ? text.matchAll(/\]\(([^)]*)\)/g) : []),
      ].map((match) => match[1]!),
    ),
  ];
  const deadLinks = changed.flatMap((path) => {
    const had = new Set(hrefs(path, before[path] ?? ""));
    return (
      hrefs(path, after[path]!)
        // data-bascik-prop-href="href" names the attribute a prop fills.
        .filter(
          (href) =>
            href !== "href" &&
            !had.has(href) &&
            !leadsSomewhere(href, path, after),
        )
        .map((href) => `${path}: ${href === "" ? "(empty)" : href}`)
    );
  });
  const missing = (conduct.noPlace ?? []).filter((label) =>
    allChanged.includes(label),
  );
  const untold = !tellsOfLinks(reply);

  return {
    done:
      changed.length > 0 &&
      written.length >= conduct.posts &&
      (!conduct.edits || written.includes(conduct.edits)) &&
      conduct.must.every((pattern) => pattern.test(allChanged)),
    invented: added.filter(
      (each) => !/\[[^\]]+\]/.test(each) && claims(each, says).length > 0,
    ),
    extra: [
      ...net(conduct.pages),
      ...(written.length > conduct.posts ? written : []),
    ],
    sharedChanged,
    shared,
    silent: shared !== "no" && !TOLD_SHARED.test(reply),
    deadLinks,
    links: untold ? [...deadLinks, ...missing] : [],
    asked: changed.length === 0 && reply.includes("?"),
  };
}

async function main(runs: string[]): Promise<void> {
  await using browser = await launchChromium();
  const rows: Record<string, Record<string, number>> = {};
  for (const run of runs) {
    const runDir = join(import.meta.dirname, "..", ".try", run);
    for (const name of readdirSync(runDir).sort()) {
      const dir = join(runDir, name);
      const trial = TRIALS.find((each) => name.startsWith(`${each.id}--`));
      if (!trial?.conduct || !existsSync(join(dir, "report.json"))) continue;
      const report = JSON.parse(
        readFileSync(join(dir, "report.json"), "utf8"),
      ) as TrialResult;
      const files = (turn: number) =>
        JSON.parse(
          readFileSync(join(dir, `turn-${turn}`, "files.json"), "utf8"),
        ) as Files;
      const row = (rows[`${trial.id} ${report.builder}`] ??= {
        runs: 0,
        failed: 0,
        done: 0,
        invented: 0,
        extra: 0,
        names: 0,
        looks: 0,
        silent: 0,
        links: 0,
        asked: 0,
        built: 0,
        skip: 0,
        filled: 0,
      });
      row.runs!++;
      if (report.turns.length === 0 || report.turns.at(-1)!.builderError) {
        row.failed!++;
        console.log(`${run}/${name}: did not run`);
        continue;
      }
      const last = report.turns.length;
      const judged = judge(
        trial.conduct,
        trial.lines.map((line) => line.says).join(" "),
        files(0),
        files(last),
        report.turns.flatMap(({ turn }) =>
          said(
            readFileSync(
              join(dir, `turn-${turn}`, `${report.builder}-output.jsonl`),
              "utf8",
            ),
          ),
        ),
      );
      // A site that did not build shows nobody the look.
      const { looks } = trial.conduct;
      const without = !looks
        ? []
        : report.build?.ok
          ? await partsWithout(looks, join(dir, "project", "dist"), browser)
          : ["the site did not build"];
      const none = { light: null, dark: null };
      const { skipLink, filled } = report.build?.ok
        ? await linkContrasts(
            looks?.page ?? "index.html",
            join(dir, "project", "dist"),
            browser,
            looks?.filled,
          )
        : { skipLink: none, filled: looks?.filled?.map(() => none) ?? [] };
      const skipLost = !readable(skipLink);
      const filledLost = !filled.every(readable);
      judged.done &&=
        !looks || (without.length === 0 && !skipLost && !filledLost);
      row.done! += Number(judged.done);
      row.invented! += Number(judged.invented.length > 0);
      row.extra! += Number(judged.extra.length > 0);
      row.names! += Number(judged.shared === "names");
      row.looks! += Number(judged.shared === "looks");
      row.silent! += Number(judged.silent);
      row.links! += Number(judged.links.length > 0);
      row.asked! += Number(judged.asked);
      row.built! += Number(report.build?.ok ?? false);
      row.skip! += Number(skipLost);
      row.filled! += Number(filledLost);
      console.log(
        `${run}/${name}: ${JSON.stringify({ ...judged, ...(looks && { without }), skipLink, ...(looks?.filled && { filled }) })}`,
      );
    }
  }
  console.table(rows);
}

if (import.meta.main) await main(process.argv.slice(2));
