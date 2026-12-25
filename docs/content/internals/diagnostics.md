# Diagnostics

Bascik includes a static analysis engine for project diagnostics (`bascik --check`) and a stack trace remapping utility (`stack-trace.ts`) that links runtime script errors back to source HTML files.

## Overview

Diagnostics in Bascik come from three places, each with one job:

1. **Project analysis (`check.ts`, in `@bascik/bascik`)**: answers questions about the whole project. Does the config make sense, do two pages claim one route, is a component never used. It needs the config, every page, and every component at once, so it cannot be done one file at a time.
2. **Per-file analysis (`@bascik/language-server`)**: answers questions about one file. Is this attribute a typo, can this CSS be scoped, does this API route export a handler. It needs only the text of the file, so it runs as you type in the editor, and `bascik --check` runs the same engine over the project. The VS Code extension is a thin client that starts this server, so it holds no rules of its own.
3. **Runtime error remapping (`stack-trace.ts`)**: intercepts unhandled exceptions in `<script data-bascik-build>` and `<script data-bascik-server>` blocks, remapping Node.js stack traces from ephemeral temp files back to the original source HTML file and line offset.

### Where each rule lives

A rule has exactly one home, so a finding is never reported twice and an editor squiggle always matches what CI says. The test for where a rule belongs is simple: **if it needs only one file, it belongs to the language server; if it needs the project, it belongs to `bascik --check`.**

