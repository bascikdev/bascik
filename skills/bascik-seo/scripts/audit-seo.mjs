#!/usr/bin/env node
// Audit built pages in dist/ for the head tags and structure that search engines, social cards, and Lighthouse
// SEO check. Dependency-free; Node.js 24.21+. Run from the project root after `bascik --build`.
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const HELP = `Usage: node audit-seo.mjs [--dist dist] [--site-url https://example.com] [--strict] [--json]

Checks every HTML page in the build output:
  error  missing <title>, meta description, lang, or viewport; invalid JSON-LD; relative canonical or og:image;
         og:image:* or twitter:image:* tags placed before their image tag
  warn   duplicate titles or descriptions, lengths outside editorial targets (not Google rules),
         not exactly one <h1>, images without alt,
         missing canonical or Open Graph tags, canonical that points at another page, missing sitemap.xml/robots.txt
  info   noindex pages (warn when one is still listed in sitemap.xml), missing og:image

404.html and 500.html are only checked for title, lang, and viewport.
The site URL comes from --site-url, BASCIK_SITE_URL, or .env. Exit code 1 on errors (or warnings with --strict).

Options:
  --dist <dir>       Build output directory (default: directory.out from bascik.config, else dist)
  --site-url <url>   Expected origin for canonical URLs
  --strict           Fail on warnings too
  --json             Print JSON
  --help             Show this message`;

