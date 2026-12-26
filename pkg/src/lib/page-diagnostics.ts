import { getCompilationPageErrorPolicy } from "./compilation-events.ts";

import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { findComponentRoot } from "./component-roots.ts";
import { getProjectPath, getRelativePath } from "./file-system.ts";

import { locateBuildError } from "./build-error.ts";
import { BascikConfig } from "./config.ts";
import { eventEmitter } from "./events.ts";
import { errorCodeOf } from "./event-stream.ts";
import { sourceFileOpenAt } from "./source-file-markers.ts";
import type { SseBuildError } from "./sse.ts";

export const getFilePosition = (
  filePath: string,
  searchString: string,
  tagName?: string,
): { line: number; character: number } | null => {
  try {
    const content = readFileSync(filePath, "utf8");
    let index = content.indexOf(searchString);
    if (index === -1 && tagName) {
      const regex = new RegExp(`<${tagName}\\b`, "i");
      const match = content.match(regex);
      if (match && match.index !== undefined) {
        index = match.index;
      }
    }
    if (index === -1 && searchString.length > 30) {
      index = content.indexOf(searchString.slice(0, 30));
    }
    if (index !== -1) {
      const prefix = content.slice(0, index);
      const lines = prefix.split(/\r?\n/);
      return {
        line: lines.length,
        character: lines[lines.length - 1].length + 1,
      };
    }
  } catch {
    // Ignore read errors
  }
  return null;
};

/** Project-relative, forward-slash path for user-facing diagnostics. */
export const relativePagePathForDiagnostics = (pagePath: string): string =>
  (resolve(pagePath).startsWith(process.cwd())
    ? relative(process.cwd(), pagePath)
    : pagePath
  ).replace(/\\/g, "/");

export const getDisplayPath = (path: string): string => {
  if (findComponentRoot(path) !== undefined) {
    return getRelativePath(path, "components");
  }
  if (
    BascikConfig.directory?.pages &&
    path.includes(BascikConfig.directory.pages)
  ) {
    return getRelativePath(path, "pages");
  }
  return path;
};

/**
 * The file of the innermost `bascik-source-file` marker open at `index`: the
 * page or component a diagnostic is about. Only markers component expansion
 * wrote count; one printed by a build script is text.
 */
export const findActiveSourceFile = (
  html: string,
  index: number,
  fallback: string,
): string => sourceFileOpenAt(html, index, fallback);

export class PageProcessingError extends Error {
  readonly pagePath: string;
  readonly stage: string;

  constructor(pagePath: string, stage: string, cause: unknown) {
    const causeMessage = cause instanceof Error ? cause.message : String(cause);
    super(`${stage}: ${causeMessage}`, { cause });
    this.name = "PageProcessingError";
    this.pagePath = pagePath;
    this.stage = stage;
  }
}

export class PageProcessingAggregateError extends AggregateError {
  readonly pageErrors: PageProcessingError[];

  constructor(pageErrors: PageProcessingError[]) {
    const details = pageErrors
      .map(
        ({ pagePath, stage, message }) =>
          `  ${relativePagePathForDiagnostics(pagePath)}\n    ${stage}: ${message.replace(`${stage}: `, "")}`,
      )
      .join("\n");
    // Project-relative paths and a correct plural: this is the summary the
    // CLI prints, as docs/content/cli.md shows it (audit 159 finding 79).
    super(
      pageErrors,
      `Build failed with ${pageErrors.length} page error${pageErrors.length === 1 ? "" : "s"}:\n${details}`,
    );
    this.name = "PageProcessingAggregateError";
    this.pageErrors = pageErrors;
  }
}

/**
 * Headers of the script failures that print themselves (with `console.error`) before they throw:
 * build scripts (`reportBuildScriptFailure`), routes scripts, and server scripts.
 */
const SELF_PRINTED_ERROR_HEADERS = [
  "[bascik] build script error",
  "[bascik] routes script error",
  "[bascik] server script error",
];

const printedItself = (message: string): boolean =>
  SELF_PRINTED_ERROR_HEADERS.some((header) => message.includes(header));

/**
 * What the CLI still has to print for a failure that ended a build, or `null` when the failure
 * already printed itself. A page error summary keeps every page whose error did not print itself,
 * so a build script error on one page never hides an unreadable page beside it, and a script
 * error is never printed twice.
 */