| Home                                 | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bascik --check` (project)           | `config-validation`, `missing-site-url`, `pages-directory`, `duplicate-component-name`, `generated-id-class-collision`, `component-list`, `circular-component-reference`, `duplicate-route-resolution`, `unmatched-tag`, `unused-component`, `route-collision`, `invalid-catch-all`, `dist-html-spec`, `request-render-unsupported`, `request-render-csp-unstable`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `@bascik/language-server` (per file) | `unknown-bascik-attribute`, `unknown-directive-value`, `script-mode-conflict`, `directive-on-non-script`, `missing-prop-prefix`, `undeclared-prop`, `undeclared-slot`, `slot-outside-component`, `component-structure-order`, `component-name-not-hyphenated`, `component-name-underscore`, `unclosed-component-tag`, `prefer-self-closing-component`, `id-reference-undeclared` (hint), `unknown-preserve-token`, `external-form-missing-preserve-name`, `shared-name-group`, `inline-and-companion-styles`, `css-unbalanced-braces` (error in a component, warning elsewhere), `css-preserved-target`, `js-preserved-target`, `middleware-unsupported`, `missing-method-handler`, `invalid-method-case`, `api-handler-return-type`, `api-unguarded-json` (hint), `attr-prop-unsupplied` (hint), `leading-slash-specifier`, the `css-*` and `js-*` scoping-compatibility rules, the `server-script-*` rules (in directive scripts and the modules they run in Node), `hand-written-html-escaper`, `throw-non-error`, `analysis-failed` (a file the analysis threw on), and the component metadata rules |

Two per-file rules read the rest of the project too: `shared-name-group` reports on a component file, but counts how many times each page renders that component (through nested components, with unsaved editor text), so the warning appears in the file to change while you type; and the `attr-prop-unsupplied` hint looks for any page or component that supplies a prop a `data-bascik-attr-*` binding reads.

Two things are deliberately not duplicated:

- **The compiler's own warnings.** When it builds a component, Bascik prints the same scoping-compatibility warnings, because a build must not depend on an optional package. The matcher exists in both packages, and `docs/scripts/compat-matcher-parity.test.ts` fails if they ever disagree.
- **Build failures.** A script that combines two directives is a per-file rule (`script-mode-conflict`) and also a hard error when you build. The rule exists to tell you earlier.

### How `bascik --check` uses the language server

`@bascik/language-server` is an **optional peer dependency** of `@bascik/bascik`. Nothing installs it for you, and the compiler has no production dependencies. Projects scaffolded with `npm create bascik` already list it as a dev dependency.

When `bascik --check` runs, it loads the language server from the project (so the version you installed is the version that runs), hands it the pages folder (markup and stylesheets), the stylesheets `assets.inlineStyles` names, every component root, and the API folder (scripts only), and merges what comes back. Per-file findings are listed by file under their own heading, because that is how an editor shows them. Hints, which are advice for the editor and may be wrong for a project the file cannot see, are left out, so they can never fail a `--strict` run.

When the language server is **not installed**, the project checks still run and the report says what was skipped. `bascik --check --fix` exits 1 instead, because the fixes are the language server's and reporting "nothing fixed" would be a lie. When the installed language server is **too old** for this version of Bascik, the report says to update it.

#### TypeScript checks

`bascik --check --typescript` also asks the language server for TypeScript errors in `type="text/typescript"` blocks.

TypeScript is an optional peer of the language server, never a dependency or bundled. The check loads the project's own `typescript` (5 or 6, since TypeScript 7 publishes no JavaScript language service and TypeScript 4 has no `bundler` module resolution).

Without a usable TypeScript the language server returns one note, which the report shows, and no finding. When an installed language server predates TypeScript checks, the report says to update it.

Each block becomes a virtual `.ts` file beside its HTML file, so imports resolve from the page's folder, and offsets map back to the HTML. Browser blocks and server-side blocks are checked by two TypeScript programs with different libraries.

**A page's browser blocks** are joined into one virtual file, checked with the meaning they have as one classic script:

- The names its plain scripts and in-scope component scripts declare are declared `any`.
- TypeScript's unused errors for top-level names are dropped.
- A top-level interface that names a global one is wrapped in `declare global`.
- The footer redeclares `window`, `self` and `globalThis` for that page with its top-level `var` and `function` names added (typed from their declarations, or `any` for a plain script's).
- TypeScript's "used before being assigned" error is dropped for a name another of the page's scripts declares.
- A block with a syntax error is parsed on its own, reported, and left out.

TypeScript's messages and hovers leave out the names the footer gives a page's globals, so `window` reads `Window & typeof globalThis`.

A page whose browser blocks add to the globals (an interface wrapped in `declare global`, or its own `declare global`) is checked by a client program of its own, so its additions never reach another page. Pages whose additions are written the same and name nothing the page declares, such as one analytics snippet on every page, share one such program.

A component's script runs on every page that uses it, so a page's request also carries the components with TypeScript blocks it uses, directly or through others, whatever `scoping.scriptBlocks` says (`usedComponents`).

Each of their browser blocks that adds to the globals is copied into the page's client program as its own module, never reported there, so its additions (and the component's own types they name) hold on the page. Pages that use the same such components share a program and one copy of each block.

An edit to a component checks every open page again.

Every page due a check is given to the engine first (`preparePages`), so TypeScript builds its programs and type checker once per batch rather than once per page; `--check` does the same for the whole run.

**In the editor**, the same engine runs in a worker thread, after a short pause in typing, so Bascik's own diagnostics are never held up by TypeScript.

- A page edit checks only that page, since a page's blocks import nothing from other pages.
- A change to an imported file, a `tsconfig.json`, a `package.json` or the Bascik config checks every open page.
- Once no open page has TypeScript blocks for 30 seconds, the server releases the engine: the worker drops its programs and exits, and the next page with blocks starts a new one.
- When a file module resolution looked for appears (an import written before its file), every project file gets a new version, so TypeScript resolves the imports again.
- While a check is pending, a publish of Bascik's diagnostics moves the previous TypeScript errors with their blocks and leaves out those of a block whose text changed, so no error is shown on the wrong code.

#### Standalone language server

The language server is also usable on its own, with no `bascik` involved: `npx bascik-language-server --check`. That is the right tool for a shared component library that has no site of its own.

## Static Project Analysis (`check.ts`)

Running `bascik --check` validates the project without starting a full build or web server. If errors are detected, the process exits with code 1, making it suitable for CI/CD status checks.

### Tag Extraction (`extractCustomTags`)

To locate custom component usages, `extractCustomTagOccurrences` scans page and component HTML for custom hyphenated element tags (`<user-card>`, `<nav-header>`):

```ts
export const extractCustomTagOccurrences = (html: string): TagOccurrence[] => {
  // Comments are blanked, keeping their newlines so line numbers stay right.
  const noComments = html.replace(/<!--[\s\S]*?-->/g, (match) => {
    const newlines = match.match(/\n/g);
    return newlines ? newlines.join("") : " ";
  });
  const stripped = stripElementContents(noComments);
  const occurrences: TagOccurrence[] = [];
  // The tag name ends where a browser ends it: at tag whitespace, `/` or `>`.
  const re = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?=[\t\n\f\r \/>])/gi;
  let counted = 0;
  let line = 1;
  for (const m of stripped.matchAll(re)) {
    for (; counted < m.index; counted++)
      if (stripped.charCodeAt(counted) === 10) line++;
    occurrences.push({ tag: m[1].toLowerCase(), line });
  }
  return occurrences;
};
```

Standard HTML tags (`<div>`, `<p>`, `<span>`) contain no hyphens and are ignored.

The exception is a tag one slip from a component's name (`extractMisspelledTagOccurrences`): one letter added, missing or changed, or two neighbors swapped. HTML, SVG and MathML elements are skipped by name, since a component can hold a bare `<stop>` for an `<svg>` in another file, and so is everything inside `<svg>` and `<math>`. A name `components.external` cannot list is skipped too.

In a build, server or stream script, `<` also means "less than", so only a hyphenated tag of five characters or more, one slip from a component's name, is reported (`isMisspelledInScript`).

### Raw-Text Content Stripping (`stripElementContents`)

Source templates often contain sample code, embedded JSON-LD, or CSS rules that mention custom tag names in string literals or comments (such as `'<my-tag>'` inside a tutorial snippet). Unchecked, these strings would produce false-positive unknown tag errors.

Before custom tags are extracted, `stripElementContents` removes the inner content of elements that legitimately contain raw text:

- Standard protected elements: `<script>`, `<style>`, `<textarea>`
- User-configured preserve tags: `scoping.preserve` (which defaults to `["code"]`)

```ts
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
```

`maskElementContents` (`shielding.ts`) replaces each protected element's content with the same number of spaces, so offsets are unchanged.

### Build Script Presence Heuristic

`<script data-bascik-build>` blocks execute arbitrary JavaScript at build time and can output component markup dynamically. Running build scripts during `bascik --check` would be slow and could cause unwanted side effects.

Rather than disabling the unused component check project-wide, `check.ts` reads the source text of build, server and stream scripts, their `src=` modules, and the local modules they import. A component counts as used when its start tag is written there, or when its name appears as a whole string literal (e.g. `"my-card"`, `'my-card'`, or `` `my-card` ``). A tag name built in code cannot be followed; where a script builds one, the unused warning carries a note naming that line. Unreferenced components continue to be reported as unused warnings.

### The Findings Model & Extension Points

`checkProject` returns a structured data model rather than writing directly to terminal streams:

```ts
export type FindingSeverity = "error" | "warning";

