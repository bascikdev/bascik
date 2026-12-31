/**
 * @module sitemap
 *
 * Sitemap and robots.txt Generation
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * When `generate.sitemap` and/or `generate.robots` are `true` (the defaults),
 * Bascik writes to `dist/` at the end of a build:
 *
 *   dist/sitemap.xml  — XML sitemap listing every HTML page
 *   dist/robots.txt   — robots directives pointing crawlers at the sitemap
 *
 * A robots.txt or sitemap.xml the author wrote in the pages folder is used
 * instead: it is copied like any other file there, and the build warns that
 * the config still says to generate one.
 *
 * Both features need the site URL, which is a per-deployment value and so is
 * not a config key. It comes from `--site-url`, `BASCIK_SITE_URL`, or `.env`
 * (see environment.ts). A build with a feature enabled and no site URL fails
 * with a teaching error; it does not warn.
 *
 * Only runs during `bascik --build`. The dev server does not generate these
 * files.
 *
 * @example
 * ```sh
 * BASCIK_SITE_URL=https://example.com bascik --build
 * ```
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { BascikConfig } from "./config.ts";
import { getSiteUrl } from "./environment.ts";
import { listPages } from "./file-system.ts";
import { getRelativePath } from "./file-system.ts";
import { getHttpPath } from "./paths.ts";
import { readStartTagAttributes, scanHtml } from "./html-scanner.ts";
import { composeSiteUrl, encodeUrlPath } from "./base-path.ts";
import { manifestCollector } from "./manifest.ts";
import { logInfo } from "./log.ts";

/**
 * Escape the five XML metacharacters for safe interpolation into `<loc>` etc.
 * Applied to the configured site URL; URL paths derived from page
 * filenames are already safe but are escaped too for defense in depth.
 */
export const escapeXml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export { encodeUrlPath };

/**
 * True when a relative page path resolves to the site's 404 page
 * (`pages/404.html` → `/404`). Mirrors the detection in `http2.ts` — a page
 * is the 404 page only when its resolved HTTP path is exactly `/404`, so
 * `pages/blog/404.html` (a page *about* 404s) does not match.
 */
export const is404Page = (relativePath: string): boolean =>
  getHttpPath(relativePath) === "/404";

/**
 * True when a relative page path resolves to the site's custom 500 error page
 * (`pages/500.html` → `/500`, prompt 38). Like `/404`, this is not real
 * content and must not be advertised to crawlers as a canonical URL.
 */
export const is500Page = (relativePath: string): boolean =>
  getHttpPath(relativePath) === "/500";

/**
 * Check whether a page HTML contains `<meta name="bascik-sitemap" content="exclude">`.
 */
export const isPageExcludedFromSitemap = async (
  pageFilePath: string,
): Promise<boolean> => {
  try {
    const content = await readFile(pageFilePath, "utf8");
    let excluded = false;
    scanHtml(content, {
      token(token) {
        if (token.kind === "tag" && !token.isEndTag && token.name === "meta") {
          const attrs = readStartTagAttributes(content, token.start);
          let isBascikSitemap = false;
          let isExclude = false;
          for (const attr of attrs) {
            const n = attr.name.toLowerCase();
            const v = attr.value.toLowerCase();
            if (n === "name" && v === "bascik-sitemap") isBascikSitemap = true;
            if (n === "content" && v === "exclude") isExclude = true;
          }
          if (isBascikSitemap && isExclude) excluded = true;
        }
      },
    });
    return excluded;
  } catch {
    return false;
  }
};

/**
 * Build the XML sitemap string from an array of URL paths.
 */
