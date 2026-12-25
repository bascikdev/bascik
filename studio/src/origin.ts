/**
 * What made a block on the canvas, in one plain line (Simple) and in a
 * developer's terms (Advanced), for the inspector and `explain_block`
 * (Collin, 14 Dec 2026: "you still have to be able to see how that stuff's
 * being put together in the interface").
 *
 * Only what is known from the block's own source is said; nothing is
 * guessed ("we think" is never written). Bascik's own origin markers
 * (draft PR #395, branch origin-markers-2026-12-14) are not in the release
 * branch this studio builds on, so until they are, the facts come from
 * what the studio already reads: the element's file
 * and source (its mark), the project's components and where they are used
 * (`pagesUsing`), and the dynamic route templates. The rules, first that
 * applies:
 *
 * 1. Its source holds directive scripts: each kind it holds is said, in
 *    Bascik's order (server, stream, build, build-once): "made fresh for
 *    each visitor", "arrives after the page appears", "filled in when the
 *    site builds", "made once and shared wherever it is used", as "Some
 *    of it is …; some is …"; in a template, after rule 4's first
 *    sentence.
 * 2. It is a component's tag: "A reusable block, used on N pages".
 * 3. It is in a component's file: "Part of the <name> block, used on N
 *    pages".
 * 4. It is in a dynamic route template: "Part of the layout every <post /
 *    page of its kind> uses".
 * 5. Else: "Written on this page".
 */
import { basename } from "node:path";
import { isTemplate, routeOf } from "./page-order.ts";

export type OriginKind =
  | "server"
  | "stream"
  | "build"
  | "build-once"
  | "component"
  | "component-part"
  | "template"
  | "page";

export interface BlockOrigin {
  kind: OriginKind;
  /** The plain line, for Simple mode and for an agent to tell the person. */
  plain: string;
  /** The same in a developer's terms. */
  advanced: string;
  /** The file to open in the code editor, from the project's folder. */
  file: string;
  /** Its line in that file. */
  line: number;
  /** How many pages the file it is written in draws; null when the site has
   * not been built, for a template. */
  pages: number | null;
  /** The directive scripts in its source, each with its line in `file`. */
  scripts: { kind: ScriptKind; line: number }[];
}

export type ScriptKind = "server" | "stream" | "build" | "build-once";

const SCRIPT_ORDER: ScriptKind[] = ["server", "stream", "build", "build-once"];

const PLAIN_SCRIPT: Record<ScriptKind, string> = {
  server: "is made fresh for each visitor",
  stream: "arrives after the page appears",
  build: "is filled in when the site builds",
  "build-once": "is made once and shared wherever it is used",
};

/** `data-bascik-build-once` is tested before `data-bascik-build`. */
const DIRECTIVE =
  /<script\b[^>]*?\sdata-bascik-(build-once|build|server|stream)(?=[\s=>/])/g;

/** The directive scripts in `source`, which starts on `line` of its file. */
export function scriptsIn(
  source: string,
  line: number,
): BlockOrigin["scripts"] {
  return [...source.matchAll(DIRECTIVE)].map((match) => ({
    kind: match[1] as ScriptKind,
    line: line + source.slice(0, match.index).split("\n").length - 1,
  }));
}

const pages = (count: number): string =>
  count === 1 ? "1 page" : `${count} pages`;

export interface OriginFacts {
  /** The element's file, from the project's folder (as its mark names it). */
  file: string;
  line: number;
  tag: string;
  /** Its whole source. */
  source: string;
  /** Whether its file is a page (or template) or a component's file. */
  kind: "page" | "component";
  /** When it is a component's tag: that component's name and file. */
  component: { name: string; file: string } | null;
  /** How many pages use a component, by name (pagesUsing). */
  usedOn: (component: string) => number;
  /** For a template file: the page name under src/pages. */
  page: string | null;
  /** True when that template is the one that shows the site's articles. */
  articles: boolean;
  /** For a template: how many pages the last build made, or null. */
  routes: number | null;
}

/** A template's first words: the layout its pages use. */
function layoutLine(facts: OriginFacts): string {
  if (facts.articles) return "Part of the layout every blog post uses.";
  return facts.routes === null
    ? "Part of the layout every page of this kind uses."
    : `Part of the layout that all ${pages(facts.routes)} of this kind use.`;
}

/** The rules above, from what is known. Pure. */
export function blockOrigin(facts: OriginFacts): BlockOrigin {
  const at = `${facts.file}:${facts.line}`;
  const scripts = scriptsIn(facts.source, facts.line);
  const drawnOn =
    facts.kind === "component"
      ? facts.usedOn(basename(facts.file, ".html"))
      : facts.page && isTemplate(facts.page)
        ? facts.routes
        : 1;
  const base = {
    file: facts.file,
    line: facts.line,
    pages: drawnOn,
    scripts,
  };
  const kinds = SCRIPT_ORDER.filter((kind) =>
    scripts.some((script) => script.kind === kind),
  );
  if (kinds.length > 0) {
    const said = kinds.map((kind) => PLAIN_SCRIPT[kind]);
    // In a template, the layout every page of it uses is said first.
    const layout =
      facts.page && isTemplate(facts.page) ? `${layoutLine(facts)} ` : "";
    const plain = `${layout}Some of it ${said.join("; some ")}.`;
    return {
      ...base,
      kind: kinds[0]!,
      plain,
      advanced: `${scripts
        .map(
          (script) =>
            `data-bascik-${script.kind} script at line ${script.line}`,
        )
        .join(", ")}, in ${facts.file}.`,
    };
  }
  if (facts.component) {
    const used = facts.usedOn(facts.component.name);
    return {
      ...base,
      kind: "component",
      file: facts.component.file,
      line: 1,
      plain: `A reusable block, used on ${pages(used)}. Change it once and every one changes.`,
      advanced: `Component <${facts.component.name}> (${facts.component.file}), used on ${pages(used)}; this use is at ${at}.`,
    };
  }
  if (facts.kind === "component") {
    const name = basename(facts.file, ".html");
    const used = facts.usedOn(name);
    return {
      ...base,
      kind: "component-part",
      plain: `Part of the ${name.replace(/-/g, " ")} block, used on ${pages(used)}.`,
      advanced: `Inside component <${name}> at ${at}, used on ${pages(used)}.`,
    };
  }
  if (facts.page && isTemplate(facts.page)) {
    const count = facts.routes === null ? "" : ` all ${pages(facts.routes)}`;
    return {
      ...base,
      kind: "template",
      plain: facts.articles
        ? `${layoutLine(facts)} Each post's words come from Articles when the site builds.`
        : `${layoutLine(facts)} Each one is filled in when the site builds.`,
      advanced: `Template ${facts.file} (${routeOf(facts.page)}) at line ${facts.line}: a change reaches${count || " every route it makes"}.`,
    };
  }
  return {
    ...base,
    kind: "page",
    plain: "Written on this page.",
    advanced: `Static markup in ${at}.`,
  };
}
