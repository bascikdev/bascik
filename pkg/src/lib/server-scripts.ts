/**
 * @module server-scripts
 *
 * In-Process Server-time Script Execution
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * `<script data-bascik-server>` blocks are executed at request time in-process
 * as Node.js ESM modules using the ScriptRegistry. Whatever the script function
 * returns (or exports as default) is injected into the page in place of the
 * script tag on every request.
 *
 * @example
 * ```html
 * <script data-bascik-server>
 * export default function(request, context) {
 *   const name = request.headers.get('x-display-name') ?? 'Guest';
 *   return `<p>Welcome, ${name}</p>`;
 * }
 * </script>
 * ```
 */

import { resolve, relative, dirname } from "node:path";
import { readFile } from "node:fs/promises";
import {
  compileDirectiveTypeScript,
  isTypeScriptDirectiveScript,
} from "./typescript.ts";
import { pathToFileURL } from "node:url";
import { BascikConfig } from "./config.ts";
import { cleanStackTrace, remapRewrittenColumns } from "./stack-trace.ts";
import {
  directiveSourceColumn,
  directiveSourcePosition,
  trimmedStartPosition,
} from "./directive-source.ts";
import { ServerScriptError } from "./build-error.ts";
import { elapsedMs, emitEvent, eventsRecorded } from "./event-stream.ts";
import { stripColors } from "./colors.ts";
import {
  serverScriptPagePath,
  serverSidecarRegistry,
} from "./server-sidecar.ts";
import {
  scriptRegistry,
  resolveModuleIdentity,
  scriptFailureResult,
  type ScriptExecutionResult,
} from "./script-registry.ts";
import {
  LeadingSlashSpecifierError,
  resolveScriptSrcPath,
  rewriteModuleSpecifiersWithEdits,
  findModuleSpecifiers,
  hasDefaultExport,
  type SpecifierEdit,
} from "./module-specifiers.ts";
import { getImportRoot } from "./import-root.ts";
import { installProjectPackagesHook } from "./project-packages-hook.ts";
import { scriptJobOutput } from "./script-output-policy.ts";
import { markScriptOutput } from "./element-origin.ts";
import {
  originMarkersOn,
  scriptOrigin,
  scriptOriginFromTag,
} from "./dev-origin-markers.ts";
import { isWrappedNonErrorThrow } from "./thrown-value.ts";
import { createNodeRenderHost } from "./request-render-node.ts";
import { prepareRenderer, wrapRunner } from "./request-render.ts";
import type { ComponentManifest } from "./component-manifest-file.ts";
import {
  collectScriptJobOutput,
  composeBufferedResponse,
  streamComposedResponse,
  STREAM_LOOKAHEAD,
  type ExecutionPlan,
  type InvokeResult,
  type ScriptJobOutput,
  type ScriptOutputRunner,
} from "./request-execution.ts";
import {
  ATTR,
  ANY_BUILD_FLAG,
  ROUTES_FLAG,
  SERVER_FLAG,
  STREAM_FLAG,
  SCRIPT_TAG_PREFIX,
  getHtmlAttributeValue,
  scanRequestScripts,
  scriptOpenTag,
} from "./html-patterns.ts";
import type { ServerScriptMode } from "./server-sidecar.ts";
import type { ServerScriptContext } from "./types.ts";

export type { ServerScriptContext };

export { STREAM_LOOKAHEAD };

// Match <script data-bascik-server …> … </script> or <script type="text/bascik-server" …> … </script>.
// The attribute is matched as a whole name (SERVER_ATTR_NAME) so
// `data-bascik-server-id` alone is never a script; the placeholder form is
// matched by the `type=` alternative only. `scanRequestScripts` finds what
// the regex
// `<script\b${OPEN_TAG_ATTRS}\s(?:${SERVER_ATTR_NAME}|${STREAM_ATTR_NAME})${OPEN_TAG_ATTRS}>([\s\S]*?)${SCRIPT_END_TAG}|<script\b${OPEN_TAG_ATTRS}type=["']text\/bascik-server["']${OPEN_TAG_ATTRS}>([\s\S]*?)${SCRIPT_END_TAG}`
// (flags `gi`) did, in linear time; the regex took cubic time.
const hasServerScriptElement = (html: string): boolean =>
  scanRequestScripts(html, true).length > 0;

// ─── Directive presence and conflict detection ─────────────────────────────────────────
const tagHas = (flag: string): RegExp =>
  // nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  new RegExp(
    `${SCRIPT_TAG_PREFIX}(?:\\s+${ATTR})*\\s+${flag}(?:\\s+${ATTR})*\\s*>`,
    "i",
  );
const HAS_BUILD_RE = tagHas(ANY_BUILD_FLAG);
const HAS_ROUTES_RE = tagHas(ROUTES_FLAG);
const HAS_SERVER_RE = tagHas(SERVER_FLAG);
const HAS_STREAM_RE = tagHas(STREAM_FLAG);

