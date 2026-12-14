import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
import {
  compileDirectiveTypeScript,
  isTypeScriptDirectiveScript,
} from "./typescript.ts";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { BascikConfig } from "./config.ts";
import { getSiteUrl } from "./environment.ts";
import { pathToFileURL } from "node:url";
import { cleanStackTrace, remapRewrittenColumns } from "./stack-trace.ts";
import {
  directiveSourcePosition,
  padToSourcePosition,
} from "./directive-source.ts";
import { getProjectPath, getRelativePath } from "./file-system.ts";
import { findComponentRoot } from "./component-roots.ts";
import { getHttpPath } from "./paths.ts";
import { echoScriptOutput, runDirectiveHandler } from "./script-runner.ts";
import { timeScript } from "./event-stream.ts";
import {
  LeadingSlashSpecifierError,
  resolveScriptSrcPath,
  rewriteModuleSpecifiersWithEdits,
  type SpecifierEdit,
} from "./module-specifiers.ts";
import { getImportRoot } from "./import-root.ts";
import { pruneStaleTempModules } from "./script-cache.ts";
import {
  ATTR,
  ROUTES_FLAG,
  ANY_BUILD_FLAG,
  SERVER_FLAG,
  STREAM_FLAG,
  SCRIPT_END_TAG,
  SCRIPT_TAG_PREFIX,
  getHtmlAttributeValue,
  scriptOpenTag,
} from "./html-patterns.ts";
import type { RouteEntry } from "./types.ts";

import { extractRouteParamNames, isDynamicRoute } from "./route-matching.ts";

export { extractRouteParamNames, isDynamicRoute };

/** The path relative to `directory.pages` with forward slashes, or undefined when outside it. */
const pagesRelativePath = (filePath: string): string | undefined => {
  const pagesRoot = resolve(
    process.cwd(),
    BascikConfig.directory?.pages ?? "src/pages",
  );
  const rel = relative(pagesRoot, resolve(process.cwd(), filePath));
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  ) {
    return undefined;
  }
  return rel.replace(/\\/g, "/");
};

/**
 * The part of a page's path that names its route: the path relative to
 * `directory.pages`. Folders above the pages directory
 * (`~/Projects [2026]/site/src/pages/...`) are not part of any route, so a
 * bracket in one of them must not make a page a `[param]` template. A path
 * outside the pages directory (a hand-built path in a test) is used as given.
 */
export const pageRoutePath = (pagePath: string): string =>
  pagesRelativePath(pagePath) ?? pagePath;

/** True when the page is a `[param]` template: a bracket inside `directory.pages`. */
export const isDynamicPagePath = (pagePath: string): boolean =>
  isDynamicRoute(pageRoutePath(pagePath));

/** Ordered param names of a page template, from its path inside `directory.pages`. */
export const extractPageRouteParamNames = (pagePath: string): string[] =>
  extractRouteParamNames(pageRoutePath(pagePath));

/** Match dynamic bracket segments like `[slug]` or `[category]`. */
const DYNAMIC_ROUTE_RE = /\[([^\]/\\\s]+)\]/g;

