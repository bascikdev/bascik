/**
 * @module dev-origin-markers
 * The `originMarkers` setting, applied where component files are read and
 * where script output is spliced in (element-origin.ts has the grammar).
 */
import { relative, resolve } from "node:path";
import { BascikConfig } from "./config.ts";
import { ORIGIN_ATTRIBUTE, originAttributeValue } from "./element-origin.ts";
import { setAsideAuthorOrigins } from "./element-origin.ts";
import { stampStartTags } from "./element-source.ts";
import { getHtmlAttributeValue } from "./html-patterns.ts";

/**
 * `path` from the project folder, with `/`. Not file-system.ts's
 * `getProjectPath`: the production server loads this module (through
 * server-scripts.ts) and must not load the build modules that one brings.
 */
const projectPath = (path: string): string =>
  relative(process.cwd(), resolve(process.cwd(), path)).replace(/\\/g, "/");

/**
 * Whether this process records origin markers: the dev server with the
 * setting on. A build (`bascik --build`, `bascik dev --target`) and the
 * production server never do, whatever the config says.
 */
export const originMarkersOn = (): boolean =>
  BascikConfig.originMarkers === true &&
  !BascikConfig.isBuild &&
  !BascikConfig.isProdServer;

/**
 * A component file just read, with `component <file>:<line>` on each of its
 * elements when markers are on (positions measured in `raw`, the file as
 * written; see `stampStartTags`), otherwise `stamped` as it is.
 */
export const withComponentOrigins = (
  stamped: string,
  raw: string,
  file: string,
): string => {
  if (!originMarkersOn()) return stamped;
  const prefix = ` ${ORIGIN_ATTRIBUTE}="${originAttributeValue(`component ${projectPath(file)}`)}:`;
  return stampStartTags(stamped, raw, (line) => `${prefix}${line}"`);
};

/** The script kinds whose output is marked. */
export type ScriptOriginKind = "build" | "build-once" | "server" | "stream";

/**
 * The marker value for a script's output, `<kind> <file>:<line>`, or
 * undefined when markers are off or where the script was written was not
 * recorded when its file was read: then its output gets no marker, which is
 * better than one that names the wrong place.
 */
export const scriptOrigin = (
  kind: ScriptOriginKind,
  file: string | undefined,
  line: number | undefined,
): string | undefined =>
  originMarkersOn() && file && line !== undefined && line > 0
    ? `${kind} ${projectPath(file)}:${line}`
    : undefined;

/**
 * `scriptOrigin` for a directive script's opening tag, from the file and
 * line recorded on it when its file was read (`stampDirectiveSources`). A
 * tag without them, or with a file name that is not URI-encoded, names
 * nothing: a line measured later, in transformed HTML, is not where the
 * author wrote the script.
 */
export const scriptOriginFromTag = (
  kind: ScriptOriginKind,
  openTag: string,
): string | undefined => {
  if (!originMarkersOn()) return undefined;
  const file = getHtmlAttributeValue(openTag, "data-bascik-source-file");
  const line = getHtmlAttributeValue(openTag, "data-bascik-source-line");
  if (!file || !line || !/^\d+$/.test(line)) return undefined;
  try {
    return scriptOrigin(kind, decodeURIComponent(file), Number(line));
  } catch {
    return undefined;
  }
};

/**
 * A page file's text as read, with an author's own `data-bascik-origin` set
 * aside (`setAsideAuthorOrigins`) when markers are on, so slot content
 * written in the page never reports an origin the author typed.
 */
export const withPageOrigins = (html: string): string =>
  originMarkersOn() ? setAsideAuthorOrigins(html) : html;
