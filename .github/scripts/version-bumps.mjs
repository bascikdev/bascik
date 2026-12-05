#!/usr/bin/env node
/**
 * Fails when a published package changed since its released version but still
 * has that version. A version is released when its release tag (the prefixes in
 * release.mjs) is on origin. After that, any change to what the package ships
 * needs a new version: npm never takes the same version twice, so the change
 * would otherwise wait for an unrelated bump, or ship under a number whose
 * tarball does not have it.
 *
 * What a package ships, for this check: its non-test sources and build config
 * (SHIPPED below), and every manifest field except the ones only contributors
 * see (DEV_ONLY_FIELDS). README, test and fixture changes need no release.
 *
 * Run with `yarn check:versions`. CI runs it in the stage 1 standards job.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGES } from "./release.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The tracked paths whose changes reach each release artifact. */
export const SHIPPED = {
  // lsp builds with tsc -p ./tsconfig.json; it has no tsconfig.build.json.
  lsp: ["lsp/src", "lsp/tsconfig.json"],
  // Each tsconfig.build.json extends the package's tsconfig.json, so a change
  // to the base config (target, module) changes the build too.
  pkg: [
    "pkg/src",
    "pkg/bin/bascik.js",
    "pkg/tsconfig.build.json",
    "pkg/tsconfig.json",
  ],
  create: ["create/src", "create/tsconfig.build.json", "create/tsconfig.json"],
  cloudflare: [
    "adapters/cloudflare/src",
    "adapters/cloudflare/tsconfig.build.json",
    "adapters/cloudflare/tsconfig.json",
  ],
  netlify: [
    "adapters/netlify/src",
    "adapters/netlify/tsconfig.build.json",
    "adapters/netlify/tsconfig.json",
  ],
  // ai ships dist/ (built from src with tsconfig.build.json) and its
  // components/ directory as is (the "files" field in ai/package.json).
  ai: ["ai/src", "ai/components", "ai/tsconfig.build.json", "ai/tsconfig.json"],
  // The VSIX bundles the language server from source (build.mjs), so a
  // change under lsp/src ships in the extension too.
  extension: [
    "extensions/vscode-bascik/src",
    "extensions/vscode-bascik/syntaxes",
    "extensions/vscode-bascik/snippets",
    "extensions/vscode-bascik/icon.png",
    "extensions/vscode-bascik/build.mjs",
    "extensions/vscode-bascik/.vscodeignore",
    "lsp/src",
    "lsp/tsconfig.json",
  ],
};

/** Test-only files inside the shipped paths; the build configs leave them out of dist/. */
export const TEST_ONLY = [
  "**/*.test.*",
  "**/*.test-helper.*",
  "**/*.test.util.*",
  "**/*.fixture.*",
  "**/*.fixtures.*",
  "**/__fixtures__/**",
  "**/test-fixtures/**",
  "pkg/src/lib/build-fixtures.ts",
  "extensions/vscode-bascik/src/test/**",
  // Storage contract suites for ai's own tests; tsconfig.build.json leaves them out.
  "ai/src/**/*.contract.ts",
];

/** Manifest fields no installer reads: a change to them alone needs no release. */
export const DEV_ONLY_FIELDS = ["version", "devDependencies", "scripts"];

/** @param {string[]} args */
function git(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  }).trim();
}

/** @param {string} dir */
function readManifest(dir) {
  return JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
}

/** Manifest fields whose condition objects match in key order: the first condition that applies wins. */
const ORDERED_CONDITIONS = ["exports", "imports"];

/**
 * A comparable form of a manifest value. Object keys are sorted, except in a
 * condition object under exports or imports, where reordering the conditions
 * changes which file loads. A subpath map (keys starting with "." or "#") is
 * still sorted, since Node does not match subpaths in order.
 * @param {unknown} value @param {boolean} [conditions] @returns {string}
 */