export const buildSitemapXml = (
  siteUrl: string,
  paths: string[],
  base = "/",
): string => {
  const urls = paths
    .map(
      (path) =>
        `  <url>\n    <loc>${escapeXml(composeSiteUrl(siteUrl, base, path))}</loc>\n  </url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`;
};

/**
 * Build the robots.txt string pointing at the sitemap.
 */
export const buildRobotsTxt = (siteUrl: string, base = "/"): string =>
  `User-agent: *\nAllow: /\n\nSitemap: ${composeSiteUrl(siteUrl, base, "/sitemap.xml")}\n`;

/**
 * Whether the author wrote `name` in `directory.pages`. Only the source folder
 * is looked at, since the output folder may hold what an earlier build
 * generated.
 */
const isAuthored = (name: string): boolean =>
  existsSync(resolve(process.cwd(), BascikConfig.directory.pages, name));

/**
 * Which of the two files Bascik writes: those that are on and that the author
 * did not write.
 */
export const siteFilesToGenerate = (): {
  sitemap: boolean;
  robots: boolean;
} => {
  return {
    sitemap:
      (BascikConfig.generate?.sitemap ?? true) && !isAuthored("sitemap.xml"),
    robots:
      (BascikConfig.generate?.robots ?? true) && !isAuthored("robots.txt"),
  };
};

/**
 * The error shown when a feature that needs the site URL is enabled and none
 * of the three sources (`--site-url`, `BASCIK_SITE_URL`, `.env`) supply one.
 * The build fails with this message; it does not warn.
 */
export const buildMissingSiteUrlError = (features: string[]): string => {
  const verb = features.length > 1 ? "are" : "is";
  const disable = features.map((f) => `${f}: false`).join(" and ");
  return (
    `[bascik] error: BASCIK_SITE_URL is not set, but ${features.join(" and ")} ${verb} enabled.\n` +
    `  Set it one of these ways:\n` +
    `    BASCIK_SITE_URL=https://example.com bascik --build\n` +
    `    echo 'BASCIK_SITE_URL=https://example.com' >> .env\n` +
    `    bascik --build --site-url https://example.com\n` +
    `  Or disable the feature${features.length > 1 ? "s" : ""} with ${disable}`
  );
};

/** Says so when the config asks for a file that the author wrote by hand. */
const warnAboutAuthoredFiles = (): void => {
  const { pages, out } = BascikConfig.directory;
  if ((BascikConfig.generate?.robots ?? true) && isAuthored("robots.txt")) {
    const authored = relative(process.cwd(), resolve(pages, "robots.txt"));
    console.warn(
      `warning: ${authored} exists, so generate.robots did not write ${join(out, "robots.txt")}.\n` +
        `  - To keep your authored file and silence this warning, set generate.robots: false\n` +
        `  - To use Bascik's generated file, delete ${authored}\n` +
        `  - Your authored robots.txt should include its own "Sitemap:" line`,
    );
  }
  if ((BascikConfig.generate?.sitemap ?? true) && isAuthored("sitemap.xml")) {
    const authored = relative(process.cwd(), resolve(pages, "sitemap.xml"));
    console.warn(
      `warning: ${authored} exists, so generate.sitemap did not write ${join(out, "sitemap.xml")}.\n` +
        `  - To keep your authored file and silence this warning, set generate.sitemap: false\n` +
        `  - To use Bascik's generated file, delete ${authored}`,
    );
  }
};

/**
 * Generate `dist/sitemap.xml` and `dist/robots.txt`.
 *
 * Called by `processAllPages` at the end of a build. Skipped when
 * `siteFilesToGenerate` names neither. Throws when it names one and no site URL
 * is available.
 */
export const generateSitemapFiles = async (
  transpiledPaths?: string[],
): Promise<void> => {
  const { sitemap: doSitemap, robots: doRobots } = siteFilesToGenerate();

  const isTargetedBuild = Boolean(
    BascikConfig.isBuild && BascikConfig.only && BascikConfig.only.length > 0,
  );
  if (isTargetedBuild) {
    if (doSitemap || doRobots) {
      console.warn(
        `[bascik] warning: Skipping sitemap and robots.txt generation during targeted build (--only).\n` +
          `  The existing sitemap and robots.txt may be stale. Run a full build (bascik --build) to regenerate them.`,
      );
    }
    return;
  }

  warnAboutAuthoredFiles();
  if (!doSitemap && !doRobots) return;

  const siteUrl = getSiteUrl();
  if (!siteUrl) {
    const features: string[] = [];
    if (doSitemap) features.push("generate.sitemap");
    if (doRobots) features.push("generate.robots");
    throw new Error(buildMissingSiteUrlError(features));
  }

  const pagesDir = resolve(process.cwd(), BascikConfig.directory.pages);

  await mkdir(BascikConfig.directory.out, { recursive: true });
  const writes: Promise<void>[] = [];

  if (doSitemap) {
    const allPagePaths = await listPages();
    const rawPaths =
      transpiledPaths ?? allPagePaths.map((p) => getRelativePath(p, "pages"));

    const validPaths = rawPaths
      .map((p) =>
        p.startsWith("pages/") ? p : `pages/${p.replace(/^\/+/, "")}`,
      )
      .filter((rel) => !is404Page(rel) && !is500Page(rel));

    // Remove duplicates and filter excluded meta
    const uniqueRawPaths = Array.from(new Set(validPaths));
    const paths: string[] = [];
    const outDir = resolve(process.cwd(), BascikConfig.directory.out);

    for (const relPath of uniqueRawPaths) {
      const pageSubpath = relPath.replace(/^pages[\\/]/, "");
      const pageFile = resolve(pagesDir, pageSubpath);
      const distFile = resolve(outDir, pageSubpath);
      const excludeCheckPath = existsSync(pageFile)
        ? pageFile
        : existsSync(distFile)
          ? distFile
          : null;
      if (excludeCheckPath) {
        const isExcluded = await isPageExcludedFromSitemap(excludeCheckPath);
        if (isExcluded) continue;
      }

      paths.push(encodeUrlPath(getHttpPath(relPath)));
    }

    // about.html (/about) and about/index.html (/about/) are one route to a
    // reader; list it once, without the slash (audit 159 finding 51). The
    // build warns about the pair.
    const listed = new Set(paths);
    const canonical = paths
      .filter(
        (path) =>
          path === "/" || !path.endsWith("/") || !listed.has(path.slice(0, -1)),
      )
      .sort();

    const sitemapXml = buildSitemapXml(siteUrl, canonical, BascikConfig.base);
    const sitemapPath = join(BascikConfig.directory.out, "sitemap.xml");
    const sitemapRel = relative(process.cwd(), sitemapPath);
    manifestCollector.recordFile(sitemapPath, sitemapXml);
    writes.push(
      writeFile(sitemapPath, sitemapXml, "utf8").then(() =>
        logInfo(`generated: ${sitemapRel}`),
      ),
    );
  }

  if (doRobots) {
    const robotsTxt = buildRobotsTxt(siteUrl, BascikConfig.base);
    const robotsPath = join(BascikConfig.directory.out, "robots.txt");
    const robotsRel = relative(process.cwd(), robotsPath);
    manifestCollector.recordFile(robotsPath, robotsTxt);
    writes.push(
      writeFile(robotsPath, robotsTxt, "utf8").then(() =>
        logInfo(`generated: ${robotsRel}`),
      ),
    );
  }

  await Promise.all(writes);
};
