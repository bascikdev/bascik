import { readFile } from "node:fs/promises";
import { readPagesDirectory } from "./file-system.ts";
import { SERVER_ATTR_NAME, STREAM_ATTR_NAME } from "./html-patterns.ts";
import { BascikConfig } from "./config.ts";
import { minifyCss } from "./css-minifier.ts";
import { memoizedMinifyJs } from "./js-minifier.ts";
import { isJavaScriptScript } from "./script-types.ts";
import { scanHtml, type ScannedScript } from "./html-scanner.ts";
import { scanElementContents } from "./element-content-scan.ts";
import { minifyHtmlWithoutComments } from "./html-minifier.ts";
import {
  directiveScriptParts,
  type ScriptElementParts,
} from "./output-directives.ts";
import { scriptText, styleText } from "./raw-text.ts";
import { decodeSource } from "./source-text.ts";

type AsyncMinifier = (code: string) => Promise<string>;

interface InlineScriptReplacement {
  index: number;
  len: number;
  open: string;
  code: string;
  sourceUrl: string | null;
  close: string;
}

// Request-time script directives as whole attribute names (prompt 65 step 0).
// nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
const SERVER_OR_STREAM_SCRIPT_RE = new RegExp(
  String.raw`\s(?:${SERVER_ATTR_NAME}|${STREAM_ATTR_NAME})`,
  "i",
);