/** The four script directives are mutually exclusive; name the offending pair. */
const findDirectiveConflict = (
  openTag: string,
): [string, string] | undefined => {
  const present: string[] = [];
  if (HAS_SERVER_RE.test(openTag)) present.push("data-bascik-server");
  if (HAS_STREAM_RE.test(openTag)) present.push("data-bascik-stream");
  if (HAS_BUILD_RE.test(openTag)) present.push("data-bascik-build");
  if (HAS_ROUTES_RE.test(openTag)) present.push("data-bascik-routes");
  return present.length >= 2 ? [present[0], present[1]] : undefined;
};

/**
 * The pre-filter's words, in any case: a placeholder's attributes may be
 * spelled in capitals, which a browser reads the same way.
 */
const SERVER_SCRIPT_WORDS_RE = /data-bascik-server|text\/bascik-server/i;

/**
 * Whether `html` mentions a server script or placeholder at all. A Buffer is
 * read as latin1, which keeps every ASCII byte and costs no UTF-8 decoding;
 * with the case-insensitive regex that is faster than two byte searches.
 */
const mentionsServerScripts = (html: string | Buffer): boolean =>
  SERVER_SCRIPT_WORDS_RE.test(
    typeof html === "string" ? html : html.toString("latin1"),
  );

/**
 * Return `true` if `html` contains at least one `data-bascik-server` block or placeholder.
 *
 * The Buffer path is a deliberately loose PRE-FILTER (a word search), not a
 * decision: a false positive only costs one regex run downstream. The string
 * path is exact.
 */
export const htmlHasServerScripts = (html: string | Buffer): boolean => {
  if (Buffer.isBuffer(html)) return mentionsServerScripts(html);
  return hasServerScriptElement(html);
};

/**
 * Whether a stored page gets a server-script plan: the decision `mem`
 * makes (the byte pre-filter, then a plan with a script segment, or a
 * planner error), so a page that only mentions the attribute in its text
 * (documentation, a blog post) is false. Text is decoded only when the
 * pre-filter matches.
 */
export const pageHasServerScripts = (html: string | Buffer): boolean =>
  mentionsServerScripts(html) &&
  hasServerScriptElement(
    typeof html === "string" ? html : html.toString("utf8"),
  );

/**
 * Whether a page's source text has a server or stream script element, as
 * the build will extract it. Raw text, so a tag inside a comment counts.
 */
export const sourceHasServerScripts = (source: string): boolean =>
  /data-bascik-(?:server|stream)/i.test(source) &&
  hasServerScriptElement(source);

/** Default execution timeout per server-script (ms). */
export const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;

/**
 * One script to run for a page: an inline block, a `src=` module, or a
 * sidecar placeholder resolved to its entry. Exported so the request-time
 * renderer's Node host (request-render-node.ts) can build one per staged
 * component script.
 */
export interface ScriptJob {
  fullTag: string;
  scriptContent: string;
  openTag: string;
  index: number;
  length: number;
  startLine: number;
  mode: ServerScriptMode;
  output?: string;
  placeholderId?: string;
  srcPath?: string;
  sourceFile?: string;
  /** The line and column the script's body starts at in `sourceFile`, recorded when the file was read. */
  sourceLine?: number;
  sourceColumn?: number;
  /**
   * The encoded output scope of a script written inside a component (prompt
   * 157): its output receives the component's class and element names, as a
   * build script's output does. Absent for page-level scripts.
   */
  outputScope?: string;
  /**
   * An inline script marked `type="text/typescript"` (on its tag, or in its
   * sidecar entry): compiled to JavaScript before it runs.
   */
  typescript?: boolean;
}

const inlineDependencies = new WeakMap<
  ScriptJob,
  { source: string; keys: string[] }
>();

const inlineGenerationSuffix = (job: ScriptJob, source: string): string => {
  if (scriptRegistry.mode !== "development") return "";
  let dependencies = inlineDependencies.get(job);
  if (dependencies?.source !== source) {
    dependencies = {
      source,
      keys: findModuleSpecifiers(source)
        .filter((specifier) => specifier.value.startsWith("file:"))
        .map((specifier) => resolveModuleIdentity(specifier.value).key),
    };
    inlineDependencies.set(job, dependencies);
  }
  const generations = dependencies.keys.map((key) =>
    scriptRegistry.graph.generationOf(key),
  );
  return generations.some((generation) => generation > 0)
    ? `#bascik-dependencies=${generations.join(",")}`
    : "";
};

export interface StaticSegment {
  kind: "static";
  bytes: Buffer;
}

export interface ScriptSegment {
  kind: "script";
  mode: ServerScriptMode;
  job: ScriptJob;
}

/**
 * A page split into static byte ranges and script jobs, in document order.
 * Built before any byte is written so every predictable error (conflicting
 * directives, unresolvable sidecar id, stale mode marker) throws before the
 * response commits. Segment boundaries fall at `<script` and `</script>`
 * tag edges, which are ASCII, so no multi-byte character straddles one.
 */
