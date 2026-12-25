/**
 * @module check
 *
 * Static analysis for Bascik projects (`bascik --check`).
 *
 * This module owns the questions that need the whole project:
 *  - Config, site URL, and pages directory validity
 *  - Component names, references, cycles, and components that are never used
 *  - Routes that collide, for pages and for API routes
 *  - Whether the compiled `dist/` HTML parses (optional parse5)
 *
 * Questions about one file (an attribute typo, CSS that cannot be scoped, an API route that exports no handler)
 * belong to `@bascik/language-server`, the engine the editor uses. When it is installed, `bascik --check` runs it
 * over the project's pages, components, and API routes and merges the findings. Each rule lives in exactly one
 * place; see docs/content/internals/diagnostics.md for which.
 *
 * Returns a structured data model of findings. Output formatting is separated
 * into human and JSON formatters.
 */

import { withOpenFileSlot } from "./open-file-limit.ts";
import { readFile, readdir } from "node:fs/promises";
import {
  resolve,
  relative,
  join,
  dirname,
  extname,
  matchesGlob,
} from "node:path";
import { existsSync, statSync } from "node:fs";
import {
  listPages,
  getRelativePath,
  deepReadDirFlat,
  UnreadableFolderError,
} from "./file-system.ts";
import {
  setStrictSourceReads,
  UnreadableSourceError,
} from "./unreadable-source.ts";
import { findComponentRoot } from "./component-roots.ts";
import {
  NATIVE_HTML_ELEMENTS,
  listComponents,
  suggestHyphenatedName,
  setComponentWarningsSilenced,
} from "./components.ts";
import { templateShapeProblems } from "./component-template-shape.ts";
import { stripBom } from "./source-text.ts";
import { locateBuildError } from "./build-error.ts";
import {
  GeneratedIdClassCollisionError,
  formatGeneratedIdClassCollision,
} from "./generated-id-classes.ts";
import { BascikConfig } from "./config.ts";
import { blankHtmlComments, maskElementContents } from "./shielding.ts";
import { blankForeignCdata } from "./component-masking.ts";
import { createExternalTagMatcher } from "./external-components.ts";
import { SVG_AND_MATHML_ELEMENTS } from "./reserved-element-names.ts";
import {
  scanApiRouteFiles,
  fileToApiRoutePath,
  findApiRoutePatternProblems,
} from "./api-routes.ts";
import {
  LanguageServerRequiredError,
  languageServerFixMessage,
  languageServerHint,
  runLanguageServerCheck,
  type LanguageServerDiagnostic,
} from "./check-language-server.ts";
import { findSlashVariantRoutes, getHttpPath } from "./paths.ts";
import { getSiteUrl, SITE_URL_ENV_VAR } from "./environment.ts";
import { config as userConfig, modeOverrides } from "./userConfig.ts";
import { findConfigFile } from "./config-file-names.ts";
import {
  validateUserConfig,
  EXTERNAL_TAG_NAME,
  PLAUSIBLE_TAG_NAME,
  PRESERVE_WILDCARD_PATTERN,
} from "./config-validation.ts";
import { stdout } from "./colors.ts";
import {
  BUILD_ATTR_NAME,
  BUILD_ONCE_ATTR_NAME,
  getHtmlAttributeValue,
} from "./html-patterns.ts";
import { getImportRoot } from "./import-root.ts";
import {
  classifySpecifier,
  findModuleSpecifiers,
  resolveScriptSrcPath,
  resolveSpecifierPath,
} from "./module-specifiers.ts";
import {
  createAttributeScanner,
  createMarkerWalk,
  findMarkerAnchors,
  isTagSpace,
  isWordCode,
  scanElementContents,
} from "./element-content-scan.ts";
import {
  sidecarHasPageEntries,
  type ServerScriptsSidecar,
} from "./server-sidecar.ts";
import { readComponentManifest } from "./component-manifest-file.ts";
import type { ComponentList } from "./types.ts";
import { privateDirFor } from "./private-dir.ts";
import {
  findInlinedStylesheetLinks,
  inlinedStylesheetLinkMessage,
} from "./inline-style-links.ts";

export type FindingSeverity = "error" | "warning";

export interface FindingLocation {
  filePath: string;
  line?: number;
  column?: number;
}

export interface CheckFinding {
  /** The rule id. For per-file findings this is the language server's rule id. */
  category: string;
  severity: FindingSeverity;
  message: string;
  locations: FindingLocation[];
  suggestion?: string;
  /** A caveat shown under the finding, such as a use the check cannot see. */
  note?: string;
  /** `language-server` for per-file findings; absent for the project checks this module owns. */
  source?: "language-server";
}

export interface CheckFindings {
  errors: number;
  warnings: number;
  pagesChecked: number;
  componentsChecked: number;
  items: CheckFinding[];
  /** Number of dist/ HTML files validated against the WHATWG spec, or null when dist/ does not exist or is empty. */
  distHtmlChecked: number | null;
  /** How many of those files have at least one parse error. Absent or 0 when every file passed. */
  distHtmlFailed?: number;
  /** True when dist/ has HTML files but parse5 is not installed. */
  distHtmlSpecHintNeeded: boolean;
  /** Number of files the language server checked, or null when it is not installed or too old. */
  perFileChecked: number | null;
  /** Why the per-file checks did not run, when they did not. Absent when they ran. */
  perFileHint?: string;
  /** Files `--fix` rewrote, relative to the project. */
  fixedFiles: string[];
  /** One line each about what the per-file checks could not do, such as `--typescript` without TypeScript. */
  perFileNotes?: string[];
  /** The language server's own one-line rendering of a finding. Absent when the per-file checks did not run. */
  perFileFormat?: (
    diagnostic: LanguageServerDiagnostic,
    color?: boolean,
  ) => string;
}

/**
 * Attempt to load parse5 as an optional dependency.
 * Returns null silently when parse5 is not installed.
 */
async function loadParse5(): Promise<
  | ((
      html: string,
      opts: {
        sourceCodeLocationInfo: boolean;
        onParseError: (e: {
          code: string;
          startLine?: number;
          startCol?: number;
        }) => void;
      },
    ) => void)
  | null
> {
  try {
    const mod = (await import("parse5")) as {
      parse: (html: string, opts: unknown) => void;
    };
    return mod.parse;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND")
      return null;
    throw err;
  }
}