const decode = (text) =>
  text
    .replace(
      /&(?:quot|#39|lt|gt|amp);/g,
      (entity) =>
        ({
          "&quot;": '"',
          "&#39;": "'",
          "&lt;": "<",
          "&gt;": ">",
          "&amp;": "&",
        })[entity],
    )
    .replace(/\s+/g, " ")
    .trim();

/** Elements whose content is text to a browser, whatever it looks like. */
const TEXT_ONLY = new Set(["script", "style", "title", "textarea"]);

/**
 * The tags of `html` in order, as { name, end, attributes }, where `attributes` is the text after the name. What only
 * looks like a tag, in a quoted attribute value, a comment, or a TEXT_ONLY element, is not one.
 */
function readTags(html) {
  const out = [];
  const start = /<!--|<(\/?)([a-z][^\s/>]*)/gi;
  // Up to the ">" that ends the tag: one inside a quoted value does not.
  const rest = /(?:=\s*(?:"[^"]*"|'[^']*'|(?!["'\s]))|[^>=])*>/y;
  let match;
  while ((match = start.exec(html))) {
    if (!match[2]) {
      const end = html.indexOf("-->", match.index + 2);
      if (end < 0) break;
      start.lastIndex = end + 3;
      continue;
    }
    rest.lastIndex = start.lastIndex;
    const attributes = rest.exec(html)?.[0];
    if (attributes === undefined) break;
    const name = match[2].toLowerCase();
    out.push({ name, end: match[1] === "/", attributes });
    start.lastIndex = rest.lastIndex;
    if (match[1] || !TEXT_ONLY.has(name)) continue;
    // Found in the page itself, in ASCII case: a lowercased copy can be longer than
    // the page ("İ" becomes two characters), so its offsets point past the tag.
    const endTag = new RegExp(`</${name}(?=[\\s/>])`, "gi");
    endTag.lastIndex = rest.lastIndex;
    const close = endTag.exec(html);
    if (!close) break;
    start.lastIndex = close.index;
  }
  return out;
}

/** Attribute values by lowercase name, from the text after a tag's name. */
function attributesOf(text) {
  const attrs = {};
  for (const attr of text.matchAll(
    /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
  )) {
    attrs[attr[1].toLowerCase()] = decode(attr[2] ?? attr[3] ?? attr[4] ?? "");
  }
  return attrs;
}

/**
 * `tags` without those inside `<template>`, whose content is not part of the document until a script clones it. A
 * declarative shadow root (`shadowrootmode`) is rendered, so its content stays.
 */
function outsideTemplates(tags) {
  const open = []; // one entry per open template: whether its content is left out
  let hidden = 0;
  return tags.filter((tag) => {
    if (tag.name !== "template") return hidden === 0;
    if (tag.end) {
      if (open.pop()) hidden--;
    } else {
      const inert = !("shadowrootmode" in attributesOf(tag.attributes));
      open.push(inert);
      if (inert) hidden++;
    }
    return false;
  });
}

/**
 * og:image:* and twitter:image:* tags describe the image tag before them. Any that come before the first
 * image tag of their prefix, such as twitter:image:alt above og:image, make Apple LinkPresentation (iMessage
 * link previews) drop the image.
 */
function imageTagsBeforeRoot(metas) {
  const roots = {
    og: ["og:image", "og:image:url"],
    twitter: ["twitter:image", "twitter:image:src"],
  };
  const seen = new Set();
  const out = [];
  for (const meta of metas) {
    const key = (meta.property ?? meta.name ?? "").toLowerCase();
    const prefix = /^(og|twitter):image(?::|$)/.exec(key)?.[1];
    if (!prefix) continue;
    if (roots[prefix].includes(key)) seen.add(prefix);
    else if (!seen.has(prefix)) out.push({ tag: key, root: roots[prefix][0] });
  }
  return out;
}

/** Facts about one page. Exported for tests. */
export function inspectPage(html) {
  const all = readTags(html);
  const starts = (list, name) =>
    list.filter((tag) => tag.name === name && !tag.end);
  const tags = (name) =>
    starts(all, name).map((tag) => attributesOf(tag.attributes));
  const metas = tags("meta");
  const metaBy = (key, value) =>
    metas.find((m) => (m[key] ?? "").toLowerCase() === value)?.content;
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const jsonLd = [
    ...html.matchAll(
      /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ].map((m) => m[1]);
  return {
    lang: tags("html")[0]?.lang,
    title: titleMatch ? decode(titleMatch[1]) : undefined,
    description: metaBy("name", "description"),
    viewport: metaBy("name", "viewport"),
    robots: metaBy("name", "robots"),
    canonical: tags("link").find((l) =>
      (l.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"),
    )?.href,
    og: {
      title: metaBy("property", "og:title"),
      description: metaBy("property", "og:description"),
      url: metaBy("property", "og:url"),
      image: metaBy("property", "og:image"),
    },
    imageTagsBeforeRoot: imageTagsBeforeRoot(metas),
    h1Count: starts(outsideTemplates(all), "h1").length,
    imagesWithoutAlt: tags("img").filter((img) => !("alt" in img)).length,
    jsonLd,
  };
}

/** Run every check over { path, file, html } pages. Exported for tests. */
export function auditPages(
  pages,
  {
    siteUrl,
    base = "/",
    hasSitemap = true,
    hasRobots = true,
    sitemapUrls = [],
  } = {},
) {
  const findings = [];
  const add = (level, page, message) => findings.push({ level, page, message });
  const facts = pages.map((page) => ({ ...page, ...inspectPage(page.html) }));
  const isErrorPage = (page) => /^(404|500)\.html$/.test(page.file);
  const origin = siteUrl?.replace(/\/+$/, "");
  const baseNoSlash = base.replace(/\/$/, "");

  for (const page of facts) {
    if (!page.lang) add("error", page.path, "<html> has no lang attribute");
    if (!page.viewport)
      add("error", page.path, 'missing <meta name="viewport">');
    if (!page.title) add("error", page.path, "missing or empty <title>");
    if (isErrorPage(page)) continue;
    if (page.robots && /noindex/i.test(page.robots)) {
      add("info", page.path, "marked noindex (kept out of search results)");
      const listed = sitemapUrls.some(
        (loc) => loc === `${origin}${baseNoSlash}${page.path}`,
      );
      if (origin && listed) {
        add(
          "warn",
          page.path,
          'noindex page is listed in sitemap.xml; add <meta name="bascik-sitemap" content="exclude" /> to the page source',
        );
      }
    }

    if (page.title && (page.title.length < 10 || page.title.length > 65)) {
      add(
        "warn",
        page.path,
        `title is ${page.title.length} characters; editorial target is 10 to 65: "${page.title}"`,
      );
    }
    if (!page.description)
      add("error", page.path, 'missing <meta name="description">');
    else if (page.description.length < 50 || page.description.length > 160) {
      add(
        "warn",
        page.path,
        `description is ${page.description.length} characters; editorial target is 50 to 160`,
      );
    }
    if (page.h1Count !== 1)
      add(
        "warn",
        page.path,
        `has ${page.h1Count} <h1> elements; use exactly one`,
      );
    if (page.imagesWithoutAlt)
      add(
        "warn",
        page.path,
        `${page.imagesWithoutAlt} <img> without alt (use alt="" for decorative images)`,
      );

    if (!page.canonical)
      add(origin ? "warn" : "info", page.path, 'no <link rel="canonical">');
    else if (!/^https?:\/\//i.test(page.canonical))
      add(
        "error",
        page.path,
        `canonical must be an absolute URL: ${page.canonical}`,
      );
    else if (origin) {
      const expected = `${origin}${baseNoSlash}${page.path}`;
      if (
        page.canonical !== expected &&
        page.canonical !== expected.replace(/\/$/, "")
      ) {
        add(
          "warn",
          page.path,
          `canonical ${page.canonical} does not point at this page (${expected})`,
        );
      }
    }

    for (const key of ["title", "description", "url"]) {
      if (!page.og[key]) add("warn", page.path, `missing og:${key}`);
    }
    if (!page.og.image)
      add("info", page.path, "no og:image; shared links get no preview image");
    else if (!/^https?:\/\//i.test(page.og.image))
      add(
        "error",
        page.path,
        `og:image must be an absolute URL: ${page.og.image}`,
      );
    for (const { tag, root } of page.imageTagsBeforeRoot)
      add(
        "error",
        page.path,
        `${tag} comes before ${root}; put it after the image tag or iMessage link previews drop the image`,
      );

    page.jsonLd.forEach((block, index) => {
      try {
        const data = JSON.parse(block);
        const items = Array.isArray(data) ? data : [data];
        if (items.some((item) => !item["@context"] && !data["@context"]))
          add("warn", page.path, `JSON-LD block ${index + 1} has no @context`);
      } catch (error) {
        add(
          "error",
          page.path,
          `JSON-LD block ${index + 1} is not valid JSON: ${error.message}`,
        );
      }
    });
  }

  for (const key of ["title", "description"]) {
    const seen = new Map();
    for (const page of facts.filter((p) => !isErrorPage(p) && p[key]))
      seen.set(page[key], [...(seen.get(page[key]) ?? []), page.path]);
    for (const [value, paths] of seen) {
      if (paths.length > 1)
        add(
          "warn",
          paths.join(", "),
          `share the same ${key}: "${value.slice(0, 80)}"`,
        );
    }
  }
  if (!hasSitemap)
    add(
      "warn",
      "sitemap.xml",
      "not found; set BASCIK_SITE_URL when building so Bascik generates it",
    );
  if (!hasRobots)
    add(
      "warn",
      "robots.txt",
      "not found; set BASCIK_SITE_URL when building so Bascik generates it",
    );
  return findings;
}

function htmlFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) htmlFiles(full, out);
    else if (entry.name.endsWith(".html")) out.push(full);
  }
  return out;
}

/**
 * BASCIK_SITE_URL from the text of a .env file, parsed with Node's util.parseEnv as Bascik reads it: CRLF line ends,
 * quotes and comments are handled the same way. An empty value reads as unset.
 */
export function siteUrlFromEnv(text) {
  return parseEnv(text).BASCIK_SITE_URL?.trim() || undefined;
}

/** "/", "/about", or "/blog/post/" for a dist-relative HTML file. Exported for tests. */
export function pagePathOf(rel) {
  const path = rel.split(sep).join("/");
  if (path === "index.html") return "/";
  if (path.endsWith("/index.html"))
    return `/${path.slice(0, -"index.html".length)}`;
  return `/${path.replace(/\.html$/, "")}`;
}

function findRoot(start) {
  let dir = resolve(start);
  while (true) {
    if (
      [
        "bascik.config.js",
        "bascik.config.mjs",
        "bascik.config.ts",
        "package.json",
      ].some((f) => existsSync(join(dir, f)))
    )
      return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(start);
    dir = parent;
  }
}

async function main() {
  const { values } = parseCliArgs("audit-seo", {
    options: {
      dist: { type: "string" },
      "site-url": { type: "string" },
      strict: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return console.log(HELP);

  const root = findRoot(process.cwd());
  let config = {};
  for (const file of [
    "bascik.config.js",
    "bascik.config.mjs",
    "bascik.config.ts",
  ]) {
    if (existsSync(join(root, file))) {
      try {
        config =
          (await import(pathToFileURL(join(root, file)).href)).default ?? {};
      } catch (error) {
        process.stderr.write(
          `audit-seo: could not load ${file}: ${error.message}\n`,
        );
        process.exit(1);
      }
      break;
    }
  }
  const dist = resolve(root, values.dist ?? config.directory?.out ?? "dist");
  if (!existsSync(dist)) {
    process.stderr.write(
      `audit-seo: ${relative(root, dist) || dist} does not exist. Run \`bascik --build\` first.\n`,
    );
    process.exit(1);
  }
  const envFile = join(root, ".env");
  const fromEnvFile = existsSync(envFile)
    ? siteUrlFromEnv(readFileSync(envFile, "utf8"))
    : undefined;
  const siteUrl =
    values["site-url"] ?? process.env.BASCIK_SITE_URL ?? fromEnvFile;
  const rawBase = typeof config.base === "string" ? config.base : "/";
  const base = `/${rawBase.replace(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/");

  const pages = htmlFiles(dist).map((file) => {
    const rel = relative(dist, file);
    return {
      file: rel.split(sep).join("/"),
      path: pagePathOf(rel),
      html: readFileSync(file, "utf8"),
    };
  });
  const sitemapFile = join(dist, "sitemap.xml");
  const sitemapUrls = existsSync(sitemapFile)
    ? [
        ...readFileSync(sitemapFile, "utf8").matchAll(/<loc>([^<]+)<\/loc>/g),
      ].map((m) => decode(m[1]))
    : [];
  const findings = auditPages(pages, {
    siteUrl,
    base,
    sitemapUrls,
    hasSitemap: existsSync(sitemapFile),
    hasRobots: existsSync(join(dist, "robots.txt")),
  });

  if (values.json) {
    console.log(
      JSON.stringify(
        { dist, siteUrl: siteUrl ?? null, pages: pages.length, findings },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Checked ${pages.length} pages in ${relative(root, dist) || dist}${siteUrl ? ` for ${siteUrl}` : ""}.`,
    );
    for (const level of ["error", "warn", "info"]) {
      for (const f of findings.filter((x) => x.level === level))
        console.log(`  ${level.padEnd(5)}  ${f.page}  ${f.message}`);
    }
    const counts = ["error", "warn", "info"].map(
      (level) => `${findings.filter((f) => f.level === level).length} ${level}`,
    );
    console.log(
      findings.length ? `\n${counts.join(", ")}` : "No SEO problems found.",
    );
  }
  const failed = findings.some(
    (f) => f.level === "error" || (values.strict && f.level === "warn"),
  );
  process.exitCode = failed ? 1 : 0;
}

// Compare real paths: Node resolves symlinks in the main module's path before it sets import.meta.url, so comparing it
// with argv[1] as typed made the script a silent no-op (exit 0, no output) whenever a folder on the path was a symlink
// or junction, such as the skills CLI's install into .claude/skills.
const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
})();
if (invokedDirectly) await main();

/**
 * `parseArgs`, with a short message naming the flag and the valid ones, and
 * exit code 2, in place of Node's stack trace on a mistyped or missing flag.
 */
function parseCliArgs(name, config) {
  try {
    return parseArgs(config);
  } catch (error) {
    if (!String(error?.code).startsWith("ERR_PARSE_ARGS_")) throw error;
    const valid = Object.entries(config.options ?? {})
      .map(
        ([long, option]) =>
          `${option.short ? `-${option.short}, ` : ""}--${long}`,
      )
      .join(", ");
    const flag = /'([^']+)'/.exec(error.message)?.[1];
    const problem =
      error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && flag
        ? `unknown option "${flag}"`
        : error.message.split(". ")[0].replace(/\.$/, "");
    process.stderr.write(
      `${name}: ${problem}. Valid options: ${valid}. Run with --help.\n`,
    );
    process.exit(2);
  }
}