const TRAILING_SOURCE_URL_RE = /(?:^|\n)[ \t]*(\/\/# sourceURL=[^\n]*?)[ \t]*$/;

const resolveInlineStyles = async (): Promise<string[]> => {
  const inlineStyles = BascikConfig.assets?.inlineStyles;
  if (inlineStyles === true) {
    return (await readPagesDirectory(/\.css$/i)).sort();
  }
  if (Array.isArray(inlineStyles)) {
    return inlineStyles;
  }
  return [];
};

/**
 * Resolve the `minify.css` config value to a concrete async minifier
 * function, or `null` when minification is disabled.
 */
export const resolveCssMinifier = (): AsyncMinifier | null => {
  const cfg = BascikConfig.minify?.css ?? false;
  if (!cfg) return null;
  const fn = cfg === true ? minifyCss : cfg;
  return async (code: string) => {
    try {
      return await fn(code);
    } catch (err) {
      const behavior = BascikConfig.onMinifyError ?? "error";
      if (behavior === "error") {
        console.error("[bascik] CSS minification failed:", err);
        throw err;
      }
      console.warn(
        "[bascik] CSS minification failed, falling back to unminified CSS:",
        err,
      );
      return code;
    }
  };
};

export const resolveInlineStylesHtml = async (): Promise<string> => {
  const inlineStyles = await resolveInlineStyles();
  if (!inlineStyles.length) return "";
  const cssMinifier = resolveCssMinifier();
  const sheets = await Promise.all(
    inlineStyles.map(async (filePath) => {
      let css: string;
      try {
        css = decodeSource(await readFile(filePath));
      } catch (error) {
        console.warn(
          "[bascik] inlineStyles: could not read %s:",
          filePath,
          (error as Error).message,
        );
        return "";
      }
      return cssMinifier ? await cssMinifier(css) : css;
    }),
  );
  const combined = sheets.filter(Boolean).join(" ");
  return combined ? `<style>${styleText(combined)}</style>` : "";
};

/**
 * Resolve the `minify.js` config value to a concrete async minifier
 * function, or `null` when minification is disabled.
 */
export const resolveScriptMinifier = (): AsyncMinifier | null => {
  const cfg = BascikConfig.minify?.js ?? false;
  if (!cfg) return null;
  // Only the built-in minifier is memoized: it is pure. A custom minifier may not be.
  const fn = cfg === true ? memoizedMinifyJs : cfg;
  return async (code: string) => {
    try {
      return await fn(code);
    } catch (err) {
      const behavior = BascikConfig.onMinifyError ?? "error";
      if (behavior === "error") {
        console.error("[bascik] JS minification failed:", err);
        throw err;
      }
      console.warn(
        "[bascik] JS minification failed, falling back to unminified JS:",
        err,
      );
      return code;
    }
  };
};

/**
 * Split a script body into the code the minifier should see and the
 * `//# sourceURL` directive Bascik owns. Minifiers (the built-in one, esbuild,
 * terser, `stripTypeScriptTypes` on a one-line result) legitimately drop or
 * re-flow comments, so the directive must never be handed to them and must be
 * re-attached on its own line afterwards. A directive glued onto the same line
 * as `})();` turns the rest of the line into a comment and breaks the script.
 */
export const splitTrailingSourceUrl = (
  code: string,
): { code: string; sourceUrl: string | null } => {
  const m = TRAILING_SOURCE_URL_RE.exec(code);
  if (!m) return { code, sourceUrl: null };
  return { code: code.slice(0, m.index), sourceUrl: m[1] };
};

/** Re-attach a directive so it always starts on a fresh line. */
export const appendSourceUrl = (
  code: string,
  sourceUrl: string | null,
): string => {
  if (!sourceUrl) return code;
  const trimmed = code.replace(/[ \t]+$/, "");
  const separator = trimmed.endsWith("\n") ? "" : "\n";
  return `${trimmed}${separator}${sourceUrl}`;
};

/**
 * The directive script elements of `html` (`directiveScriptParts`), each
 * with its open tag, body and end tag. Every element a recognizer acts on
 * is one of them, the request planner's included. With `collapseTagSpace`,
 * runs of tag whitespace in each open and end tag read as one space, as the
 * HTML minifier writes them.
 */
const actedOnScripts = (
  html: string,
  collapseTagSpace: boolean,
): Pick<ScriptElementParts, "open" | "body" | "close">[] => {
  const tag = (text: string): string =>
    collapseTagSpace ? text.replace(/[\t\n\f\r ]+/g, " ") : text;
  return directiveScriptParts(html).map(({ open, body, close }) => ({
    open: tag(open),
    body,
    close: tag(close),
  }));
};

/**
 * Whether `after` holds the same directive scripts as `before`: the same
 * elements in the same order, each with the same open tag, body and end tag
 * (`actedOnScripts`). A minifier only rewrites what a browser reads as
 * script and style bodies, comments and whitespace; when the result still
 * changes a directive, it joined or moved text into one. The built-in
 * JavaScript minifier drops the spaces in `0 < script data-bascik-server >
 * …`, the CSS minifier the comment in `</**\/script …`, and the HTML
 * minifier hoists what a browser reads as one script element, which an
 * unfinished tag that a build script printed can stretch over the open tag
 * of an authored server script. Text that was clean when it was printed
 * would then become a server script once the page is minified.
 * `collapseTagSpace`: tag whitespace may differ in amount (`minifyHtml`
 * collapses it inside tags).
 */
export const sameDirectiveScripts = (
  before: string,
  after: string,
  collapseTagSpace = false,
): boolean => {
  const was = actedOnScripts(before, collapseTagSpace);
  const is = actedOnScripts(after, collapseTagSpace);
  return (
    was.length === is.length &&
    was.every(
      (element, index) =>
        element.open === is[index].open &&
        element.body === is[index].body &&
        element.close === is[index].close,
    )
  );
};

/**
 * `minified`, or `html` with a warning when minifying changed its directive
 * scripts: when `minified` holds other ones than `baseline` (`html`, or what
 * the minifier may drop from it in any case).
 */
const unlessDirectivesChanged = (
  html: string,
  minified: string,
  what: string,
  where: string | undefined,
  { baseline = html, collapseTagSpace = false } = {},
): string => {
  if (
    minified === html ||
    sameDirectiveScripts(baseline, minified, collapseTagSpace)
  )
    return minified;
  console.warn(
    `[bascik] warning: minifying the ${what}${where ? ` of "${where}"` : ""} would have turned text into a directive script (data-bascik-build, data-bascik-server, data-bascik-stream or a sidecar placeholder) or changed one, so ${what === "HTML" ? "it is" : "they are"} left unminified. HTML that a build script prints from a CMS or an API can do that: sanitize it before printing. So can directive text inside a client script's code or a tag on the page, such as "<script data-bascik-server>" in a string: write its < as \\x3c or &lt;.`,
  );
  return html;
};

/**
 * `minifyHtml(html)` under the same guard as `minifyScriptTagsInHtml`: when
 * the minified HTML would change a directive script (tag whitespace aside),
 * `html` is returned as it is, with a warning naming `where`. The comments
 * the minifier drops never count: a directive the browser reads as part of
 * a comment (`<!-- <script data-bascik-server> … -->`) goes with it, and one
 * a comment only mentions stays as it is after it. The minifier writes a
 * seam where dropping a comment would join the text on either side.
 */
export const minifyPageHtml = (html: string, where?: string): string => {
  const { html: minified, withoutComments } = minifyHtmlWithoutComments(html);
  return unlessDirectivesChanged(html, minified, "HTML", where, {
    baseline: withoutComments,
    collapseTagSpace: true,
  });
};

/**
 * Minify the content of every inline `<script>` tag in `html` (excluding
 * external scripts and non-JS types such as application/ld+json). When the
 * minified scripts would change a directive script in `html`
 * (`sameDirectiveScripts`), `html` is returned as it is, with a warning.
 * `where` names the page in that warning.
 */
export const minifyScriptTagsInHtml = async (
  html: string,
  minifyFn: (code: string) => string | Promise<string>,
  where?: string,
): Promise<string> => {
  const ops: InlineScriptReplacement[] = [];
  const scripts: ScannedScript[] = [];
  const endTagStarts = new Map<number, number>();
  scanHtml(html, {
    script: (script) => {
      scripts.push(script);
    },
    token: (token) => {
      if (token.kind === "tag" && token.isEndTag && token.name === "script")
        endTagStarts.set(token.end, token.start);
    },
  });
  for (const script of scripts) {
    if (!script.terminated) continue;
    const closeStart = endTagStarts.get(script.end);
    if (closeStart === undefined || closeStart < script.openTagEnd) continue;
    const open = html.slice(script.start, script.openTagEnd);
    const body = html.slice(script.openTagEnd, closeStart);
    const close = html.slice(closeStart, script.end);
    // Skip non-JS types (e.g. application/ld+json, text/template)
    if (!isJavaScriptScript(open)) continue;
    // Server and stream scripts run at request time in Node.js, skip them here
    if (SERVER_OR_STREAM_SCRIPT_RE.test(open)) continue;
    // Skip external scripts — no inline content to minify
    if (/\s+src\s*=/i.test(open)) continue;
    const { code, sourceUrl } = splitTrailingSourceUrl(body);
    ops.push({
      index: script.start,
      len: script.end - script.start,
      open,
      code,
      sourceUrl,
      close,
    });
  }
  if (!ops.length) return html;
  const minified = await Promise.all(ops.map(({ code }) => minifyFn(code)));
  const parts: string[] = [];
  let cursor = 0;
  ops.forEach(({ index, len, open, sourceUrl, close }, i) => {
    parts.push(
      html.slice(cursor, index),
      open,
      scriptText(appendSourceUrl(minified[i], sourceUrl)),
      close,
    );
    cursor = index + len;
  });
  parts.push(html.slice(cursor));
  return unlessDirectivesChanged(html, parts.join(""), "inline scripts", where);
};

/**
 * Minify the content of every inline `<style>` block in `html` with
 * `cssMinifier`, keeping each opening and closing tag (such as `media="…"`
 * attributes) as written. Under the same guard as `minifyScriptTagsInHtml`:
 * when the minified styles would change a directive script, `html` is
 * returned as it is, with a warning naming `where`.
 */
export const minifyInlineStyles = async (
  html: string,
  cssMinifier: (code: string) => string | Promise<string>,
  where?: string,
): Promise<string> => {
  // `(<style(?=[\t\n\f\r />])(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/style(?:[\t\n\f\r /][^>]*)?>)`
  // (flags `gi`), in linear time.
  const matches = scanElementContents(html, "style", {
    opener: "tag-space",
    closer: "attributes",
  });
  if (matches.length === 0) return html;
  let minified = "";
  let cursor = 0;
  for (const match of matches) {
    minified +=
      html.slice(cursor, match.contentStart) +
      styleText(
        await cssMinifier(html.slice(match.contentStart, match.contentEnd)),
      );
    cursor = match.contentEnd;
  }
  minified += html.slice(cursor);
  return unlessDirectivesChanged(html, minified, "inline styles", where);
};