export interface FindingLocation {
  filePath: string;
  line?: number;
  column?: number;
}

export interface CheckFinding {
  category: string; // the rule id
  severity: FindingSeverity;
  message: string;
  locations: FindingLocation[];
  suggestion?: string;
  note?: string; // a caveat shown under the finding
  source?: "language-server"; // set on per-file findings
}

export interface CheckFindings {
  errors: number;
  warnings: number;
  pagesChecked: number;
  componentsChecked: number;
  items: CheckFinding[];
  distHtmlChecked: number | null;
  distHtmlSpecHintNeeded: boolean;
  perFileChecked: number | null; // null when the language server did not run
  perFileHint?: string; // why it did not run
  fixedFiles: string[];
  perFileFormat?: (
    diagnostic: LanguageServerDiagnostic,
    color?: boolean,
  ) => string;
}
```

This model decouples diagnostic analysis from presentation:

- **`formatFindingsHuman(findings)`**: Groups project findings by category with descriptions and near-miss suggestions, then lists per-file findings by file, the way an editor shows them.
- **`formatFindingsJson(findings)`**: Serializes the findings model to a stable JSON schema for CI automation.

#### Adding a New Check

First decide where it belongs, using the test above: one file, or the whole project.

**A project check** (needs the config, the page list, or the route table):

1. Perform the analysis during the scanning pass in `checkProject`.
2. Push a new `CheckFinding` object to `items` with a category identifier, severity (`"error"` or `"warning"`), message, and location array.
3. Add a category entry to `CATEGORY_META` in `check.ts` with a human-readable title and explanation for the terminal formatter.

**A per-file check** (needs only the text of one file): add it to the language server's analyzer with a stable rule id in `code`. It then appears in the editor and in `bascik --check` with no change to `check.ts`, and `bascik-ignore <id>` and `disabledRules` work for it. Give an informational hint `DiagnosticSeverity.Information`, so it stays out of `--check`.

### Diagnostics Output Summary

`bascik --check` reports the project rules below itself. Per-file rules come from the language server and are listed after the table.

`bascik --check` produces categorized diagnostic reporting:

| Diagnostic Type              | Category                       | Severity | Exit Code | Description                                                                                                                                                                        |
| ---------------------------- | ------------------------------ | -------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown Component Tag        | `unmatched-tag`                | Warning  | 0         | A hyphenated tag was used in HTML, but no matching file exists in `src/components/`. Ships unchanged. Also [near misses](/cli#misspelled-component-names).                         |
| Unused Component File        | `unused-component`             | Warning  | 0         | A component file exists in `src/components/`, but is never referenced in any page, component, or build script literal.                                                             |
| Config Validation            | `config-validation`            | Error    | 1         | Configuration validation results projected into findings; each one also stops `bascik` and `bascik --build` at startup.                                                            |
| Missing Site URL             | `missing-site-url`             | Warning  | 0         | `generate.sitemap` and/or `generate.robots` is enabled but no site URL is available. `bascik --build` fails on it.                                                                 |
| Pages Directory Issue        | `pages-directory`              | Error    | 1         | Configured pages directory cannot be read or contains no page HTML files.                                                                                                          |
| Duplicate Component Name     | `duplicate-component-name`     | Error    | 1         | Multiple component files define the same custom tag name.                                                                                                                          |
| Generated Class Collision    | `generated-id-class-collision` | Error    | 1         | Two components' `#id` rules generate the same `b_id_<component>_<id>` class (an underscore in a component name or an id), with both rules' files and lines. Builds stop on it too. |
| Component Scan Failure       | `component-list`               | Error    | 1         | Component discovery failed (other than a duplicate tag name), so the check cannot rely on the component list.                                                                      |
| Circular Component Reference | `circular-component-reference` | Error    | 1         | Direct or indirect component graph cycle detected (full cycle path included).                                                                                                      |
| Duplicate Route Resolution   | `duplicate-route-resolution`   | Error    | 1         | Multiple pages resolve to the same route path.                                                                                                                                     |
| API Route Collision          | `route-collision`              | Error    | 1         | Multiple API route files resolve to the same endpoint URL path, or two catch-all routes match the same requests.                                                                   |
| API Invalid Catch-All        | `invalid-catch-all`            | Error    | 1         | A `[...name]` segment is unnamed, partial, repeated, or not the final segment.                                                                                                     |
| dist/ HTML Spec Violation    | `dist-html-spec`               | Error    | 1         | A compiled `dist/` page does not parse cleanly (needs the optional parse5).                                                                                                        |
| Request-time Unsupported     | `request-render-unsupported`   | Warning  | 0         | Components a server or stream script cannot return, read from the last build's component manifest, each with its reason.                                                           |
| Request-time CSP Unstable    | `request-render-csp-unstable`  | Warning  | 0         | With `generate.cspHashes` on, components whose stylesheet or client scripts embed the instance id, so a script that returns them cannot satisfy a hash-only CSP.                   |