export interface ServerScriptPlan {
  segments: Array<StaticSegment | ScriptSegment>;
  /** Index into `segments` of the first `stream` script, or -1 when none. */
  firstStreamIndex: number;
}

/**
 * Why a page can hold a sidecar placeholder its own build did not write, or
 * one twice, and what to do: shared with the adapters' site graph
 * (site-graph.ts), which refuses the same pages.
 */
export const FOREIGN_PLACEHOLDER_CAUSES =
  "Its HTML in dist/ was copied or edited from another page (by hand or by a pipeline.exec step), or a build script printed the placeholder with security.stripDirectiveScripts off. " +
  "Remove the placeholder from the page, or run `bascik --build` again if dist/ is out of date.";

/**
 * Locate every `data-bascik-server` / `data-bascik-stream` block or sidecar
 * placeholder in `html` and build the response plan. Pure with respect to the
 * request: no script runs here.
 *
 * `pagePath` names the stored page (`pages/blog/post.html`, the path its
 * build staged it under). With it, a placeholder runs only a script that
 * page's own build staged, once: a `server_script_*` id staged for another
 * page, or an id that appears twice, fails the plan. Ids are predictable, so
 * this is what keeps a placeholder copied into a page (by hand, or printed by
 * a build script past every other check) from running another page's script.
 */
export const planServerScripts = (
  html: string,
  filePath?: string,
  pagePath?: string,
): ServerScriptPlan => {
  const matches = scanRequestScripts(html, true);
  const ownPage = pagePath?.replace(/\\/g, "/");
  const plannedIds = new Set<string>();
  const segments: Array<StaticSegment | ScriptSegment> = [];
  let firstStreamIndex = -1;
  let cursor = 0;

  for (const match of matches) {
    const fullTag = html.slice(match.start, match.end);
    let scriptContent = html.slice(match.contentStart, match.contentEnd);
    const index = match.start;
    const length = fullTag.length;
    const openTag = scriptOpenTag(fullTag, scriptContent);

    const conflict = findDirectiveConflict(openTag);
    if (conflict) {
      const where = filePath ? ` in "${filePath}"` : "";
      throw new Error(
        `[bascik] error: <script> tag has both ${conflict[0]} and ${conflict[1]}${where}. ` +
          `A script can carry only one of data-bascik-build, data-bascik-routes, data-bascik-server, ` +
          `data-bascik-stream. Remove one of the attributes.`,
      );
    }

    let mode: ServerScriptMode = HAS_STREAM_RE.test(openTag)
      ? "stream"
      : "server";
    let placeholderId: string | undefined;
    const placeholderValue = getHtmlAttributeValue(
      fullTag,
      "data-bascik-server-id",
    );
    let srcPath: string | undefined = getHtmlAttributeValue(fullTag, "src");
    let outputScope: string | undefined;
    let typescript = !srcPath && isTypeScriptDirectiveScript(openTag);
    let sourceFile: string | undefined;
    let sourceLine: number | undefined;
    const annotatedSourceFile = getHtmlAttributeValue(
      fullTag,
      "data-bascik-source-file",
    );
    if (annotatedSourceFile)
      sourceFile = decodeURIComponent(annotatedSourceFile);
    const annotatedSourceLine = getHtmlAttributeValue(
      fullTag,
      "data-bascik-source-line",
    );
    if (annotatedSourceLine)
      sourceLine = Number.parseInt(annotatedSourceLine, 10);
    let sourceColumn = directiveSourceColumn(openTag);

    if (placeholderValue) {
      placeholderId = placeholderValue;
      if (ownPage !== undefined) {
        const where = filePath ? ` in "${filePath}"` : "";
        const owner = serverScriptPagePath(placeholderId)?.replace(/\\/g, "/");
        if (owner !== undefined && owner !== ownPage)
          throw new Error(
            `[bascik] Server script placeholder "${placeholderId}"${where} names a server script of "${owner}", not of "${ownPage}". ` +
              `A page runs only the server scripts its own build staged. ${FOREIGN_PLACEHOLDER_CAUSES}`,
          );
        if (plannedIds.has(placeholderId))
          throw new Error(
            `[bascik] Server script placeholder "${placeholderId}" appears more than once${where}. ` +
              `Each server script runs once, where its build put it. ${FOREIGN_PLACEHOLDER_CAUSES}`,
          );
        plannedIds.add(placeholderId);
      }
      const entry = serverSidecarRegistry.getScript(placeholderId);
      if (!entry) {
        throw new Error(
          `[bascik] Server script placeholder "${placeholderId}" could not be resolved from sidecar. ` +
            `Run \`bascik --build\` to regenerate .bascik/dist/server-scripts.json.`,
        );
      }
      // The sidecar entry is the source of truth for the mode; the marker on
      // the placeholder is a consistency check against a stale sidecar.
      const markerMode: ServerScriptMode = HAS_STREAM_RE.test(openTag)
        ? "stream"
        : "server";
      if (entry.mode !== markerMode) {
        throw new Error(
          `[bascik] Server script placeholder "${placeholderId}" is marked ${markerMode} in the HTML but ` +
            `${entry.mode} in the sidecar (stale sidecar). Run \`bascik --build\` to regenerate dist/.`,
        );
      }
      mode = entry.mode;
      scriptContent = entry.source;
      sourceFile = entry.sourceFile;
      sourceLine = entry.sourceLine;
      sourceColumn = entry.sourceColumn;
      outputScope = entry.outputScope;
      typescript = entry.typescript === true;
      if (entry.modulePath && !srcPath) srcPath = entry.modulePath;
    }

    // Recorded when the file was read. Without a record (a script supplied in
    // HTML that was never transformed), it is measured in `html` itself.
    const measured = directiveSourcePosition(html, index, openTag);
    const startLine = measured.bodyLine;
    if (sourceLine === undefined) {
      sourceLine = measured.bodyLine;
      sourceColumn ??= measured.bodyColumn;
    }

    if (index > cursor) {
      segments.push({
        kind: "static",
        bytes: Buffer.from(html.slice(cursor, index), "utf8"),
      });
    }
    if (mode === "stream" && firstStreamIndex === -1)
      firstStreamIndex = segments.length;

    // Browsers run only the file when a script has src=; build and routes
    // scripts reject the same ambiguous tag, so every host agrees on it.
    if (srcPath && scriptContent.trim()) {
      const where = filePath ? ` in "${filePath}"` : "";
      throw new Error(
        `[bascik] error: <script> tag has both src="${srcPath}" and an inline body${where} at line ${measured.tagLine}. ` +
          `A script with src= runs only that file, as in a browser: move the body into "${srcPath}" or remove src=.`,
      );
    }

    if (!placeholderValue && !srcPath && !hasDefaultExport(scriptContent)) {
      const where = filePath ? ` in "${filePath}"` : "";
      throw new Error(
        `[bascik] error: Inline server script must export default a function${where} at line ${startLine}. ` +
          `Example: export default function(request) { return '<p>Hello</p>'; }`,
      );
    }

    segments.push({
      kind: "script",
      mode,
      job: {
        fullTag,
        scriptContent,
        openTag,
        index,
        length,
        startLine,
        mode,
        placeholderId,
        srcPath,
        sourceFile,
        sourceLine,
        sourceColumn,
        ...(outputScope !== undefined ? { outputScope } : {}),
        ...(typescript ? { typescript } : {}),
      },
    });
    cursor = index + length;
  }

  if (cursor < html.length) {
    segments.push({
      kind: "static",
      bytes: Buffer.from(html.slice(cursor), "utf8"),
    });
  }
  return { segments, firstStreamIndex };
};