/** Recursively collect files with a given extension under a directory. */
async function walkFiles(dir: string, ext: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await withOpenFileSlot(() =>
      readdir(dir, { withFileTypes: true }),
    );
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(full, ext)));
    else if (entry.isFile() && entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

/** Simple edit distance (Levenshtein) with no external dependencies. */
const editDistance = (a: string, b: string): number => {
  const prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  const curr: number[] = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
};

/** Whether one letter added, missing or changed, or two neighbors swapped, turns `a` into `b`. */
const isOneSlipApart = (a: string, b: string): boolean => {
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  let end = 0;
  while (end < shorter - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const restA = a.slice(start, a.length - end);
  const restB = b.slice(start, b.length - end);
  return (
    (restA.length <= 1 && restB.length <= 1) ||
    (restA.length === 2 && restB === restA[1] + restA[0])
  );
};

/** Suggest closest component name if within edit distance <= 2. Two swapped letters count as one edit. */
export const suggestComponentName = (
  tag: string,
  knownComponents: Iterable<string>,
): string | undefined => {
  const normTag = tag.toLowerCase();
  let bestMatch: { candidate: string; distance: number } | undefined;
  for (const candidate of knownComponents) {
    const normCandidate = candidate.toLowerCase();
    const distance = isOneSlipApart(normTag, normCandidate)
      ? 1
      : editDistance(normTag, normCandidate);
    if (
      distance <= 2 &&
      (bestMatch === undefined || distance < bestMatch.distance)
    ) {
      bestMatch = { candidate, distance };
    }
  }
  return bestMatch?.candidate;
};

/**
 * Strip the inner content of elements that can legitimately contain raw,
 * non-markup text — `script`, `style`, `textarea`, plus whatever the user
 * configured in `scoping.preserve` (defaults to `["code"]`).
 */
const stripElementContents = (html: string): string => {
  // Keep entries that satisfy the scoping.preserve validation rule (tag names
  // and `*` wildcard patterns) and drop anything else.
  const extra = (BascikConfig.scoping?.preserve ?? [])
    .map((t) => String(t))
    .filter(
      (t) => PLAUSIBLE_TAG_NAME.test(t) || PRESERVE_WILDCARD_PATTERN.test(t),
    );
  const protectedTags = ["script", "style", "textarea", ...extra];
  return maskElementContents(html, protectedTags);
};

export interface TagOccurrence {
  tag: string;
  line: number;
}

/**
 * Extract all hyphenated tag names from an HTML string along with line numbers.
 */
export const extractCustomTagOccurrences = (html: string): TagOccurrence[] =>
  scanTagOccurrences(
    html,
    /<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?=[\t\n\f\r \/>])/gi,
    (tag) => tag.toLowerCase(),
  );

/**
 * Start tags without a hyphen that are neither an HTML element nor a component, but one slip away from a
 * component's name: `<crad>` for `card`, `<sitehead>` for `site-head`. A hyphen marks a tag as a component
 * on its own; without one, only the near name does. SVG and MathML elements are left out by name, and so is
 * everything inside `<svg>` and `<math>`, where other vocabularies such as Content MathML may appear. A name
 * `components.external` cannot list is left out too: the author could not silence it.
 */
export const extractMisspelledTagOccurrences = (
  html: string,
  componentNames: Iterable<string>,
): TagOccurrence[] => {
  const names = [...componentNames].map((name) => name.toLowerCase());
  return scanTagOccurrences(
    html,
    /<([a-z][^\t\n\f\r \/>]*)(?=[\t\n\f\r \/>])/gi,
    (matched) => {
      const tag = matched.toLowerCase();
      if (
        tag.length < 3 ||
        !EXTERNAL_TAG_NAME.test(tag) ||
        HYPHENATED_TAG_NAME.test(tag) ||
        NATIVE_HTML_ELEMENTS.has(tag) ||
        SVG_AND_MATHML_ELEMENTS.has(tag) ||
        names.includes(tag)
      )
        return undefined;
      return names.some((name) => isOneSlipApart(tag, name)) ? tag : undefined;
    },
    ["svg", "math"],
  );
};

/**
 * Shared scan: comments blanked (newlines kept), element contents that are not markup stripped, then every
 * start tag `re` matches is reported with its line. The tag name ends where a browser ends it: at tag
 * whitespace (a newline included, so attributes may start on the next line), `/` or `>`. The whole text is
 * scanned at once, not line by line.
 */
const scanTagOccurrences = (
  html: string,
  re: RegExp,
  toTag: (matched: string) => string | undefined,
  skipInside: string[] = [],
): TagOccurrence[] => {
  // Blank comments first (newlines kept). Only the comments the browser
  // sees: `<!--` inside a <style>, script or <textarea> is that element's text.
  // A tag written in an SVG or MathML CDATA section is text too.
  const stripped = maskElementContents(
    stripElementContents(blankForeignCdata(blankHtmlComments(html))),
    skipInside,
  );
  const occurrences: TagOccurrence[] = [];
  let counted = 0;
  let line = 1;
  for (const m of stripped.matchAll(re)) {
    for (; counted < m.index; counted++)
      if (stripped.charCodeAt(counted) === 10) line++;
    const tag = toTag(m[1]);
    if (tag !== undefined) occurrences.push({ tag, line });
  }
  return occurrences;
};

const HYPHENATED_TAG_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;

/**
 * Whether `tag`, read in a script, is a misspelled component name. `<` is also "less than" there, so it takes
 * a hyphen, one slip from a component's name, and five characters: `i<n-k ` is a subtraction.
 */
const isMisspelledInScript = (
  tag: string,
  componentNames: Iterable<string>,
): boolean =>
  tag.length >= 5 &&
  HYPHENATED_TAG_NAME.test(tag) &&
  [...componentNames].some((name) => isOneSlipApart(tag, name.toLowerCase()));

/**
 * Start tags of components whose names the hyphen scan cannot see: no hyphen (`card`), an underscore
 * (`plan_card`), or capitals (`MyCard`). The compiler expands them, so the unused-component check must
 * count them as used. Matching ignores case and reports the component's own name.
 */
export const extractUnhyphenatedTagOccurrences = (
  html: string,
  componentNames: Iterable<string>,
): TagOccurrence[] => {
  const byLower = new Map<string, string>();
  for (const name of componentNames)
    if (!HYPHENATED_TAG_NAME.test(name)) byLower.set(name.toLowerCase(), name);
  if (byLower.size === 0) return [];
  const escaped = [...byLower.keys()]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  const re = new RegExp(`<(${escaped.join("|")})(?=[\\t\\n\\f\\r \\/>])`, "gi");
  return scanTagOccurrences(html, re, (tag) => byLower.get(tag.toLowerCase()));
};

/**
 * Extract all hyphenated tag names from an HTML string (legacy helper).
 */
export const extractCustomTags = (html: string): Set<string> => {
  const occs = extractCustomTagOccurrences(html);
  const tags = new Set<string>();
  for (const o of occs) {
    tags.add(o.tag);
  }
  return tags;
};

/**
 * Whether a component file is covered by `components.runtime`: written as a
 * tag only at request time, so never reported as unused. An entry without
 * glob characters names a folder; any other entry is a `path.matchesGlob`
 * pattern. Both are relative to the project root.
 */
export const isRuntimeComponentFile = (
  fileName: string,
  patterns: readonly string[] | undefined,
  root: string = process.cwd(),
): boolean => {
  if (!patterns || patterns.length === 0) return false;
  const rel = relative(root, resolve(root, fileName)).replace(/\\/g, "/");
  if (rel.startsWith("../")) return false;
  return patterns.some((raw) => {
    const pattern = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!/[*?[\]{}]/.test(pattern)) {
      const folder = pattern.replace(/\/+$/, "");
      return rel === folder || rel.startsWith(`${folder}/`);
    }
    return matchesGlob(rel, pattern);
  });
};

/** Return a human-readable relative path for a file. */
const toDisplay = (filePath: string): string => {
  try {
    const normalized = filePath.replace(/\\/g, "/");
    if (
      normalized.includes(
        BascikConfig.directory?.pages?.replace(/\\/g, "/") ?? "src/pages",
      )
    ) {
      return getRelativePath(filePath, "pages");
    }
    if (findComponentRoot(normalized) !== undefined) {
      return getRelativePath(filePath, "components");
    }
  } catch {
    // fall through
  }
  try {
    return relative(process.cwd(), filePath).replace(/\\/g, "/");
  } catch {
    return filePath;
  }
};

/** Inline `data-bascik-server` and `data-bascik-stream` script attributes. */
const REQUEST_DIRECTIVE_RE =
  /(?:^|\s)data-bascik-(?:server|stream)(?=[\s=/]|$)/i;

/**
 * The note on an unused component when some script builds a tag name in
 * code: the component may be used there, so the warning names the places
 * instead of claiming it is unused. Undefined when no script does.
 */
const computedTagNote = (sites: FindingLocation[]): string | undefined => {
  if (sites.length === 0) return undefined;
  const shown = sites
    .slice(0, 3)
    .map((site) => `${site.filePath}:${site.line}`)
    .join(", ");
  const more = sites.length > 3 ? ` and ${sites.length - 3} more` : "";
  return (
    `may be used: a script builds a tag name in code at ${shown}${more}, ` +
    `which this check cannot follow`
  );
};

/** A build, server or stream script in a page or component. */
interface DirectiveScript {
  /** The inline body (empty for a `src=` script). */
  content: string;
  /** The 0-based line of `content`'s first character in the file. */
  line: number;
  /** The `src=` value, when the script names a module. */
  src?: string;
}

/**
 * Every build (`data-bascik-build`, `data-bascik-build-once`), server and
 * stream script in `html`: its inline body and its `src=`. The tag names in
 * their templates are static (html refuses a hole in a tag name), so a tag
 * written there, or in a local module the script imports, is a real use of
 * the component.
 */
const extractDirectiveScripts = (html: string): DirectiveScript[] => {
  const scripts: DirectiveScript[] = [];
  let counted = 0;
  let line = 0;
  // `/<script(?=[\t\n\f\r />])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script(?:[\t\n\f\r /][^>]*)?>/gi`,
  // in linear time.
  for (const match of scanElementContents(html, "script", {
    opener: "tag-space",
    closer: "attributes",
  })) {
    const attrs = html.slice(match.start + 7, match.contentStart - 1);
    if (!BUILD_DIRECTIVE_RE.test(attrs) && !REQUEST_DIRECTIVE_RE.test(attrs))
      continue;
    for (; counted < match.contentStart; counted++)
      if (html.charCodeAt(counted) === 10) line++;
    const src = getHtmlAttributeValue(`<script ${attrs}>`, "src")?.trim();
    scripts.push({
      content: html.slice(match.contentStart, match.contentEnd),
      line,
      ...(src ? { src } : {}),
    });
  }
  return scripts;
};

/** A start tag's name, read as a browser reads it: up to tag whitespace, `/` or `>`. */
const START_TAG_NAME_RE = /<([a-zA-Z][^\t\n\f\r />]*)(?=[\t\n\f\r />])/g;

