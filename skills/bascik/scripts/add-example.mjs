#!/usr/bin/env node
// Copy an example component or site from https://bascik.dev/example-components into the current Bascik project.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import {
  componentRoots,
  docsBaseUrl,
  fail,
  findProjectRoot,
  isMain,
  loadProjectConfig,
  pagesDirectory,
} from "./lib/project.mjs";
import { listComponents } from "./lib/components.mjs";

const HELP = `Usage: node add-example.mjs --list
       node add-example.mjs <example>[/<path>] [...more] [--dry-run] [--force]

Copies examples from https://bascik.dev/example-components into this project. Every example is tested with the real compiler
and in a browser before it is published.

References:
  tab-group                          a component, into your first component folder
  contact-form                       a component with a form, plus the API route it posts to and that route's modules
  starter-site                       a whole example site
  starter-site/src/lib/seo.ts        one file of a site
  starter-site/src/pages/blog        a folder of a site

Copying site files also copies the components they use, from the site or from the example components, and the
modules they import (such as src/lib/seo.ts) and the content folders those modules read.
Site files map to your config's folders:
src/components -> first directory.components root, src/pages -> directory.pages, src/lib -> <scripts.importRoot>/lib,
src/api -> directory.api (its "../lib/" imports are corrected when it moves), and anything else (scripts/, content/) to the same path under the project root.
bascik.config.ts, package.json, and README.md are printed, never copied: merge them by hand.

Nothing is written when any file would overwrite a different existing file, unless you pass --force.
A src/lib/site.ts you already have is always kept, with --force too: it holds your site's name and other facts. When
the copied files read a fact it lacks, nothing is written and the missing lines are printed for you to add (the whole
SITE object when it exports none).

Options:
  --list            List every example
  --dry-run         Show what would be copied without writing
  --force           Overwrite files that exist and differ
  --source <where>  Read the examples from a URL or a local examples.json (default: <docs>/assets/examples.json)
  --help            Show this message

Environment:
  BASCIK_DOCS_URL   Docs origin (default https://bascik.dev)`;

const REFERENCE_ONLY = new Set([
  "bascik.config.ts",
  "bascik.config.js",
  "package.json",
  "README.md",
]);

/** Holds what is true of one site (its name, description, email), so a project's own copy is never replaced. */
const SITE_FACTS = "src/lib/site.ts";