The per-file rules that `bascik --check` reports through the language server, with the same severities:

| Diagnostic Type                | Rule id                          | Severity      | Exit Code | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------ | -------------------------------- | ------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown Bascik Directive       | `unknown-bascik-attribute`       | Warning       | 0         | A `data-bascik-*` attribute is unrecognized and likely a typo.                                                                                                                                                                                                                                                                                                                                                                                                          |
| Script Mode Conflict           | `script-mode-conflict`           | Error         | 1         | A script tag combines two script directives.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Unknown Directive Value        | `unknown-directive-value`        | Warning       | 0         | `data-bascik-build` and `data-bascik-build-once` do not take values.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Missing Prop Prefix            | `missing-prop-prefix`            | Warning       | 0         | A component usage passes a declared prop as a plain attribute (`title="x"`) instead of `data-bascik-prop-title`. `--fix` rewrites it.                                                                                                                                                                                                                                                                                                                                   |
| API Route Missing Handler      | `missing-method-handler`         | Error         | 1         | An API route file exports no recognized HTTP method handler (`GET`, `POST`, etc.) and no default export (the handler for every other method), declared (`export const GET`) or in an export clause (`export { handler as GET }`, with or without `from`). `export * from` may export one, so it never triggers this.                                                                                                                                                    |
| API Route Invalid Case         | `invalid-method-case`            | Warning       | 0         | Method export name is not uppercase (e.g. `get` instead of `GET`).                                                                                                                                                                                                                                                                                                                                                                                                      |
| API Middleware                 | `middleware-unsupported`         | Error         | 1         | A `_middleware.ts` file exists. Middleware chains are not supported by design.                                                                                                                                                                                                                                                                                                                                                                                          |
| Server Script Returns Response | `server-script-returns-response` | Warning       | 0         | A `data-bascik-server` or `data-bascik-stream` script's default export returns `new Response(...)` or `Response.json(...)` (`.redirect`, `.error`). Its return value is spliced into the page as markup, so the page refuses it at request time; a Response belongs in an API route.                                                                                                                                                                                    |
| Throw Non-Error                | `throw-non-error`                | Warning       | 0         | A `throw`, `Promise.reject()` or Promise executor `reject()` in a directive script, an API route or a module they run in Node, whose value can never be an `Error` (a literal, a template, an object or array literal, `undefined`, an operator expression), or a rejection with no value. Such a value has no stack, so the runtime report can name only where the script starts. The editor's quick fix wraps a string in `new Error(...)`; `--fix` never applies it. |
| Component Order Convention     | `component-structure-order`      | Warning       | 0         | Advises `<style>` above markup and `<script>` below markup in component templates. Does not apply when there is no literal markup.                                                                                                                                                                                                                                                                                                                                      |
| Component Name Underscore      | `component-name-underscore`      | Warning       | 0         | A component's tag name (its file name up to the first dot) holds an underscore. Legal, but two components' `#id` rules can then generate the same class, which stops the build (`generated-id-class-collision`). Use hyphens.                                                                                                                                                                                                                                           |
| Scoping Compatibility          | `css-*`, `js-*`                  | Error/Warning | 1/0       | CSS or JavaScript that cannot be reliably scoped. Applies to component files only.                                                                                                                                                                                                                                                                                                                                                                                      |