/**
 * Markup whose tag name is built in code: a template hole in the name
 * (`` `<${tag}>` ``, `` `<card-${kind}>` ``), or a string that ends in `<` or
 * a partial name and is concatenated (`"<" + tag`, `'<card-' + kind`).
 */
const COMPUTED_TAG_NAME_RE = /<[a-zA-Z0-9-]*\$\{|<[a-zA-Z0-9-]*["']\s*\+/g;

/** What a script (or a module it imports) says about component use. */
interface ScriptUses {
  /** Lowercased start-tag names written in it, each with the 1-based line of its first use. */
  tags: Map<string, number>;
  /** The text, for the quoted-name check. */
  text: string;
  /** 1-based lines where a tag name is built in code. */
  computedLines: number[];
}

const scanScriptUses = (text: string, lineOffset: number): ScriptUses => {
  const tags = new Map<string, number>();
  let counted = 0;
  let line = lineOffset + 1;
  for (const match of text.matchAll(START_TAG_NAME_RE)) {
    for (; counted < match.index; counted++)
      if (text.charCodeAt(counted) === 10) line++;
    const tag = match[1].toLowerCase();
    if (!tags.has(tag)) tags.set(tag, line);
  }
  const computedLines: number[] = [];
  counted = 0;
  line = lineOffset + 1;
  for (const match of text.matchAll(COMPUTED_TAG_NAME_RE)) {
    for (; counted < match.index; counted++)
      if (text.charCodeAt(counted) === 10) line++;
    if (computedLines.at(-1) !== line) computedLines.push(line);
  }
  return { tags, text, computedLines };
};

/** How many local modules `bascik --check` reads while following script imports. */
const MAX_SCRIPT_MODULES = 2000;

const SCRIPT_MODULE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs", ".cjs"];

/**
 * The file a local specifier names, trying the script extensions (and
 * `index.*`) when it has none, and the TypeScript twin of a `.js` / `.mjs`
 * specifier (`./x.js` written for `./x.ts`). Undefined when none exists.
 */
const resolveLocalModuleFile = (base: string): string | undefined => {
  const clean = base.replace(/[?#].*$/, "");
  const ext = extname(clean);
  const candidates = !ext
    ? [
        ...SCRIPT_MODULE_EXTENSIONS.map((e) => clean + e),
        ...SCRIPT_MODULE_EXTENSIONS.map((e) => join(clean, `index${e}`)),
      ]
    : ext === ".js" || ext === ".mjs"
      ? [clean, clean.slice(0, -ext.length) + (ext === ".js" ? ".ts" : ".mts")]
      : [clean];
  for (const file of candidates) {
    try {
      if (statSync(file).isFile()) return file;
    } catch {
      // try the next candidate
    }
  }
  return undefined;
};

/**
 * Follows the local modules (`./`, `../`, `@/`) that build, server and stream
 * scripts import, and their imports in turn, each file once per check and at
 * most MAX_SCRIPT_MODULES in all. A package, a missing file or a leading-`/`
 * specifier is not followed.
 */
const createScriptModuleReader = () => {
  const importRoot = getImportRoot();
  const seen = new Set<string>();
  const found: Array<{ filePath: string; uses: ScriptUses }> = [];

  const follow = async (text: string, fromDir: string): Promise<void> => {
    let specifiers: string[];
    try {
      specifiers = findModuleSpecifiers(text).map(({ value }) => value);
    } catch {
      return;
    }
    for (const specifier of specifiers) {
      const kind = classifySpecifier(specifier);
      if (kind !== "relative" && kind !== "root") continue;
      const base = resolveSpecifierPath(specifier, fromDir, importRoot);
      const file = base && resolveLocalModuleFile(base);
      if (file) await visit(file);
    }
  };

  const visit = async (file: string): Promise<void> => {
    if (seen.has(file) || seen.size >= MAX_SCRIPT_MODULES) return;
    seen.add(file);
    let text: string;
    try {
      text = await withOpenFileSlot(() => readFile(file, "utf8"));
    } catch {
      return;
    }
    found.push({ filePath: file, uses: scanScriptUses(text, 0) });
    await follow(text, dirname(file));
  };

  /** Read one directive script of `ownerFile`: its body, its `src=` module, and their imports. */
  const readScript = async (
    script: DirectiveScript,
    ownerFile: string,
  ): Promise<ScriptUses> => {
    const ownerDir = dirname(ownerFile);
    if (script.src && classifySpecifier(script.src) !== "root-slash") {
      const file = resolveLocalModuleFile(
        resolveScriptSrcPath(script.src, ownerDir, importRoot),
      );
      if (file) await visit(file);
    }
    await follow(script.content, ownerDir);
    return scanScriptUses(script.content, script.line);
  };

  return { readScript, modules: found };
};

/** `[a-zA-Z0-9:-]` */
const isPreserveNameCode = (code: number): boolean =>
  (code >= 0x30 && code <= 0x3a) || // digits and `:`
  ((code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a) ||
  code === 0x2d;

/** A trie node of closer names: children by lowercase code, and the closers of the name ending here. */
interface CloserTrieNode {
  children: Map<number, CloserTrieNode>;
  starts: number[];
  ends: number[];
}

const newCloserTrieNode = (): CloserTrieNode => ({
  children: new Map(),
  starts: [],
  ends: [],
});

/**
 * Every closer `<\/NAME(?:[\t\n\f\r /][^>]*)?>` in `html` (ASCII case
 * folded), filed under its name: the whole `[a-zA-Z0-9:-]` run after `</`,
 * since a shorter name is followed by a name character.
 */
const indexClosersByName = (html: string): CloserTrieNode => {
  const root = newCloserTrieNode();
  for (
    let at = html.indexOf("</");
    at !== -1;
    at = html.indexOf("</", at + 2)
  ) {
    let index = at + 2;
    let node = root;
    while (isPreserveNameCode(html.charCodeAt(index))) {
      const key = html.charCodeAt(index) | 0x20;
      let child = node.children.get(key);
      if (child === undefined) {
        child = newCloserTrieNode();
        node.children.set(key, child);
      }
      node = child;
      index++;
    }
    if (index === at + 2) continue;
    const code = html.charCodeAt(index);
    let end = -1;
    if (code === 0x3e) end = index + 1;
    else if (isTagSpace(code) || code === 0x2f) {
      const gt = html.indexOf(">", index + 1);
      if (gt !== -1) end = gt + 1;
    }
    if (end === -1) continue;
    node.starts.push(at);
    node.ends.push(end);
  }
  return root;
};

/**
 * One pass of
 * `(<([a-z][a-z0-9:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*\bdata-bascik-preserve\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/\2(?:[\t\n\f\r /][^>]*)?>)`
 * (flags `gi`) replaced by the opener, spaces for the content, and the
 * closer, in linear time; the regex took cubic time.
 *
 * At each `<` the regex tries the longest name first, then each shorter one
 * ending at a word boundary: a shorter name leaves its rest to the attribute
 * chain, which still reaches the same `>` (name characters are not special),
 * but the closer it needs is its own. So the name is the longest prefix of
 * the name run that ends at a word boundary, has a marker where the chain
 * after it can stop, and has a closer after the `>`. Only prefixes that name
 * some closer are tried, by walking the run down a trie of closer names.
 */
const maskPreservedSubtreesOnce = (html: string): string => {
  const anchors = findMarkerAnchors(html, /data-bascik-preserve/gi, (at) =>
    (at === 0 || !isWordCode(html.charCodeAt(at - 1))) &&
    !isWordCode(html.charCodeAt(at + 20))
      ? at
      : -1,
  );
  if (anchors.length === 0) return html;
  const markerAt = createMarkerWalk(html, anchors, "first");
  const attributeEnd = createAttributeScanner(html);
  const closers = indexClosersByName(html);
  const isBoundary = (at: number): boolean =>
    isWordCode(html.charCodeAt(at - 1)) !== isWordCode(html.charCodeAt(at));
  let result = "";
  let cursor = 0;
  let start = html.indexOf("<");
  while (start !== -1) {
    let matched = false;
    const first = html.charCodeAt(start + 1) | 0x20;
    if (first >= 0x61 && first <= 0x7a) {
      // Prefixes of the name run that name a closer, shortest first.
      const ends: number[] = [];
      const nodes: CloserTrieNode[] = [];
      let node: CloserTrieNode | undefined = closers;
      for (
        let index = start + 1;
        isPreserveNameCode(html.charCodeAt(index));
        index++
      ) {
        node = node.children.get(html.charCodeAt(index) | 0x20);
        if (node === undefined) break;
        if (node.starts.length > 0) {
          ends.push(index + 1);
          nodes.push(node);
        }
      }
      const gt = ends.length === 0 ? -1 : attributeEnd(start + 1);
      for (let k = ends.length - 1; k >= 0 && gt !== -1 && !matched; k--) {
        const nameEnd = ends[k];
        if (!isBoundary(nameEnd) || markerAt(nameEnd) === -1) continue;
        const { starts, ends: closerEnds } = nodes[k];
        let low = 0;
        let high = starts.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (starts[middle] <= gt) low = middle + 1;
          else high = middle;
        }
        if (low === starts.length) continue;
        result += `${html.slice(cursor, gt + 1)}${" ".repeat(starts[low] - gt - 1)}${html.slice(starts[low], closerEnds[low])}`;
        cursor = closerEnds[low];
        matched = true;
      }
    }
    start = html.indexOf("<", matched ? cursor : start + 1);
  }
  return cursor === 0 ? html : result + html.slice(cursor);
};

export const maskPreservedSubtrees = (html: string): string => {
  let result = html;
  let previous = "";
  while (previous !== result) {
    previous = result;
    result = maskPreservedSubtreesOnce(result);
  }
  return result;
};

// Whole-attribute-name directive test (prompt 65 step 0).
// nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
const BUILD_DIRECTIVE_RE = new RegExp(
  String.raw`(?:^|\s)(?:${BUILD_ATTR_NAME}|${BUILD_ONCE_ATTR_NAME})`,
  "i",
);

/** What project-level findings cite as their location when the project has no config file. */
const NO_CONFIG_FILE_LABEL = "no bascik.config file, defaults in use";

const resolveConfigSourcePath = (): string => {
  const { path } = findConfigFile();
  // No file to name: say so, rather than point at a bascik.config.js that does not exist.
  if (!path) return NO_CONFIG_FILE_LABEL;
  return relative(process.cwd(), path).replace(/\\/g, "/");
};

const canonicalPath = (filePath: string): string =>
  resolve(process.cwd(), filePath).replace(/\\/g, "/");

const findComponentCycles = (graph: Map<string, Set<string>>): string[][] => {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seen = new Set<string>();

  const visit = (node: string): void => {
    state.set(node, 1);
    stack.push(node);
    const deps = graph.get(node) ?? new Set<string>();
    for (const dep of deps) {
      const depState = state.get(dep) ?? 0;
      if (depState === 0) {
        visit(dep);
        continue;
      }
      if (depState === 1) {
        const idx = stack.lastIndexOf(dep);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), dep];
          const key = cycle.join(" -> ");
          if (!seen.has(key)) {
            seen.add(key);
            cycles.push(cycle);
          }
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const node of graph.keys()) {
    if ((state.get(node) ?? 0) === 0) visit(node);
  }

  return cycles;
};

/**
 * Run the static check across pages, components, and API routes.
 * Produces structured data without printing.
 */
export const checkProject = async (
  options: { fix?: boolean; typescript?: boolean } = {},
): Promise<CheckFindings> => {
  // As in a build, a folder the check cannot read is an error, not a skip.
  setStrictSourceReads(true);
  try {
    return await checkProjectFiles(options);
  } finally {
    setStrictSourceReads(undefined);
  }
};

const checkProjectFiles = async (options: {
  fix?: boolean;
  typescript?: boolean;
}): Promise<CheckFindings> => {
  const items: CheckFinding[] = [];
  const configSource = resolveConfigSourcePath();

  // The per-file checks run first: `--fix` rewrites files, and everything below should read the fixed text.
  const perFile = await runLanguageServerCheck({
    fix: options.fix,
    typescript: options.typescript,
  });
  if (options.fix && perFile.status !== "ran") {
    // Fixes are the language server's. Reporting success with nothing fixed would be a lie.
    throw new LanguageServerRequiredError(languageServerFixMessage(perFile));
  }

  const formatConfigValue = (value: unknown): string => {
    if (typeof value === "string") return `\"${value}\"`;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };

  const configErrors = validateUserConfig(userConfig, modeOverrides, {
    env: process.env,
    cwd: process.cwd(),
  });
  for (const error of configErrors) {
    const valueSuffix =
      error.value === undefined
        ? ""
        : ` (received ${formatConfigValue(error.value)})`;
    items.push({
      category: "config-validation",
      // Every one of these stops `bascik` and `bascik --build` at startup
      // (config.ts), so the check fails on it too.
      severity: "error",
      message: `${error.key}: ${error.message}${valueSuffix}`,
      locations: [{ filePath: configSource }],
    });
  }

  const needsSiteUrl =
    (BascikConfig.generate?.sitemap ?? true) ||
    (BascikConfig.generate?.robots ?? true);
  if (needsSiteUrl) {
    const siteUrl = getSiteUrl();
    if (!siteUrl) {
      const features: string[] = [];
      if (BascikConfig.generate?.sitemap ?? true)
        features.push("generate.sitemap");
      if (BascikConfig.generate?.robots ?? true)
        features.push("generate.robots");
      // A warning, not an error: the site URL is a fact about where the site
      // is deployed, usually set by the host or CI, not something wrong in
      // the code being checked. `bascik --build` still fails without it, and
      // the message says so and how to set it; `--strict` fails on it too.
      items.push({
        category: "missing-site-url",
        severity: "warning",
        message:
          `${SITE_URL_ENV_VAR} is not set, but ${features.join(" and ")} ${features.length > 1 ? "are" : "is"} enabled, ` +
          `so \`bascik --build\` fails until it is set. Set it where the build runs: ` +
          `\`${SITE_URL_ENV_VAR}=https://your-domain bascik --build\`, a \`${SITE_URL_ENV_VAR}=\` line in .env, ` +
          `or \`bascik --build --site-url https://your-domain\`. ` +
          `Or disable ${features.length > 1 ? "them" : "it"} with ${features.map((f) => `${f}: false`).join(" and ")}.`,
        locations: [{ filePath: configSource }],
      });
    }
  }

  // A rejected directory.pages is already reported above; the check then
  // runs on the default folder, which is not the user's to fix.
  const pagesRejected = configErrors.some(
    (error) => error.key === "directory.pages",
  );
  let pageList: string[] = [];
  let pagesUnreadable = false;
  try {
    pageList = (await listPages()) ?? [];
  } catch (error) {
    pagesUnreadable = true;
    if (error instanceof UnreadableFolderError)
      items.push({
        category: "pages-directory",
        severity: "error",
        message: error.message.replace(/^\[bascik\] error: /, ""),
        locations: [{ filePath: error.folder }],
      });
    else if (!pagesRejected)
      items.push({
        category: "pages-directory",
        severity: "error",
        message: `could not read pages directory "${BascikConfig.directory?.pages ?? "src/pages"}": ${error instanceof Error ? error.message : String(error)}`,
        locations: [{ filePath: configSource }],
      });
  }

  const pagesDir = resolve(
    process.cwd(),
    BascikConfig.directory?.pages ?? "src/pages",
  );
  if (
    !pagesRejected &&
    !pagesUnreadable &&
    existsSync(pagesDir) &&
    pageList.length === 0
  ) {
    items.push({
      category: "pages-directory",
      severity: "error",
      message: `directory.pages "${BascikConfig.directory?.pages ?? "src/pages"}" has no HTML pages.`,
      locations: [{ filePath: configSource }],
    });
  }

  let componentList: ComponentList = {};
  let componentFilePaths: string[] = [];
  try {
    // The language server reports the same scoping and naming findings, once and with locations, so the
    // component reader's console warnings would only repeat them (finding 105).
    setComponentWarningsSilenced(true);
    try {
      componentList = await (listComponents() as Promise<ComponentList>);
    } finally {
      setComponentWarningsSilenced(false);
    }
    componentFilePaths = Object.values(componentList)
      .map((c) => c.fileName)
      .filter((f): f is string => Boolean(f));
    // The build's template shape warnings (findings 23 and 24), so a whole
    // document saved as a component is not reported as passing.
    for (const filePath of componentFilePaths) {
      let raw: string;
      try {
        raw = stripBom(
          await withOpenFileSlot(() => readFile(filePath, "utf-8")),
        );
      } catch {
        continue;
      }
      for (const problem of templateShapeProblems(raw)) {
        items.push({
          category: problem.kind,
          severity: "warning",
          message: problem.message,
          locations: [
            {
              filePath: relative(process.cwd(), filePath).replace(/\\/g, "/"),
              line: raw.slice(0, problem.offset).split("\n").length,
            },
          ],
        });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let matchedIdClassCollision = false;
    if (error instanceof GeneratedIdClassCollisionError) {
      matchedIdClassCollision = true;
      for (const collision of error.collisions) {
        const { className, first, second } = collision;
        // The message's last two lines are the fix.
        const fix = formatGeneratedIdClassCollision(collision)
          .split("\n")
          .slice(-2)
          .map((line) => line.trim())
          .join(" ");
        items.push({
          category: "generated-id-class-collision",
          severity: "error",
          message: `<${first.component}> #${first.idName} and <${second.component}> #${second.idName} both generate the class ${className}`,
          locations: [collision.firstLocation, collision.secondLocation],
          suggestion: fix,
        });
      }
    }
    // A located syntax error (an unclosed <style>, an unbalanced brace, a
    // script that does not parse) names its own component file and line.
    const located = locateBuildError(error);
    if (located) {
      items.push({
        category: "component-syntax",
        severity: "error",
        message: message.replace(/^\[bascik\] [^:]+ in \S+:\d+: /, ""),
        locations: [
          {
            filePath: located.file,
            line: located.line,
            column: located.column,
          },
        ],
      });
    }
    const duplicateBlockRegex =
      /error:\s*two component files both define the tag <([^>]+)>\s*\n([\s\S]*?)(?:\n\n|$)/gi;
    let matchedDuplicate = false;
    let block: RegExpExecArray | null;
    while ((block = duplicateBlockRegex.exec(message)) !== null) {
      matchedDuplicate = true;
      const tag = (block[1] ?? "").toLowerCase();
      const pathMatches = (block[2] ?? "").match(/^\s+(.+)$/gm) ?? [];
      const locations = pathMatches
        .map((line) => line.trim())
        .filter(Boolean)
        .map((filePath) => ({ filePath: toDisplay(filePath) }));
      items.push({
        category: "duplicate-component-name",
        severity: "error",
        message: `duplicate component tag <${tag}> is defined by multiple files`,
        locations,
      });
    }
    if (
      error instanceof UnreadableFolderError ||
      error instanceof UnreadableSourceError
    ) {
      // Located at the folder or file, as for a pages folder, not at the config.
      items.push({
        category: "component-list",
        severity: "error",
        message: message.replace(/^\[bascik\] error: /, ""),
        locations: [
          {
            filePath:
              error instanceof UnreadableFolderError
                ? error.folder
                : error.file,
          },
        ],
      });
    } else if (!matchedDuplicate && !matchedIdClassCollision && !located) {
      items.push({
        category: "component-list",
        severity: "error",
        message,
        locations: [{ filePath: configSource }],
      });
    }

    // Scan every configured root so components outside the failing one are
    // still known and their tags are not reported as unmatched.
    const componentRoots = (
      BascikConfig.directory?.components ?? ["src/components"]
    )
      .map((root) => resolve(process.cwd(), root))
      .filter((root) => existsSync(root));
    if (componentRoots.length > 0) {
      const htmlFiles = (
        await Promise.all(
          // An unreadable folder is already reported above.
          componentRoots.map((root) =>
            deepReadDirFlat(root, /\.html$/i).catch((error: unknown) => {
              if (error instanceof UnreadableFolderError) return [];
              throw error;
            }),
          ),
        )
      ).flat();
      const nameToPaths = new Map<string, string[]>();
      for (const filePath of htmlFiles) {
        const componentName = filePath
          .replace(/^.*[\\/]/, "")
          .split(".")[0]
          .toLowerCase();
        const list = nameToPaths.get(componentName) ?? [];
        list.push(filePath);
        nameToPaths.set(componentName, list);
      }
      for (const [name, paths] of nameToPaths.entries()) {
        if (paths.length === 0) continue;
        componentList[name] = componentList[name] ?? {
          fileName: paths[0],
          fileContent: "",
        };
      }
      componentFilePaths = htmlFiles;
    }
  }

  const knownComponents = new Set(Object.keys(componentList));

  // Scan every page AND every component source file for hyphenated tags
  const allFilePaths = [...pageList, ...componentFilePaths];

  const scanResults = await Promise.all(
    allFilePaths.map(async (filePath) => {
      try {
        const html = await withOpenFileSlot(() => readFile(filePath, "utf8"));
        return {
          filePath,
          html,
          occurrences: [
            ...extractCustomTagOccurrences(html),
            ...extractUnhyphenatedTagOccurrences(html, knownComponents),
            ...extractMisspelledTagOccurrences(html, knownComponents),
          ],
          directiveScripts: extractDirectiveScripts(html),
        };
      } catch {
        return {
          filePath,
          html: "",
          occurrences: [],
          directiveScripts: [] as DirectiveScript[],
        };
      }
    }),
  );

  // A stylesheet assets.inlineStyles inlines is not copied to the output, so
  // a <link> to it left in a page or a component 404s (the build warns too).
  const pageFiles = new Set(pageList);
  for (const { filePath, html } of scanResults) {
    const fromFile = pageFiles.has(filePath) ? filePath : undefined;
    for (const link of findInlinedStylesheetLinks(html, fromFile)) {
      const before = html.slice(0, link.offset);
      items.push({
        category: "inlined-stylesheet-link",
        severity: "warning",
        message: inlinedStylesheetLinkMessage(link),
        locations: [
          {
            filePath: toDisplay(filePath),
            line: before.split("\n").length,
            column: link.offset - before.lastIndexOf("\n"),
          },
        ],
      });
    }
  }

  const isExternalTag = createExternalTagMatcher(
    BascikConfig.components?.external,
  );
  const usedComponents = new Set<string>();
  const unmatchedTagLocations = new Map<string, FindingLocation[]>();
  const addUnmatchedTag = (tag: string, location: FindingLocation): void => {
    if (isExternalTag(tag)) return;
    const list = unmatchedTagLocations.get(tag) ?? [];
    list.push(location);
    unmatchedTagLocations.set(tag, list);
  };
  const componentGraph = new Map<string, Set<string>>();
  const componentPathByName = new Map<string, string>();
  const componentNameByPath = new Map<string, string>();

  for (const [componentName, componentData] of Object.entries(componentList)) {
    const fileName = componentData.fileName;
    if (!fileName) continue;
    const canonical = canonicalPath(fileName);
    componentPathByName.set(componentName, canonical);
    componentNameByPath.set(canonical, componentName);
    componentGraph.set(canonical, new Set<string>());
  }

  // Build, server and stream scripts, their src= modules and the local modules
  // they import: a component's start tag written there is a use, and so is
  // its name as a whole string literal ("my-card", for a tag built from it).
  // A tag name built in code is not; where one is, an unused warning says so.
  const scriptReader = createScriptModuleReader();
  const scriptUses: Array<{ filePath: string; uses: ScriptUses }> = [];
  for (const { filePath, directiveScripts } of scanResults)
    for (const script of directiveScripts)
      scriptUses.push({
        filePath,
        uses: await scriptReader.readScript(script, filePath),
      });
  scriptUses.push(...scriptReader.modules);
  const computedTagSites: FindingLocation[] = [];
  for (const { filePath, uses } of scriptUses) {
    for (const [tag, line] of uses.tags) {
      if (knownComponents.has(tag)) usedComponents.add(tag);
      else if (isMisspelledInScript(tag, knownComponents))
        addUnmatchedTag(tag, { filePath: toDisplay(filePath), line });
    }
    for (const comp of knownComponents)
      if (
        !usedComponents.has(comp) &&
        (uses.text.includes(`"${comp}"`) ||
          uses.text.includes(`'${comp}'`) ||
          uses.text.includes(`\`${comp}\``))
      )
        usedComponents.add(comp);
    for (const line of uses.computedLines)
      computedTagSites.push({ filePath: toDisplay(filePath), line });
  }

  for (const { filePath, html, occurrences } of scanResults) {
    const displayPath = toDisplay(filePath);

    const ownerPath = canonicalPath(filePath);
    if (componentNameByPath.has(ownerPath)) {
      const maskedPreserve = maskPreservedSubtrees(html);
      const deps = [
        ...extractCustomTagOccurrences(maskedPreserve),
        ...extractUnhyphenatedTagOccurrences(maskedPreserve, knownComponents),
      ]
        .map((o) => o.tag)
        .filter((tag) => knownComponents.has(tag));
      for (const dep of deps) {
        const depPath = componentPathByName.get(dep);
        if (!depPath) continue;
        const edges = componentGraph.get(ownerPath) ?? new Set<string>();
        edges.add(depPath);
        componentGraph.set(ownerPath, edges);
      }
    }

    for (const { tag, line } of occurrences) {
      if (knownComponents.has(tag)) {
        usedComponents.add(tag);
      } else {
        addUnmatchedTag(tag, { filePath: displayPath, line });
      }
    }
  }

  // A component named like a native element is reported by the build; the language server has no rule for it.
  for (const name of knownComponents) {
    if (!NATIVE_HTML_ELEMENTS.has(name)) continue;
    const rawPath = componentList[name]?.fileName;
    items.push({
      category: "component-name-native-element",
      severity: "warning",
      message: `Component "${name}" has the same name as a native HTML element. This may cause unexpected behavior; consider a hyphenated name like "${suggestHyphenatedName(rawPath ?? name)}".`,
      locations: [{ filePath: rawPath ? toDisplay(rawPath) : name }],
    });
  }

  // Unmatched tags -> warnings
  for (const [tag, locations] of unmatchedTagLocations.entries()) {
    const suggestion = suggestComponentName(tag, knownComponents);
    items.push({
      category: "unmatched-tag",
      severity: "warning",
      message: `<${tag}>`,
      locations,
      suggestion,
    });
  }

  const cycles = findComponentCycles(componentGraph);
  for (const cycle of cycles) {
    const start = cycle[0];
    const sourceName = componentNameByPath.get(start);
    const sourcePath = sourceName
      ? componentList[sourceName]?.fileName
      : undefined;
    items.push({
      category: "circular-component-reference",
      severity: "error",
      message: `component cycle detected: ${cycle.map((path) => `<${componentNameByPath.get(path) ?? path}>`).join(" -> ")}`,
      locations: sourcePath ? [{ filePath: toDisplay(sourcePath) }] : [],
    });
  }

  // Route output collisions from page path resolution.
  const pagesByRouteExact = new Map<string, string[]>();
  const firstRouteByLower = new Map<
    string,
    { route: string; filePath: string }
  >();
  for (const pagePath of pageList) {
    const rel = getRelativePath(pagePath, "pages");
    const route = getHttpPath(
      rel,
      BascikConfig.directory?.pages ?? "src/pages",
    );

    const list = pagesByRouteExact.get(route) ?? [];
    list.push(pagePath);
    pagesByRouteExact.set(route, list);

    const lowerRoute = route.toLowerCase();
    const firstSeen = firstRouteByLower.get(lowerRoute);
    if (firstSeen && firstSeen.route !== route) {
      items.push({
        category: "duplicate-route-resolution",
        severity: "error",
        message: `Case-insensitive route output collision between "${firstSeen.route}" and "${route}", skipping duplicate`,
        locations: [
          { filePath: toDisplay(firstSeen.filePath) },
          { filePath: toDisplay(pagePath) },
        ],
      });
    } else if (!firstSeen) {
      firstRouteByLower.set(lowerRoute, { route, filePath: pagePath });
    }
  }
  const slashVariants = findSlashVariantRoutes(
    [...pagesByRouteExact.entries()].map(([route, files]) => ({
      route,
      filePath: files[0],
    })),
  );
  for (const { route, flatFile, indexFile } of slashVariants) {
    items.push({
      category: "duplicate-route-resolution",
      severity: "warning",
      message: `"${route}" and "${route}/" are served by different pages; keep one of them`,
      locations: [
        { filePath: toDisplay(flatFile) },
        { filePath: toDisplay(indexFile) },
      ],
    });
  }
  for (const [route, files] of pagesByRouteExact.entries()) {
    if (files.length < 2) continue;
    items.push({
      category: "duplicate-route-resolution",
      severity: "error",
      message: `Duplicate route output path "${route}", skipping duplicate`,
      locations: files.map((filePath) => ({ filePath: toDisplay(filePath) })),
    });
  }

  // ── API route table analysis (Prompt 49) ────────────────────────────
  // Whether a route file exports a handler is a per-file question and belongs to the language server. Whether two
  // files claim one URL needs every route at once, so it is checked here.
  const apiDir = resolve(
    process.cwd(),
    BascikConfig.directory?.api ?? "src/api",
  );
  if (existsSync(apiDir)) {
    const apiFiles = await scanApiRouteFiles(apiDir);
    const routesByUrl = new Map<string, string[]>();

    for (const filePath of apiFiles) {
      const normalizedApiDir = apiDir.replace(/\\/g, "/");
      const normalizedFilePath = filePath.replace(/\\/g, "/");
      let rel = normalizedFilePath.startsWith(normalizedApiDir + "/")
        ? normalizedFilePath.slice(normalizedApiDir.length + 1)
        : filePath;
      const routeUrl = fileToApiRoutePath(rel, BascikConfig.base ?? "/");

      const existing = routesByUrl.get(routeUrl);
      if (existing) {
        existing.push(filePath);
      } else {
        routesByUrl.set(routeUrl, [filePath]);
      }
    }

    // Check for collisions
    for (const [url, filePaths] of routesByUrl.entries()) {
      if (filePaths.length > 1) {
        items.push({
          category: "route-collision",
          severity: "error",
          message: `Route URL Collision: "${url}" is declared in multiple route files`,
          locations: filePaths.map((f) => ({ filePath: toDisplay(f) })),
        });
      }
    }

    // Catch-all patterns: malformed `[...name]` segments and ambiguous pairs.
    const uniqueRoutes = [...routesByUrl.entries()].map(([path, files]) => ({
      path,
      filePath: files[0],
    }));
    for (const problem of findApiRoutePatternProblems(uniqueRoutes)) {
      items.push({
        category:
          problem.kind === "ambiguous"
            ? "route-collision"
            : "invalid-catch-all",
        severity: "error",
        message: problem.message,
        locations: problem.filePaths.map((f) => ({ filePath: toDisplay(f) })),
      });
    }
  }

  // Unused components -> warnings
  const runtimeComponents = BascikConfig.components?.runtime;
  const unused = [...knownComponents].filter(
    (c) =>
      !usedComponents.has(c) &&
      !isRuntimeComponentFile(
        componentList[c]?.fileName ?? "",
        runtimeComponents,
      ),
  );
  const computedNote = computedTagNote(computedTagSites);
  for (const comp of unused) {
    const rawPath = componentList[comp]?.fileName;
    const locPath = rawPath ? toDisplay(rawPath) : comp;
    items.push({
      category: "unused-component",
      severity: "warning",
      message: comp,
      locations: [{ filePath: locPath }],
      ...(computedNote ? { note: computedNote } : {}),
    });
  }

  const distDir = resolve(process.cwd(), BascikConfig.directory?.out ?? "dist");

  // ── Request-time component rendering (prompt 157, D7) ────────────────────
  // A built site whose sidecar has page-owned server or stream entries renders
  // component tags from their output through .bascik/dist/components.json.
  // The components that manifest refused are left unexpanded at request time,
  // so each is reported with its reason; with generate.cspHashes on, so are
  // the components whose request-time output a hash-only policy cannot cover.
  items.push(...(await requestRenderFindings(distDir)));

  // ── dist/ HTML spec validation (optional parse5 dep) ─────────────────────
  // When parse5 is installed, walk every compiled HTML file in dist/ and run
  // the WHATWG HTML5 parser over it. Any parse error becomes a "dist-html-spec"
  // finding so the user sees exactly where the output is malformed.
  // When parse5 is not installed, set a hint flag so the formatter can nudge
  // the user toward installing it — without failing the check.
  let distHtmlChecked: number | null = null;
  let distHtmlFailed = 0;
  let distHtmlSpecHintNeeded = false;

  if (existsSync(distDir)) {
    const distHtmlFiles = await walkFiles(distDir, ".html");
    if (distHtmlFiles.length > 0) {
      const parse5Parse = await loadParse5();
      if (parse5Parse === null) {
        distHtmlSpecHintNeeded = true;
      } else {
        distHtmlChecked = distHtmlFiles.length;
        for (const file of distHtmlFiles) {
          let fileFailed = false;
          let html: string;
          try {
            html = await withOpenFileSlot(() => readFile(file, "utf-8"));
          } catch {
            continue;
          }
          const relPath = relative(distDir, file);
          // A tag no component matches is passed through, and a self-closing one (`<site-navv />`) is
          // a parse error in HTML: name it as the likely cause.
          const unresolved = [...unmatchedTagLocations.keys()].filter((tag) =>
            new RegExp(
              `<${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\s/>])`,
              "i",
            ).test(html),
          );
          const cause = unresolved.length
            ? `${unresolved.map((tag) => `<${tag}>`).join(", ")} has no matching component and was passed through to dist unchanged, which can cause this. Fix that first (see "Components with no matching file").`
            : undefined;
          parse5Parse(html, {
            sourceCodeLocationInfo: true,
            onParseError: (err: {
              code: string;
              startLine?: number;
              startCol?: number;
            }) => {
              fileFailed = true;
              items.push({
                category: "dist-html-spec",
                severity: "error",
                message: `[${err.code}]`,
                locations: [
                  {
                    filePath: relPath,
                    line: err.startLine,
                    column: err.startCol,
                  },
                ],
                ...(cause ? { note: cause } : {}),
              });
            },
          });
          if (fileFailed) distHtmlFailed++;
        }
      }
    }
  }

  // ── Per-file findings from the language server ───────────────────────────
  for (const diagnostic of perFile.status === "ran"
    ? perFile.diagnostics
    : []) {
    items.push({
      category: diagnostic.code ?? "language-server",
      severity: diagnostic.severity,
      message: diagnostic.message,
      locations: [
        {
          filePath: diagnostic.filePath.replace(/\\/g, "/"),
          line: diagnostic.line,
          column: diagnostic.column,
        },
      ],
      source: "language-server",
    });
  }

  const errors = items.filter((i) => i.severity === "error").length;
  const warnings = items.filter((i) => i.severity === "warning").length;

  return {
    errors,
    warnings,
    pagesChecked: pageList.length,
    componentsChecked: knownComponents.size,
    items,
    distHtmlChecked,
    distHtmlFailed,
    distHtmlSpecHintNeeded,
    perFileChecked: perFile.status === "ran" ? perFile.filesChecked : null,
    perFileHint: languageServerHint(perFile),
    fixedFiles: perFile.status === "ran" ? perFile.fixedFiles : [],
    perFileNotes: perFile.status === "ran" ? perFile.notes : [],
    perFileFormat:
      perFile.status === "ran" ? perFile.formatDiagnostic : undefined,
  };
};

/**
 * The components a server or stream script cannot return, read from the
 * manifest the last build wrote (no build script runs during a check). Nothing
 * when the built sidecar has no page-owned entries: such a site never renders
 * a component at request time.
 */
const requestRenderFindings = async (
  distDir: string,
): Promise<CheckFinding[]> => {
  const findings: CheckFinding[] = [];
  let sidecar: ServerScriptsSidecar;
  try {
    sidecar = JSON.parse(
      await readFile(
        join(privateDirFor(distDir), "server-scripts.json"),
        "utf8",
      ),
    ) as ServerScriptsSidecar;
  } catch {
    return findings;
  }
  if (!sidecar || !sidecarHasPageEntries(sidecar.scripts)) return findings;
  let manifest: Awaited<ReturnType<typeof readComponentManifest>>;
  try {
    manifest = await readComponentManifest(distDir);
  } catch {
    // A stale or unreadable manifest is a build problem; `bascik --build`
    // and `bascik --server` report it with the rebuild message.
    return findings;
  }
  if (!manifest) return findings;
  const reportCsp = Boolean(BascikConfig.generate?.cspHashes);
  for (const name of Object.keys(manifest.components).sort()) {
    const entry = manifest.components[name];
    // The manifest records the file in the form every other section
    // displays through toDisplay, so it is printed as recorded.
    const filePath = entry.filePath;
    if (entry.unsupported) {
      // The detail says what in the component triggered the reason (several
      // distinct refusals share one), so the line is something to act on.
      const { reason, detail, line } = entry.unsupported;
      findings.push({
        category: "request-render-unsupported",
        severity: "warning",
        message: `<${name}> is left unexpanded when a server or stream script returns it: ${reason}${detail ? `: ${detail}` : ""}`,
        locations: [line !== undefined ? { filePath, line } : { filePath }],
      });
      continue;
    }
    if (!reportCsp || (entry.cspStable.style && entry.cspStable.script))
      continue;
    const causes: string[] = [];
    if (!entry.cspStable.style)
      causes.push("its stylesheet is emitted per instance");
    if (!entry.cspStable.script)
      causes.push("its client scripts embed the instance id");
    findings.push({
      category: "request-render-csp-unstable",
      severity: "warning",
      message: `<${name}> rendered from script output is not covered by csp-hashes.json: ${causes.join(" and ")}`,
      locations: [{ filePath }],
    });
  }
  return findings;
};

/** Category descriptive headers and explanations. */
const CATEGORY_META: Record<string, { title: string; description: string }> = {
  "request-render-unsupported": {
    title: "Components a server or stream script cannot return",
    description:
      "A data-bascik-server or data-bascik-stream script that returns one of these\n" +
      "tags leaves it unexpanded, for the reason listed: the component binds a\n" +
      "prop to an attribute scoping rewrites, embeds the instance id in a server\n" +
      "or stream script body, runs its server or stream script with per-instance\n" +
      "class names (a stylesheet using url(#id), or scoping.deduplicateCss: false),\n" +
      "reads the page context from a build script, binds the src of a directive\n" +
      "script, or cannot be recorded as a scoping template. The compatibility\n" +
      "table documents each reason and how to restructure the component:\n" +
      "https://bascik.dev/compatibility#request-time-component-rendering",
  },
  "request-render-csp-unstable": {
    title: "Components without stable CSP hashes at request time",
    description:
      "generate.cspHashes is on, but these components embed the instance id in\n" +
      "their stylesheet or client scripts, so a server or stream script that\n" +
      "returns them cannot satisfy a hash-only Content-Security-Policy.",
  },
  "generated-id-class-collision": {
    title: "Components whose #id rules generate one class",
    description:
      "An #id rule becomes the class b_id_<component>_<id>, so an underscore in a\n" +
      "component name or an id can let two components spell the same class, and\n" +
      "each rule would style the other's element. Builds stop on it too.",
  },
  "component-name-native-element": {
    title: "Components named like a native element",
    description:
      "A component whose file name is a native HTML element name (header, dialog, svg) can\nshadow the element. Rename it with a hyphen.",
  },
  "unmatched-tag": {
    title: "Components with no matching file",
    description:
      "These are either typos, or third-party web components. Bascik does not\ntranspile them; they are passed through to the browser unchanged.\nDeclare intentional ones in components.external to hide them.",
  },
  "unused-component": {
    title: "Unused components",
    // A component returned only from a server or stream script is placed on
    // no page by design (prompt 157), so "safe to delete" names those too.
    description:
      "Never written as a tag in a page, a component, a build, server or stream\nscript, or a local module one imports. Safe to delete, unless a script\nbuilds the tag name in code, which this check cannot follow (a note says\nwhere one does).",
  },
  "route-collision": {
    title: "API route collisions",
    description:
      "Multiple API route files resolve to the same URL path, or to ambiguous catch-all patterns.",
  },
  "invalid-catch-all": {
    title: "Invalid API catch-all routes",
    description:
      "A catch-all must be a named, whole, final segment such as [...path].",
  },
  "config-validation": {
    title: "Configuration validation",
    description:
      "Configuration keys, values, and path references that need correction.",
  },
  "inlined-stylesheet-link": {
    title: "Links to a stylesheet that is not in the output",
    description:
      "assets.inlineStyles puts a stylesheet into every page's <head> instead of\n" +
      "copying it to the output, and pages.excludeFromBuild leaves one out. A\n" +
      '<link rel="stylesheet"> to either answers 404. Each line says what to do.',
  },
  "missing-site-url": {
    title: "Missing site URL",
    description: `Features requiring ${SITE_URL_ENV_VAR} are enabled but no site URL is configured.`,
  },
  "duplicate-component-name": {
    title: "Duplicate component names",
    description: "Multiple component files define the same tag name.",
  },
  "circular-component-reference": {
    title: "Circular component references",
    description:
      "Component templates reference each other in a cycle, which causes runaway expansion.",
  },
  "pages-directory": {
    title: "Pages directory issues",
    description:
      "The configured pages directory must exist, be readable, and contain at least one HTML page.",
  },
  "duplicate-route-resolution": {
    title: "Duplicate route resolution",
    description: "Multiple pages resolve to the same route path.",
  },
  "component-syntax": {
    title: "Component syntax errors",
    description:
      "The build stops here: the component would ship markup, CSS, or JavaScript the browser cannot read.",
  },
  "component-document": {
    title: "Components saved as whole documents",
    description:
      "Every page that uses the component gets its doctype, <html>, <head>, or <body> pasted into the page body.",
  },
  "native-slot-element": {
    title: "Native <slot> elements in components",
    description:
      "A <slot> outside a shadow root is left in the output as written; Bascik slots use data-bascik-slot.",
  },
  "component-list": {
    title: "Component scan failures",
    description:
      "Component discovery failed and needs correction before a reliable check run.",
  },
  "dist-html-spec": {
    title: "dist/ HTML spec violations (WHATWG HTML5)",
    description:
      "parse5 detected parse errors in compiled HTML files. These represent\n" +
      "structural defects that a spec-compliant parser would reject. Run\n" +
      "`bascik --build` again after fixing the underlying source.",
  },
};

const plural = (count: number, word: string): string =>
  `${count} ${word}${count !== 1 ? "s" : ""}`;

/** The lines under the summary: what else was checked, what was skipped, and what `--fix` rewrote. */
const statusLines = (findings: CheckFindings): string[] => {
  const lines: string[] = [];
  if ((findings.distHtmlChecked ?? null) !== null) {
    const checked = findings.distHtmlChecked as number;
    // `distHtmlFailed` is what the check counted; findings assembled without
    // it (a hand-built report) fall back to the files the items name.
    const failing =
      findings.distHtmlFailed ??
      new Set(
        findings.items
          .filter((item) => item.category === "dist-html-spec")
          .map((item) => item.locations[0]?.filePath),
      ).size;
    lines.push(
      failing === 0
        ? // What parse5 reports, not a validation claim: a whole document
          // pasted into a body parses without one (finding 24).
          `✓ parse5 reported no parse errors in ${plural(checked, "dist/ HTML file")}`
        : `✗ ${failing} of ${plural(checked, "dist/ HTML file")} ${failing === 1 ? "has" : "have"} WHATWG spec violations (parse5)`,
    );
  } else if (findings.distHtmlSpecHintNeeded) {
    lines.push(
      "ℹ  dist/ HTML not validated — install parse5 to enable WHATWG spec checking",
    );
  }
  if ((findings.perFileChecked ?? null) !== null) {
    lines.push(
      `✓ ${plural(findings.perFileChecked as number, "file")} checked by @bascik/language-server`,
    );
  } else if (findings.perFileHint) {
    lines.push(`ℹ  ${findings.perFileHint}`);
  }
  for (const note of findings.perFileNotes ?? []) lines.push(`ℹ  ${note}`);
  if (findings.fixedFiles?.length) {
    lines.push(
      `✓ fixed ${plural(findings.fixedFiles.length, "file")}: ${findings.fixedFiles.join(", ")}`,
    );
  }
  return lines;
};

/** A per-file finding rebuilt as the language server reports it, so both commands print it the same way. */
const toLanguageServerDiagnostic = (
  item: CheckFinding,
): LanguageServerDiagnostic => ({
  filePath: item.locations[0]?.filePath ?? "",
  line: item.locations[0]?.line ?? 1,
  column: item.locations[0]?.column ?? 1,
  severity: item.severity,
  code: item.category === "language-server" ? undefined : item.category,
  message: item.message,
});

const perFileSection = (
  findings: CheckFindings,
  items: CheckFinding[],
): string => {
  const render =
    findings.perFileFormat ??
    ((d: LanguageServerDiagnostic) =>
      `${d.filePath}:${d.line}:${d.column} - ${d.severity}: ${d.code ? `(${d.code}) ` : ""}${d.message}`);
  const color = stdout.green("x") !== "x";
  const lines = items
    .map(toLanguageServerDiagnostic)
    .sort(
      (a, b) =>
        a.filePath.localeCompare(b.filePath) ||
        a.line - b.line ||
        a.column - b.column,
    )
    .map((diagnostic) => `  ${render(diagnostic, color)}`);
  return (
    `Per-file checks (${items.length})\n` +
    "  Reported by @bascik/language-server, the engine the editor uses. Run it on its own\n" +
    "  with `npx bascik-language-server --check`.\n\n" +
    `${lines.join("\n")}\n`
  );
};

/**
 * Format check findings into human-readable console output.
 */
export const formatFindingsHuman = (findings: CheckFindings): string => {
  const sections: string[] = ["bascik --check\n"];

  // Project findings are grouped by rule. Per-file findings are listed by file, as the editor shows them.
  const grouped = new Map<string, CheckFinding[]>();
  const perFileItems: CheckFinding[] = [];
  for (const item of findings.items) {
    if (item.source === "language-server") {
      perFileItems.push(item);
      continue;
    }
    const list = grouped.get(item.category) ?? [];
    list.push(item);
    grouped.set(item.category, list);
  }

  if (findings.items.length === 0) {
    const warnNote =
      findings.warnings > 0 ? ` (${findings.warnings} warnings)` : "";
    const status = statusLines(findings)
      .map((line) => `\n${line}`)
      .join("");
    return `bascik --check\n\n✓ ${findings.pagesChecked} page${findings.pagesChecked !== 1 ? "s" : ""} and ${findings.componentsChecked} component${findings.componentsChecked !== 1 ? "s" : ""} checked — no errors${warnNote}${status}`;
  }

  for (const [category, items] of grouped.entries()) {
    const meta = CATEGORY_META[category] ?? {
      title: category,
      description: "",
    };
    const count = items.length;
    let section = `${meta.title} (${count})\n`;
    if (meta.description) {
      const indented = meta.description
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
      section += `${indented}\n\n`;
    }

    for (const item of items) {
      if (category === "unmatched-tag") {
        const locStr = item.locations
          .map((loc) =>
            loc.line !== undefined
              ? `${loc.filePath}:${loc.line}`
              : loc.filePath,
          )
          .join(", ");
        const tagFormatted = item.message.padEnd(18);
        section += `  ${tagFormatted} ${locStr}\n`;
        if (item.suggestion) {
          section += `                     did you mean <${item.suggestion}>?\n`;
        }
      } else if (category === "unused-component") {
        const loc = item.locations[0]?.filePath ?? item.message;
        section += `  ${loc}\n`;
        if (item.note) section += `      ${item.note}\n`;
      } else if (category === "route-collision") {
        section += `  ${item.message}\n`;
        for (const loc of item.locations) {
          section += `    - ${loc.filePath}\n`;
        }
      } else {
        const locStr = item.locations
          .map((loc) =>
            loc.line !== undefined
              ? `${loc.filePath}:${loc.line}${loc.column !== undefined ? `:${loc.column}` : ""}`
              : loc.filePath,
          )
          .join(", ");
        section += `  ${item.message} (${locStr})\n`;
        if (item.note) section += `      ${item.note}\n`;
      }
    }
    sections.push(section);
  }

  if (perFileItems.length > 0)
    sections.push(perFileSection(findings, perFileItems));

  const symbol = findings.errors > 0 ? "✗" : "✓";
  const summary = [
    `${symbol} ${findings.errors} error${findings.errors !== 1 ? "s" : ""}, ${findings.warnings} warning${findings.warnings !== 1 ? "s" : ""}`,
    ...statusLines(findings),
  ].join("\n");
  sections.push(summary);

  return sections.join("\n");
};

export interface CheckJsonOutput {
  errors: number;
  warnings: number;
  pagesChecked: number;
  componentsChecked: number;
  distHtmlChecked: number | null;
  /** How many of the checked dist/ HTML files have a parse error. */
  distHtmlFailed: number;
  distHtmlSpecHintNeeded: boolean;
  /** Files the language server checked, or null when it is not installed or too old. */
  perFileChecked: number | null;
  /** True when the per-file checks were skipped because the language server is missing or too old. */
  perFileHintNeeded: boolean;
  /** What the per-file checks could not do, one line each, such as `--typescript` without a usable TypeScript. */
  perFileNotes: string[];
  fixedFiles: string[];
  findings: Array<{
    category: string;
    severity: FindingSeverity;
    message: string;
    locations: FindingLocation[];
    suggestion?: string;
    /** A caveat, such as an unused component a tag name built in code may use. */
    note?: string;
    /** `language-server` for per-file findings; absent for the project checks. */
    source?: "language-server";
  }>;
}

/**
 * Format check findings as a JSON string matching the documented schema.
 */
export const formatFindingsJson = (findings: CheckFindings): string => {
  const output: CheckJsonOutput = {
    errors: findings.errors,
    warnings: findings.warnings,
    pagesChecked: findings.pagesChecked,
    componentsChecked: findings.componentsChecked,
    distHtmlChecked: findings.distHtmlChecked,
    distHtmlFailed: findings.distHtmlFailed ?? 0,
    distHtmlSpecHintNeeded: findings.distHtmlSpecHintNeeded,
    perFileChecked: findings.perFileChecked ?? null,
    perFileHintNeeded: Boolean(findings.perFileHint),
    perFileNotes: findings.perFileNotes ?? [],
    fixedFiles: findings.fixedFiles ?? [],
    findings: findings.items.map((item) => ({
      category: item.category,
      severity: item.severity,
      message: item.message,
      locations: item.locations,
      ...(item.suggestion ? { suggestion: item.suggestion } : {}),
      ...(item.note ? { note: item.note } : {}),
      ...(item.source ? { source: item.source } : {}),
    })),
  };
  return JSON.stringify(output, null, 2);
};

/** The open-tag scans `bascik --check` runs, for the linear-time tests. */
export const __checkScansForTests = {
  extractDirectiveScripts,
  maskPreservedSubtrees,
};