/** Load the examples bundle from a URL or a local file. Exported for tests. */
export async function loadBundle(
  source = `${docsBaseUrl()}/assets/examples.json`,
) {
  let text;
  if (/^https?:\/\//i.test(source)) {
    let response;
    try {
      response = await fetch(source, { signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new Error(
        `could not reach ${source}: ${error.message}. Check the network, or pass --source <examples.json>.`,
      );
    }
    if (!response.ok)
      throw new Error(`${source} returned HTTP ${response.status}`);
    text = await response.text();
  } else {
    text = readFileSync(resolve(source), "utf8");
  }
  // A 200 answer is not always the bundle: a sign-in page, a proxy's error page, or the wrong file parses as
  // nothing, or as JSON of another shape. Name the source and say what it held, never the parser's message.
  const wrong = (what) =>
    new Error(
      `${source} does not hold the examples bundle: ${what}. Check the address or path, or pass --source <examples.json>.`,
    );
  let bundle;
  try {
    bundle = JSON.parse(text);
  } catch {
    const start = text.trimStart();
    if (start === "") throw wrong("it is empty");
    throw wrong(
      start.startsWith("<")
        ? "it is an HTML page, such as a sign-in or error page, not JSON"
        : "it is not JSON",
    );
  }
  if (
    bundle === null ||
    typeof bundle !== "object" ||
    typeof bundle.version !== "number"
  )
    throw wrong("it is JSON, but not a bundle with a version");
  if (bundle.version !== 1) {
    throw new Error(
      `${source} is not a supported examples bundle (version ${bundle.version}). Update the skills.`,
    );
  }
  if (!Array.isArray(bundle.examples))
    throw wrong("it is JSON, but its examples are not a list");
  for (const example of bundle.examples) {
    const problem = exampleProblem(example);
    if (problem)
      throw wrong(
        `its examples are not in the form this script reads (${problem})`,
      );
  }
  return bundle;
}

/**
 * What is wrong with one entry of the bundle's `examples`, or null: every field the script reads must have the type
 * it reads it as. The answer names the example, so a reader can find it in the file.
 */
function exampleProblem(example) {
  const text = (value) => typeof value === "string";
  if (example === null || typeof example !== "object" || !text(example.name))
    return "an example has no name";
  const name = example.name;
  if (example.kind !== "component" && example.kind !== "site")
    return `${name} is neither a component nor a site`;
  if (!text(example.description)) return `${name} has no description`;
  if (!text(example.docs)) return `${name} has no docs page`;
  if (!Array.isArray(example.files)) return `${name} has no list of files`;
  const fileOk = (file) =>
    file !== null &&
    typeof file === "object" &&
    text(file.path) &&
    text(file.content) &&
    Array.isArray(file.uses) &&
    file.uses.every(text) &&
    (file.needs === undefined ||
      (Array.isArray(file.needs) && file.needs.every(text)));
  if (!example.files.every(fileOk))
    return `a file of ${name} lacks its path, content or uses, or its needs are not a list`;
  return null;
}

/**
 * Where a file of an example lands in the project, or undefined for files that are only printed.
 * `layout` holds absolute paths: root, componentRoot, pagesDir, importRoot, apiDir. Exported for tests.
 */
export function destinationFor(example, filePath, layout) {
  const segments = filePath.split(/[\\/]/);
  if (
    isAbsolute(filePath) ||
    segments.some(
      (segment) => segment === ".." || segment === "" || segment === ".",
    )
  ) {
    throw new Error(`unsafe path in the examples bundle: ${filePath}`);
  }
  if (example.kind === "component") {
    if (
      typeof example.name !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(example.name)
    ) {
      throw new Error(
        `unsafe example name in the examples bundle: ${example.name}`,
      );
    }
    return join(layout.componentRoot, example.name, filePath);
  }
  if (REFERENCE_ONLY.has(filePath)) return undefined;
  const [first, second, ...rest] = filePath.split("/");
  if (first === "src") {
    const tail = rest.join("/");
    if (second === "components") return join(layout.componentRoot, tail);
    if (second === "pages") return join(layout.pagesDir, tail);
    if (second === "api") return join(layout.apiDir, tail);
    return join(layout.importRoot, second, tail);
  }
  return join(layout.root, filePath);
}

/**
 * The component tag a destination file defines, or undefined: every .html file under a component root is a
 * component named after the file, in the folder layout (<name>/<name>.html) and the flat one (<name>.html) alike.
 * Exported for tests.
 */
export function componentTagOf(destination, componentRoot) {
  if (!destination.toLowerCase().endsWith(".html")) return undefined;
  const rel = relative(componentRoot, destination);
  if (!rel || rel.split(/[\\/]/)[0] === ".." || isAbsolute(rel))
    return undefined;
  return basename(destination, extname(destination)).toLowerCase();
}

const SCRIPT_FILE = /\.(?:html|[cm]?[jt]s)$/;
const MODULE_EXTENSIONS = [
  "",
  ".ts",
  ".mts",
  ".js",
  ".mjs",
  "/index.ts",
  "/index.js",
];

/**
 * A route's text with its "../lib/" imports pointing at the project's lib folder, which directory.api or
 * scripts.importRoot can move. Node loads a route as written, so a wrong path fails every request. Exported for tests.
 */
export function withLibImports(content, destination, layout) {
  const lib = relative(
    dirname(destination),
    join(layout.importRoot, "lib"),
  ).replace(/\\/g, "/");
  const from = lib.startsWith(".") ? lib : `./${lib}`;
  return content.replace(
    /(\bfrom\s*")(?:\.\.\/)+lib\//g,
    (_, start) => `${start}${from}/`,
  );
}

/**
 * The lines a project's own site.ts lacks for the files being copied: one per field they read as `SITE.<field>` that
 * `site`, the SITE it exports, does not have, with the example's value from `exampleSource`. Exported for tests.
 */
export function missingSiteFacts(contents, site, exampleSource) {
  const fields = new Set(
    contents.flatMap((content) =>
      [...content.matchAll(/\bSITE\.(\w+)/g)].map((match) => match[1]),
    ),
  );
  return [...fields]
    .filter((field) => site?.[field] === undefined)
    .map(
      (field) =>
        new RegExp(`^ *(${field}:\\s*".*",)$`, "m").exec(exampleSource)?.[1] ??
        `${field}: "",`,
    );
}

/** Resolve "a/./b/../c" against a base folder inside the example, or undefined when it leaves the example. */
function normalizeInside(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!out.length) return undefined;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

/**
 * The paths of a site's files that a file needs to run: the modules it imports (`./x`, `../x`, and `@/x`, which is
 * the site's `src/`), and the files or folders its code names in a string, such as a "content/posts" folder a
 * helper reads. Packages, node: builtins, and URLs are not site files. Exported for tests.
 */
export function siteDependencies(file, sitePaths) {
  if (!SCRIPT_FILE.test(file.path)) return [];
  const found = new Set();
  const withExtension = (base) =>
    MODULE_EXTENSIONS.map((extension) => `${base}${extension}`).find((path) =>
      sitePaths.has(path),
    );
  const source = file.content;
  for (const match of source.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\1/g,
  )) {
    const specifier = match[2].replace(/[?#].*$/, "");
    const base = specifier.startsWith("@/")
      ? normalizeInside(`src/${specifier.slice(2)}`)
      : /^\.\.?\//.test(specifier)
        ? normalizeInside(
            `${file.path.split("/").slice(0, -1).join("/")}/${specifier}`,
          )
        : undefined;
    const resolved = base === undefined ? undefined : withExtension(base);
    if (resolved) found.add(resolved);
  }
  for (const match of source.matchAll(/(["'`])([^"'`\n]+)\1/g)) {
    const path = normalizeInside(match[2]);
    if (!path || !path.includes("/") || match[2].startsWith("/")) continue;
    if (sitePaths.has(path)) found.add(path);
    else {
      const prefix = `${path}/`;
      for (const sitePath of sitePaths)
        if (sitePath.startsWith(prefix)) found.add(sitePath);
    }
  }
  found.delete(file.path);
  return [...found];
}

/**
 * The files a reference selects, plus the example components, API routes and modules those files use. Returns
 * [{ example, file }] with each file once. Throws on an unknown reference. Exported for tests.
 */
export function selectFiles(bundle, references) {
  const byName = new Map(
    bundle.examples.map((example) => [example.name, example]),
  );
  const picked = new Map();
  const add = (example, file) => {
    const key = `${example.name}/${file.path}`;
    if (picked.has(key)) return;
    picked.set(key, { example, file });
    // A form is no use without the route it posts to, and that route brings its own modules.
    for (const reference of file.needs ?? []) {
      const [site, ...path] = reference.split("/");
      const owner = byName.get(site);
      const route = owner?.files.find((f) => f.path === path.join("/"));
      if (!route)
        throw new Error(
          `${key} needs ${reference}, which the examples bundle does not have`,
        );
      add(owner, route);
    }
    // A site page that imports "@/lib/x.ts" does not build without that file, and --check cannot tell.
    if (example.kind !== "site") return;
    const sitePaths = new Set(example.files.map((f) => f.path));
    for (const path of siteDependencies(file, sitePaths)) {
      const dependency = example.files.find((f) => f.path === path);
      add(example, dependency);
      // A module can use components too, such as a helper that renders a tag.
      queue.push(...dependency.uses.map((name) => [example, name]));
    }
  };
  // [example the using file belongs to, component name]
  const queue = [];
  for (const reference of references) {
    const [name, ...rest] = reference
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .split("/");
    const example = byName.get(name);
    if (!example) {
      const names = bundle.examples.map((e) => e.name).join(", ");
      throw new Error(`no example named "${name}". Available: ${names}`);
    }
    const path = rest.join("/");
    const files = path
      ? example.files.filter(
          (file) => file.path === path || file.path.startsWith(`${path}/`),
        )
      : example.files;
    if (files.length === 0)
      throw new Error(
        `${name} has no file or folder "${path}". Run with --list, or see ${example.docs}`,
      );
    for (const file of files) {
      add(example, file);
      queue.push(...file.uses.map((name) => [example, name]));
    }
  }
  const seen = new Set();
  while (queue.length) {
    const [owner, name] = queue.shift();
    // A site's own src/components/<name>/ wins over the example component of the same name.
    const local =
      owner.kind === "site"
        ? owner.files.filter((file) =>
            new RegExp(`^src/components/(?:.*/)?${name}/`).test(file.path),
          )
        : [];
    const [example, files] = local.length
      ? [owner, local]
      : [byName.get(name), byName.get(name)?.files ?? []];
    const key = `${example?.name}:${name}`;
    if (!example || seen.has(key)) continue;
    seen.add(key);
    for (const file of files) {
      add(example, file);
      queue.push(...file.uses.map((used) => [example, used]));
    }
  }
  return [...picked.values()];
}

async function main() {
  const { values, positionals } = parseCliArgs("add-example", {
    allowPositionals: true,
    options: {
      list: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      source: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help || (!values.list && positionals.length === 0))
    return console.log(HELP);

  let bundle;
  try {
    bundle = await loadBundle(values.source);
  } catch (error) {
    fail(`add-example: ${error.message}`);
  }
  // An example's docs link is a docs path, or a full URL for examples without a docs page (sites link to GitHub).
  const docsLink = (example) => new URL(example.docs, `${docsBaseUrl()}/`).href;

  if (values.list) {
    for (const kind of ["component", "site"]) {
      const examples = bundle.examples.filter(
        (example) => example.kind === kind,
      );
      if (!examples.length) continue;
      console.log(`\n${kind === "component" ? "Components" : "Sites"}`);
      for (const example of examples) {
        const firstSentence =
          example.description.match(/^.*?[.!?](?=\s|$)/)?.[0] ??
          example.description;
        console.log(`  ${example.name.padEnd(16)} ${firstSentence}`);
        console.log(`  ${"".padEnd(16)} ${docsLink(example)}`);
      }
    }
    return;
  }

  const root = findProjectRoot();
  const config = await loadProjectConfig(root);
  if (config?.error)
    fail(`add-example: could not load ${config.path}: ${config.error.message}`);
  const directory = config?.module?.default?.directory ?? {};
  const roots = componentRoots(root, config?.module);
  const layout = {
    root,
    componentRoot: roots[0],
    pagesDir: pagesDirectory(root, config?.module),
    importRoot: resolve(
      root,
      config?.module?.default?.scripts?.importRoot ?? "src",
    ),
    apiDir: resolve(root, directory.api ?? "src/api"),
  };

  let selected;
  try {
    selected = selectFiles(bundle, positionals);
  } catch (error) {
    fail(`add-example: ${error.message}`);
  }

  const existingComponents = listComponents(roots, root);
  const show = (path) => relative(root, path).replace(/\\/g, "/");
  const plan = [];
  const printed = [];
  let keptFacts;
  for (const { example, file } of selected) {
    let destination;
    try {
      destination = destinationFor(example, file.path, layout);
    } catch (error) {
      fail(`add-example: ${error.message}`);
    }
    if (!destination) {
      if (file.path !== "README.md") printed.push({ example, file });
      continue;
    }
    const tag = componentTagOf(destination, layout.componentRoot);
    if (tag) {
      const clash = existingComponents.find(
        (c) => c.tag === tag && resolve(root, c.file) !== destination,
      );
      if (clash) {
        const same =
          readFileSync(resolve(root, clash.file), "utf8") === file.content;
        if (same) {
          console.log(`same  ${clash.file}  (already in the project)`);
          continue;
        }
        fail(
          `add-example: a component named <${tag}> already exists at ${clash.file}. Rename one of them first.`,
        );
      }
    }
    if (
      file.path === SITE_FACTS &&
      existsSync(destination) &&
      readFileSync(destination, "utf8") !== file.content
    ) {
      console.log(`keep  ${show(destination)}  (your site's facts)`);
      keptFacts = { destination, exampleSource: file.content };
      continue;
    }
    const content = file.path.startsWith("src/api/")
      ? withLibImports(file.content, destination, layout)
      : file.content;
    plan.push({ example, file: { ...file, content }, destination });
  }

  // Everything that stops the copy, so that one run names it all.
  const problems = [];
  // A field the kept file lacks would print "undefined" on a page of a build that passes, so stop here instead.
  if (keptFacts) {
    const path = show(keptFacts.destination);
    let facts;
    try {
      facts = await import(pathToFileURL(keptFacts.destination).href);
    } catch (error) {
      fail(
        `add-example: could not load ${path} to check it has the facts the copied files read; nothing was written. ${error.message}`,
      );
    }
    const missing = missingSiteFacts(
      plan.map(({ file }) => file.content),
      facts.SITE,
      keptFacts.exampleSource,
    );
    if (missing.length) {
      const lines = missing.map((line) => `  ${line}`).join("\n");
      problems.push(
        "SITE" in facts
          ? `add-example: the copied files read facts your ${path} lacks; nothing was written. Add these lines to the SITE object it exports, with your own values, then rerun:\n${lines}`
          : `add-example: the copied files read SITE from your ${path}, which exports no SITE; nothing was written. Add this to that file, with your own values, and keep what it has now, then rerun:\nexport const SITE = {\n${lines}\n};`,
      );
    }
  }

  const conflicts = plan.filter(
    ({ file, destination }) =>
      existsSync(destination) &&
      readFileSync(destination, "utf8") !== file.content,
  );
  if (conflicts.length && !values.force) {
    const list = conflicts.map(
      ({ example, file, destination }) =>
        `  ${show(destination)}  (compare with ${docsLink(example)}, file ${file.path})`,
    );
    problems.push(
      `add-example: these files already exist and differ; nothing was written. Merge by hand, or rerun with --force:\n${list.join("\n")}`,
    );
  }
  if (problems.length) fail(problems.join("\n\n"));

  let written = 0;
  for (const { file, destination } of plan) {
    if (
      existsSync(destination) &&
      readFileSync(destination, "utf8") === file.content
    ) {
      console.log(`same  ${show(destination)}`);
      continue;
    }
    console.log(
      `${values["dry-run"] ? "would" : "write"} ${show(destination)}`,
    );
    if (values["dry-run"]) continue;
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, file.content);
    written++;
  }

  for (const { example, file } of printed) {
    console.log(
      `\n--- ${example.name}/${file.path} (not copied: merge what you need by hand) ---\n${file.content.trimEnd()}`,
    );
  }
  const packageJson = printed.find(({ file }) => file.path === "package.json");
  if (packageJson) {
    const examplePackage = JSON.parse(packageJson.file.content);
    const wanted = Object.keys(examplePackage.dependencies ?? {});
    const wantedDev = Object.keys(examplePackage.devDependencies ?? {});
    const projectPackage = existsSync(join(root, "package.json"))
      ? JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
      : {};
    const have = new Set([
      ...Object.keys(projectPackage.dependencies ?? {}),
      ...Object.keys(projectPackage.devDependencies ?? {}),
    ]);
    const missing = wanted.filter((name) => !have.has(name));
    if (missing.length)
      console.log(
        `\nInstall the dependencies this example uses: npm install ${missing.join(" ")}`,
      );
    const missingDev = wantedDev.filter((name) => !have.has(name));
    if (missingDev.length)
      console.log(
        `\nInstall the dev dependencies this example uses (the language server is what runs per-file checks in \`bascik --check\`): npm install --save-dev ${missingDev.join(" ")}`,
      );
  }
  if (!values["dry-run"])
    console.log(
      `\n${written} file${written === 1 ? "" : "s"} written. Read each file's comments for setup steps.`,
    );
}

if (isMain(import.meta.url)) await main();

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