/**
 * Compiled TypeScript by source text, so a page's inline TypeScript is
 * compiled once, not on every request. Cleared whole when it grows past a
 * bound, which only a dev session editing many scripts reaches.
 */
const compiledTypeScript = new Map<string, Promise<string>>();
const compiledServerTypeScript = (
  code: string,
  sourcePath: string,
  kind: "inline" | "companion",
  /** Where an inline script's body starts, named when compiling fails. */
  start?: { line: number; column: number },
  /** Where `code`'s first character is in the file, for a located error. */
  origin?: { line: number; column: number },
): Promise<string> => {
  const key = `${kind}\0${sourcePath}\0${origin?.line}:${origin?.column}\0${code}`;
  let compiled = compiledTypeScript.get(key);
  if (!compiled) {
    if (compiledTypeScript.size >= 512) compiledTypeScript.clear();
    compiled = compileDirectiveTypeScript(
      code,
      sourcePath,
      kind,
      start,
      origin,
    );
    compiled.catch(() => compiledTypeScript.delete(key));
    compiledTypeScript.set(key, compiled);
  }
  return compiled;
};

/** Scripts whose refused return production already warned about, by where they start. */
const warnedRefusedReturns = new Set<string>();

/**
 * Load and invoke one script job and join its output into one string: `""`
 * under `onServerScriptError: warn | ignore`, a throw under `"error"`. The
 * caller decides what a throw means: a 500 before commit, an empty slot
 * after. A script that yields has its values joined with no separator; a
 * streamed page's `stream` jobs go through `runServerScriptJobOutput`
 * instead, which keeps them apart.
 */
export const runServerScriptJob = async (
  job: ScriptJob,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number,
  filePath?: string,
  signal?: AbortSignal,
): Promise<string> =>
  collectScriptJobOutput(
    await runServerScriptJobOutput(
      job,
      request,
      context,
      timeoutMs,
      filePath,
      signal,
    ),
  );

/**
 * Load and invoke one script job. A script that returns gives its output
 * string. A script that yields (a generator) gives an iterable of the
 * strings its values print, pulled one at a time under the same deadline
 * (which counts only the time the script takes to produce them) and signal.
 * Every value, returned or yielded, goes through the same printing rule and
 * the same `onServerScriptError` policy: under `"error"` a failure throws
 * (from this call, or from the iterable's `next()`), under `warn | ignore`
 * the output ends there.
 */