function canonical(value, conditions = false) {
  if (Array.isArray(value))
    return `[${value.map((item) => canonical(item, conditions)).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    const subpaths = keys.every(
      (key) => key.startsWith(".") || key.startsWith("#"),
    );
    if (!conditions || subpaths) keys.sort();
    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical(/** @type {Record<string, unknown>} */ (value)[key], conditions)}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The manifest fields an installer sees that differ between two manifests.
 * @param {Record<string, unknown>} released @param {Record<string, unknown>} current
 */
export function changedFields(released, current) {
  const keys = new Set([...Object.keys(released), ...Object.keys(current)]);
  return [...keys]
    .filter((key) => !DEV_ONLY_FIELDS.includes(key))
    .filter((key) => {
      const conditions = ORDERED_CONDITIONS.includes(key);
      return (
        canonical(released[key], conditions) !==
        canonical(current[key], conditions)
      );
    })
    .sort();
}

/**
 * @typedef {{
 *   id: string, dir: string, name: string, version: string, tag: string,
 *   files: string[], fields: string[]
 * }} UnreleasedChange
 */

/**
 * Each package whose version is released but whose shipped files or manifest
 * changed since that release. It reads the working tree, so it can run before
 * a commit; in CI the working tree is the commit under test.
 * @param {{
 *   run?: (args: string[]) => string,
 *   manifestOf?: (dir: string) => Record<string, any>
 * }} [dependencies]
 * @returns {UnreleasedChange[]}
 */
export function unreleasedChanges({
  run = git,
  manifestOf = readManifest,
} = {}) {
  const candidates = PACKAGES.map((pkg) => {
    const manifest = manifestOf(pkg.dir);
    // One extension version ships to one Marketplace channel or the other.
    const prefixes =
      pkg.id === "extension" ? [pkg.prefix, "ext-pre-v"] : [pkg.prefix];
    return {
      ...pkg,
      manifest,
      tags: prefixes.map((prefix) => `${prefix}${manifest.version}`),
    };
  });
  const listed = run([
    "ls-remote",
    "--tags",
    "origin",
    ...candidates.flatMap((pkg) => pkg.tags.map((tag) => `refs/tags/${tag}`)),
  ]);
  const onOrigin = new Set(
    listed
      .split("\n")
      .filter(Boolean)
      .map((line) =>
        line
          .split("\t")[1]
          .replace(/^refs\/tags\//, "")
          .replace(/\^\{\}$/, ""),
      ),
  );
  const shallow = run(["rev-parse", "--is-shallow-repository"]) === "true";
  /** @type {UnreleasedChange[]} */
  const changes = [];
  for (const pkg of candidates) {
    const tag = pkg.tags.find((candidate) => onOrigin.has(candidate));
    if (!tag) continue; // This version is not released yet.
    const ref = `refs/tags/${tag}`;
    let local = true;
    try {
      run(["rev-parse", "--quiet", "--verify", `${ref}^{commit}`]);
    } catch {
      local = false;
    }
    // A CI checkout is shallow and has no tags; one commit is enough to diff
    // against. A full clone fetches normally, so it never becomes shallow.
    if (!local)
      run([
        "fetch",
        "--no-tags",
        ...(shallow ? ["--depth=1"] : []),
        "origin",
        `+${ref}:${ref}`,
      ]);
    const files = run([
      "diff",
      "--name-only",
      ref,
      "--",
      ...SHIPPED[/** @type {keyof typeof SHIPPED} */ (pkg.id)],
      ...TEST_ONLY.map((pattern) => `:(glob,exclude)${pattern}`),
    ])
      .split("\n")
      .filter(Boolean);
    const released = JSON.parse(
      run(["show", `${ref}:${pkg.dir}/package.json`]),
    );
    const fields = changedFields(released, pkg.manifest);
    if (files.length || fields.length)
      changes.push({
        id: pkg.id,
        dir: pkg.dir,
        name: pkg.manifest.name,
        version: pkg.manifest.version,
        tag,
        files,
        fields,
      });
  }
  return changes;
}

/** @param {UnreleasedChange[]} changes */
export function describe(changes) {
  if (changes.length === 0)
    return "Every package that changed since its release has a new version.";
  return [
    ...changes.map((change) =>
      [
        `${change.name} (${change.dir}) is still ${change.version}, released as ${change.tag}, but what it ships changed since:`,
        ...change.fields.map((field) => `  package.json: ${field}`),
        ...change.files.map((file) => `  ${file}`),
      ].join("\n"),
    ),
    'Bump each one\'s version (RELEASING.md, "Versions and ranges") and add a CHANGELOG bullet that names the new version.',
  ].join("\n\n");
}

if (import.meta.main) {
  try {
    const changes = unreleasedChanges();
    const report = describe(changes);
    if (changes.length) {
      console.error(report);
      process.exitCode = 1;
    } else console.log(report);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
