# Scoped JavaScript

Write `<script>` tags directly in your component HTML. Bascik automatically rewrites selector strings to match each instance's unique identifiers.

Multiple instances of the same component on the same page stay completely independent. TypeScript is supported too. See [TypeScript in Component Scripts](#typescript-in-component-scripts).

## See it in action

These two counters are independent. Change either count and the other stays put.

## Writing Component Scripts

> **Key rule.** Use `id` attributes to identify elements you need to control in JS, and `getElementById` to find them. Bascik scopes each instance's `id` values uniquely, so every call returns exactly the right element.

A component script looks like ordinary JavaScript. Declare `id` on any element you need to reference, then use `getElementById`. Bascik rewrites the strings at build time:

Open Source → JS in the counter demo to see ordinary event listeners and `getElementById` calls. Output → JS shows the rewritten selectors and instance wrapper that Bascik generates.

## Multiple Instances

Place the same component on a page more than once and each instance runs independently with no extra work needed:

The two counters at the top of this page are the same component. Change either count, then inspect Output → HTML and Output → JS to compare their unique instance IDs.

For a larger case, the [Tab Group](/example-components/tab-group) example builds a tab list at run time and derives every tab and panel ID from its scoped root ID, so several groups on one page never collide.

Each instance carries its own copy of the component's scripts, so every instance gets its behavior without a runtime framework, a registry, or a bundling step. Seeing the same `<script>` once per instance in the page output is expected.

Inline classic scripts are wrapped in an IIFE (with [`scoping.scriptBlocks`](/configuration#scopingscriptblocks), on by default) so their variables stay out of the global scope.

In build output, from the second instance on, each copy's `//# sourceURL` ends in `?instance=N`, so browser devtools list the copies separately.

## HTML ID References

Bascik keeps HTML relationships synchronized with scoped IDs. References such as `<label for>`, ARIA ID attributes, fragment-only links, SVG fragment attributes, and inline `style="...url(#id)"` values are rewritten automatically when the target ID is declared in the same component.

```html
<label for="email">Email</label>
<input id="email" aria-describedby="email-help" />
<p id="email-help">Use your work address.</p>
```

Each component instance receives its own scoped IDs, and every local reference points to the matching target in that instance. With identifier minification enabled, references reuse the exact declaration hash.

References that do not resolve in the same component remain byte-identical. This preserves component links to literal page-shell IDs, but a reference to an ID declared by another component cannot be scoped safely because that target is instance-specific.

To link across components, do one of these:

- Keep related declarations and references in one component.
- Move the target to the page shell.
- Use [Preserve Scoping](/preserve) when an external system owns the literal ID.

`usemap` is the exception to the ID rule: `<img usemap="#choices">` points to `<map name="choices">`, and `name` ships as written, so it is rewritten only when `scoping.attributes.name` is on.

See [Component Best Practices](/component-best-practices#name-form-controls-and-groups) for what `name` means on a page, and why a radio group in a repeated component needs a `<form>` of its own.

## Pitfall: Class-Based DOM Lookups

Because class names are shared across all instances of the same component (for CSS deduplication), `document.querySelector('.my-class')` always returns the **first** matching element in the document.

When the same component appears more than once, every instance's script ends up targeting the first instance's elements.

**Use `id` + `getElementById` instead:**

```html
<!-- Broken for multiple instances - querySelector returns first instance's button -->
<button class="my-btn">Click</button>
<script>
  document.querySelector('.my-btn').addEventListener('click', () => { … });
</script>
```

```html
<!-- Correct - id is scoped per instance -->
<button id="my-btn" class="my-btn">Click</button>
<script>
  document.getElementById('my-btn').addEventListener('click', () => { … });
</script>
```

The `class` attribute can still coexist on the same element for styling, just add an `id` for the JS lookup.

> **Rule of thumb.** Use `getElementById` for elements you need to control per-instance (`getElementsByName` finds every element on the page with that `name`, since `name` ships as written). Reserve `querySelector`/`querySelectorAll` for cases where you intentionally want to sweep across all instances.

## Where Component Scripts Run

A component script is an inline classic script, and where it sits in the page depends on the mode:

- **Production (`bascik --build`).** HTML minification (`minify.html`, on by default) moves component scripts to the end of the document, just before `</body>`, in document order. Every element in the page exists when they run, even when the component is nested inside `<main>` or another container.
- **Development server, or `minify.html: false`.** Each script stays directly after its component's markup. An element that comes later in the document does not exist yet when the script runs.
- **A component returned by a server or stream script.** The component is rendered at request time, and its script stays inside the rendered markup in every mode. With `minify.html` on it moves only to the end of the outermost component the script returned, never to the end of the document, so later page markup does not exist yet when it runs.

  Its scoped ids are derived from a request-time instance id; its class names are the ones the build uses, unless the component's CSS is per instance (`url(#id)` or `scoping.deduplicateCss: false`). See [Returning component tags](/scripts#returning-component-tags).

Write scripts that behave the same in both:

- Use `getElementById` for the component's own elements, which are always earlier in the document.
- Look up any other element inside an event handler, or inside a `DOMContentLoaded` listener.

> **Top-level lookups.** A lookup at the top of the script can succeed in production and return `null` in development.

There is no unmount step. A link loads a new document, so a script that must react to a page restored from the browser's back/forward cache listens for `pageshow`.

## TypeScript in Component Scripts

Bascik ships vanilla JavaScript to the browser and never emits raw TypeScript from a `.ts` script or a marked inline block. No configuration is required.

**Companion `.ts` files (the default).** Reference a `.ts` or `.mts` file from the component and Bascik strips the types when it inlines the script:

```html
<span id="count">0</span>
<script src="counter.ts"></script>
```

```ts
// src/components/counter/counter.ts
const count = document.getElementById("count") as HTMLElement;
let n: number = 0;
count.addEventListener("click", () => {
  n++;
  count.textContent = String(n);
});
```

**A page's own `.ts` script.** A page's `<script src="app.ts">` (or `.mts`) is compiled the same way and inlined in place of the reference, its other attributes kept, since Bascik never publishes `.ts` files.

- **`defer` and `async`.** An inline classic script ignores `defer` and `async`, so a classic tag with either fails the build naming the tag's line. Remove the attribute and put the tag at the end of `<body>`, or mark it `type="module"`, which is deferred inline too.
- **Left as written.** A `src` that is a URL, or a project with `scripts.typescript: false`.
- **Dev.** Editing the `.ts` file rebuilds and reloads the page.

**Imports in a TypeScript script.** A TypeScript browser script (a `.ts` companion, a `text/typescript` block, or a page's own `.ts` script) can import modules by a relative or `@/` path, and Bascik bundles them into the script. See [Importing TypeScript Modules](#importing-typescript-modules).

**Imports in a JavaScript component script.** A plain `.js`/`.mjs` companion or inline `<script>` in a component is inlined without bundling. A relative `import` or dynamic `import("./extra.js")` in it resolves against the page URL, so the browser's request fails at runtime. The build prints a warning naming the file, line, and specifier.

Write the script in TypeScript so Bascik bundles its imports, or put the imported file in `public/` and import its published URL (`import("/js/extra.js")`).

**Inline blocks marked as TypeScript.** For a short inline script, opt in with the `text/typescript` MIME type. Bascik strips the types and emits an ordinary `<script>`; the `type` attribute is removed in the output:

```html
<script type="text/typescript">
  const count = document.getElementById('count') as HTMLElement;
  let n: number = 0;
  count.textContent = String(n);
</script>
```

**Ordinary `<script>` blocks are JavaScript.** Browsers do not execute TypeScript in an unmarked `<script>`, so Bascik leaves those blocks byte-for-byte on the JavaScript path and never changes their meaning. The same holds for `<script type="module">` and the other JavaScript types.

When it can positively identify erasable TypeScript syntax in one, the build logs a warning that names the file and points to the two supported paths above.

For a module script, that is a companion `.ts` referenced with `<script type="module" src="name.ts">`, since a `text/typescript` block is always a classic script.

Valid JavaScript is never rewritten or warned about.

The pipeline order is fixed:

1. TypeScript strip.
2. Scoping (IIFE wrapping, selector rewriting, `//# sourceURL`).
3. Optional `minify.js`.

The minifier only ever receives valid JavaScript, so `minify.js: true` and custom minifiers such as esbuild or terser work unchanged on TypeScript-authored components.

The strip preserves line structure, so DevTools line numbers still match the `.ts` source, except in a script that [imports modules](#importing-typescript-modules), whose bundled code comes first.

> **Erasable syntax only by default.** The default compiler is Node's strip-only TypeScript mode (Node 24.21+), which removes annotations, interfaces, type aliases, `as` casts, `!` non-null assertions, and `import type`. Non-erasable syntax (`enum`, parameter properties, namespaces with runtime code) fails the build with the offending file path. Use the erasable equivalents (`as const` objects instead of `enum`), or plug in your own compiler.

**Module-shaped `.ts` needs `type="module"`.** Stripping types never removes `import`/`export` declarations, they are valid JavaScript on their own. A classic `<script src="counter.ts">` (no `type` attribute) is scoped and IIFE-wrapped, and `import`/`export` are illegal inside a classic script, so the build fails fast with an actionable error naming the file.

- Relative and `@/` imports are bundled first and never count (see [Importing TypeScript Modules](#importing-typescript-modules)); the error is for an `export`, or an import of a URL or package.
- An `.mts` companion follows the same rule: the `.m` tells Node.js and TypeScript the file is a module, but the browser only reads the `<script>` tag.
- Inline `type="text/typescript"` blocks follow it the same way, since those are always classic scripts.

Fix it one of two ways:

- Add `type="module"` to the referencing `<script>` tag (native ES modules are never IIFE-wrapped, so module syntax is left alone).
- Bundle the file first with esbuild, Rolldown, swc, or another tool so no `import`/`export` remains.

> **Need to bundle client dependencies?** Bascik intentionally leaves third-party client module bundling to dedicated tools. See the how-to guide on [Bundling npm Packages](/how-to/bundling-npm-packages) for setting up esbuild or Rolldown with `pipeline.exec`.

**Bring your own compiler.** Set [`scripts.typescript`](/configuration#scriptstypescript) to a function to run esbuild, swc, or `tsc` instead of Node's stripper.

It receives `(code, { sourcePath, kind, runtime })` and returns JavaScript, and it sits at the same point in the pipeline, so scoping and `minify.js` still run afterward.

This is the path for `enum`, decorators, or downleveling to an older browser target. Set it to `false` to turn the transform off entirely when another tool already compiles what Bascik reads.

> **`minify.js` is not a TypeScript transform.** Never configure `minify.js` merely to strip TypeScript. Bascik strips supported browser TypeScript automatically before this hook runs, so a `minify.js` function always receives plain JavaScript. Add a custom `minify.js` function only when the project requires non-default JavaScript minification.

### Example: A Page's Own TypeScript File

The page below references `counter.ts` from a classic `<script>` at the end of `<body>`. Bascik compiles the file, inlines it in place of the reference, and names the file in a `//# sourceURL` comment so DevTools shows `counter.ts`. The Preview is this docs page running the same file; click the button.

<!-- demo:ts-page-usage -->

```html
<!-- src/pages/counter.html -->
<!doctype html>
<html lang="en">
  <head>
    <title>Counter</title>
  </head>
  <body>
    <button type="button" id="page-counter" data-testid="page-counter">
      Clicked 0 times
    </button>
    <script src="./counter.ts"></script>
  </body>
</html>
```

<!-- demo:ts-page-source-js -->

```ts
// src/pages/counter.ts
const button = document.getElementById("page-counter") as HTMLButtonElement;
let clicks: number = 0;
button.addEventListener("click", () => {
  clicks += 1;
  button.textContent = `Clicked ${clicks} times`;
});
```

The Output is the page's `<body>` as `bascik --build` writes it: the reference is gone, and the script holds the file's JavaScript with its types removed.

<!-- demo:ts-page-output-html -->

```html
<button type="button" id="page-counter" data-testid="page-counter">
  Clicked 0 times
</button>
<script>
  // src/pages/counter.ts
  const button = document.getElementById("page-counter");
  let clicks = 0;
  button.addEventListener("click", () => {
    clicks += 1;
    button.textContent = `Clicked ${clicks} times`;
  });
  //# sourceURL=src/pages/counter.ts
</script>
```

## Importing TypeScript Modules

A TypeScript browser script can import other modules by a relative path (`./`, `../`) or through the `@/` alias ([`scripts.importRoot`](/configuration#scriptsimportroot)). Bascik bundles those files into the script at build time, so a large component can keep its pure logic (parsing, formatting, state rules) in small `.ts` files that unit tests import directly.

This works in a component's `.ts` companion, an inline `<script type="text/typescript">`, and a page's own `<script src="app.ts">`, classic or `type="module"`, in dev and in `--build` and `--server`.

```html
<!-- src/components/book-rating/book-rating.html -->
<output id="rating">pending</output>
<script type="text/typescript">
  import { formatRating } from "./format-rating.ts";
  const rating = document.getElementById("rating") as HTMLOutputElement;
  rating.textContent = formatRating("Kindred", 4);
</script>
```

```ts
// src/components/book-rating/format-rating.ts
export const formatRating = (title: string, stars: number): string =>
  `${title}: ${Math.min(5, Math.max(0, stars))}/5`;
```

```ts
// src/components/book-rating/format-rating.test.ts
import { expect, test } from "vitest";
import { formatRating } from "./format-rating.ts";

test("caps the rating at 5", () => {
  expect(formatRating("Kindred", 9)).toBe("Kindred: 5/5");
});
```

Bascik bundles the imports with [esbuild](https://esbuild.github.io/), which it loads only when a script imports a local file. Install it in the project once:

```sh
npm install --save-dev esbuild
```

Without it, the build fails naming the script and its imports.

- **What is bundled.** `.ts`, `.mts`, `.js` and `.mjs` files reached by a relative or `@/` import, and the files they import in turn. Each `.ts` file goes through the same [`scripts.typescript`](/configuration#scriptstypescript) compiler as the script, so the erasable-only rule (or your own compiler) applies to it too. A missing file, or a local import of another kind of file (`.json`, `.css`), fails the build naming the file and line.
- **What stays as written.** A full URL, a `/`-rooted path such as `/js/util.js`, and a package name are the browser's to load. A `type="module"` script may keep them; a classic script cannot, and fails the build as above.
- **Scoping.** The bundled code becomes part of the script, so it is scoped like the script's own code: id and class strings it passes to DOM methods are rewritten for each instance. Keep DOM lookups in the component's script and pass elements to the helpers.
- **Scope of names.** A component script is wrapped in a function as usual. A page's own classic script that imports modules is wrapped in one too, so neither its names nor the helpers' become page globals.
- **Nothing new is published.** The imported files are not copied to the output, the browser makes no extra request, and the [CSP hashes](/scripts/security#csp-and-request-time-components) cover the bundled script as they cover any inline script. A script with no local import is emitted exactly as before.
- **Dev reload.** Editing an imported file rebuilds and reloads every page whose scripts bundle it. A file outside the components and pages folders (an `@/` helper in `src/lib/`, say) also needs to be in [`pipeline.watchPaths`](/watch-paths).
- **Lines.** The bundled modules come before the script's own code, so DevTools line numbers in such a script count from the bundle, not the `.ts` source.

A component package can ship its helper modules: [`bascik add`](/cli#adding-components-with-bascik-add) copies every `.ts` file in the component's folder.

## Multiple Script Blocks

Component templates can contain multiple `<script>` tags. Bascik processes each script tag according to its attributes:

- **Client scripts:** Standard JavaScript blocks are each wrapped in an isolated IIFE `(function() { ... })();` when `scoping.scriptBlocks` is enabled. If you include multiple client `<script>` tags in a single component, each runs in its own IIFE so local variables do not collide.
- **Local script files (`<script src="counter.ts">`):** References to local `.ts`, `.mts`, `.js`, or `.mjs` files inside the component's directory are resolved and inlined at build time, then scoped and wrapped as client scripts.
- **Build scripts (`<script data-bascik-build>`):** Executed during build/dev time in Node.js to generate dynamic markup. Can also use `src="..."` to run a local script file.
- **Server scripts (`<script data-bascik-server>`):** Executed on the server at request time (Node.js or a Cloudflare Worker). Can return component tags, which render at request time. Can also use `src="..."` to run a local script file.
- **Streaming scripts (`<script data-bascik-stream>`):** Executed on the server at request time (Node.js or a Cloudflare Worker) with chunked HTTP streaming. Can also use `src="..."` to run a local script file.
- **Data scripts (e.g. `type="application/ld+json"`):** Left untouched without IIFE wrapping or minification.

> **Directory Isolation Rule:** Local `src="..."` script references are strictly confined to the component's own folder. A component in `src/components/demo-counter/` can only reference script files inside `src/components/demo-counter/`. It cannot access files across other component directories.

**Recommended Pattern:** Keeping separate, unrelated logic in dedicated `<script>` tags (such as one script block for form validation and another for UI animation) is recommended for clean, readable code. You don't need to break code into tiny scripts arbitrarily, but isolating independent concerns into separate script blocks keeps your component's JavaScript organized and prevents variable name collisions.

## Dynamic Runtime Classes

A class that a script only toggles at runtime (`classList.toggle("is-open")`) is scoped like any other class when the component's CSS defines it: Bascik rewrites the string in the `classList` call to the same scoped (and, in production, hashed) name the CSS uses, even when no element in the template carries the class.

A class the component's CSS does not define stays unscoped on both sides.

The toggle below applies its scoped `is-open` class at runtime.

<!-- demo:runtime-class-usage -->

```html
<state-toggle />
```

<!-- demo:runtime-class-html -->

```html
<section>
  <div class="is-open" hidden></div>
  <p id="status">Panel closed</p>
  <button id="toggle" type="button">Toggle panel</button>
  <div class="panel" id="panel">Only this component instance changes.</div>
</section>
```

<!-- demo:runtime-class-css -->

```css
.panel {
  opacity: 0.55;
}
.panel.is-open {
  border-color: #d3ff8d;
  opacity: 1;
}
```

<!-- demo:runtime-class-js -->

```js
const status = document.getElementById("status");
const toggle = document.getElementById("toggle");
const panel = document.getElementById("panel");

toggle.addEventListener("click", () => {
  const isOpen = panel.classList.toggle("is-open");
  status.textContent = isOpen ? "Panel open" : "Panel closed";
});
```

<!-- demo:runtime-class-output-html -->

```html
<section class="b_el_state-toggle_section">
  <div class="bascik__state-toggle__is-open" hidden></div>
  <p id="bascik__state-toggle__a1b2__status">Panel closed</p>
  <button id="bascik__state-toggle__a1b2__toggle" type="button">
    Toggle panel
  </button>
  <div
    class="bascik__state-toggle__panel"
    id="bascik__state-toggle__a1b2__panel"
  >
    Only this component instance changes.
  </div>
</section>
```

<!-- demo:runtime-class-output-js -->

```js
const status = document.getElementById("bascik__state-toggle__a1b2__status");
const toggle = document.getElementById("bascik__state-toggle__a1b2__toggle");
const panel = document.getElementById("bascik__state-toggle__a1b2__panel");

toggle.addEventListener("click", () => {
  const isOpen = panel.classList.toggle("bascik__state-toggle__is-open");
  status.textContent = isOpen ? "Panel open" : "Panel closed";
});
```

## Supported Selectors

All of the following DOM methods are rewritten when they reference a scoped attribute:

```js
// id attribute
document.getElementById("my-id");
document.querySelector("#my-id");
document.querySelectorAll("#my-id");

// class attribute
document.getElementsByClassName("my-class");
document.querySelector(".my-class");
document.querySelectorAll(".my-class");

// name attribute, only with scoping.attributes.name: true
document.getElementsByName("my-name");
```

Additional rewritten forms include `element.closest()`, `element.matches()`, `element.classList.add/remove/toggle/contains()`, `element.setAttribute("class", …)` and `element.setAttribute("id", …)` with string literal values, and `element.className` setter forms.

## Source Maps and DevTools Debugging

When you open browser DevTools (`F12` or `Cmd + Option + I` / `Ctrl + Shift + I`), Bascik provides zero-overhead source mapping without generating external `.map` files:

### Virtual Source Files in DevTools (`//# sourceURL`)

Bascik automatically appends a `//# sourceURL=src/components/name.html` directive to every component `<script>` block. In browser DevTools under the **Sources** (or **Debugger**) panel, your component scripts appear as virtual files matching your project folder structure (for example, `src/components/card.html`).

Each instance of a component on a page is its own file, because each instance's script has its own scoped IDs. The first instance is `card.html`, the second is `card.html?instance=2`, and so on. A component used once keeps the plain file name.

### 1:1 Line Number Preservation

Bascik pads each component script with blank lines so that line numbers in DevTools match the component file exactly, including when markup or `<style>` blocks sit above the script.

When you set breakpoints or inspect errors, line 14 in DevTools corresponds to line 14 of your source template. A companion script (`<script src="card.ts">`) is numbered from line 1 of its own file.

Line numbers match when JavaScript is not minified, which is the default for the dev server. `bascik --build` minifies JavaScript by default, which joins lines; set `minify.js: false` to keep source line numbers in a build.

### Setting Breakpoints and Inspecting State

Because component scripts appear as virtual source files in DevTools:

1. Open the **Sources** panel in DevTools and press `Cmd + P` (or `Ctrl + P`).
2. Search for your component file (for example, `card.html`).
3. Click any line number to set a breakpoint, or place a `debugger;` statement directly inside your component `<script>`.
4. Interact with the component in your browser to pause execution, inspect variables, and step through code.

A breakpoint pauses only the instance whose file it was set in. To pause every instance, write a `debugger;` statement in the component script instead.

![A browser showing the starter's two counters above Chrome DevTools. Quick Open lists my-counter.html and my-counter.html?instance=2. my-counter.html opens at line 43, val.textContent = ++count, and a breakpoint is set there. Clicking the first counter's plus button pauses on line 43 with the call stack at my-counter.html:43, and resuming sets the count to 1](/assets/demos/devtools-breakpoint@2x.webp)

### Accurate Console Stack Traces

When `console.log()` runs or an uncaught exception occurs inside a component script, the DevTools Console panel attributes the message directly to `src/components/card.html:18` (or `card.html?instance=2:18` for a second instance) instead of pointing to a line in the generated page HTML. The reported line number matches the line in your original source HTML file.

## Build-time Scripts

`<script data-bascik-build>` blocks run at transpile time as Node.js ESM modules. The script exports a default callable function returning an HTML string, which replaces the tag in the page, useful for pulling in Markdown, JSON, or other external content at build time:

```html
<!-- src/pages/about.html -->
<script data-bascik-build>
  import { readFile } from "node:fs/promises";
  import { marked } from "marked";

  export default async function () {
    const md = await readFile("./content/posts/intro.md", "utf8");
    return marked(md);
  }
</script>
```

> **Component tags work too.** Build script output is processed in the component resolution step, so its output can contain Bascik component tags. Directive scripts in the output (`data-bascik-build`, `data-bascik-build-once`, `data-bascik-server`, `data-bascik-stream`, `data-bascik-routes`) and server-script placeholders are removed with a warning and never run; see [Printing Untrusted HTML](/scripts/build#printing-untrusted-html).

## Non-JavaScript Script Types

Script tags whose `type` is not JavaScript (anything other than no `type`, `text/javascript`, `module`, or another JavaScript MIME type) are left completely untouched, no IIFE, no scoping.

A `type="module"` script has its selectors rewritten but is never wrapped in an IIFE:

```html
<script type="application/json" id="config-data">
  { "theme": "dark" }
</script>
```

> **Tip:** Disable JS scoping entirely by setting `scoping.scriptBlocks` to `false` in [bascik.config.ts](/configuration).

## How Scoping Works

Every component `<script>` is wrapped in an IIFE to prevent variable leaks, and every selector string that references a scoped attribute is rewritten to match:

Bascik also pads client script blocks to their source line and appends `//# sourceURL=src/components/name.html` directives to them. In browser DevTools, runtime errors and console statements point directly to the original component file and line number.

The counter demo's Output tabs show the complete compiled HTML, CSS, and JavaScript together. The runtime-class demo adds a focused view of `classList.toggle()` rewriting.

The scoping format:

- `class` → `bascik__<componentName>__<originalName>` (shared across all instances)
- `id` → `bascik__<componentName>__<instanceId>__<originalName>` (unique per instance)
- `name` → as written (the same per-instance form as `id` with `scoping.attributes.name: true`); see [Component Best Practices](/component-best-practices#name-form-controls-and-groups)

> **Under the hood.** Read the [Scoping System internals](/internals/scoping-system) for the compiler passes, attribute maps, selector rewriting, and CSS deduplication that produce this output.

<!-- demo:source-usage -->

```html
<demo-counter data-bascik-prop-label="Counter A"></demo-counter>
<demo-counter data-bascik-prop-label="Counter B"></demo-counter>
```

<!-- demo:source-html -->

```html
<div class="ctr">
  <span class="ctr-label" data-bascik-prop-label>Counter</span>
  <span class="ctr-count" id="count">0</span>
  <div class="ctr-btns">
    <button class="ctr-dec" id="dec">−</button>
    <button class="ctr-inc" id="inc">+</button>
  </div>
</div>
```

<!-- demo:source-css -->

```css
.ctr {
  background: #242628;
  border: 1px solid #3a3d40;
  border-radius: 10px;
  padding: 24px 20px;
  transition: border-color 0.2s;
}
.ctr:hover {
  border-color: rgba(211, 255, 141, 0.35);
}
.ctr-label {
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: #8d929e;
}
.ctr-count {
  font-family: monospace;
  font-size: 2.4rem;
  font-weight: 700;
  color: #d3ff8d;
  line-height: 1;
}
.ctr-dec,
.ctr-inc {
  width: 40px;
  height: 40px;
  border-radius: 6px;
  font-size: 1.1rem;
  cursor: pointer;
  border: 1px solid #3a3d40;
  background: #1e2022;
  color: #f0f1f2;
}
.ctr-inc {
  background: rgba(211, 255, 141, 0.12);
  border-color: rgba(211, 255, 141, 0.3);
  color: #d3ff8d;
  font-weight: 700;
}
```

<!-- demo:source-js -->

```ts
const count = document.getElementById("count") as HTMLElement;
const dec = document.getElementById("dec") as HTMLButtonElement;
const inc = document.getElementById("inc") as HTMLButtonElement;
let n: number = 0;
dec.addEventListener("click", () => {
  n--;
  count.textContent = String(n);
});
inc.addEventListener("click", () => {
  n++;
  count.textContent = String(n);
});
```

<!-- demo:output-html -->

```html
<div class="bascik__demo-counter__ctr">
  <span class="bascik__demo-counter__ctr-label">Counter A</span>
  <span
    class="bascik__demo-counter__ctr-count"
    id="bascik__demo-counter__a1b2__count"
    >0</span
  >
  <div class="bascik__demo-counter__ctr-btns">
    <button
      class="bascik__demo-counter__ctr-dec"
      id="bascik__demo-counter__a1b2__dec"
    >
      −
    </button>
    <button
      class="bascik__demo-counter__ctr-inc"
      id="bascik__demo-counter__a1b2__inc"
    >
      +
    </button>
  </div>
</div>
```

<!-- demo:output-css -->

```css
.bascik__demo-counter__ctr {
  background: #242628;
  border: 1px solid #3a3d40;
  border-radius: 10px;
  padding: 24px 20px;
  transition: border-color 0.2s;
}
.bascik__demo-counter__ctr-count {
  font-family: monospace;
  font-size: 2.4rem;
  font-weight: 700;
  color: #d3ff8d;
}
/* class names are shared across all instances of demo-counter */
```

<!-- demo:output-js -->

```js
(function () {
  const count = document.getElementById("bascik__demo-counter__a1b2__count");
  const dec = document.getElementById("bascik__demo-counter__a1b2__dec");
  const inc = document.getElementById("bascik__demo-counter__a1b2__inc");
  let n = 0;
  dec.addEventListener("click", () => {
    n--;
    count.textContent = String(n);
  });
  inc.addEventListener("click", () => {
    n++;
    count.textContent = String(n);
  });
})();
```
