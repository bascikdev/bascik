# Bascik for Visual Studio Code

Build Bascik sites with faster navigation and earlier feedback. The official extension understands component boundaries, project configuration, scoped CSS and JavaScript, server-rendered output, streams, and API routes, so common mistakes surface in the editor instead of during a build or browser test.

[![Static preview of Bascik component tag completion in VS Code](https://bascik.dev/assets/vscode/complete-component-tags-still@2x.webp?v=d35fa5ccce)](https://bascik.dev/assets/vscode/complete-component-tags@2x.webp?v=6650a7c704)

## Why Install It?

- **Move through components instantly.** Cmd/Ctrl-click a custom element to open its source, or hover to inspect its props, slots, source path, styles, and scripts.
- **Complete component usage in context.** Suggest project component tags, inferred prop attributes, and named slots, with paired tag snippets for components that accept default content.
- **Document component contracts.** Add an optional leading `@bascik` comment to describe a component and the props and slots inferred from its markup.
- **Read TypeScript in script tags.** `<script type="text/typescript">` blocks are colored and edited as TypeScript instead of plain text, with type errors underlined, and hover, Go to Definition, completion, and signature help for what they import.
- **Catch scoping leaks early.** Get focused CSS and JavaScript warnings for patterns Bascik cannot safely rewrite.
- **Protect server-rendered output.** See targeted diagnostics for unsafe interpolation contexts in server, stream and build scripts and the modules they import, and for hand-written HTML escapers.
- **Validate component contracts.** Find unclosed tags, conflicting directives, invalid preserve values, broken ID references, and unsupplied prop bindings as you type.
- **Check API routes before runtime.** Catch unrecognized method exports, incompatible return annotations, missing handlers, and unguarded JSON parsing.
- **Start with zero configuration.** Standard Bascik projects work immediately, while custom paths, nested projects, and multi-root workspaces are detected automatically.

## Component IntelliSense

Type a partial opening tag to see matching project components in IntelliSense. Suggestions follow the current project's configured component roots and remain isolated across nested projects and multi-root workspaces.

Components with a default slot complete as paired opening and closing tags (`<user-card>$0</user-card>`). Components without a default slot complete as self-closing void elements (`<site-nav />$0`). Inside a discovered component's opening tag, IntelliSense suggests inferred `data-bascik-prop-*` attributes and omits props already supplied. Inside its body, start an element opening tag to receive named `data-bascik-slot` suggestions from the nearest containing component.

[![Static preview of component prop completions](https://bascik.dev/assets/vscode/complete-props-still@2x.webp?v=426e116dff)](https://bascik.dev/assets/vscode/complete-props@2x.webp?v=6827b9b93a)

[![Static preview of named slot completions](https://bascik.dev/assets/vscode/complete-slots-still@2x.webp?v=97cadc84e9)](https://bascik.dev/assets/vscode/complete-slots@2x.webp?v=2a889adf9b)

Inside a `<script>` tag, IntelliSense suggests the mutually exclusive execution directives: `data-bascik-build`, `data-bascik-build-once`, `data-bascik-routes`, `data-bascik-server`, and `data-bascik-stream`. Once one directive is present, competing directives are suppressed.

Cmd/Ctrl-click custom component tags to open their HTML definitions. Hover over a component to see the contract you need at the call site, including its description, inferred props, named and default slots, source location, and included styles or scripts. Component tag suggestions display the same contract before insertion.

### Several Scripts in One File

VS Code's built-in HTML checker joins every classic `<script>` (one without `type="module"`) in a file into one JavaScript file, so a Bascik page with two scripts that each `export default` shows the false error "A module cannot have multiple default exports." Bascik runs each script on its own. Setting `"html.validate.scripts": false` in a project's `.vscode/settings.json` turns off only VS Code's check of code inside `<script>` tags in `.html` files.

A project gets the setting from `npm create bascik`, from `bascik init`, or from this extension. When the extension starts in a workspace with a `bascik.config.js`, `bascik.config.mjs`, or `bascik.config.ts` and nobody has set `html.validate.scripts` in the user, workspace, or folder settings, it asks once, unless VS Code's built-in HTML Language Features extension is disabled (then nothing checks inline scripts and there is nothing to turn off): **Add to workspace settings** writes the setting to `.vscode/settings.json` in each Bascik folder, keeping what is there, and **Don't ask again** stops the message for that workspace. The extension never changes the setting without that click, never touches user settings, and never asks in a folder that is not a Bascik project. You can also paste the setting into `.vscode/settings.json` yourself.

With the setting off, VS Code no longer reports JavaScript syntax or semantic errors inside `<script>` tags in `.html` files. A syntax error in a build or server script still fails when Bascik loads it, with the file and line, and one in a script for the browser shows in the browser console.

### Filtering Generic Word Suggestions

VS Code by default provides word-based completions harvested from other words in the active document. Because VS Code merges those suggestions independently of language extensions, generic words from neighboring elements may appear alongside Bascik completions. To restrict HTML completions to semantic language and Bascik completions only, add the following to your VS Code settings:

```json
"[html]": {
  "editor.wordBasedSuggestions": "off"
}
```

### Suppressing Warnings with Comments

You can suppress Bascik warnings for a specific line or block using standard comment syntax:

- **HTML:**

  ```html
  <!-- bascik-ignore -->
  <docs-head></docs-head>

  <!-- bascik-disable -->
  ... code with warnings ...
  <!-- bascik-enable -->
  ```

- **JavaScript & TypeScript:**

  ```ts
  // bascik-ignore
  btn.id = "custom";
  ```

- **CSS:**

  ```css
  /* bascik-ignore */
  [data-state] {
    color: red;
  }
  ```

### Extension Configuration File

To configure extension diagnostics for your project without coupling them to your application `bascik.config.ts`, add a `bascik.ext.json` (or `bascik.ext.ts` / `.bascikrc.json`) file in your project root:

```json
{
  "diagnostics": {
    "enabled": true,
    "selfClosingComponents": true,
    "unclosedComponents": true,
    "disabledRules": ["css-attribute-selector"]
  }
}
```

A `bascik.ext.ts` is read without running it, so it holds literal values only (`export default { ... }` or `const config = { ... }; export default config;`). A config file that cannot be read is ignored, and the **Bascik** output panel names its file, line, and the reason.

## Optional Component Descriptions

Component markup is the source of truth for props and slots. The extension infers props from `data-bascik-prop-*` and `data-bascik-attr-*`, and infers named or default slots from `data-bascik-slot`.

[![Static preview of a component hover showing its description, props, and slots](https://bascik.dev/assets/vscode/hover-component-still@2x.webp?v=a9990320d2)](https://bascik.dev/assets/vscode/hover-component@2x.webp?v=f9bd06d821)

Add a leading metadata header to enrich that inferred contract:

```html
<!-- @bascik
Displays a person's identity and available actions.
@prop role - The person's role or job title.
@slot actions - Controls displayed after the profile details.
@slot default - The primary profile content.
-->
<article data-bascik-attr-aria-label="role">
  <div data-bascik-slot></div>
  <footer data-bascik-slot="actions"></footer>
</article>
```

The header must precede markup, styles, and scripts. It can describe only members inferred from markup, not declare new ones. Descriptions appear in hover and completion details and are rendered as literal text. Duplicate annotations and annotations for undeclared members produce warnings, including while the component has unsaved edits.

## Navigation and Editor Intelligence

Press `Shift+F12` on a component tag, or on the first line, `<!-- @bascik` comment, or root tag line of a component file, to list every page and component that uses it with VS Code's standard Find All References. Usages that only appear in build script, Markdown, or server script output are not listed, because the index reads source files.

[![Static preview of Find All References for a Bascik component](https://bascik.dev/assets/vscode/find-references-still@2x.webp?v=383d2a5df7)](https://bascik.dev/assets/vscode/find-references@2x.webp?v=a6a639d563)

Import navigation resolves `./`, `../`, and `@/` paths in build, routes, and server scripts, including script `src` attributes. Dedicated highlighting makes Bascik attributes easy to recognize alongside standard HTML.

A `<script type="text/typescript">` block is colored with VS Code's own TypeScript grammar instead of as plain text, in any attribute order and in Prettier-wrapped tags, and VS Code's editing commands treat it as TypeScript: **Toggle Line Comment** adds `//`, and brackets, auto-closing pairs, and TypeScript snippets follow TypeScript's rules. Other script types are unchanged.

Type errors in those blocks are underlined with TypeScript's message (source `ts (bascik)`), checked with VS Code's own TypeScript: each block in the scope it runs in (a page's browser blocks share one), browser blocks with the DOM, server-side blocks with Node.js, `@/` imports resolved against `scripts.importRoot`, and your `tsconfig.json` applied. Unsaved edits to the page and to the `.ts` files it imports count. Turn the check off with `bascik.typescript.enabled`, or point `bascik.typescript.path` (a user setting) at another TypeScript 5 or 6. The extension never bundles TypeScript: it uses that setting's folder, then VS Code's own TypeScript, then the project's.

Names imported through `@/` or a relative path work as in a `.ts` file: hover shows their type and documentation, Go to Definition opens the file and line that declare them (and an import path opens its file), completion lists an imported object's members, the names a module exports inside an import's braces, the library members of a value from an import (`frothers.` on an imported array) and the files in an import path, and signature help shows an imported function's parameters and the methods called on an imported value. VS Code's HTML support keeps answering for the page's own names and the DOM's globals (in a server-side block too, where `console` or `URL` comes from its library rather than `@types/node`), so nothing is listed twice. A block whose `type` VS Code does not recognize (it needs exactly `type="text/typescript"`, quoted and lowercase) gets every answer from Bascik. VS Code reads a block with an uppercase `TYPE="text/typescript"` as JavaScript and answers its page names itself, so there Bascik adds only what needs another file. Rename, quick fixes, and adding missing imports are not offered, and scripts without `type="text/typescript"` get none of this.

## Diagnostics That Understand Bascik

The extension reports high-signal problems in the editor and Problems panel:

[![Static preview of Bascik diagnostics appearing in the editor](https://bascik.dev/assets/vscode/diagnostics-still@2x.webp?v=1262648d84)](https://bascik.dev/assets/vscode/diagnostics@2x.webp?v=b617571bc1)

- component naming and unclosed custom elements
- self-closing suggestions and warnings for zero-slot void components (`<docs-head />` vs `<docs-head></docs-head>`)
- conflicting build, routes, server, and stream directives
- misplaced script directives on non-script elements
- undeclared component props and misplaced slot attributes
- leading-slash imports and mixed inline or companion styles
- invalid preserve tokens, external form names, ID references, and prop bindings
- duplicate or undeclared component metadata annotations
- standalone CSS attribute selectors and bare elements in `:is()`, `:where()`, or `:has()`
- runtime ID changes, attribute DOM queries, dynamic class templates, and runtime CSS custom-property names

Server and stream scripts receive additional contract and interpolation-sink checks. A markup template that interpolates a value without `html` from `@bascik/bascik/html` gets `server-script-unescaped-markup`, with a Quick Fix that wraps the template in `html` and adds the import. Build and routes scripts, and the `.ts` and `.js` files directive scripts and API routes import, get that rule too, and a function that escapes HTML by hand gets `hand-written-html-escaper`. In every one of them, a `throw` or `Promise.reject()` of a value that can never be an `Error` (`throw "not found"`) gets `throw-non-error`, with a Quick Fix that wraps a string in `new Error(...)`, since only an `Error` has the stack trace that names the line. JavaScript and TypeScript files under `src/api/` receive HTTP method, return type, handler, and JSON parsing checks. Built-in snippets (`bascik-api`, `bascik-get`, `bascik-post`) scaffold route handlers with `request` and `context` arguments, typed in TypeScript (`params` is `Record<string, string | string[]>`, since a `[...name]` catch-all is a `string[]`) and without annotations in JavaScript. `bascik-post` parses the body in a `try` block and answers `400` on malformed JSON, so it passes the `api-unguarded-json` check.

[![Static preview of the unescaped-markup diagnostic and its quick fix](https://bascik.dev/assets/vscode/unescaped-markup-still@2x.webp?v=41b1d10469)](https://bascik.dev/assets/vscode/unescaped-markup@2x.webp?v=1730058f5e)

## Nested Projects and Custom Configuration

The extension reads `directory.components` and `scripts.importRoot` from the project's config file, found in the same order the CLI uses: `bascik.config.js`, then `bascik.config.mjs`, then `bascik.config.ts`. When a folder holds more than one, the first in that order wins, so the editor and the build read the same file. It discovers configs recursively, assigns each file to its closest enclosing Bascik project, and keeps nested projects and separate workspace folders isolated.

Projects without a config use Bascik's defaults: `src/components` for components and `src` for the `@/` import root. Such a folder counts as a Bascik project when its root has a `bascik.ext.json` (or another language server config) or its `package.json` lists `@bascik/bascik` or `@bascik/language-server`; a folder with none of these (a React or Vue app, say) gets no Bascik diagnostics, and the **Bascik** output panel says why. Config, component, and HTML changes refresh automatically without restarting VS Code.

## Get Started

1. Open the Extensions view in VS Code.
2. Search for **Bascik**.
3. Install the official extension and open a Bascik project.

Read the [complete VS Code extension guide](https://bascik.dev/tools/vscode-extension) for every navigation feature, diagnostic, limitation, and local development step.

## Contributing and Local Testing

### Running in an Extension Development Host (Recommended)

1. Run `yarn ext:compile` from the repository root (or `npm run compile` in `extensions/vscode-bascik`).
2. Open the `extensions/vscode-bascik` folder in VS Code.
3. Press **F5** (or open the Run and Debug panel and choose **Run Extension**). This opens a clean Extension Development Host window running your local development build.

### Testing Inside Your Main VS Code Window

If you already have the official extension installed from the marketplace (`~/.vscode/extensions/bascik.bascik-vscode-*`) and want to test local edits directly in your primary editor session:

1. Compile the extension from the repo root:

   ```sh
   yarn ext:compile
   ```

2. Copy the compiled `dist/` output into the installed extension's folder:

   ```sh
   cp -r extensions/vscode-bascik/dist/* ~/.vscode/extensions/bascik.bascik-vscode-*/dist/
   ```

3. In VS Code, open the Command Palette (`Cmd+Shift+P` on macOS or `Ctrl+Shift+P` on Windows/Linux) and run `Developer: Reload Window`.

### Running Tests

From the repository root:

- `yarn ext:unit` runs fast Vitest unit tests, including one that starts the bundled language server and talks to it over the protocol. The analysis itself is tested in `lsp/` (`yarn lsp:unit`).
- `yarn ext:e2e` runs the VS Code extension-host integration test suite. Run `yarn pkg:build` first: its TypeScript fixtures read `@bascik/bascik`'s built declarations.
