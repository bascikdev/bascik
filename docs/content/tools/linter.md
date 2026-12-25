# Linter

Bascik provides official linter and editor tooling to catch invalid markup, unclosed components, undeclared props, misplaced script directives, and CSS/JS scoping errors as you type or in CI.

Editor support and CLI diagnostics are powered by `@bascik/language-server`.

## Linter, or `bascik --check`?

Both, and they do different jobs. Each rule lives in exactly one of them.

|         | Linter (`@bascik/language-server`)                                                                                   | [`bascik --check`](/cli#static-analysis-with-bascik-check)                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Answers | Questions about **one file**: is this attribute a typo, can this CSS be scoped, does this API route export a handler | Questions about the **whole project**: duplicate routes, unused components, config errors, unmatched tags |
| Runs    | In your editor as you type, and from the command line                                                                | From the command line and CI                                                                              |
| Needs   | Nothing but the file (and the project's config, to find components)                                                  | The whole project                                                                                         |

`bascik --check` also runs the linter.

When `@bascik/language-server` is installed, `bascik --check` hands it your pages, stylesheets, components, and API routes and lists what it finds, so one command covers both halves and an editor squiggle always matches what CI reports.

The full list of which rule lives where is in [Diagnostics](/internals/diagnostics#where-each-rule-lives).

Use the linter on its own, without `bascik`, when you want per-file checks and nothing else:

- a shared component library with no site of its own;
- a pre-commit hook that must stay fast;
- an editor other than VS Code.

## Features at a Glance

- **Component Autocompletion**: Auto-completes custom tags (`<my-counter />`, `<site-nav>`), automatically inserting self-closing tags for void components or slot blocks for components with slots.
- **Prop & Slot Completion**: Suggests declared and inferred props (`data-bascik-prop-*`) with descriptions and validates named slots (`data-bascik-slot`).
- **Script Directive Completion**: Contextually completes `data-bascik-build`, `data-bascik-build-once`, `data-bascik-routes`, `data-bascik-server`, and `data-bascik-stream` on `<script>` tags, enforcing mutual exclusion so you cannot accidentally combine conflicting script runtimes. Putting `data-bascik-build` and `data-bascik-build-once` on one tag is an error too: choose one build-script mode.
- **Hover Documentation**: Hovering over any custom component renders its `<!-- @bascik -->` docblock, author description, declared props, and available slot names.
- **Jump to Definition**: Jump directly from a custom tag to its HTML source file, or from a script import specifier (`@/...`, `./...`) to the target file.
- **Find All References**: List every page and component that uses a component, from one of its tags or from the component's own file. See [Find All References](#find-all-references).
- **Linter Diagnostics**: Instant feedback for unclosed components, paired closing tags on zero-slot components, and unscoped runtime DOM or CSS manipulations.

---

## CLI Linter

Every project scaffolded with `npm create bascik` includes a `lint` script in `package.json`. It runs [`bascik --check`](/cli#static-analysis-with-bascik-check), which hands your files to the linter and adds the project-wide checks:

```sh
npm run lint
```

Each finding gives the file, line and column, a rule name, and a suggested fix.

- The API route rules `invalid-method-case`, `api-handler-return-type` and `missing-method-handler` are reported at the export they are about (the first export, or the first line of code when nothing is exported), not at `1:1`.
- A scoping or naming finding is reported once, with the rule's severity: `bascik --check` silences the build's console warnings for the same rules, so nothing is printed twice.
- A component whose file name has no hyphen, has an underscore, or has capitals is counted as used when a page or component writes its tag (matched ignoring case), so it is never listed under unused components.

This is a real run against a project with four problems planted in it:

![A terminal running npm run lint. It reports two warnings, an undeclared prop on site-header and an unclosed feature-card tag, and two errors, a data-bascik-build attribute on a div and a script with two conflicting directives. It ends with 2 errors, 2 warnings](/assets/demos/lint@2x.webp)

To run only the linter, without the project-wide checks, call the language server directly on any directory or file with `npx`:

```sh
npx @bascik/language-server --check
```

Run `npx bascik-language-server --help` for usage.

Started with no `--check` and no transport flag (`--stdio`, `--node-ipc` or `--socket=<port>`), the server prints a one-line hint and exits 1 instead of starting.

Check a specific path or page:

```sh
npx @bascik/language-server --check src/pages
```

Name several paths to check them in one run. The project is found from the first one, and an option the checker does not know, such as a misspelled `--fixx`, stops it with a usage error instead of being ignored:

```sh
npx @bascik/language-server --check src/components src/pages
```

The checker reads `bascik.config.ts` to know which folders hold components.

A component folder outside the project, such as a monorepo's shared components, is not under the directory you check, so check it separately.

Run from the site, the checker uses the site's config for any folder listed in its `directory.components`; `--project` names the project explicitly from anywhere:

```sh
cd sites/marketing
npx @bascik/language-server --check ../../shared/components
npx @bascik/language-server --check ../../shared/components --project .
```

### TypeScript Errors with `--typescript`

Pass `--typescript` to also report TypeScript errors in `<script type="text/typescript">` blocks, checked the same way as in the [VS Code extension](/tools/vscode-extension#typescript-errors-in-script-tags):

```sh
npx @bascik/language-server --check --typescript
```

Each error is reported at its line and column with TypeScript's number as the rule, such as `(TS2322)`, and fails the run like any other error.

The check uses the project's own `typescript` package, or, when the project cannot resolve one, a `typescript` the `@bascik/language-server` package can resolve from where it is installed (a pnpm strict layout or a global install, for example).

It must be TypeScript 5 or 6 (`npm install --save-dev typescript@6`); TypeScript 7 publishes no language service and TypeScript 4 cannot resolve `.ts` imports as Bascik does, so both are skipped.

Without a usable TypeScript the run prints one `note:` line saying why and checks everything else.

> **Why opt-in.** TypeScript errors are opt-in so that adding the language server to an existing project's CI never fails it on errors its build ignores.

### Auto-fixing with `--fix`

Add `--fix` to apply the fixes that have exactly one correct answer, write them to disk, and report what remains:

```sh
npx @bascik/language-server --check --fix
```

Two rules are fixable:

- `missing-prop-prefix`: `<my-card title="Hello">` becomes `<my-card data-bascik-prop-title="Hello">` when `title` is a declared prop of `my-card`.
- `prefer-self-closing-component`: `<zero-slot-comp></zero-slot-comp>` becomes `<zero-slot-comp />` when the component has no slots.

In VS Code, the same two fixes appear as Quick Fixes (`Cmd+.` or `Ctrl+.`) on the warning.

`bascik --check --fix` applies exactly the same fixes, by calling this tool, so either command works in a pre-commit hook.

The editor also offers **Wrap template in html\`...\`** for [`server-script-unescaped-markup`](#server-script-unescaped-markup) and **Wrap in new Error(...)** for [`throw-non-error`](#throw-non-error), which `--fix` never applies (see below).

### `css-unbalanced-braces`

A component's `<style>` block or companion stylesheet with a `{` that is never closed, or a `}` that closes nothing, is an error at that brace.

Every component's CSS goes into one stylesheet for the page, so a missing `}` would nest every rule after it, including other components' rules, and a stray `}` would make the browser drop the rule after it.

The build stops on the same brace and names the same file and line, and the dev server shows it in the error overlay.

The same brace in a page's `<style>` block or in a global stylesheet, such as `src/pages/css/styles.css`, is a warning: the build does not stop there, but the browser reads the rest of that stylesheet wrongly.

Braces inside strings, comments, and `url(...)` do not count.

### `css-preserved-target`

A selector in a component's `<style>` block or companion stylesheet that only matches preserved elements is a warning at that selector, and so is a class query in the component's browser script (`querySelector`, `querySelectorAll`, `closest`, `matches`, `getElementsByClassName`) that only they answer (`js-preserved-target`).

A `scoping.preserve` tag (`code` by default), a `data-bascik-preserve` element, and everything inside them keep their literal `class` and `id`, while Bascik still renames the component's `.class`, `#id`, and element selectors, so the rule never applies and the query finds nothing:

```text
src/components/code-note/code-note.html:6:3 - warning: (css-preserved-target) ".inline" never matches: only preserved elements carry this class, and preserved elements keep their literal class and id while Bascik rewrites this selector to a scoped name. Move the rule to a global stylesheet, or take the element out of scoping.preserve or its data-bascik-preserve directive.
```

A class or element that a scoped element in the same component also carries is not flagged, since the rule still reaches that element.

The build and the dev server print the same warning with the same file and line.

### `server-script-unescaped-markup`

In any directive script (`data-bascik-server`, `data-bascik-stream`, `data-bascik-build`, `data-bascik-build-once` or `data-bascik-routes`), and in the `.ts` and `.js` modules those scripts run in Node, a template literal that looks like markup (it holds a tag) and interpolates a value without [`html`](/html-helpers) is a warning on that hole:

```text
src/pages/search.html:14:31 - warning: (server-script-unescaped-markup) This markup template (line 14) interpolates ${q} (hole 1) without html. Wrap the template in html`...` from @bascik/bascik/html, which escapes each value for where it lands.
```

#### Which Modules Are Checked

A module runs in Node when it is a directive script's `src=` file, an API route, or a module one of those imports with a `./`, `../` or `@/` specifier (and so on, transitively).

That covers a build script's helpers in `src/lib/`, also under a component root or a `scripts.importRoot` outside the project, such as a monorepo's shared folder.

A component's plain `<script src>` file runs in the browser, so it and the modules only it imports keep the [scoping rules](/compatibility#javascript-scoping) instead; a module that both import gets both.

A script that `exec` runs, and a module nothing above imports, is not checked.

`bascik --check` checks these modules with the pages that import them and reports each finding with its file and line:

```text
src/lib/posts.ts:6:7 - warning: (server-script-unescaped-markup) This markup template (line 5) interpolates ${post.title} (hole 1) without html. It reads post, a parameter of postCard(), which other modules can call: the value may be markup from a caller, which html would escape, so the page would show its tags as text. Build the callers' markup with html`...` (raw() for fixed markup) and pass html values, since html inserts an html value as it is, then wrap this template in html`...` from @bascik/bascik/html.
```

#### Templates That Are Not Markup

Every markup template in such a module counts, not only one that is returned. These are skipped:

- **Messages:** the arguments of `console.*()`, `new Error()`, `throw` and `super()` in a class that extends an Error, and the value of a `message`, `error`, `reason` or `warning` property.
- **Search patterns**, which match rendered HTML rather than write it: the argument of `.includes()`, `.indexOf()`, `.lastIndexOf()`, `.startsWith()`, `.endsWith()`, `.split()`, `.search()`, `.match()` or `.matchAll()`, the first argument of `.replace()` or `.replaceAll()` (the replacement is output and still counts), and the source of `RegExp()`.
- **A template that starts like a lint or compiler message** (`` `${file}:${line}: <img src="${src}"> needs alt text` ``) is a message too.
- **In build-time code, a template passed straight to a reporting function**, one whose name has a reporting word in it, split at camelCase: `finding()`, `addWarning()`, `ctx.report()`, `logger.warn()` (report, warn, warning, error, finding, issue, problem, diagnostic, message, notice, info, log, lint, fail and their plurals),

  The exception: a template that starts with a tag and holds an end tag is markup, so ``writeReport("report.html", `<html>...</html>`)`` saves a page. `out.push()` and `dialog()` are no reporting functions.

  Request-time code still reports markup passed to a reporting function, since it may write the page.

Build-time code also holds CLI text (`<path> --out <output>`), messages that name elements (`<img> needs alt text`, `Found <p> inside <button>`), Markdown code spans and fenced blocks, SQL (`a<b`) and generated TypeScript (`Array<Path>`), so there a template counts as markup only when it holds:

- an end tag (`</li>`);
- a start tag with an attribute (`<book-card title="...">`, `<details open>`);
- or a bare `<li>`, `<p>`, `<div>`, `<td>` or similar tag that is no placeholder word and starts the template, follows a hole or follows another tag.

Tag names start lower case, and a tag right after a backtick is in a code span, whether its name is fixed or a hole (`` \`<${tag} class="${attr}">\` ``).

A Markdown fenced block, from a line that starts with three backticks (written `` \`\`\` `` in a template) or `~~~` through the line that closes it, is text the Markdown renderer escapes, so its holes are not reported.

A fence that never closes opens no block, so the markup after it still counts. A template that holds a fenced block gets no quick fix, since `html` would escape the fence's code too.

A tag whose name is a hole counts in all code when an attribute follows it (`<${tag} class="...">`) or the template also closes it (`<${tag}>...</${tag}>`); a lone `<${tag}> needs a src attribute` is a message.

A template that starts with `<?xml`, or whose first tag is `urlset`, `url`, `sitemapindex`, `sitemap`, `loc`, `rss`, `feed`, `channel`, `item` or `entry`, is XML, and so is a template nested in an XML template's holes: its holes are told to use `esc()`, whose entities XML reads too, or an XML escaper with a comment, and get no quick fix, since `html` builds HTML.

A hole that holds XML built already, a `.join(...)` (``${items.map((i) => `<item>...</item>`).join("\n")}``), a nested template or a name bound to one, is not reported: its own templates are checked, and escaping it again would show its tags as text.

#### Values That Need No `html`

A value is fine without `html` when it is:

- a string, number, boolean or `null` literal;
- a number: `x.length`, `price.toFixed(2)`, a whole `Number(q)`, `parseInt(q, 10)` or `Math.round(q)` call, or arithmetic with `-`, `*`, `/`, `%` or a unary sign (`a * 2 - b`, `-x`);
- a `+` whose operands are all fine (`count + 1`, `items.length + 1`, `"Hi " + esc(q)`), or a loop counter plus a number (`i + 1`) when the name is not bound to a value that is not fine;
- an `ALL_CAPS` constant;
- a nested `html` value, such as ``items.map((i) => html`...`)``;
- a call to `html`, `raw`, `esc`, `safeUrl`, or `json` as imported from `@bascik/bascik/html` (aliases and namespace imports count), or to a function listed in `diagnostics.escapeFunctions`;
- a conditional (`?:`, `||`, `??`, `&&`) whose rendered operands are fine, or a name bound to one of these.

These are reported, because `+` joins strings and a joined string can carry a visitor's markup:

- `${first + last}` and `${name + ": $" + price.toFixed(2)}`: `toFixed()` makes only its own operand a number;
- `${q + 1}` when `q` holds request data, and `${Number(x) || name}`, where `name` can render;
- a `let` or `var` name reassigned after its declaration: every later `name = ...`, `name += ...`, `name ||= ...` or `name ??= ...` counts, and so does a destructuring assignment (`[name] = [v]`, `({ name } = o)`), so `let label = "everyone"; if (q) label = q;` is reported where `${label}` lands. A `const` is checked by its one value.

#### Tagged Templates

Templates tagged with `String.raw`, `dedent`, `outdent`, `stripIndent`, `stripIndents`, `oneLine`, `oneLineTrim` or `codeBlock` join their values as they are, so they are checked like templates without a tag (with no quick fix, since the fix would replace a tag).

Other tagged templates (`` sql`...` ``, `` css`...` ``, a project's own tag) are skipped, because a tag may escape its values.

Templates that hold no tag (URLs, SQL, JSON, plain text), and the arguments of `console.*()`, `new Error()` and `throw`, are skipped, and so are the sink rules on them: `WHERE id = ${id}` in a SQL template is not an unquoted attribute.

A hole where `html` would throw (an `onclick` value, a `<script>` body, a `style`, an unquoted attribute) keeps its own sink warning instead.

#### The Wrap Template Quick Fix

The quick fix **Wrap template in html\`...\`** puts `html` before the backtick and adds `import { html } from "@bascik/bascik/html";` after the script's last import, or merges `html` into an existing import from that module.

When the name `html` already means something else in the script's code (a variable, a parameter such as `(title, html) => ...`, a function, another import), it imports `html as safeHtml` instead, merged into an existing import from the module when there is one, and tags with `safeHtml`.

Words in strings, comments and markup (`<html>`) and members such as `page.html` do not count. When `safeHtml` is taken too, the fix is not offered, so it never writes code that means something else.

#### When the Fix Is Not Offered

The fix is also not offered when a hole of the template sits where `html` would throw, because the fixed page would fail on every request:

- a tag name (`<h${level}>`), or where an attribute name goes (`<p ${attrs}>`);
- an unquoted value;
- inside an HTML comment or a `<!...>` declaration;
- inside a `<script>` or `<style>`;
- in an `on*`, `style` or `srcdoc` value;
- in a `<meta>` `http-equiv` or `content` value;
- or in an attribute of an SVG `<animate>`, `<set>`, `<animateMotion>`, `<animateTransform>` or `<animateColor>`.

The same goes for a URL attribute (`href`, `src`, `action`, `srcset`, `ping` and the like) that breaks `html`'s scheme rule:

- a value whose first hole starts the URL and is followed by another hole, or by text with a `:` or `&` before the first `/`, `?` or `#` (`href="${base}${path}"`, `href="${protocol}://${host}/"`, `href="${host}:${port}/"`);
- and a value whose text before the first hole could run into a scheme (`href="java${x}"`) or is a script scheme (`javascript:`, or `data:` outside an image).

Those holes get `esc()` advice; with one hole for the whole URL (`href="${url}"`), or a `/` first (`href="${base}/about/"`), the fix is offered.

A template that ends inside a tag, comment or quoted value gets no fix either.

Nor is it offered unless every hole is plain data: when a hole may hold markup built as a string, or a value escaped already, wrapping would escape it, and the page would show its tags or `&amp;lt;` as text. The warning stays and says which hole withholds the fix:

- **A hand-written escaper.** A hole such as `${escape(q)}` or `${escapeHtml(q)}`, a call to a function named like an escaper that is not trusted, gets a longer message: `escape() looks like a hand-written escaper, and html escapes too, so wrapping this template in html would show &amp;lt; on the page.` Wrap the template in `html` yourself and pass the value as it is (`${q}`), or list the function in `diagnostics.escapeFunctions` if it is a trusted escaper.
- **A joined string.** A hole that is a `.join(...)` call, or a name bound to one, holds markup already; wrapping the outer template would escape it. The message says so: wrap the inner templates in `html`, drop `.join("")`, and pass the array.
- **A project helper.** A hole that calls a function imported from a `./`, `../` or `@/` module (`${productCard(p)}`, `${items.map(productCard)}`), or a name bound to its result, may hold the markup string the helper returns, which `html` would escape.

  Build the helper's markup with `html` first; `html` inserts an `html` value as it is.

  A hole that reads a name imported from such a module without calling it (`${ICON_OK}`, `${icons.ok}`, `${footer}`) withholds the fix too, since it may be a markup string; an `ALL_CAPS` constant is fine on its own and is not reported, but it still withholds the fix from the template around it. Names imported from packages withhold it as well (see the allowlist below); `import type` names bind no value.

- **A local helper.** The same goes for a function defined in the same script or module (a TypeScript annotation such as `const bold: (t: string) => string = ...` is skipped) whose code builds markup as a string:
  - an untagged markup template (`` const item = (t) => `<li>${esc(t)}</li>` ``);
  - a quoted string with a tag (`"<b>" + t + "</b>"`, `s === "ok" ? '<svg class="ok"></svg>' : "<span>-</span>"`);
  - a call to a project helper, or a name or function that does (`function getIcon() { return ICON; }` with `const ICON = '<svg>...</svg>'`).

  A local function that builds its markup with `html` does not withhold it on these grounds; whether any local function keeps the fix is up to the allowlist below.

- **A name that holds markup.** A hole that reads a name whose value is built from markup strings in the same file withholds the fix:
  - an accumulator (`` let out = ""; for (...) out += `<li>${t}</li>` ``);
  - an array of templates interpolated without `.join` (``const parts = items.map((i) => `<li>${i}</li>`)``, which `html` would escape item by item);
  - an array filled with `.push()`.

  A `const`, `let` or `var` with a type annotation (`const ICONS: Record<string, string> = {...}`, `let out: string = ""`) counts like one without, and so does each name of a destructuring (`const { icon } = ...`), which holds markup when the value it is taken from does.

  A function's parameter holds what the calls in the same file pass it, so in ``function layout(title, body) { return `<main>${body}</main>`; }`` called as `layout("Home", "<p>Welcome</p>")`, `${body}` withholds the fix.

  In a `.ts` or `.js` module, a parameter whose callers the file cannot all see may hold a caller's markup:
  - anything other modules can call (exported functions and default exports, the methods and constructors of exported classes, the methods of exported objects);
  - every callback (`items.map((item) => ...)`, a `.replace()` callback's captures);
  - every method;
  - any function that is returned, stored or passed on rather than only called by name.

  So may `this` fields, `arguments`, and a `for...of` variable over such a value.

  Their holes keep the warning and get no fix whatever the parameter's type, since a JavaScript caller can pass markup to a parameter typed `number`: build the callers' markup with `html` and pass `html` values.

  A parameter of a local function the file only calls by name keeps the fix only when it is typed `number`, `bigint` or `boolean`; any other type withholds it even when every call in the file passes plain data.

  Names are matched across the file, not by scope, so a name that holds markup anywhere withholds the fix wherever it is read: the fix is offered only when Bascik can tell the hole is plain data. A hole that builds markup itself (`${"<b>" + t + "</b>"}`, a nested untagged template) withholds it too.

- **A value the file cannot see into.** These may hold markup, so they withhold the fix:
  - a hole that calls a parameter (`${render()}`, a callback);
  - a hole that calls a function named for markup (`marked()`, `md.render()`, `DOMPurify.sanitize()`, `hljs.highlight()`, `renderToString()`: names with render, markdown, marked, markup, html, sanitize, highlight or svg in them);
  - a hole that reads a file or a response (`fs.readFileSync()`, `readFile()`, `res.text()`), or an environment variable named for markup (`process.env.FOOTER_HTML`: names with markup, html, svg, snippet, partial, fragment, banner, footer, header, template or embed in them);
  - a hole that reads a name bound to such a call.

  Other environment variables (`process.env.SITE_URL`) are taken to hold text. Other package and global functions (`slugify(t)`, `format(d)`) get the plainer message below.

- **A value escaped already.** A hole that calls `esc()` from `@bascik/bascik/html`, or a function listed in `diagnostics.escapeFunctions`, or reads a name bound only to such a call, returns an escaped string, which `html` would escape again. Wrap the template yourself and pass the value as it is.
- **A markup string.** A hole that reads a name set to a string with a tag in the same file (`const icon = '<svg>...</svg>'`, a `shape: '<path d="..." />'` property), even one that is fine on its own, withholds the fix from the whole template. Make that value an `html` value first (`raw()` for fixed markup).

#### What Counts as Plain Data

Past those checks, the fix is allowlist-based: it is offered only when every hole of the template is provably plain data.

A hole is plain data when every value it reads is one of these, directly or through a local `const`, joined with `+` or a template, or passed through `String()`, `Number()`, `parseInt()`, `encodeURIComponent()` or a string method such as `toFixed()`, `toUpperCase()`, `trim()`, `slice()`, `replace()` or `padStart()`:

- a string, number, bigint or boolean literal with no `&` or `<` in its value, an escape counting as the character it writes (so `"&mdash;"`, `"\x3cb>"` and `"\u003c"` are not plain, since `html` would show them as text);
- a `const` object or array of only such literals that the file reads by a literal key or index (`labels.ok`, `sizes[0]`) and never changes, exports or passes on;
- request data in request-time code (the `request` parameter, `context.params`, `context.remoteIp`, and a `URL` or `URLSearchParams` made from them, such as `new URL(request.url)`);
- a `process.env` value;
- a `Date` or `Date.now()` value;
- a `Math` result;
- a parameter typed `number`, `bigint` or `boolean` (or a union of those) of a local function that is not exported and is only ever called by name, never reassigned or cast with `as`, when every call in the file and its default value pass a number (a number literal or `const`, `Math`, `Number()`, `parseInt()`, `Boolean()`, a `const` table's number, a plain value's `.length`, or arithmetic of those);
- a call to such a local function that returns only plain data; and
- an `html` value (`` html`...` ``, `raw()`, `safeUrl()`, `json()`), which `html` inserts as it is.

Every argument of a call in the hole must be plain data too (an options object of literals counts), optional calls (`?.()`) and calls on a date or on request data included, and a date's members other than its methods (`.constructor`) are not followed.

An `html` value turned into text is not plain, since `html` would escape it: `String(x)`, `x.toString()`, `x + ""`, a template of it, or a local function that returns one joined to a string.
Nor is a `URL` or `URLSearchParams` built from a literal or a `const` (`new URLSearchParams("q=%3Cb%3E")`), which decodes `%3C` and `%26` into `<` and `&`.

#### Changed Built-ins

The built-ins count only while the file leaves them alone. A file gets no fix for reads of a built-in when it:

- declares its own `String`, `Math`, `Date`, `process` or the like;
- assigns to one of them or a member (`process.env.X = ...`, `Math.max = ...`);
- hands one to other code (`Object.assign(process.env, ...)`);
- or writes through `globalThis`.

A file that reaches a prototype (`String.prototype.trim = ...`, `__proto__`) gets no fix at all.

The same goes for request data and dates.

- Request data the script changes (`request.headers.set()`, `.append()` or `.delete()`, a write to `context.params` or to a URL's `searchParams`) or hands to other code (the request, its headers, `context.params`, or a URL made from them, passed to a function) is not plain anywhere in the script.
- Neither is a date the script hands to other code (`Object.assign(d, ...)`).

The fix is meant to be safe for code written to build pages; code that rewrites built-ins or globals (patching a prototype, even through a computed key, reaching `process` or the global object through `Reflect.set()` or `Function("return this")()`, or assigning to `process.env` as a `for...of` target) is out of scope.

Rather than follow such code, Bascik offers no fix anywhere in a file that calls `eval()`, `Function()` or `new Function()`, `Object.defineProperty()`, `Object.defineProperties()`, `Reflect.defineProperty()`, `Reflect.set()` or `Object.setPrototypeOf()`, or that assigns through a `prototype` key written any way (`X.prototype.y = ...`, ``X[`prototype`].y = ...``); the warnings stay the same.

#### Values That Withhold the Fix

Anything else keeps the warning and withholds the fix, and the message names the value and says why (`reads state.body, an object whose fields are written elsewhere in the file, so Bascik cannot prove it is plain text`):

- an object field or array slot that code can write;
- a `Map` or `Set` read;
- a class field (static ones too);
- a `this` field;
- a closure's variable;
- a `let` or `var`;
- a catch binding;
- a loop variable (`for await` too);
- `globalThis`;
- a destructuring target;
- an imported value;
- a parameter of any other type;
- and any parameter of an exported function, a callback or a method.

Names are matched across the file, not by scope, so one such declaration of a name withholds the fix wherever the name is read.

If the value is text, wrap the template in `html` yourself; if it is markup, make it an `html` value first.

#### What the Fix Can Change

The fixed template renders the same text with one exception: `html` renders `null`, `undefined` and `false` as nothing, where a plain template writes `null`, `undefined` and `false`.

A hole that can hold one of them (a boolean such as `${open}` or `${stock > 0}`, or an environment variable that may be unset) renders empty after the fix, so write the text yourself (`${open ? "yes" : "no"}`, `${String(stock > 0)}`, `${process.env.REGION ?? ""}`) where the word matters.

> **`--fix`.** `bascik --check --fix` does not apply the quick fix: wrapping changes the template's value from a string to an `html` value, which can break code that calls `.replace()` or `.length` on it.

The editor does not offer the fix where the template's value reaches a `string` type, since the fixed code would fail type checking:

- the return of a function annotated `: string` (or `Promise<string>`, or `string | undefined`);
- a `const`, `let` or class field annotated `: string`;
- an `as string` or `satisfies string`;
- or a local `const` that reaches one of those, followed through parentheses, `? :`, `||`, `??`, `&&` and `await`.

The message names the type: change it to `SafeHtml` (`import { html, type SafeHtml } from "@bascik/bascik/html"`), which also lets a caller nest the value in another `html` template, then wrap the template yourself.

A template joined to a string with `+`, passed to a call or nested in another template stays a string, so it keeps the fix.

A value passed to a parameter typed `string`, or returned from a function with no annotation whose callers treat it as a string, is not followed, so run your type checker after applying the fix.

#### Request-Time and Build-Time Code

A hole where a tag or attribute name goes (`<h${level}>`, `<meta ${attr}="...">`) cannot be wrapped in `html`, which throws there. In build-time code those holes are the site's own and are not reported; in request-time code the message says to choose between fixed names (`level === 1 ? "h1" : "h2"`). The other holes of such a template are told to use `esc()`.

Request-time code gets every sink rule: server and stream scripts, API routes, and every module they import.

Build-time code is build and routes scripts and the modules only they import; its values are the site's own data, so the sink rules are narrower.

An unquoted attribute or a `<script>` body still warns unless the value is fine, since a space or `</script>` in the data breaks the markup whoever wrote it.

An `on*` or `style` value (`style="--fill: ${pct}%"`), a URL attribute and a request value in text are not reported, and get no fix. A module both import is request-time.

`JSON.stringify(data).replace(/</g, "\\u003c")` (or `.replaceAll("<", "\\u003c")`, alone or with more replace calls after it, or a name bound to it) in a `<script type="application/ld+json">` or `type="application/json"` is not reported, in build-time or request-time code: with `<` written as `\u003c` the value can never close the script.

In an `html` template, use `json(value)` there instead, in the hole or through a name bound only to it (`const body = json(data)`, then `${body}`); a `let` that is later set to anything else is still an error.

#### Rules Inside `html` Templates

Inside `html` templates the sink rules become errors (`html` throws there, at build time too), and two more rules catch values that would show as escaped markup:

- `html-escaped-twice` (info) reports `esc()` inside `html`, in the hole or through a name bound only to it, which shows `&amp;lt;` on the page.
- `html-joined-string` (warning) reports a `.join(...)` of `html` values, or a name bound to one, in a text hole: `This hole joins its items into one string, which html escapes, so the page shows &lt;li&gt; as text.` Pass the array without `.join("")`.

#### Escapers and Silencing

To trust a project escaper, list it in `diagnostics.escapeFunctions`. To silence a rule, put `// bascik-ignore server-script-unescaped-markup` on the line above the template's first line; it covers every hole in that template, including holes on later lines of a multi-line template.

`bascik-disable` and `bascik-enable` comments silence a range, and `diagnostics.disabledRules` turns a rule off for the project. See [Security](/scripts/security#the-linter).

![VS Code: a server script returns a template that interpolates a query parameter, the hole is underlined, the hover names server-script-unescaped-markup, and the quick fix wraps the template in html and adds the import](/assets/vscode/unescaped-markup@2x.webp)

### `server-script-returns-response`

A server or stream script's return value is spliced into the page as markup, so a script that returns a `Response` (the API-route habit) is refused when the page is requested: an error in dev and an empty slot with a warning in production (see [Return Values](/scripts/server#return-values)). The linter warns where the default export returns `new Response(...)`, `Response.json(...)`, `Response.redirect(...)` or `Response.error(...)`, including an arrow whose body is one:

```text
src/pages/status.html:6:16 - warning: (server-script-returns-response) This data-bascik-server script returns a Response, which Bascik refuses when the page is requested: the script's return value is spliced into the page as markup. Return a string or an html`...` value from @bascik/bascik/html. A Response belongs in an API route (src/api/).
```

Return the markup (a string or an `html` value), or move the code to an [API route](/api-routes) when the response itself is what you want.

The words in strings and comments, a `return` inside a nested helper or callback, a Response that is built but not returned, `data-bascik-build` scripts and API routes are not reported. A default export wrapped in a call (`export default withAuth(handler)`) is not read.

### `hand-written-html-escaper`

A function in a directive script or a module that runs in Node (see above), that turns `&` and `<` into `&amp;` and `&lt;`, is a warning on its name. `html` and `esc` from [`@bascik/bascik/html`](/html-helpers) already do that job, and `html` also knows where each value lands:

```text
src/lib/escape.ts:1:17 - warning: (hand-written-html-escaper) escapeHtml() is a hand-written HTML escaper: it turns & and < into entities. Build markup with html`...` from @bascik/bascik/html, which escapes each value for where it lands, or call esc() from the same module for a plain string. If it escapes XML on purpose, say so in a comment above it.
```

It finds these patterns:

- a `.replace()` or `.replaceAll()` chain;
- a `.split("<").join("&lt;")` chain;
- a lookup object (`{ "<": "&lt;" }`, reported on the object's name);
- a `new Map([["<", "&lt;"]])` table or a map an IIFE returns;
- a `switch` over characters;
- `[char, entity]` pairs;
- and a character loop that appends entities with `+=`.

They count in a function declaration, a method, an arrow or function bound to a name, an object property, or an unnamed `export default` function (reported as the default export).

Numeric entities (`&#38;`, `&#x3C;`) count like named ones, and so does an entity built from a character (`"&#" + c.charCodeAt(0) + ";"`, `` `&#${c.charCodeAt(0)};` ``, `"&" + { "&": "amp", "<": "lt" }[c] + ";"`).

An escaper must produce both `&amp;` and `&lt;`, so a URL helper that only writes `&amp;` is not one.

These are not reported:

- a decoder, which reads entities instead of writing them (`.replace(/&lt;/g, "<")`, `.replaceAll("&lt;", "<")`, `{ "&lt;": "<" }`);
- a constant or a comparison (`const prev = "&lt;"`, `s === "&amp;"`);
- an object whose keys are words (`{ amp: "&amp;", lt: "&lt;" }`), which lists entities by name rather than mapping characters;
- an escaper with a comment that says it is for XML, inside it or on its own lines right above its declaration: the comment names XML, RSS, Atom, a sitemap or SVG, and names HTML only to say it is not the target (`html does not build XML`, ``html`...` builds HTML, not XML``).

  `Escape for HTML (not XML)` does not count, nor does a comment elsewhere (on another class member, after the escaper, at the end of the line before it).

  `html` builds HTML, so an RSS feed may keep its own escaper, and its calls count as escaped in that file's markup templates. One named for XML (`escapeXml`, `svgEscape`) with no such comment is still reported, with a message that asks for the comment;

- test files (`*.test.ts`, `*.spec.ts`).

The quick fix **Make escapeHtml() call esc() from @bascik/bascik/html** is offered when the escaper has one plain parameter and is one `return` (or an arrow's expression) of that parameter (or `String(value)`, `(value ?? "")`) followed only by `.replace()` or `.replaceAll()` calls that write entities.

The body becomes `return esc(value);` and `esc` is imported (as `escapeValue` when the escaper is itself `esc`).

Callers keep working. An escaper that does more (turns newlines into `<br>`, trims, adds text) does not get it, since `esc` would drop that.

Other escapers get **Import html from @bascik/bascik/html to build markup safely**, which only adds the import.

A template that calls the escaper is reported by `server-script-unescaped-markup` with the longer hand-written escaper message, so the two rules point at both ends: build the template with `html` and pass the value as it is.

### `throw-non-error`

Only an `Error` carries a stack trace.

When a script that runs in Node throws a string, `null`, or an object literal, or rejects with one, Bascik's error report can say what was thrown and where the script starts, but not which line threw it.

The linter warns on the value instead, while you write the code, in every directive script (`data-bascik-server`, `data-bascik-stream`, `data-bascik-build`, `data-bascik-build-once` and `data-bascik-routes`), in API routes, and in the `.ts` and `.js` modules they run in Node (see [`server-script-unescaped-markup`](#server-script-unescaped-markup) for which files count):

```text
src/pages/book.html:11:28 - warning: (throw-non-error) Throw an Error, not a string: throw new Error("Book not found"). Only an Error carries a stack trace, so without one Bascik's error report cannot name this line.
src/lib/books.ts:4:17 - warning: (throw-non-error) Pass Promise.reject() an Error: Promise.reject(new Error("...")). A rejection with no reason has no stack trace, so Bascik's error report cannot name this line.
```

It is the same idea as ESLint's [`no-throw-literal`](https://eslint.org/docs/latest/rules/no-throw-literal) and [`prefer-promise-reject-errors`](https://eslint.org/docs/latest/rules/prefer-promise-reject-errors), read from the code alone, with no type checker. It reports:

- `throw` with a value that can never be an `Error`: a string, number, bigint, boolean, `null` or regular expression literal, a template literal, `undefined`, an object or array literal, a function, `void x`, `typeof x`, `!x`, arithmetic, a comparison, or a concatenation such as `"Book " + id + " not found"`. A cast changes no value, so `"x" as unknown as Error` is still a string;
- `Promise.reject()` with such a value, or with no value at all;
- the reject parameter of a `new Promise((resolve, reject) => ...)` executor called the same way (`reject("timeout")`, `reject()`), when the executor's body never declares that name again.

A value that could be an `Error` is never reported: a name (`throw err`, a rethrow in a `catch`), `new HttpError(404)`, a call (`throw makeError()`), a member (`throw result.error`), `await`, or a conditional or `||` with an `Error` in any branch (`throw ok ? "fine" : new Error("x")`).

The word `throw` in strings, comments, template text and regular expressions, a generator's `.throw("x")`, a property or method named `throw`, and TypeScript members named `throw` are not throws.

Browser scripts are not checked: a browser names the line of an uncaught value itself. Code the rule cannot read for certain, such as a half-typed expression, is not reported.

The quick fix **Wrap in new Error(...)** is offered on a string or template literal: `throw "Book not found"` becomes `throw new Error("Book not found")`, and `Promise.reject("gone")` becomes `Promise.reject(new Error("gone"))`.

`bascik --check --fix` does not apply it, since code that catches the value and compares it to the string would change.

Silence the rule with `// bascik-ignore throw-non-error` on the line above, or `"disabledRules": ["throw-non-error"]` in `bascik.ext.json`.

### `shared-name-group`

`name` ships as written ([Component Best Practices](/component-best-practices#name-form-controls-and-groups)), so a component that holds a whole name group makes one group of all its copies on a page. The linter warns on the `name` attribute in the component file when the component is used more than once on one page and holds:

- two or more radios with one `name` that are not inside a `<form>` of the component's own (and have no `form` attribute): the copies are one radio group, so choosing in one copy clears the others;
- two or more `<details>` with one `name`: the copies are one exclusive accordion;
- a `<map name>`: the page has one map name per copy, and every `usemap` uses the first.

```text
src/components/format-picker/format-picker.html:4:25 - warning: (shared-name-group) name="format" is on 2 radios with no <form> of their own, and <format-picker> is used 2 times on src/pages/index.html, so the copies act as one radio group on the page: choosing in one copy clears the others. Wrap the radios in the component's own <form>, or give each copy its own name through a prop: data-bascik-attr-name="group" in place of name here, and data-bascik-prop-group="..." with a different value on each <format-picker>.
```

The two fixes: wrap the radios in the component's own `<form>`, or bind the name to a prop (`data-bascik-attr-name="group"` with no literal `name`, and a different `data-bascik-prop-group` on each usage). The rule stays quiet:

- when the name is bound to a prop;
- when the radios are inside the component's own form;
- when the component is used once per page;
- for one radio or one `<details>` per component (a group built from many instances on purpose, such as an accordion with one item per component);
- and in a project that sets `scoping.attributes.name: true`.

It counts usages on every page under `src` and the pages folder, through nested components and in unsaved editor text; pages built from Markdown or by a build script are not counted.

When the shared group is what you want, silence it on the line above the attribute, or around the markup:

```html
<!-- bascik-ignore shared-name-group -->
<details name="faq">
  <summary>Shipping</summary>
  Two days.
</details>
<details name="faq">
  <summary>Returns</summary>
  Thirty days.
</details>
```

`bascik-ignore` covers its own line and the next, so for a group spread over many lines use `<!-- bascik-disable shared-name-group -->` and `<!-- bascik-enable -->`, or turn the rule off for the project with `"disabledRules": ["shared-name-group"]` in `bascik.ext.json`.

### `component-name-underscore`

A component whose tag name holds an underscore gets a warning on its file. The tag is the file name up to its first dot, lowercased, so `site-nav_x.html` defines `<site-nav_x>`, while `site-nav.my_v2.html` defines `<site-nav>` and a folder name never counts:

```text
src/components/site-nav_x.html:1:1 - warning: (component-name-underscore) Component "site-nav_x" has an underscore in its name. The name is legal, but underscores can make two components' generated id classes spell the same name: #btn in <site-nav_x> and #x_btn in <site-nav> both compile to the class b_id_site-nav_x_btn, which stops the build. Use hyphens (e.g. "site-nav-x").
```

The name is legal HTML, so this is a warning, not an error.

The build itself fails only when two components really do generate one class, with an error that names both rules and their lines; see [The Naming Scheme](/internals/scoping-system#the-remaining-collision-cases).

Rename the file with hyphens, or silence the rule for the project with `"disabledRules": ["component-name-underscore"]` under `diagnostics` in `bascik.ext.json`.

### Hints: Information-Severity Rules

Five rules report at Information severity: advice that is easy to ignore and never fails a run. The editor shows them, and `bascik --check` leaves them out of its summary and exit code.

- `attr-prop-unsupplied` marks a `data-bascik-attr-*` binding in a component whose prop no usage supplies: no page, no other component, and no open editor buffer has a `<my-card data-bascik-prop-href="...">` for `data-bascik-attr-href="href"`. It cannot see usages written in Markdown or produced by a build script, which is why it is a hint.
- `api-unguarded-json` marks a `request.json()` (or `req.json()`) call in an API route that is not inside a `try` block, because a malformed body then throws and the route answers 500.
- `id-reference-undeclared` marks a `for`, `itemref`, ARIA ID reference, or `href="#fragment"` whose target ID is not declared in the component, so the reference is left unscoped. Because `bascik --check` does not report it, a CI run stays green for `<label for="missing">`.
- `html-escaped-twice` marks `esc()` inside an `html` template, which shows `&amp;lt;` on the page.
- `server-script-sink-text-unescaped` marks a request value interpolated into markup text without escaping. See [the unescaped-markup rules](#server-script-unescaped-markup).

Silence any of them with its id, like any rule: `<!-- bascik-ignore attr-prop-unsupplied -->` or `// bascik-ignore api-unguarded-json` on the line above, or `"disabledRules": ["attr-prop-unsupplied"]` in `bascik.ext.json`.

### CI / Pre-commit Integration

The CLI checker exits with code `0` when clean (or only warnings) and code `1` when errors are detected, making it drop-in ready for GitHub Actions or pre-commit git hooks. Hints are shown in the editor and by this command, and never fail anything:

```yaml
- name: Lint Bascik components and scripts
  run: npx @bascik/language-server --check
```

---

## Editor Setup

In every editor, the language server checks only folders that are Bascik projects, a folder with:

- a `bascik.config.*`;
- a language server config at its root (`bascik.ext.json`, `.bascikrc.json`, `bascik.ext.ts`, or `bascik.ext.js`);
- or a `package.json` that lists `@bascik/bascik` or `@bascik/language-server` in any dependency field.

A shared component library that uses the linter on its own, or a global install with no `package.json` entry, opts in with a `bascik.ext.json`.

Any other folder, such as a React or Vue app with its own `src/components`, gets no diagnostics, while navigation, hover, and completion still work, and the server logs why once (in VS Code, to the **Bascik** output panel).

`--check` does not apply this rule: it checks the files you name in any folder.

### VS Code

Install the official **Bascik** extension from the VS Code Marketplace:

1. Press `Ctrl+P` (or `Cmd+P` on macOS).
2. Type:
   ```text
   ext install bascik.bascik-vscode
   ```
3. Press Enter.

New projects scaffolded with `create-bascik` include `.vscode/extensions.json`, prompting VS Code to recommend installing the extension upon opening the folder.

### Find All References

The server answers the standard `textDocument/references` request for components, so `Shift+F12` in VS Code, `vim.lsp.buf.references()` in Neovim, and any other editor's Find All References list every page and component that uses one.

A request resolves on a component tag name, opening or closing, or on the first line, the `<!-- @bascik` comment, or the root element's tag line of the component's own file.

Each result is the tag name in an opening tag, pages first, then components. A tag in a comment, an attribute value, or a `<script>`, `<style>`, or `<textarea>` body is not counted, matching what the compiler expands.

![VS Code: Shift+F12 on the @bascik comment of book-card.html opens Peek References listing the pages and components that use it](/assets/vscode/find-references@2x.webp)

> **Source files only.** The server reads your project's HTML files, so a usage that only exists in the output of a build script, a Markdown file, or a server script is not listed.

### Neovim (`nvim-lspconfig`)

Because Bascik implements the standard Language Server Protocol (LSP), you can use it in Neovim with `nvim-lspconfig`:

```lua
local lspconfig = require('lspconfig')
local configs = require('lspconfig.configs')

if not configs.bascik then
  configs.bascik = {
    default_config = {
      cmd = { 'npx', '@bascik/language-server', '--stdio' },
      filetypes = { 'html' },
      root_dir = lspconfig.util.root_pattern('bascik.config.ts', 'bascik.config.js', 'bascik.ext.json', '.git'),
      settings = {},
    },
  }
end

lspconfig.bascik.setup{}
```

TypeScript errors in `type="text/typescript"` blocks are on in every editor and use the project's own `typescript` (5 or 6), or, when the project cannot resolve one, a `typescript` the `@bascik/language-server` package can resolve from where it is installed.

Inside those blocks the server also answers hover, Go to Definition, completion (members after `.`, and files in relative and `@/` import paths), and signature help, for the page's own names and for what it imports, as the [VS Code extension](/tools/vscode-extension#imports-in-typescript-script-tags) does.

A client can pass options when it starts the server, as `initializationOptions`:

```lua
lspconfig.bascik.setup{
  init_options = {
    typescript = {
      enabled = true,
      -- An absolute path to a typescript package folder to use instead of the project's own.
      path = '/path/to/node_modules/typescript',
      -- How long TypeScript stays loaded once no open page has a TypeScript block.
      releaseDelayMs = 30000,
    },
  },
}
```

`editorHasEmbeddedTypeScript = true` is for an editor that already answers about a page's own names in these blocks, as VS Code's HTML support does: the server then answers only for other files, import paths and what reaches the page through an import, so nothing is listed twice. Leave it out in Neovim.

## Suppressing Warnings

### In-File Comments

To suppress a warning for a specific line:

```html
<!-- bascik-ignore -->
<inherit-demo-card></inherit-demo-card>
```

In CSS or JavaScript:

```css
/* bascik-ignore */
[data-state] {
  color: red;
}
```

```js
// bascik-ignore
element.id = "dynamic-id";
```

For `css-attribute-selector` and `css-is-element-names`, a `bascik-ignore` comment on the line above a rule covers the rule's whole selector list, also when the list or one of its selectors is wrapped over several lines.

You can also disable checks across an entire block:

```html
<!-- bascik-disable -->
...
<!-- bascik-enable -->
```

Both `bascik-ignore` and `bascik-disable` accept a comma-separated list of rule ids, with or without spaces after the commas, to silence only those rules:

```js
/* bascik-disable js-attribute-selector, js-document-class-query */
```

### Configuration File (`bascik.ext.json`)

To configure diagnostics project-wide, create a `bascik.ext.json` or `bascik.ext.ts` in your project root:

```json
{
  "diagnostics": {
    "selfClosingComponents": false,
    "disabledRules": ["component-metadata-duplicate-annotation"],
    "escapeFunctions": ["escapeHtml"]
  }
}
```

A `bascik.ext.ts` or `bascik.ext.js` is read without running it, so it holds literal values only: `export default { ... }` (with `satisfies` after it if you like), `const config: BascikExtensionConfig = { ... }; export default config;`, or `module.exports = { ... }`.

The first of these files present is the config.

When it cannot be read (invalid JSON, a computed value, no default export, or a file the editor may not open), the language server ignores it, without falling back to the next name, and logs the file, line, and reason to the **Bascik** output panel, or to the terminal under `--check`.

`serverScriptRules: false` turns off every rule for directive scripts and the modules they run in Node, `hand-written-html-escaper` and `throw-non-error` included.

`escapeFunctions` lists a project's own escaping functions, which `server-script-unescaped-markup` then trusts like `esc()`; their definitions are still reported by `hand-written-html-escaper` (add it to `disabledRules`, or a `bascik-ignore` comment above the function, to keep one).

---

## Architecture Note (LSP)

Under the hood, `@bascik/language-server` is an implementation of Microsoft's **Language Server Protocol (LSP)**. This means the exact same analysis engine powers the command-line linter, the VS Code extension, and editor plugins for Neovim.