export const runServerScriptJobOutput = async (
  job: ScriptJob,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number,
  filePath?: string,
  signal?: AbortSignal,
): Promise<ScriptJobOutput> => {
  const failure: ServerScriptFailure = { failed: false };
  const invoke = () =>
    invokeServerScriptJob(
      job,
      request,
      context,
      timeoutMs,
      failure,
      filePath,
      signal,
    );
  if (!eventsRecorded()) return invoke();
  // A `script` event when the job settles: for a script that yields, when
  // its last value is pulled (or the response stops pulling). `ok` is false
  // when the script failed, whatever onServerScriptError made of it.
  const startedAt = performance.now();
  const containingFile = job.sourceFile ?? filePath;
  const file = containingFile
    ? relative(process.cwd(), containingFile).replace(/\\/g, "/")
    : new URL(request.url).pathname;
  // A failure is also an `error` event, as a compile failure is: its file
  // and line are where the description first names this script's file.
  const report = (thrown?: unknown): void => {
    emitEvent({
      kind: "script",
      type: job.mode,
      file,
      ms: elapsedMs(startedAt),
      ok: !failure.failed,
    });
    if (!failure.failed) return;
    emitEvent({
      kind: "error",
      code: "server-script",
      message: stripColors(
        failure.message ??
          (thrown instanceof Error ? thrown.message : String(thrown)),
      ),
      file: failure.file ?? file,
      ...(failure.line !== undefined ? { line: failure.line } : {}),
      ...(failure.column !== undefined ? { column: failure.column } : {}),
    });
  };
  let output: ScriptJobOutput;
  try {
    output = await invoke();
  } catch (error) {
    failure.failed = true;
    report(error);
    throw error;
  }
  if (typeof output === "string") {
    report();
    return output;
  }
  const chunks = output;
  let thrown: unknown;
  return (async function* () {
    try {
      yield* chunks;
    } catch (error) {
      failure.failed = true;
      thrown = error;
      throw error;
    } finally {
      report(thrown);
    }
  })();
};

/** What a failed server script said, for its `error` event. */
interface ServerScriptFailure {
  failed: boolean;
  message?: string;
  file?: string;
  line?: number;
  column?: number;
}