/** Match invalid filename / path traversal characters in route param values. */
const INVALID_PARAM_CHARS_RE = /[<>:"/\\|?*\x00-\x1F#%&'+ ]/;
const WINDOWS_RESERVED_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const ROUTES_SCRIPT_RE = new RegExp(
  `${SCRIPT_TAG_PREFIX}(?:\\s+${ATTR})*\\s+${ROUTES_FLAG}(?:\\s+${ATTR})*\\s*>([\\s\\S]*?)${SCRIPT_END_TAG}`,
  "gi",
);

const ROUTES_BUILD_CONFLICT_RE = new RegExp(
  `${SCRIPT_TAG_PREFIX}(?:\\s+${ATTR})*\\s+${ANY_BUILD_FLAG}(?:\\s+${ATTR})*\\s*>`,
  "i",
);

const ROUTES_SERVER_CONFLICT_RE = new RegExp(
  `${SCRIPT_TAG_PREFIX}(?:\\s+${ATTR})*\\s+${SERVER_FLAG}(?:\\s+${ATTR})*\\s*>`,
  "i",
);

const ROUTES_STREAM_CONFLICT_RE = new RegExp(
  `${SCRIPT_TAG_PREFIX}(?:\\s+${ATTR})*\\s+${STREAM_FLAG}(?:\\s+${ATTR})*\\s*>`,
  "i",
);

/** Substitute params into the template path to get the source-relative output path. */
export const resolveRoutePath = (
  pagePath: string,
  params: Record<string, string | number>,
): string => {
  return pagePath.replace(DYNAMIC_ROUTE_RE, (_match, paramName) => {
    const val = params[paramName];
    return val !== undefined ? String(val) : _match;
  });
};

/**
 * Compute the normalized root-relative route path for a page file.
 * e.g.
 * - '/app/src/pages/index.html' -> '/'
 * - '/app/src/pages/about.html' -> '/about'
 * - '/app/src/pages/blog/index.html' -> '/blog/'
 * - '/app/src/pages/guides/getting-started.html' -> '/guides/getting-started'
 * - '/app/src/pages/posts/[slug].html' with { params: { slug: 'hello-world' } } -> '/posts/hello-world'
 */
export const computePagePath = (
  pageFilePath: string,
  pagesDir: string = BascikConfig.directory?.pages ?? "src/pages",
  dynamicRoute?:
    { params?: Record<string, string | number> } | RouteEntry | null,
): string => {
  let resolvedPagePath = pageFilePath;
  if (dynamicRoute && dynamicRoute.params) {
    resolvedPagePath = resolveRoutePath(resolvedPagePath, dynamicRoute.params);
  }
  return getHttpPath(resolvedPagePath, pagesDir);
};

/** Validate route entries returned by a routes script. Returns valid entries and warning strings. */
export const validateRouteList = (
  rawRoutes: unknown,
  paramNames: string[],
): { routes: RouteEntry[]; warnings: string[]; error?: string } => {
  if (!Array.isArray(rawRoutes)) {
    return {
      routes: [],
      warnings: [],
      error: `Routes script must return an array of route objects, received: ${rawRoutes === null ? "null" : typeof rawRoutes}`,
    };
  }

  const routes: RouteEntry[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < rawRoutes.length; i++) {
    const item = rawRoutes[i];
    if (
      item === null ||
      typeof item !== "object" ||
      !("params" in item) ||
      item.params === null ||
      typeof item.params !== "object" ||
      Array.isArray(item.params)
    ) {
      warnings.push(
        `Route item at index ${i} is missing required "params" object: ${JSON.stringify(item)} (shorthand [{ key: value }] is not supported)`,
      );
      continue;
    }

    const params = (item as { params: Record<string, unknown>; data?: unknown })
      .params;
    let valid = true;

    for (const paramName of paramNames) {
      if (!(paramName in params)) {
        warnings.push(
          `Route item at index ${i} is missing required param "${paramName}": ${JSON.stringify(params)}`,
        );
        valid = false;
        break;
      }

      const val = params[paramName];
      if (typeof val !== "string" && typeof val !== "number") {
        warnings.push(
          `Route item at index ${i} has invalid param "${paramName}": expected string or number, received ${typeof val}`,
        );
        valid = false;
        break;
      }

      const strVal = String(val);
      if (strVal.length === 0) {
        warnings.push(
          `Route item at index ${i} has empty param "${paramName}"`,
        );
        valid = false;
        break;
      }

      if (
        strVal === ".." ||
        strVal.includes("..") ||
        strVal.includes("/") ||
        strVal.includes("\\")
      ) {
        warnings.push(
          `Route item at index ${i} contains illegal path traversal characters in param "${paramName}": "${strVal}"`,
        );
        valid = false;
        break;
      }

      if (strVal.startsWith(".")) {
        warnings.push(
          `Route item at index ${i} has leading dot in param "${paramName}": "${strVal}"`,
        );
        valid = false;
        break;
      }

      if (WINDOWS_RESERVED_NAMES.has(strVal.toLowerCase())) {
        warnings.push(
          `Route item at index ${i} uses Windows reserved device name in param "${paramName}": "${strVal}"`,
        );
        valid = false;
        break;
      }

      if (INVALID_PARAM_CHARS_RE.test(strVal)) {
        warnings.push(
          `Route item at index ${i} contains illegal filename or URL characters in param "${paramName}": "${strVal}"`,
        );
        valid = false;
        break;
      }
    }

    if (valid) {
      const cleanParams: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(params)) {
        if (typeof v === "string" || typeof v === "number") {
          cleanParams[k] = v;
        }
      }
      routes.push({
        params: cleanParams,
        ...(item.data !== undefined ? { data: item.data } : {}),
      });
    }
  }

  return { routes, warnings };
};