export const unprintedBuildFailureMessage = (error: unknown): string | null => {
  if (error instanceof PageProcessingAggregateError) {
    const unprinted = error.pageErrors.filter(
      ({ message }) => !printedItself(message),
    );
    if (unprinted.length === 0) return null;
    if (unprinted.length === error.pageErrors.length) return error.message;
    const printed = error.pageErrors.length - unprinted.length;
    const [, ...details] = new PageProcessingAggregateError(
      unprinted,
    ).message.split("\n");
    const total = error.pageErrors.length;
    return [
      `Build failed with ${total} page error${total === 1 ? "" : "s"} (${printed} printed above):`,
      ...details,
    ].join("\n");
  }
  // Several failures joined by `runTranspile` (a parallel exec script and a
  // routes script failing in the same build): the joined message holds
  // every child's text, so one self-printed child would hide the others.
  // Each child is judged on its own.
  if (error instanceof AggregateError) {
    const unprinted = error.errors
      .map((child) => unprintedBuildFailureMessage(child))
      .filter((message): message is string => message !== null);
    return unprinted.length > 0 ? unprinted.join("\n") : null;
  }
  const message = error instanceof Error ? error.message : String(error);
  return printedItself(message) ? null : message;
};

export const normalizePageError = (
  pagePath: string,
  error: unknown,
  stage = "transpile page",
): PageProcessingError =>
  error instanceof PageProcessingError
    ? error
    : new PageProcessingError(pagePath, stage, error);

/** What the browser overlay is told about a page's error. */
export const describePageError = (err: PageProcessingError): SseBuildError => {
  // A build script carries where it was written (which may be a component, not the page),
  // named as the terminal names it, so the overlay and the terminal agree.
  const located = locateBuildError(err);
  const code = errorCodeOf(err);
  if (located) return { message: err.message, code, ...located };
  const position = getFilePosition(err.pagePath, err.message, undefined);
  return {
    message: err.message,
    code,
    file: getProjectPath(err.pagePath),
    line: position?.line,
    column: position?.character,
  };
};

export const publishBuildError = (err: PageProcessingError): void => {
  eventEmitter.emit("build-error", describePageError(err), [err.pagePath]);
};

/** The errors {@link reportComponentLoadFailure} has seen, with the pages each one stopped. */
const componentLoadFailures = new WeakMap<object, string[]>();

/**
 * True for an error that {@link reportComponentLoadFailure} has seen: the components could not be loaded,
 * so no page compiled. Dev boot keeps the server up for this one and lets a fixed component recover it
 * (audit 159 finding 43); any other boot failure (a missing pages directory) still ends the process.
 */
export const isComponentLoadFailure = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  componentLoadFailures.has(error);

/**
 * What the browser overlay is told when the components could not be loaded, such as by a component's
 * build script that throws.
 */
export const describeComponentLoadFailure = (
  error: unknown,
): SseBuildError => ({
  message: error instanceof Error ? error.message : String(error),
  code: errorCodeOf(error),
  ...(locateBuildError(error) ?? {}),
});

/**
 * Tells the dev browser that the components could not be loaded, so none of `pages` could be built.
 *
 * It follows the same ownership rule as {@link reportPageErrors}: a production build has no browsers, and
 * a compile scope with the `throw` policy hands the failure to its source cycle, which reports it once.
 * Everything else (the plain dev watcher, a newly added component) has no other owner, so it publishes.
 */
export const reportComponentLoadFailure = (
  error: unknown,
  pages: string[],
): void => {
  if (typeof error === "object" && error !== null)
    componentLoadFailures.set(error, pages);
  if (BascikConfig.isBuild || getCompilationPageErrorPolicy() === "throw")
    return;
  eventEmitter.emit("build-error", describeComponentLoadFailure(error), pages);
};

/**
 * The source files of the pages that failed with `error`, or undefined when it is not about pages (an
 * exec script): every open tab is shown such an error.
 */
export const pagesOfFailure = (error: unknown): string[] | undefined => {
  if (error instanceof PageProcessingAggregateError)
    return error.pageErrors.map(({ pagePath }) => pagePath);
  return typeof error === "object" && error !== null
    ? componentLoadFailures.get(error)
    : undefined;
};

export const reportPageErrors = (pageErrors: PageProcessingError[]): void => {
  if (pageErrors.length === 0) return;
  const aggregateError = new PageProcessingAggregateError(pageErrors);
  const pageErrorPolicy = getCompilationPageErrorPolicy();
  if (BascikConfig.isBuild || pageErrorPolicy === "throw") throw aggregateError;

  // One owner publishes located build failures to the SSE layer. The dev
  // browser overlay needs the source file and line; suppressing stack detail
  // is not required in dev, but we still publish a concise located payload.
  for (const err of pageErrors) {
    publishBuildError(err);
  }
  console.error(aggregateError.message);
};