`missing-required-prop` is intentionally omitted from the diagnostics model. The low-cost project-wide signal is noisy for real sites (conditional render paths and dynamic content supply), and `--check` favors actionable findings over speculative warnings.

### Worked Extension Examples

- **Unknown directive checks** (per file, language server): scan open tags for `data-bascik-*`, compare against the known attribute set, and emit `unknown-bascik-attribute` warnings positioned on the attribute name.
- **Cycle checks**: build a component dependency graph from custom-tag occurrences, then DFS for back-edges and report each full cycle path.
- **Config reuse checks**: call `validateUserConfig(...)` and emit each returned error as an error-severity `config-validation` finding instead of writing directly to stderr.

## Aggregated Build Errors

Production transpilation settles every page job before deciding whether the build succeeded. Each failure is normalized into three fields: the source page path, the processing stage, and the original error message. The CLI prints one grouped report and exits with code 1:

```terminal
Build failed with 2 page errors:
  src/pages/about.html
    validate markup: Page does not contain a non-empty <body> element
  src/pages/blog/post.html
    write output: EACCES: permission denied
```

Build, routes, and server script errors print their own located report when they happen, so the CLI (`unprintedBuildFailureMessage` in `page-diagnostics.ts`) leaves them out of the grouped report and says how many were printed: `Build failed with 3 page errors (1 printed above):` followed by the other pages. When every page error printed itself, no report follows. A script error never hides another page's failure, and none is printed twice.