/** Detect exact and case-insensitive duplicate output paths. */
export const dedupeRoutes = (
  pagePath: string,
  routes: RouteEntry[],
): { routes: RouteEntry[]; warnings: string[] } => {
  const seenExact = new Set<string>();
  const seenCaseInsensitive = new Map<string, string>();
  const deduped: RouteEntry[] = [];
  const warnings: string[] = [];

  for (const route of routes) {
    const resolvedPath = resolveRoutePath(pagePath, route.params);
    if (seenExact.has(resolvedPath)) {
      warnings.push(
        `Duplicate route output path "${resolvedPath}", skipping duplicate`,
      );
      continue;
    }

    const lowerPath = resolvedPath.toLowerCase();
    if (seenCaseInsensitive.has(lowerPath)) {
      const first = seenCaseInsensitive.get(lowerPath);
      warnings.push(
        `Case-insensitive route output collision between "${first}" and "${resolvedPath}", skipping duplicate`,
      );
      continue;
    }

    seenExact.add(resolvedPath);
    seenCaseInsensitive.set(lowerPath, resolvedPath);
    deduped.push(route);
  }

  return { routes: deduped, warnings };
};

export interface ExecuteRoutesResult {
  routes: RouteEntry[] | null;
  cleanedHtml: string;
  /**
   * The entries the script returned that were skipped, each with its reason
   * (a missing or invalid param, a duplicate output path), as the warnings
   * printed for them say.
   */
  rejected?: string[];
  /**
   * Why a template produced no routes when it could not run its script and
   * `scripts.onRoutesScriptError` let the run go on (`warn`, `ignore`), or
   * when it has no routes script. With `error`, the failure is thrown.
   */
  failure?: string;
}

/**
 * Execute `<script data-bascik-routes>` in the given page HTML.
 *
 * - If the file has bracket placeholders and a routes script, runs it and returns the route list.
 * - Removes the `<script data-bascik-routes>` tag from the HTML.
 * - If the file is not dynamic, returns `routes: null` and strips any misplaced routes tags with a warning.
 * - If the file is dynamic but has no routes script, warns and returns `routes: []`.
 */
