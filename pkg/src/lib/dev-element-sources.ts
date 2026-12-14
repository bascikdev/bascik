/**
 * @module dev-element-sources
 * The `sourcePositions` setting, applied where pages and components are read.
 */
import { relative, sep } from "node:path";
import { BascikConfig } from "./config.ts";
import { stampElementSources } from "./element-source.ts";

/**
 * `stampElementSources` when the dev server is asked for positions, otherwise
 * `stamped` as it is. `file` is named from the project's folder, with `/`.
 * A build never records positions, whatever the config says: they describe
 * the author's machine and have no use in what is published.
 */
export const withElementSources = (
  stamped: string,
  raw: string,
  file: string,
): string =>
  BascikConfig.sourcePositions && !BascikConfig.isBuild
    ? stampElementSources(
        stamped,
        raw,
        relative(process.cwd(), file).split(sep).join("/"),
      )
    : stamped;