/** {@link runServerScriptJobOutput} without its events; `failure` is filled in when the script fails. */
const invokeServerScriptJob = async (
  job: ScriptJob,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number,
  failure: ServerScriptFailure,
  filePath?: string,
  signal?: AbortSignal,
): Promise<ScriptJobOutput> => {
  const importRoot = getImportRoot();
  let codeToExecute = job.scriptContent.trim();
  let moduleFilePath: string | undefined;

  // A leading-slash specifier or src= is a hard error regardless of
  // onServerScriptError: it is a syntax mistake in the author's HTML, not
  // a runtime failure of their script.
  const rethrowLeadingSlash = (err: unknown): never => {
    if (err instanceof LeadingSlashSpecifierError) {
      const where = job.sourceFile ?? filePath;
      const location = where
        ? ` (in "${relative(process.cwd(), where).replace(/\\/g, "/")}"${job.sourceLine !== undefined ? ` at line ${job.sourceLine}` : ""})`
        : "";
      throw new Error(`[bascik] error: ${err.message}${location}`, {
        cause: err,
      });
    }
    throw err;
  };

  if (job.srcPath) {
    const containingFile = job.sourceFile ?? filePath;
    const containingDir = containingFile
      ? dirname(resolve(process.cwd(), containingFile))
      : process.cwd();
    let resolvedPath: string;
    try {
      resolvedPath = resolveScriptSrcPath(
        job.srcPath,
        containingDir,
        importRoot,
      );
    } catch (err) {
      return rethrowLeadingSlash(err);
    }
    moduleFilePath = resolvedPath;
    if (!codeToExecute) {
      try {
        codeToExecute = await readFile(resolvedPath, "utf8");
      } catch (err) {
        console.warn(
          '[bascik] warning: Failed to read server script src "%s":',
          job.srcPath,
          err,
        );
      }
    }
  }

  const containingFile = job.sourceFile ?? filePath;
  // TypeScript becomes JavaScript first. An inline block marked
  // type="text/typescript" is compiled here; a `.ts` src module is imported
  // as it is, and Node strips its types, unless scripts.typescript names a
  // compiler: then its compiled text runs in its place.
  let compiledFromFile = false;
  if (job.typescript && !moduleFilePath && codeToExecute) {
    const bodyStart = {
      line: job.sourceLine ?? job.startLine,
      column: job.sourceColumn ?? 1,
    };
    // The module is the trimmed body: its first character's place in the file.
    const trimmed = trimmedStartPosition(
      job.scriptContent,
      bodyStart.line,
      bodyStart.column,
    );
    codeToExecute = await compiledServerTypeScript(
      codeToExecute,
      containingFile
        ? relative(process.cwd(), containingFile).replace(/\\/g, "/")
        : new URL(request.url).pathname,
      "inline",
      bodyStart,
      { line: trimmed.line, column: trimmed.columnOffset + 1 },
    );
  } else if (
    moduleFilePath &&
    codeToExecute &&
    typeof BascikConfig.scripts?.typescript === "function" &&
    isTypeScriptDirectiveScript("", moduleFilePath)
  ) {
    codeToExecute = await compiledServerTypeScript(
      codeToExecute,
      relative(process.cwd(), moduleFilePath).replace(/\\/g, "/"),
      "companion",
    );
    compiledFromFile = true;
  }
  const scriptBaseDir = moduleFilePath
    ? dirname(moduleFilePath)
    : containingFile
      ? dirname(resolve(process.cwd(), containingFile))
      : process.cwd();
  let rewrittenCode: string;
  let specifierEdits: SpecifierEdit[];
  try {
    ({ code: rewrittenCode, edits: specifierEdits } =
      rewriteModuleSpecifiersWithEdits(codeToExecute, scriptBaseDir, {
        importRoot,
      }));
  } catch (err) {
    return rethrowLeadingSlash(err);
  }
  // Inline modules are NOT padded: the module text is the module's identity, and the same
  // script on two pages (at different positions) must stay one module with shared state.
  // Lines and columns are mapped when an error is reported instead.
  const runsFromFile = moduleFilePath !== undefined && !compiledFromFile;
  if (!runsFromFile) installProjectPackagesHook(process.cwd());
  const dataUri = `data:text/javascript;charset=utf-8,${encodeURIComponent(rewrittenCode)}`;
  const specifier = runsFromFile
    ? moduleFilePath!
    : dataUri + inlineGenerationSuffix(job, rewrittenCode);

  // A `src=` module is its own file; V8 already names it and its lines.
  const originalSourcePath = moduleFilePath
    ? relative(process.cwd(), moduleFilePath).replace(/\\/g, "/")
    : containingFile
      ? relative(process.cwd(), containingFile).replace(/\\/g, "/")
      : new URL(request.url).pathname;
  // Where the trimmed module's first character is in the file.
  const { line: lineOffset, columnOffset } = moduleFilePath
    ? { line: 1, columnOffset: 0 }
    : trimmedStartPosition(
        job.scriptContent,
        job.sourceLine ?? job.startLine,
        job.sourceColumn ?? 1,
      );

  const invoked = await scriptRegistry.invoke(specifier, [request, context], {
    timeoutMs,
    originalSourcePath,
    lineOffset,
    exportName: "default",
    chunks: true,
    ...(!runsFromFile ? { moduleOwner: job } : {}),
    ...(signal ? { signal } : {}),
  });

  // What the value prints, what a value that is not markup becomes and what
  // a failure becomes are the runtime's shared policy (script-output-policy.ts),
  // which the Cloudflare Worker and the Netlify function settle by too. A
  // script that yields has each value and each failed pull settled the same
  // way. What is Node's own is named here.
  const startsAt = `${originalSourcePath}:${lineOffset}:${columnOffset + 1}`;
  // What the failure said, and the first place in this file it names, for
  // the `error` event (event-stream.ts).
  const noteFailure = (description: string): string => {
    failure.failed = true;
    failure.message = description;
    failure.file = originalSourcePath;
    const at = description.indexOf(`${originalSourcePath}:`);
    const place =
      at === -1
        ? null
        : /^(\d+):(\d+)/.exec(
            description.slice(at + originalSourcePath.length + 1),
          );
    if (place) {
      failure.line = Number(place[1]);
      failure.column = Number(place[2]);
    }
    return description;
  };
  const ownerLine = job.sourceLine ?? job.startLine;
  const output = scriptJobOutput(invoked, {
    onServerScriptError: BascikConfig.scripts?.onServerScriptError ?? "error",
    // In development a value that is not markup is a server-script failure
    // like a throw (the 500 page, or the stream error log after commit). In
    // production it never fails the page: the slot is empty and a warning
    // is logged once per script, as the Cloudflare Worker does.
    production: Boolean(BascikConfig.isProdServer || BascikConfig.isBuild),
    requestUrl: request.url,
    owner: containingFile
      ? `${job.mode} script in ${relative(process.cwd(), containingFile).replace(/\\/g, "/")}${ownerLine ? `:${ownerLine}` : ""}`
      : `${job.mode} script`,
    // scripts.stripAnsi off: terminal color codes reach the page as printed.
    stripAnsi: BascikConfig.scripts?.stripAnsi,
    // A component's server or stream script prints markup that is spliced
    // in after scoping, so its class and element names are applied the way a
    // build script's output receives them (prompt 157), whether the
    // component was placed on the page statically or rendered at request
    // time. Page-level scripts carry no scope and are untouched.
    outputScope: job.outputScope,
    warn: (message) => console.warn(message),
    firstRefusal: () => {
      if (warnedRefusedReturns.has(startsAt)) return false;
      warnedRefusedReturns.add(startsAt);
      return true;
    },
    createError: (message) => new ServerScriptError(message),
    // A socket the client reset is not the script's failure. A failed call
    // carries the registry's flag; a failed pull from a script that yields
    // carries the raw rejection, which the registry classifies the same way.
    isSilentFailure: (result) => {
      const flagged = (result as ScriptExecutionResult).isNetworkReset;
      if (flagged !== undefined) return flagged;
      return (
        "thrown" in result &&
        scriptFailureResult(result as InvokeResult<unknown>).isNetworkReset ===
          true
      );
    },
    describeFailure: (err, result) => {
      // Columns after a rewritten import on the same line are put back first, in module coordinates.
      const moduleReferences = runsFromFile
        ? [moduleFilePath!, pathToFileURL(moduleFilePath!).href]
        : [specifier, dataUri];
      const rawTrace = remapRewrittenColumns(
        err.stack || err.message,
        moduleReferences,
        specifierEdits,
      );
      const cleanedMsg = cleanStackTrace(
        rawTrace,
        specifier,
        originalSourcePath,
        lineOffset,
        columnOffset,
      );
      // An in-process `import()` of a module with a syntax error reports only Node's
      // own loader frames, so nothing names the file. Point at where the script starts.
      // A timeout is raised by the registry, not the script, so its trace names no
      // file either; a nested component script's timeout (prompt 157) would
      // otherwise be impossible to place.
      if (
        err.name === "TypeError" &&
        /does not export a function named "default"\.$/.test(err.message)
      ) {
        // Written like a build script that prints markup, or missing its
        // `export default`: Node's text names the module, which for an inline
        // script is a URL-encoded data: URL. Name where the script starts and
        // what it needs instead (audit 159 finding 134).
        return noteFailure(
          `The server script that starts at ${startsAt} has no default export. ` +
            "Export a function that returns the markup, for example " +
            '`export default () => "<p>Hello</p>";` (see /scripts/server).',
        );
      }
      // A thrown string, `null` or an empty rejection has no stack to map
      // either: it is described, and placed where the script starts.
      if (
        (err instanceof SyntaxError ||
          result.timedOut ||
          isWrappedNonErrorThrow(err)) &&
        !cleanedMsg.includes(`${originalSourcePath}:`)
      )
        return noteFailure(
          `${cleanedMsg}\n    in the script that starts at ${startsAt}`,
        );
      return noteFailure(cleanedMsg);
    },
  });
  // Dev `originMarkers`: every element the script printed names it.
  const origin = recordedScriptOrigin(job);
  return origin ? markScriptOutput(output, origin, job.mode) : output;
};