export const executeRoutesScript = async (
  html: string,
  filePath?: string,
): Promise<ExecuteRoutesResult> => {
  const matches = [...html.matchAll(ROUTES_SCRIPT_RE)];
  const relPath = filePath
    ? relative(process.cwd(), filePath).replace(/\\/g, "/")
    : "unknown";
  // Where a routes tag is in the file as written, named as a stack frame names it.
  const tagLocation = (tagIndex: number, tag: string): string => {
    if (!filePath) return "";
    const { tagLine, tagColumn } = directiveSourcePosition(html, tagIndex, tag);
    return ` in "${getProjectPath(filePath)}" at (line ${tagLine}, column ${tagColumn})`;
  };

  if (matches.length > 1) {
    const loc = tagLocation(
      matches[1].index ?? 0,
      scriptOpenTag(matches[1][0], matches[1][1]),
    );
    throw new Error(
      `[bascik] error: More than one <script data-bascik-routes> tag found${loc}. A page has exactly one route list.`,
    );
  }

  if (matches.length === 0) {
    if (filePath && isDynamicPagePath(filePath)) {
      console.warn(
        `[bascik] warning: Bracket filename "${getRelativePath(filePath, "pages")}" has no <script data-bascik-routes> tag. Skipping template.`,
      );
      return {
        routes: [],
        cleanedHtml: html,
        failure: "The page has no <script data-bascik-routes> tag.",
      };
    }
    return { routes: null, cleanedHtml: html };
  }

  const match = matches[0];
  const [fullTag, scriptContent] = match;
  const index = match.index ?? 0;
  const openTag = scriptOpenTag(fullTag, scriptContent);

  if (ROUTES_BUILD_CONFLICT_RE.test(openTag)) {
    throw new Error(
      `[bascik] error: <script> tag has both data-bascik-routes and data-bascik-build${tagLocation(index, openTag)}. Remove one of the attributes.`,
    );
  }

  if (ROUTES_SERVER_CONFLICT_RE.test(openTag)) {
    throw new Error(
      `[bascik] error: <script> tag has both data-bascik-routes and data-bascik-server${tagLocation(index, openTag)}. Remove one of the attributes.`,
    );
  }

  if (ROUTES_STREAM_CONFLICT_RE.test(openTag)) {
    throw new Error(
      `[bascik] error: <script> tag has both data-bascik-routes and data-bascik-stream${tagLocation(index, openTag)}. Remove one of the attributes.`,
    );
  }

  const cleanedHtml = html.slice(0, index) + html.slice(index + fullTag.length);

  // The folder-name fallbacks only apply outside directory.pages: a project
  // living under a folder called `components` still has pages.
  const isComponent =
    filePath &&
    (findComponentRoot(filePath) !== undefined ||
      (pagesRelativePath(filePath) === undefined &&
        (filePath.includes("/components/") ||
          filePath.includes("\\components\\") ||
          filePath.startsWith("components/") ||
          filePath.startsWith("components\\"))));
  if (isComponent) {
    console.warn(
      `[bascik] warning: <script data-bascik-routes> inside a component ("${getRelativePath(filePath, "components")}") will be ignored.`,
    );
    return { routes: null, cleanedHtml };
  }

  if (filePath && !isDynamicPagePath(filePath)) {
    console.warn(
      `[bascik] warning: <script data-bascik-routes> found in "${getRelativePath(filePath, "pages")}" which has no bracket parameters. The tag will be ignored.`,
    );
    return { routes: null, cleanedHtml };
  }

  const importRoot = getImportRoot();

  // A leading-slash specifier or src= is a hard error regardless of
  // onRoutesScriptError: it is a syntax mistake in the author's HTML, not a
  // runtime failure of their script.
  // Recorded when the page was read; `html` itself is the page as written when it was not.
  const position = directiveSourcePosition(html, index, openTag);
  const locate = (): string => {
    if (!filePath) return "";
    return ` (in "${getProjectPath(filePath)}" at line ${position.tagLine}, column ${position.tagColumn})`;
  };
  const rethrowLeadingSlash = (err: unknown): never => {
    if (err instanceof LeadingSlashSpecifierError) {
      throw new Error(`[bascik] error: ${err.message}${locate()}`, {
        cause: err,
      });
    }
    throw err;
  };

  let trimmedScript = scriptContent.trim();
  // The module keeps the script untrimmed, so its lines and columns stay where they are in the file.
  let moduleSource = scriptContent;
  let moduleFilePath: string | undefined;
  const srcAttribute = getHtmlAttributeValue(openTag, "src");
  // Browsers run only the file when a script has src=; build and server
  // scripts reject the same ambiguous tag.
  if (srcAttribute && trimmedScript) {
    throw new Error(
      `[bascik] error: <script> tag has both src="${srcAttribute}" and an inline body${tagLocation(index, openTag)}. A script with src= runs only that file, as in a browser: move the body into "${srcAttribute}" or remove src=.`,
    );
  }
  if (!trimmedScript) {
    const srcPath = srcAttribute;
    if (srcPath) {
      const containingDir = filePath
        ? dirname(resolve(process.cwd(), filePath))
        : process.cwd();
      let resolvedPath: string;
      try {
        resolvedPath = resolveScriptSrcPath(srcPath, containingDir, importRoot);
      } catch (err) {
        return rethrowLeadingSlash(err);
      }
      moduleFilePath = resolvedPath;
      try {
        trimmedScript = await readFile(resolvedPath, "utf8");
        moduleSource = trimmedScript;
      } catch (err) {
        // The missing file is the failure, not the empty module that would
        // otherwise run and report a missing default export.
        if (
          (BascikConfig.scripts?.onRoutesScriptError ?? "error") === "error"
        ) {
          const reason = err instanceof Error ? err.message : String(err);
          const errorMsg = `[bascik] routes script error${tagLocation(index, openTag)}:\nCannot read routes script src "${srcPath}" (${getProjectPath(resolvedPath)}): ${reason}`;
          console.error(errorMsg);
          throw new Error(errorMsg, { cause: err });
        }
        if (BascikConfig.scripts?.onRoutesScriptError !== "ignore")
          console.warn(
            '[bascik] warning: Failed to read routes script src "%s":',
            srcPath,
            err,
          );
        return {
          routes: [],
          cleanedHtml,
          failure: `Cannot read routes script src "${srcPath}" (${getProjectPath(resolvedPath)}): ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }

  const tempDir = join(process.cwd(), "node_modules", ".cache", "bascik");
  await mkdir(tempDir, { recursive: true });
  // A process killed while a routes or build script ran left its module.
  await pruneStaleTempModules(tempDir);
  const tmpPath = join(
    tempDir,
    `routes-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
  );

  // A `src=` script is its own file, so its errors name that file and its lines.
  const moduleSourcePath = moduleFilePath
    ? relative(process.cwd(), moduleFilePath).replace(/\\/g, "/")
    : relPath;
  const sourceUrlComment =
    filePath || moduleFilePath ? `\n//# sourceURL=${moduleSourcePath}` : "";

  const siteUrl = getSiteUrl();
  const extraEnv: Record<string, string> = {
    BASCIK_SOURCE_FILE: filePath ?? "",
    BASCIK_PAGE_FILE: filePath ?? "",
    BASCIK_PAGE_PATH: filePath
      ? computePagePath(filePath, BascikConfig.directory?.pages ?? "src/pages")
      : "",
    BASCIK_PAGES_DIR: resolve(process.cwd(), BascikConfig.directory.pages),
    BASCIK_BUILD: BascikConfig.isBuild ? "1" : "0",
  };
  // Only set BASCIK_SITE_URL when a value exists: an absent key lets scripts
  // distinguish "unset" from "empty".
  if (siteUrl !== undefined) {
    extraEnv.BASCIK_SITE_URL = siteUrl;
  }

  const scriptBaseDir = moduleFilePath
    ? dirname(moduleFilePath)
    : filePath
      ? dirname(resolve(process.cwd(), filePath))
      : process.cwd();
  let preparedScript: string;
  let specifierEdits: SpecifierEdit[];
  try {
    // Padded first, so the rewrite's edits are in the file's own lines and columns.
    // Without a known file there are no file lines to line up with.
    const padded =
      moduleFilePath || !filePath
        ? moduleSource
        : padToSourcePosition(
            moduleSource,
            position.bodyLine,
            position.bodyColumn,
          );
    // TypeScript (a marked tag, or a `.ts` src) becomes JavaScript before
    // its imports are rewritten. Strip-only keeps every line and column.
    const javascript = isTypeScriptDirectiveScript(
      openTag,
      moduleFilePath ? moduleSourcePath : undefined,
    )
      ? await compileDirectiveTypeScript(
          padded,
          moduleSourcePath,
          moduleFilePath ? "companion" : "inline",
          moduleFilePath || !filePath
            ? undefined
            : { line: position.tagLine, column: position.tagColumn },
        )
      : padded;
    ({ code: preparedScript, edits: specifierEdits } =
      rewriteModuleSpecifiersWithEdits(javascript, scriptBaseDir, {
        importRoot,
      }));
  } catch (err) {
    return rethrowLeadingSlash(err);
  }

  let handlerResult: unknown = [];
  try {
    await writeFile(tmpPath, preparedScript + sourceUrlComment, "utf8");
    const { result, stdout, stderr } = await timeScript("routes", relPath, () =>
      runDirectiveHandler<unknown[]>(tmpPath, "routes", { extraEnv }),
    );
    echoScriptOutput({ stdout, stderr });
    handlerResult = result;
  } catch (err: any) {
    // The script's own output, printed once. Its error report is the message below.
    echoScriptOutput({ stdout: err?.stdout, stderr: err?.stderr });
    const msg = err instanceof Error ? err.message : String(err);
    // The module is padded to the file's own lines, so only the temp path needs renaming,
    // and columns after a rewritten import on the same line need putting back.
    const remapped = remapRewrittenColumns(
      msg,
      [tmpPath, pathToFileURL(tmpPath).href, moduleSourcePath],
      specifierEdits,
    );
    const cleanedMsg = cleanStackTrace(remapped, tmpPath, moduleSourcePath, 1);
    const errorMsg = `[bascik] routes script error${tagLocation(index, openTag)}`;
    const behavior = BascikConfig.scripts?.onRoutesScriptError ?? "error";
    if (behavior === "error") {
      console.error(`${errorMsg}:\n${cleanedMsg}`);
      throw new Error(`${errorMsg}:\n${cleanedMsg}`);
    } else if (behavior === "warn") {
      console.warn(`${errorMsg}:\n${cleanedMsg}`);
    }
    return { routes: [], cleanedHtml, failure: `${errorMsg}:\n${cleanedMsg}` };
  } finally {
    await unlink(tmpPath).catch(() => {});
  }

  const paramNames = filePath ? extractPageRouteParamNames(filePath) : [];
  const {
    routes: parsedRoutes,
    warnings: parseWarnings,
    error: parseError,
  } = validateRouteList(handlerResult, paramNames);

  if (parseError) {
    const errorMsg = `[bascik] routes script error${tagLocation(index, openTag)}`;
    const behavior = BascikConfig.scripts?.onRoutesScriptError ?? "error";
    if (behavior === "error") {
      console.error(`${errorMsg}:\n${parseError}`);
      throw new Error(`${errorMsg}:\n${parseError}`);
    } else if (behavior === "warn") {
      console.warn(`${errorMsg}:\n${parseError}`);
    }
    return { routes: [], cleanedHtml, failure: `${errorMsg}:\n${parseError}` };
  }

  for (const w of parseWarnings) {
    console.warn(`[bascik] route warning in "${relPath}": ${w}`);
  }

  const { routes: dedupedRoutes, warnings: dedupeWarnings } = dedupeRoutes(
    filePath ?? "",
    parsedRoutes,
  );
  for (const w of dedupeWarnings) {
    console.warn(`[bascik] route warning in "${relPath}": ${w}`);
  }

  if (dedupedRoutes.length === 0) {
    console.warn(
      `[bascik] warning: routes template "${relPath}" produced 0 routes.`,
    );
  }

  return {
    routes: dedupedRoutes,
    cleanedHtml,
    rejected: [...parseWarnings, ...dedupeWarnings],
  };
};