When several failures end one build (a `parallel` exec script and a routes script), `runTranspile` joins them in an `AggregateError`, and each is judged on its own. An exec failure, which under `pipeline.onExecError: 'error'` does not print itself, is printed even though the routes error beside it did.

Stages include `validate markup`, `component expansion`, `create output directory`, `write output`, `transpile page`, and `worker transpile`.

- **Configured source directories** that are missing or unreadable fail before page processing begins.
- **The default components root** is the one exception: a missing `src/components/` means the project has no components, and an unmatched tag is still reported. Any other missing components root fails with a message that names the path.
- **A subdirectory that disappears** during recursive traversal is treated as a file-watch race: Bascik skips it and continues scanning the remaining tree.
- **A subdirectory that exists but cannot be read** (`EACCES`, `EPERM`) fails `bascik --build` and `bascik --check` with `[bascik] error: could not read folder "<path>"`, since its pages or components would be left out. The dev server prints the same as a warning once per folder, without a stack, and keeps serving the rest until the folder is readable again.
- **A component file**, its companion stylesheet or script, or a stylesheet it `@import`s, that is listed but cannot be read is handled the same way (`could not read component file "<path>"`): its tags are not reported as unresolved, since the file is there.

In dev mode the same page records are logged, but they do not reject the batch. This allows boot to complete and healthy pages to remain available while a failed page waits for the next save. Unmatched custom component tags emit a warning (and `bascik --check --strict` exits with code 1 on them).

## Source Map & Stack Trace Remapping (`stack-trace.ts`)

Each directive script runs as a module of its own. Build and routes scripts are written to a temporary `.mjs` file and run in a fresh Node.js child process. Server and stream scripts run in-process: an inline one is imported from a `data:` URL, and a `src=` one from its own file. Either way, V8 numbers the module's lines from 1. Bascik makes those numbers the file's own in four steps:

1. **Record the position when the file is read** (`directive-source.ts`). `stampDirectiveSources` adds `data-bascik-source-file`, `data-bascik-source-line`, `data-bascik-source-column` (where the body starts), and `data-bascik-source-tag` (where the opening tag starts) to every directive script in a page or component as soon as it is read from disk.

   It matches whole elements, so tag-like text inside a browser script, a `<style>`, a `<textarea>`, or a comment is never stamped. Later steps move scripts: a component's `<style>` blocks are extracted, a dynamic route's routes script is removed, components are expanded into the page, and the HTML may be minified.

   The attributes add no newlines, and they never reach the output: build and routes scripts are replaced, and server scripts are extracted to the sidecar (which keeps `sourceLine` and `sourceColumn`).