/**
 * `server <file>:<line>` or `stream <file>:<line>` for a job, when markers
 * are on and where its script was written was recorded when its file was
 * read: on its sidecar entry, or on an inline tag. A line measured later in
 * transformed HTML is not where the author wrote it, so it names nothing.
 */
const recordedScriptOrigin = (job: ScriptJob): string | undefined => {
  if (!originMarkersOn()) return undefined;
  const entry = job.placeholderId
    ? serverSidecarRegistry.getScript(job.placeholderId)
    : undefined;
  if (entry) return scriptOrigin(job.mode, entry.sourceFile, entry.sourceLine);
  return scriptOriginFromTag(job.mode, job.openTag);
};

/**
 * The portable plan for a stored plan, built once. The core never mutates
 * it, and the renderer keys its per-page work (the `minify.html` page scan)
 * on its identity, so a fresh copy per request would redo that work on
 * every request.
 */
const executionPlans = new WeakMap<ServerScriptPlan, ExecutionPlan>();
const executionPlanFor = (plan: ServerScriptPlan): ExecutionPlan => {
  let execution = executionPlans.get(plan);
  if (!execution) {
    execution = {
      segments: plan.segments.map((segment, i) =>
        segment.kind === "static"
          ? { kind: "static", bytes: segment.bytes }
          : { kind: "script", mode: segment.mode, id: String(i) },
      ),
      firstStreamIndex: plan.firstStreamIndex,
    };
    executionPlans.set(plan, execution);
  }
  return execution;
};

/**
 * Build what a request to a page with `plan` would otherwise build on its
 * first request: the portable plan and, with a component manifest, the
 * renderer's per-page work (prompt 157). The store calls this when it
 * stores a page; each piece is cached on the plan or the manifest.
 */
export const prepareServerScriptPlan = (
  plan: ServerScriptPlan,
  manifest?: ComponentManifest | null,
): void => {
  prepareRenderer(executionPlanFor(plan), manifest);
};

/**
 * Bridge a Node plan onto the portable core (prompt 132). Script jobs are
 * addressed by segment index; the runner closes over the request so the core
 * never sees ScriptRegistry, paths, or config. With a component manifest
 * (prompt 157) the runner is wrapped so component tags in a job's output are
 * rendered; without one, or with a manifest that has nothing to render, the
 * runner is returned as is.
 */
