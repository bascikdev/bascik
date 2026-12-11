# @bascik/studio

A design canvas for a Bascik project, on your own computer. Every frame on the canvas is one of the project's real pages, shown live from its dev server, so there is nothing to export: what you and your agent make on the canvas is the project's source.

The studio has no chat. The agent is yours (Claude Code, VS Code Copilot, a local model): it works on the canvas through the studio's MCP server, and you keep it in a window beside the studio.

## Why it exists

Design canvases that work in real HTML and CSS already exist. What they hand you is plain HTML, CSS and JavaScript: one page at a time, styles written on elements, the same card pasted six times. That is the code Bascik exists to replace, because it does not hold up as a site grows: nothing is shared, a class name in one section breaks another, and a change to the card is six changes.

So a canvas is only as useful as the code it leaves behind. The studio works on a Bascik project and writes Bascik: pages that read as a list of component tags, components with their own scoped CSS, text as props. What you move on the canvas is a component's tag in a page; what you restyle is the component, once, for every place it is used.

> **Experimental.** Not published yet. It runs from this repository.

## Start it

```sh
bascik-studio path/to/project
```

That opens the canvas at `http://localhost:4800`. It starts two dev servers, the project's own on port 4801 and the studio's on 4800, and stops both when you stop the command. `--port` and `--project-port` change the ports; a port that is in use stops the start with a message.

In this repository:

```sh
yarn pkg:build
node studio/src/cli.ts studio/e2e/fixture
```

## The canvas

- **Frames.** Each page under `src/pages` has a frame. Drag its title to move it and the corner of a selected frame to resize it; the arrow keys move the frame whose title has the keyboard (Shift for larger steps).
- **Each frame on its own address.** A frame loads its page from the project's dev server under a name of its own, `http://f3.localhost:4801/about` for frame `f3`. Every page holds a live-reload connection open, and a browser allows 6 HTTP/1.1 connections to one host and port, so with every frame on `localhost` a frame added after 6 others stayed blank. Every `*.localhost` name is this computer (browsers resolve it themselves; checked in Chromium and WebKit through Playwright; Firefox has done so since version 84, not checked here), and Bascik's dev server accepts it by default; a project whose config lists `http.allowedHosts` gets `"local"` added in the studio's dev config. A frame's page still cannot use the studio's API: it is another origin, so the browser blocks its JSON request and the studio's guard answers 403 to anything that is not from the studio's own page. The canvas holds at most 100 frames (a browser keeps about 256 connections in all); `+ Phone`, `+ Tablet` and `add_frame` past that answer `The canvas holds at most 100 frames, and it has 100. Remove a frame first.` A page always gets its frame.
- **What an agent changed.** When an agent changes a page or a component through a tool, the frames of the pages it changed say "changed" in their titles for 4 seconds, outlined, with no animation. When none of those frames is at least half in view, the canvas fits the view to them (at 720 wide, that is the changed frame, not every frame); a new page's frame is brought into view the same way. The view never moves while you drag a frame, its corner or the background, or while you have a frame or element selected in a frame that did not change. Which pages a change names: a page file is that page; a component's template, or a file beside it such as `links.ts`, is every page that uses the component, directly or through other components. A change to a global stylesheet or a shared script names no page and shows nothing. A change made before the canvas was opened is not shown.
- **Sizes.** `+ Phone` and `+ Tablet` add another frame of the selected page at 375 or 768 wide, so one page is seen at several widths at once.
- **Pan and zoom.** Drag the background or scroll to pan; pinch or Ctrl+scroll to zoom. The percentage button shows every frame.
- **Source.** Opens the selected page's HTML to edit and save. The frame shows the change through the project's live reload.
- **A narrow window.** The studio is made to sit beside your agent, from 360px wide up. The toolbar stays one row: what does not fit moves, from the right, into its More menu (`…`). Under 720px the panel goes under the canvas and scrolls by itself.

## Select and edit

With **Select** on (the default), a click in a frame selects the element under it instead of using the page, and the panel beside the canvas shows it:

- **One click** selects what the page itself wrote: a heading, a link, or a component's tag such as `<book-card />`. **A double click** selects inside the component, in the component's own file. The path at the top of the panel steps back out.
- **Text** edits an element that holds only text, shown as its words (a formatter's line breaks are kept in the file). Text with a comment or a character written by name (`&copy;`) is edited in the source, so it is not damaged.
- **Props** edits the `data-bascik-prop-*` values written on a component's tag.
- **Style** writes where Bascik keeps styles: in components. For an element inside a component, it changes the component's own scoped `<style>` rule (under the element's class, or its tag when it is the only one), so every place the component is used changes. It shows a row for each property the rule sets; **Add a style** adds a row for another, and a row's × (or an emptied field) takes the property off. An element of a page takes no style, and the studio never writes a `style` attribute: for plain markup the panel points to **Make a component**, and for a component's tag it says to double-click into the component to edit its styles.
- **Variant**, for a component's tag: "this one should look different" becomes a named variant the component defines and the page picks. See [Variants](#variants).
- **Tokens first.** Each style field offers the site's design tokens before a raw value. See [Design tokens](#design-tokens).
- **Props** also lists every prop the component's template declares, with its default as the placeholder. An empty field is a prop not written, so the default shows.
- **Make a component** turns plain markup on a page into a component: the markup moves to `<name>/<name>.html` in the first component folder the config names (`src/components` unless it names another), each piece of text in it becomes a prop (named after its element's class, or `title`, `text`, `link` and so on), and the page keeps the component's tag with those texts as its props. Classes keep working, because a class the component's own CSS does not define stays global in Bascik. Markup that holds a `<script>`, `<style>` or `<slot>` is left for the source or the agent.
- **Add a component after this** puts one of the project's components, from any of its component folders, after the selection.
- **Shared components.** Every folder the project's config names in `directory.components` is edited like `src/components`, including one outside the project, such as `../components`. When the selected element is in a folder outside the project, the panel says so: other sites that use that folder change too.
- **Earlier**, **Later**, **Duplicate** and **Remove** change the element among its siblings. A selected element can also be dragged to a new place among them.
- Turn **Select** off to use the page as a visitor would: follow links, type in forms.

Every change is written to your file, at that element, and nothing else in the file moves. When the inspector reads an element, it records the file's version. Every change, including a drag or an agent's extraction, must give that version back. If the file has changed since it was read, or no start tag begins at its position, the change is refused and asks you to select the element again.

What is selected is also what your agent means by "this": the `get_selection` tool gives it the element's file, line, text, props and source, and inside a component its scoped style.

Where the frames sit is kept in `studio.json` at the project's root. Commit it with the pages it arranges. A page without a frame gets one, and a frame whose page is gone is left out.

## Variants

A variant is a look a component defines once and a page picks for one use of it. The page writes `data-variant` on the tag, and the component's scoped `<style>` has a rule for it under its root element:

```html
<!-- src/pages/index.html -->
<book-card
  data-bascik-prop-title="Practical Type Systems"
  data-variant="featured"
/>
```

```html
<!-- src/components/book-card/book-card.html -->
<style>
  .card {
    padding: var(--space-3);
  }
  .card[data-variant="featured"] {
    border-color: var(--color-accent);
  }
</style>
<article class="card">…</article>
```

This is Bascik's own mechanism, nothing the studio adds. [Attribute Inheritance](https://bascik.dev/attribute-inheritance) forwards every attribute but `data-bascik-*` from the tag to the component's root, and [Compatibility](https://bascik.dev/compatibility) names a scoped class with an attribute selector (`.card[data-tone="sale"]`) as the way to style such a value: the class is scoped and the attribute selector is kept as written, so the build emits `.bascik__book-card__card[data-variant="featured"]` and it matches that one card. A class on the tag would not work: an inherited class stays global, while the component's own `.featured` is renamed to its scoped name, so the two never meet.

Select a component's tag with one click and the panel's **Variant** list shows the variants the component defines, **None**, and **New variant…**:

- **Picking** a variant writes only `data-variant` on that tag in the page. None takes the attribute off.
- **New variant…** asks for a name, adds an empty rule for it at the end of the component's style block, and picks it on this tag. The component is written first, so a failed page write leaves an unused variant, never a tag that picks one that is not there.
- While a tag picks a variant, the **Style** fields edit that variant's rule in the component, never the page, and say so: "Variant featured of book-card: every instance that picks it changes."

The rules, each with the message the studio shows:

- A variant is a top-level rule of the component's first `<style>` block written exactly as `<root rule>[data-variant="<name>"]`, with double quotes. The root rule is the root's first class, or its tag when no other element of the template has it. A rule with a longer selector, single quotes, or inside `@media` is not listed as a variant (it still works in the browser; edit it in the source).
- A variant styles the component's **root element only**. Parts inside it are styled in the source, for example `.card[data-variant="featured"] .title`.
- A name is lowercase letters and digits, words joined by hyphens (`featured`, `on-sale`): otherwise `"Featured" is not a variant name. …`. A name the component already defines: `<book-card> already has the variant "featured". Pick it from the list.`. A name that is also a class the component uses (`.featured` for its title) is allowed and touches nothing: a variant's name is a `data-variant` value, never a class.
- Picking a name the component does not define: `<book-card> has no variant "loud". Make it with New variant first.`. A tag whose `data-variant` names a variant the component does not define shows it as `loud (not defined)`.
- A component with no style block gets one, at the top of its file, for its first variant.
- A component that keeps its CSS in a companion `.css` file: `<book-card> keeps its CSS in …/book-card.css, and the studio edits a component's <style> block only. Write the variant there in the source.`
- A root that sets `data-variant` itself: the root's own value wins over the tag's, so `The root of <book-card> sets data-variant itself, … Take it off the root first.`. A root that is another component's tag, a template with no root element, and a root with neither a class nor a unique tag are said the same way.
- A project with `scoping.inheritAttributes: false`: `This project turns attribute inheritance off …, so data-variant on a tag never reaches the component's root. Variants need it on.`
- A **shared** component (in a folder outside the project) takes variants like any other, and the panel says other sites that use the folder get the variant too. They show it only where they pick it; an edit to its rule reaches every site that does.
- Taking a variant off its **last use does not delete its rule**: it stays in the component for the next use. Delete it in the source.
- A change to a variant gives back the component file's version the panel read; when the component changed since, it is refused with `<file> changed since this was drawn. Select the element again.`, as every other change is.

## Design tokens

The style fields offer the site's tokens first: the custom properties its global stylesheets declare on `:root` or `html`. Choosing one writes `var(--name)`; typing a raw value still works, and a value that is exactly `var(--name)` shows as that token.

- **Which stylesheets are global.** Those a page or a component of the project links with `<link rel="stylesheet" href="…">` that lead to a `.css` file in `src/pages`, which Bascik serves at the site's root (`/css/styles.css` is `src/pages/css/styles.css`). That is how the starter site links its tokens, from its `site-head` component. A link to another site, a relative link in a component (whose page is not known), and a link that leads out of `src/pages` are not followed and are listed as skipped. Up to 20 stylesheets and 500 tokens are read; the last declaration of a name wins.
- **What is read.** Declarations of top-level rules whose selector is only `:root` or `html` (or a list of the two). A block inside an at-rule (`@media`, `@supports`, `@layer`) or a conditional rule such as `:root[data-theme="dark"]` holds only sometimes, so it is not offered; the at-rule blocks are counted and said.
- **Which tokens fit a field.** A token's kind is decided by its value first, then its name: a color value (`#hex`, `rgb()`, `oklch()`, `light-dark()`, and the like) is a color; a length (`1rem`, `0`, `calc()`, `clamp()`, …) is a length; then a name with `font` is a font token, a name with color/bg/fg/accent/text/surface/border is a color, a name with space/size/radius/gap/width is a length. Color tokens fit `color` and `background`; length tokens fit `padding`, `margin`, `gap`, `border-radius`, `width` and `font-size`; font tokens fit `font-family` and `font-weight`. Every other token is listed under **Other**, so none is hidden.
- **No tokens.** The fields work as before, with one line saying no tokens were found and which stylesheets the studio looked in.

`GET /api/tokens` answers with each token's name, value, file and kind, the stylesheets read, what was skipped, and which kinds fit each property. Agents get the same from `list_tokens`.

## Build with your agent

The studio has no chat of its own. Your agent drives it over MCP: `bascik-studio mcp path/to/project` is an MCP server over standard input and output. Under "Connect your agent", the panel beside the canvas shows the exact command for the project that is open, with a Copy button; it is open until you select something or hide it, and one line after that. For Claude Code:

```sh
claude mcp add bascik-studio -- bascik-studio mcp path/to/project
```

In this repository, where `bascik-studio` is not installed, use `node studio/src/cli.ts mcp path/to/project` in its place. Keep the canvas open beside the agent while it works: a page it writes appears as a frame within a second and a half.

The tools are `get_selection`, `extract_selection`, `list_files`, `read_file`, `edit_file`, `render_page`, `list_frames`, `list_components` (with each component's variants), `create_variant` (its answer names the exact rule to fill, such as `.card[data-variant="featured"]`), `set_variant` (on the selected tag), `list_tokens`, `review_page`, `read_page`, `write_page`, `edit_page`, `duplicate_page`, `promote_page`, `delete_page`, `read_component`, `write_component`, `edit_component`, `add_frame`, `place_frame` and `remove_frame`. What your agent may run without asking is up to its own permission settings: the studio adds no prompt of its own.

**Directions side by side.** Ask for a few versions of a page and the agent copies it with `duplicate_page` (to `drafts/index-1.html`, or a name it gives) and changes each copy; every copy has its own frame, so they sit next to the original. The **Duplicate** button does the same for the selected page. When you have picked one, say so: `promote_page` replaces the page with the draft and deletes the draft. Pages under `src/pages/drafts` are real pages: delete the ones you do not keep before you deploy.

When an agent connects, the studio's MCP server sends it the working rules (the protocol's `instructions`): read the components and tokens first, build with components, variants and tokens (`var(--name)` wherever a token fits) and never a `style` attribute, design from 360px up, run `review_page` on a page before changing it and after, fix every finding that is new or scoped to the page before saying it is done, and for a shared or outside-the-project finding that was already there tell the person and ask before changing that component (never hide it with a one-page variant), look at its screenshots, keep the site's own header, footer and head components and use no pictures from other sites, and follow the person's own design guidance or skills when they have them.

Design guidance skills can be added to your agent with this command (it is also under "Connect your agent"):

```sh
npx skills add collin-thomas/design-intel -a universal -a claude-code --copy -y
```

Copilot CLI passes a server's `instructions` to the model only for servers it allow-lists; run it with `--allow-all-mcp-server-instructions`, or the rules above reach the model only through the tools' own descriptions. So the rules the trials showed Copilot missing are repeated, short, in the descriptions of the tools it uses most: `write_page` (keep the site's head, header and footer components, no pictures from other sites), `write_component` (one component is a section, not a page; tokens first) and `review_page` (which findings to fix, and which to ask about).

**Warnings from `write_component` and `edit_component`.** The component is written, and the answer lists what to fix, each with its line (`src/style-warnings.ts` states the rules):

- `token-value`: a literal color (`#hex`, `rgb()`, `hsl()`, `oklch()`, `oklab()`) or length (px, rem, em) in a declaration of the component's `<style>` equal to a site token's value, or to one arm of its `light-dark()`: `line 3: #b4512c is the site's token --color-accent. Write var(--color-accent).`
- `many-colors`: more than 6 literal colors in the component while the site has color tokens (the shipped example components have at most 3; the trials' page-sized components had 24 to 65).
- `page-sized`: the markup has a `<main>`, or both a `<header>` and a `<footer>`, or more than 3 `<section>` elements: split it into components the page lists.

Custom property declarations and `var()` fallbacks are not counted. The trials' idiom checks use the same patterns.

An agent can read any text file under `src` (the global stylesheet and shared scripts, so what it makes matches the site), change one that is not a page or component, read and change components in every component folder, read and change the text files beside them (a shared header's `links.ts`), and ask the project's dev server for a page as built (`render_page`) to check its own work. `render_page`'s reply is at most 16,000 characters of JSON, the HTML cut to fit with its full length said: Copilot CLI moves a tool reply over about 20 KB into a file and tells the model to read it there, which an agent confined to the studio's tools cannot do (seen in the trials at 20.3 KB). `read_file` and `edit_file` take a path from `src` (`pages/css/styles.css`), or, for a component folder outside `src`, the path from the project's folder as `list_files` and `list_components` show it (`../components/site-header/links.ts`). A file is reached only when its real path, links followed, is inside `src` or inside that component folder; the same 1 MiB cap and text-file extensions hold. A path outside says which folders are allowed: `"../secret.ts" is not a text file the studio can reach. It reaches text files in src (give the path from src, such as pages/css/styles.css) and ../components/ (give the path as list_components shows it, such as ../components/site-header/links.ts).`, and a link out of the folder: `"…" leads outside its folder through a link.` `edit_file` reads the file and replaces exactly one match of `find`, as for pages; it has no version check beyond that match. The tools tell it to write no `style` attributes. Frame ids never change once given.

## Review

AI agents are poor at layout: they build for one width and call it done. **Review** checks a page in a real browser at every width that matters and lists what is wrong, with where it is in the source, so the agent (or you) can fix it. Select a frame and press **Review** in the toolbar (it moves to the More menu when the toolbar is short of room), or let your agent call `review_page`. `POST /api/review` with `{ "page": "index.html" }` does the same.

The findings show above the inspector: a summary line ("3 findings at 12 widths; contrast not checked on 4 elements. 1 on this page, 2 outside the project; against the review of 2026-12-11T10:00:00.000Z: 0 new, 3 already there, 1 gone."), then one row per finding with its rule, where it comes from and whether it is new ("Outside the project, used by 4 pages · already there"), the widths, the file and line, where its component is used, and what was measured. A finding with a source position selects its element in the frame when clicked. Under "What was checked, at which widths" are the rules, what was not checked, every width with why, and the screenshots.

**The widths.** 360 (the narrowest width the studio designs for) and 1920; 390, 768 and 1440 (the screenshots); for every breakpoint B the page's CSS declares, B - 1, B and B + 1; and the midpoint between neighboring breakpoints (360 and 1920 count at the ends). Breakpoints are read in the browser from every stylesheet the page loads (its linked stylesheets and its components' `<style>` blocks): `min-width`, `max-width` and range queries (`width < 720px`) in px, em or rem (an em is 16px, the browser's initial size), a fraction floored (`max-width: 719.98px` is 719, so 719 and 720 are both checked). `@container` queries, heights and other features are not breakpoints. At most 40 widths: past that, the bounds and screenshots stay first, then every B, then every B - 1 and B + 1, then midpoints, and the widths left out are listed as not checked. Each width is paired with a height: 812 under 768 wide, 1024 under 1024, else 900. A breakpoint under 360 or over 1920 is listed as not checked.

**What is checked**, one rule each (the rule's definition is in the review's `checked` list, word for word as `src/review/rules.ts` states it):

- `page-overflow`: the document is wider than the window.
- `past-viewport`: a visible element ends more than 1px past the window's right edge or starts before its left edge; the outermost one only. Let through: clipped or scrolled inside a box that is within the window (a carousel; html and body do not count), and an element entirely off-screen that is positioned or transformed (a skip link, a closed menu).
- `text-clipped`: text of an element's own cut off by overflow hidden or clip, by more than 1px. An ellipsis (`text-overflow: ellipsis`) or a line clamp is intended; overflow auto or scroll is not clipping.
- `text-overflow`: text wider than its box with overflow visible.
- `overlap`: two sibling elements in the flow, both holding content, crossing by more than 1px both ways. Let through: negative margins, relative offsets and transforms (pulled on purpose); inline boxes.
- `wrapped-row`: a flex row with `flex-wrap` whose children sit on more than one line, when every child is a control, or the last line holds one control alone while another line holds two or more. Let through: every child as wide as the row (stacked on purpose). Grid is not checked.
- `contrast`: text against the colors painted under it (the browser's hit test, translucent colors composited, a page with no background is white) below 4.5:1, or 3:1 for large text (24px, or 18.66px bold). When the background is an image, a gradient or media, under opacity, a filter or a blend mode, covered, outside the window, or the text color is transparent, the element is counted as **not checked**, never passed.
- `input-name`: a field with no aria-labelledby text, aria-label, label text, title or placeholder.
- `image-alt`: an `img` with no `alt` (`alt=""` is decorative and passes).
- `target-size`: a control under 24 × 24 CSS px, unless WCAG 2.2's exceptions hold (a 24px circle on it touches no other target; inline in text; a native checkbox or radio).

Findings are grouped across widths (one per rule and element, with a width range over the matrix), ordered by the list above, then by how many widths; at most 50, the rest counted by rule.

**Whose job a finding is** (`scope`, `src/review/scope.ts`): `"this page"` when the element is in the page's own file, or in a component that only this page uses (directly or through other components), or the finding has no element (the page scrolls sideways); `"shared"` when it is in a component, in a component folder inside the project, that other pages use too (`usedByPages` says how many pages use it in all); `"outside the project"` when it is in a component folder outside the project's folder, such as `../components`, which other sites share. A file that is neither is `"shared"` with `usedByPages` null.

**What is new** (`status`, `src/review/baseline.ts`): each review is saved as `.bascik/studio/review/<page>/review.json`, and the next review of the page compares with it. A finding is the same as an earlier one when its rule, the element's own file, the element's description (`<a> “Shop”`), whether the mark is its own, and the file of the page that uses its component all agree; line numbers do not decide, so an edit above an element does not make its finding new. Between identical elements the nearest line is matched, each once. A matched finding keeps its earlier status, so what an agent introduced stays `"new"` until fixed; a finding of the first review of a page has status null (nothing to compare with) and counts as `"already there"` from the next review on. Changing an element's text makes its finding new. The review says what it compared with (`baseline`: the earlier review's time, how many findings it had, how many are gone). For an agent to tell what it introduced, it reviews a page before changing it; the instructions say so.

**What is not checked**, and says so in every review: heights other than the paired one, states after an interaction (open menus, hover, focus, form errors), keyboard order and focus visibility, the dark color scheme (pages load with `prefers-color-scheme: light`), grid wrapping, positioned overlap, placeholder contrast, aspect ratios and motion. "No findings" means no findings for the listed rules at the listed widths.

**Screenshots** at 390, 768 and 1440, full page (cut at 4000px tall, and said), are saved to `.bascik/studio/review/<page>/<width>.png` and returned with their paths. Over MCP, `review_page`'s `images` input chooses what comes back inline:

- `"small"` (default): a small JPEG of each screenshot, saved beside it as `<width>.small.jpg`: the top 2000 CSS px of the page, drawn by Chromium at 400px wide and captured as JPEG at quality 60; while it is over 12,000 bytes the quality steps down (40, 25), then the width (300, 200). The images are sent, phone first, while the whole reply (text plus base64) stays under 60,000 characters; one that would pass it is left out and named, with why, in the reply's `images.leftOut`. The findings' text is never cut to make room. Why 60,000: one MCP client cuts a tool's reply at about 25,000 tokens by default and another at about 150,000 characters; three full PNGs measured about 146,000 characters; 60,000 characters is 15,000 tokens at 4 characters a token. Measured: the e2e fixture's broken page replies with 31,420 characters (text 10,284; images 10,780 + 7,056 + 3,300).
- `"full"`: the three PNGs, whatever their size (about 150,000 characters).
- `"none"`: no image; the paths only.

**Chromium.** The studio depends on `playwright-core` (no browser download; the same version as the repository's `@playwright/test`, kept equal by a test). A review uses, in order: the executable in `CHROMIUM_PATH`, the Chromium Playwright installs (`npx playwright-core@<version> install chromium`; `npx playwright install chromium` in this repository and in CI installs the same build), or Google Chrome. When none starts, the review answers `Review needs a Chromium, and none could start. Install one with: npx playwright-core@<version> install chromium …` and changes nothing. A review needs the canvas running (it loads the page from the project's dev server); without it, it says to start `bascik-studio`. The review's tab never opens the dev server's live-reload connection, so a file saved during a review does not reload the page under it (the page's own `EventSource`s still work); a page that goes to another address by itself while it is measured answers `<url> went to another address while it was reviewed, so nothing was measured. Review it again; …`.

## What it will and will not do

- It writes only `src/pages`, the component folders the project's config names (`directory.components`, read from the config when the studio starts, `dev` export first, as the dev server reads it), existing text files under `src` and in those component folders, and `studio.json`. An element is edited only when its file's real path is inside the pages folder or one of those component folders; any other file, or a link that leads out of them, is refused with "That is not an element of this project". A page or component name with `..`, a leading `/`, or a folder that links outside its folder is refused before the disk is touched. Two component files with the same name are refused, as Bascik refuses them.
- A request that changes something must come from the studio's own page, opened at `localhost`. Another site open in the same browser, and another server on the same computer, get a 403.
- The project's dev server compiles your real sources. A generated `.bascik/studio/config.mjs` enables Bascik's `sourcePositions` and adds the studio's `/in-frame.js` through `devScripts`. Elements carry `data-bascik-at="<file>:<line>:<column>"`; a component root also carries `data-bascik-used-at` for its usage tag. `x-frame-options` stays off so pages may be framed. Nothing from Studio is written into `src`, and your own config is untouched. `.bascik/studio/` holds only the generated config, the selection, server and last-change (`changed.json`) files, and each page's last review (`review/<page>/`: `review.json` and the screenshots); add `.bascik/` to `.gitignore`. Positions and dev scripts are absent from production builds.
- A frame identifies itself by its window, not a page name supplied by its script. The script reports its URL path when ready. After following a link to another route, that frame cannot select or move elements: the canvas shows a note asking you to reload it. Query strings and fragments do not change the route, and a trailing slash is accepted.
- When the studio's server stops answering, the canvas says so and keeps what is on screen; a change that could not be saved says it was not saved. A `studio.json` that cannot be read is reported, never reset.

- The studio trusts the project's own scripts as you do when you run its dev server. A script in a page can tell the canvas what is selected, and can ask for the selected element to be moved among its siblings while Select is on; it cannot make any other change.

## Limits to know

- Studio discovers frames from `src/pages`, not a custom pages directory.
- A change to the config's component folders is read when the studio starts: restart it after changing them.
- Bascik positions carry no rendered file version. If a file changes before the inspector first reads it and a different start tag now occupies the same position, positions alone cannot detect that stale frame. Wait for live reload before selecting after an external edit. Version checks protect changes after the inspector has read the file, not this earlier interval.
- Pages with a parameter in their path (`blog/[slug]/index.html`) have no frame yet.
- A link's `href` or an image's `src` does not become a prop when a component is made; only text does.
- Variants are listed and written only in a component's `<style>` block, never in a companion `.css` file, and only on its root element.
- Tokens come only from stylesheets linked by a page or component the studio lists; a stylesheet only a dynamic route links (`blog/[slug]/index.html`), or one injected with `assets.inlineStyles`, is not read.

## Not here yet

Moving an element into another parent, a color picker, undo in the studio (your editor's and git's still work), component frames, a screenshot of one frame for agents (Review saves and returns screenshots of a page), paste from Figma or a web page, comments and multiplayer.

## License

MIT