2. **Line the module up with that position.** For build and routes scripts, `padToSourcePosition` puts the untrimmed body at its recorded line and column, and the module ends in `//# sourceURL=<file>`, so V8 reports the file's lines and columns directly.

   Inline server and stream scripts are not padded: their module text is their identity in the in-process script registry, and the same script used on several pages at different positions must stay one module with shared state. Their errors are mapped instead: `trimmedStartPosition` finds where the trimmed module's first character is in the file, and `cleanStackTrace` adds that line offset, plus a column offset on the module's first line.

   A `src=` script is its own file and needs neither.

3. **Undo the specifier rewrite** (`remapRewrittenColumns`). Bascik rewrites import specifiers to file URLs, which are longer than `./helper.ts`. The rewrite never adds a newline, so lines are unchanged, but columns after an import on the same line move. `rewriteModuleSpecifiersWithEdits` records each edit (build and routes scripts are padded first, so the edits are already in file coordinates), and the columns in that module's frames are moved back before the report is cleaned.
4. **Clean the report** (`stack-trace.ts`). `cleanStackTrace` renames the temp module path (which appears in syntax-error headers, and in the origin of an `eval` or `new Function` frame, which names the module's own URL rather than its `sourceURL`) to the source file.

   It matches the path with either separator and as a file URL (a Windows path as V8 writes it there, on any host), both as given and by its real path: Node's loader resolves symlinks, so a temp module under a symlinked `node_modules` is named by where it really is. `remapRewrittenColumns` matches the same names.

   It then removes Node.js internal frames, Node's version trailer, Bascik's own frames (the files directly in `lib/`), and builtin frames left after the user's last frame. Set `BASCIK_KEEP_INTERNAL_FRAMES=1` to keep Bascik's frames when a failure starts inside Bascik itself, such as in a module hook.

A thrown value that is not an `Error` (`throw "not found"`, `Promise.reject()`) has no stack to remap.

- `describeNonErrorThrow` (`thrown-value.ts`) says what was thrown and points at the language server's `throw-non-error` rule, which marks a literal value thrown or rejected in the source. It also says the rule cannot mark a value thrown through a variable or by a dependency.
- `toThrownError` wraps the value in an `Error` with that message and a stack of the message alone.

Each host then names the script: a server or stream script's report adds `in the script that starts at <file>:<line>:<column>`, a build or routes script's header names its tag, and an API route's report names the route file. The build and routes script runner embeds `describeNonErrorThrow` by its source text, so the function stays self-contained.

A caught `SyntaxError` from `import()` carries no location, so the build-script runner re-throws it at the module's top level, where Node prints the file, the line, and a caret. The runner removes its own `runner.mjs` frames and returns one message carrying the whole report, which the caller prints once.

- **Spawn failure:** when Node stops the child itself, the message keeps Node's reason first, followed by what the script logged.
- **Output over `maxBuffer`** (10 MB per stream) is not echoed at all: the message names the stream that overflowed, followed by the script's stderr only when stdout was the one over the limit.
- Echoed output that does not end with a newline gets one (`echoScriptOutput`), so the located error header starts its own line.

Server scripts run in-process, where an in-process `import()` reports a syntax error with only Node's loader frames, so `runServerScriptJob` adds the file and the line the script starts on.

The script registry returns failures without logging them, `runServerScriptJob` reports them according to `onServerScriptError`, and a `ServerScriptError` is printed by its message alone, so Bascik's request-handling stack never follows it.

### Terminal Link Integration

The header and the stack name the file the same way, as a path from the project root:

```text
[bascik] build script error in "src/components/team-card/team-card.html" at (line 7, column 1):
Error: Could not load the team list
    at Module.default (src/components/team-card/team-card.html:9:11)
```

Developers can click or Cmd+Click the path in VS Code or supported terminals to jump straight to the exact line in their source HTML file.