const toExecution = (
  plan: ServerScriptPlan,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number,
  filePath: string | undefined,
  signal?: AbortSignal,
  manifest?: ComponentManifest | null,
): { execution: ExecutionPlan; run: ScriptOutputRunner } => {
  const execution = executionPlanFor(plan);
  const run: ScriptOutputRunner = (id) => {
    const segment = plan.segments[Number(id)] as ScriptSegment;
    return runServerScriptJobOutput(
      segment.job,
      request,
      context,
      timeoutMs,
      filePath,
      signal,
    );
  };
  if (!manifest) return { execution, run };
  const host = createNodeRenderHost(manifest, {
    request,
    context,
    timeoutMs,
    filePath,
  });
  return { execution, run: wrapRunner(run, execution, host) };
};

/**
 * Buffered execution of a plan: every job runs (concurrently), then outputs are
 * joined with the static segments into one Buffer. This is the byte-for-byte
 * behavior every `data-bascik-server` page has always had. `manifest` is the
 * page's component manifest (`StoredPage.componentManifest`, prompt 157):
 * with it, component tags in job output are rendered; without it they are
 * the author's text. `signal` aborts every unfinished job (the host passes
 * one that fires when the client disconnects).
 */
export const executeServerScriptPlan = async (
  plan: ServerScriptPlan,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number = DEFAULT_SCRIPT_TIMEOUT_MS,
  filePath?: string,
  manifest?: ComponentManifest | null,
  signal?: AbortSignal,
): Promise<Buffer> => {
  const { execution, run } = toExecution(
    plan,
    request,
    context,
    timeoutMs,
    filePath,
    signal,
    manifest,
  );
  const bytes = await composeBufferedResponse(execution, run);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
};

/**
 * Find every `<script data-bascik-server>` block or placeholder in `html`, execute each
 * in-process via ScriptRegistry with the supplied request context, and replace the tag
 * with the script's output. Thin wrapper over plan-then-execute; observable behavior
 * is unchanged from before the planner existed.
 */
export const executeServerScripts = async (
  html: string,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number = DEFAULT_SCRIPT_TIMEOUT_MS,
  filePath?: string,
  pagePath?: string,
): Promise<string> => {
  const plan = planServerScripts(html, filePath, pagePath);
  if (plan.segments.every((segment) => segment.kind === "static")) return html;
  return (
    await executeServerScriptPlan(plan, request, context, timeoutMs, filePath)
  ).toString("utf8");
};

/** Where streamed bytes go. Prompt 66 gives this backpressure; here it is a plain write. */
export interface ResponseSink {
  write(buf: Buffer): Promise<void>;
}

export interface ServerScriptStreamer {
  /** Resolves once every `server` job has resolved; rejects if one throws (caller has not committed). */
  ready: Promise<void>;
  /**
   * The caller invokes this exactly once, after `ready` resolves and after it
   * has sent headers. Phase two (writing to the sink) does not start before it.
   */
  commit(): void;
  /** Resolves once every segment has been written to the sink (or the signal aborted). */
  done: Promise<void>;
}

/**
 * Two-phase streaming execution (prompt 65).
 *
 * Phase one: start every `server` job and await all of them. A throw
 * propagates through `ready`; the caller has not yet committed headers, so it
 * can still respond with a 500.
 *
 * Phase two (after the caller commits): walk the segments in document order.
 * Static bytes are written as reached; `server` outputs are already known;
 * `stream` jobs are dispatched through a bounded lookahead window
 * (`STREAM_LOOKAHEAD`) that advances with the write cursor, so a stalled
 * socket also stalls dispatch and their bytes are awaited when their turn
 * comes. A `stream` job that throws under `"error"` cannot become a 500
 * (headers are sent): it is logged at error severity and written as empty.
 * If `signal` aborts, the walk stops and the sink is not called again.
 *
 * The scheduler itself is the portable core in `request-execution.ts`; this
 * function only adapts the Node plan, the ScriptRegistry runner, and the
 * Buffer sink onto it. `manifest` is the page's component manifest, as for
 * `executeServerScriptPlan`.
 */
export const streamServerScripts = (
  plan: ServerScriptPlan,
  request: Request,
  context: ServerScriptContext,
  timeoutMs: number,
  filePath: string | undefined,
  sink: ResponseSink,
  signal?: AbortSignal,
  manifest?: ComponentManifest | null,
): ServerScriptStreamer => {
  const { execution, run } = toExecution(
    plan,
    request,
    context,
    timeoutMs,
    filePath,
    signal,
    manifest,
  );
  const streamer = streamComposedResponse(
    execution,
    run,
    {
      write: (chunk) =>
        sink.write(
          Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        ),
    },
    {
      signal,
      // Status is already committed; this can never be a 500. Same message
      // shape `warn` uses, at error severity.
      onStreamError: (err) =>
        console.error(err instanceof Error ? err.message : String(err)),
    },
  );
  return {
    ready: streamer.ready,
    commit: streamer.commit,
    done: streamer.done,
  };
};
